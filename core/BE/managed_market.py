"""Read-only default-data alias for desktop-managed MT5 workers.

This never chooses a trading target or starts a terminal. Each read pins one
connected handle, so a UI edit cannot switch terminals halfway through a read.
"""

from __future__ import annotations

import os
import inspect
from contextvars import ContextVar
from datetime import datetime, timezone
from functools import wraps

from fastapi import HTTPException

from BE.mt5_connection import DESKTOP_ENV, default_enabled

_bound = ContextVar("managed_market_handle", default=None)
principal_context = ContextVar("managed_market_principal", default=None)
READ_FUNCTIONS = frozenset(
    {
        "terminal_info",
        "account_info",
        "symbols_get",
        "symbol_info",
        "symbol_info_tick",
        "symbol_select",
        "copy_rates_from_pos",
        "copy_rates_range",
        "copy_ticks_from",
        "copy_ticks_range",
        "last_error",
        "market_book_add",
        "market_book_get",
        "market_book_release",
    }
)


def managed_mode() -> bool:
    return os.getenv(DESKTOP_ENV) == "1" and not default_enabled()


def selected_handle():
    if not managed_mode():
        return None
    from BE.mt5_instances import DATA_ROLES, handles

    candidates = [h for h in handles() if h.descriptor().get("role") in DATA_ROLES]
    defaults = [h for h in candidates if h.descriptor().get("defaultData")]
    if defaults:
        return (
            defaults[0]
            if len(defaults) == 1 and defaults[0].descriptor().get("connected")
            else None
        )
    connected = [h for h in candidates if h.descriptor().get("connected")]
    return connected[0] if len(connected) == 1 else None


def bound_handle():
    return _bound.get()


def cache_identity():
    handle = bound_handle()
    if handle is None:
        return "native"
    account = handle.descriptor().get("account") or {}
    return handle.id, id(handle), account.get("login"), account.get("server")


def market_read(action):
    @wraps(action)
    def read(*args, **kwargs):
        principal = principal_context.get()
        if principal is not None and not getattr(principal, "mt5_allowed", True):
            from BE.access_control import http_error, DATA_SOURCE_NOT_GRANTED

            raise http_error(403, DATA_SOURCE_NOT_GRANTED, source="mt5")
        if bound_handle() is not None or not managed_mode():
            return action(*args, **kwargs)
        handle = selected_handle()
        if handle is None:
            # External-only snapshots still work without any MT5. Native reads
            # fail closed in ensure_connection before touching the terminal.
            return action(*args, **kwargs)
        principal = principal_context.get()
        if principal is not None and not principal.may_read_instance(handle.id):
            from BE.access_control import http_error, DATA_SOURCE_NOT_GRANTED

            raise http_error(403, DATA_SOURCE_NOT_GRANTED)
        token = _bound.set(handle)
        try:
            return action(*args, **kwargs)
        finally:
            _bound.reset(token)

    read.__signature__ = inspect.signature(action, eval_str=True)
    return read


HISTORY_TIMEOUT = 150


class MarketMt5:
    """Default native API outside market reads; read-only worker RPC inside."""

    def __init__(self, native):
        self.native = native

    def tick_candles(self, symbol, seconds, start_ms, end_ms):
        """Second candles of one tick block, aggregated next to the terminal.

        Raw ticks are large (an hour of gold is tens of thousands of rows), so
        a managed worker builds the candles and returns only those.
        """
        from BE.market_data.provider import MarketDataError
        from BE.second_candles import aggregate_tick_candles

        handle = bound_handle()
        if handle is None:
            rows = self.copy_ticks_range(
                symbol,
                datetime.fromtimestamp(start_ms // 1000, tz=timezone.utc),
                datetime.fromtimestamp((end_ms + 999) // 1000, tz=timezone.utc),
                self.COPY_TICKS_ALL,
            )
            if rows is None:
                raise HTTPException(
                    503, f"MT5 tick history unavailable: {self.last_error()}"
                )
            return aggregate_tick_candles(rows, seconds, start_ms, end_ms)
        try:
            return handle.call(
                "tick_candles",
                {
                    "symbol": symbol,
                    "seconds": int(seconds),
                    "start_ms": int(start_ms),
                    "end_ms": int(end_ms),
                },
                timeout=HISTORY_TIMEOUT,
            )
        except MarketDataError as error:
            raise HTTPException(503, error.detail()) from error

    def __getattr__(self, name):
        handle = bound_handle()
        if handle is None or name.isupper():
            return getattr(self.native, name)
        if name == "clock":
            from BE.broker_clock import BrokerClock

            # Worker IPC data has already been normalized to UTC.
            return BrokerClock("UTC")
        if name not in READ_FUNCTIONS:
            raise AttributeError(name)

        def call(*args, **kwargs):
            from BE.market_data.provider import MarketDataError
            from BE.mt5_instances import to_records

            try:
                result = handle.call(
                    "market_read",
                    {"fn": name, "args": list(args), "kwargs": kwargs},
                    # MT5 blocks history reads while it downloads older bars
                    # from the broker (e.g. the first replay of a past date).
                    timeout=HISTORY_TIMEOUT if name.startswith("copy_") else 60,
                )
            except MarketDataError as error:
                raise HTTPException(503, error.detail()) from error
            # Core's history algorithms index rows by field name.
            if name.startswith("copy_") or name == "last_error":
                return result
            return to_records(result)

        return call
