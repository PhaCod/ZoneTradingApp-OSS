from __future__ import annotations

import asyncio
from contextlib import suppress
from collections import OrderedDict
import json
import logging
import os
import sys
import threading
import time
from pathlib import Path
from datetime import datetime, timedelta, timezone
from math import isfinite
from typing import Annotated, Any, Literal
from zoneinfo import ZoneInfo

from BE.mt5_stub import install_mt5_stub

install_mt5_stub()
import MetaTrader5 as mt5
from BE.broker_clock import UtcMt5
from fastapi import Depends, FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect, Header
from BE.workspace_identity import workspace_owner
from BE.trading_sessions import state as trading_state, history as trading_history, market_provider
from BE.paper_monitor import mount_paper_monitor
from fastapi.responses import FileResponse
from fastapi.middleware.cors import CORSMiddleware
from BE.replay_ticks import adjacent_tick, serialize_ticks
from BE.priority_lock import PriorityLock
from BE.live_trading import LiveTrading, mount_live_trading
from BE.user_sync import router as user_sync_router
from BE.workspaces import router as workspace_router
from BE.profile_preferences import router as profile_router
from BE.app_packages import router as app_packages_router
from BE.user_connector.routes import router as connector_router, socket_router as connector_socket_router
from BE.second_candles import SECOND_TIMEFRAMES
from BE.footprint import aggregate_footprint
from BE.static_site import resolve_frontend_file
from BE.frontend_paths import resolve_frontend_dir, missing_frontend_detail
from BE.forex_factory import calendar_range, current_feed
from BE.market_data.registry import MarketDataRegistry, build_registry, set_active_registry
from BE.mt5_connection import BackgroundConnection, DESKTOP_ENV, default_enabled
from BE.managed_market import MarketMt5, market_read, bound_handle, cache_identity, managed_mode

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S",
    handlers=[logging.StreamHandler(sys.stdout)],
)
logger = logging.getLogger("MT5_Bridge")

MT5_PATH = os.getenv("MT5_PATH", r"C:\Program Files\MetaTrader 5\terminal64.exe")
DEFAULT_SYMBOL = os.getenv("MT5_SYMBOL", "XAUUSD")
_native_mt5 = UtcMt5(mt5, DEFAULT_SYMBOL)
mt5 = MarketMt5(_native_mt5)

TIMEFRAMES = {
    "1m": mt5.TIMEFRAME_M1,
    "2m": mt5.TIMEFRAME_M2,
    "3m": mt5.TIMEFRAME_M3,
    "4m": mt5.TIMEFRAME_M4,
    "5m": mt5.TIMEFRAME_M5,
    "6m": mt5.TIMEFRAME_M6,
    "10m": mt5.TIMEFRAME_M10,
    "12m": mt5.TIMEFRAME_M12,
    "15m": mt5.TIMEFRAME_M15,
    "20m": mt5.TIMEFRAME_M20,
    "30m": mt5.TIMEFRAME_M30,
    "1h": mt5.TIMEFRAME_H1,
    "2h": mt5.TIMEFRAME_H2,
    "3h": mt5.TIMEFRAME_H3,
    "4h": mt5.TIMEFRAME_H4,
    "6h": mt5.TIMEFRAME_H6,
    "8h": mt5.TIMEFRAME_H8,
    "12h": mt5.TIMEFRAME_H12,
    "1d": mt5.TIMEFRAME_D1,
    "1w": mt5.TIMEFRAME_W1,
}
H1_SECONDS = 60 * 60
H4_SECONDS = 4 * H1_SECONDS
OANDA_ALIGNMENT_ZONE = ZoneInfo("America/New_York")
OANDA_DAILY_ALIGNMENT_HOUR = 17

BROKER_LOGO_IDENTIFIERS = (
    ("internationalcapitalmarkets", "icmarkets.com"),
    ("icmarkets", "icmarkets.com"),
    ("pepperstone", "pepperstone.com"),
    ("oanda", "oanda.com"),
    ("fxcm", "fxcm.com"),
    ("exness", "exness.com"),
    ("xmglobal", "xm.com"),
    ("forexcom", "forex.com"),
    ("eightcap", "eightcap.com"),
    ("fpmarkets", "fpmarkets.com"),
    ("tickmill", "tickmill.com"),
    ("iggroup", "ig.com"),
    ("igmarkets", "ig.com"),
    ("xtb", "xtb.com"),
)


def broker_logo_url(company: str, server: str) -> str | None:
    broker_identity = "".join(
        character for character in f"{company} {server}".casefold() if character.isalnum()
    )
    domain = next(
        (
            domain
            for name, domain in BROKER_LOGO_IDENTIFIERS
            if name in broker_identity
        ),
        None,
    )
    if domain is None:
        return None
    return f"https://www.google.com/s2/favicons?domain={domain}&sz=64"


_mt5_lock = PriorityLock()
_ws_clients: dict[WebSocket, tuple[set[str], set[str]]] = {}
_ws_send_locks: dict[WebSocket, asyncio.Lock] = {}
_ws_last_sent_ticks: dict[WebSocket, dict[str, tuple[int, float, float]]] = {}
_ws_chart_poll_ms: dict[WebSocket, int] = {}
_ws_last_chart_poll: dict[WebSocket, float] = {}
# Per socket: resolved/stream symbol -> ids exactly as the client requested them.
_ws_requested_symbols: dict[WebSocket, dict[str, set[str]]] = {}
_requested_symbol_resolution: dict[str, str] = {}
# Replaced below by the configured registry; MT5-only until then.
market_registry = MarketDataRegistry()
_tick_task: asyncio.Task[None] | None = None
_market_changed: asyncio.Event | None = None
_market_unsubscribe = None
WATCHLIST_POLL_SECONDS = 1.5
CHART_POLL_SECONDS = 0.1
DEFAULT_CHART_POLL_MS = int(CHART_POLL_SECONDS * 1000)
MIN_CHART_POLL_MS = DEFAULT_CHART_POLL_MS
MAX_CHART_POLL_MS = 1_000
_replay_tick_cache: OrderedDict[tuple[str, int, int], tuple[float, dict[str, Any]]] = OrderedDict()
_replay_cache_lock = threading.Lock()
REPLAY_CACHE_MINUTES = 128
_footprint_cache: OrderedDict[tuple[str, int, int, float], tuple[float, dict[str, Any]]] = OrderedDict()
_footprint_cache_lock = threading.Lock()
_second_candle_cache: OrderedDict[tuple[str, int, int, int], tuple[float, list[dict[str, Any]]]] = OrderedDict()
WATCHLIST_BATCH_SIZE = 1

app = FastAPI(title="ZoneT MT5 Bridge", version="0.1.0")
app.include_router(user_sync_router)
app.include_router(workspace_router)
app.include_router(profile_router)
app.include_router(connector_router)
app.include_router(app_packages_router)
app.include_router(connector_socket_router)
mount_paper_monitor(app)


def normalize_chart_poll_ms(value: Any) -> int:
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return DEFAULT_CHART_POLL_MS
    return max(MIN_CHART_POLL_MS, min(MAX_CHART_POLL_MS, int(value)))


def _forex_factory_current_feed() -> list[dict[str, Any]]:
    # Cached, rate-limit aware current-week feed with stale/archive fallback.
    return current_feed()


@app.get("/api/market/forex-factory")
def forex_factory_calendar(
    from_ms: Annotated[int | None, Query(alias="from")] = None,
    to_ms: Annotated[int | None, Query(alias="to")] = None,
) -> Any:
    if from_ms is None and to_ms is None:
        return _forex_factory_current_feed()
    if from_ms is None or to_ms is None:
        raise HTTPException(400, "Provide both the start and end of the news date range.")
    return calendar_range(from_ms, to_ms, _forex_factory_current_feed)


from BE.application_design import router as application_design_router
app.include_router(application_design_router)
from BE.mt5_indicators.routes import build_router as build_mt5_indicators_router
app.include_router(build_mt5_indicators_router())
from BE.agent_routes import router as agent_router
app.include_router(agent_router)
from BE.agent_chat_routes import router as agent_chat_router
app.include_router(agent_chat_router)
from BE.connections_routes import router as connections_router
from BE.indicator_routes import router as indicator_router
app.include_router(connections_router)
app.include_router(indicator_router)
from BE.oauth_routes import router as oauth_router
app.include_router(oauth_router)
from BE.quant_routes import router as quant_router
app.include_router(quant_router)
from BE.strategy_routes import router as strategy_router, ws_router as strategy_ws_router
app.include_router(strategy_router)
app.include_router(strategy_ws_router)
from BE.execution_routes import router as execution_router
app.include_router(execution_router)
from BE.events_routes import router as events_router
app.include_router(events_router)
from BE.options_routes import router as options_router
app.include_router(options_router)
from BE.algo_runtime.routes import router as algo_runtime_router
app.include_router(algo_runtime_router)
from BE.access_control import install_access_control
install_access_control(app)


app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["GET"],
    allow_headers=["*"],
)


_default_connection = BackgroundConnection()


def _initialize_default_connection() -> None:
    # Callers own the non-reentrant MT5 lock, including the connector below.
    if not default_enabled():
        return
    if mt5.terminal_info() is not None:
        return
    logger.info(f"Initializing connection to MT5 terminal at: {MT5_PATH}")
    if not mt5.initialize(MT5_PATH):
        code, message = mt5.last_error()
        logger.error(f"Failed to initialize MT5 ({code}): {message}")
        raise HTTPException(
            status_code=503,
            detail=f"MT5 initialize failed ({code}): {message}",
        )
    logger.info("MT5 connection initialized successfully.")


def _connect_default_in_background() -> None:
    with _mt5_lock:
        _initialize_default_connection()


def ensure_connection() -> None:
    if (handle := bound_handle()) is not None:
        if not handle.descriptor().get("connected"):
            raise HTTPException(503, {"code": "instance_unavailable"})
        return
    if not default_enabled():
        raise HTTPException(503, "No default MT5 terminal is configured. Add an MT5 instance in the server app.")
    if mt5.terminal_info() is not None:
        return
    if os.getenv(DESKTOP_ENV) == "1":
        _default_connection.request(_connect_default_in_background)
        raise HTTPException(503, "MT5 connection is pending or unavailable. Check the server app.")
    _initialize_default_connection()


def resolve_symbol(requested: str) -> str:
    ensure_connection()
    if (handle := bound_handle()) is not None:
        from BE.market_data.provider import MarketDataError
        try:
            return str(handle.call("resolve", {"symbol": requested}, timeout=15))
        except MarketDataError as error:
            raise HTTPException(error.status_code, error.detail()) from error
    requested = requested.strip()
    candidates = [requested]
    if requested.upper() == "XAUUSD":
        candidates.extend(["XAUUSDc", "XAUUSD.", "XAUUSDm", "GOLD"])

    for name in candidates:
        info = mt5.symbol_info(name)
        if info is not None:
            if not info.visible and not mt5.symbol_select(name, True):
                continue
            return name

    matches = mt5.symbols_get(f"*{requested}*") or ()
    for info in matches:
        if info.visible and mt5.symbol_select(info.name, True):
            return info.name

    logger.warning(f"Symbol not found: {requested}")
    raise HTTPException(status_code=404, detail=f"MT5 symbol not found: {requested}")


def iso_timestamp(seconds: int | float) -> str:
    return datetime.fromtimestamp(float(seconds), tz=timezone.utc).isoformat()


def symbol_payload(info: Any) -> dict[str, Any]:
    path = str(getattr(info, "path", ""))
    category = path.split("\\", 1)[0].upper() if path else "OTHER"
    return {
        "id": info.name,
        "name": info.name,
        "displayName": getattr(info, "description", None) or info.name,
        "category": category,
        "contractSize": float(getattr(info, "trade_contract_size", 1) or 1),
        "tickSize": float(
            getattr(info, "trade_tick_size", 0)
            or getattr(info, "point", 0.00001)
            or 0.00001
        ),
        "tickValue": float(getattr(info, "trade_tick_value", 0) or 0),
        "volumeMin": float(getattr(info, "volume_min", 0.01) or 0.01),
        "volumeMax": float(getattr(info, "volume_max", 1000) or 1000),
        "volumeStep": float(getattr(info, "volume_step", 0.01) or 0.01),
        "marginPercent": 0,
        "maxLeverage": 0,
        "commission": 0,
        "swapLong": float(getattr(info, "swap_long", 0) or 0),
        "swapShort": float(getattr(info, "swap_short", 0) or 0),
        "tradingHoursStart": None,
        "tradingHoursEnd": None,
        "isActive": bool(getattr(info, "visible", False)),
        "digits": int(getattr(info, "digits", 0) or 0),
        "point": float(getattr(info, "point", 0) or 0),
        "stopsLevel": float(getattr(info, "trade_stops_level", 0) or 0)
        * float(getattr(info, "point", 0) or 0),
    }


def fetch_rates_with_retry(
    symbol: str, timeframe: int, count: int, max_retries: int = 5
) -> Any:
    rates = None
    for _ in range(max_retries):
        rates = mt5.copy_rates_from_pos(symbol, timeframe, 0, count)
        if rates is not None and len(rates) >= count:
            break
        time.sleep(0.08)
    return rates


def market_tick_payload(symbol: str) -> dict[str, Any] | None:
    value = mt5.symbol_info_tick(resolve_symbol(symbol) if bound_handle() is not None else symbol)
    if value is None:
        return None
    return {
        "eventType": "MarketTick",
        "symbol": symbol,
        "bid": float(value.bid),
        "ask": float(value.ask),
        "occurredAt": int(value.time_msc),
    }


def snapshot_external_ticks(symbols: set[str]) -> dict[str, dict[str, Any]]:
    """Read one provider batch outside the native MT5 lock."""
    grouped: dict[str, set[str]] = {}
    for symbol in symbols:
        source, code = market_registry.parse(symbol)
        grouped.setdefault(source, set()).add(code)
    events: dict[str, dict[str, Any]] = {}
    for source, codes in grouped.items():
        provider = market_registry.get(source)
        if provider is None:
            continue
        quotes = provider.snapshot_ticks(codes)
        for code, quote in quotes.items():
            symbol = market_registry.format(source, code)
            events[symbol] = {
                "eventType": "MarketTick",
                "symbol": symbol,
                "bid": float(quote["bid"]),
                "ask": float(quote["ask"]),
                "occurredAt": int(quote["occurredAt"]),
            }
    return events


@market_read
def snapshot_market_ticks(symbols: set[str]) -> dict[str, dict[str, Any]]:
    if not symbols:
        return {}
    external = {symbol for symbol in symbols if market_registry.is_external(symbol)}
    if external:
        events = snapshot_external_ticks(external)
        mt5_symbols = symbols - external
        return {**events, **snapshot_market_ticks(mt5_symbols)} if mt5_symbols else events
    with _mt5_lock.foreground():
        ensure_connection()
        if (handle := bound_handle()) is not None:
            # One identity-checked worker batch instead of resolve + tick RPCs
            # for every symbol in the chart/watchlist subscription.
            from BE.market_data.provider import MarketDataError

            try:
                quotes = (
                    handle.call("ticks", {"symbols": sorted(symbols)}, timeout=10) or {}
                )
            except MarketDataError as error:
                raise HTTPException(error.status_code, error.detail()) from error
            return {
                symbol: {
                    "eventType": "MarketTick",
                    "symbol": symbol,
                    "bid": float(quote["bid"]),
                    "ask": float(quote["ask"]),
                    "occurredAt": int(quote["occurredAt"]),
                }
                for symbol, quote in quotes.items()
            }
        return {
            symbol: event
            for symbol in symbols
            if (event := market_tick_payload(symbol)) is not None
        }


async def send_market_tick(websocket: WebSocket, event: dict[str, Any]) -> None:
    send_lock = _ws_send_locks.get(websocket)
    if send_lock is None:
        return
    async with send_lock:
        async with asyncio.timeout(2):
            await websocket.send_json(event)


async def send_requested_market_tick(websocket: WebSocket, event: dict[str, Any]) -> None:
    # One event per id the client asked for, so an aliased broker name
    # (XAUUSD -> XAUUSDc) still reaches the requesting chart.
    symbol = event["symbol"]
    requested = _ws_requested_symbols.get(websocket, {}).get(symbol) or {symbol}
    for requested_symbol in sorted(requested):
        await send_market_tick(websocket, {**event, "requestedSymbol": requested_symbol})


async def remove_ws_client(websocket: WebSocket) -> None:
    _ws_clients.pop(websocket, None)
    _ws_send_locks.pop(websocket, None)
    _ws_last_sent_ticks.pop(websocket, None)
    _ws_chart_poll_ms.pop(websocket, None)
    _ws_last_chart_poll.pop(websocket, None)
    _ws_requested_symbols.pop(websocket, None)
    try:
        await websocket.close()
    except Exception:
        pass


CLIENT_SEND_TIMEOUT_SECONDS = 1.0


async def send_ticks_to_clients(
    clients: list[tuple[WebSocket, tuple[set[str], set[str]]]],
    snapshots: dict[str, dict[str, Any]],
    *,
    include_chart: bool,
    include_watchlist: bool,
) -> None:
    async def _send_one(
        websocket: WebSocket, chart_symbols: set[str], watchlist_symbols: set[str]
    ) -> None:
        symbols: set[str] = set()
        if include_chart:
            symbols.update(chart_symbols)
        if include_watchlist:
            symbols.update(watchlist_symbols)
        for symbol in symbols:
            event = snapshots.get(symbol)
            if event is None:
                continue
            signature = (
                int(event["occurredAt"]),
                float(event["bid"]),
                float(event["ask"]),
            )
            sent_ticks = _ws_last_sent_ticks.setdefault(websocket, {})
            if sent_ticks.get(symbol) == signature:
                continue
            try:
                await asyncio.wait_for(
                    send_requested_market_tick(websocket, event),
                    timeout=CLIENT_SEND_TIMEOUT_SECONDS,
                )
                sent_ticks[symbol] = signature
            except Exception:
                logger.exception("Failed to send MT5 tick to WebSocket client.")
                await remove_ws_client(websocket)
                break

    if not clients:
        return
    await asyncio.gather(
        *(
            _send_one(websocket, chart_symbols, watchlist_symbols)
            for websocket, (chart_symbols, watchlist_symbols) in clients
        ),
        return_exceptions=True,
    )


def due_chart_clients(
    clients: list[tuple[WebSocket, tuple[set[str], set[str]]]], now: float
) -> tuple[list[tuple[WebSocket, tuple[set[str], set[str]]]], set[str]]:
    due_clients = []
    due_symbols: set[str] = set()
    for websocket, subscription in clients:
        chart_symbols, _ = subscription
        interval = _ws_chart_poll_ms.get(websocket, DEFAULT_CHART_POLL_MS) / 1000
        if chart_symbols and now - _ws_last_chart_poll.get(websocket, 0) >= interval:
            due_clients.append((websocket, subscription))
            due_symbols.update(chart_symbols)
            _ws_last_chart_poll[websocket] = now
    return due_clients, due_symbols


def fetch_rates_range_with_retry(
    symbol: str, timeframe: int, start: datetime, end: datetime, max_retries: int = 5
) -> Any:
    rates = None
    for _ in range(max_retries):
        rates = mt5.copy_rates_range(symbol, timeframe, start, end)
        if rates is not None and len(rates) > 0:
            break
        time.sleep(0.08)
    return rates


def aggregate_h1_to_h4(rows: Any) -> list[dict[str, Any]]:
    buckets: dict[int, list[Any]] = {}
    for row in rows:
        timestamp = int(row["time"])
        local_time = datetime.fromtimestamp(timestamp, tz=timezone.utc).astimezone(
            OANDA_ALIGNMENT_ZONE
        )
        anchor = local_time.replace(
            hour=OANDA_DAILY_ALIGNMENT_HOUR,
            minute=0,
            second=0,
            microsecond=0,
        )
        if local_time < anchor:
            anchor -= timedelta(days=1)
        elapsed_hours = int((local_time - anchor).total_seconds() // H1_SECONDS)
        bucket_local = anchor + timedelta(hours=(elapsed_hours // 4) * 4)
        bucket = int(bucket_local.astimezone(timezone.utc).timestamp())
        buckets.setdefault(bucket, []).append(row)

    result: list[dict[str, Any]] = []
    for bucket, bucket_rows in sorted(buckets.items()):
        bucket_rows.sort(key=lambda r: int(r["time"]))
        result.append(
            {
                "time": bucket,
                "timestamp": iso_timestamp(bucket),
                "open": float(bucket_rows[0]["open"]),
                "high": max(float(r["high"]) for r in bucket_rows),
                "low": min(float(r["low"]) for r in bucket_rows),
                "close": float(bucket_rows[-1]["close"]),
                "volume": float(sum(float(r["tick_volume"]) for r in bucket_rows)),
            }
        )
    return result


@app.get("/api/mt5/symbols")
@market_read
def symbols() -> list[dict[str, Any]]:
    with _mt5_lock:
        ensure_connection()
        return [symbol_payload(info) for info in (mt5.symbols_get() or ())]


async def stream_mt5_ticks() -> None:
    from BE.market_poll import SourceTickPoller

    source = lambda symbol: market_registry.parse(symbol)[0]
    charts = SourceTickPoller(source, snapshot_market_ticks, "Chart ticks")
    watchlist = SourceTickPoller(source, snapshot_market_ticks, "Watchlist ticks")
    try:
        await _stream_market_ticks(charts, watchlist)
    finally:
        await charts.close()
        await watchlist.close()


async def _stream_market_ticks(charts, watchlist) -> None:
    watchlist_last_polled: dict[str, float] = {}
    while True:
        clients = list(_ws_clients.items())
        now = time.monotonic()
        due_clients, chart_symbols = due_chart_clients(clients, now)
        all_watchlist_symbols = (
            set().union(*(watchlist for _, (_, watchlist) in clients))
            if clients
            else set()
        )
        for symbol in set(watchlist_last_polled) - all_watchlist_symbols:
            watchlist_last_polled.pop(symbol, None)
        due_watchlist_symbols = sorted(
            (
                symbol
                for symbol in all_watchlist_symbols
                if now - watchlist_last_polled.get(symbol, 0.0) >= WATCHLIST_POLL_SECONDS
            ),
            key=lambda symbol: (watchlist_last_polled.get(symbol, 0.0), symbol),
        )[:WATCHLIST_BATCH_SIZE]
        watchlist_symbols = set(due_watchlist_symbols)

        all_chart_symbols = (
            set().union(*(chart for _, (chart, _) in clients)) if clients else set()
        )
        chart_snapshots = charts.poll(all_chart_symbols, chart_symbols)
        if chart_snapshots:
            await send_ticks_to_clients(
                due_clients,
                chart_snapshots,
                include_chart=True,
                include_watchlist=False,
            )
        watchlist_snapshots = {
            **watchlist.poll(
                all_watchlist_symbols - all_chart_symbols,
                watchlist_symbols - all_chart_symbols,
            ),
            **chart_snapshots,
        }
        polled_at = time.monotonic()
        for symbol in watchlist_symbols:
            watchlist_last_polled[symbol] = polled_at
        if watchlist_snapshots:
            await send_ticks_to_clients(
                clients,
                watchlist_snapshots,
                include_chart=False,
                include_watchlist=True,
            )
        chart_intervals = [
            _ws_chart_poll_ms.get(websocket, DEFAULT_CHART_POLL_MS) / 1000
            for websocket, (symbols, _) in clients
            if symbols
        ]
        if await _wait_market_change(min(chart_intervals, default=CHART_POLL_SECONDS)):
            charts.changed()
            watchlist.changed()


async def _wait_market_change(delay):
    if _market_changed is None:
        await asyncio.sleep(delay)
        return False
    try:
        async with asyncio.timeout(delay):
            await _market_changed.wait()
        return True
    except asyncio.TimeoutError:
        return False
    finally:
        _market_changed.clear()


@market_read
def resolve_market_subscription(chart_requested: Any, watchlist_requested: Any) -> tuple[set[str], set[str]]:
    def resolve_requested(requested: Any) -> set[str]:
        resolved: set[str] = set()
        if not isinstance(requested, (list, tuple)):
            requested = [requested]
        for symbol in requested:
            if isinstance(symbol, str) and symbol.strip():
                if market_registry.is_external(symbol):
                    source, code = market_registry.parse(symbol)
                    actual = market_registry.format(source, code)
                elif managed_mode():
                    # Keep the subscription alive while a configured worker is
                    # connecting; resolution happens inside that worker on reads.
                    actual = symbol.strip()
                else:
                    try:
                        actual = resolve_symbol(symbol)
                    except HTTPException:
                        continue
                resolved.add(actual)
                if len(_requested_symbol_resolution) > 4096:
                    _requested_symbol_resolution.clear()
                _requested_symbol_resolution[symbol] = actual
        return resolved

    needs_local_mt5 = not managed_mode() and any(
        isinstance(symbol, str)
        and symbol.strip()
        and not market_registry.is_external(symbol)
        for symbol in (*chart_requested, *watchlist_requested)
    )
    if not needs_local_mt5:
        chart_symbols = resolve_requested(chart_requested)
        return chart_symbols, resolve_requested(watchlist_requested) - chart_symbols

    # MT5 calls can block; never run symbol resolution on the ASGI event loop.
    with _mt5_lock.foreground():
        chart_symbols = resolve_requested(chart_requested)
        return chart_symbols, resolve_requested(watchlist_requested) - chart_symbols


async def market_heartbeat(websocket: WebSocket) -> None:
    try:
        while websocket in _ws_clients:
            # Independent of tick changes and MT5 calls: closed/quiet markets
            # must still prove the transport is alive.
            await send_market_tick(websocket, {"eventType": "MarketHeartbeat"})
            await asyncio.sleep(5)
    except Exception:
        await remove_ws_client(websocket)


def requested_symbol_aliases(requested: Any, active: set[str]) -> dict[str, set[str]]:
    aliases: dict[str, set[str]] = {}
    for symbol in requested:
        if not isinstance(symbol, str) or not symbol.strip():
            continue
        actual = _requested_symbol_resolution.get(symbol, symbol)
        if actual in active:
            aliases.setdefault(actual, set()).add(symbol)
    return aliases


def flatten_requested(*values: Any) -> list[Any]:
    flattened: list[Any] = []
    for value in values:
        flattened.extend(value if isinstance(value, (list, tuple)) else [value])
    return flattened


@app.websocket("/ws/market")
@app.websocket("/ws/mt5")
async def mt5_socket(websocket: WebSocket) -> None:
    await websocket.accept()
    _ws_clients[websocket] = (set(), set())
    _ws_send_locks[websocket] = asyncio.Lock()
    _ws_last_sent_ticks[websocket] = {}
    _ws_chart_poll_ms[websocket] = DEFAULT_CHART_POLL_MS
    _ws_last_chart_poll[websocket] = 0
    heartbeat = asyncio.create_task(market_heartbeat(websocket))
    try:
        while True:
            message = await websocket.receive_json()
            if isinstance(message, dict) and (
                "chartSymbols" in message
                or "chartSymbol" in message
                or "watchlistSymbols" in message
            ):
                chart_requested = message.get("chartSymbols", [message.get("chartSymbol")])
                watchlist_requested = message.get("watchlistSymbols", [])
            else:
                # Backward compatibility: older clients subscribe all symbols
                # at chart frequency.
                chart_requested = message.get("symbols", []) if isinstance(message, dict) else []
                watchlist_requested = []

            chart_symbols, watchlist_symbols = await asyncio.to_thread(
                resolve_market_subscription, chart_requested, watchlist_requested,
            )
            requested_poll_ms = message.get("chartPollMs") if isinstance(message, dict) else None
            _ws_chart_poll_ms[websocket] = normalize_chart_poll_ms(requested_poll_ms)
            previous_chart, _ = _ws_clients.get(websocket, (set(), set()))
            _ws_clients[websocket] = (chart_symbols, watchlist_symbols)
            sent_ticks = _ws_last_sent_ticks.setdefault(websocket, {})
            active_symbols = chart_symbols | watchlist_symbols
            _ws_requested_symbols[websocket] = requested_symbol_aliases(
                flatten_requested(chart_requested, watchlist_requested), active_symbols,
            )
            for symbol in set(sent_ticks) - active_symbols:
                sent_ticks.pop(symbol, None)

            # Wake source-isolated polling; never block subscription updates
            # behind a slow initial MT5/history read.
            added_chart_symbols = chart_symbols - previous_chart
            if added_chart_symbols:
                _ws_last_chart_poll[websocket] = 0
                if _market_changed is not None:
                    _market_changed.set()
    except WebSocketDisconnect:
        pass
    finally:
        heartbeat.cancel()
        with suppress(asyncio.CancelledError):
            await heartbeat
        await remove_ws_client(websocket)


@app.get("/api/mt5/health")
@market_read
def health() -> dict[str, Any]:
    with _mt5_lock:
        ensure_connection()
        terminal = mt5.terminal_info()
        symbol = resolve_symbol(DEFAULT_SYMBOL)
        tick_info = mt5.symbol_info_tick(symbol)
        return {
            "ok": terminal is not None and tick_info is not None,
            "terminal": terminal.name if terminal else None,
            "terminalPath": terminal.path if terminal else MT5_PATH,
            "connected": bool(terminal and terminal.connected),
            "symbolRequested": DEFAULT_SYMBOL,
            "symbol": symbol,
            "tickAvailable": tick_info is not None,
            "lastError": mt5.last_error(),
        }


def account_payload(info) -> dict[str, Any]:
    return {"login": int(info.login), "balance": float(info.balance), "equity": float(info.equity),
            "margin": float(info.margin), "freeMargin": float(info.margin_free), "currency": str(info.currency),
            "server": str(info.server), "company": str(info.company),
            "brokerLogoUrl": broker_logo_url(str(info.company), str(info.server)), "tradeMode": int(info.trade_mode)}


@app.get("/api/mt5/account")
def account(owner=Depends(workspace_owner), authorization: str | None = Header(default=None), market=Depends(market_provider)) -> dict[str, Any]:
    return trading_state(owner, authorization, market)['account']


@app.get("/api/mt5/positions")
def positions(owner=Depends(workspace_owner), authorization: str | None = Header(default=None), market=Depends(market_provider)) -> list[dict[str, Any]]:
    return trading_state(owner, authorization, market)['positions']


def position_payload(rows) -> list[dict[str, Any]]:
        return [
            {
                "id": str(row.ticket),
                "symbolName": str(row.symbol),
                "side": "LONG" if row.type == mt5.POSITION_TYPE_BUY else "SHORT",
                "quantity": float(row.volume),
                "entryPrice": float(row.price_open),
                "currentPrice": float(row.price_current),
                "unrealizedPnl": float(row.profit),
                "stopLoss": float(row.sl) if row.sl else None,
                "takeProfit": float(row.tp) if row.tp else None,
                "openedAt": iso_timestamp(row.time),
                "swap": float(getattr(row, "swap", 0) or 0),
                "comment": str(getattr(row, "comment", "") or "") or None,
            }
            for row in rows
        ]


@app.get("/api/mt5/history")
def history(limit: int = Query(100, ge=1, le=1000), owner=Depends(workspace_owner), authorization: str | None = Header(default=None)) -> list[dict[str, Any]]:
    return trading_history(owner, authorization)[:limit]


def broker_history(limit: int = 100) -> list[dict[str, Any]]:
    # Shared with desktop workers: exit deals carry their opening deal's entry.
    from BE.instance_history import read_instance_history

    with _mt5_lock.background():
        ensure_connection()
        try:
            return read_instance_history(mt5, limit)
        except RuntimeError:
            return []


live_trading = LiveTrading(_native_mt5, _mt5_lock, ensure_connection, resolve_symbol, account_payload, position_payload, iso_timestamp)
mount_live_trading(app, live_trading)


@app.get("/api/mt5/tick/{symbol:path}")
@market_read
def tick(symbol: str = DEFAULT_SYMBOL) -> dict[str, Any]:
    with _mt5_lock:
        actual = resolve_symbol(symbol)
        value = mt5.symbol_info_tick(actual)
        if value is None:
            raise HTTPException(
                status_code=503,
                detail=f"No tick available for {actual}: {mt5.last_error()}",
            )
        return {
            "requestedSymbol": symbol,
            "symbol": actual,
            "bid": float(value.bid),
            "ask": float(value.ask),
            "last": float(value.last),
            "time": int(value.time),
            "timeMsc": int(value.time_msc),
            "timestamp": iso_timestamp(value.time),
            "timeSchemaVersion": 2,
        }


@app.get("/api/mt5/clock")
@market_read
def market_clock() -> dict[str, Any]:
    with _mt5_lock:
        actual = resolve_symbol(DEFAULT_SYMBOL)
        value = mt5.symbol_info_tick(actual)
        now = time.time()
        return {"timeSchemaVersion": 2, "serverTimeZone": mt5.clock.mode,
                "serverUtcOffsetSeconds": mt5.clock.offset(now), "nowUtc": iso_timestamp(now),
                "tickUtc": None if value is None else iso_timestamp(value.time)}


def read_replay_ticks(symbol: str, from_ms: int, to_ms: int) -> list[dict[str, Any]]:
    rows = mt5.copy_ticks_range(
        symbol,
        # Request enclosing whole seconds; Python/terminal date conversion may
        # use second precision. Filter exact millisecond bounds afterwards.
        datetime.fromtimestamp(from_ms // 1000, tz=timezone.utc),
        datetime.fromtimestamp((to_ms + 999) // 1000, tz=timezone.utc),
        mt5.COPY_TICKS_ALL,
    )
    if rows is None:
        raise HTTPException(status_code=503, detail=f"MT5 tick history unavailable: {mt5.last_error()}")
    return serialize_ticks(rows, from_ms, to_ms)


@app.get("/api/mt5/footprint/{symbol:path}")
@market_read
def footprint(symbol: str, from_ms: int = Query(alias="from"), to_ms: int = Query(alias="to"),
              step: float = Query(gt=0)) -> dict[str, Any]:
    if not isfinite(step) or step <= 0:
        raise HTTPException(status_code=400, detail="Footprint price step must be finite and positive")
    if not 0 < to_ms - from_ms <= 3_600_000:
        raise HTTPException(status_code=400, detail="Footprint windows must be between 1 ms and 1 hour")
    # The live candle may ask up to its own close: device clocks (tablets, tunnel
    # clients) drift from the server, so clamp to the server's now instead of
    # rejecting, and keep ranges that reach now only briefly cached.
    now_ms = int(time.time() * 1000)
    live = to_ms > now_ms - 5000
    if from_ms >= now_ms + 1000:
        return {"symbol": symbol, **aggregate_footprint((), step, from_ms, to_ms)}
    key = (cache_identity(), symbol, from_ms, to_ms, step)
    with _footprint_cache_lock:
        cached = _footprint_cache.get(key)
        if cached and cached[0] > time.monotonic():
            _footprint_cache.move_to_end(key)
            return cached[1]
    # Only terminal access holds the MT5 lock. Aggregating a large footprint
    # must not block chart quotes or the account stream for its entire duration.
    with _mt5_lock.background():
        actual = resolve_symbol(symbol)
        rows = mt5.copy_ticks_range(actual,
            datetime.fromtimestamp(max(0, from_ms - 1000) // 1000, tz=timezone.utc),
            datetime.fromtimestamp((to_ms + 999) // 1000, tz=timezone.utc), mt5.COPY_TICKS_ALL)
        if rows is None:
            raise HTTPException(status_code=503, detail=f"MT5 footprint history unavailable: {mt5.last_error()}")
    payload = {"symbol": actual, **aggregate_footprint(rows, step, from_ms, to_ms)}
    with _footprint_cache_lock:
        _footprint_cache[key] = (time.monotonic() + (1 if live else 900 if payload["rows"] else 2), payload)
        _footprint_cache.move_to_end(key)
        levels=sum(len(value[1]["rows"]) for value in _footprint_cache.values())
        while len(_footprint_cache) > 256 or levels > 300000:
            _,removed=_footprint_cache.popitem(last=False)
            levels-=len(removed[1]["rows"])
        return payload


@app.get("/api/mt5/replay-ticks/{symbol:path}")
@market_read
def replay_ticks(symbol: str, from_ms: int = Query(alias="from"),
                 to_ms: int = Query(alias="to"),
                 priority: Literal["foreground", "background"] = "foreground") -> dict[str, Any]:
    if not 0 < to_ms - from_ms <= 60_000:
        raise HTTPException(status_code=400, detail="Tick history windows must be between 1 ms and 1 minute")
    key = (cache_identity(), symbol, from_ms, to_ms)

    def cached() -> dict[str, Any] | None:
        with _replay_cache_lock:
            item = _replay_tick_cache.get(key)
            if item is not None and item[0] > time.monotonic():
                _replay_tick_cache.move_to_end(key)
                return item[1]
        return None

    # A warm minute must not queue behind unrelated MT5 history downloads.
    if (payload := cached()) is not None:
        return payload
    with (_mt5_lock if priority == "background" else _mt5_lock.foreground()):
        if (payload := cached()) is not None:
            return payload
        actual = resolve_symbol(symbol)
        payload = {"symbol": actual, "ticks": read_replay_ticks(actual, from_ms, to_ms)}
        # Current minutes (and empty results while broker history syncs) expire
        # quickly. Completed history is reusable across charts and replay seeks.
        ttl = 900 if payload["ticks"] and to_ms <= time.time() * 1000 else 1
        with _replay_cache_lock:
            _replay_tick_cache[key] = (time.monotonic() + ttl, payload)
            _replay_tick_cache.move_to_end(key)
            while len(_replay_tick_cache) > REPLAY_CACHE_MINUTES:
                _replay_tick_cache.popitem(last=False)
        return payload


@app.get("/api/mt5/replay-tick/{symbol:path}")
@market_read
def replay_adjacent_tick(
    symbol: str, at_ms: int = Query(alias="at"), direction: int = Query(1),
    sequence: int | None = Query(None), start_ms: int = Query(alias="start"),
    end_ms: int = Query(alias="end"),
) -> dict[str, Any]:
    if direction not in (-1, 1) or not start_ms <= at_ms <= end_ms:
        raise HTTPException(status_code=400, detail="Invalid replay tick navigation range")
    with _mt5_lock.foreground():
        actual = resolve_symbol(symbol)
        if direction == 1:
            # Usually only a few ticks are needed. Grow the request only for a
            # dense second; never drop events sharing the cursor millisecond.
            count = 256
            while True:
                rows = mt5.copy_ticks_from(
                    actual, datetime.fromtimestamp(at_ms // 1000, tz=timezone.utc),
                    count, mt5.COPY_TICKS_ALL,
                )
                if rows is None:
                    raise HTTPException(status_code=503, detail=f"MT5 tick history unavailable: {mt5.last_error()}")
                ticks = serialize_ticks(rows, start_ms, end_ms + 1)
                found = adjacent_tick(ticks, at_ms, direction, sequence)
                if found is not None or len(rows) < count or int(rows[-1]["time_msc"]) > end_ms:
                    return {"tick": found}
                if count >= 1_048_576:
                    raise HTTPException(status_code=503, detail="Tick history is too dense to navigate this second")
                count *= 2
        # Expand backwards across closed sessions without fetching one request
        # per empty minute over a weekend. Only return the adjacent event.
        window_ms = 5_000
        while True:
            from_ms = max(start_ms, at_ms - window_ms)
            ticks = read_replay_ticks(actual, from_ms, at_ms + 1)
            found = adjacent_tick(ticks, at_ms, direction, sequence)
            if found is not None or from_ms == start_ms:
                return {"tick": found}
            window_ms *= 10


def read_second_candle_block(symbol: str, seconds: int, start_ms: int, end_ms: int) -> list[dict[str, Any]]:
    key = (cache_identity(), symbol, seconds, start_ms, end_ms)

    def cached() -> list[dict[str, Any]] | None:
        with _replay_cache_lock:
            item = _second_candle_cache.get(key)
            if item is not None and item[0] > time.monotonic():
                _second_candle_cache.move_to_end(key)
                return item[1]
        return None

    if (result := cached()) is not None:
        return result
    # Release the terminal between blocks so interactive ticks can take priority.
    with _mt5_lock:
        if (result := cached()) is not None:
            return result
        # Managed workers aggregate ticks themselves and send only candles.
        result = mt5.tick_candles(symbol, seconds, start_ms, end_ms)
    block_ms = 900_000 if seconds <= 5 else 3_600_000
    is_full_closed_block = (
        bool(result)
        and (end_ms - start_ms) >= block_ms
        and start_ms % block_ms == 0
        and end_ms < time.time() * 1000 - 60_000
    )
    ttl = 900 if is_full_closed_block else 1
    with _replay_cache_lock:
        _second_candle_cache[key] = (time.monotonic() + ttl, result)
        _second_candle_cache.move_to_end(key)
        while len(_second_candle_cache) > 32:
            _second_candle_cache.popitem(last=False)
    return result


def second_candles(symbol: str, timeframe: str, limit: int,
                   from_ms: int | None, to_ms: int | None, strict: bool = False) -> dict[str, Any]:
    seconds = SECOND_TIMEFRAMES[timeframe]
    explicit_range = from_ms is not None or to_ms is not None
    if explicit_range and (from_ms is None or to_ms is None or from_ms >= to_ms):
        raise HTTPException(status_code=400, detail="Both from and to must be valid millisecond timestamps")
    source_limit = max(60, (limit * seconds + 59) // 60 + 2)
    block_ms = 900_000 if seconds <= 5 else 3_600_000
    with _mt5_lock:
        actual = resolve_symbol(symbol)
    while True:
        with _mt5_lock:
            if explicit_range:
                rows = fetch_rates_range_with_retry(
                    actual, mt5.TIMEFRAME_M1,
                    datetime.fromtimestamp(from_ms // 60_000 * 60, tz=timezone.utc),
                    datetime.fromtimestamp(to_ms / 1000, tz=timezone.utc),
                )
            else:
                rows = fetch_rates_with_retry(actual, mt5.TIMEFRAME_M1, source_limit)
        if rows is None:
            raise HTTPException(status_code=503, detail=f"MT5 candle history unavailable: {mt5.last_error()}")
        # Match native history scrolling across a closed session: return the
        # nearest preceding real candles, rather than synthesizing empty bars.
        if not strict and explicit_range and len(rows) == 0 and to_ms - from_ms < 4 * 86_400_000:
            with _mt5_lock:
                rows = fetch_rates_range_with_retry(
                    actual, mt5.TIMEFRAME_M1,
                    datetime.fromtimestamp(from_ms / 1000, tz=timezone.utc) - timedelta(days=3, hours=12),
                    datetime.fromtimestamp(to_ms / 1000, tz=timezone.utc),
                )
            if rows is None:
                raise HTTPException(status_code=503, detail=f"MT5 candle history unavailable: {mt5.last_error()}")
            if len(rows):
                to_ms = min(to_ms, (int(rows[-1]["time"]) + 60) * 1000)
                from_ms = max(int(rows[0]["time"]) * 1000, to_ms - (max(limit, 500) * seconds + 60) * 1000)
        if len(rows) == 0:
            return {"symbol": actual, "timeframe": timeframe, "candles": []}
        start = from_ms if explicit_range else int(rows[0]["time"]) * 1000
        end = to_ms if explicit_range else min(int(time.time() * 1000), (int(rows[-1]["time"]) + 60) * 1000)
        # M1 bars locate actual sessions cheaply, skipping weekend/overnight gaps.
        blocks = sorted({int(row["time"]) * 1000 // block_ms * block_ms for row in rows
                         if int(row["time"]) * 1000 < end and (int(row["time"]) + 60) * 1000 > start},
                        reverse=not explicit_range)
        data: list[dict[str, Any]] = []
        for block in blocks:
            # A strict indicator range may need only one closed FVG formation
            # candle. Do not download ticks from the beginning of the hour.
            read_start = max(block, start // (seconds * 1000) * (seconds * 1000)) if strict else block
            data.extend(bar for bar in read_second_candle_block(actual, seconds, read_start, min(end, block + block_ms))
                        if start <= bar["time"] * 1000 < end)
            if not explicit_range and len(data) >= limit:
                break
        if explicit_range or len(data) >= limit or len(rows) < source_limit or source_limit >= 100_000:
            data.sort(key=lambda bar: bar["time"])
            if not explicit_range:
                data = data[-limit:]
            return {"symbol": actual, "timeframe": timeframe,
                    "candles": [{**bar, "timestamp": iso_timestamp(bar["time"])} for bar in data]}
        source_limit = min(100_000, source_limit * 2)


@app.get("/api/mt5/candles/{symbol:path}")
@market_read
def candles(
    symbol: str = DEFAULT_SYMBOL,
    timeframe: str = Query("1m"),
    limit: int = Query(100, ge=1, le=100000),
    from_ms: int | None = Query(None, alias="from"),
    to_ms: int | None = Query(None, alias="to"),
    strict: bool = False,
) -> dict[str, Any]:
    if timeframe.lower() in SECOND_TIMEFRAMES:
        return second_candles(symbol, timeframe.lower(), limit, from_ms, to_ms, strict)
    with _mt5_lock:
        actual = resolve_symbol(symbol)
        requested_timeframe = timeframe.lower()
        mt5_timeframe = TIMEFRAMES.get(requested_timeframe)
        if mt5_timeframe is None:
            raise HTTPException(
                status_code=400, detail=f"Unsupported timeframe: {timeframe}"
            )

        aggregate_h4 = requested_timeframe == "4h"
        source_timeframe = mt5.TIMEFRAME_H1 if aggregate_h4 else mt5_timeframe

        if from_ms is not None or to_ms is not None:
            if from_ms is None or to_ms is None or from_ms >= to_ms:
                raise HTTPException(
                    status_code=400,
                    detail="Both from and to must be valid millisecond timestamps",
                )

            start_seconds = from_ms / 1000 - (H4_SECONDS if aggregate_h4 else 0)
            end_seconds = to_ms / 1000

            start = datetime.fromtimestamp(start_seconds, tz=timezone.utc)
            end = datetime.fromtimestamp(end_seconds, tz=timezone.utc)

            rows = fetch_rates_range_with_retry(actual, source_timeframe, start, end)

            # Auto-fallback for market gap / weekends
            if not strict and (rows is None or len(rows) == 0) and (end_seconds - start_seconds < 4 * 86400):
                extended_start = start - timedelta(days=3, hours=12)
                extended_rows = fetch_rates_range_with_retry(
                    actual, source_timeframe, extended_start, end
                )
                if extended_rows is not None and len(extended_rows) > 0:
                    rows = extended_rows
        else:
            source_limit = (limit * 4 + 8) if aggregate_h4 else limit
            rows = fetch_rates_with_retry(actual, source_timeframe, source_limit)

        if rows is None:
            raise HTTPException(status_code=503, detail=f"MT5 candle history unavailable: {mt5.last_error()}")

        if aggregate_h4:
            data = aggregate_h1_to_h4(rows)
            if from_ms is not None and to_ms is not None:
                if len(rows) > 0 and len(data) == 0:
                    data = aggregate_h1_to_h4(rows)
                else:
                    filtered = [
                        row
                        for row in data
                        if from_ms / 1000 <= row["time"] < to_ms / 1000
                    ]
                    data = filtered if len(filtered) > 0 else data
            else:
                data = data[-limit:]
        else:
            sliced_rows = (
                rows[-limit:] if (from_ms is None and to_ms is None) else rows
            )
            data = [
                {
                    "time": int(row["time"]),
                    "timestamp": iso_timestamp(row["time"]),
                    "open": float(row["open"]),
                    "high": float(row["high"]),
                    "low": float(row["low"]),
                    "close": float(row["close"]),
                    "volume": float(row["tick_volume"]),
                }
                for row in sliced_rows
            ]

        if strict and from_ms is not None and to_ms is not None:
            data = [bar for bar in data if from_ms <= bar["time"] * 1000 < to_ms]
        return {"symbol": actual, "timeframe": requested_timeframe, "candles": data}


def _build_market_registry() -> MarketDataRegistry:
    from BE.market_data.alpaca_provider import AlpacaMarketDataProvider
    from BE.market_data.binance_provider import (
        BinanceFuturesProvider,
        BinanceSpotProvider,
    )
    from BE.market_data.ccxt_provider import (
        BybitMarketDataProvider,
        OkxMarketDataProvider,
    )
    from BE.market_data.mt5_provider import Mt5Provider
    from BE.market_data.vn_provider import VnStockProvider

    return build_registry(
        Mt5Provider(sys.modules[__name__]),
        {
            "binance": (BinanceSpotProvider.label, BinanceSpotProvider),
            "binance-futures": (BinanceFuturesProvider.label, BinanceFuturesProvider),
            "vn-stock": (VnStockProvider.label, VnStockProvider),
            "okx": (OkxMarketDataProvider.label, OkxMarketDataProvider),
            "bybit": (BybitMarketDataProvider.label, BybitMarketDataProvider),
            "alpaca": (AlpacaMarketDataProvider.label, AlpacaMarketDataProvider),
        },
    )


market_registry = _build_market_registry()
set_active_registry(market_registry)
from BE.market_data.routes import build_market_router
app.include_router(build_market_router(market_registry))


@app.on_event("startup")
async def startup() -> None:
    global _tick_task, _market_changed, _market_unsubscribe
    from BE.mt5_instances import handles, on_handles_changed
    loop = asyncio.get_running_loop()
    changed_event = asyncio.Event()
    _market_changed = changed_event
    def signature():
        return tuple((h.id, h.descriptor().get("connected"), h.descriptor().get("role"), h.descriptor().get("defaultData")) for h in handles())
    previous = [signature()]
    def changed():
        current = signature()
        if current != previous[0] and not loop.is_closed():
            previous[0] = current
            loop.call_soon_threadsafe(changed_event.set)
    _market_unsubscribe = on_handles_changed(changed)
    logger.info("FastAPI service started. Launching tick streaming background task.")
    _tick_task = asyncio.create_task(stream_mt5_ticks())


@app.on_event("shutdown")
async def shutdown() -> None:
    global _tick_task, _market_changed, _market_unsubscribe
    logger.info("FastAPI service shutting down. Terminating resources.")
    if _tick_task:
        _tick_task.cancel()
        with suppress(asyncio.CancelledError):
            await _tick_task
        _tick_task = None
    if _market_unsubscribe is not None:
        _market_unsubscribe()
        _market_unsubscribe = None
    _market_changed = None
    with suppress(Exception):
        from BE.market_data.trade_tape import _recorder as _trade_tape_recorder
        if _trade_tape_recorder is not None:
            _trade_tape_recorder.stop()
    if default_enabled():
        await asyncio.to_thread(_shutdown_default_connection)


def _shutdown_default_connection() -> None:
    with _mt5_lock:
        mt5.shutdown()


_frontend_requested = os.getenv("ZONETRADING_FRONTEND_DIST")
_frontend_dist = resolve_frontend_dir(_frontend_requested)
if _frontend_requested and _frontend_dist != Path(_frontend_requested):
    logger.warning("Configured frontend folder is unavailable; using bundled frontend: %s", _frontend_dist)
if not (_frontend_dist / "index.html").is_file():
    logger.error("Frontend index.html is missing at %s", _frontend_dist)


@app.get("/{asset_path:path}", include_in_schema=False)
def frontend(asset_path: str) -> FileResponse:
    if asset_path.split("/", 1)[0].lower() in {"api", "ws"}:
        raise HTTPException(status_code=404, detail="Not Found")
    if not (_frontend_dist / "index.html").is_file():
        raise HTTPException(status_code=404, detail=missing_frontend_detail())
    file_path = resolve_frontend_file(asset_path, _frontend_dist)
    if file_path is None:
        raise HTTPException(status_code=404, detail="Not Found")
    cache_control = (
        "public, max-age=31536000, immutable"
        if file_path.is_relative_to(_frontend_dist / "assets")
        else "no-cache"
    )
    return FileResponse(file_path, headers={"Cache-Control": cache_control})
