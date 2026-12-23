"""Unit tests for session-aware stale-feed circuit breaker checks (Issue #3)."""

from __future__ import annotations

from datetime import datetime, timezone
import unittest
from zoneinfo import ZoneInfo

from BE.algo_runtime import (
    AlgoRuntime,
    CircuitBreakerConfig,
    DeploymentCircuitBreaker,
    DeploymentConfig,
)
from BE.algo_runtime.routes import StartDeploymentBody

_TZ_ET = ZoneInfo("America/New_York")
_TZ_ICT = ZoneInfo("Asia/Ho_Chi_Minh")


class SessionAwareStaleFeedTests(unittest.TestCase):
    def test_market_closed_weekend_pauses_stale_check(self) -> None:
        """(a) Market closed on weekend must NOT trip and reports waiting_for_session."""
        now_ts = 1000.0
        # Saturday 15:00 UTC (CME closed all day Saturday)
        saturday_utc = datetime(2026, 12, 26, 15, 0, tzinfo=timezone.utc)
        breaker = DeploymentCircuitBreaker(
            "dep_cme_weekend",
            CircuitBreakerConfig(
                max_stale_feed_sec=10.0,
                calendar_exchange="CME",
                session_aware_stale_check=True,
                session_open_grace_sec=30.0,
            ),
            clock=lambda: now_ts,
            wall_clock=lambda: saturday_utc,
        )

        # Advance far past max_stale_feed_sec while market is closed
        now_ts += 3600.0
        healthy, reason = breaker.check_feed_freshness(now=now_ts, now_dt=saturday_utc)
        self.assertTrue(healthy)
        self.assertEqual(reason, "waiting_for_session")
        self.assertFalse(breaker.halted)

        st = breaker.status(now=now_ts, now_dt=saturday_utc)
        self.assertFalse(st["halted"])
        self.assertFalse(st["marketOpen"])
        self.assertTrue(st["waitingForSession"])
        self.assertEqual(st["feedStatus"], "waiting_for_session")
        self.assertEqual(st["calendarExchange"], "CME")

    def test_market_open_stale_tick_trips_breaker(self) -> None:
        """(b) Market open with stale tick must trip circuit breaker."""
        now_ts = 1000.0
        # Tuesday 10:00 ET (CME open)
        tuesday_open = datetime(2026, 12, 22, 10, 0, tzinfo=_TZ_ET)
        breaker = DeploymentCircuitBreaker(
            "dep_cme_open",
            CircuitBreakerConfig(
                max_stale_feed_sec=10.0,
                calendar_exchange="CME",
                session_aware_stale_check=True,
                session_open_grace_sec=30.0,
            ),
            clock=lambda: now_ts,
            wall_clock=lambda: tuesday_open,
        )

        # Fresh check passes
        healthy, reason = breaker.check_feed_freshness(now=now_ts, now_dt=tuesday_open)
        self.assertTrue(healthy)
        self.assertIsNone(reason)

        # Advance beyond max_stale_feed_sec while market is open
        now_ts += 15.0
        healthy, reason = breaker.check_feed_freshness(now=now_ts, now_dt=tuesday_open)
        self.assertFalse(healthy)
        self.assertTrue(breaker.halted)
        self.assertEqual(breaker.halt_code, "stale_feed")
        self.assertIn("Stale market feed", reason or "")

        st = breaker.status(now=now_ts, now_dt=tuesday_open)
        self.assertTrue(st["halted"])
        self.assertTrue(st["marketOpen"])
        self.assertEqual(st["feedStatus"], "halted")

    def test_crypto_24_7_stale_tick_trips_breaker(self) -> None:
        """(c) Crypto / 24/7 (calendar_exchange=None) strictly enforces max_stale_feed_sec."""
        now_ts = 2000.0
        saturday_utc = datetime(2026, 12, 26, 15, 0, tzinfo=timezone.utc)
        breaker = DeploymentCircuitBreaker(
            "dep_crypto_247",
            CircuitBreakerConfig(
                max_stale_feed_sec=10.0,
                calendar_exchange=None,
                session_aware_stale_check=True,
            ),
            clock=lambda: now_ts,
            wall_clock=lambda: saturday_utc,
        )

        now_ts += 12.0
        healthy, reason = breaker.check_feed_freshness(now=now_ts, now_dt=saturday_utc)
        self.assertFalse(healthy)
        self.assertTrue(breaker.halted)
        self.assertEqual(breaker.halt_code, "stale_feed")
        self.assertIn("Stale market feed", reason or "")

        st = breaker.status(now=now_ts, now_dt=saturday_utc)
        self.assertIsNone(st["marketOpen"])
        self.assertEqual(st["feedStatus"], "halted")

    def test_open_bell_grace_window(self) -> None:
        """(d) Open-bell grace window prevents false trips right after open, then trips after expiry."""
        now_ts = 1000.0
        # Sunday 17:55 ET (CME closed just before 18:00 ET open)
        sunday_closed = datetime(2026, 12, 27, 17, 55, tzinfo=_TZ_ET)
        # Sunday 18:00:05 ET (CME open)
        sunday_open = datetime(2026, 12, 27, 18, 0, 5, tzinfo=_TZ_ET)

        current_dt = sunday_closed
        breaker = DeploymentCircuitBreaker(
            "dep_cme_grace",
            CircuitBreakerConfig(
                max_stale_feed_sec=10.0,
                calendar_exchange="CME",
                session_aware_stale_check=True,
                session_open_grace_sec=30.0,
            ),
            clock=lambda: now_ts,
            wall_clock=lambda: current_dt,
        )

        # 1. While closed, stale check is paused
        now_ts += 300.0
        healthy, reason = breaker.check_feed_freshness(now=now_ts, now_dt=sunday_closed)
        self.assertTrue(healthy)
        self.assertEqual(reason, "waiting_for_session")
        self.assertFalse(breaker.halted)

        # 2. Transition closed -> open: last tick is from 300s ago, but grace window holds
        current_dt = sunday_open
        healthy, reason = breaker.check_feed_freshness(now=now_ts, now_dt=sunday_open)
        self.assertTrue(healthy)
        self.assertEqual(reason, "open_bell_grace")
        self.assertFalse(breaker.halted)

        # 3. Still inside 30s grace window (20s after open transition)
        now_ts += 20.0
        healthy, reason = breaker.check_feed_freshness(now=now_ts, now_dt=sunday_open)
        self.assertTrue(healthy)
        self.assertEqual(reason, "open_bell_grace")
        self.assertFalse(breaker.halted)

        # 4. After 30s grace expires (31s total since open) with no new tick -> trips!
        now_ts += 11.0
        healthy, reason = breaker.check_feed_freshness(now=now_ts, now_dt=sunday_open)
        self.assertFalse(healthy)
        self.assertTrue(breaker.halted)
        self.assertEqual(breaker.halt_code, "stale_feed")
        self.assertIn("Stale market feed", reason or "")

    def test_fresh_tick_during_grace_clears_grace_and_resumes_normal_check(self) -> None:
        now_ts = 1000.0
        # HNX lunch break -> afternoon continuous open
        hnx_lunch = datetime(2026, 12, 22, 12, 30, tzinfo=_TZ_ICT)
        hnx_open = datetime(2026, 12, 22, 13, 0, 1, tzinfo=_TZ_ICT)

        breaker = DeploymentCircuitBreaker(
            "dep_hnx_grace_tick",
            CircuitBreakerConfig(
                max_stale_feed_sec=10.0,
                calendar_exchange="HNX",
                session_aware_stale_check=True,
                session_open_grace_sec=30.0,
            ),
            clock=lambda: now_ts,
            wall_clock=lambda: hnx_lunch,
        )

        # Lunch break pauses stale check
        now_ts += 120.0
        healthy, reason = breaker.check_feed_freshness(now=now_ts, now_dt=hnx_lunch)
        self.assertTrue(healthy)
        self.assertEqual(reason, "waiting_for_session")

        # Open bell starts grace window
        healthy, reason = breaker.check_feed_freshness(now=now_ts, now_dt=hnx_open)
        self.assertTrue(healthy)
        self.assertEqual(reason, "open_bell_grace")

        # First tick arrives during grace window
        now_ts += 2.0
        breaker.record_feed_tick(ts=now_ts)
        self.assertEqual(breaker.feed_status, "active")

        # 5s later (within max_stale_feed_sec=10) -> healthy, no longer in grace
        now_ts += 5.0
        healthy, reason = breaker.check_feed_freshness(now=now_ts, now_dt=hnx_open)
        self.assertTrue(healthy)
        self.assertIsNone(reason)

        # 12s after last tick -> trips even though original 30s grace wouldn't have elapsed
        now_ts += 7.0
        healthy, reason = breaker.check_feed_freshness(now=now_ts, now_dt=hnx_open)
        self.assertFalse(healthy)
        self.assertEqual(breaker.halt_code, "stale_feed")

    def test_session_aware_disabled_still_trips_when_closed(self) -> None:
        now_ts = 1000.0
        saturday_utc = datetime(2026, 12, 26, 15, 0, tzinfo=timezone.utc)
        breaker = DeploymentCircuitBreaker(
            "dep_override_off",
            CircuitBreakerConfig(
                max_stale_feed_sec=10.0,
                calendar_exchange="CME",
                session_aware_stale_check=False,
            ),
            clock=lambda: now_ts,
            wall_clock=lambda: saturday_utc,
        )

        now_ts += 15.0
        healthy, _ = breaker.check_feed_freshness(now=now_ts, now_dt=saturday_utc)
        self.assertFalse(healthy)
        self.assertEqual(breaker.halt_code, "stale_feed")

    def test_config_validation_and_runtime_routes_wiring(self) -> None:
        from pydantic import ValidationError

        with self.assertRaises(ValueError):
            CircuitBreakerConfig(session_open_grace_sec=-1.0)
        with self.assertRaises(ValueError):
            CircuitBreakerConfig(calendar_exchange="UNKNOWN_EXCHANGE_XYZ")
        with self.assertRaises(ValidationError):
            StartDeploymentBody(
                mode="PAPER_FORWARD",
                accountKey="paper:default",
                calendarExchange="UNKNOWN_EXCHANGE_XYZ",
            )

        # Naive now_dt is coerced to UTC rather than exchange-local timezone
        naive_sat_utc = datetime(2026, 12, 26, 12, 0, 0)
        cb_naive = DeploymentCircuitBreaker(
            "dep-naive",
            CircuitBreakerConfig(calendar_exchange="HOSE", max_stale_feed_sec=30.0),
        )
        ok_naive, reason_naive = cb_naive.check_feed_freshness(
            now=cb_naive.last_feed_ts + 120.0,
            now_dt=naive_sat_utc,
        )
        self.assertTrue(ok_naive)
        self.assertEqual(reason_naive, "waiting_for_session")

        body = StartDeploymentBody(
            mode="PAPER_FORWARD",
            accountKey="paper:default",
            calendarExchange="CME",
            sessionAwareStaleCheck=True,
            sessionOpenGraceSec=45.0,
        )
        self.assertEqual(body.calendarExchange, "CME")
        self.assertTrue(body.sessionAwareStaleCheck)
        self.assertEqual(body.sessionOpenGraceSec, 45.0)

        runtime = AlgoRuntime()
        try:
            dep = runtime.start_deployment(
                DeploymentConfig(
                    owner_id="tester",
                    mode="PAPER_FORWARD",
                    account_key="paper:default",
                    calendar_exchange=body.calendarExchange,
                    session_aware_stale_check=body.sessionAwareStaleCheck,
                    session_open_grace_sec=body.sessionOpenGraceSec,
                ),
                start_worker=False,
            )
            cb = dep["circuitBreaker"]
            self.assertEqual(cb["calendarExchange"], "CME")
            self.assertTrue(cb["sessionAwareStaleCheck"])
            self.assertEqual(cb["sessionOpenGraceSec"], 45.0)
        finally:
            runtime.stop_all()


if __name__ == "__main__":
    unittest.main()
