"""Real auth/workspace/profile routes with deterministic market data and a temporary DB."""

import asyncio
from datetime import datetime, timedelta, timezone
import math
import os
from pathlib import Path
import tempfile

from fastapi import FastAPI, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse

_directory = tempfile.TemporaryDirectory(prefix="zonetrading-browser-")
os.environ["OPENCHARTS_USERS_DB"] = str(Path(_directory.name) / "accounts.sqlite3")

from BE.user_sync import router as auth_router
from BE.workspaces import router as workspace_router
from BE.profile_preferences import router as profile_router
from BE.market_depth import depth_reader
from BE.liquidity_heatmap import (
    LiquidityRecorder,
    LiquidityService,
    LiquidityStore,
    liquidity_service,
)
from BE.trading_sessions import market_provider

from BE.application_design import router as application_design_router

app = FastAPI()


@app.middleware("http")
async def slow_assistant_fixture(request: Request, call_next):
    # This module runs only with a temporary browser-test database. No provider call.
    if (
        request.url.path == "/api/assistant/models"
        and request.headers.get("x-zonetrading-test") == "slow-models"
    ):
        await asyncio.sleep(16)
        return JSONResponse(
            {
                "models": ["gemini-3.8-flash"],
                "catalog": [{"id": "gemini-3.8-flash", "name": "Gemini 3.8 Flash"}],
                "nextCursor": "",
            }
        )
    if (
        request.url.path == "/api/assistant/chat"
        and request.headers.get("x-zonetrading-test") == "slow-assistant"
    ):
        await asyncio.sleep(16)
        return JSONResponse(
            {
                "text": '{"message":"Slow provider response arrived through the proxy.","drawings":[]}'
            }
        )
    return await call_next(request)


app.include_router(application_design_router)
from BE.trading_access import set_live_access

# Only this isolated fixture database grants the browser test's operator identity.
set_live_access("design-admin@example.test", True)
app.include_router(auth_router)
app.include_router(workspace_router)
app.include_router(profile_router)
app.dependency_overrides[depth_reader] = lambda: lambda symbol: {
    "symbol": symbol,
    "available": True,
    "levels": [
        {"side": "ask", "price": 2601, "volume": 2.5},
        {"side": "bid", "price": 2600, "volume": 4.0},
    ],
}
FRAMES = {
    "1s": 1,
    "5s": 5,
    "15s": 15,
    "30s": 30,
    "1m": 60,
    "2m": 120,
    "3m": 180,
    "4m": 240,
    "6m": 360,
    "10m": 600,
    "12m": 720,
    "20m": 1200,
    "2h": 7200,
    "3h": 10800,
    "6h": 21600,
    "8h": 28800,
    "12h": 43200,
    "5m": 300,
    "15m": 900,
    "30m": 1800,
    "1h": 3600,
    "4h": 14400,
    "1d": 86400,
    "1w": 604800,
}
END = int(datetime(2026, 11, 20, 18, tzinfo=timezone.utc).timestamp())
BASE = {
    "XAUUSD": (2600, 2, "Gold / U.S. Dollar"),
    "EURUSD": (1.08, 0.0002, "Euro / U.S. Dollar"),
    "BTCUSD": (85000, 100, "Bitcoin / U.S. Dollar"),
}


def fixture_book(symbol, at):
    """Deterministic order book around the 15m fixture candle; EURUSD has no DOM."""
    if symbol == "EURUSD":
        return []
    base, size, _ = BASE.get(symbol, BASE["XAUUSD"])
    middle = base + math.sin((at // 900 * 900) / 900 / 15) * size * 10
    levels = []
    for i in range(-24, 25):
        price = round(middle + i * size / 8, 2)
        wall = math.exp(-(((i - 10 * math.sin(at / 7200)) / 3) ** 2)) * 900
        volume = round(4 + wall + 60 * (1 + math.sin(i * 1.7 + at / 3600)), 2)
        levels.append(
            {"side": "ask" if i > 0 else "bid", "price": price, "volume": volume}
        )
    return levels


# Recorded depth for the browser test, in a temporary database (never MT5).
_liquidity_store = LiquidityStore(Path(_directory.name) / "liquidity.sqlite3", 300)
for _symbol in ("XAUUSD", "EURUSD"):
    _liquidity_store.record(
        "native",
        _symbol,
        [
            (at, fixture_book(_symbol, at))
            for at in range(END - 3 * 86400, END + 900, 300)
        ],
    )
_liquidity_recorder = LiquidityRecorder(
    _liquidity_store,
    lambda symbol: (
        "native",
        {"levels": fixture_book(symbol, END), "available": symbol != "EURUSD"},
    ),
)
_liquidity_recorder.stop()  # serve recorded history only; no sampling thread
app.dependency_overrides[liquidity_service] = lambda: LiquidityService(
    _liquidity_store, _liquidity_recorder, lambda: "native"
)


def paper_market(symbol):
    base, size, _ = BASE.get(symbol, BASE["XAUUSD"])
    return (
        {"bid": base, "ask": base + size / 10},
        {
            "minLot": 0.01,
            "lotStep": 0.01,
            "maxLot": 1000,
            "tickSize": 0.00001 if symbol == "EURUSD" else 0.01,
            "contractSize": 100000 if symbol == "EURUSD" else 100,
            "tickValue": 1 if symbol == "EURUSD" else 1,
            "volumeMin": 0.01,
            "volumeStep": 0.01,
            "volumeMax": 1000,
            "valuePerPrice": 100000 if symbol == "EURUSD" else 100,
        },
    )


app.dependency_overrides[market_provider] = lambda: paper_market


@app.get("/api/market/tick/{symbol}")
@app.get("/api/mt5/tick/{symbol}")
def tick(symbol: str):
    quote, _ = paper_market(symbol)
    return {
        "symbol": symbol,
        "requestedSymbol": symbol,
        **quote,
        "timestamp": END * 1000,
    }


@app.get("/api/mt5/clock")
def clock():
    return {"timestamp": END * 1000, "time": END}


def bar(symbol, time, step):
    base, size, _ = BASE.get(symbol, BASE["XAUUSD"])
    value = base + math.sin(time / step / 15) * size * 10
    return {
        "time": time,
        "open": value,
        "high": value + size * 2,
        "low": value - size * 2,
        "close": value + math.sin(time / step) * size,
        "volume": 100,
    }


@app.get("/health")
def health():
    return {"testFixture": True}


@app.get("/api/market/health")
@app.get("/api/mt5/health")
def broker_health():
    return {"ok": True, "connected": True, "tickAvailable": True}


@app.get("/api/market/forex-factory")
def calendar():
    return {
        "events": [
            {
                "title": "US CPI",
                "country": "USD",
                # Always inside the panel's local "today .. +7 days" window,
                # whatever the browser's time zone and the current UTC date.
                "date": (datetime.now(timezone.utc) + timedelta(hours=2))
                .replace(second=0, microsecond=0)
                .isoformat(),
                "impact": "High",
                "forecast": "0.2%",
                "previous": "0.1%",
            }
        ]
    }


def replay_tick(symbol, timestamp):
    quote, _ = paper_market(symbol)
    return {
        "timeMs": timestamp,
        "sequence": 0,
        "bid": quote["bid"],
        "ask": quote["ask"],
        "last": quote["bid"],
        "volume": 1,
    }


@app.get("/api/mt5/replay-ticks/{symbol}")
def replay_ticks(
    symbol: str, start: int = Query(alias="from"), end: int = Query(alias="to")
):
    return {
        "symbol": symbol,
        "ticks": [replay_tick(symbol, stamp) for stamp in range(start, end, 1000)],
    }


@app.get("/api/mt5/replay-tick/{symbol}")
def adjacent_tick(
    symbol: str,
    at: int,
    start: int,
    end: int,
    direction: int = 1,
):
    stamp = at + 1000 * direction
    return {"tick": replay_tick(symbol, stamp) if start <= stamp <= end else None}


@app.get("/api/market/sources")
def sources():
    return [
        {
            "id": "mt5",
            "label": "MetaTrader 5",
            "status": "available",
            "capabilities": {
                "hasVolume": True,
                "volumeKind": "tick",
                "hasBidAsk": True,
                "hasTicks": True,
                "hasDepth": True,
                "hasFootprint": True,
                "tradingSupported": True,
                "paperSupported": True,
                "timeframes": sorted(FRAMES),
            },
        }
    ]


@app.get("/api/market/symbols")
@app.get("/api/mt5/symbols")
def symbols():
    return [
        {
            "id": symbol,
            "name": symbol,
            "source": "mt5",
            "code": symbol,
            "displayName": value[2],
            "contractSize": 100000 if symbol == "EURUSD" else 100,
            "tickValue": 1,
            "volumeMin": 0.01,
            "volumeStep": 0.01,
            "volumeMax": 1000,
            "category": (
                "Forex"
                if symbol == "EURUSD"
                else "Metals" if symbol == "XAUUSD" else "Crypto"
            ),
            "tickSize": 0.00001 if symbol == "EURUSD" else 0.01,
        }
        for symbol, value in BASE.items()
    ]


@app.get("/api/market/candles/{symbol}")
@app.get("/api/mt5/candles/{symbol}")
def candles(
    symbol: str,
    timeframe: str = "15m",
    limit: int = 1500,
    from_ms: int | None = Query(None, alias="from"),
    to_ms: int | None = Query(None, alias="to"),
    strict: bool = True,
):
    step = FRAMES.get(timeframe, 900)
    last = (
        (END // step) * step if to_ms is None else ((to_ms - 1) // (step * 1000)) * step
    )
    first = last - (limit - 1) * step
    if from_ms is not None:
        first = max(first, math.ceil(from_ms / 1000 / step) * step)
    return {
        "symbol": symbol,
        "timeframe": timeframe,
        "candles": [bar(symbol, time, step) for time in range(first, last + 1, step)],
    }


@app.websocket("/ws/market")
@app.websocket("/ws/mt5")
async def socket(websocket: WebSocket):
    await websocket.accept()
    try:
        while True:
            message = await websocket.receive_json()
            for symbol in message.get("chartSymbols", []):
                value = bar(symbol, (END // 900) * 900, 900)["close"]
                await websocket.send_json(
                    {
                        "symbol": symbol,
                        "requestedSymbol": symbol,
                        "bid": value,
                        "ask": value + BASE.get(symbol, BASE["XAUUSD"])[1] / 10,
                        "occurredAt": END * 1000 + 500,
                    }
                )
            await asyncio.sleep(0)
    except WebSocketDisconnect:
        pass
