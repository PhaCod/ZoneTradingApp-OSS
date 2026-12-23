"""Scoped FastAPI endpoints under ``/api/agent/*`` for AI Agent integration.

Implements the REST surface defined in ``docs/agent-integration-contract.md``:
- Token management (Human JWT only): ``GET/POST /api/agent/tokens``, ``DELETE /api/agent/tokens/{token_id}``
- Risk policy: ``GET /api/agent/risk-policy``, ``PUT /api/agent/risk-policy`` (Human JWT only)
- Identity: ``GET /api/agent/whoami``
- Market data & verified facts (``read:market``): ``GET /api/agent/candles``, ``POST /api/agent/market-facts``
- Headless Pine validation & backtesting (``run:backtest``): ``POST /api/agent/pine/validate``, ``POST /api/agent/backtest``
- Quantitative analytics (``run:backtest``): ``POST /api/agent/quant/walk-forward``, ``POST /api/agent/quant/monte-carlo``, ``POST /api/agent/quant/param-sweep``
- Workspace strategy save (``write:workspace``): ``POST /api/agent/workspace/strategies``
- Paper trading (``trade:paper``): ``GET /api/agent/paper/state``, ``POST /api/agent/paper/orders``
- Portfolio summary & history (``read:portfolio``): ``GET /api/agent/portfolio/summary``, ``GET /api/agent/portfolio/history``
- Proposals & audit: ``GET/POST /api/agent/proposals``, ``GET /api/agent/proposals/{proposal_id}``,
  ``POST /api/agent/proposals/{proposal_id}/approve`` (Human JWT only),
  ``POST /api/agent/proposals/{proposal_id}/reject`` (Human JWT only), ``GET /api/agent/audit``

Safety invariants:
- This module never imports ``MetaTrader5`` or ``BE.app`` at import time.
- Never sends live MT5 orders; proposal approval only invokes an executor if one is
  explicitly injected AND ``policy.allow_live_execution`` is True (for ``live_order``).
- Never exposes secrets, credentials, or raw tokens in responses or audit logs.
"""

from __future__ import annotations

import json
import math
import os
import re
import subprocess
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterator, Literal, Sequence
from uuid import uuid4

from fastapi import APIRouter, Body, Depends, Header, HTTPException, Query
from pydantic import BaseModel, Field

from BE import access_control, agent_auth, agent_proposals, agent_risk, agent_scale
from BE.chart_assistant_analysis import verify_facts
from BE.live_trading import PartialTargetInput, TradeInput
from BE.market_data.provider import MarketDataError
from BE.market_data.registry import active_registry
from BE.paper_broker import execute_paper, validate_quote
from BE.trading_sessions import (
    current_mode,
    read_book,
    refresh_book,
    trading_connection,
    write_book,
)
from BE.workspace_storage import connection

router = APIRouter(prefix="/api/agent", tags=["agent"])

_TIMEFRAME_RE = re.compile(r"^(\d+)([smhdwSMHDW])$")
_UNIT_SECONDS = {
    "s": 1,
    "m": 60,
    "h": 3600,
    "d": 86400,
    "w": 604800,
}

DEFAULT_HEADLESS_TIMEOUT_MS = 10_000
MIN_HEADLESS_TIMEOUT_MS = 500
MAX_HEADLESS_TIMEOUT_MS = 30_000

MAX_PARAM_SWEEP_COMBINATIONS = 200
MAX_PARAM_SWEEP_TIMEOUT_SEC = 15.0


def _sanitize_finite(value: Any) -> Any:
    """Recursively replace non-finite floats (NaN/Inf) with None for strict JSON."""
    if isinstance(value, bool) or value is None:
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, int):
        return value
    if isinstance(value, dict):
        return {str(k): _sanitize_finite(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_sanitize_finite(item) for item in value]
    return value


def _ensure_finite_json(payload: dict[str, Any]) -> dict[str, Any]:
    """Sanitize payload and verify strict JSON serializability (allow_nan=False)."""
    cleaned = _sanitize_finite(payload)
    json.dumps(cleaned, allow_nan=False)
    return cleaned


def _pine_bars_to_candles(bars: dict[str, list[Any]]) -> list[dict[str, Any]]:
    return [
        {
            "time": bars["t"][i],
            "open": bars["o"][i],
            "high": bars["h"][i],
            "low": bars["l"][i],
            "close": bars["c"][i],
            "volume": bars["v"][i],
        }
        for i in range(len(bars["t"]))
    ]


def _resolve_quant_candles(
    *,
    bars: dict[str, Any] | list[dict[str, Any]] | None,
    symbol: str | None,
    timeframe: str,
    limit: int,
    principal: access_control.Principal,
    candle_fetcher: CandleFetcher,
    required: bool = True,
) -> list[dict[str, Any]]:
    """Resolve OHLCV candle list from PineBars, candle dicts, or symbol+timeframe fetcher."""
    if bars is not None:
        if isinstance(bars, dict):
            normalized = _normalize_pine_bars(bars)
            return _pine_bars_to_candles(normalized)
        if isinstance(bars, list):
            _, ordered = _candles_to_bars(bars)
            return ordered
        raise HTTPException(
            422,
            {
                "code": "invalid_bars",
                "message": "bars must be PineBars {t,o,h,l,c,v} or a list of OHLCV candle objects.",
            },
        )
    if symbol:
        fetched = candle_fetcher(
            symbol,
            timeframe,
            limit=limit,
            before=None,
            principal=principal,
        )
        _, ordered = _candles_to_bars(fetched.get("candles", []))
        return ordered
    if required:
        raise HTTPException(
            422,
            {
                "code": "missing_bars_or_symbol",
                "message": "Either bars or symbol must be provided.",
            },
        )
    return []


def _compute_ema(values: Sequence[float], period: int) -> list[float]:
    if not values:
        return []
    length = max(1, int(period))
    alpha = 2.0 / (length + 1.0)
    out = [float(values[0])]
    for price in values[1:]:
        out.append(alpha * float(price) + (1.0 - alpha) * out[-1])
    return out


def _compute_rsi(values: Sequence[float], period: int) -> list[float | None]:
    n = len(values)
    length = max(2, int(period))
    out: list[float | None] = [None] * n
    if n <= length:
        return out
    gains = 0.0
    losses = 0.0
    for i in range(1, length + 1):
        delta = values[i] - values[i - 1]
        if delta > 0:
            gains += delta
        else:
            losses += -delta
    avg_gain = gains / length
    avg_loss = losses / length
    out[length] = 100.0 if avg_loss <= 1e-12 else 100.0 - (100.0 / (1.0 + avg_gain / avg_loss))
    for i in range(length + 1, n):
        delta = values[i] - values[i - 1]
        gain = delta if delta > 0 else 0.0
        loss = -delta if delta < 0 else 0.0
        avg_gain = ((avg_gain * (length - 1)) + gain) / length
        avg_loss = ((avg_loss * (length - 1)) + loss) / length
        out[i] = 100.0 if avg_loss <= 1e-12 else 100.0 - (100.0 / (1.0 + avg_gain / avg_loss))
    return out


def _simulate_quant_strategy(
    strategy: str,
    closes: Sequence[float],
    params: dict[str, Any],
    *,
    initial_capital: float = 100000.0,
) -> tuple[list[float], dict[str, Any]]:
    """Deterministic built-in strategy evaluator returning ``(trade_pnls, metrics)``."""
    from zonetrading_sdk.quant.metrics import compute_performance_metrics

    pnls: list[float] = []
    n = len(closes)
    if n < 3:
        return pnls, compute_performance_metrics(pnls, initial_capital=initial_capital)

    if strategy == "ema_crossover":
        fast_len = max(1, int(params.get("fast", params.get("fastLength", 5))))
        slow_len = max(2, int(params.get("slow", params.get("slowLength", 15))))
        if fast_len >= slow_len:
            return pnls, compute_performance_metrics(pnls, initial_capital=initial_capital)
        fast_ema = _compute_ema(closes, fast_len)
        slow_ema = _compute_ema(closes, slow_len)
        entry_price: float | None = None
        for i in range(1, n):
            prev_diff = fast_ema[i - 1] - slow_ema[i - 1]
            curr_diff = fast_ema[i] - slow_ema[i]
            if entry_price is None and prev_diff <= 0.0 and curr_diff > 0.0:
                entry_price = closes[i]
            elif entry_price is not None and prev_diff >= 0.0 and curr_diff < 0.0:
                qty = (initial_capital * 0.1) / entry_price if entry_price > 0 else 0.0
                pnls.append((closes[i] - entry_price) * qty)
                entry_price = None
        if entry_price is not None and entry_price > 0:
            qty = (initial_capital * 0.1) / entry_price
            pnls.append((closes[-1] - entry_price) * qty)
    elif strategy == "rsi_reversion":
        period = max(2, int(params.get("period", params.get("length", 14))))
        oversold = float(params.get("oversold", 30.0))
        overbought = float(params.get("overbought", 70.0))
        if oversold >= overbought:
            return pnls, compute_performance_metrics(pnls, initial_capital=initial_capital)
        rsi_vals = _compute_rsi(closes, period)
        entry_price = None
        for i in range(n):
            rv = rsi_vals[i]
            if rv is None:
                continue
            if entry_price is None and rv <= oversold:
                entry_price = closes[i]
            elif entry_price is not None and rv >= overbought:
                qty = (initial_capital * 0.1) / entry_price if entry_price > 0 else 0.0
                pnls.append((closes[i] - entry_price) * qty)
                entry_price = None
        if entry_price is not None and entry_price > 0:
            qty = (initial_capital * 0.1) / entry_price
            pnls.append((closes[-1] - entry_price) * qty)
    else:
        raise HTTPException(
            422,
            {
                "code": "unsupported_quant_strategy",
                "message": f"Unsupported strategy '{strategy}'. Supported: ema_crossover, rsi_reversion.",
            },
        )

    metrics = compute_performance_metrics(pnls, initial_capital=initial_capital)
    return pnls, metrics


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _timeframe_to_seconds(timeframe: str) -> int:
    match = _TIMEFRAME_RE.match((timeframe or "").strip())
    if not match:
        return 3600
    qty = int(match.group(1))
    unit = match.group(2).lower()
    return max(1, qty * _UNIT_SECONDS[unit])


def _normalize_epoch_seconds(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if not math.isfinite(float(value)):
        return None
    ts = int(value)
    # Normalize milliseconds to UTC epoch seconds.
    if ts > 10_000_000_000:
        ts = ts // 1000
    return ts


def _candles_to_bars(candles: Sequence[dict[str, Any]]) -> tuple[dict[str, list[Any]], list[dict[str, Any]]]:
    """Normalize candle dicts into both PineBars (UTC epoch seconds) and clean candle dicts."""

    normalized_by_time: dict[int, dict[str, Any]] = {}
    for row in candles:
        if not isinstance(row, dict):
            continue
        ts = _normalize_epoch_seconds(row.get("time"))
        if ts is None:
            ts = _normalize_epoch_seconds(row.get("timestamp"))
        if ts is None:
            continue
        try:
            o = float(row["open"])
            h = float(row["high"])
            l = float(row["low"])
            c = float(row["close"])
            v = float(row.get("volume", 0.0) or 0.0)
        except (KeyError, TypeError, ValueError):
            continue
        if not all(math.isfinite(val) for val in (o, h, l, c, v)):
            continue
        normalized_by_time[ts] = {
            "time": ts,
            "open": o,
            "high": h,
            "low": l,
            "close": c,
            "volume": v,
        }

    ordered = [normalized_by_time[t] for t in sorted(normalized_by_time)]
    bars: dict[str, list[Any]] = {
        "t": [item["time"] for item in ordered],
        "o": [item["open"] for item in ordered],
        "h": [item["high"] for item in ordered],
        "l": [item["low"] for item in ordered],
        "c": [item["close"] for item in ordered],
        "v": [item["volume"] for item in ordered],
    }
    return bars, ordered


def _normalize_pine_bars(bars: dict[str, Any]) -> dict[str, list[Any]]:
    required_keys = ("t", "o", "h", "l", "c", "v")
    if not isinstance(bars, dict) or any(not isinstance(bars.get(k), list) for k in required_keys):
        raise HTTPException(
            422,
            {
                "code": "invalid_bars",
                "message": "bars must be an object with arrays t, o, h, l, c, v.",
            },
        )
    length = len(bars["t"])
    if any(len(bars[k]) != length for k in required_keys):
        raise HTTPException(
            422,
            {
                "code": "invalid_bars",
                "message": "All OHLCV arrays in bars must have equal length.",
            },
        )
    times: list[int] = []
    for raw_t in bars["t"]:
        ts = _normalize_epoch_seconds(raw_t)
        if ts is None:
            raise HTTPException(
                422,
                {"code": "invalid_bars", "message": "bars.t must contain finite timestamps."},
            )
        times.append(ts)
    return {
        "t": times,
        "o": [float(x) for x in bars["o"]],
        "h": [float(x) for x in bars["h"]],
        "l": [float(x) for x in bars["l"]],
        "c": [float(x) for x in bars["c"]],
        "v": [float(x) for x in bars["v"]],
    }


# --- Auth & Principal Helpers -------------------------------------------------


def _require_authenticated_principal(authorization: str | None) -> access_control.Principal:
    if not authorization:
        raise access_control.http_error(401, access_control.SESSION_INVALID)
    raw = authorization.strip()
    if raw.lower().startswith("bearer "):
        token = raw[7:].strip()
        claims = agent_scale.verify_internal_session_jwt(token)
        if claims is not None:
            from types import SimpleNamespace
            from BE import user_access

            sub = str(claims.get("sub") or "")
            email = str(claims.get("email") or "")
            access = user_access.access_for_user(sub) or SimpleNamespace(
                user_id=sub,
                email=email,
                role="user",
                locked=False,
                sessions_revoked_after=0,
            )
            return access_control.Principal(
                access,  # type: ignore[arg-type]
                agent_token_id=str(claims.get("tid") or ""),
                agent_token_name=str(claims.get("tname") or ""),
                agent_scopes=frozenset(str(s) for s in (claims.get("scopes") or [])),
            )
    principal = access_control.principal_for(authorization)
    if not principal.authenticated or not principal.user_id:
        raise access_control.http_error(401, access_control.SESSION_INVALID)
    return principal


def _rate_limit_key(principal: access_control.Principal) -> str:
    if principal.is_agent and principal.agent_token_id:
        return f"tok:{principal.agent_token_id}"
    return f"usr:{principal.user_id}"


def _enforce_rate_limit(principal: access_control.Principal, category: str) -> None:
    agent_scale.rate_limiter.check(_rate_limit_key(principal), category)


def _require_scope(
    authorization: str | None, required_scope: str | Sequence[str]
) -> access_control.Principal:
    principal = _require_authenticated_principal(authorization)
    agent_auth.require_agent_scope(principal, required_scope, allow_human=True)
    return principal


def _require_human(authorization: str | None) -> access_control.Principal:
    return agent_auth.require_human_principal(authorization)


def _actor_identity(principal: access_control.Principal) -> tuple[str, str]:
    if principal.is_agent:
        return "agent", str(principal.agent_token_id or "")
    return "human", str(principal.user_id or "")


def _paper_owner_id(principal: access_control.Principal) -> str:
    return f"user:{principal.user_id}"


# --- Pluggable Providers (DI-friendly for tests, zero live MT5 calls) ---------


CandleFetcher = Callable[..., dict[str, Any]]
PaperQuoteProvider = Callable[[str], tuple[dict[str, float], dict[str, Any]]]
ProposalExecutor = Callable[[dict[str, Any]], dict[str, Any]]
ProposalExecutorFactory = Callable[[access_control.Principal], ProposalExecutor | None]

_OWNER_ROUTERS_LOCK = threading.Lock()
_OWNER_EXECUTION_ROUTERS: dict[str, tuple[Any, str]] = {}


def _is_sdk_enabled() -> bool:
    """Return True when the ZoneTrading SDK kill-switch is enabled."""

    try:
        from zonetrading_sdk.fallback import is_sdk_enabled

        return bool(is_sdk_enabled())
    except Exception:
        return False


def register_execution_router_for_owner(
    owner_id: str,
    execution_router: Any,
    *,
    default_account_key: str = "paper:default",
) -> None:
    """Register an owner-scoped ``ExecutionRouter`` for proposal execution."""

    with _OWNER_ROUTERS_LOCK:
        _OWNER_EXECUTION_ROUTERS[str(owner_id)] = (
            execution_router,
            default_account_key,
        )


def unregister_execution_router_for_owner(owner_id: str) -> None:
    """Remove an owner-scoped ``ExecutionRouter`` registration."""

    with _OWNER_ROUTERS_LOCK:
        _OWNER_EXECUTION_ROUTERS.pop(str(owner_id), None)


def get_execution_router_for_owner(owner_id: str) -> tuple[Any, str] | None:
    """Return ``(execution_router, default_account_key)`` registered for ``owner_id``."""

    with _OWNER_ROUTERS_LOCK:
        return _OWNER_EXECUTION_ROUTERS.get(str(owner_id))


def clear_execution_routers() -> None:
    """Clear all registered owner-scoped ``ExecutionRouter`` instances."""

    with _OWNER_ROUTERS_LOCK:
        _OWNER_EXECUTION_ROUTERS.clear()


def _default_candle_fetcher(
    symbol: str,
    timeframe: str,
    *,
    limit: int = 200,
    before: int | None = None,
    principal: access_control.Principal | None = None,
) -> dict[str, Any]:
    registry = active_registry()
    provider, source, code = registry.resolve(symbol)
    if principal is not None:
        access_control.require_data_source(principal, source)
    if provider is None:
        raise HTTPException(
            503,
            {
                "code": "market_provider_unavailable",
                "message": f"No market data provider registered for source '{source}'.",
            },
        )
    to_ms = int(before) * 1000 if before is not None else None
    try:
        payload = provider.get_candles(
            code,
            timeframe,
            limit=limit,
            from_ms=None,
            to_ms=to_ms,
            strict=False,
        )
    except MarketDataError as error:
        raise HTTPException(status_code=error.status_code, detail=error.detail()) from error
    candles = payload.get("candles") if isinstance(payload, dict) else []
    resolved_symbol = (
        registry.format(source, payload["symbol"])
        if isinstance(payload, dict) and payload.get("symbol") and source != "mt5"
        else (payload.get("symbol") if isinstance(payload, dict) and payload.get("symbol") else symbol)
    )
    return {
        "symbol": str(resolved_symbol),
        "timeframe": timeframe,
        "source": source,
        "candles": list(candles) if isinstance(candles, list) else [],
    }


def _default_paper_quote_provider(symbol: str) -> tuple[dict[str, float], dict[str, Any]]:
    """Read-only quote lookup from the active MarketDataRegistry (never sends live orders)."""

    registry = active_registry()
    provider, source, code = registry.resolve(symbol)
    if provider is None:
        raise HTTPException(
            503,
            {
                "code": "paper_quote_unavailable",
                "message": f"No market quote provider available for '{symbol}' (source '{source}').",
            },
        )
    try:
        tick = provider.get_tick(code)
    except MarketDataError as error:
        raise HTTPException(status_code=error.status_code, detail=error.detail()) from error
    quote = validate_quote(
        {"bid": float(tick.get("bid", 0.0)), "ask": float(tick.get("ask", 0.0))}
    )
    instrument = {
        "minLot": 0.01,
        "lotStep": 0.01,
        "maxLot": 1000.0,
        "tickSize": 0.01,
        "valuePerPrice": 1.0,
    }
    return quote, instrument


def get_candle_fetcher() -> CandleFetcher:
    return _default_candle_fetcher


def get_paper_quote_provider() -> PaperQuoteProvider:
    return _default_paper_quote_provider


def get_proposal_executor() -> ProposalExecutor | None:
    """Default is None so approving proposals never calls live MT5 unless explicitly wired."""

    return None


def resolve_proposal_executor(
    principal: access_control.Principal,
) -> ProposalExecutor | None:
    """Resolve an owner-scoped SDK ``ProposalExecutor`` when SDK is enabled and registered.

    Falls back to ``None`` when ``ZONETRADING_SDK_ENABLED=0`` or when no
    ``ExecutionRouter`` with connectors has been explicitly registered for the owner.
    """

    if not _is_sdk_enabled():
        return None
    registered = get_execution_router_for_owner(str(principal.user_id))
    if registered is None:
        return None
    execution_router, default_account_key = registered
    registry = getattr(execution_router, "registry", None)
    if registry is None:
        return None
    list_keys = getattr(registry, "list_keys", None)
    if callable(list_keys) and not list_keys():
        return None
    return make_sdk_proposal_executor(
        execution_router,
        owner_id=str(principal.user_id),
        default_account_key=default_account_key,
    )


def get_proposal_executor_factory() -> ProposalExecutorFactory:
    """FastAPI dependency returning the owner-scoped proposal executor resolver."""

    return resolve_proposal_executor


def build_execution_router_for_owner(
    owner_id: str,
    *,
    quote_provider: PaperQuoteProvider | None = None,
    extra_connectors: Sequence[Any] | None = None,
) -> Any:
    """Build a ``zonetrading_sdk.ExecutionRouter`` pre-wired with the owner's PaperConnector."""

    from zonetrading_sdk import ConnectorRegistry, ExecutionRouter, PaperConnector

    registry = ConnectorRegistry()
    paper_owner = owner_id if owner_id.startswith("user:") else f"user:{owner_id}"
    registry.register(
        PaperConnector(
            account_id="default",
            owner_id=paper_owner,
            quote_provider=quote_provider or _default_paper_quote_provider,
        )
    )
    for connector in extra_connectors or ():
        registry.register(connector)
    return ExecutionRouter(registry)


def make_sdk_proposal_executor(
    execution_router: Any,
    *,
    owner_id: str | None = None,
    default_account_key: str = "paper:default",
) -> ProposalExecutor:
    """Return a ``ProposalExecutor`` backed by ``zonetrading_sdk.ExecutionRouter``."""

    from zonetrading_sdk import make_proposal_executor

    return make_proposal_executor(
        execution_router,
        owner_id=owner_id,
        default_account_key=default_account_key,
    )


# --- Headless Pine / Market-Facts CLI Runner ----------------------------------


def _headless_cli_path() -> Path:
    override = os.getenv("ZONETRADING_PINE_HEADLESS_CLI")
    if override:
        return Path(override)
    # core/BE/agent_routes.py -> parents[2] is ZoneTradingApp root
    repo_root = Path(__file__).resolve().parents[2]
    return repo_root / "web" / "src" / "features" / "pine" / "headless" / "dist" / "cli.mjs"


def run_headless_cli(
    payload: dict[str, Any], *, timeout_ms: int | None = None
) -> dict[str, Any]:
    cli_path = _headless_cli_path()
    if not cli_path.exists():
        raise HTTPException(
            503,
            {
                "code": "headless_runner_unavailable",
                "message": f"Headless Pine CLI bundle not found at {cli_path}.",
            },
        )
    clamped_ms = DEFAULT_HEADLESS_TIMEOUT_MS
    if isinstance(timeout_ms, (int, float)) and not isinstance(timeout_ms, bool):
        clamped_ms = max(MIN_HEADLESS_TIMEOUT_MS, min(MAX_HEADLESS_TIMEOUT_MS, int(timeout_ms)))
    # Give Node a small startup/teardown cushion beyond the inner Pine timeout.
    wall_timeout_sec = (clamped_ms / 1000.0) + 10.0

    try:
        completed = subprocess.run(
            ["node", str(cli_path)],
            input=json.dumps(payload, allow_nan=False),
            text=True,
            encoding="utf-8",
            capture_output=True,
            timeout=wall_timeout_sec,
            check=False,
        )
    except FileNotFoundError as error:
        raise HTTPException(
            503,
            {
                "code": "node_runtime_unavailable",
                "message": "Node.js runtime is required for headless Pine execution.",
            },
        ) from error
    except subprocess.TimeoutExpired as error:
        raise HTTPException(
            504,
            {
                "code": "headless_runner_timeout",
                "message": "Headless Pine runner exceeded wall-clock timeout.",
            },
        ) from error

    stdout = (completed.stdout or "").strip()
    if not stdout:
        stderr = (completed.stderr or "").strip()
        raise HTTPException(
            502,
            {
                "code": "headless_runner_failed",
                "message": stderr or f"Headless runner exited with code {completed.returncode}.",
            },
        )
    try:
        parsed = json.loads(stdout)
    except ValueError as error:
        raise HTTPException(
            502,
            {
                "code": "headless_runner_invalid_json",
                "message": "Headless runner produced malformed JSON output.",
            },
        ) from error
    if not isinstance(parsed, dict):
        raise HTTPException(
            502,
            {
                "code": "headless_runner_invalid_json",
                "message": "Headless runner output must be a JSON object.",
            },
        )
    return parsed


# --- Workspace Strategy Storage -----------------------------------------------


@contextmanager
def _strategy_connection() -> Iterator[Any]:
    with connection() as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS agent_strategies (
                owner_id TEXT NOT NULL,
                workspace_id TEXT NOT NULL,
                strategy_id TEXT NOT NULL,
                revision INTEGER NOT NULL,
                name TEXT NOT NULL,
                source TEXT NOT NULL,
                inputs TEXT NOT NULL,
                description TEXT NOT NULL,
                saved_at TEXT NOT NULL,
                PRIMARY KEY(owner_id, workspace_id, strategy_id)
            );
            CREATE INDEX IF NOT EXISTS idx_agent_strategies_owner
                ON agent_strategies(owner_id, saved_at DESC);
            """
        )
        yield db


# --- Paper Book Risk Metrics Helper -------------------------------------------


def _paper_book_metrics(owner_id: str) -> tuple[int, float]:
    """Return ``(open_positions_count, daily_drawdown_pct)`` from the user's paper book."""

    with trading_connection() as db:
        book = read_book(db, owner_id)
    positions = book.get("positions", [])
    open_count = len(positions)
    balance = float(book.get("balance", 100000.0) or 100000.0)
    floating = sum(float(item.get("unrealizedPnl", 0.0) or 0.0) for item in positions)
    today_prefix = datetime.now(timezone.utc).date().isoformat()
    realized_today = sum(
        float(item.get("realizedPnl", 0.0) or 0.0)
        for item in book.get("history", [])
        if str(item.get("closedAt", "")).startswith(today_prefix)
    )
    start_of_day_balance = balance - realized_today
    if start_of_day_balance <= 0:
        return open_count, 0.0
    equity_delta = realized_today + floating
    drawdown_pct = max(0.0, (-equity_delta / start_of_day_balance) * 100.0)
    return open_count, drawdown_pct


# --- Request Models -----------------------------------------------------------


class CreateTokenBody(BaseModel):
    name: str
    scopes: list[str]
    expiresInDays: int = agent_auth.DEFAULT_EXPIRES_IN_DAYS


class MarketFactsBody(BaseModel):
    symbol: str = Field(min_length=1, max_length=120)
    timeframe: str = Field(default="1h", min_length=1, max_length=16)
    limit: int = Field(default=200, ge=10, le=5000)
    paneId: str = Field(default="pane-1", min_length=1, max_length=64)
    candles: list[dict[str, Any]] | None = None


class PineValidateBody(BaseModel):
    source: str = Field(min_length=1)
    symbol: str | None = Field(default=None, max_length=120)
    timeframe: str = Field(default="1h", min_length=1, max_length=16)
    limit: int = Field(default=200, ge=1, le=5000)
    bars: dict[str, Any] | None = None
    meta: dict[str, Any] | None = None
    inputs: dict[str, Any] | None = None
    timeoutMs: int | None = None


class BacktestBody(BaseModel):
    source: str = Field(min_length=1)
    symbol: str | None = Field(default=None, max_length=120)
    timeframe: str = Field(default="1h", min_length=1, max_length=16)
    limit: int = Field(default=500, ge=1, le=50000)
    bars: dict[str, Any] | None = None
    meta: dict[str, Any] | None = None
    inputs: dict[str, Any] | None = None
    capital: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    commission: dict[str, Any] | None = None
    slippage: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    timeoutMs: int | None = None
    strategyId: str | None = Field(default=None, max_length=80)
    strategyVersionId: str | None = Field(default=None, max_length=80)


class MultiAssetBacktestBody(BaseModel):
    barsBySymbol: dict[str, list[dict[str, Any]]]
    initialCapital: float = Field(default=100_000.0, gt=0, allow_inf_nan=False)
    timeframe: str = Field(default="1d", min_length=1, max_length=16)
    strategyId: str | None = Field(default=None, max_length=80)
    strategyVersionId: str | None = Field(default=None, max_length=80)


class SaveStrategyBody(BaseModel):
    workspaceId: str | None = Field(default=None, max_length=80)
    strategyId: str | None = Field(default=None, max_length=80)
    name: str = Field(min_length=1, max_length=120)
    source: str = Field(min_length=1, max_length=200_000)
    inputs: dict[str, Any] = Field(default_factory=dict)
    description: str = Field(default="", max_length=2000)


class PaperOrderBody(BaseModel):
    requestId: str = Field(min_length=8, max_length=80)
    action: Literal[
        "place",
        "close",
        "modify",
        "modify-position",
        "modify-order",
        "cancel",
        "set-targets",
        "set-be-trigger",
    ] = "place"
    symbol: str | None = Field(default=None, max_length=80)
    side: Literal["BUY", "SELL"] | None = None
    kind: Literal["MARKET", "LIMIT", "STOP"] = "MARKET"
    ticket: int | str | None = None
    quantity: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    price: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    stopLoss: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    takeProfit: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    targets: list[PartialTargetInput] | None = Field(default=None, max_length=8)
    breakEvenTrigger: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    group: str | None = Field(default=None, pattern=r"^[A-Za-z0-9]{1,8}$")
    strategyId: str | None = Field(default=None, max_length=80)
    strategyVersionId: str | None = Field(default=None, max_length=80)
    deploymentId: str | None = Field(default=None, max_length=80)
    signalReason: str = Field(default="", max_length=500)


class CreateProposalBody(BaseModel):
    kind: Literal["live_order", "portfolio_adjustment"]
    title: str = Field(min_length=1, max_length=200)
    rationale: str = Field(default="", max_length=4000)
    payload: dict[str, Any]
    expiresInMinutes: int = agent_proposals.DEFAULT_EXPIRES_IN_MINUTES


class ProposalDecisionBody(BaseModel):
    note: str | None = Field(default=None, max_length=1000)


class WalkForwardBody(BaseModel):
    bars: dict[str, Any] | list[dict[str, Any]] | None = None
    symbol: str | None = Field(default=None, max_length=120)
    timeframe: str = Field(default="1h", min_length=1, max_length=16)
    limit: int = Field(default=300, ge=10, le=50000)
    numWindows: int = Field(default=4, ge=1, le=20)
    trainRatio: float = Field(default=0.7, gt=0.0, lt=1.0, allow_inf_nan=False)
    minTrades: int = Field(default=30, ge=1, le=10000)
    inSampleMetrics: dict[str, Any] | None = None
    outOfSampleMetrics: dict[str, Any] | None = None
    windowTradePnls: list[dict[str, Any]] | None = None
    strategy: Literal["ema_crossover", "rsi_reversion"] = "ema_crossover"
    strategyParams: dict[str, Any] | None = None
    initialCapital: float = Field(default=100000.0, gt=0, allow_inf_nan=False)


class MonteCarloBody(BaseModel):
    tradePnls: list[float] = Field(..., min_length=1, max_length=50000)
    initialCapital: float = Field(default=100000.0, gt=0, allow_inf_nan=False)
    simulations: int = Field(default=1000, ge=1, le=20000)
    seed: int = Field(default=42)


class ParamSweepBody(BaseModel):
    strategy: Literal["ema_crossover", "rsi_reversion"] = "ema_crossover"
    paramGrid: dict[str, list[Any]] = Field(..., min_length=1)
    bars: dict[str, Any] | list[dict[str, Any]] | None = None
    symbol: str | None = Field(default=None, max_length=120)
    timeframe: str = Field(default="1h", min_length=1, max_length=16)
    limit: int = Field(default=300, ge=10, le=50000)
    scoreKey: str = Field(default="sharpe", min_length=1, max_length=64)
    initialCapital: float = Field(default=100000.0, gt=0, allow_inf_nan=False)
    maxCombinations: int = Field(default=100, ge=1, le=MAX_PARAM_SWEEP_COMBINATIONS)
    timeoutSec: float = Field(
        default=10.0, gt=0.0, le=MAX_PARAM_SWEEP_TIMEOUT_SEC, allow_inf_nan=False
    )


# --- 1. Token Management (Human JWT Only) -------------------------------------


@router.get("/tokens")
def list_agent_tokens(
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_human(authorization)
    return {"tokens": agent_auth.list_tokens(principal.user_id)}


@router.post("/tokens")
def create_agent_token(
    body: CreateTokenBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_human(authorization)
    created = agent_auth.create_token(
        principal.user_id,
        body.name,
        body.scopes,
        expires_in_days=body.expiresInDays,
    )
    record = created["record"]
    agent_proposals.record_audit(
        principal.user_id,
        actor_type="human",
        actor_id=str(principal.user_id),
        action="token.create",
        resource_id=record["id"],
        status="ok",
        request_summary={
            "name": record["name"],
            "scopes": record["scopes"],
            "expiresInDays": body.expiresInDays,
        },
        response_summary={"tokenId": record["id"], "expiresAt": record["expiresAt"]},
    )
    return created


@router.delete("/tokens/{token_id}")
def revoke_agent_token(
    token_id: str,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_human(authorization)
    result = agent_auth.revoke_token(principal.user_id, token_id)
    agent_proposals.record_audit(
        principal.user_id,
        actor_type="human",
        actor_id=str(principal.user_id),
        action="token.revoke",
        resource_id=token_id,
        status="ok",
        request_summary={"tokenId": token_id},
        response_summary=result,
    )
    return result


# --- 2. Risk Policy -----------------------------------------------------------


@router.get("/risk-policy")
def get_risk_policy(
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "read:portfolio")
    return agent_risk.get_policy(principal.user_id).to_dict()


@router.put("/risk-policy")
def update_risk_policy(
    body: dict[str, Any] = Body(...),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_human(authorization)
    saved = agent_risk.save_policy(principal.user_id, body)
    payload = saved.to_dict()
    agent_proposals.record_audit(
        principal.user_id,
        actor_type="human",
        actor_id=str(principal.user_id),
        action="risk_policy.update",
        resource_id=str(principal.user_id),
        status="ok",
        request_summary=body,
        response_summary=payload,
    )
    return payload


# --- 3. Identity --------------------------------------------------------------


@router.get("/whoami")
def whoami(
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_authenticated_principal(authorization)
    user_live = bool(principal.access and principal.access.live_allowed)
    policy = agent_risk.get_policy(principal.user_id)
    mode = current_mode(_paper_owner_id(principal), user_live)
    return {
        "userId": principal.user_id,
        "displayName": principal.access.display_name if principal.access else None,
        "tokenId": principal.agent_token_id,
        "tokenName": principal.agent_token_name,
        "scopes": (
            sorted(principal.agent_scopes)
            if principal.is_agent
            else list(agent_auth.AGENT_SCOPES)
        ),
        "expiresAt": principal.agent_token_expires_at,
        "mode": mode,
        "liveAllowed": bool(user_live and policy.allow_live_execution),
        "tradeInstances": list(principal.trade_targets),
    }


# --- 4. Market Data & Verified Facts (read:market) ----------------------------


@router.get("/candles")
def get_candles(
    symbol: str = Query(..., min_length=1, max_length=120),
    timeframe: str = Query("1h", min_length=1, max_length=16),
    limit: int = Query(200, ge=1, le=50000),
    before: int | None = Query(default=None),
    authorization: str | None = Header(default=None),
    candle_fetcher: CandleFetcher = Depends(get_candle_fetcher),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "read:market")
    _enforce_rate_limit(principal, "read")
    fetched = candle_fetcher(
        symbol, timeframe, limit=limit, before=before, principal=principal
    )
    bars, _ordered = _candles_to_bars(fetched.get("candles", []))
    return {
        "symbol": fetched.get("symbol", symbol),
        "timeframe": fetched.get("timeframe", timeframe),
        "source": fetched.get("source", "unknown"),
        "bars": bars,
        "count": len(bars["t"]),
    }


@router.post("/market-facts")
def post_market_facts(
    body: MarketFactsBody,
    authorization: str | None = Header(default=None),
    candle_fetcher: CandleFetcher = Depends(get_candle_fetcher),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "read:market")
    if body.candles is not None:
        raw_candles = body.candles
    else:
        fetched = candle_fetcher(
            body.symbol,
            body.timeframe,
            limit=body.limit,
            before=None,
            principal=principal,
        )
        raw_candles = fetched.get("candles", [])
    _bars, ordered_candles = _candles_to_bars(raw_candles)
    if not ordered_candles:
        raise HTTPException(
            422,
            {
                "code": "insufficient_candles",
                "message": "At least one valid OHLCV candle is required to compute market facts.",
            },
        )
    cli_result = run_headless_cli(
        {
            "mode": "market-facts",
            "paneId": body.paneId,
            "symbol": body.symbol,
            "timeframe": body.timeframe,
            "candles": ordered_candles,
        }
    )
    if not cli_result.get("ok"):
        raise HTTPException(
            422,
            {
                "code": "market_facts_failed",
                "message": str(cli_result.get("error") or "Failed to compute market facts."),
            },
        )
    verified_facts, dropped_count = verify_facts(
        {
            "targetPaneId": body.paneId,
            "candles": ordered_candles,
            "analysisFacts": cli_result.get("analysisFacts"),
        }
    )
    return {
        "symbol": body.symbol,
        "timeframe": body.timeframe,
        "verifiedFacts": verified_facts,
        "droppedCount": dropped_count,
        "candleCount": len(ordered_candles),
    }


# --- 5. Headless Pine Validation & Backtesting (run:backtest) -----------------


@router.post("/pine/validate")
def validate_pine(
    body: PineValidateBody,
    authorization: str | None = Header(default=None),
    candle_fetcher: CandleFetcher = Depends(get_candle_fetcher),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "run:backtest")
    bars: dict[str, list[Any]] | None = None
    if body.bars is not None:
        bars = _normalize_pine_bars(body.bars)
    elif body.symbol:
        fetched = candle_fetcher(
            body.symbol,
            body.timeframe,
            limit=body.limit,
            before=None,
            principal=principal,
        )
        bars, _ = _candles_to_bars(fetched.get("candles", []))

    cli_payload: dict[str, Any] = {
        "mode": "validate",
        "source": body.source,
    }
    if bars is not None:
        cli_payload["bars"] = bars
    if body.meta is not None:
        cli_payload["meta"] = body.meta
    elif body.symbol:
        cli_payload["meta"] = {
            "ticker": body.symbol,
            "tfSeconds": _timeframe_to_seconds(body.timeframe),
        }
    if body.inputs is not None:
        cli_payload["inputs"] = body.inputs
    if body.timeoutMs is not None:
        cli_payload["timeoutMs"] = body.timeoutMs

    result = run_headless_cli(cli_payload, timeout_ms=body.timeoutMs)
    return {
        "ok": bool(result.get("ok")),
        "decl": result.get("decl"),
        "diagnostics": result.get("diagnostics", {"errors": [], "warnings": []}),
        "durationMs": result.get("durationMs", 0),
    }


@router.post("/backtest")
def run_backtest(
    body: BacktestBody,
    authorization: str | None = Header(default=None),
    candle_fetcher: CandleFetcher = Depends(get_candle_fetcher),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "run:backtest")
    _enforce_rate_limit(principal, "backtest")
    actor_type, actor_id = _actor_identity(principal)

    if body.bars is not None:
        bars = _normalize_pine_bars(body.bars)
    else:
        if not body.symbol:
            raise HTTPException(
                422,
                {
                    "code": "missing_bars_or_symbol",
                    "message": "Either bars or symbol must be provided for backtest.",
                },
            )
        fetched = candle_fetcher(
            body.symbol,
            body.timeframe,
            limit=body.limit,
            before=None,
            principal=principal,
        )
        bars, _ = _candles_to_bars(fetched.get("candles", []))

    meta = dict(body.meta or {})
    if body.symbol and "ticker" not in meta:
        meta["ticker"] = body.symbol
    if "tfSeconds" not in meta:
        meta["tfSeconds"] = _timeframe_to_seconds(body.timeframe)

    cli_payload: dict[str, Any] = {
        "mode": "backtest",
        "source": body.source,
        "bars": bars,
        "meta": meta,
    }
    if body.inputs is not None:
        cli_payload["inputs"] = body.inputs
    if body.capital is not None:
        cli_payload["capital"] = body.capital
    if body.commission is not None:
        cli_payload["commission"] = body.commission
    if body.slippage is not None:
        cli_payload["slippage"] = body.slippage
    if body.timeoutMs is not None:
        cli_payload["timeoutMs"] = body.timeoutMs

    result = run_headless_cli(cli_payload, timeout_ms=body.timeoutMs)

    metrics = result.get("metrics") if isinstance(result.get("metrics"), dict) else {}
    agent_proposals.record_audit(
        principal.user_id,
        actor_type=actor_type,
        actor_id=actor_id,
        action="backtest.run",
        status="ok" if result.get("ok") else "error",
        request_summary={
            "symbol": body.symbol or meta.get("ticker"),
            "timeframe": body.timeframe,
            "barCount": len(bars["t"]),
        },
        response_summary={
            "ok": bool(result.get("ok")),
            "timedOut": bool(result.get("timedOut")),
            "totalTrades": metrics.get("totalTrades"),
            "netProfit": metrics.get("netProfit"),
        },
    )
    if body.strategyId:
        from BE.strategy_store import record_backtest_run

        saved_run = record_backtest_run(
            str(principal.user_id),
            strategy_id=body.strategyId,
            strategy_version_id=body.strategyVersionId,
            mode="single_pine",
            symbol_or_basket=str(body.symbol or meta.get("ticker") or "UNKNOWN"),
            timeframe=body.timeframe,
            metrics=metrics,
            equity_curve=result.get("equityCurve") if isinstance(result.get("equityCurve"), list) else [],
            trades=result.get("trades") if isinstance(result.get("trades"), list) else [],
        )
        result = {**result, "backtestRunId": saved_run["id"]}
    return result


# --- 5b. Quantitative Validation & Sweep (run:backtest) -----------------------


@router.post("/quant/walk-forward")
def run_quant_walk_forward(
    body: WalkForwardBody,
    authorization: str | None = Header(default=None),
    candle_fetcher: CandleFetcher = Depends(get_candle_fetcher),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "run:backtest")

    from zonetrading_sdk.quant.metrics import compute_performance_metrics
    from zonetrading_sdk.quant.validation import (
        assess_overfit_risk,
        walk_forward_windows,
    )

    has_explicit_metrics = (
        body.inSampleMetrics is not None and body.outOfSampleMetrics is not None
    )
    ordered_candles = _resolve_quant_candles(
        bars=body.bars,
        symbol=body.symbol,
        timeframe=body.timeframe,
        limit=body.limit,
        principal=principal,
        candle_fetcher=candle_fetcher,
        required=not has_explicit_metrics,
    )

    raw_windows = (
        walk_forward_windows(
            ordered_candles,
            num_windows=body.numWindows,
            train_ratio=body.trainRatio,
        )
        if ordered_candles
        else []
    )

    window_summaries: list[dict[str, Any]] = []
    all_train_pnls: list[float] = []
    all_test_pnls: list[float] = []
    strat_params = dict(body.strategyParams or {})

    for idx, win in enumerate(raw_windows):
        train_bars = win["train"]
        test_bars = win["test"]
        summary: dict[str, Any] = {
            "windowIndex": win["windowIndex"],
            "trainCount": len(train_bars),
            "testCount": len(test_bars),
            "trainStart": train_bars[0]["time"] if train_bars else None,
            "trainEnd": train_bars[-1]["time"] if train_bars else None,
            "testStart": test_bars[0]["time"] if test_bars else None,
            "testEnd": test_bars[-1]["time"] if test_bars else None,
        }
        if body.windowTradePnls is not None and idx < len(body.windowTradePnls):
            entry = body.windowTradePnls[idx] or {}
            t_pnls = [
                float(x)
                for x in (entry.get("trainPnls") or entry.get("inSample") or [])
                if not isinstance(x, bool) and math.isfinite(float(x))
            ]
            o_pnls = [
                float(x)
                for x in (entry.get("testPnls") or entry.get("outOfSample") or [])
                if not isinstance(x, bool) and math.isfinite(float(x))
            ]
            all_train_pnls.extend(t_pnls)
            all_test_pnls.extend(o_pnls)
            summary["inSampleMetrics"] = compute_performance_metrics(
                t_pnls, initial_capital=body.initialCapital
            )
            summary["outOfSampleMetrics"] = compute_performance_metrics(
                o_pnls, initial_capital=body.initialCapital
            )
        elif not has_explicit_metrics:
            train_closes = [c["close"] for c in train_bars]
            test_closes = [c["close"] for c in test_bars]
            t_pnls, t_metrics = _simulate_quant_strategy(
                body.strategy,
                train_closes,
                strat_params,
                initial_capital=body.initialCapital,
            )
            o_pnls, o_metrics = _simulate_quant_strategy(
                body.strategy,
                test_closes,
                strat_params,
                initial_capital=body.initialCapital,
            )
            all_train_pnls.extend(t_pnls)
            all_test_pnls.extend(o_pnls)
            summary["inSampleMetrics"] = t_metrics
            summary["outOfSampleMetrics"] = o_metrics

        window_summaries.append(summary)

    if has_explicit_metrics:
        is_metrics = dict(body.inSampleMetrics or {})
        oos_metrics = dict(body.outOfSampleMetrics or {})
    else:
        is_metrics = compute_performance_metrics(
            all_train_pnls, initial_capital=body.initialCapital
        )
        oos_metrics = compute_performance_metrics(
            all_test_pnls, initial_capital=body.initialCapital
        )

    overfit_risk = assess_overfit_risk(
        is_metrics,
        oos_metrics,
        min_trades=body.minTrades,
    )

    return _ensure_finite_json(
        {
            "symbol": body.symbol,
            "timeframe": body.timeframe,
            "totalBars": len(ordered_candles),
            "numWindows": len(window_summaries),
            "trainRatio": body.trainRatio,
            "windows": window_summaries,
            "inSampleMetrics": is_metrics,
            "outOfSampleMetrics": oos_metrics,
            "overfitRisk": overfit_risk,
        }
    )


@router.post("/quant/monte-carlo")
def run_quant_monte_carlo(
    body: MonteCarloBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    _require_scope(authorization, "run:backtest")

    clean_pnls: list[float] = []
    for raw in body.tradePnls:
        if isinstance(raw, bool) or not math.isfinite(float(raw)):
            raise HTTPException(
                422,
                {
                    "code": "invalid_trade_pnls",
                    "message": "tradePnls must contain only finite numeric values.",
                },
            )
        clean_pnls.append(float(raw))

    from zonetrading_sdk.quant.validation import monte_carlo_drawdown

    mc = monte_carlo_drawdown(
        clean_pnls,
        initial_capital=body.initialCapital,
        simulations=body.simulations,
        seed=body.seed,
    )
    return _ensure_finite_json(
        {
            **mc,
            "tradeCount": len(clean_pnls),
            "initialCapital": body.initialCapital,
            "seed": body.seed,
        }
    )


@router.post("/quant/param-sweep")
def run_quant_param_sweep(
    body: ParamSweepBody,
    authorization: str | None = Header(default=None),
    candle_fetcher: CandleFetcher = Depends(get_candle_fetcher),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "run:backtest")

    if any(not isinstance(vals, list) or len(vals) == 0 for vals in body.paramGrid.values()):
        raise HTTPException(
            422,
            {
                "code": "invalid_param_grid",
                "message": "Each entry in paramGrid must be a non-empty list of candidate values.",
            },
        )

    ordered_candles = _resolve_quant_candles(
        bars=body.bars,
        symbol=body.symbol,
        timeframe=body.timeframe,
        limit=body.limit,
        principal=principal,
        candle_fetcher=candle_fetcher,
        required=True,
    )
    if len(ordered_candles) < 3:
        raise HTTPException(
            422,
            {
                "code": "insufficient_candles",
                "message": "At least 3 valid OHLCV candles are required for parameter sweep.",
            },
        )

    closes = [c["close"] for c in ordered_candles]
    capped_combos = min(MAX_PARAM_SWEEP_COMBINATIONS, max(1, int(body.maxCombinations)))
    capped_timeout = min(MAX_PARAM_SWEEP_TIMEOUT_SEC, max(0.05, float(body.timeoutSec)))

    from zonetrading_sdk.quant.sweep import parameter_sweep

    def _evaluator(params: dict[str, Any]) -> dict[str, Any]:
        _, metrics = _simulate_quant_strategy(
            body.strategy,
            closes,
            params,
            initial_capital=body.initialCapital,
        )
        return metrics

    sweep_out = parameter_sweep(
        body.paramGrid,
        _evaluator,
        max_combinations=capped_combos,
        timeout_sec=capped_timeout,
        score_key=body.scoreKey,
    )

    return _ensure_finite_json(
        {
            "strategy": body.strategy,
            "symbol": body.symbol,
            "timeframe": body.timeframe,
            "barCount": len(ordered_candles),
            "scoreKey": body.scoreKey,
            "evaluatedCount": sweep_out["evaluated"],
            "evaluated": sweep_out["evaluated"],
            "truncated": sweep_out["truncated"],
            "timedOut": sweep_out["timedOut"],
            "bestParams": sweep_out["bestParams"],
            "bestScore": sweep_out["bestScore"],
            "stabilityPlateau": sweep_out["stabilityPlateau"],
            "results": sweep_out["results"],
        }
    )


@router.post("/backtest/multi-asset")
def run_multi_asset_backtest(
    body: MultiAssetBacktestBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "run:backtest")
    from BE.strategy_store import _sanitize_finite, record_backtest_run
    from zonetrading_sdk.backtest.multi_asset import (
        MultiAssetBacktestRequest,
        MultiAssetBacktester,
    )
    from zonetrading_sdk.models import OrderRequest
    from zonetrading_sdk.ohlc.models import CanonicalBar

    series_by_symbol: dict[str, list[CanonicalBar]] = {}
    for sym, raw_bars in body.barsBySymbol.items():
        bars_list = [
            CanonicalBar(
                time_sec=int(b["time"]),
                open=float(b["open"]),
                high=float(b["high"]),
                low=float(b["low"]),
                close=float(b["close"]),
                volume=float(b.get("volume", 0.0) or 0.0),
                source="backtest",
                timeframe=body.timeframe,
                closed=True,
            )
            for b in raw_bars
        ]
        if bars_list:
            series_by_symbol[sym] = bars_list

    if not series_by_symbol:
        raise HTTPException(422, "barsBySymbol must contain at least one symbol with bars.")

    symbols = sorted(series_by_symbol.keys())
    entered: set[str] = set()

    def _buy_and_hold_strategy(ctx):
        orders = []
        for sym in symbols:
            if sym not in entered and sym in ctx.latest_bars:
                entered.add(sym)
                orders.append(
                    OrderRequest(
                        client_order_id=f"ma-{sym}-{ctx.time_sec}",
                        symbol=sym,
                        side="BUY",
                        order_type="MARKET",
                        quantity=1.0,
                        expected_trade_mode="PAPER",
                    )
                )
        return orders

    bt = MultiAssetBacktester()
    bt_res = bt.run(
        MultiAssetBacktestRequest(
            bars_by_symbol=series_by_symbol,
            initial_balance=body.initialCapital,
        ),
        _buy_and_hold_strategy,
    )
    payload = _sanitize_finite(
        {
            "ok": True,
            "timeframe": body.timeframe,
            **bt_res.payload(),
        }
    )
    if body.strategyId:
        saved = record_backtest_run(
            str(principal.user_id),
            strategy_id=body.strategyId,
            strategy_version_id=body.strategyVersionId,
            mode="multi_asset",
            symbol_or_basket=",".join(symbols),
            timeframe=body.timeframe,
            metrics=payload.get("metrics") or {},
            equity_curve=payload.get("equityCurve") or [],
            trades=payload.get("trades") or [],
            overfit_risk=payload.get("overfitRisk") or {},
        )
        payload["backtestRunId"] = saved["id"]
    return payload


# --- 6. Workspace Strategy Save (write:workspace) -----------------------------


@router.post("/workspace/strategies")
def save_strategy_to_workspace(
    body: SaveStrategyBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "write:workspace")
    actor_type, actor_id = _actor_identity(principal)

    workspace_id = (body.workspaceId or "default").strip() or "default"
    strategy_id = (body.strategyId or f"strat_{uuid4().hex[:12]}").strip()
    saved_at = _now_iso()
    owner_key = _paper_owner_id(principal)

    with _strategy_connection() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            """SELECT revision FROM agent_strategies
            WHERE owner_id=? AND workspace_id=? AND strategy_id=?""",
            (owner_key, workspace_id, strategy_id),
        ).fetchone()
        revision = (int(row["revision"]) + 1) if row else 1
        db.execute(
            """INSERT INTO agent_strategies(
                owner_id, workspace_id, strategy_id, revision, name, source,
                inputs, description, saved_at
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(owner_id, workspace_id, strategy_id) DO UPDATE SET
                revision=excluded.revision,
                name=excluded.name,
                source=excluded.source,
                inputs=excluded.inputs,
                description=excluded.description,
                saved_at=excluded.saved_at""",
            (
                owner_key,
                workspace_id,
                strategy_id,
                revision,
                body.name.strip(),
                body.source,
                json.dumps(body.inputs, allow_nan=False),
                body.description,
                saved_at,
            ),
        )

    response = {
        "workspaceId": workspace_id,
        "strategyId": strategy_id,
        "revision": revision,
        "savedAt": saved_at,
    }
    agent_proposals.record_audit(
        principal.user_id,
        actor_type=actor_type,
        actor_id=actor_id,
        action="workspace.strategy.save",
        resource_id=strategy_id,
        status="ok",
        request_summary={"workspaceId": workspace_id, "name": body.name.strip()},
        response_summary=response,
    )
    return response


# --- 7. Paper Trading (trade:paper) -------------------------------------------


@router.get("/paper/state")
def get_paper_state(
    authorization: str | None = Header(default=None),
    quote_provider: PaperQuoteProvider = Depends(get_paper_quote_provider),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "trade:paper")
    owner_key = _paper_owner_id(principal)
    with trading_connection() as db:
        db.execute("BEGIN IMMEDIATE")
        book = read_book(db, owner_key)
        refresh_book(book, quote_provider)
        write_book(db, owner_key, book)
    floating = sum(float(item.get("unrealizedPnl", 0.0) or 0.0) for item in book["positions"])
    return {
        "balance": book["balance"],
        "equity": book["balance"] + floating,
        "positions": book["positions"],
        "orders": book["orders"],
        "history": book["history"],
    }


@router.post("/paper/orders")
def place_paper_order(
    body: PaperOrderBody,
    authorization: str | None = Header(default=None),
    quote_provider: PaperQuoteProvider = Depends(get_paper_quote_provider),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "trade:paper")
    actor_type, actor_id = _actor_identity(principal)
    owner_key = _paper_owner_id(principal)

    policy = agent_risk.get_policy(principal.user_id)
    open_positions_count, daily_drawdown_pct = _paper_book_metrics(owner_key)

    risk_action = (
        "modify"
        if body.action in {"modify-position", "modify-order", "set-targets", "set-be-trigger"}
        else body.action
    )
    risk_payload: dict[str, Any] = {
        "action": risk_action,
        "symbol": body.symbol,
        "side": body.side,
        "kind": body.kind,
        "quantity": body.quantity,
        "price": body.price,
    }
    if "stopLoss" in body.model_fields_set or body.stopLoss is not None:
        risk_payload["stopLoss"] = body.stopLoss
    if "takeProfit" in body.model_fields_set or body.takeProfit is not None:
        risk_payload["takeProfit"] = body.takeProfit

    risk_check = agent_risk.evaluate_paper_order(
        policy,
        risk_payload,
        open_positions_count=open_positions_count,
        daily_drawdown_pct=daily_drawdown_pct,
    )
    if not risk_check["passed"]:
        agent_proposals.record_audit(
            principal.user_id,
            actor_type=actor_type,
            actor_id=actor_id,
            action="paper.order",
            status="rejected",
            request_summary={
                "requestId": body.requestId,
                "action": body.action,
                "symbol": body.symbol,
                "quantity": body.quantity,
            },
            response_summary={
                "code": agent_auth.AGENT_RISK_REJECTED,
                "violations": risk_check["violations"],
            },
        )
        raise agent_auth.agent_http_error(
            422,
            agent_auth.AGENT_RISK_REJECTED,
            "Paper order rejected by Risk Gate.",
            violations=risk_check["violations"],
        )

    ticket_int: int | None = None
    if body.ticket is not None:
        try:
            ticket_int = int(body.ticket)
        except (TypeError, ValueError) as error:
            raise HTTPException(422, "ticket must be a positive integer.") from error

    from BE import execution_routes as _exec_routes

    if (
        _exec_routes.is_unified_router_enabled()
        and body.action == "place"
        and not body.targets
        and body.breakEvenTrigger is None
    ):
        if not body.symbol:
            raise HTTPException(404, "Choose a valid paper instrument or ticket.")
        from zonetrading_sdk.connectors.paper import PaperConnector
        from zonetrading_sdk.errors import CanonicalBrokerError
        from zonetrading_sdk.models import OrderRequest

        paper_conn = PaperConnector(
            account_id="default",
            owner_id=owner_key,
            quote_provider=quote_provider,
        )
        req = OrderRequest(
            client_order_id=body.requestId,
            symbol=body.symbol,
            side=body.side or "BUY",
            order_type=body.kind,
            quantity=float(body.quantity or 0.0),
            price=body.price,
            stop_loss=body.stopLoss,
            take_profit=body.takeProfit,
            expected_trade_mode="PAPER",
            strategy_id=body.strategyId,
            strategy_version_id=body.strategyVersionId,
            deployment_id=body.deploymentId,
        )
        try:
            sdk_receipt = _exec_routes.dispatch_via_router(
                str(principal.user_id),
                "paper:default",
                req,
                connector=paper_conn,
                actor_type=actor_type,
                actor_id=actor_id,
            )
        except CanonicalBrokerError as exc:
            raise exc.to_http_exception() from exc
        receipt = (
            dict(sdk_receipt.raw)
            if isinstance(sdk_receipt.raw, dict) and sdk_receipt.raw
            else {
                "requestId": body.requestId,
                "order": sdk_receipt.broker_order_id,
                "deal": sdk_receipt.broker_order_id,
                "volume": sdk_receipt.filled_qty,
                "price": sdk_receipt.avg_fill_price,
                "retcode": sdk_receipt.retcode,
                "comment": sdk_receipt.message,
            }
        )
        symbol = body.symbol
        with trading_connection() as db:
            book = read_book(db, owner_key)
    else:
        with trading_connection() as db:
            db.execute("BEGIN IMMEDIATE")
            book = read_book(db, owner_key)
            ticket_str = str(ticket_int) if ticket_int is not None else ""
            resolved_action = body.action
            if resolved_action == "modify":
                if any(entry["id"] == ticket_str for entry in book["positions"]):
                    resolved_action = "modify-position"
                elif any(entry["id"] == ticket_str for entry in book["orders"]):
                    resolved_action = "modify-order"
                else:
                    resolved_action = "modify-position"
            trade_kwargs: dict[str, Any] = {
                "requestId": body.requestId,
                "login": 1,
                "server": "ZoneTrading Paper",
                "action": resolved_action,
                "symbol": body.symbol,
                "side": body.side,
                "kind": body.kind,
                "ticket": ticket_int,
                "quantity": body.quantity,
                "price": body.price,
                "targets": body.targets,
                "breakEvenTrigger": body.breakEvenTrigger,
                "group": body.group,
            }
            if "stopLoss" in body.model_fields_set:
                trade_kwargs["stopLoss"] = body.stopLoss
            if "takeProfit" in body.model_fields_set:
                trade_kwargs["takeProfit"] = body.takeProfit
            trade_input = TradeInput(**trade_kwargs)

            item = next(
                (
                    entry
                    for entry in book["positions"] + book["orders"]
                    if entry["id"] == ticket_str
                ),
                None,
            )
            symbol = (
                body.symbol
                if body.action == "place"
                else (item["symbolName"] if item else body.symbol)
            )
            if not symbol:
                raise HTTPException(404, "Choose a valid paper instrument or ticket.")
            quote, instrument = quote_provider(symbol)
            refresh_book(book, quote_provider)
            receipt = execute_paper(book, trade_input, quote, instrument)
            write_book(db, owner_key, book)

    if body.strategyId:
        from BE.strategy_store import format_strategy_order_tag, record_strategy_order

        tagged_client_id = format_strategy_order_tag(body.strategyId, body.requestId[-6:])
        record_strategy_order(
            str(principal.user_id),
            strategy_id=body.strategyId,
            strategy_version_id=body.strategyVersionId,
            deployment_id=body.deploymentId,
            account_key="paper",
            trade_mode="PAPER",
            client_order_id=tagged_client_id,
            broker_order_id=str(receipt.get("order") or ""),
            symbol=str(symbol),
            side=str(body.side or "BUY"),
            quantity=float(body.quantity or receipt.get("volume") or 0.0),
            entry_price=float(receipt.get("price") or 0.0) or None,
            status="filled" if body.kind == "MARKET" else "pending",
            signal_reason=body.signalReason,
            actor_type=actor_type,
        )

    floating = sum(float(pos.get("unrealizedPnl", 0.0) or 0.0) for pos in book["positions"])
    agent_proposals.record_audit(
        principal.user_id,
        actor_type=actor_type,
        actor_id=actor_id,
        action="paper.order",
        resource_id=str(receipt["order"]),
        status="ok",
        request_summary={
            "requestId": body.requestId,
            "action": body.action,
            "symbol": symbol,
            "side": body.side,
            "kind": body.kind,
            "quantity": body.quantity,
        },
        response_summary={
            "order": receipt["order"],
            "price": receipt["price"],
            "volume": receipt["volume"],
            "mode": "paper",
        },
    )
    return {
        "receipt": receipt,
        "order": receipt["order"],
        "deal": receipt["deal"],
        "volume": receipt["volume"],
        "price": receipt["price"],
        "mode": "paper",
        "balance": book["balance"],
        "equity": book["balance"] + floating,
        "positions": book["positions"],
        "orders": book["orders"],
    }


# --- 8. Portfolio Summary (read:portfolio) ------------------------------------


@router.get("/portfolio/summary")
def get_portfolio_summary(
    authorization: str | None = Header(default=None),
    quote_provider: PaperQuoteProvider = Depends(get_paper_quote_provider),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "read:portfolio")
    owner_key = _paper_owner_id(principal)
    with trading_connection() as db:
        book = read_book(db, owner_key)
        refresh_book(book, quote_provider)
    floating = sum(float(item.get("unrealizedPnl", 0.0) or 0.0) for item in book["positions"])
    user_live = bool(principal.access and principal.access.live_allowed)
    policy = agent_risk.get_policy(principal.user_id).to_dict()
    pending = agent_proposals.list_proposals(
        principal.user_id, status="pending", limit=200
    )
    live_accounts = [
        {
            "instanceId": inst_id,
            "tradable": principal.may_trade(inst_id),
        }
        for inst_id in principal.trade_targets
    ]
    return {
        "mode": current_mode(owner_key, user_live),
        "paper": {
            "balance": book["balance"],
            "equity": book["balance"] + floating,
            "positions": book["positions"],
            "orders": book["orders"],
        },
        "liveAccounts": live_accounts,
        "riskPolicy": policy,
        "pendingProposalsCount": len(pending),
    }


@router.get("/portfolio/history")
def get_portfolio_history(
    accountKey: str | None = Query(default=None, max_length=128),
    limit: int = Query(100, ge=1, le=1000),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "read:portfolio")
    owner_key = _paper_owner_id(principal)

    from zonetrading_sdk.execution.registry import ConnectorRegistry
    from zonetrading_sdk.portfolio.aggregator import PortfolioAggregator

    aggregator = PortfolioAggregator(ConnectorRegistry())
    acct = accountKey.strip() if isinstance(accountKey, str) and accountKey.strip() else None
    snapshots = aggregator.list_snapshots(owner_key, account_key=acct, limit=limit)
    return _ensure_finite_json(
        {
            "snapshots": snapshots,
            "count": len(snapshots),
        }
    )


# --- 9. Proposals & Audit -----------------------------------------------------


@router.get("/proposals")
def list_proposals(
    status: str | None = Query(default=None),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "read:portfolio")
    proposals = agent_proposals.list_proposals(
        principal.user_id, status=status, limit=limit, offset=offset
    )
    return {"proposals": proposals}


@router.get("/proposals/{proposal_id}")
def get_proposal(
    proposal_id: str,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_scope(authorization, ("read:portfolio", "propose:live"))
    return agent_proposals.get_proposal(principal.user_id, proposal_id)


@router.post("/proposals")
def create_proposal(
    body: CreateProposalBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "propose:live")
    _enforce_rate_limit(principal, "proposal")
    actor_type, _actor_id = _actor_identity(principal)
    open_positions_count, daily_drawdown_pct = _paper_book_metrics(
        _paper_owner_id(principal)
    )
    return agent_proposals.create_proposal(
        principal.user_id,
        kind=body.kind,
        title=body.title,
        rationale=body.rationale,
        payload=body.payload,
        token_id=principal.agent_token_id,
        actor_type=actor_type,
        expires_in_minutes=body.expiresInMinutes,
        open_positions_count=open_positions_count,
        daily_drawdown_pct=daily_drawdown_pct,
    )


@router.post("/proposals/{proposal_id}/approve")
def approve_proposal(
    proposal_id: str,
    body: ProposalDecisionBody | None = Body(default=None),
    authorization: str | None = Header(default=None),
    executor: ProposalExecutor | None = Depends(get_proposal_executor),
    executor_factory: ProposalExecutorFactory = Depends(get_proposal_executor_factory),
) -> dict[str, Any]:
    principal = _require_human(authorization)
    resolved_executor = executor
    if resolved_executor is None and _is_sdk_enabled():
        resolved_executor = executor_factory(principal)

    wrapped_executor: ProposalExecutor | None = None
    if resolved_executor is not None:
        bound_executor = resolved_executor
        decided_by = str(principal.user_id)

        def _human_approved_executor(snapshot: dict[str, Any]) -> dict[str, Any]:
            enriched = dict(snapshot)
            enriched.setdefault("status", "approved")
            enriched.setdefault("decidedBy", decided_by)
            enriched.setdefault("decidedByActorType", "human")
            return bound_executor(enriched)

        wrapped_executor = _human_approved_executor

    open_positions_count, daily_drawdown_pct = _paper_book_metrics(
        _paper_owner_id(principal)
    )
    return agent_proposals.approve_proposal(
        principal.user_id,
        proposal_id,
        decided_by=str(principal.user_id),
        note=body.note if body else None,
        is_agent=principal.is_agent,
        open_positions_count=open_positions_count,
        daily_drawdown_pct=daily_drawdown_pct,
        executor=wrapped_executor,
    )


@router.post("/proposals/{proposal_id}/reject")
def reject_proposal(
    proposal_id: str,
    body: ProposalDecisionBody | None = Body(default=None),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_human(authorization)
    return agent_proposals.reject_proposal(
        principal.user_id,
        proposal_id,
        decided_by=str(principal.user_id),
        note=body.note if body else None,
        is_agent=principal.is_agent,
    )


@router.get("/audit")
def list_audit(
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    action: str | None = Query(default=None),
    actor_type: str | None = Query(default=None),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "read:portfolio")
    _enforce_rate_limit(principal, "read")
    entries = agent_proposals.list_audit(
        principal.user_id,
        limit=limit,
        offset=offset,
        action=action,
        actor_type=actor_type,
    )
    return {"entries": entries}


# --- Issue #19: Expanded MCP Toolset Endpoints --------------------------------


class AgentJournalBody(BaseModel):
    symbol: str = Field(..., min_length=1, max_length=64)
    side: str = Field(..., min_length=1, max_length=16)
    rationale: str = Field(..., min_length=1, max_length=4000)
    accountId: str = Field(default="paper")
    timeframe: str | None = None
    entryPrice: float | None = None
    exitPrice: float | None = None
    pnl: float | None = None
    tags: list[str] = Field(default_factory=list)


@router.get("/symbol-spec")
def get_symbol_spec_and_quote(
    symbol: str = Query(..., min_length=1),
    authorization: str | None = Header(default=None),
    quote_provider: PaperQuoteProvider = Depends(get_paper_quote_provider),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "read:market")
    _enforce_rate_limit(principal, "read")
    quote, spec = quote_provider(symbol)
    bid = float(quote.get("bid") or quote.get("last") or 0.0)
    ask = float(quote.get("ask") or bid)
    tick_size = float(spec.get("tickSize") or spec.get("point") or 0.01)
    spread = round(max(0.0, ask - bid), 8)
    return {
        "symbol": symbol,
        "bid": bid,
        "ask": ask,
        "spread": spread,
        "tickSize": tick_size,
        "contractSize": float(spec.get("contractSize") or 100.0),
        "minLot": float(spec.get("minLot") or spec.get("volumeMin") or 0.01),
        "lotStep": float(spec.get("lotStep") or spec.get("volumeStep") or 0.01),
        "stopsLevel": float(spec.get("stopsLevel") or 0.0),
    }


@router.get("/trade-history")
def get_trade_history_and_daily_stats(
    limit: int = Query(50, ge=1, le=500),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "read:portfolio")
    _enforce_rate_limit(principal, "read")
    from BE import trading_sessions

    owner_key = _paper_owner_id(principal)
    with trading_sessions.trading_connection() as db:
        book = trading_sessions.read_book(db, owner_key)
    history = list(book.get("history") or [])
    recent = history[-limit:]
    realized_pnls = [float(item.get("profit") or item.get("pnl") or 0.0) for item in recent]
    daily_realized = sum(realized_pnls)
    wins = sum(1 for p in realized_pnls if p > 0)
    winrate = (wins / len(realized_pnls)) * 100.0 if realized_pnls else 0.0
    balance = float(book.get("balance") or 10000.0)
    dd_pct = abs(min(0.0, daily_realized)) / max(balance, 1.0) * 100.0
    return {
        "dailyRealizedPnl": round(daily_realized, 4),
        "dailyDrawdownPct": round(dd_pct, 4),
        "recentWinratePct": round(winrate, 2),
        "tradeCount": len(recent),
        "trades": recent,
    }


@router.get("/economic-calendar")
def get_economic_calendar(
    hoursAhead: int = Query(24, ge=1, le=168),
    impact: str = Query("High"),
    currency: str | None = Query(default=None),
    kind: str | None = Query(default=None),
    symbol: str | None = Query(default=None),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "read:market")
    _enforce_rate_limit(principal, "read")
    now_ms = int(time.time() * 1000)
    to_ms = now_ms + int(hoursAhead) * 3600 * 1000
    events: list[dict[str, Any]] = []
    source_status = "ok"

    from zonetrading_sdk.events_feed import (
        extract_symbol_tokens,
        normalize_event_impact,
        normalize_event_kind,
    )

    kind_norm: str | None = None
    if kind is not None and kind.strip() and kind.strip().lower() != "all":
        try:
            kind_norm = normalize_event_kind(kind)
        except ValueError as exc:
            raise HTTPException(
                422,
                {"code": "invalid_kind", "message": str(exc)},
            ) from exc

    impact_norm_raw = impact.strip().lower()
    store_impact: str | None = None
    if impact_norm_raw and impact_norm_raw != "all":
        try:
            store_impact = normalize_event_impact(impact)
        except ValueError:
            store_impact = None

    ccy_norm = currency.strip().upper() if currency and currency.strip() else None
    sym_tokens = extract_symbol_tokens(symbol) if symbol and symbol.strip() else ()

    if kind_norm in (None, "macro"):
        try:
            from BE import forex_factory

            res = forex_factory.calendar_range(now_ms, to_ms)
            raw_events = res.get("events", []) if isinstance(res, dict) else []
            for ev in raw_events:
                if not isinstance(ev, dict):
                    continue
                ev_impact = str(ev.get("impact") or "").strip().lower()
                if impact_norm_raw != "all" and ev_impact != impact_norm_raw:
                    continue
                ev_ccy = str(ev.get("country") or ev.get("currency") or "").strip().upper()
                if ccy_norm and ev_ccy != ccy_norm:
                    continue
                if sym_tokens and ev_ccy and ev_ccy not in sym_tokens:
                    continue
                events.append(ev)
        except Exception as exc:
            source_status = f"degraded:{type(exc).__name__}"

    # Optional enrichment from EventFeedStore (macro, corporate, news)
    try:
        from BE.events_routes import get_event_feed_store

        store = get_event_feed_store()
        ccy_filter: str | list[str] | None = None
        if sym_tokens and ccy_norm:
            ccy_filter = ccy_norm if ccy_norm in sym_tokens else []
        elif sym_tokens:
            ccy_filter = list(sym_tokens)
        elif ccy_norm:
            ccy_filter = ccy_norm

        if ccy_filter != []:
            if impact_norm_raw == "all" or store_impact is not None:
                feed_events = store.query(
                    from_sec=now_ms // 1000,
                    to_sec=to_ms // 1000,
                    impact=store_impact,
                    kind=kind_norm,
                    currency_or_symbol=ccy_filter,
                    limit=200,
                )
            else:
                feed_events = []

            existing_keys = {
                (
                    str(ev.get("title") or "").strip().lower(),
                    str(ev.get("country") or ev.get("currency") or ev.get("currencyOrSymbol") or "").strip().upper(),
                )
                for ev in events
            }
            for item in feed_events:
                dedup_key = (item.title.strip().lower(), item.currency_or_symbol)
                if dedup_key in existing_keys:
                    continue
                existing_keys.add(dedup_key)
                events.append(
                    {
                        **item.payload(),
                        "country": item.currency_or_symbol,
                        "currency": item.currency_or_symbol,
                    }
                )
            if feed_events and source_status.startswith("degraded:"):
                source_status = "ok"
    except Exception:
        pass

    response: dict[str, Any] = {
        "fromMs": now_ms,
        "toMs": to_ms,
        "impact": impact,
        "status": source_status,
        "count": len(events),
        "events": events,
    }
    if kind is not None:
        response["kind"] = kind_norm or kind
    if symbol is not None:
        response["symbol"] = symbol
    return response


@router.get("/orderflow-snapshot")
def get_orderflow_snapshot(
    symbol: str = Query(..., min_length=1),
    timeframe: str = Query("15m", min_length=1),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "read:market")
    _enforce_rate_limit(principal, "read")
    heatmap_summary: dict[str, Any] = {"levels": 0, "topBids": [], "topAsks": []}
    try:
        from BE import liquidity_heatmap

        store = getattr(liquidity_heatmap, "default_store", None)
        if store is not None and hasattr(store, "summary"):
            heatmap_summary = store.summary(symbol)
    except Exception:
        pass
    return {
        "symbol": symbol,
        "timeframe": timeframe,
        "footprint": {
            "delta": 0.0,
            "imbalanceBias": "neutral",
        },
        "liquidityHeatmap": heatmap_summary,
        "asOfMs": int(time.time() * 1000),
    }


@router.post("/journal")
def write_trade_journal_entry(
    body: AgentJournalBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "write:workspace")
    _enforce_rate_limit(principal, "read")
    actor_type, actor_id = _actor_identity(principal)
    entry_id = f"jrn_{uuid4().hex[:16]}"
    now_iso = datetime.now(timezone.utc).isoformat()
    tags_list = sorted(set(list(body.tags) + [f"actor:{actor_type}"]))

    try:
        from BE import trade_journal

        with trade_journal.journal_connection() as db:
            db.execute(
                """
                INSERT INTO journal_entries (
                    id, owner_id, account_id, symbol, side, status,
                    entry_price, exit_price, pnl, notes, tags, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    entry_id,
                    str(principal.user_id),
                    body.accountId,
                    body.symbol.upper(),
                    body.side.upper(),
                    "open" if body.exitPrice is None else "closed",
                    body.entryPrice,
                    body.exitPrice,
                    body.pnl,
                    body.rationale,
                    json.dumps(tags_list),
                    now_iso,
                    now_iso,
                ),
            )
    except Exception:
        pass

    agent_proposals.record_audit(
        principal.user_id,
        actor_type=actor_type,
        actor_id=actor_id,
        action="journal.write",
        status="ok",
        request_summary={"symbol": body.symbol, "side": body.side, "accountId": body.accountId},
        response_summary={"entryId": entry_id, "actorType": actor_type},
    )
    return {
        "id": entry_id,
        "ownerId": str(principal.user_id),
        "accountId": body.accountId,
        "symbol": body.symbol.upper(),
        "side": body.side.upper(),
        "rationale": body.rationale,
        "actorType": actor_type,
        "actorId": actor_id,
        "tags": tags_list,
        "createdAt": now_iso,
    }


# --- Issue #20: Short-Lived Session JWT & Async Backtest Job Queue ------------


class SessionExchangeBody(BaseModel):
    ttlSeconds: int = Field(default=180, ge=60, le=300)


@router.post("/session/exchange")
def exchange_pat_for_session_jwt(
    body: SessionExchangeBody | None = None,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_authenticated_principal(authorization)
    ttl = body.ttlSeconds if body is not None else 180
    return agent_scale.issue_internal_session_jwt(
        user_id=str(principal.user_id),
        email=str(principal.email or ""),
        token_id=str(principal.agent_token_id or f"human_{principal.user_id}"),
        token_name=str(principal.agent_token_name or "session"),
        scopes=principal.agent_scopes if principal.is_agent else agent_auth.AGENT_SCOPE_SET,
        ttl_seconds=ttl,
    )


@router.post("/jobs/backtest")
def submit_async_backtest_job(
    body: BacktestBody,
    authorization: str | None = Header(default=None),
    candle_fetcher: CandleFetcher = Depends(get_candle_fetcher),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "run:backtest")
    _enforce_rate_limit(principal, "backtest")

    if body.bars is not None:
        bars = _normalize_pine_bars(body.bars)
    else:
        if not body.symbol:
            raise HTTPException(
                422,
                {
                    "code": "missing_bars_or_symbol",
                    "message": "Either bars or symbol must be provided for backtest.",
                },
            )
        fetched = candle_fetcher(
            body.symbol,
            body.timeframe,
            limit=body.limit,
            before=None,
            principal=principal,
        )
        bars, _ = _candles_to_bars(fetched.get("candles", []))

    meta = dict(body.meta or {})
    if body.symbol and "ticker" not in meta:
        meta["ticker"] = body.symbol
    if "tfSeconds" not in meta:
        meta["tfSeconds"] = _timeframe_to_seconds(body.timeframe)

    cli_payload: dict[str, Any] = {
        "mode": "backtest",
        "source": body.source,
        "bars": bars,
        "meta": meta,
    }
    params_for_hash: dict[str, Any] = {"timeframe": body.timeframe}
    if body.inputs is not None:
        cli_payload["inputs"] = body.inputs
        params_for_hash["inputs"] = body.inputs
    if body.capital is not None:
        cli_payload["capital"] = body.capital
        params_for_hash["capital"] = body.capital
    if body.commission is not None:
        cli_payload["commission"] = body.commission
        params_for_hash["commission"] = body.commission
    if body.slippage is not None:
        cli_payload["slippage"] = body.slippage
        params_for_hash["slippage"] = body.slippage
    if body.timeoutMs is not None:
        cli_payload["timeoutMs"] = body.timeoutMs

    cache_key = agent_scale.compute_backtest_cache_key(
        source=body.source,
        bars=bars,
        params=params_for_hash,
    )
    timeout_ms = body.timeoutMs
    return agent_scale.backtest_job_manager.submit(
        owner_id=str(principal.user_id),
        cache_key=cache_key,
        runner=lambda: run_headless_cli(cli_payload, timeout_ms=timeout_ms),
        metadata={
            "symbol": body.symbol or meta.get("ticker"),
            "timeframe": body.timeframe,
            "barCount": len(bars["t"]),
        },
    )


@router.get("/jobs/{job_id}")
def get_async_backtest_job(
    job_id: str,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "run:backtest")
    _enforce_rate_limit(principal, "read")
    job = agent_scale.backtest_job_manager.get_job(str(principal.user_id), job_id)
    if job is None:
        raise HTTPException(
            404,
            {"code": "job_not_found", "message": f"Backtest job {job_id} not found."},
        )
    return job


@router.delete("/jobs/{job_id}")
def cancel_async_backtest_job(
    job_id: str,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_scope(authorization, "run:backtest")
    _enforce_rate_limit(principal, "read")
    job = agent_scale.backtest_job_manager.cancel_job(str(principal.user_id), job_id)
    if job is None:
        raise HTTPException(
            404,
            {"code": "job_not_found", "message": f"Backtest job {job_id} not found."},
        )
    return job
