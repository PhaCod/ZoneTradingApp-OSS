"""Deployment-level Circuit Breaker with consecutive-error & stale-feed protection (Issue #10)."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
import threading
import time
from typing import Any

from zonetrading_sdk.symbology import ExchangeCalendar


def validate_calendar_exchange(exchange: str | None) -> str | None:
    """Validate optional ``calendar_exchange`` against ``ExchangeCalendar`` aliases."""
    if exchange is None:
        return None
    cleaned = str(exchange).strip()
    if not cleaned:
        return None
    try:
        ExchangeCalendar()._normalize_exchange(cleaned)
    except KeyError as exc:
        raise ValueError(f"Unsupported calendar_exchange '{cleaned}'.") from exc
    return cleaned


@dataclass(frozen=True)
class CircuitBreakerConfig:
    """Configuration for ``DeploymentCircuitBreaker``."""

    max_consecutive_errors: int = 3
    max_stale_feed_sec: float = 30.0
    max_memory_mb: float = 512.0
    calendar_exchange: str | None = None
    session_aware_stale_check: bool = True
    session_open_grace_sec: float = 30.0

    def __post_init__(self) -> None:
        if self.max_consecutive_errors < 1:
            raise ValueError("max_consecutive_errors must be >= 1.")
        if self.max_stale_feed_sec <= 0:
            raise ValueError("max_stale_feed_sec must be > 0.")
        if self.max_memory_mb <= 0:
            raise ValueError("max_memory_mb must be > 0.")
        if self.session_open_grace_sec < 0:
            raise ValueError("session_open_grace_sec must be >= 0.")
        if self.calendar_exchange is not None:
            object.__setattr__(
                self,
                "calendar_exchange",
                validate_calendar_exchange(self.calendar_exchange),
            )


class DeploymentCircuitBreaker:
    """Thread-safe per-deployment circuit breaker.

    Auto-halts the deployment when:
    - ``consecutive_errors >= max_consecutive_errors``
    - ``now - last_feed_ts > max_stale_feed_sec`` (stale market feed)
    - Explicit trip (e.g. memory limit exceeded, kill switch, or emergency halt).

    When ``session_aware_stale_check=True`` and ``calendar_exchange`` is set,
    stale-feed detection pauses while ``ExchangeCalendar.is_open`` is ``False``
    and applies a ``session_open_grace_sec`` grace window after a closed -> open
    transition before enforcing ``max_stale_feed_sec``.
    """

    def __init__(
        self,
        deployment_id: str,
        config: CircuitBreakerConfig | None = None,
        *,
        clock: Callable[[], float] | None = None,
        wall_clock: Callable[[], datetime] | None = None,
        calendar: ExchangeCalendar | None = None,
    ) -> None:
        self.deployment_id = str(deployment_id)
        self.config = config or CircuitBreakerConfig()
        self._clock: Callable[[], float] = clock or time.monotonic
        self._wall_clock: Callable[[], datetime] = wall_clock or (
            lambda: datetime.now(timezone.utc)
        )
        self._calendar: ExchangeCalendar = calendar or ExchangeCalendar()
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
        self.feed_status: str = "active"
        self._was_market_closed: bool = False
        self._session_open_at: float | None = None

    def _normalized_exchange(self) -> str | None:
        if not self.config.session_aware_stale_check:
            return None
        ex = (self.config.calendar_exchange or "").strip()
        return ex or None

    def _resolve_now_dt(self, now_dt: datetime | None) -> datetime:
        dt = now_dt if now_dt is not None else self._wall_clock()
        if dt.tzinfo is None:
            return dt.replace(tzinfo=timezone.utc)
        return dt

    def record_feed_tick(self, ts: float | None = None) -> None:
        with self._lock:
            now = float(self._clock())
            feed_ts = float(ts) if ts is not None else now
            if feed_ts > self.last_feed_ts:
                self.last_feed_ts = feed_ts
            elif ts is None:
                self.last_feed_ts = now
            if self._session_open_at is not None and (
                ts is None or feed_ts >= self._session_open_at
            ):
                self._session_open_at = None
            self.feed_status = "active"

    def check_feed_freshness(
        self,
        *,
        feed_ts: float | None = None,
        now: float | None = None,
        now_dt: datetime | None = None,
    ) -> tuple[bool, str | None]:
        """Verify feed is not stale; trips circuit breaker if stale."""
        with self._lock:
            if self.halted:
                return False, self.halt_reason
            current = float(self._clock()) if now is None else float(now)

            exchange = self._normalized_exchange()
            if exchange is not None:
                dt = self._resolve_now_dt(now_dt)
                if not self._calendar.is_open(exchange, dt):
                    self._was_market_closed = True
                    self._session_open_at = None
                    self.feed_status = "waiting_for_session"
                    return True, "waiting_for_session"
                if self._was_market_closed:
                    self._was_market_closed = False
                    self._session_open_at = current
                if self._session_open_at is not None:
                    elapsed_since_open = current - self._session_open_at
                    if elapsed_since_open <= self.config.session_open_grace_sec:
                        self.feed_status = "open_bell_grace"
                        return True, "open_bell_grace"
                    self._session_open_at = None
                    self.feed_status = "active"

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
            self.feed_status = "active"
            return True, None

    def check_health(
        self,
        now: float | None = None,
        *,
        now_dt: datetime | None = None,
    ) -> tuple[bool, str | None]:
        return self.check_feed_freshness(now=now, now_dt=now_dt)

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
            self.feed_status = "active"
            self._was_market_closed = False
            self._session_open_at = None

    def status(
        self,
        now: float | None = None,
        *,
        now_dt: datetime | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            current = float(self._clock()) if now is None else float(now)
            feed_age = max(0.0, current - self.last_feed_ts)
            exchange = self._normalized_exchange()
            market_open: bool | None = None
            if exchange is not None:
                market_open = self._calendar.is_open(
                    exchange, self._resolve_now_dt(now_dt)
                )
            if self.halted:
                effective_feed_status = "halted"
            elif market_open is False:
                effective_feed_status = "waiting_for_session"
            else:
                effective_feed_status = self.feed_status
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
                "calendarExchange": self.config.calendar_exchange,
                "sessionAwareStaleCheck": self.config.session_aware_stale_check,
                "sessionOpenGraceSec": self.config.session_open_grace_sec,
                "marketOpen": market_open,
                "feedStatus": effective_feed_status,
                "waitingForSession": effective_feed_status == "waiting_for_session",
            }
