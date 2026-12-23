"""Deployment-level Circuit Breaker with consecutive-error & stale-feed protection (Issue #10)."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
import threading
import time
from typing import Any


@dataclass(frozen=True)
class CircuitBreakerConfig:
    """Configuration for ``DeploymentCircuitBreaker``."""

    max_consecutive_errors: int = 3
    max_stale_feed_sec: float = 30.0
    max_memory_mb: float = 512.0

    def __post_init__(self) -> None:
        if self.max_consecutive_errors < 1:
            raise ValueError("max_consecutive_errors must be >= 1.")
        if self.max_stale_feed_sec <= 0:
            raise ValueError("max_stale_feed_sec must be > 0.")
        if self.max_memory_mb <= 0:
            raise ValueError("max_memory_mb must be > 0.")


class DeploymentCircuitBreaker:
    """Thread-safe per-deployment circuit breaker.

    Auto-halts the deployment when:
    - ``consecutive_errors >= max_consecutive_errors``
    - ``now - last_feed_ts > max_stale_feed_sec`` (stale market feed)
    - Explicit trip (e.g. memory limit exceeded, kill switch, or emergency halt).
    """

    def __init__(
        self,
        deployment_id: str,
        config: CircuitBreakerConfig | None = None,
        *,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self.deployment_id = str(deployment_id)
        self.config = config or CircuitBreakerConfig()
        self._clock: Callable[[], float] = clock or time.monotonic
        self._lock = threading.RLock()

        now = float(self._clock())
        self.halted: bool = False
        self.halt_code: str = ""
        self.halt_reason: str = ""
        self.tripped_at: float | None = None
        self.consecutive_errors: int = 0
        self.total_errors: int = 0
        self.last_error: str | None = None
        self.last_feed_ts: float = now

    def record_feed_tick(self, ts: float | None = None) -> None:
        with self._lock:
            now = float(self._clock())
            feed_ts = float(ts) if ts is not None else now
            if feed_ts > self.last_feed_ts:
                self.last_feed_ts = feed_ts
            elif ts is None:
                self.last_feed_ts = now

    def check_feed_freshness(
        self,
        *,
        feed_ts: float | None = None,
        now: float | None = None,
    ) -> tuple[bool, str | None]:
        """Verify feed is not stale; trips circuit breaker if stale."""
        with self._lock:
            if self.halted:
                return False, self.halt_reason
            current = float(self._clock()) if now is None else float(now)
            # Check gap since last recorded feed tick
            age_since_last = current - self.last_feed_ts
            if age_since_last > self.config.max_stale_feed_sec:
                self._trip_locked(
                    "stale_feed",
                    (
                        f"Stale market feed for deployment '{self.deployment_id}': "
                        f"{age_since_last:.3f}s > max_stale_feed_sec={self.config.max_stale_feed_sec:.3f}s."
                    ),
                    now=current,
                )
                return False, self.halt_reason
            # Also check incoming tick timestamp if explicitly supplied
            if feed_ts is not None:
                tick_age = current - float(feed_ts)
                if tick_age > self.config.max_stale_feed_sec:
                    self._trip_locked(
                        "stale_feed",
                        (
                            f"Incoming market feed tick is stale for '{self.deployment_id}': "
                            f"{tick_age:.3f}s > max_stale_feed_sec={self.config.max_stale_feed_sec:.3f}s."
                        ),
                        now=current,
                    )
                    return False, self.halt_reason
            return True, None

    def check_health(self, now: float | None = None) -> tuple[bool, str | None]:
        return self.check_feed_freshness(now=now)

    def record_success(self) -> None:
        with self._lock:
            self.consecutive_errors = 0

    def record_error(self, reason: str = "worker_error") -> bool:
        with self._lock:
            now = float(self._clock())
            self.consecutive_errors += 1
            self.total_errors += 1
            self.last_error = str(reason or "worker_error")
            if self.consecutive_errors >= self.config.max_consecutive_errors:
                self._trip_locked(
                    "consecutive_errors",
                    (
                        f"Deployment '{self.deployment_id}' halted after "
                        f"{self.consecutive_errors}/{self.config.max_consecutive_errors} "
                        f"consecutive errors (last: {self.last_error})."
                    ),
                    now=now,
                )
            return self.halted

    def trip(self, code: str, reason: str) -> None:
        with self._lock:
            self._trip_locked(code, reason, now=float(self._clock()))

    def _trip_locked(self, code: str, reason: str, *, now: float) -> None:
        self.halted = True
        self.halt_code = str(code or "circuit_breaker_tripped")
        self.halt_reason = str(reason or "Circuit breaker tripped.")
        self.tripped_at = now

    def reset(self) -> None:
        with self._lock:
            now = float(self._clock())
            self.halted = False
            self.halt_code = ""
            self.halt_reason = ""
            self.tripped_at = None
            self.consecutive_errors = 0
            self.last_feed_ts = now

    def status(self, now: float | None = None) -> dict[str, Any]:
        with self._lock:
            current = float(self._clock()) if now is None else float(now)
            feed_age = max(0.0, current - self.last_feed_ts)
            return {
                "deploymentId": self.deployment_id,
                "halted": self.halted,
                "haltCode": self.halt_code,
                "haltReason": self.halt_reason,
                "trippedAt": self.tripped_at,
                "consecutiveErrors": self.consecutive_errors,
                "totalErrors": self.total_errors,
                "lastError": self.last_error,
                "lastFeedTs": self.last_feed_ts,
                "feedAgeSec": round(feed_age, 4),
                "maxConsecutiveErrors": self.config.max_consecutive_errors,
                "maxStaleFeedSec": self.config.max_stale_feed_sec,
                "maxMemoryMb": self.config.max_memory_mb,
            }
