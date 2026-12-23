"""Issue #75: CCXT Market Data, Local Cache (#36), Connections API, and Live Public Smoke Tests."""

from __future__ import annotations

import os
import tempfile
import time
import unittest
from pathlib import Path
from typing import Any
from unittest.mock import patch

import ccxt
from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE import access_control, app as bridge, connections_routes, runtime_config, user_access, user_sync
from BE.market_data.ccxt_provider import (
    BybitMarketDataProvider,
    CcxtMarketDataProvider,
    OkxMarketDataProvider,
)
from BE.market_data.local_cache import LocalMarketDataCache
from BE.market_data.provider import Capabilities, ProviderUnavailable, UnsupportedTimeframe
from BE.market_data.registry import MarketDataRegistry, configured_provider_ids
from BE.market_data.routes import build_market_router
from BE.market_data.symbols import parse_symbol_id
from BE.user_sync import router as auth_router
from zonetrading_sdk.tests.test_ccxt_connector import FakeCcxtClient
from zonetrading_sdk.vault.local_vault import LocalCredentialVault


class _FakeMt5:
    id = "mt5"
    label = "MetaTrader 5"

    def capabilities(self) -> Capabilities:
        return Capabilities(trading_supported=True, paper_supported=True)

    def available(self) -> bool:
        return True

    def list_symbols(self) -> list[dict[str, Any]]:
        return []


class _FakePublicCcxtClient:
    """Fake keyless CCXT client recording requested symbols & OHLCV calls."""

    def __init__(self, exchange_id: str) -> None:
        self.id = exchange_id
        self.calls: list[tuple[str, str, int | None, int | None]] = []
        self.markets: dict[str, dict[str, Any]] = {
            "BTC/USDT": {
                "id": "BTC-USDT" if exchange_id == "okx" else "BTCUSDT",
                "symbol": "BTC/USDT",
                "base": "BTC",
                "quote": "USDT",
                "type": "spot",
                "spot": True,
                "swap": False,
                "active": True,
                "precision": {"price": 0.1, "amount": 0.0001},
            },
            "BTC/USDT:USDT": {
                "id": "BTC-USDT-SWAP" if exchange_id == "okx" else "BTCUSDT",
                "symbol": "BTC/USDT:USDT",
                "base": "BTC",
                "quote": "USDT",
                "settle": "USDT",
                "type": "swap",
                "spot": False,
                "swap": True,
                "active": True,
                "precision": {"price": 0.1, "amount": 0.01},
            },
        }

    def load_markets(self) -> dict[str, dict[str, Any]]:
        return dict(self.markets)

    def fetch_ohlcv(
        self,
        symbol: str,
        timeframe: str = "1h",
        since: int | None = None,
        limit: int | None = None,
    ) -> list[list[float]]:
        self.calls.append((symbol, timeframe, since, limit))
        if symbol not in self.markets:
            raise ccxt.BadSymbol(f"Unknown symbol: {symbol}")
        base_ms = 1_700_000_000_000 if since is None else int(since)
        step_ms = 3_600_000 if timeframe == "1h" else 60_000
        count = min(int(limit or 5), 5)
        offset = 100.0 if ":" in symbol else 0.0
        return [
            [
                base_ms + i * step_ms,
                45000.0 + offset + i,
                45050.0 + offset + i,
                44950.0 + offset + i,
                45020.0 + offset + i,
                12.5 + i,
            ]
            for i in range(count)
        ]

    def fetch_ticker(self, symbol: str) -> dict[str, Any]:
        if symbol not in self.markets:
            raise ccxt.BadSymbol(f"Unknown symbol: {symbol}")
        offset = 100.0 if ":" in symbol else 0.0
        return {
            "symbol": symbol,
            "bid": 45010.0 + offset,
            "ask": 45011.0 + offset,
            "last": 45010.5 + offset,
            "timestamp": 1_700_000_000_000,
        }


class CcxtMarketDataAndCacheTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        self.env_patch = patch.dict(
            os.environ,
            {
                "OPENCHARTS_USERS_DB": os.path.join(self.tmpdir.name, "users.sqlite3"),
                "ZONETRADING_DATA_DIR": self.tmpdir.name,
                "ZONETRADING_MARKET_CACHE_DIR": os.path.join(self.tmpdir.name, "cache"),
                "ZONETRADING_LOCAL_CACHE_ENABLED": "1",
            },
        )
        self.env_patch.start()
        self.addCleanup(self.env_patch.stop)
        user_sync._initialized_databases.clear()

    def test_exact_code_preservation_across_registry_candles_ticks_and_symbols(self) -> None:
        okx_client = _FakePublicCcxtClient("okx")
        bybit_client = _FakePublicCcxtClient("bybit")
        okx = OkxMarketDataProvider(client=okx_client)
        bybit = BybitMarketDataProvider(client=bybit_client)

        reg = MarketDataRegistry()
        reg.register(_FakeMt5())
        reg.register(okx)
        reg.register(bybit)

        # parse_symbol_id preserves exact sub-codes
        self.assertEqual(parse_symbol_id("okx:spot:BTC/USDT", {"okx"}), ("okx", "spot:BTC/USDT"))
        self.assertEqual(
            parse_symbol_id("okx:futures:BTC-USDT-SWAP", {"okx"}),
            ("okx", "futures:BTC-USDT-SWAP"),
        )

        # list_symbols emits colon-free swap id & matching code
        okx_syms = okx.list_symbols()
        by_code = {item["code"]: item for item in okx_syms}
        self.assertIn("spot:BTC/USDT", by_code)
        self.assertIn("futures:BTC-USDT-SWAP", by_code)
        self.assertEqual(by_code["spot:BTC/USDT"]["id"], "okx:spot:BTC/USDT")
        self.assertEqual(by_code["futures:BTC-USDT-SWAP"]["id"], "okx:futures:BTC-USDT-SWAP")
        self.assertEqual(by_code["futures:BTC-USDT-SWAP"]["market"], "perpetual")

        # Exact code preserved in get_candles, get_tick, snapshot_ticks while mapping to CCXT swap symbol
        for code, expected_ccxt in (
            ("spot:BTC/USDT", "BTC/USDT"),
            ("futures:BTC-USDT-SWAP", "BTC/USDT:USDT"),
            ("BTC/USDT", "BTC/USDT"),
        ):
            candles = okx.get_candles(code, "1h", limit=5, from_ms=None, to_ms=None, strict=False)
            self.assertEqual(candles["symbol"], code)
            self.assertEqual(len(candles["candles"]), 5)
            self.assertEqual(okx_client.calls[-1][0], expected_ccxt)

            tick = okx.get_tick(code)
            self.assertEqual(tick["symbol"], code)
            self.assertGreater(tick["bid"], 0)
            self.assertGreater(tick["ask"], 0)

        snaps = okx.snapshot_ticks({"spot:BTC/USDT", "futures:BTC-USDT-SWAP"})
        self.assertEqual(set(snaps.keys()), {"spot:BTC/USDT", "futures:BTC-USDT-SWAP"})

        # Unsupported timeframe raises UnsupportedTimeframe
        with self.assertRaises(UnsupportedTimeframe):
            okx.get_candles("spot:BTC/USDT", "7m", limit=5, from_ms=None, to_ms=None, strict=False)

    def test_market_routes_and_local_cache_integration(self) -> None:
        okx_client = _FakePublicCcxtClient("okx")
        bybit_client = _FakePublicCcxtClient("bybit")
        okx = OkxMarketDataProvider(client=okx_client)
        bybit = BybitMarketDataProvider(client=bybit_client)

        reg = MarketDataRegistry()
        reg.register(_FakeMt5())
        reg.register(okx)
        reg.register(bybit)

        cache = LocalMarketDataCache(Path(self.tmpdir.name) / "cache", backend="jsonl_gz")
        app = FastAPI()
        app.include_router(build_market_router(reg, local_cache=cache))

        with TestClient(app) as client:
            sources = client.get("/api/market/sources").json()
            source_ids = {s["id"] for s in sources}
            self.assertTrue({"mt5", "okx", "bybit"}.issubset(source_ids))

            syms = client.get("/api/market/symbols?source=okx").json()
            self.assertTrue(any(s["id"] == "okx:futures:BTC-USDT-SWAP" for s in syms))

            # First fetch populates LocalMarketDataCache (#36)
            res1 = client.get("/api/market/candles/okx:futures:BTC-USDT-SWAP?timeframe=1h&limit=5")
            self.assertEqual(res1.status_code, 200, res1.text)
            payload1 = res1.json()
            self.assertEqual(payload1["source"], "okx")
            self.assertEqual(payload1["symbol"], "okx:futures:BTC-USDT-SWAP")
            self.assertEqual(len(payload1["candles"]), 5)
            calls_after_first = len(okx_client.calls)

            # Bybit same code stored independently in cache (0 collision)
            res_bybit = client.get("/api/market/candles/bybit:futures:BTC-USDT-SWAP?timeframe=1h&limit=5")
            self.assertEqual(res_bybit.status_code, 200, res_bybit.text)
            self.assertEqual(res_bybit.json()["symbol"], "bybit:futures:BTC-USDT-SWAP")

            index_entries = cache.list_index()
            inst_ids = {e["instrumentId"] for e in index_entries}
            self.assertIn("okx:futures:BTC-USDT-SWAP", inst_ids)
            self.assertIn("bybit:futures:BTC-USDT-SWAP", inst_ids)

            # Tick route preserves formatted symbol
            tick_res = client.get("/api/market/tick/okx:spot:BTC/USDT")
            self.assertEqual(tick_res.status_code, 200, tick_res.text)
            self.assertEqual(tick_res.json()["symbol"], "okx:spot:BTC/USDT")
            self.assertEqual(tick_res.json()["source"], "okx")

            # Verify no redundant fetch when bars are fresh in cache
            _ = cache.get_candles_cached(
                okx,
                "okx",
                "futures:BTC-USDT-SWAP",
                "1h",
                limit=5,
                now_sec=int(payload1["candles"][-1]["time"]) + 60,
            )
            self.assertEqual(len(okx_client.calls), calls_after_first)

    def test_app_registry_default_mt5_preserved_and_ccxt_opt_in(self) -> None:
        # Default empty configuration MUST stay ["mt5"]
        self.assertEqual(configured_provider_ids(""), ["mt5"])
        with patch.dict(os.environ, {"ZONETRADING_MARKET_PROVIDERS": "mt5,okx,bybit"}):
            reg = bridge._build_market_registry()
            ids = [p.id for p in reg.providers()]
            self.assertEqual(ids, ["mt5", "okx", "bybit"])
            self.assertIsNotNone(reg.get("okx"))
            self.assertIsNotNone(reg.get("bybit"))

    def test_provider_unavailable_never_fabricates_data(self) -> None:
        class _BrokenClient:
            def load_markets(self) -> dict[str, Any]:
                raise ccxt.NetworkError("network down")

            def fetch_ohlcv(self, *_args: Any, **_kwargs: Any) -> Any:
                raise ccxt.NetworkError("network down")

            def fetch_ticker(self, *_args: Any, **_kwargs: Any) -> Any:
                raise ccxt.NetworkError("network down")

        provider = CcxtMarketDataProvider("okx", client=_BrokenClient())
        with self.assertRaises(ProviderUnavailable):
            provider.get_candles("spot:BTC/USDT", "1h", limit=5, from_ms=None, to_ms=None, strict=False)
        self.assertEqual(provider.health()["status"], "degraded")


class CcxtConnectionsRoutesTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        self.env_patch = patch.dict(
            os.environ,
            {
                "OPENCHARTS_USERS_DB": os.path.join(self.tmpdir.name, "users.sqlite3"),
                "ZONETRADING_DATA_DIR": self.tmpdir.name,
            },
        )
        self.env_patch.start()
        self.addCleanup(self.env_patch.stop)
        runtime_config.reset_access_policy_cache()
        user_access.invalidate_cache()
        connections_routes.clear_vault_cache()
        self.addCleanup(runtime_config.reset_access_policy_cache)
        self.addCleanup(connections_routes.clear_vault_cache)

        self.vaults: dict[str, LocalCredentialVault] = {}
        self.fake_clients: dict[str, FakeCcxtClient] = {}

        def _vault_factory(owner_id: str) -> LocalCredentialVault:
            v = self.vaults.get(owner_id)
            if v is None:
                v = LocalCredentialVault(
                    Path(self.tmpdir.name) / f"vault_{owner_id.replace(':', '_')}.sqlite3",
                    use_dpapi=False,
                    pbkdf2_iterations=10_000,
                )
                self.vaults[owner_id] = v
            return v

        def _ccxt_factory(provider_id: str, cfg: dict[str, Any]) -> FakeCcxtClient:
            client = self.fake_clients.get(provider_id)
            if client is None:
                client = FakeCcxtClient(provider_id, market_mode=str(cfg.get("market") or "spot"))
                self.fake_clients[provider_id] = client
            return client

        self.app = FastAPI()
        self.app.include_router(auth_router)
        self.app.include_router(connections_routes.router)
        access_control.install_access_control(self.app)
        self.app.dependency_overrides[connections_routes.get_vault_factory] = lambda: _vault_factory
        self.app.dependency_overrides[connections_routes.get_ccxt_client_factory] = lambda: _ccxt_factory

        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)

        user_access.create_user(
            "ccxt_trader@example.com",
            "correct-horse-99",
            display_name="CCXT Trader",
            trade_instances=("default",),
        )
        login_res = self.client.post(
            "/api/auth/login",
            json={"email": "ccxt_trader@example.com", "password": "correct-horse-99"},
        )
        self.human_headers = {"Authorization": f"Bearer {login_res.json()['accessToken']}"}

    def test_okx_and_bybit_preflight_passphrase_withdraw_guard_and_portfolio(self) -> None:
        # 1. OKX requires passphrase on preflight & create
        missing_pass = self.client.post(
            "/api/connections/preflight",
            headers=self.human_headers,
            json={
                "providerId": "okx",
                "apiKey": "okx-key-1234",
                "apiSecret": "okx-secret-5678",
                "testnet": True,
            },
        )
        self.assertEqual(missing_pass.status_code, 422, missing_pass.text)
        self.assertEqual(missing_pass.json()["detail"]["code"], "passphrase_required")

        # 2. Withdrawal permission in exchange payload -> 403 WITHDRAW_PERMISSION_FORBIDDEN
        okx_fake = FakeCcxtClient("okx")
        okx_fake.balance_info = {"perm": "read_only,trade,withdraw"}
        self.fake_clients["okx"] = okx_fake
        blocked = self.client.post(
            "/api/connections/preflight",
            headers=self.human_headers,
            json={
                "providerId": "okx",
                "apiKey": "okx-key-1234",
                "apiSecret": "okx-secret-5678",
                "passphrase": "okx-pass-SECRET",
                "testnet": True,
            },
        )
        self.assertEqual(blocked.status_code, 403, blocked.text)
        self.assertEqual(blocked.json()["detail"]["code"], "WITHDRAW_PERMISSION_FORBIDDEN")

        # 3. Valid OKX + Bybit connections
        okx_fake.balance_info = {"perm": "read_only,trade", "ipRestrict": True}
        pre_okx = self.client.post(
            "/api/connections/preflight",
            headers=self.human_headers,
            json={
                "providerId": "okx",
                "apiKey": "okx-key-1234",
                "apiSecret": "okx-secret-5678",
                "passphrase": "okx-pass-SECRET",
                "testnet": True,
            },
        )
        self.assertEqual(pre_okx.status_code, 200, pre_okx.text)
        self.assertEqual(pre_okx.json()["classification"], "trade_enabled")
        self.assertFalse(pre_okx.json()["canWithdraw"])

        c_okx = self.client.post(
            "/api/connections",
            headers=self.human_headers,
            json={
                "providerId": "okx",
                "accountId": "okx-demo-1",
                "apiKey": "okx-key-1234",
                "apiSecret": "okx-secret-5678",
                "passphrase": "okx-pass-SECRET",
                "tradeMode": "DEMO",
                "testnet": True,
                "metadata": {"market": "futures"},
            },
        )
        self.assertEqual(c_okx.status_code, 200, c_okx.text)
        self.assertNotIn("okx-secret-5678", c_okx.text)
        self.assertNotIn("okx-pass-SECRET", c_okx.text)
        self.assertTrue(c_okx.json()["connection"]["capabilities"]["supportsShort"])

        c_bybit = self.client.post(
            "/api/connections",
            headers=self.human_headers,
            json={
                "providerId": "bybit",
                "accountId": "bybit-demo-1",
                "apiKey": "bybit-key-1234",
                "apiSecret": "bybit-secret-5678",
                "tradeMode": "DEMO",
                "testnet": True,
                "metadata": {"market": "spot"},
            },
        )
        self.assertEqual(c_bybit.status_code, 200, c_bybit.text)

        # 4. Connection test & Portfolio summary include OKX and Bybit
        t_okx = self.client.post(
            "/api/connections/okx/okx-demo-1/test",
            headers=self.human_headers,
        )
        self.assertEqual(t_okx.status_code, 200, t_okx.text)
        self.assertTrue(t_okx.json()["ok"])
        self.assertEqual(t_okx.json()["detail"]["balance"], 25000.0)

        summary = self.client.get("/api/portfolio/summary", headers=self.human_headers)
        self.assertEqual(summary.status_code, 200, summary.text)
        acct_keys = {a["accountKey"] for a in summary.json()["accounts"]}
        self.assertIn("okx:okx-demo-1", acct_keys)
        self.assertIn("bybit:bybit-demo-1", acct_keys)


class CcxtLivePublicSmokeTests(unittest.TestCase):
    """Live keyless public smoke test fetching OKX & Bybit candles into Local Cache #36."""

    def test_live_public_smoke_okx_and_bybit_into_local_cache(self) -> None:
        if os.getenv("ZONETRADING_SKIP_LIVE_SMOKE", "").strip() == "1":
            self.skipTest("Live public smoke skipped by ZONETRADING_SKIP_LIVE_SMOKE=1")

        with tempfile.TemporaryDirectory() as tmpdir:
            with patch.dict(
                os.environ,
                {
                    "OPENCHARTS_USERS_DB": os.path.join(tmpdir, "users.sqlite3"),
                    "ZONETRADING_DATA_DIR": tmpdir,
                    "ZONETRADING_MARKET_CACHE_DIR": os.path.join(tmpdir, "cache"),
                    "ZONETRADING_LOCAL_CACHE_ENABLED": "1",
                },
            ):
                user_sync._initialized_databases.clear()
                cache = LocalMarketDataCache(Path(tmpdir) / "cache", backend="jsonl_gz")
                okx = OkxMarketDataProvider()
                bybit = BybitMarketDataProvider()

                checks = [
                    (okx, "okx", "spot:BTC/USDT"),
                    (okx, "okx", "futures:BTC-USDT-SWAP"),
                    (bybit, "bybit", "spot:BTC/USDT"),
                    (bybit, "bybit", "futures:BTC-USDT-SWAP"),
                ]
                for provider, source_id, code in checks:
                    try:
                        candle_res = cache.get_candles_cached(
                            provider, source_id, code, "1h", limit=10
                        )
                        tick_res = provider.get_tick(code)
                    except ProviderUnavailable as exc:
                        self.skipTest(f"Live public network unavailable for {source_id}: {exc}")
                        return

                    candles = candle_res["candles"]
                    self.assertGreaterEqual(len(candles), 5)
                    self.assertEqual(candle_res["symbol"], code)
                    self.assertEqual(tick_res["symbol"], code)
                    self.assertGreater(tick_res["bid"], 0.0)
                    self.assertGreater(tick_res["ask"], 0.0)

                entries = cache.list_index()
                cached_ids = {e["instrumentId"] for e in entries}
                self.assertEqual(
                    cached_ids,
                    {
                        "okx:spot:BTC/USDT",
                        "okx:futures:BTC-USDT-SWAP",
                        "bybit:spot:BTC/USDT",
                        "bybit:futures:BTC-USDT-SWAP",
                    },
                )
                for entry in entries:
                    self.assertGreaterEqual(entry["barCount"], 5)


if __name__ == "__main__":
    unittest.main()
