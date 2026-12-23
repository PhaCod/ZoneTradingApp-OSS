"""Issue #57: Shared Provider Resilience Layer (Rate Limiter, Circuit Breaker, Clock Sync).

Inspired by Hummingbot's AsyncThrottler & exchange resilience patterns.
Pure Python stdlib, thread-safe via ``threading.Lock()`` and isolated per provider_id.
"""

from __future__ import annotations

import random
import threading
import time
from typing import Any, Callable, Mapping

from zonetrading_sdk.errors import BrokerUnavailableError, RateLimitedError


class WeightAwareRateLimiter:
    """Per-provider weight-aware token bucket respecting ``X-MBX-USED-WEIGHT-1M`` & ``Retry-After``."""

    def __init__(
        self,
        provider_id: str,
        *,
        weight_limit_per_min: int = 1200,
        safety_ratio: float = 0.9,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self.provider_id = str(provider_id)
        self.weight_limit_per_min = max(1, int(weight_limit_per_min))
        self.safety_ratio = max(0.1, min(1.0, float(safety_ratio)))
        self._clock = clock or time.monotonic
        self._lock = threading.Lock()
        self._window_start = self._clock()
        self._used_weight = 0
        self._blocked_until = 0.0

    def _roll_window_locked(self, now: float) -> None:
        if now - self._window_start >= 60.0:
            self._window_start = now
            self._used_weight = 0

    def acquire(self, weight: int = 1) -> None:
        """Reserve ``weight`` units or raise ``RateLimitedError`` (HTTP 429) if throttled."""
        now = self._clock()
        cost = max(1, int(weight))
        with self._lock:
            self._roll_window_locked(now)
            if now < self._blocked_until:
                retry_after = max(0.05, self._blocked_until - now)
                raise RateLimitedError(
                    f"Provider '{self.provider_id}' rate-limited; retry after {retry_after:.2f}s.",
                    retry_after=retry_after,
                    extra={"providerId": self.provider_id},
                )
            cap = int(self.weight_limit_per_min * self.safety_ratio)
            if self._used_weight + cost > cap:
                retry_after = max(0.1, 60.0 - (now - self._window_start))
                raise RateLimitedError(
                    f"Provider '{self.provider_id}' weight budget exhausted ({self._used_weight}/{cap}).",
                    retry_after=retry_after,
                    extra={"providerId": self.provider_id, "usedWeight": self._used_weight},
                )
            self._used_weight += cost

    def observe_headers(
        self,
        headers: Mapping[str, Any] | None,
        *,
        status_code: int = 200,
    ) -> None:
        """Update live weight usage or Retry-After block from upstream HTTP response headers."""
        if not headers and status_code not in (418, 429):
            return
        now = self._clock()
        lowered = {str(k).lower(): str(v) for k, v in (headers or {}).items()}
        with self._lock:
            self._roll_window_locked(now)
            used_hdr = lowered.get("x-mbx-used-weight-1m") or lowered.get("x-mbx-used-weight")
            if used_hdr:
                try:
                    self._used_weight = max(self._used_weight, int(float(used_hdr)))
                except ValueError:
                    pass
            if status_code in (418, 429):
                retry_raw = lowered.get("retry-after", "10")
                try:
                    retry_sec = max(0.5, float(retry_raw))
                except ValueError:
                    retry_sec = 10.0
                self._blocked_until = max(self._blocked_until, now + retry_sec)

    def snapshot(self) -> dict[str, Any]:
        now = self._clock()
        with self._lock:
            self._roll_window_locked(now)
            return {
                "providerId": self.provider_id,
                "usedWeight": self._used_weight,
                "weightLimitPerMin": self.weight_limit_per_min,
                "blockedSecondsRemaining": round(max(0.0, self._blocked_until - now), 3),
            }


class ProviderCircuitBreaker:
    """Per-provider circuit breaker (CLOSED -> OPEN -> HALF_OPEN -> CLOSED) with backoff + jitter."""

    def __init__(
        self,
        provider_id: str,
        *,
        failure_threshold: int = 3,
        base_backoff_sec: float = 2.0,
        max_backoff_sec: float = 60.0,
        jitter_ratio: float = 0.2,
        clock: Callable[[], float] | None = None,
        rng: Callable[[], float] | None = None,
    ) -> None:
        self.provider_id = str(provider_id)
        self.failure_threshold = max(1, int(failure_threshold))
        self.base_backoff_sec = max(0.05, float(base_backoff_sec))
        self.max_backoff_sec = max(self.base_backoff_sec, float(max_backoff_sec))
        self.jitter_ratio = max(0.0, min(0.5, float(jitter_ratio)))
        self._clock = clock or time.monotonic
        self._rng = rng or random.random
        self._lock = threading.Lock()
        self._state = "CLOSED"
        self._consecutive_failures = 0
        self._trip_count = 0
        self._open_until = 0.0

    @property
    def state(self) -> str:
        now = self._clock()
        with self._lock:
            if self._state == "OPEN" and now >= self._open_until:
                return "HALF_OPEN"
            return self._state

    def before_call(self) -> None:
        now = self._clock()
        with self._lock:
            if self._state == "OPEN":
                if now < self._open_until:
                    remaining = max(0.05, self._open_until - now)
                    raise BrokerUnavailableError(
                        f"Circuit breaker OPEN for provider '{self.provider_id}' ({remaining:.2f}s remaining).",
                        extra={"providerId": self.provider_id, "retryAfterSeconds": round(remaining, 3)},
                    )
                self._state = "HALF_OPEN"

    def record_success(self) -> None:
        with self._lock:
            self._state = "CLOSED"
            self._consecutive_failures = 0
            self._trip_count = 0
            self._open_until = 0.0

    def record_failure(self) -> str:
        now = self._clock()
        with self._lock:
            self._consecutive_failures += 1
            if self._state == "HALF_OPEN" or self._consecutive_failures >= self.failure_threshold:
                self._trip_count += 1
                backoff = min(
                    self.max_backoff_sec,
                    self.base_backoff_sec * (2 ** (self._trip_count - 1)),
                )
                jitter = backoff * self.jitter_ratio * self._rng()
                self._state = "OPEN"
                self._open_until = now + backoff + jitter
            return self._state

    def snapshot(self) -> dict[str, Any]:
        now = self._clock()
        with self._lock:
            st = "HALF_OPEN" if (self._state == "OPEN" and now >= self._open_until) else self._state
            return {
                "providerId": self.provider_id,
                "state": st,
                "consecutiveFailures": self._consecutive_failures,
                "openSecondsRemaining": round(max(0.0, self._open_until - now), 3),
            }


class ClockSync:
    """Periodic server-time offset synchronizer to prevent ``-1021`` timestamp drift errors."""

    def __init__(
        self,
        provider_id: str,
        *,
        fetcher: Callable[[], int] | None = None,
        sync_interval_sec: float = 300.0,
        local_time_ms: Callable[[], int] | None = None,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self.provider_id = str(provider_id)
        self._fetcher = fetcher
        self.sync_interval_sec = max(1.0, float(sync_interval_sec))
        self._local_time_ms = local_time_ms or (lambda: int(time.time() * 1000))
        self._clock = clock or time.monotonic
        self._lock = threading.Lock()
        self._offset_ms = 0
        self._last_sync = 0.0

    @property
    def offset_ms(self) -> int:
        with self._lock:
            return self._offset_ms

    def sync(self, *, force: bool = False) -> int:
        now = self._clock()
        with self._lock:
            if not force and self._last_sync > 0 and (now - self._last_sync) < self.sync_interval_sec:
                return self._offset_ms
        if self._fetcher is None:
            return self.offset_ms
        t0 = self._local_time_ms()
        server_ms = int(self._fetcher())
        t1 = self._local_time_ms()
        midpoint = (t0 + t1) // 2
        offset = server_ms - midpoint
        with self._lock:
            self._offset_ms = offset
            self._last_sync = self._clock()
            return self._offset_ms

    def synced_timestamp_ms(self) -> int:
        if self._fetcher is not None:
            self.sync(force=False)
        return self._local_time_ms() + self.offset_ms
