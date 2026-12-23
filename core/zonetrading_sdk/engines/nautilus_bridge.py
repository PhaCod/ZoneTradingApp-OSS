"""Optional NautilusTrader / Rust hot-path execution engine bridge (Issue #82).

Design principles:
- Pure Python stdlib + optional lazy detection of ``nautilus_trader`` and Rust hot-path.
- ZERO mandatory external dependencies and ZERO GPL/AGPL dependencies.
- Disabled by default (``enabled=False``) and defaults to ``APPROVAL_REQUIRED``.
- Gracefully degrades to an injectable native fallback (``fallback_router`` /
  ``fallback_node``) with a structured diagnostic notice whenever disabled or when
  optional packages/binaries are not installed.
- Enforces all hard safety invariants BEFORE forwarding to either the external
  engine adapter or the native fallback:
    1. Canonical 3-part ``instrument_id`` (``provider:market:symbol``) required.
    2. ``APPROVAL_REQUIRED`` blocks non-``reduce_only`` live orders (HTTP 403).
    3. Human JWT Kill Switch blocks new entries (HTTP 423 ``kill_switch_active``).
    4. ``reduce_only=True`` protective exits are ALWAYS permitted.
    5. Strict secret redaction across config, ``__repr__``, diagnostics, and errors.
"""

from __future__ import annotations

import importlib.metadata
import importlib.util
import os
import re
import shutil
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any, Literal

from zonetrading_sdk.errors import CanonicalBrokerError
from zonetrading_sdk.execution.autonomous import DEFAULT_AUTONOMY_MODE
from zonetrading_sdk.models import (
    ExecutionReceipt,
    InstrumentId,
    OrderRequest,
    OrderStatus,
)
from zonetrading_sdk.ohlc.models import CanonicalBar, normalize_timeframe

BridgeBackend = Literal["auto", "nautilus_trader", "rust_hotpath"]

_REDACTED = "***REDACTED***"

_SENSITIVE_KEY_RE = re.compile(
    r"(api[_-]?key|api[_-]?secret|secret|token|password|passwd|passphrase|credential|authorization|bearer|private[_-]?key)",
    re.IGNORECASE,
)

_BEARER_VALUE_RE = re.compile(r"(Bearer\s+)[A-Za-z0-9._~+/=-]+", re.IGNORECASE)
_KV_SECRET_RE = re.compile(
    r"((?:api[_-]?key|api[_-]?secret|secret|token|password|passwd|passphrase|authorization)\s*[=:]\s*)([^\s,;\"'&]+)",
    re.IGNORECASE,
)

_NAUTILUS_EVENT_STATUS_MAP: dict[str, OrderStatus] = {
    "OrderInitialized": "PENDING",
    "OrderSubmitted": "PENDING",
    "OrderAccepted": "OPEN",
    "OrderPendingUpdate": "OPEN",
    "OrderPendingCancel": "OPEN",
    "OrderUpdated": "OPEN",
    "OrderPartiallyFilled": "PARTIAL",
    "OrderFilled": "FILLED",
    "OrderCanceled": "CANCELLED",
    "OrderCancelled": "CANCELLED",
    "OrderRejected": "REJECTED",
    "OrderDenied": "REJECTED",
    "OrderExpired": "CANCELLED",
    "PENDING": "PENDING",
    "SUBMITTED": "PENDING",
    "ACCEPTED": "OPEN",
    "OPEN": "OPEN",
    "PARTIAL": "PARTIAL",
    "PARTIALLY_FILLED": "PARTIAL",
    "FILLED": "FILLED",
    "CANCELLED": "CANCELLED",
    "CANCELED": "CANCELLED",
    "REJECTED": "REJECTED",
}

_TIMEFRAME_TO_NAUTILUS_SPEC: dict[str, str] = {
    "1m": "1-MINUTE",
    "3m": "3-MINUTE",
    "5m": "5-MINUTE",
    "15m": "15-MINUTE",
    "30m": "30-MINUTE",
    "1h": "1-HOUR",
    "2h": "2-HOUR",
    "4h": "4-HOUR",
    "1d": "1-DAY",
    "1w": "1-WEEK",
}

_NAUTILUS_SPEC_TO_TIMEFRAME: dict[str, str] = {
    v: k for k, v in _TIMEFRAME_TO_NAUTILUS_SPEC.items()
}


# ---------------------------------------------------------------------------
# Secret redaction helpers
# ---------------------------------------------------------------------------


def _collect_secret_values(config: BridgeConfig | None) -> tuple[str, ...]:
    if config is None:
        return ()
    values: list[str] = []
    for attr in ("api_key", "api_secret", "auth_token"):
        val = getattr(config, attr, None)
        if isinstance(val, str) and val.strip():
            values.append(val)
    for k, v in config.extras.items():
        if _SENSITIVE_KEY_RE.search(str(k)) and isinstance(v, str) and v.strip():
            values.append(v)
    return tuple(sorted(set(values), key=len, reverse=True))


def redact_text(text: str, *, secrets: tuple[str, ...] = ()) -> str:
    """Scrub known secret values and common credential patterns from free text."""
    out = str(text)
    for secret in secrets:
        if secret and secret in out:
            out = out.replace(secret, _REDACTED)
    out = _BEARER_VALUE_RE.sub(rf"\1{_REDACTED}", out)
    out = _KV_SECRET_RE.sub(rf"\1{_REDACTED}", out)
    return out


def redact_value(value: Any, *, secrets: tuple[str, ...] = ()) -> Any:
    """Recursively redact sensitive keys and secret substrings in mappings/sequences."""
    if isinstance(value, Mapping):
        sanitized: dict[str, Any] = {}
        for k, v in value.items():
            key_str = str(k)
            if _SENSITIVE_KEY_RE.search(key_str):
                sanitized[key_str] = _REDACTED if v is not None else None
            else:
                sanitized[key_str] = redact_value(v, secrets=secrets)
        return sanitized
    if isinstance(value, list):
        return [redact_value(item, secrets=secrets) for item in value]
    if isinstance(value, tuple):
        return [redact_value(item, secrets=secrets) for item in value]
    if isinstance(value, str):
        return redact_text(value, secrets=secrets)
    return value


# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class BridgeConfig:
    """Configuration for the optional NautilusTrader / Rust hot-path bridge.

    Disabled by default (``enabled=False``) and defaults to ``APPROVAL_REQUIRED``
    with live execution disallowed until explicitly opted in.
    """

    enabled: bool = False
    backend: BridgeBackend = "auto"
    autonomy_mode: str = DEFAULT_AUTONOMY_MODE
    allow_live_execution: bool = False
    api_key: str | None = field(default=None, repr=False)
    api_secret: str | None = field(default=None, repr=False)
    auth_token: str | None = field(default=None, repr=False)
    rust_endpoint: str | None = None
    extras: Mapping[str, Any] = field(default_factory=dict, repr=False)

    def __post_init__(self) -> None:
        if self.backend not in ("auto", "nautilus_trader", "rust_hotpath"):
            raise ValueError(
                f"Unsupported bridge backend {self.backend!r}. "
                "Expected 'auto', 'nautilus_trader', or 'rust_hotpath'."
            )
        if not isinstance(self.autonomy_mode, str) or not self.autonomy_mode.strip():
            raise ValueError("autonomy_mode must be a non-empty string.")
        object.__setattr__(self, "autonomy_mode", self.autonomy_mode.strip().upper())

    def redacted_dict(self) -> dict[str, Any]:
        secrets = _collect_secret_values(self)
        return {
            "enabled": bool(self.enabled),
            "backend": self.backend,
            "autonomyMode": self.autonomy_mode,
            "allowLiveExecution": bool(self.allow_live_execution),
            "apiKey": _REDACTED if self.api_key else None,
            "apiSecret": _REDACTED if self.api_secret else None,
            "authToken": _REDACTED if self.auth_token else None,
            "rustEndpoint": redact_text(self.rust_endpoint, secrets=secrets)
            if self.rust_endpoint
            else None,
            "extras": redact_value(dict(self.extras), secrets=secrets),
        }

    def __repr__(self) -> str:
        return (
            f"BridgeConfig(enabled={self.enabled!r}, backend={self.backend!r}, "
            f"autonomy_mode={self.autonomy_mode!r}, "
            f"allow_live_execution={self.allow_live_execution!r}, "
            f"api_key={_REDACTED if self.api_key else None!r}, "
            f"api_secret={_REDACTED if self.api_secret else None!r}, "
            f"auth_token={_REDACTED if self.auth_token else None!r}, "
            f"rust_endpoint={redact_text(self.rust_endpoint, secrets=_collect_secret_values(self)) if self.rust_endpoint else None!r}, "
            f"extras={redact_value(dict(self.extras), secrets=_collect_secret_values(self))!r})"
        )


# ---------------------------------------------------------------------------
# Optional backend auto-detection (never crashes on import)
# ---------------------------------------------------------------------------


def _safe_find_spec(module_name: str) -> bool:
    try:
        return importlib.util.find_spec(module_name) is not None
    except (ImportError, ValueError, ModuleNotFoundError):
        return False


def _safe_package_version(dist_name: str) -> str | None:
    try:
        return importlib.metadata.version(dist_name)
    except Exception:
        return None


def detect_nautilus_trader() -> dict[str, Any]:
    """Lazily detect optional ``nautilus_trader`` package without importing it."""
    available = _safe_find_spec("nautilus_trader")
    version = _safe_package_version("nautilus_trader") if available else None
    install_hint = "pip install 'nautilus_trader>=1.200'"
    return {
        "backend": "nautilus_trader",
        "available": available,
        "module": "nautilus_trader",
        "version": version,
        "installHint": install_hint,
        "reason": (
            f"nautilus_trader detected (version={version or 'unknown'})."
            if available
            else f"Optional package 'nautilus_trader' is not installed. Install with: {install_hint}"
        ),
    }


def detect_rust_hotpath() -> dict[str, Any]:
    """Lazily detect optional Rust hot-path Python extension or binary."""
    module_name: str | None = None
    for candidate in ("zonetrading_rust_hotpath", "zt_hotpath"):
        if _safe_find_spec(candidate):
            module_name = candidate
            break
    env_bin = os.environ.get("ZONETRADING_RUST_HOTPATH_BIN", "").strip()
    binary_path: str | None = None
    if env_bin and os.path.isfile(env_bin) and os.access(env_bin, os.X_OK):
        binary_path = env_bin
    else:
        binary_path = shutil.which("zonetrading-hotpath")

    available = module_name is not None or binary_path is not None
    version = _safe_package_version(module_name) if module_name else None
    install_hint = (
        "Build/install optional Rust hot-path crate (zonetrading_rust_hotpath) "
        "or set ZONETRADING_RUST_HOTPATH_BIN to the compiled binary path."
    )
    return {
        "backend": "rust_hotpath",
        "available": available,
        "module": module_name,
        "binary": binary_path,
        "version": version,
        "installHint": install_hint,
        "reason": (
            "Rust hot-path backend detected."
            if available
            else f"Optional Rust hot-path backend is not installed. {install_hint}"
        ),
    }


def _resolve_backend(
    config: BridgeConfig,
    *,
    nautilus_info: dict[str, Any],
    rust_info: dict[str, Any],
    has_external_engine: bool = False,
) -> tuple[str, bool, str]:
    """Return ``(resolved_backend, degraded, notice)``."""
    if not config.enabled:
        return (
            "native_fallback",
            True,
            "External engine bridge is disabled (enabled=False); using native fallback.",
        )

    if config.backend == "nautilus_trader":
        if nautilus_info.get("available") or has_external_engine:
            return (
                "nautilus_trader",
                False,
                "Routing through NautilusTrader execution bridge.",
            )
        return (
            "native_fallback",
            True,
            f"Degraded to native fallback: {nautilus_info.get('reason', 'nautilus_trader unavailable.')}",
        )

    if config.backend == "rust_hotpath":
        if rust_info.get("available") or has_external_engine:
            return (
                "rust_hotpath",
                False,
                "Routing through Rust hot-path execution bridge.",
            )
        return (
            "native_fallback",
            True,
            f"Degraded to native fallback: {rust_info.get('reason', 'rust_hotpath unavailable.')}",
        )

    # backend == "auto"
    if rust_info.get("available"):
        return ("rust_hotpath", False, "Auto-selected Rust hot-path execution bridge.")
    if nautilus_info.get("available"):
        return ("nautilus_trader", False, "Auto-selected NautilusTrader execution bridge.")
    if has_external_engine:
        return (
            "nautilus_trader",
            False,
            "Using injected external execution bridge adapter.",
        )
    return (
        "native_fallback",
        True,
        "Degraded to native fallback: neither nautilus_trader nor Rust hot-path is installed. "
        f"({nautilus_info.get('installHint', '')})",
    )


def get_bridge_diagnostics(
    config: BridgeConfig | None = None,
    *,
    nautilus_detector: Callable[[], dict[str, Any]] | None = None,
    rust_detector: Callable[[], dict[str, Any]] | None = None,
    has_external_engine: bool = False,
) -> dict[str, Any]:
    """Return redacted readiness diagnostics and install instructions."""
    cfg = config or BridgeConfig()
    secrets = _collect_secret_values(cfg)
    nautilus_info = (nautilus_detector or detect_nautilus_trader)()
    rust_info = (rust_detector or detect_rust_hotpath)()
    resolved, degraded, notice = _resolve_backend(
        cfg,
        nautilus_info=nautilus_info,
        rust_info=rust_info,
        has_external_engine=has_external_engine,
    )
    return {
        "enabled": bool(cfg.enabled),
        "requestedBackend": cfg.backend,
        "resolvedBackend": resolved,
        "degraded": degraded,
        "notice": redact_text(notice, secrets=secrets),
        "autonomyMode": cfg.autonomy_mode,
        "allowLiveExecution": bool(cfg.allow_live_execution),
        "config": cfg.redacted_dict(),
        "detectors": {
            "nautilus_trader": redact_value(nautilus_info, secrets=secrets),
            "rust_hotpath": redact_value(rust_info, secrets=secrets),
        },
        "installInstructions": {
            "nautilus_trader": nautilus_info.get("installHint", ""),
            "rust_hotpath": rust_info.get("installHint", ""),
        },
    }


# ---------------------------------------------------------------------------
# Bidirectional parity translators
# ---------------------------------------------------------------------------


def _require_canonical_instrument_id(
    value: str | InstrumentId,
    *,
    secrets: tuple[str, ...] = (),
) -> InstrumentId:
    if isinstance(value, InstrumentId):
        return value
    try:
        return InstrumentId.parse(str(value or ""))
    except ValueError as exc:
        raise CanonicalBrokerError(
            redact_text(
                f"Canonical 3-part instrument_id ('provider:market:symbol') is required; got {value!r}.",
                secrets=secrets,
            ),
            code="INVALID_INSTRUMENT_ID",
            status_code=400,
            extra={"symbol": redact_text(str(value or ""), secrets=secrets)},
        ) from exc


def canonical_bar_to_nautilus(
    bar: CanonicalBar,
    instrument_id: str | InstrumentId,
) -> dict[str, Any]:
    """Translate a ``CanonicalBar`` into a NautilusTrader-compatible bar payload."""
    cid = _require_canonical_instrument_id(instrument_id)
    tf = normalize_timeframe(bar.timeframe)
    spec = _TIMEFRAME_TO_NAUTILUS_SPEC.get(tf, tf.upper())
    ts_ns = int(bar.time_sec) * 1_000_000_000
    return {
        "instrument_id": cid.canonical,
        "bar_type": f"{cid.canonical}-{spec}-LAST-EXTERNAL",
        "timeframe": tf,
        "open": float(bar.open),
        "high": float(bar.high),
        "low": float(bar.low),
        "close": float(bar.close),
        "volume": float(bar.volume),
        "ts_event": ts_ns,
        "ts_init": ts_ns,
        "source": str(bar.source),
        "closed": bool(bar.closed),
    }


def nautilus_bar_to_canonical(payload: Mapping[str, Any]) -> CanonicalBar:
    """Translate a NautilusTrader bar payload back into a ``CanonicalBar``."""
    if "time_sec" in payload:
        time_sec = int(payload["time_sec"])
    elif "timeSec" in payload:
        time_sec = int(payload["timeSec"])
    elif "ts_event" in payload:
        time_sec = int(int(payload["ts_event"]) // 1_000_000_000)
    elif "tsEvent" in payload:
        time_sec = int(int(payload["tsEvent"]) // 1_000_000_000)
    else:
        raise ValueError("Nautilus bar payload missing 'ts_event' / 'time_sec'.")

    tf_raw = payload.get("timeframe")
    if tf_raw:
        tf = normalize_timeframe(str(tf_raw))
    else:
        bar_type = str(payload.get("bar_type", "") or payload.get("barType", ""))
        matched_tf: str | None = None
        for spec, canonical_tf in _NAUTILUS_SPEC_TO_TIMEFRAME.items():
            if f"-{spec}-" in bar_type.upper():
                matched_tf = canonical_tf
                break
        if matched_tf is None:
            raise ValueError(
                f"Cannot infer canonical timeframe from Nautilus bar payload (bar_type={bar_type!r})."
            )
        tf = matched_tf

    return CanonicalBar(
        time_sec=time_sec,
        open=float(payload["open"]),
        high=float(payload["high"]),
        low=float(payload["low"]),
        close=float(payload["close"]),
        volume=float(payload.get("volume", 0.0)),
        source=str(payload.get("source", "nautilus_trader")),
        timeframe=tf,
        closed=bool(payload.get("closed", True)),
    )


def order_request_to_nautilus(req: OrderRequest) -> dict[str, Any]:
    """Translate a canonical ``OrderRequest`` into a NautilusTrader command payload."""
    cid = _require_canonical_instrument_id(req.symbol)
    tags: list[str] = []
    if req.strategy_id:
        tags.append(f"strategy_id:{req.strategy_id}")
    if req.strategy_version_id:
        tags.append(f"strategy_version_id:{req.strategy_version_id}")
    if req.deployment_id:
        tags.append(f"deployment_id:{req.deployment_id}")
    return {
        "client_order_id": req.client_order_id,
        "instrument_id": cid.canonical,
        "order_side": req.side,
        "order_type": req.order_type,
        "quantity": float(req.quantity),
        "price": float(req.price) if req.price is not None else None,
        "stop_loss": float(req.stop_loss) if req.stop_loss is not None else None,
        "take_profit": float(req.take_profit) if req.take_profit is not None else None,
        "reduce_only": bool(req.reduce_only),
        "expected_trade_mode": req.expected_trade_mode,
        "comment": req.comment,
        "strategy_id": req.strategy_id,
        "strategy_version_id": req.strategy_version_id,
        "deployment_id": req.deployment_id,
        "tags": tags,
    }


def nautilus_event_to_receipt(
    event: Mapping[str, Any],
    *,
    secrets: tuple[str, ...] = (),
) -> ExecutionReceipt:
    """Translate a NautilusTrader order event payload into an ``ExecutionReceipt``."""
    client_order_id = str(
        event.get("client_order_id", event.get("clientOrderId", ""))
    )
    broker_order_id = str(
        event.get(
            "venue_order_id",
            event.get("broker_order_id", event.get("brokerOrderId", "")),
        )
    )
    raw_status = str(
        event.get("event_type", event.get("eventType", event.get("status", "FILLED")))
    )
    status: OrderStatus = _NAUTILUS_EVENT_STATUS_MAP.get(raw_status, "PENDING")
    if status == "PENDING" and raw_status.upper() in _NAUTILUS_EVENT_STATUS_MAP:
        status = _NAUTILUS_EVENT_STATUS_MAP[raw_status.upper()]

    filled_qty = float(
        event.get(
            "filled_qty",
            event.get("filledQty", event.get("last_qty", event.get("lastQty", 0.0))),
        )
    )
    avg_fill_price = float(
        event.get(
            "avg_fill_price",
            event.get(
                "avgFillPrice",
                event.get("avg_px", event.get("last_px", event.get("lastPx", 0.0))),
            ),
        )
    )
    commission = float(event.get("commission", 0.0))
    retcode = int(event.get("retcode", 0))
    message = redact_text(
        str(event.get("message", event.get("reason", ""))),
        secrets=secrets,
    )
    latency_ms = int(event.get("latency_ms", event.get("latencyMs", 0)))
    raw_payload = redact_value(dict(event), secrets=secrets)
    return ExecutionReceipt(
        client_order_id=client_order_id,
        broker_order_id=broker_order_id,
        status=status,
        filled_qty=filled_qty,
        avg_fill_price=avg_fill_price,
        commission=commission,
        retcode=retcode,
        message=message,
        latency_ms=latency_ms,
        raw=raw_payload,
    )


# ---------------------------------------------------------------------------
# Engine Bridge
# ---------------------------------------------------------------------------


class NautilusEngineBridge:
    """Optional NautilusTrader / Rust hot-path execution bridge with safe degradation.

    Enforces ALL hard safety invariants BEFORE forwarding to either the external
    engine adapter or the native fallback (``fallback_router`` / ``fallback_node``).
    """

    def __init__(
        self,
        config: BridgeConfig | None = None,
        *,
        fallback_router: Any | None = None,
        fallback_node: Any | None = None,
        external_engine: Any | None = None,
        kill_switch_check: Callable[[str], bool] | None = None,
        nautilus_detector: Callable[[], dict[str, Any]] | None = None,
        rust_detector: Callable[[], dict[str, Any]] | None = None,
        instrument_registry: Any | None = None,
    ) -> None:
        self.config: BridgeConfig = config or BridgeConfig()
        self.fallback_router = fallback_router
        self.fallback_node = fallback_node
        self.external_engine = external_engine
        self._kill_switch_check = kill_switch_check
        self._nautilus_detector = nautilus_detector or detect_nautilus_trader
        self._rust_detector = rust_detector or detect_rust_hotpath
        self.instrument_registry = instrument_registry
        self._secrets: tuple[str, ...] = _collect_secret_values(self.config)

    def __repr__(self) -> str:
        return (
            f"NautilusEngineBridge(active_backend={self.active_backend!r}, "
            f"config={self.config!r})"
        )

    def diagnostics(self) -> dict[str, Any]:
        return get_bridge_diagnostics(
            self.config,
            nautilus_detector=self._nautilus_detector,
            rust_detector=self._rust_detector,
            has_external_engine=self.external_engine is not None,
        )

    @property
    def active_backend(self) -> str:
        return str(self.diagnostics()["resolvedBackend"])

    @property
    def is_external_active(self) -> bool:
        return self.active_backend != "native_fallback"

    def is_kill_switch_active(self, owner_id: str) -> bool:
        if self._kill_switch_check is not None:
            return bool(self._kill_switch_check(owner_id))
        guard = getattr(self.fallback_router, "autonomous_guard", None)
        if guard is not None and callable(getattr(guard, "is_kill_switch_active", None)):
            return bool(guard.is_kill_switch_active(owner_id))
        return False

    def _enforce_safety_invariants(
        self,
        owner_id: str,
        req: OrderRequest,
        *,
        autonomy_mode: str | None = None,
    ) -> InstrumentId:
        # 1. Canonical 3-part instrument_id required (rejects bare ambiguous symbols)
        cid = _require_canonical_instrument_id(req.symbol, secrets=self._secrets)
        if self.instrument_registry is not None:
            self.instrument_registry.resolve(cid.canonical)

        # 4. reduce_only=True protective exits are ALWAYS permitted!
        if req.reduce_only:
            return cid

        # 3. Human JWT Kill Switch blocks new entries (HTTP 423 kill_switch_active)
        if self.is_kill_switch_active(owner_id):
            raise CanonicalBrokerError(
                redact_text(
                    "Emergency kill switch is active; all new entry orders are blocked.",
                    secrets=self._secrets,
                ),
                code="kill_switch_active",
                status_code=423,
                extra={"ownerId": owner_id, "instrumentId": cid.canonical},
            )

        # 2. APPROVAL_REQUIRED blocks non-reduce_only live orders (HTTP 403)
        effective_mode = str(
            autonomy_mode if autonomy_mode is not None else self.config.autonomy_mode
        ).strip().upper()
        if req.expected_trade_mode == "REAL" and (
            effective_mode != "AUTONOMOUS_LIVE" or not self.config.allow_live_execution
        ):
            raise CanonicalBrokerError(
                redact_text(
                    f"Live order blocked: autonomy_mode is '{effective_mode}' "
                    f"and allow_live_execution={self.config.allow_live_execution}. "
                    "Explicit AUTONOMOUS_LIVE opt-in required.",
                    secrets=self._secrets,
                ),
                code="APPROVAL_REQUIRED",
                status_code=403,
                extra={
                    "autonomyMode": effective_mode,
                    "allowLiveExecution": bool(self.config.allow_live_execution),
                    "instrumentId": cid.canonical,
                },
            )

        return cid

    def publish_bar(
        self,
        bar: CanonicalBar,
        instrument_id: str | InstrumentId,
    ) -> dict[str, Any]:
        """Translate and optionally publish a bar to the active external engine."""
        payload = canonical_bar_to_nautilus(bar, instrument_id)
        diag = self.diagnostics()
        if (
            not diag["degraded"]
            and self.external_engine is not None
            and callable(getattr(self.external_engine, "publish_bar", None))
        ):
            self.external_engine.publish_bar(payload)
            return {
                "routedTo": diag["resolvedBackend"],
                "degraded": False,
                "payload": payload,
            }
        return {
            "routedTo": "native_fallback",
            "degraded": True,
            "notice": diag["notice"],
            "payload": payload,
        }

    def submit_order(
        self,
        owner_id: str,
        account_key: str,
        req: OrderRequest,
        *,
        actor_type: str = "human",
        actor_id: str | None = None,
        bot_id: str | None = None,
        autonomy_mode: str | None = None,
    ) -> ExecutionReceipt:
        """Validate safety invariants, then route to external engine or native fallback."""
        self._enforce_safety_invariants(
            owner_id,
            req,
            autonomy_mode=autonomy_mode,
        )

        diag = self.diagnostics()
        if (
            not diag["degraded"]
            and self.external_engine is not None
            and callable(getattr(self.external_engine, "submit_order", None))
        ):
            cmd = order_request_to_nautilus(req)
            try:
                raw_event = self.external_engine.submit_order(
                    cmd,
                    owner_id=owner_id,
                    account_key=account_key,
                    actor_type=actor_type,
                    actor_id=actor_id,
                    bot_id=bot_id,
                )
            except CanonicalBrokerError as exc:
                raise CanonicalBrokerError(
                    redact_text(str(exc), secrets=self._secrets),
                    code=exc.code,
                    status_code=exc.status_code,
                    extra=redact_value(exc.extra, secrets=self._secrets),
                ) from exc
            except Exception as exc:
                raise CanonicalBrokerError(
                    redact_text(
                        f"External engine '{diag['resolvedBackend']}' error: {exc}",
                        secrets=self._secrets,
                    ),
                    code="EXTERNAL_ENGINE_ERROR",
                    status_code=502,
                    extra={"backend": diag["resolvedBackend"]},
                ) from exc

            if isinstance(raw_event, ExecutionReceipt):
                return ExecutionReceipt(
                    client_order_id=raw_event.client_order_id,
                    broker_order_id=raw_event.broker_order_id,
                    status=raw_event.status,
                    filled_qty=raw_event.filled_qty,
                    avg_fill_price=raw_event.avg_fill_price,
                    commission=raw_event.commission,
                    message=redact_text(raw_event.message, secrets=self._secrets),
                    raw=redact_value(raw_event.raw, secrets=self._secrets),
                )
            if isinstance(raw_event, Mapping):
                return nautilus_event_to_receipt(raw_event, secrets=self._secrets)
            raise CanonicalBrokerError(
                "External engine returned unsupported receipt type.",
                code="EXTERNAL_ENGINE_ERROR",
                status_code=502,
                extra={"backend": diag["resolvedBackend"]},
            )

        # Graceful degradation to injectable native fallback
        if self.fallback_router is not None:
            return self.fallback_router.submit_order(
                owner_id,
                account_key,
                req,
                actor_type=actor_type,
                actor_id=actor_id,
                bot_id=bot_id,
                autonomy_mode=autonomy_mode,
            )

        if self.fallback_node is not None:
            submit_fn = getattr(self.fallback_node, "_execute_submit_order", None)
            if callable(submit_fn):
                receipt = submit_fn(req)
                if isinstance(receipt, ExecutionReceipt):
                    return receipt
            public_fn = getattr(self.fallback_node, "submit_order", None)
            if callable(public_fn):
                return public_fn(req)

        raise CanonicalBrokerError(
            redact_text(
                f"{diag['notice']} No native fallback router/node is configured.",
                secrets=self._secrets,
            ),
            code="NO_FALLBACK_ENGINE",
            status_code=503,
            extra={
                "resolvedBackend": diag["resolvedBackend"],
                "degraded": diag["degraded"],
            },
        )
