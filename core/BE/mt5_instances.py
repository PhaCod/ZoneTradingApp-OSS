"""Additive extension point for app-managed MetaTrader 5 instances.

The MetaTrader5 package binds one terminal per process, so a host (the desktop
launcher) runs each extra terminal in its own worker process and registers an
:class:`InstanceHandle` here. Without registered handles nothing changes: the
default terminal in ``BE.app`` stays the only MT5 source and trade target.

Identity grammar (consistent with ``BE.market_data.symbols``):

- instance id: ``[a-z0-9]{1,16}``
- market data provider id: ``mt5-<instanceId>`` (a valid provider id)
- symbol id: ``mt5-<instanceId>:<brokerSymbol>``; bare ids stay the default MT5

Instances with role ``data``/``both`` become read-only market data providers.
Instances with role ``trade``/``both`` are live trade targets reachable only via
``/api/trading/instances/{id}/trade``, which reuses ``LiveTrading`` (validation,
request-id dedupe, no automatic retry) behind the existing paper/live mode and
live-access gates. Secrets never pass through this module's payloads.
"""

from __future__ import annotations

import logging
import re
import threading
import time
from collections.abc import Callable
from contextlib import contextmanager
from types import SimpleNamespace
from typing import Any, Protocol

from fastapi import APIRouter, Depends, Header, HTTPException, Request

from BE.access_control import (
    principal_for,
    require_trade_target,
    visible_instance_ids,
)
from BE.live_trading import LiveTrading, TradeInput, check_origin
from BE.market_data.ohlc_bridge import normalize_candles
from BE.market_data.provider import (
    Capabilities,
    MarketDataError,
    ProviderUnavailable,
    SymbolNotFound,
    UnsupportedTimeframe,
)
from BE.priority_lock import PriorityLock
from BE.trading_access import require_live_access
from BE.workspace_identity import workspace_owner

logger = logging.getLogger("MT5_Bridge")

PROVIDER_PREFIX = "mt5-"
ROLES = ("data", "trade", "both")
DATA_ROLES = frozenset({"data", "both"})
TRADE_ROLES = frozenset({"trade", "both"})
_INSTANCE_ID = re.compile(r"^[a-z0-9]{1,16}$")
# Native MT5 intervals served by instance workers (no tick-built seconds).
NATIVE_TIMEFRAMES = {
    "1m": "M1",
    "2m": "M2",
    "3m": "M3",
    "4m": "M4",
    "5m": "M5",
    "6m": "M6",
    "10m": "M10",
    "12m": "M12",
    "15m": "M15",
    "20m": "M20",
    "30m": "M30",
    "1h": "H1",
    "2h": "H2",
    "3h": "H3",
    "4h": "H4",
    "6h": "H6",
    "8h": "H8",
    "12h": "H12",
    "1d": "D1",
    "1w": "W1",
}
# MT5 functions a worker may run on Core's behalf. ``order_send`` is reached
# only through LiveTrading.execute behind the live-trading gates.
REMOTE_FUNCTIONS = frozenset(
    {
        "account_info",
        "terminal_info",
        "positions_get",
        "orders_get",
        "symbol_info",
        "symbol_info_tick",
        "symbol_select",
        "order_check",
        "order_send",
        "last_error",
    }
)


def valid_instance_id(value: str) -> bool:
    return bool(_INSTANCE_ID.match(value or ""))


def provider_id(instance_id: str) -> str:
    if not valid_instance_id(instance_id):
        raise ValueError(f"Invalid MT5 instance id: {instance_id!r}")
    return f"{PROVIDER_PREFIX}{instance_id}"


def instance_id_from_provider(value: str | None) -> str | None:
    if not isinstance(value, str) or not value.startswith(PROVIDER_PREFIX):
        return None
    instance_id = value[len(PROVIDER_PREFIX) :]
    return instance_id if valid_instance_id(instance_id) else None


class InstanceUnavailable(ProviderUnavailable):
    code = "instance_unavailable"


class InstanceRemoteError(MarketDataError):
    status_code = 502
    code = "instance_error"


def remote_error(code: str, message: str) -> MarketDataError:
    """Map a worker error code to Core's market data errors."""

    if code == "symbol_not_found":
        return SymbolNotFound(message)
    if code == "unsupported_timeframe":
        return UnsupportedTimeframe(message)
    if code in ("not_connected", "worker_stopped", "ipc_timeout", "ipc_failed"):
        return InstanceUnavailable(message, code=code)
    return InstanceRemoteError(message, code=code or None)


class InstanceHandle(Protocol):
    """Implemented by the host's worker manager.

    ``descriptor()`` returns ``{id, name, role, status, connected, account}``
    where ``account`` is ``None`` or ``{login, server, company, currency,
    balance}``; it never contains passwords or key material. ``call`` raises a
    :class:`MarketDataError` (see :func:`remote_error`) and never retries.
    """

    id: str

    def descriptor(self) -> dict[str, Any]: ...

    def call(
        self,
        method: str,
        params: dict[str, Any] | None = None,
        timeout: float | None = None,
    ) -> Any: ...


class Record(SimpleNamespace):
    """Attribute access for MT5 records decoded from a worker."""

    def _asdict(self) -> dict[str, Any]:
        return dict(vars(self))


def to_records(value: Any) -> Any:
    if isinstance(value, dict):
        return Record(**{key: to_records(item) for key, item in value.items()})
    if isinstance(value, list):
        return tuple(to_records(item) for item in value)
    return value


MT5_COMMENT_MAX = 31
_overrides = threading.local()
_listeners: list[Callable[[], None]] = []


@contextmanager
def order_overrides(**values: Any):
    """Adjust ``order_check``/``order_send`` requests made on this thread.

    Used by copy trading to write its own MT5 comment (master ticket link) and
    deviation while ``LiveTrading.execute`` keeps every other safety rule. Only
    ``comment`` (<= 31 chars) and ``deviation`` are accepted.
    """

    allowed = {key: value for key, value in values.items() if value is not None}
    if set(allowed) - {"comment", "deviation"}:
        raise ValueError("Only comment and deviation may be overridden.")
    if len(str(allowed.get("comment", ""))) > MT5_COMMENT_MAX:
        raise ValueError("MT5 comment too long.")
    previous = getattr(_overrides, "values", None)
    _overrides.values = allowed
    try:
        yield
    finally:
        _overrides.values = previous


def _apply_overrides(name: str, args: tuple) -> tuple:
    values = getattr(_overrides, "values", None)
    if not values or name not in ("order_check", "order_send") or not args:
        return args
    request = args[0]
    if not isinstance(request, dict):
        return args
    return ({**request, **values}, *args[1:])


def on_handles_changed(listener: Callable[[], None]):
    """Run ``listener()`` after each register/unregister (copy trading service)."""

    if listener not in _listeners:
        _listeners.append(listener)

    def unsubscribe():
        if listener in _listeners:
            _listeners.remove(listener)

    return unsubscribe


def _notify() -> None:
    for listener in list(_listeners):
        try:
            listener()
        except Exception:  # noqa: BLE001 - a listener never breaks registration
            logger.exception("MT5 instance listener failed")


def notify_status_changed() -> None:
    """Wake consumers on connect/disconnect without replacing a live handle."""
    _notify()


class TerminalLockRegistry:
    """Thread-safe map of MT5 ``instance_id`` -> dedicated :class:`PriorityLock`.

    Each registered terminal gets its own lock so a slow or hung MT5 worker
    never blocks another MT5 terminal or non-MT5 market data providers.
    """

    def __init__(self) -> None:
        self._guard = threading.RLock()
        self._locks: dict[str, PriorityLock] = {}

    def get(self, instance_id: str) -> PriorityLock:
        key = str(instance_id)
        with self._guard:
            lock = self._locks.get(key)
            if lock is None:
                lock = PriorityLock()
                self._locks[key] = lock
            return lock

    def release(self, instance_id: str) -> None:
        key = str(instance_id)
        with self._guard:
            self._locks.pop(key, None)

    def keys(self) -> list[str]:
        with self._guard:
            return list(self._locks.keys())

    def clear(self) -> None:
        with self._guard:
            self._locks.clear()


_terminal_locks = TerminalLockRegistry()


def get_terminal_lock(instance_id: str) -> PriorityLock:
    """Return the dedicated :class:`PriorityLock` for ``instance_id``."""

    return _terminal_locks.get(instance_id)


def release_terminal_lock(instance_id: str) -> None:
    """Remove the dedicated :class:`PriorityLock` for ``instance_id``."""

    _terminal_locks.release(instance_id)


def _constants() -> Any:
    from BE.mt5_stub import install_mt5_stub

    return install_mt5_stub()


class RemoteMt5:
    """Module-like MT5 proxy for ``LiveTrading``; constants come from the package."""

    def __init__(
        self,
        handle: InstanceHandle,
        timeout: float = 30.0,
        *,
        lock: PriorityLock | None = None,
        acquire_lock: bool = True,
    ) -> None:
        self._handle = handle
        self._timeout = timeout
        self._lock = lock if lock is not None else get_terminal_lock(handle.id)
        self._acquire_lock = acquire_lock

    @property
    def lock(self) -> PriorityLock:
        return self._lock

    def __getattr__(self, name: str) -> Any:
        if name.isupper():
            return getattr(_constants(), name)
        if name not in REMOTE_FUNCTIONS:
            raise AttributeError(name)

        def remote(*args: Any, **kwargs: Any) -> Any:
            args = _apply_overrides(name, args)
            try:
                if self._acquire_lock:
                    with self._lock:
                        result = self._handle.call(
                            "mt5",
                            {"fn": name, "args": list(args), "kwargs": kwargs},
                            timeout=self._timeout,
                        )
                else:
                    result = self._handle.call(
                        "mt5",
                        {"fn": name, "args": list(args), "kwargs": kwargs},
                        timeout=self._timeout,
                    )
            except MarketDataError as error:
                if name == "order_send":
                    # LiveTrading records an unknown result; never retried.
                    raise
                raise HTTPException(503, error.detail()) from error
            return to_records(result)

        return remote


class InstanceLiveTrading(LiveTrading):
    """LiveTrading bound to one worker; break-even lines use a per-instance file."""

    def __init__(self, handle: InstanceHandle) -> None:
        from BE.app import account_payload, iso_timestamp, position_payload

        self.instance_id = handle.id
        self._handle = handle
        terminal_lock = get_terminal_lock(handle.id)
        super().__init__(
            RemoteMt5(handle, lock=terminal_lock, acquire_lock=False),
            terminal_lock,
            self._ensure,
            self._resolve,
            account_payload,
            position_payload,
            iso_timestamp,
        )

    def _break_even_storage_path(self):  # type: ignore[override]
        from BE import runtime_config

        base = runtime_config.breakeven_triggers_path()
        return base.with_name(f"breakeven-triggers-{self.instance_id}.json")

    def _ensure(self) -> None:
        try:
            self._handle.call("ensure", timeout=15)
        except MarketDataError as error:
            raise HTTPException(503, error.detail()) from error

    def _resolve(self, symbol: str) -> str:
        try:
            return str(self._handle.call("resolve", {"symbol": symbol}, timeout=15))
        except SymbolNotFound as error:
            raise HTTPException(404, error.detail()) from error
        except MarketDataError as error:
            raise HTTPException(503, error.detail()) from error


class Mt5InstanceProvider:
    """Read-only market data from one instance worker."""

    _SYMBOL_TTL = 60.0

    def __init__(self, handle: InstanceHandle) -> None:
        self._handle = handle
        self.id = provider_id(handle.id)
        self._lock = get_terminal_lock(handle.id)
        self._symbols: tuple[float, list[dict[str, Any]]] | None = None

    @property
    def lock(self) -> PriorityLock:
        return self._lock

    @property
    def label(self) -> str:
        return f"MT5 · {self._handle.descriptor().get('name') or self._handle.id}"

    def capabilities(self) -> Capabilities:
        role = self._handle.descriptor().get("role")
        return Capabilities(
            has_volume=True,
            volume_kind="tick",
            has_bid_ask=True,
            trading_supported=role in TRADE_ROLES,
            paper_supported=False,
            timeframes=frozenset(NATIVE_TIMEFRAMES),
        )

    def available(self) -> bool:
        return bool(self._handle.descriptor().get("connected"))

    def list_symbols(self) -> list[dict[str, Any]]:
        cached = self._symbols
        if cached is not None and time.monotonic() - cached[0] < self._SYMBOL_TTL:
            return cached[1]
        from BE.app import symbol_payload

        with self._lock.background():
            rows = self._handle.call("symbols", timeout=60) or []
        tradable = self._handle.descriptor().get("role") in TRADE_ROLES
        result = []
        for row in rows:
            info = to_records(row)
            payload = symbol_payload(info)
            digits = getattr(info, "digits", None)
            result.append(
                {
                    **payload,
                    "source": self.id,
                    "code": payload["name"],
                    "digits": int(digits) if isinstance(digits, int) else None,
                    "volumeKind": "tick",
                    "tradable": tradable,
                }
            )
        self._symbols = (time.monotonic(), result)
        return result

    def get_candles(
        self,
        code: str,
        timeframe: str,
        *,
        limit: int,
        from_ms: int | None,
        to_ms: int | None,
        strict: bool,
    ) -> dict[str, Any]:
        if timeframe not in NATIVE_TIMEFRAMES:
            raise UnsupportedTimeframe(f"Unsupported timeframe: {timeframe}")
        with self._lock.background():
            payload = self._handle.call(
                "candles",
                {
                    "symbol": code,
                    "timeframe": NATIVE_TIMEFRAMES[timeframe],
                    "label": timeframe,
                    "limit": limit,
                    "fromMs": from_ms,
                    "toMs": to_ms,
                    "strict": strict,
                },
                timeout=60,
            )
        if isinstance(payload, dict) and isinstance(payload.get("candles"), list):
            payload = {
                **payload,
                "candles": normalize_candles(
                    payload["candles"],
                    source=self.id,
                    timeframe=str(payload.get("timeframe") or timeframe),
                ),
            }
        return payload

    def get_tick(self, code: str) -> dict[str, Any]:
        with self._lock.foreground():
            return self._handle.call("tick", {"symbol": code}, timeout=10)

    def snapshot_ticks(self, codes: set[str]) -> dict[str, dict[str, Any]]:
        with self._lock.foreground():
            return self._handle.call("ticks", {"symbols": sorted(codes)}, timeout=10) or {}

    def health(self) -> dict[str, Any]:
        descriptor = self._handle.descriptor()
        return {
            "ok": bool(descriptor.get("connected")),
            "status": descriptor.get("status", "unknown"),
            "instanceId": self._handle.id,
        }


_lock = threading.RLock()
_handles: dict[str, InstanceHandle] = {}
_traders: dict[str, InstanceLiveTrading] = {}
_watchers: dict[str, threading.Event] = {}
_registry: Any = None


def register_handle(handle: InstanceHandle) -> None:
    """Add or update an instance (role changes re-sync market providers)."""

    if not valid_instance_id(handle.id):
        raise ValueError(f"Invalid MT5 instance id: {handle.id!r}")
    with _lock:
        previous = _handles.get(handle.id)
        _handles[handle.id] = handle
        if previous is not None and previous is not handle:
            _drop_trader(handle.id)
        _sync_registry()
    _notify()


def unregister_handle(instance_id: str) -> None:
    with _lock:
        _handles.pop(instance_id, None)
        _drop_trader(instance_id)
        _sync_registry()
        release_terminal_lock(instance_id)
    _notify()


def handles() -> list[InstanceHandle]:
    with _lock:
        return list(_handles.values())


def get_handle(instance_id: str) -> InstanceHandle | None:
    return _handles.get(instance_id)


def attach_registry(registry: Any) -> None:
    """Called when the app mounts its market registry."""

    global _registry
    with _lock:
        _registry = registry
        _sync_registry()


def _sync_registry() -> None:
    registry = _registry
    if registry is None:
        return
    wanted = {
        provider_id(item.id): item
        for item in _handles.values()
        if item.descriptor().get("role") in DATA_ROLES
    }
    for provider in registry.providers():
        if provider.id.startswith(PROVIDER_PREFIX) and provider.id not in wanted:
            registry.unregister(provider.id)
    for key, handle in wanted.items():
        current = registry.get(key)
        if (
            not isinstance(current, Mt5InstanceProvider)
            or current._handle is not handle
        ):
            registry.register(Mt5InstanceProvider(handle))


def _drop_trader(instance_id: str) -> None:
    _traders.pop(instance_id, None)
    stop = _watchers.pop(instance_id, None)
    if stop is not None:
        stop.set()


def trader(instance_id: str) -> InstanceLiveTrading:
    with _lock:
        existing = _traders.get(instance_id)
        if existing is not None:
            return existing
        handle = _handles.get(instance_id)
        if handle is None:
            raise HTTPException(404, {"code": "unknown_instance"})
        created = InstanceLiveTrading(handle)
        _traders[instance_id] = created
        stop = threading.Event()
        _watchers[instance_id] = stop
        threading.Thread(
            target=_watch_targets,
            args=(created, handle, stop),
            name=f"mt5-targets-{instance_id}",
            daemon=True,
        ).start()
        return created


def _watch_targets(
    trading: InstanceLiveTrading, handle: InstanceHandle, stop: threading.Event
) -> None:
    # Same work as LiveTrading.watch_targets, only while the user has targets.
    from BE.monitor_retry import MonitorRetry

    retry, delay = MonitorRetry(f"MT5 instance {handle.id} target monitor"), 0.25
    while not stop.wait(delay):
        if not (
            trading.targets or trading.pending_targets or trading.break_even_triggers
        ):
            delay = 1.0
            continue
        if not handle.descriptor().get("connected"):
            delay = 1.0
            continue
        try:
            trading.check_targets()
            retry.success()
            delay = 0.25
        except Exception as error:
            delay = retry.fail(error)


def public_descriptor(
    handle: InstanceHandle, detailed: bool, principal: Any = None
) -> dict[str, Any]:
    descriptor = handle.descriptor()
    role = descriptor.get("role")
    payload: dict[str, Any] = {
        "id": handle.id,
        "name": descriptor.get("name") or handle.id,
        "role": role,
        "providerId": provider_id(handle.id),
        "symbolPrefix": f"{provider_id(handle.id)}:",
        "dataSource": role in DATA_ROLES,
        "tradeTarget": role in TRADE_ROLES,
        "status": descriptor.get("status", "unknown"),
        "connected": bool(descriptor.get("connected")),
        # Read-only: terminal_info().trade_allowed (MT5 "Algo Trading" button).
        "algoTradingEnabled": algo_state(descriptor),
    }
    if principal is not None:
        payload["tradeAllowed"] = role in TRADE_ROLES and principal.may_trade(handle.id)
        payload["dataAllowed"] = role in DATA_ROLES and principal.may_read_instance(
            handle.id
        )
    account = descriptor.get("account")
    if detailed and isinstance(account, dict):
        payload["account"] = {
            key: account.get(key)
            for key in ("login", "server", "company", "currency", "balance")
        }
    return payload


def algo_state(descriptor: dict[str, Any]) -> bool | None:
    """``terminal_info().trade_allowed`` of a connected worker, else None."""

    if not descriptor.get("connected"):
        return None
    value = descriptor.get("algoTradingEnabled")
    return bool(value) if value is not None else None


def _local_body(
    body: TradeInput, instance_id: str, principal: Any = None
) -> TradeInput:
    """Validate a chart source and optional FE-resolved destination symbol.

    Legacy orders without ``tradeSymbol`` retain Core's previous mapping. New
    FE-managed routes send an explicit target symbol, which must exist on the
    granted execution instance. Read-only external feeds cannot be traded.
    """

    if not body.symbol:
        if body.tradeSymbol:
            raise HTTPException(422, "A destination symbol requires a chart symbol.")
        return body
    from BE.access_control import source_allowed
    from BE import symbol_mapping

    prefix, code = symbol_mapping.split_symbol(body.symbol)
    if prefix is not None:
        from BE.market_data.registry import active_registry

        named_instance = instance_id_from_provider(prefix)
        external = (
            named_instance is None and prefix in active_registry().external_ids()
        )
        known = named_instance is not None or external
        if known and (principal is None or not source_allowed(principal, prefix)):
            raise HTTPException(
                409,
                {
                    "code": "source_not_tradable",
                    "message": "Symbol belongs to another data source.",
                },
            )
        if external:
            raise HTTPException(
                409,
                {
                    "code": "source_not_tradable",
                    "message": "This market data source cannot be used for MT5 orders.",
                },
            )
        if not known:
            if body.tradeSymbol:
                raise HTTPException(
                    409,
                    {
                        "code": "source_not_tradable",
                        "message": "Unknown chart data source.",
                    },
                )
            return body
    if principal is None or body.action != "place":
        if body.tradeSymbol:
            raise HTTPException(422, "A destination symbol is valid only for place orders.")
        return body if prefix is None else body.model_copy(update={"symbol": code})
    handle = get_handle(instance_id)
    if handle is None:
        if body.tradeSymbol:
            raise HTTPException(
                404,
                {"code": "unknown_instance", "message": "Unknown MT5 instance."},
            )
        return body
    if body.tradeSymbol:
        if not symbol_mapping.symbol_exists(handle, body.tradeSymbol):
            raise HTTPException(
                422,
                {
                    "code": "mapped_symbol_missing",
                    "message": "The selected symbol does not exist on the trading account.",
                    "instanceId": instance_id,
                    "dataSymbol": code,
                    "tradeSymbol": body.tradeSymbol,
                },
            )
        return body.model_copy(update={"symbol": body.tradeSymbol, "tradeSymbol": None})
    if prefix == provider_id(instance_id):
        return body.model_copy(update={"symbol": code})
    user_id = principal.access.user_id if principal.access else None
    if prefix is None:
        # Bare ids (default terminal data) keep their historical behaviour
        # unless a mapping rule exists for this instance or user.
        planned = symbol_mapping.resolve(handle, code, user_id, validate=False)
        if planned["rule"] == "identity":
            return body
    mapped = symbol_mapping.resolve(handle, code, user_id)
    return body.model_copy(update={"symbol": mapped["tradeSymbol"]})


def account_trade_target(authorization: str | None) -> str:
    """Keep legacy default grants; otherwise use the sole explicitly assigned target."""

    principal = principal_for(authorization)
    if principal.may_trade("default"):
        return "default"
    targets = principal.trade_targets
    if len(targets) == 1:
        return targets[0]
    if not targets:
        require_trade_target(authorization, "default")
    raise HTTPException(
        409,
        {
            "code": "trade_target_required",
            "message": "Choose an assigned trading terminal before trading.",
        },
    )


def authorized_live_target(instance_id: str, authorization: str | None):
    """Validate the current grant, role and connection before touching one worker."""

    require_live_access(authorization)
    require_trade_target(authorization, instance_id)
    handle = get_handle(instance_id)
    if handle is None:
        raise HTTPException(
            404, {"code": "unknown_instance", "message": "Unknown MT5 instance."}
        )
    descriptor = handle.descriptor()
    if descriptor.get("role") not in TRADE_ROLES:
        raise HTTPException(
            409,
            {
                "code": "instance_not_tradable",
                "message": "This MT5 instance is configured for market data only.",
            },
        )
    if not descriptor.get("connected"):
        raise HTTPException(
            503, {"code": "instance_unavailable", "message": "MT5 instance offline."}
        )
    return trader(instance_id)


def instance_history(instance_id: str, authorization: str | None):
    authorized_live_target(instance_id, authorization)
    handle = get_handle(instance_id)
    try:
        with get_terminal_lock(instance_id).background():
            return handle.call("history", {"limit": 100}, timeout=20)
    except MarketDataError as error:
        raise HTTPException(503, error.detail()) from error


def build_router(
    *,
    live_allowed: Callable[[str | None], bool],
    current_mode: Callable[[str, bool], str],
    paper_state: Callable[..., Any],
    paper_trade: Callable[..., Any],
    market_provider: Callable[[], Any],
) -> APIRouter:
    """Instance routes; mounted at ``/api/trading/instances`` via ``BE.trading_sessions``."""

    router = APIRouter(prefix="/instances", tags=["trading"])

    def required(instance_id: str) -> InstanceHandle:
        handle = get_handle(instance_id)
        if handle is None:
            raise HTTPException(
                404, {"code": "unknown_instance", "message": "Unknown MT5 instance."}
            )
        return handle

    def live_target(instance_id: str) -> InstanceLiveTrading:
        handle = required(instance_id)
        if handle.descriptor().get("role") not in TRADE_ROLES:
            raise HTTPException(
                409,
                {
                    "code": "instance_not_tradable",
                    "message": "This MT5 instance is configured for market data only.",
                },
            )
        if not handle.descriptor().get("connected"):
            raise HTTPException(
                503,
                {"code": "instance_unavailable", "message": "MT5 instance offline."},
            )
        return trader(instance_id)

    @router.get("")
    def list_instances(
        authorization: str | None = Header(default=None),
    ) -> dict[str, Any]:
        # Only instances assigned to the caller (trade grants or data source).
        principal = principal_for(authorization)
        visible = visible_instance_ids(principal)
        detailed = live_allowed(authorization)
        return {
            "instances": [
                public_descriptor(
                    item, detailed and principal.may_trade(item.id), principal
                )
                for item in handles()
                if item.id in visible
            ]
        }

    @router.get("/{instance_id}/state")
    def instance_state(
        instance_id: str,
        owner=Depends(workspace_owner),
        authorization: str | None = Header(default=None),
        market=Depends(market_provider),
    ):
        require_trade_target(authorization, instance_id)
        required(instance_id)
        allowed = live_allowed(authorization)
        if current_mode(owner.id, allowed) != "live":
            return paper_state(owner, authorization, market)
        require_live_access(authorization)
        snapshot = live_target(instance_id).snapshot()
        return {
            **snapshot,
            "mode": "live",
            "liveAllowed": True,
            "instanceId": instance_id,
        }

    @router.post("/{instance_id}/trade")
    def instance_trade(
        instance_id: str,
        body: TradeInput,
        request: Request,
        owner=Depends(workspace_owner),
        authorization: str | None = Header(default=None),
        market=Depends(market_provider),
    ):
        check_origin(request.headers.get("origin"))
        require_trade_target(authorization, instance_id)
        required(instance_id)
        allowed = live_allowed(authorization)
        if current_mode(owner.id, allowed) != "live":
            # Paper stays the default: the order goes to the paper book unchanged.
            return paper_trade(body, owner, authorization, market)
        require_live_access(authorization)
        target = live_target(instance_id)
        local = _local_body(body, instance_id, principal_for(authorization))
        return target.execute(local)

    @router.get("/{instance_id}/history")
    def history(
        instance_id: str,
        owner=Depends(workspace_owner),
        authorization: str | None = Header(default=None),
    ):
        require_trade_target(authorization, instance_id)
        if current_mode(owner.id, live_allowed(authorization)) != "live":
            raise HTTPException(409, "Select live mode before reading broker history.")
        return instance_history(instance_id, authorization)

    return router
