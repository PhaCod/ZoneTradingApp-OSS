import asyncio
from contextlib import suppress
import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from fastapi import FastAPI, WebSocketDisconnect
from fastapi.testclient import TestClient

from BE import app as bridge
from BE.market_data.binance_provider import BinanceSpotProvider
from BE.market_data.mt5_provider import Mt5Provider
from BE.market_data.provider import Capabilities
from BE.market_data.registry import (
    MarketDataRegistry,
    active_registry,
    set_active_registry,
)
from BE.market_data.routes import build_market_router


def rate(timestamp):
    return {
        "time": timestamp,
        "open": 100,
        "high": 102,
        "low": 99,
        "close": 101,
        "tick_volume": 5,
    }


class FakeExternal:
    id = "fixture"
    label = "Fixture source"

    def capabilities(self):
        return Capabilities(volume_kind="real", timeframes=frozenset({"1m"}))

    def available(self):
        return True

    def list_symbols(self):
        return [{"name": "DEMO", "code": "DEMO", "tradable": False}]

    def get_candles(self, code, timeframe, **_options):
        return {"symbol": code, "timeframe": timeframe, "candles": []}

    def get_tick(self, code):
        return {"symbol": code, "bid": 1.0, "ask": 1.1}

    def snapshot_ticks(self, codes):
        return {code: {"bid": 1.0, "ask": 1.1, "occurredAt": 5_000} for code in codes}

    def health(self):
        return {"ok": True}


def registry_with(*providers):
    registry = MarketDataRegistry()
    registry.register(Mt5Provider(bridge))
    for provider in providers:
        registry.register(provider)
    return registry


class AliasParityTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(bridge.app)

    def tearDown(self):
        self.client.close()

    @patch("BE.app.resolve_symbol", return_value="XAUUSDc")
    @patch(
        "BE.app.fetch_rates_with_retry",
        return_value=[rate(0), rate(60), rate(120)],
    )
    def test_market_candles_match_the_legacy_mt5_route(self, _fetch, _resolve):
        legacy = self.client.get("/api/mt5/candles/XAUUSD?timeframe=1m&limit=2")
        market = self.client.get("/api/market/candles/XAUUSD?timeframe=1m&limit=2")
        self.assertEqual(legacy.status_code, 200, legacy.text)
        self.assertEqual(market.status_code, 200, market.text)
        self.assertEqual(market.json(), {**legacy.json(), "source": "mt5"})

    @patch("BE.app.resolve_symbol", return_value="XAUUSDc")
    def test_market_tick_matches_the_legacy_mt5_route(self, _resolve):
        terminal = Mock()
        terminal.symbol_info_tick.return_value = SimpleNamespace(
            bid=1.0, ask=1.2, last=1.1, time=60, time_msc=60_000
        )
        with patch.object(bridge, "mt5", terminal):
            legacy = self.client.get("/api/mt5/tick/XAUUSD").json()
            market = self.client.get("/api/market/tick/XAUUSD").json()
        self.assertEqual(market, {**legacy, "source": "mt5"})
        self.assertEqual(market["requestedSymbol"], "XAUUSD")

    def test_sources_list_mt5_with_execution_capabilities(self):
        sources = self.client.get("/api/market/sources").json()
        mt5 = next(item for item in sources if item["id"] == "mt5")
        self.assertEqual(mt5["status"], "available")
        self.assertTrue(mt5["capabilities"]["tradingSupported"])
        self.assertIn("4h", mt5["capabilities"]["timeframes"])

    def test_external_symbols_are_prefixed_and_a_failing_source_does_not_hide_others(
        self,
    ):
        app = FastAPI()
        app.include_router(
            build_market_router(
                registry_with(FakeExternal(), BinanceSpotProvider(enabled=False))
            )
        )
        with TestClient(app) as client, patch.object(
            bridge,
            "ensure_connection",
            side_effect=bridge.HTTPException(503, "MT5 initialize failed"),
        ):
            rows = client.get("/api/market/symbols").json()
            self.assertEqual(rows[0]["id"], "fixture:DEMO")
            self.assertEqual(rows[0]["source"], "fixture")
            only_mt5 = client.get("/api/market/symbols?source=mt5")
            self.assertEqual(only_mt5.status_code, 503)
            disabled = client.get("/api/market/candles/binance:BTCUSDT?timeframe=1m")
            self.assertEqual(disabled.status_code, 503)
            self.assertEqual(disabled.json()["detail"]["code"], "source_unavailable")
            tick = client.get("/api/market/tick/fixture:DEMO").json()
            self.assertEqual(tick["symbol"], "fixture:DEMO")
            self.assertEqual(tick["source"], "fixture")


class FakeSocket:
    def __init__(self, messages):
        self.accept = AsyncMock()
        self.send_json = AsyncMock()
        self.close = AsyncMock()
        self.receive_json = AsyncMock(side_effect=[*messages, WebSocketDisconnect()])


class MarketSocketTests(unittest.IsolatedAsyncioTestCase):
    async def asyncTearDown(self):
        for socket in list(bridge._ws_clients):
            await bridge.remove_ws_client(socket)

    async def test_ticks_carry_the_requested_alias_and_external_sources_skip_mt5(self):
        socket = FakeSocket([{"chartSymbols": ["XAUUSD", "fixture:DEMO"]}])
        delivered = asyncio.Event()
        requested = set()

        async def send(event):
            if event.get("eventType") == "MarketTick":
                requested.add(event["requestedSymbol"])
                if len(requested) == 2:
                    delivered.set()

        async def receive_after_ticks():
            await asyncio.wait_for(delivered.wait(), 2)
            raise WebSocketDisconnect()

        socket.send_json.side_effect = send
        calls = 0

        async def receive():
            nonlocal calls
            calls += 1
            if calls == 1:
                return {"chartSymbols": ["XAUUSD", "fixture:DEMO"]}
            return await receive_after_ticks()

        socket.receive_json.side_effect = receive

        def snapshot(symbols):
            return {
                symbol: {
                    "eventType": "MarketTick",
                    "symbol": symbol,
                    "bid": 1.0,
                    "ask": 1.1,
                    "occurredAt": 1,
                }
                for symbol in symbols
                if symbol == "XAUUSDc"
            }

        with patch.object(
            bridge, "market_registry", registry_with(FakeExternal())
        ), patch.object(bridge, "resolve_symbol", return_value="XAUUSDc"), patch.object(
            bridge,
            "market_tick_payload",
            side_effect=lambda symbol: snapshot({symbol})[symbol],
        ), patch.object(
            bridge, "ensure_connection"
        ):
            stream = asyncio.create_task(bridge.stream_mt5_ticks())
            try:
                await asyncio.wait_for(bridge.mt5_socket(socket), 3)
            finally:
                stream.cancel()
                with suppress(asyncio.CancelledError):
                    await stream
        sent = [call.args[0] for call in socket.send_json.await_args_list]
        ticks = {
            item["requestedSymbol"]: item
            for item in sent
            if item.get("eventType") == "MarketTick"
        }
        self.assertEqual(ticks["XAUUSD"]["symbol"], "XAUUSDc")
        self.assertEqual(ticks["fixture:DEMO"]["symbol"], "fixture:DEMO")
        self.assertEqual(ticks["fixture:DEMO"]["occurredAt"], 5_000)
        self.assertNotIn(socket, bridge._ws_requested_symbols)


class SourceGuardTests(unittest.TestCase):
    def setUp(self):
        from BE.trading_sessions import market_provider
        from BE.user_sync import router as auth_router
        from BE.workspaces import router as workspace_router

        self.directory = tempfile.TemporaryDirectory()
        self.env = patch.dict(
            os.environ,
            {"OPENCHARTS_USERS_DB": os.path.join(self.directory.name, "a.sqlite3")},
        )
        self.env.start()
        self.previous = active_registry()
        set_active_registry(registry_with(BinanceSpotProvider(enabled=False)))
        app = FastAPI()
        app.include_router(auth_router)
        app.include_router(workspace_router)
        self.reads = []
        app.dependency_overrides[market_provider] = lambda: lambda symbol: (
            self.reads.append(symbol)
            or (
                {"bid": 100.0, "ask": 100.1},
                {"minLot": 0.01, "lotStep": 0.01, "maxLot": 10, "valuePerPrice": 1},
            )
        )
        self.client = TestClient(app)
        self.live = patch("BE.trading_sessions.live_provider")
        self.live_provider = self.live.start()

    def tearDown(self):
        self.client.close()
        self.live.stop()
        set_active_registry(self.previous)
        self.env.stop()
        self.directory.cleanup()

    def order(self, symbol):
        return {
            "login": 1,
            "server": "ZoneTrading Paper",
            "requestId": "source-guard-0001",
            "action": "place",
            "symbol": symbol,
            "side": "BUY",
            "kind": "MARKET",
            "quantity": 0.1,
        }

    def test_read_only_sources_are_refused_with_409_before_any_quote(self):
        response = self.client.post(
            "/api/trading/trade", json=self.order("binance:BTCUSDT")
        )
        self.assertEqual(response.status_code, 409, response.text)
        self.assertEqual(response.json()["detail"]["code"], "source_not_tradable")
        self.assertEqual(self.reads, [])
        self.live_provider.assert_not_called()

    def test_mt5_symbols_still_trade_in_paper(self):
        response = self.client.post("/api/trading/trade", json=self.order("XAUUSD"))
        self.assertEqual(response.status_code, 200, response.text)

    def test_live_guard_refuses_every_non_mt5_source(self):
        from BE.market_data.guard import require_tradable_source

        registry = registry_with(FakeExternal())
        with self.assertRaises(bridge.HTTPException) as error:
            require_tradable_source("fixture:DEMO", "live", registry)
        self.assertEqual(error.exception.status_code, 409)
        require_tradable_source("XAUUSD", "live", registry)
        require_tradable_source("fixture-unregistered:X", "live", registry)


if __name__ == "__main__":
    unittest.main()
