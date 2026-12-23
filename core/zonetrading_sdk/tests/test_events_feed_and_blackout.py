"""Tests for Issue #50: EventFeedStore, ForexFactoryEventAdapter, NewsBlackoutFilter & /api/events/calendar."""

from __future__ import annotations

import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from zonetrading_sdk.events_feed import (
    EventFeedAdapter,
    EventFeedStore,
    ForexFactoryEventAdapter,
    MarketEvent,
    NewsBlackoutConfig,
    NewsBlackoutFilter,
    extract_symbol_tokens,
)


class EventFeedModelsAndStoreTests(unittest.TestCase):
    def test_market_event_frozen_normalization_and_payload(self) -> None:
        ev = MarketEvent(
            event_id="ev_1",
            kind="macro",
            title="US CPI YoY",
            impact="High",  # type: ignore[arg-type]
            currency_or_symbol=" usd ",
            scheduled_at_sec=1_704_067_200,
            actual="2.8%",
            forecast="2.7%",
            previous="2.6%",
            source="forex_factory",
        )
        self.assertEqual(ev.impact, "HIGH")
        self.assertEqual(ev.currency_or_symbol, "USD")
        payload = ev.payload()
        self.assertEqual(
            payload,
            {
                "eventId": "ev_1",
                "kind": "macro",
                "title": "US CPI YoY",
                "impact": "HIGH",
                "currencyOrSymbol": "USD",
                "scheduledAtSec": 1_704_067_200,
                "actual": "2.8%",
                "forecast": "2.7%",
                "previous": "2.6%",
                "source": "forex_factory",
            },
        )
        roundtrip = MarketEvent.from_payload(payload)
        self.assertEqual(roundtrip, ev)

        with self.assertRaises(ValueError):
            MarketEvent(
                event_id="",
                kind="macro",
                title="Bad",
                impact="HIGH",
                currency_or_symbol="USD",
                scheduled_at_sec=100,
            )
        with self.assertRaises(ValueError):
            MarketEvent(
                event_id="bad_kind",
                kind="unknown",  # type: ignore[arg-type]
                title="Bad",
                impact="HIGH",
                currency_or_symbol="USD",
                scheduled_at_sec=100,
            )

    def test_store_sqlite_wal_upsert_and_filtering(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "events.sqlite3"
            with EventFeedStore(db_path) as store:
                self.assertEqual(store.journal_mode(), "wal")

                events = [
                    MarketEvent(
                        event_id="m1",
                        kind="macro",
                        title="NFP",
                        impact="HIGH",
                        currency_or_symbol="USD",
                        scheduled_at_sec=1000,
                        forecast="180K",
                        source="forex_factory",
                    ),
                    MarketEvent(
                        event_id="m2",
                        kind="macro",
                        title="ECB Rate Decision",
                        impact="MEDIUM",
                        currency_or_symbol="EUR",
                        scheduled_at_sec=2000,
                        source="forex_factory",
                    ),
                    MarketEvent(
                        event_id="c1",
                        kind="corporate",
                        title="AAPL Q4 Earnings",
                        impact="HIGH",
                        currency_or_symbol="AAPL",
                        scheduled_at_sec=3000,
                        source="sec_edgar",
                    ),
                    MarketEvent(
                        event_id="n1",
                        kind="news",
                        title="VNM Dividend Announcement",
                        impact="LOW",
                        currency_or_symbol="VNM",
                        scheduled_at_sec=4000,
                        source="hose_news",
                    ),
                ]
                inserted = store.upsert_many(events)
                self.assertEqual(inserted, 4)
                self.assertEqual(store.count(), 4)

                # Upsert updates existing row without duplicating
                updated_m1 = MarketEvent(
                    event_id="m1",
                    kind="macro",
                    title="NFP Revised",
                    impact="HIGH",
                    currency_or_symbol="USD",
                    scheduled_at_sec=1000,
                    actual="210K",
                    forecast="180K",
                    source="forex_factory",
                )
                store.upsert(updated_m1)
                self.assertEqual(store.count(), 4)
                self.assertEqual(store.get("m1").actual, "210K")  # type: ignore[union-attr]

                # Range filter
                ranged = store.query(from_sec=1500, to_sec=3500)
                self.assertEqual([e.event_id for e in ranged], ["m2", "c1"])

                # Impact & min_impact
                self.assertEqual(
                    [e.event_id for e in store.query(impact="HIGH")],
                    ["m1", "c1"],
                )
                self.assertEqual(
                    [e.event_id for e in store.query(min_impact="MEDIUM")],
                    ["m1", "m2", "c1"],
                )

                # Kind filter
                self.assertEqual(
                    [e.event_id for e in store.query(kind="corporate")],
                    ["c1"],
                )

                # Currency / symbol & source filters
                self.assertEqual(
                    [e.event_id for e in store.query(currency_or_symbol=["USD", "VNM"])],
                    ["m1", "n1"],
                )
                self.assertEqual(
                    [e.event_id for e in store.query(source="sec_edgar")],
                    ["c1"],
                )

                # Delete
                self.assertTrue(store.delete("n1"))
                self.assertFalse(store.delete("n1"))
                self.assertEqual(store.count(), 3)

    def test_forex_factory_adapter_offline_safe_and_sync(self) -> None:
        empty_adapter = ForexFactoryEventAdapter()
        self.assertIsInstance(empty_adapter, EventFeedAdapter)
        self.assertEqual(empty_adapter.fetch_events(), [])

        raw_rows = [
            {
                "title": "FOMC Statement",
                "country": "USD",
                "date": "2026-12-22T19:00:00+00:00",
                "impact": "High",
                "forecast": "4.25%",
                "previous": "4.50%",
            },
            {
                "title": "Bank Holiday",
                "country": "JPY",
                "date": "12-23-2026 09:00AM",
                "impact": "Holiday",
            },
        ]
        adapter = ForexFactoryEventAdapter(events=raw_rows)
        with EventFeedStore(":memory:") as store:
            synced = store.sync_from_adapter(adapter)
            self.assertEqual(synced, 2)
            usd_events = store.query(currency_or_symbol="USD", impact="HIGH")
            self.assertEqual(len(usd_events), 1)
            self.assertEqual(usd_events[0].title, "FOMC Statement")
            self.assertEqual(usd_events[0].source, "forex_factory")


class NewsBlackoutFilterTests(unittest.TestCase):
    def test_symbol_token_extraction(self) -> None:
        self.assertIn("XAU", extract_symbol_tokens("XAUUSD"))
        self.assertIn("USD", extract_symbol_tokens("XAUUSD"))
        self.assertIn("EUR", extract_symbol_tokens("EURUSD"))
        self.assertIn("USD", extract_symbol_tokens("EURUSD"))

        dnse_tokens = extract_symbol_tokens("dnse:stock:VNM")
        self.assertIn("VNM", dnse_tokens)
        self.assertIn("VND", dnse_tokens)
        self.assertNotIn("USD", dnse_tokens)

        alpaca_tokens = extract_symbol_tokens("alpaca:stock:AAPL")
        self.assertIn("AAPL", alpaca_tokens)
        self.assertIn("USD", alpaca_tokens)
        self.assertNotIn("VND", alpaca_tokens)

        ccxt_tokens = extract_symbol_tokens("okx:futures:BTC-USDT-SWAP")
        self.assertIn("BTC", ccxt_tokens)
        self.assertIn("USDT", ccxt_tokens)

    def test_blackout_window_boundaries_and_reduce_only_bypass(self) -> None:
        store = EventFeedStore(":memory:")
        self.addCleanup(store.close)

        event_ts = 1_700_000_000
        store.upsert_many(
            [
                MarketEvent(
                    event_id="usd_cpi",
                    kind="macro",
                    title="US CPI",
                    impact="HIGH",
                    currency_or_symbol="USD",
                    scheduled_at_sec=event_ts,
                    source="forex_factory",
                ),
                MarketEvent(
                    event_id="eur_med",
                    kind="macro",
                    title="German ZEW",
                    impact="MEDIUM",
                    currency_or_symbol="EUR",
                    scheduled_at_sec=event_ts,
                    source="forex_factory",
                ),
                MarketEvent(
                    event_id="aapl_earn",
                    kind="corporate",
                    title="AAPL Earnings",
                    impact="HIGH",
                    currency_or_symbol="AAPL",
                    scheduled_at_sec=event_ts + 7200,
                    source="earnings",
                ),
            ]
        )

        flt = NewsBlackoutFilter(
            store,
            NewsBlackoutConfig(
                enabled=True,
                minutes_before=15,
                minutes_after=10,
                min_impact="HIGH",
            ),
        )

        # Just before window -> allowed
        d_before = flt.check_order("XAUUSD", now_sec=event_ts - 15 * 60 - 1)
        self.assertFalse(d_before.blocked)

        # Exact start boundary -> blocked
        d_start = flt.check_order("XAUUSD", now_sec=event_ts - 15 * 60)
        self.assertTrue(d_start.blocked)
        self.assertEqual(len(d_start.blocking_events), 1)
        self.assertEqual(d_start.blocking_events[0].event_id, "usd_cpi")

        # Exact end boundary -> blocked
        d_end = flt.check_order("EURUSD", now_sec=event_ts + 10 * 60)
        self.assertTrue(d_end.blocked)

        # Just after window -> allowed
        d_after = flt.check_order("EURUSD", now_sec=event_ts + 10 * 60 + 1)
        self.assertFalse(d_after.blocked)

        # AAPL matches USD macro event AND its own corporate event
        self.assertTrue(flt.check_order("alpaca:stock:AAPL", now_sec=event_ts).blocked)
        self.assertTrue(flt.check_order("alpaca:stock:AAPL", now_sec=event_ts + 7200).blocked)

        # DNSE VNM (VNM/VND) is unaffected by USD macro event
        self.assertFalse(flt.check_order("dnse:stock:VNM", now_sec=event_ts).blocked)

        # MEDIUM event ignored when min_impact=HIGH (EURGBP has no USD)
        self.assertFalse(flt.check_order("EURGBP", now_sec=event_ts).blocked)

        # reduce_only=True is ALWAYS allowed even at exact event time
        d_reduce = flt.check_order("XAUUSD", now_sec=event_ts, reduce_only=True)
        self.assertFalse(d_reduce.blocked)
        self.assertTrue(d_reduce.reduce_only)
        self.assertEqual(d_reduce.reason, "reduce_only_bypass")

        # Disabled config always allows
        disabled_flt = NewsBlackoutFilter(
            store, NewsBlackoutConfig(enabled=False, minutes_before=15, minutes_after=15)
        )
        self.assertFalse(disabled_flt.check_order("XAUUSD", now_sec=event_ts).blocked)


class EventsBackendRoutesTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db_path = Path(self.tmp.name) / "events_test.sqlite3"
        self.events_db = Path(self.tmp.name) / "events_feed.sqlite3"
        self.env = patch.dict(
            os.environ,
            {
                "OPENCHARTS_USERS_DB": str(self.db_path),
                "ZONETRADING_EVENTS_DB": str(self.events_db),
            },
        )
        self.env.start()
        self.addCleanup(self.env.stop)

        from BE import events_routes, runtime_config, user_access

        runtime_config.reset_access_policy_cache()
        user_access.invalidate_cache()
        events_routes.reset_event_feed_stores()
        self.addCleanup(events_routes.reset_event_feed_stores)
        self.addCleanup(runtime_config.reset_access_policy_cache)

    def test_events_calendar_route_filtering_and_auth_policy(self) -> None:
        from BE import access_control, agent_auth, events_routes, runtime_config, user_access

        # Must NOT be in PUBLIC_ROUTES
        self.assertNotIn(("GET", "/api/events/calendar"), access_control.PUBLIC_ROUTES)

        store = events_routes.get_event_feed_store()
        now_sec = int(time.time())
        store.upsert_many(
            [
                MarketEvent(
                    event_id="ev_macro_usd",
                    kind="macro",
                    title="US PPI",
                    impact="HIGH",
                    currency_or_symbol="USD",
                    scheduled_at_sec=now_sec + 1800,
                    source="forex_factory",
                ),
                MarketEvent(
                    event_id="ev_corp_aapl",
                    kind="corporate",
                    title="Apple WWDC Keynote",
                    impact="MEDIUM",
                    currency_or_symbol="AAPL",
                    scheduled_at_sec=now_sec + 3600,
                    source="corporate_calendar",
                ),
                MarketEvent(
                    event_id="ev_news_vnm",
                    kind="news",
                    title="Vinamilk Earnings Release",
                    impact="HIGH",
                    currency_or_symbol="VNM",
                    scheduled_at_sec=now_sec + 5400,
                    source="hose_news",
                ),
            ]
        )

        app = FastAPI()
        app.include_router(events_routes.router)
        access_control.install_access_control(app)

        user = user_access.create_user("events-tester@example.test", "correct-horse-1")
        tok_read = agent_auth.create_token(user.user_id, "Reader", ["read:market"])["token"]
        tok_trade = agent_auth.create_token(user.user_id, "PaperOnly", ["trade:paper"])["token"]

        with TestClient(app) as client:
            # Guest access enabled -> unauthenticated guest allowed
            r_guest = client.get("/api/events/calendar")
            self.assertEqual(r_guest.status_code, 200)
            self.assertEqual(r_guest.json()["count"], 3)

            # Filter by symbol alpaca:stock:AAPL -> matches AAPL & USD
            r_aapl = client.get("/api/events/calendar?symbol=alpaca:stock:AAPL")
            self.assertEqual(r_aapl.status_code, 200)
            self.assertEqual(
                {ev["eventId"] for ev in r_aapl.json()["events"]},
                {"ev_macro_usd", "ev_corp_aapl"},
            )

            # Filter by kind=news & symbol=dnse:stock:VNM
            r_vnm = client.get("/api/events/calendar?kind=news&symbol=dnse:stock:VNM")
            self.assertEqual(r_vnm.status_code, 200)
            self.assertEqual([ev["eventId"] for ev in r_vnm.json()["events"]], ["ev_news_vnm"])

            # Validation errors
            self.assertEqual(
                client.get("/api/events/calendar?fromSec=200&toSec=100").status_code,
                400,
            )
            self.assertEqual(
                client.get("/api/events/calendar?impact=EXTREME").status_code,
                422,
            )
            self.assertEqual(
                client.get("/api/events/calendar?kind=aliens").status_code,
                422,
            )

            # Agent PAT without read:market -> 403
            r_forbidden = client.get(
                "/api/events/calendar",
                headers={"Authorization": f"Bearer {tok_trade}"},
            )
            self.assertEqual(r_forbidden.status_code, 403)
            self.assertEqual(r_forbidden.json()["detail"]["code"], "agent_scope_required")

            # Agent PAT with read:market -> 200
            r_agent = client.get(
                "/api/events/calendar?impact=HIGH",
                headers={"Authorization": f"Bearer {tok_read}"},
            )
            self.assertEqual(r_agent.status_code, 200)
            self.assertEqual(r_agent.json()["count"], 2)

            # Guest access disabled -> unauthenticated rejected (401)
            with patch.dict(os.environ, {"ZONETRADING_GUEST_ACCESS": "false"}):
                runtime_config.reset_access_policy_cache()
                r_no_guest = client.get("/api/events/calendar")
                self.assertEqual(r_no_guest.status_code, 401)
                self.assertEqual(r_no_guest.json()["detail"]["code"], "guest_access_disabled")

                # Agent PAT with read:market still succeeds when guest access disabled
                r_agent2 = client.get(
                    "/api/events/calendar",
                    headers={"Authorization": f"Bearer {tok_read}"},
                )
                self.assertEqual(r_agent2.status_code, 200)

    def test_app_mounts_events_router(self) -> None:
        from BE import app as bridge

        paths = {getattr(route, "path", "") for route in bridge.app.routes}
        self.assertIn("/api/events/calendar", paths)

    def test_agent_economic_calendar_kind_and_symbol_enrichment(self) -> None:
        from BE import agent_auth, agent_routes, agent_scale, events_routes, user_access

        agent_scale.rate_limiter.reset()
        self.addCleanup(agent_scale.rate_limiter.reset)

        user = user_access.create_user("agent-cal@example.test", "correct-horse-1")
        tok = agent_auth.create_token(user.user_id, "CalAgent", ["read:market"])["token"]
        headers = {"Authorization": f"Bearer {tok}"}

        now_sec = int(time.time())
        store = events_routes.get_event_feed_store()
        store.upsert_many(
            [
                MarketEvent(
                    event_id="ev_corp_1",
                    kind="corporate",
                    title="AAPL Earnings",
                    impact="HIGH",
                    currency_or_symbol="AAPL",
                    scheduled_at_sec=now_sec + 3600,
                    source="earnings",
                ),
                MarketEvent(
                    event_id="ev_macro_eur",
                    kind="macro",
                    title="ECB Press Conf",
                    impact="HIGH",
                    currency_or_symbol="EUR",
                    scheduled_at_sec=now_sec + 7200,
                    source="forex_factory",
                ),
            ]
        )

        app = FastAPI()
        app.include_router(agent_routes.router)

        with patch(
            "BE.forex_factory.calendar_range",
            return_value={
                "events": [
                    {"title": "US CPI", "impact": "High", "country": "USD"},
                    {"title": "BOJ Outlook", "impact": "High", "country": "JPY"},
                ]
            },
        ):
            with TestClient(app) as client:
                # Filter kind=corporate & symbol=alpaca:stock:AAPL -> only AAPL corporate event
                r_corp = client.get(
                    "/api/agent/economic-calendar?hoursAhead=24&impact=HIGH&kind=corporate&symbol=alpaca:stock:AAPL",
                    headers=headers,
                )
                self.assertEqual(r_corp.status_code, 200)
                body = r_corp.json()
                self.assertEqual(body["count"], 1)
                self.assertEqual(body["events"][0]["eventId"], "ev_corp_1")

                # Filter symbol=EURUSD & kind=macro -> matches ECB (store) and US CPI (FF), excludes BOJ (JPY)
                r_eurusd = client.get(
                    "/api/agent/economic-calendar?hoursAhead=24&impact=High&kind=macro&symbol=EURUSD",
                    headers=headers,
                )
                self.assertEqual(r_eurusd.status_code, 200)
                titles = {ev["title"] for ev in r_eurusd.json()["events"]}
                self.assertEqual(titles, {"US CPI", "ECB Press Conf"})


if __name__ == "__main__":
    unittest.main()
