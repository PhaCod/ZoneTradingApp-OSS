"""Abstract Clock with deterministic TestClock (backtest) and UTC LiveClock (live/paper)."""

from __future__ import annotations

import heapq
import threading
import time
from abc import ABC, abstractmethod
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone

from zonetrading_sdk.runtime.events import TimerEvent

TimerCallback = Callable[[TimerEvent], None]
_NS_PER_SEC = 1_000_000_000


class Clock(ABC):
    """Unified clock abstraction shared by Backtest, Paper, and Live runtimes."""

    @abstractmethod
    def timestamp_ns(self) -> int:
        """Return current UTC timestamp in nanoseconds."""

    def timestamp_ms(self) -> int:
        """Return current UTC timestamp in milliseconds."""
        return self.timestamp_ns() // 1_000_000

    def timestamp_sec(self) -> float:
        """Return current UTC timestamp in seconds."""
        return self.timestamp_ns() / _NS_PER_SEC

    def utc_now(self) -> datetime:
        """Return current UTC ``datetime`` derived strictly from ``timestamp_ns()``."""
        ns = self.timestamp_ns()
        sec, rem_ns = divmod(ns, _NS_PER_SEC)
        return datetime.fromtimestamp(sec, tz=timezone.utc).replace(
            microsecond=rem_ns // 1_000
        )

    @abstractmethod
    def set_timer(
        self,
        name: str,
        interval_ns: int,
        callback: TimerCallback,
        *,
        start_time_ns: int | None = None,
        stop_time_ns: int | None = None,
    ) -> None:
        """Schedule a repeating timer firing every ``interval_ns`` nanoseconds."""

    @abstractmethod
    def set_time_alert(
        self,
        name: str,
        alert_time_ns: int,
        callback: TimerCallback,
    ) -> None:
        """Schedule a one-shot time alert at ``alert_time_ns``."""

    @abstractmethod
    def cancel_timer(self, name: str) -> bool:
        """Cancel a named timer or alert. Returns True if an active timer was cancelled."""

    @abstractmethod
    def cancel_timers(self) -> None:
        """Cancel all active timers and alerts."""


@dataclass
class _ScheduledEntry:
    name: str
    scheduled_ns: int
    reg_seq: int
    callback: TimerCallback
    interval_ns: int | None = None
    stop_time_ns: int | None = None
    count: int = 0
    cancelled: bool = False


class TestClock(Clock):
    """Deterministic simulated clock for backtesting and replay.

    Time ONLY advances monotonically via ``advance_time(to_time_ns)``.
    Has zero dependency on wall-clock ``time.time()`` or ``datetime.now()``.
    """

    def __init__(self, start_time_ns: int = 0) -> None:
        if not isinstance(start_time_ns, int) or isinstance(start_time_ns, bool) or start_time_ns < 0:
            raise ValueError(f"start_time_ns must be a non-negative int, got {start_time_ns!r}.")
        self._now_ns: int = start_time_ns
        self._reg_seq: int = 0
        # Heap items: (scheduled_ns, reg_seq, entry)
        self._heap: list[tuple[int, int, _ScheduledEntry]] = []
        self._active: dict[str, _ScheduledEntry] = {}

    def timestamp_ns(self) -> int:
        return self._now_ns

    def timer_names(self) -> tuple[str, ...]:
        return tuple(self._active.keys())

    def set_timer(
        self,
        name: str,
        interval_ns: int,
        callback: TimerCallback,
        *,
        start_time_ns: int | None = None,
        stop_time_ns: int | None = None,
    ) -> None:
        clean_name = str(name or "").strip()
        if not clean_name:
            raise ValueError("Timer name must be non-empty.")
        if not isinstance(interval_ns, int) or isinstance(interval_ns, bool) or interval_ns <= 0:
            raise ValueError(f"interval_ns must be a positive int, got {interval_ns!r}.")

        first_fire = self._now_ns + interval_ns if start_time_ns is None else int(start_time_ns)
        if first_fire < self._now_ns:
            raise ValueError(
                f"Cannot schedule timer '{clean_name}' in the past: "
                f"start_time_ns={first_fire} < now={self._now_ns}."
            )
        if stop_time_ns is not None and int(stop_time_ns) < first_fire:
            self.cancel_timer(clean_name)
            return

        self.cancel_timer(clean_name)
        self._reg_seq += 1
        entry = _ScheduledEntry(
            name=clean_name,
            scheduled_ns=first_fire,
            reg_seq=self._reg_seq,
            callback=callback,
            interval_ns=interval_ns,
            stop_time_ns=int(stop_time_ns) if stop_time_ns is not None else None,
        )
        self._active[clean_name] = entry
        heapq.heappush(self._heap, (entry.scheduled_ns, entry.reg_seq, entry))

    def set_time_alert(
        self,
        name: str,
        alert_time_ns: int,
        callback: TimerCallback,
    ) -> None:
        clean_name = str(name or "").strip()
        if not clean_name:
            raise ValueError("Alert name must be non-empty.")
        target = int(alert_time_ns)
        if target < self._now_ns:
            raise ValueError(
                f"Cannot schedule alert '{clean_name}' in the past: "
                f"alert_time_ns={target} < now={self._now_ns}."
            )
        self.cancel_timer(clean_name)
        self._reg_seq += 1
        entry = _ScheduledEntry(
            name=clean_name,
            scheduled_ns=target,
            reg_seq=self._reg_seq,
            callback=callback,
            interval_ns=None,
            stop_time_ns=target,
        )
        self._active[clean_name] = entry
        heapq.heappush(self._heap, (entry.scheduled_ns, entry.reg_seq, entry))

    def cancel_timer(self, name: str) -> bool:
        entry = self._active.pop(name, None)
        if entry is None:
            return False
        entry.cancelled = True
        return True

    def cancel_timers(self) -> None:
        for entry in self._active.values():
            entry.cancelled = True
        self._active.clear()
        self._heap.clear()

    def advance_time(self, to_time_ns: int) -> list[TimerEvent]:
        """Advance clock monotonically to ``to_time_ns`` and fire all due timers/alerts."""
        target = int(to_time_ns)
        if target < self._now_ns:
            raise ValueError(
                f"TestClock cannot move backwards: to_time_ns={target} < now={self._now_ns}."
            )

        fired: list[TimerEvent] = []
        while self._heap and self._heap[0][0] <= target:
            scheduled_ns, reg_seq, entry = heapq.heappop(self._heap)
            if entry.cancelled:
                continue
            if self._active.get(entry.name) is not entry:
                continue

            self._now_ns = scheduled_ns
            entry.count += 1
            event = TimerEvent(
                name=entry.name,
                ts_event_ns=scheduled_ns,
                ts_init_ns=scheduled_ns,
                interval_ns=entry.interval_ns,
                count=entry.count,
            )

            # Reschedule before callback so callback can cancel/replace cleanly
            if entry.interval_ns is not None:
                next_fire = scheduled_ns + entry.interval_ns
                if entry.stop_time_ns is None or next_fire <= entry.stop_time_ns:
                    entry.scheduled_ns = next_fire
                    heapq.heappush(self._heap, (next_fire, reg_seq, entry))
                else:
                    self._active.pop(entry.name, None)
            else:
                self._active.pop(entry.name, None)

            fired.append(event)
            entry.callback(event)

        self._now_ns = target
        return fired


class LiveClock(Clock):
    """Real UTC clock with optional broker sync ``offset_ns`` and daemon timer support."""

    def __init__(self, offset_ns: int = 0) -> None:
        self._offset_ns: int = int(offset_ns)
        self._lock = threading.RLock()
        self._timers: dict[str, threading.Timer] = {}
        self._counts: dict[str, int] = {}

    @property
    def offset_ns(self) -> int:
        with self._lock:
            return self._offset_ns

    def set_offset_ns(self, offset_ns: int) -> None:
        with self._lock:
            self._offset_ns = int(offset_ns)

    def timestamp_ns(self) -> int:
        with self._lock:
            return time.time_ns() + self._offset_ns

    def timer_names(self) -> tuple[str, ...]:
        with self._lock:
            return tuple(self._timers.keys())

    def set_timer(
        self,
        name: str,
        interval_ns: int,
        callback: TimerCallback,
        *,
        start_time_ns: int | None = None,
        stop_time_ns: int | None = None,
    ) -> None:
        clean_name = str(name or "").strip()
        if not clean_name:
            raise ValueError("Timer name must be non-empty.")
        if not isinstance(interval_ns, int) or isinstance(interval_ns, bool) or interval_ns <= 0:
            raise ValueError(f"interval_ns must be a positive int, got {interval_ns!r}.")

        now = self.timestamp_ns()
        first_fire = now + interval_ns if start_time_ns is None else int(start_time_ns)
        if stop_time_ns is not None and int(stop_time_ns) < first_fire:
            self.cancel_timer(clean_name)
            return

        with self._lock:
            self.cancel_timer(clean_name)
            self._counts[clean_name] = 0
            self._schedule_live_locked(
                name=clean_name,
                fire_ns=first_fire,
                interval_ns=interval_ns,
                stop_time_ns=int(stop_time_ns) if stop_time_ns is not None else None,
                callback=callback,
            )

    def set_time_alert(
        self,
        name: str,
        alert_time_ns: int,
        callback: TimerCallback,
    ) -> None:
        clean_name = str(name or "").strip()
        if not clean_name:
            raise ValueError("Alert name must be non-empty.")
        target = int(alert_time_ns)
        with self._lock:
            self.cancel_timer(clean_name)
            self._counts[clean_name] = 0
            self._schedule_live_locked(
                name=clean_name,
                fire_ns=target,
                interval_ns=None,
                stop_time_ns=target,
                callback=callback,
            )

    def _schedule_live_locked(
        self,
        *,
        name: str,
        fire_ns: int,
        interval_ns: int | None,
        stop_time_ns: int | None,
        callback: TimerCallback,
    ) -> None:
        delay_sec = max(0.0, (fire_ns - self.timestamp_ns()) / _NS_PER_SEC)

        def _fire() -> None:
            with self._lock:
                if name not in self._timers:
                    return
                count = self._counts.get(name, 0) + 1
                self._counts[name] = count
                now_ns = self.timestamp_ns()
                ts_event = min(fire_ns, now_ns)
                if interval_ns is not None:
                    next_fire = fire_ns + interval_ns
                    if stop_time_ns is None or next_fire <= stop_time_ns:
                        self._schedule_live_locked(
                            name=name,
                            fire_ns=next_fire,
                            interval_ns=interval_ns,
                            stop_time_ns=stop_time_ns,
                            callback=callback,
                        )
                    else:
                        self._timers.pop(name, None)
                        self._counts.pop(name, None)
                else:
                    self._timers.pop(name, None)
                    self._counts.pop(name, None)

            event = TimerEvent(
                name=name,
                ts_event_ns=ts_event,
                ts_init_ns=now_ns,
                interval_ns=interval_ns,
                count=count,
            )
            callback(event)

        timer = threading.Timer(delay_sec, _fire)
        timer.daemon = True
        self._timers[name] = timer
        timer.start()

    def cancel_timer(self, name: str) -> bool:
        with self._lock:
            timer = self._timers.pop(name, None)
            self._counts.pop(name, None)
            if timer is None:
                return False
            timer.cancel()
            return True

    def cancel_timers(self) -> None:
        with self._lock:
            for timer in self._timers.values():
                timer.cancel()
            self._timers.clear()
            self._counts.clear()


__all__ = [
    "Clock",
    "LiveClock",
    "TestClock",
    "TimerCallback",
]
