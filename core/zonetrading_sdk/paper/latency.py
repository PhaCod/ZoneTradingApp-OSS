"""Deterministic order latency model for paper and backtest simulation."""

from __future__ import annotations

import heapq
import math
import random
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Literal

if TYPE_CHECKING:
    from zonetrading_sdk.runtime.clock import Clock

LatencyAction = Literal["insert", "modify", "cancel"]
_NS_PER_MS = 1_000_000


@dataclass(frozen=True)
class InFlightOrderAction:
    """Represents an order lifecycle action currently in transit to the venue."""

    seq: int
    order_id: str
    action: LatencyAction
    submit_ts_ns: int
    effective_ts_ns: int
    payload: Any = None


class LatencyModel:
    """Models one-way order network/venue latency with optional deterministic jitter.

    Every order action (``insert``, ``modify``, ``cancel``) submitted at
    ``submit_ts_ns`` becomes effective at::

        effective_ts_ns = submit_ts_ns + latency_ns

    where ``latency_ns = round((base_ms + jitter) * 1_000_000)`` and ``jitter``
    is sampled deterministically from ``[0.0, jitter_ms]`` using a dedicated
    seeded RNG. An order or action cannot activate or fill on any tick/bar with
    ``ts_ns < effective_ts_ns``.
    """

    def __init__(
        self,
        *,
        insert_latency_ms: float = 0.0,
        modify_latency_ms: float = 0.0,
        cancel_latency_ms: float = 0.0,
        jitter_ms: float = 0.0,
        seed: int | None = None,
        clock: Clock | None = None,
    ) -> None:
        for name, val in (
            ("insert_latency_ms", insert_latency_ms),
            ("modify_latency_ms", modify_latency_ms),
            ("cancel_latency_ms", cancel_latency_ms),
            ("jitter_ms", jitter_ms),
        ):
            if not math.isfinite(val) or val < 0.0:
                raise ValueError(f"{name} must be a finite non-negative number, got {val!r}.")

        self.insert_latency_ms: float = float(insert_latency_ms)
        self.modify_latency_ms: float = float(modify_latency_ms)
        self.cancel_latency_ms: float = float(cancel_latency_ms)
        self.jitter_ms: float = float(jitter_ms)
        self.seed: int | None = seed
        self.clock: Clock | None = clock

        self._rng: random.Random = random.Random(seed)
        self._seq: int = 0
        self._heap: list[tuple[int, int, InFlightOrderAction]] = []

    def reset(self) -> None:
        """Reset RNG state and clear all tracked in-flight actions."""
        self._rng = random.Random(self.seed)
        self._seq = 0
        self._heap.clear()

    def base_latency_ms(self, action: LatencyAction) -> float:
        """Return configured base latency in milliseconds for ``action``."""
        if action == "insert":
            return self.insert_latency_ms
        if action == "modify":
            return self.modify_latency_ms
        if action == "cancel":
            return self.cancel_latency_ms
        raise ValueError(f"Unsupported latency action: {action!r}")

    def sample_latency_ns(self, action: LatencyAction) -> int:
        """Sample deterministic latency in nanoseconds for ``action``."""
        base_ms = self.base_latency_ms(action)
        jitter = self._rng.uniform(0.0, self.jitter_ms) if self.jitter_ms > 0.0 else 0.0
        return int(round((base_ms + jitter) * _NS_PER_MS))

    def compute_effective_ts_ns(
        self,
        submit_ts_ns: int | None,
        action: LatencyAction,
    ) -> int:
        """Compute ``effective_ts_ns = submit_ts_ns + sample_latency_ns(action)``."""
        ts = self._resolve_ts_ns(submit_ts_ns)
        return ts + self.sample_latency_ns(action)

    def _resolve_ts_ns(self, ts_ns: int | None) -> int:
        if ts_ns is not None:
            return int(ts_ns)
        if self.clock is not None:
            return self.clock.timestamp_ns()
        raise ValueError(
            "Timestamp ts_ns must be provided when LatencyModel has no attached clock."
        )

    @staticmethod
    def is_ready(effective_ts_ns: int, current_ts_ns: int) -> bool:
        """Return True iff ``current_ts_ns >= effective_ts_ns``."""
        return int(current_ts_ns) >= int(effective_ts_ns)

    def schedule(
        self,
        order_id: str,
        action: LatencyAction,
        submit_ts_ns: int | None = None,
        payload: Any = None,
    ) -> InFlightOrderAction:
        """Track an in-flight order action until ``effective_ts_ns``."""
        ts = self._resolve_ts_ns(submit_ts_ns)
        eff_ts = ts + self.sample_latency_ns(action)
        self._seq += 1
        item = InFlightOrderAction(
            seq=self._seq,
            order_id=order_id,
            action=action,
            submit_ts_ns=ts,
            effective_ts_ns=eff_ts,
            payload=payload,
        )
        heapq.heappush(self._heap, (eff_ts, self._seq, item))
        return item

    def pop_ready(self, current_ts_ns: int | None = None) -> list[InFlightOrderAction]:
        """Pop and return all in-flight actions with ``effective_ts_ns <= current_ts_ns``."""
        now_ns = self._resolve_ts_ns(current_ts_ns)
        ready: list[InFlightOrderAction] = []
        while self._heap and self._heap[0][0] <= now_ns:
            _, _, item = heapq.heappop(self._heap)
            ready.append(item)
        return ready

    def peek_next_ts_ns(self) -> int | None:
        """Return the earliest ``effective_ts_ns`` among in-flight actions, or None."""
        if not self._heap:
            return None
        return self._heap[0][0]

    def pending_actions(
        self, order_id: str | None = None
    ) -> list[InFlightOrderAction]:
        """Return all currently in-flight actions ordered by ``(effective_ts_ns, seq)``."""
        items = sorted(self._heap, key=lambda entry: (entry[0], entry[1]))
        if order_id is None:
            return [entry[2] for entry in items]
        return [entry[2] for entry in items if entry[2].order_id == order_id]

    def has_in_flight(self, order_id: str | None = None) -> bool:
        """Return True if any action (optionally for ``order_id``) is in flight."""
        if order_id is None:
            return bool(self._heap)
        return any(entry[2].order_id == order_id for entry in self._heap)


__all__ = [
    "InFlightOrderAction",
    "LatencyAction",
    "LatencyModel",
]
