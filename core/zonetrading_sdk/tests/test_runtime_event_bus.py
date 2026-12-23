"""Unit tests for Issue #41: Unified Event Bus, Deterministic Clock & Actor Lifecycle."""

from __future__ import annotations

import hashlib
import json
import threading
import time
import unittest
from dataclasses import FrozenInstanceError
from datetime import datetime, timezone

from zonetrading_sdk.ohlc.models import CanonicalBar
from zonetrading_sdk.runtime import (
    AccountEvent,
    ActorBase,
    ActorState,
    BarEvent,
    InvalidStateTransitionError,
    LiveClock,
    LookaheadEventError,
    MessageBus,
    OrderEvent,
    PositionEvent,
    QuoteEvent,
    RiskEvent,
    SubscriberError,
    TestClock,
    TickEvent,
    TimerEvent,
)

SEC_NS = 1_000_000_000


class _RecordingActor(ActorBase):
    """Deterministic actor recording lifecycle transitions and received events."""

    def __init__(
        self,
        actor_id: str,
        *,
        clock: TestClock,
        message_bus: MessageBus,
        fail_on_close: float | None = None,
    ) -> None:
        super().__init__(actor_id, clock=clock, message_bus=message_bus)
        self.fail_on_close = fail_on_close
        self.log: list[dict[str, object]] = []
        self.faults: list[str] = []

    def on_start(self) -> None:
        self.log.append({"hook": "start", "ts": self.clock.timestamp_ns()})  # type: ignore[union-attr]
        self.subscribe("bars.*", self._on_bar)
        self.set_timer("heartbeat", 60 * SEC_NS, self._on_timer)

    def on_stop(self) -> None:
        self.log.append({"hook": "stop", "ts": self.clock.timestamp_ns()})  # type: ignore[union-attr]

    def on_reset(self) -> None:
        self.log.append({"hook": "reset"})

    def on_fault(self, exc: Exception) -> None:
        self.faults.append(str(exc))
        self.log.append({"hook": "fault", "error": str(exc)})

    def _on_bar(self, bar: BarEvent) -> None:
        if self.fail_on_close is not None and bar.close == self.fail_on_close:
            raise RuntimeError(f"boom at close={bar.close}")
        self.log.append(
            {
                "kind": "bar",
                "symbol": bar.symbol,
                "close": bar.close,
                "ts": bar.ts_event_ns,
                "clock": self.clock.timestamp_ns(),  # type: ignore[union-attr]
            }
        )

    def _on_timer(self, ev: TimerEvent) -> None:
        self.log.append(
            {
                "kind": "timer",
                "name": ev.name,
                "count": ev.count,
                "ts": ev.ts_event_ns,
            }
        )


def _run_deterministic_simulation() -> bytes:
    """Execute a full multi-actor TestClock + MessageBus simulation and return canonical JSON bytes."""
    start_ns = 1_700_000_000 * SEC_NS
    clock = TestClock(start_time_ns=start_ns)
    bus = MessageBus(clock=clock, strict_causality=True)

    actor_a = _RecordingActor("actor_a", clock=clock, message_bus=bus)
    actor_b = _RecordingActor("actor_b", clock=clock, message_bus=bus)

    alert_hits: list[dict[str, object]] = []
    clock.set_time_alert(
        "rebalance_alert",
        start_ns + 90 * SEC_NS,
        lambda ev: alert_hits.append(ev.payload()),
    )

    actor_a.start()
    actor_b.start()

    for step in range(1, 6):
        ts = start_ns + step * 30 * SEC_NS
        clock.advance_time(ts)
        bar = BarEvent(
            symbol="BTCUSDT",
            timeframe="1m",
            open=100.0 + step,
            high=102.0 + step,
            low=99.0 + step,
            close=101.0 + step,
            volume=10.0 * step,
            ts_event_ns=ts,
            ts_init_ns=ts,
            source="sim",
        )
        bus.publish("bars.BTCUSDT.1m", bar)

    actor_a.stop()
    actor_b.stop()

    snapshot = {
        "finalTsNs": clock.timestamp_ns(),
        "publishedCount": bus.published_count,
        "alerts": alert_hits,
        "actorA": actor_a.log,
        "actorB": actor_b.log,
    }
    return json.dumps(snapshot, sort_keys=True, separators=(",", ":")).encode("utf-8")


class TestRuntimeEventBus(unittest.TestCase):
    def test_test_clock_monotonic_and_deterministic_ordering(self) -> None:
        t0 = 1_700_000_000 * SEC_NS
        clock = TestClock(start_time_ns=t0)
        self.assertEqual(clock.timestamp_ns(), t0)
        self.assertEqual(clock.timestamp_sec(), 1_700_000_000.0)
        self.assertEqual(
            clock.utc_now(),
            datetime.fromtimestamp(1_700_000_000, tz=timezone.utc),
        )

        # Backward jump must raise ValueError
        with self.assertRaises(ValueError):
            clock.advance_time(t0 - 1)

        order: list[tuple[str, int, int]] = []
        # Register two timers and one alert that all fire at t0 + 10s
        clock.set_timer(
            "first_timer",
            10 * SEC_NS,
            lambda ev: order.append((ev.name, ev.ts_event_ns, ev.count)),
            stop_time_ns=t0 + 20 * SEC_NS,
        )
        clock.set_time_alert(
            "mid_alert",
            t0 + 10 * SEC_NS,
            lambda ev: order.append((ev.name, ev.ts_event_ns, ev.count)),
        )
        clock.set_timer(
            "second_timer",
            10 * SEC_NS,
            lambda ev: order.append((ev.name, ev.ts_event_ns, ev.count)),
            stop_time_ns=t0 + 20 * SEC_NS,
        )

        fired = clock.advance_time(t0 + 25 * SEC_NS)
        self.assertEqual(len(fired), 5)
        self.assertEqual(
            order,
            [
                ("first_timer", t0 + 10 * SEC_NS, 1),
                ("mid_alert", t0 + 10 * SEC_NS, 1),
                ("second_timer", t0 + 10 * SEC_NS, 1),
                ("first_timer", t0 + 20 * SEC_NS, 2),
                ("second_timer", t0 + 20 * SEC_NS, 2),
            ],
        )
        self.assertEqual(clock.timestamp_ns(), t0 + 25 * SEC_NS)

        # Cancel timer before firing
        cancelled_hits: list[TimerEvent] = []
        clock.set_timer("cancellable", 5 * SEC_NS, cancelled_hits.append)
        self.assertTrue(clock.cancel_timer("cancellable"))
        self.assertFalse(clock.cancel_timer("cancellable"))
        clock.advance_time(t0 + 40 * SEC_NS)
        self.assertEqual(cancelled_hits, [])

    def test_live_clock_offset_and_alert(self) -> None:
        offset = 5 * SEC_NS
        clock = LiveClock(offset_ns=offset)
        now_real = time.time_ns()
        now_live = clock.timestamp_ns()
        self.assertGreaterEqual(now_live - now_real, offset - 500_000_000)

        clock.set_offset_ns(0)
        self.assertEqual(clock.offset_ns, 0)

        fired_evt = threading.Event()
        received: list[TimerEvent] = []

        def _on_alert(ev: TimerEvent) -> None:
            received.append(ev)
            fired_evt.set()

        clock.set_time_alert("quick_alert", clock.timestamp_ns() + 20_000_000, _on_alert)
        self.assertTrue(fired_evt.wait(timeout=2.0))
        self.assertEqual(len(received), 1)
        self.assertEqual(received[0].name, "quick_alert")
        clock.cancel_timers()

    def test_typed_events_immutability_and_causality(self) -> None:
        ts = 1_700_000_100 * SEC_NS
        cbar = CanonicalBar(
            time_sec=1_700_000_100,
            open=100.0,
            high=105.0,
            low=99.0,
            close=104.0,
            volume=500.0,
            source="binance",
            timeframe="1h",
        )
        bar_ev = BarEvent.from_canonical_bar("BTCUSDT", cbar)
        self.assertEqual(bar_ev.to_canonical_bar(), cbar)
        with self.assertRaises(FrozenInstanceError):
            bar_ev.close = 999.0  # type: ignore[misc]

        # All 8 typed event classes instantiate and serialize cleanly
        events = [
            bar_ev,
            TickEvent("BTCUSDT", 104.0, 0.5, ts, ts, side="BUY"),
            QuoteEvent("BTCUSDT", 103.9, 104.1, ts, ts),
            OrderEvent("ord-1", "cid-1", "BTCUSDT", "BUY", "MARKET", "FILLED", 1.0, 1.0, 104.0, ts, ts, strategy_id="s1"),
            PositionEvent("pos-1", "BTCUSDT", "LONG", 1.0, 104.0, 105.0, 1.0, 0.0, "OPENED", ts, ts, strategy_id="s1"),
            AccountEvent("paper:1", "PAPER", "USD", 10000.0, 10001.0, 100.0, 9901.0, 1.0, ts, ts),
            RiskEvent("paper:1", "KILL_SWITCH", "CRITICAL", "Halted", ts, ts, strategy_id="s1"),
            TimerEvent("t1", ts, ts, interval_ns=SEC_NS, count=1),
        ]
        for ev in events:
            payload = ev.payload()
            self.assertEqual(payload["tsEventNs"], ts)
            self.assertEqual(payload["tsInitNs"], ts)

        # Future ts_event_ns > ts_init_ns violates causality
        with self.assertRaises(LookaheadEventError):
            TickEvent("BTCUSDT", 104.0, 1.0, ts_event_ns=ts + 1, ts_init_ns=ts)

    def test_message_bus_patterns_fifo_and_lookahead_guard(self) -> None:
        t0 = 1_700_000_000 * SEC_NS
        clock = TestClock(start_time_ns=t0)
        bus = MessageBus(clock=clock, strict_causality=True)

        seen: list[str] = []
        bus.subscribe("bars.BTCUSDT.1h", lambda _e: seen.append("exact"))
        bus.subscribe("bars.*.1h", lambda _e: seen.append("wildcard_sym"))
        bus.subscribe("bars.*", lambda _e: seen.append("wildcard_all"))
        bus.subscribe("ticks.*", lambda _e: seen.append("ticks_only"))

        bar_now = BarEvent("BTCUSDT", "1h", 1, 2, 1, 2, 10, t0, t0)
        delivered = bus.publish("bars.BTCUSDT.1h", bar_now)
        self.assertEqual(delivered, 3)
        self.assertEqual(seen, ["exact", "wildcard_sym", "wildcard_all"])

        # Future event MUST be rejected with LookaheadEventError (0 future leakage)
        bar_future = BarEvent("BTCUSDT", "1h", 2, 3, 2, 3, 10, t0 + SEC_NS, t0 + SEC_NS)
        with self.assertRaises(LookaheadEventError):
            bus.publish("bars.BTCUSDT.1h", bar_future)
        self.assertEqual(len(seen), 3)

        # Once clock advances, the exact same event is accepted
        clock.advance_time(t0 + SEC_NS)
        delivered2 = bus.publish("bars.BTCUSDT.1h", bar_future)
        self.assertEqual(delivered2, 3)
        self.assertEqual(len(seen), 6)

    def test_actor_state_machine_and_sibling_fault_isolation(self) -> None:
        t0 = 1_700_000_000 * SEC_NS
        clock = TestClock(start_time_ns=t0)
        captured_errors: list[SubscriberError] = []
        bus = MessageBus(clock=clock, on_error=captured_errors.append)

        bad_actor = _RecordingActor("bad_actor", clock=clock, message_bus=bus, fail_on_close=200.0)
        good_actor = _RecordingActor("good_actor", clock=clock, message_bus=bus)

        self.assertEqual(bad_actor.state, ActorState.INITIALIZED)
        # Cannot stop directly from INITIALIZED
        with self.assertRaises(InvalidStateTransitionError):
            bad_actor.stop()

        bad_actor.initialize()
        self.assertEqual(bad_actor.state, ActorState.READY)
        bad_actor.start()
        good_actor.start()
        self.assertEqual(bad_actor.state, ActorState.RUNNING)
        self.assertEqual(good_actor.state, ActorState.RUNNING)

        # Bar 1: both receive normally
        t1 = t0 + 10 * SEC_NS
        clock.advance_time(t1)
        bus.publish("bars.BTCUSDT.1m", BarEvent("BTCUSDT", "1m", 100, 101, 99, 100.0, 1, t1, t1))

        # Bar 2: bad_actor raises -> transitions to FAULTED; good_actor still receives Bar 2!
        t2 = t0 + 20 * SEC_NS
        clock.advance_time(t2)
        bus.publish("bars.BTCUSDT.1m", BarEvent("BTCUSDT", "1m", 199, 201, 198, 200.0, 1, t2, t2))

        self.assertEqual(bad_actor.state, ActorState.FAULTED)
        self.assertIsInstance(bad_actor.fault_exception, RuntimeError)
        self.assertEqual(good_actor.state, ActorState.RUNNING)
        self.assertEqual(len(captured_errors), 1)

        # Bar 3: bad_actor was auto-unsubscribed; good_actor continues uninterrupted
        t3 = t0 + 30 * SEC_NS
        clock.advance_time(t3)
        bus.publish("bars.BTCUSDT.1m", BarEvent("BTCUSDT", "1m", 200, 205, 199, 204.0, 1, t3, t3))

        good_bars = [entry["close"] for entry in good_actor.log if entry.get("kind") == "bar"]
        bad_bars = [entry["close"] for entry in bad_actor.log if entry.get("kind") == "bar"]
        self.assertEqual(good_bars, [100.0, 200.0, 204.0])
        self.assertEqual(bad_bars, [100.0])

        # Stop good_actor and verify auto-unsubscribe
        good_actor.stop()
        self.assertEqual(good_actor.state, ActorState.STOPPED)
        self.assertEqual(bus.subscription_count(), 0)

        # Reset FAULTED actor -> INITIALIZED
        bad_actor.reset()
        self.assertEqual(bad_actor.state, ActorState.INITIALIZED)
        self.assertIsNone(bad_actor.fault_exception)

    def test_byte_for_byte_determinism_benchmark(self) -> None:
        run1 = _run_deterministic_simulation()
        run2 = _run_deterministic_simulation()
        self.assertEqual(run1, run2)
        digest1 = hashlib.sha256(run1).hexdigest()
        digest2 = hashlib.sha256(run2).hexdigest()
        self.assertEqual(digest1, digest2)
        print(f"BENCH_ISSUE41_DETERMINISM=PASS sha256={digest1} bytes={len(run1)}")


if __name__ == "__main__":
    unittest.main()
