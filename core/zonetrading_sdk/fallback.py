"""Safe fallback engine, feature flags, and thread-safe circuit breaker for ZoneTrading SDK."""

from __future__ import annotations

import os
import threading
import time
from contextlib import contextmanager
from typing import Any, Callable, Iterator, TypeVar

from fastapi import HTTPException

from zonetrading_sdk.errors import CanonicalBrokerError

T = TypeVar("T")

_TRUTHY = frozenset({"1", "true", "yes", "on", "y"})
_FALSY = frozenset({"0", "false", "no", "off", "n"})

FLAG_SDK_ENABLED = "ZONETRADING_SDK_ENABLED"
FLAG_VAULT_ENABLED = "ZONETRADING_SDK_VAULT_ENABLED"
FLAG_BINANCE_ENABLED = "ZONETRADING_SDK_BINANCE_ENABLED"
FLAG_VN_STOCK_ENABLED = "ZONETRADING_SDK_VN_STOCK_ENABLED"
FLAG_PORTFOLIO_ENABLED = "ZONETRADING_SDK_PORTFOLIO_ENABLED"

_SHORT_FLAG_MAP: dict[str, str] = {
    "sdk": FLAG_SDK_ENABLED,
    "vault": FLAG_VAULT_ENABLED,
    "binance": FLAG_BINANCE_ENABLED,
    "vn_stock": FLAG_VN_STOCK_ENABLED,
    "portfolio": FLAG_PORTFOLIO_ENABLED,
}

_override_lock = threading.RLock()
_flag_overrides: dict[str, bool] = {}


def _resolve_flag_name(name: str) -> str:
    return _SHORT_FLAG_MAP.get(name, name)


def _read_bool_flag(env_name: str, *, default: bool) -> bool:
    with _override_lock:
        if env_name in _flag_overrides:
            return _flag_overrides[env_name]
    raw = os.environ.get(env_name)
    if raw is None:
        return default
    normalized = raw.strip().lower()
    if not normalized:
        return default
    if normalized in _FALSY:
        return False
    if normalized in _TRUTHY:
        return True
    return default


def set_flag_override(flag_name: str, value: bool | None) -> None:
    """Override a feature flag at runtime (primarily for tests). Pass None to clear."""

    key = _resolve_flag_name(flag_name)
    with _override_lock:
        if value is None:
            _flag_overrides.pop(key, None)
        else:
            _flag_overrides[key] = bool(value)


def clear_flag_overrides() -> None:
    """Clear all runtime feature-flag overrides."""

    with _override_lock:
        _flag_overrides.clear()


@contextmanager
def override_flags(**flags: bool | None) -> Iterator[None]:
    """Temporarily override feature flags within a context block."""

    resolved = {_resolve_flag_name(k): v for k, v in flags.items()}
    with _override_lock:
        previous = {k: _flag_overrides.get(k, None) for k in resolved}
        existed = {k: (k in _flag_overrides) for k in resolved}
        for k, v in resolved.items():
            if v is None:
                _flag_overrides.pop(k, None)
            else:
                _flag_overrides[k] = bool(v)
    try:
        yield
    finally:
        with _override_lock:
            for k in resolved:
                if existed[k]:
                    _flag_overrides[k] = bool(previous[k])
                else:
                    _flag_overrides.pop(k, None)


def is_sdk_enabled() -> bool:
    """Master SDK kill-switch (ZONETRADING_SDK_ENABLED, default True)."""

    return _read_bool_flag(FLAG_SDK_ENABLED, default=True)


def is_vault_enabled() -> bool:
    """Opt-in flag for LocalCredentialVault (ZONETRADING_SDK_VAULT_ENABLED, default False)."""

    return _read_bool_flag(FLAG_VAULT_ENABLED, default=False)


def is_binance_enabled() -> bool:
    """Opt-in flag for Binance connector (ZONETRADING_SDK_BINANCE_ENABLED, default False)."""

    return _read_bool_flag(FLAG_BINANCE_ENABLED, default=False)


def is_vn_stock_enabled() -> bool:
    """Opt-in flag for VN stock connector (ZONETRADING_SDK_VN_STOCK_ENABLED, default False)."""

    return _read_bool_flag(FLAG_VN_STOCK_ENABLED, default=False)


def is_portfolio_enabled() -> bool:
    """Opt-in flag for unified portfolio aggregator (ZONETRADING_SDK_PORTFOLIO_ENABLED, default False)."""

    return _read_bool_flag(FLAG_PORTFOLIO_ENABLED, default=False)


def feature_flags_snapshot() -> dict[str, bool]:
    """Return the effective state of all SDK feature flags."""

    return {
        FLAG_SDK_ENABLED: is_sdk_enabled(),
        FLAG_VAULT_ENABLED: is_vault_enabled(),
        FLAG_BINANCE_ENABLED: is_binance_enabled(),
        FLAG_VN_STOCK_ENABLED: is_vn_stock_enabled(),
        FLAG_PORTFOLIO_ENABLED: is_portfolio_enabled(),
    }


class FallbackGuard:
    """Thread-safe circuit breaker that routes SDK calls with safe fallback to legacy code.

    Key safety invariant:
    - Intentional domain errors (CanonicalBrokerError subclasses such as OrderUnknownError,
      InvalidQuantityError, TradeModeMismatchError, AuthExpiredError, RateLimitedError,
      and FastAPI HTTPException) NEVER trigger silent fallback and NEVER trip the circuit,
      preventing double-sent orders or bypassed risk/validation checks.
    - Unexpected SDK bugs (e.g. RuntimeError, TypeError, KeyError, ZeroDivisionError)
      increment the failure counter and trip the circuit open once failure_threshold is reached.
      For in-flight unexpected errors, fallback to legacy_fn only happens when explicitly marked
      safe (safe_to_fallback=True or allow_post_dispatch_fallback=True).
    """

    def __init__(
        self,
        name: str,
        *,
        failure_threshold: int = 3,
        cooldown_seconds: float = 60.0,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if failure_threshold < 1:
            raise ValueError("failure_threshold must be >= 1")
        if cooldown_seconds < 0:
            raise ValueError("cooldown_seconds must be >= 0")

        self.name = name
        self._failure_threshold = int(failure_threshold)
        self._cooldown_seconds = float(cooldown_seconds)
        self._clock = clock
        self._lock = threading.RLock()

        self._consecutive_failures: int = 0
        self._fallback_count: int = 0
        self._opened_at: float | None = None
        self._last_error: str | None = None

    def _cooldown_remaining_unlocked(self, now: float) -> float:
        if self._opened_at is None:
            return 0.0
        remaining = self._cooldown_seconds - (now - self._opened_at)
        return remaining if remaining > 0.0 else 0.0

    def call(
        self,
        sdk_fn: Callable[[], T],
        legacy_fn: Callable[[], T],
        *,
        enabled: bool = True,
        safe_to_fallback: bool = False,
        allow_post_dispatch_fallback: bool = False,
    ) -> T:
        """Execute sdk_fn with circuit-breaker protection and safe legacy fallback."""

        if not enabled or not is_sdk_enabled():
            with self._lock:
                self._fallback_count += 1
            return legacy_fn()

        with self._lock:
            now = self._clock()
            if self._opened_at is not None:
                if self._cooldown_remaining_unlocked(now) > 0.0:
                    self._fallback_count += 1
                    use_legacy = True
                else:
                    # Cooldown elapsed: allow a half-open probe call to sdk_fn.
                    self._opened_at = None
                    use_legacy = False
            else:
                use_legacy = False

        if use_legacy:
            return legacy_fn()

        try:
            result = sdk_fn()
        except (CanonicalBrokerError, HTTPException):
            # Domain/validation/broker errors must NEVER silently fall back.
            raise
        except Exception as exc:
            can_fallback = bool(safe_to_fallback or allow_post_dispatch_fallback)
            with self._lock:
                self._consecutive_failures += 1
                self._last_error = f"{type(exc).__name__}: {exc}"
                if self._consecutive_failures >= self._failure_threshold:
                    self._opened_at = self._clock()
                if can_fallback:
                    self._fallback_count += 1
            if can_fallback:
                return legacy_fn()
            raise

        with self._lock:
            self._consecutive_failures = 0
            self._opened_at = None
            self._last_error = None
        return result

    def status(self) -> dict[str, Any]:
        """Return a thread-safe snapshot of the circuit breaker status."""

        with self._lock:
            now = self._clock()
            remaining = self._cooldown_remaining_unlocked(now)
            circuit_open = self._opened_at is not None and remaining > 0.0
            return {
                "name": self.name,
                "circuitOpen": circuit_open,
                "consecutiveFailures": self._consecutive_failures,
                "fallbackCount": self._fallback_count,
                "lastError": self._last_error,
                "cooldownRemainingSec": round(remaining, 3),
            }

    def reset(self) -> None:
        """Manually close the circuit and clear consecutive failure tracking."""

        with self._lock:
            self._consecutive_failures = 0
            self._opened_at = None
            self._last_error = None


__all__ = [
    "FLAG_SDK_ENABLED",
    "FLAG_VAULT_ENABLED",
    "FLAG_BINANCE_ENABLED",
    "FLAG_VN_STOCK_ENABLED",
    "FLAG_PORTFOLIO_ENABLED",
    "set_flag_override",
    "clear_flag_overrides",
    "override_flags",
    "is_sdk_enabled",
    "is_vault_enabled",
    "is_binance_enabled",
    "is_vn_stock_enabled",
    "is_portfolio_enabled",
    "feature_flags_snapshot",
    "FallbackGuard",
]
