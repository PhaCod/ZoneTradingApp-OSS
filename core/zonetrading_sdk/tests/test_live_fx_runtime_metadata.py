"""Unit tests for the 4 live/dynamic metadata upgrades:
1. LiveFxRateProvider (TTL cache, registry + fetcher + offline fallback, fxSource/fxUpdatedAt metadata).
2. AlgoRuntime cpuLimitSec defaults to None for 24/7 PAPER_FORWARD / LIVE_CONTROLLED.
3. BinanceConnector & CcxtConnector refuse blind qty_step=0.001 fallback on live (REAL) orders.
4. symbology.py broker margin overrides with strict finite/bounds validation.
"""

from __future__ import annotations

import json
import math
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from BE import connections_routes
from BE.algo_runtime import DeploymentConfig
from BE.algo_runtime.routes import StartDeploymentBody
from BE.algo_runtime.worker import IsolatedStrategyWorker
from zonetrading_sdk.connectors.binance import BinanceConnector
from zonetrading_sdk.connectors.ccxt_connector import CcxtConnector
from zonetrading_sdk.errors import InvalidQuantityError
from zonetrading_sdk.models import OrderRequest
from zonetrading_sdk.portfolio.aggregator import (
    LiveFxRateProvider,
    _USD_RATES,
    fx_provider_metadata,
)
from zonetrading_sdk.symbology import (
    BUILTIN_DERIVATIVE_ROOTS,
    apply_broker_margin_override,
)


class _FakeClock:
    def __init__(self, start: float = 1_700_000_000.0) -> None:
        self.now = start

    def __call__(self) -> float:
        return self.now


class _FakeRegistry:
    def __init__(self, ticks: dict[str, dict[str, float]]) -> None:
        self._ticks = ticks

    def get_tick(self, symbol: str) -> dict[str, float] | None:
        return self._ticks.get(symbol)


class TestLiveFxRateProvider(unittest.TestCase):
    def test_ttl_cache_live_fetcher_and_metadata(self) -> None:
        clock = _FakeClock()
        calls = 0

        def fake_fetcher() -> dict[str, float]:
            nonlocal calls
            calls += 1
            return {
                "EUR": 1.12,
                "GBP": 1.31,
                "AUD": 0.67,
                "CAD": 0.74,
                "CHF": 1.15,
                "JPY": 1.0 / 145.0,
                "VND": 1.0 / 25_500.0,
            }

        provider = LiveFxRateProvider(
            ttl_sec=60.0,
            fetcher=fake_fetcher,
            clock=clock,
            enable_network=False,
        )
        self.assertAlmostEqual(provider("EUR", "USD"), 1.12, places=6)
        self.assertAlmostEqual(provider("USD", "VND"), 25_500.0, places=3)
        self.assertEqual(calls, 1)
        meta = fx_provider_metadata(provider)
        self.assertEqual(meta["fxSource"], "live")
        self.assertEqual(meta["fxUpdatedAt"], int(1_700_000_000.0 * 1000))

        # Inside TTL -> cache hit, no extra fetch
        clock.now += 30.0
        self.assertAlmostEqual(provider("GBP", "USD"), 1.31, places=6)
        self.assertEqual(calls, 1)

        # Past TTL -> refreshes
        clock.now += 40.0
        self.assertAlmostEqual(provider("JPY", "USD"), 1.0 / 145.0, places=8)
        self.assertEqual(calls, 2)

    def test_registry_takes_precedence_and_offline_falls_back(self) -> None:
        clock = _FakeClock()
        reg = _FakeRegistry(
            {
                "EURUSDT": {"mid": 1.11},
                "USDVND": {"last": 25_400.0},
            }
        )
        provider = LiveFxRateProvider(
            ttl_sec=60.0,
            market_registry=reg,
            clock=clock,
            enable_network=False,
        )
        self.assertAlmostEqual(provider("EUR", "USD"), 1.11, places=6)
        self.assertAlmostEqual(provider("USD", "VND"), 25_400.0, places=3)
        self.assertEqual(provider.fx_source, "live")

        # Offline provider with failing fetcher falls back to _USD_RATES
        def boom() -> dict[str, float]:
            raise ConnectionError("offline")

        offline = LiveFxRateProvider(
            ttl_sec=60.0,
            fetcher=boom,
            clock=clock,
            enable_network=False,
        )
        self.assertAlmostEqual(offline("EUR", "USD"), _USD_RATES["EUR"], places=6)
        self.assertAlmostEqual(offline("USD", "VND"), 1.0 / _USD_RATES["VND"], places=3)
        self.assertEqual(offline.fx_source, "fallback")
        self.assertIsNotNone(offline.fx_updated_at)

    def test_connections_routes_returns_live_fx_provider_instance(self) -> None:
        p = connections_routes.get_fx_rate_provider()
        self.assertIsInstance(p, LiveFxRateProvider)


class TestAlgoRuntimeCpuLimitDefault(unittest.TestCase):
    def test_default_cpu_limit_is_none_for_24_7_deployments(self) -> None:
        body = StartDeploymentBody(mode="PAPER_FORWARD", accountKey="paper:default")
        self.assertIsNone(body.cpuLimitSec)

        body_live = StartDeploymentBody(mode="LIVE_CONTROLLED", accountKey="binance:main")
        self.assertIsNone(body_live.cpuLimitSec)

        cfg = DeploymentConfig(
            owner_id="u1",
            mode="LIVE_CONTROLLED",
            account_key="binance:main",
        )
        self.assertIsNone(cfg.cpu_limit_sec)

        worker = IsolatedStrategyWorker("signal_passthrough")
        self.assertIsNone(worker.cpu_limit_sec)

        # Explicit positive limit still accepted
        capped = StartDeploymentBody(
            mode="BACKTEST", accountKey="paper:default", cpuLimitSec=45
        )
        self.assertEqual(capped.cpuLimitSec, 45)


class TestLiveQtyStepMetadataGuard(unittest.TestCase):
    def test_binance_live_refuses_blind_fallback_when_lot_size_missing(self) -> None:
        def fake_transport(method: str, url: str, headers: dict, timeout: float):
            if "exchangeInfo" in url:
                return (
                    200,
                    {},
                    json.dumps(
                        {
                            "symbols": [
                                {"symbol": "BTCUSDT", "quoteAsset": "USDT", "filters": []}
                            ]
                        }
                    ),
                )
            raise AssertionError(f"Order endpoint must not be called without LOT_SIZE: {url}")

        conn = BinanceConnector(
            api_key="k",
            api_secret="s",
            market="spot",
            testnet=False,
            transport=fake_transport,
        )
        with self.assertRaises(InvalidQuantityError):
            conn.place_order(
                OrderRequest(
                    client_order_id="live-btc-1",
                    symbol="BTCUSDT",
                    side="BUY",
                    order_type="MARKET",
                    quantity=0.01,
                    expected_trade_mode="REAL",
                )
            )

    def test_binance_live_fetches_exchange_info_and_caches_real_step(self) -> None:
        calls: list[str] = []

        def fake_transport(method: str, url: str, headers: dict, timeout: float):
            calls.append(url)
            if "exchangeInfo" in url:
                return (
                    200,
                    {},
                    json.dumps(
                        {
                            "symbols": [
                                {
                                    "symbol": "BTCUSDT",
                                    "quoteAsset": "USDT",
                                    "filters": [
                                        {
                                            "filterType": "LOT_SIZE",
                                            "minQty": "0.00010",
                                            "stepSize": "0.00010",
                                            "maxQty": "100.0",
                                        }
                                    ],
                                }
                            ]
                        }
                    ),
                )
            return (
                200,
                {},
                json.dumps(
                    {
                        "orderId": 42,
                        "clientOrderId": "live-btc-2",
                        "symbol": "BTCUSDT",
                        "status": "FILLED",
                        "executedQty": "0.01",
                        "avgPrice": "90000.0",
                    }
                ),
            )

        conn = BinanceConnector(
            api_key="k",
            api_secret="s",
            market="spot",
            testnet=False,
            transport=fake_transport,
        )
        receipt = conn.place_order(
            OrderRequest(
                client_order_id="live-btc-2",
                symbol="BTCUSDT",
                side="BUY",
                order_type="MARKET",
                quantity=0.01,
                expected_trade_mode="REAL",
            )
        )
        self.assertEqual(receipt.status, "FILLED")
        self.assertTrue(any("exchangeInfo" in u for u in calls))
        self.assertAlmostEqual(conn.get_symbol_spec("BTCUSDT").qty_step, 0.0001, places=8)

    def test_ccxt_live_refuses_blind_fallback_when_market_metadata_missing(self) -> None:
        class _FakeCcxtClient:
            markets = {}

            def load_markets(self):
                return {"BTC/USDT": {"symbol": "BTC/USDT", "quote": "USDT", "precision": {}, "limits": {}}}

            def create_order(self, *args, **kwargs):
                raise AssertionError("create_order must not be called without valid amount precision/min")

        conn = CcxtConnector(
            exchange_id="okx",
            api_key="k",
            api_secret="s",
            passphrase="p",
            market="spot",
            testnet=False,
            client_factory=lambda *a, **kw: _FakeCcxtClient(),
        )
        with self.assertRaises(InvalidQuantityError):
            conn.place_order(
                OrderRequest(
                    client_order_id="ccxt-live-1",
                    symbol="BTC-USDT",
                    side="BUY",
                    order_type="MARKET",
                    quantity=0.01,
                    expected_trade_mode="REAL",
                )
            )


class TestSymbologyBrokerMarginOverride(unittest.TestCase):
    def test_build_spec_and_helper_override_margins(self) -> None:
        base_spec = BUILTIN_DERIVATIVE_ROOTS["GC"].build_spec(2026, 12)
        self.assertEqual(base_spec.initial_margin, 11_000.0)
        self.assertEqual(base_spec.maintenance_margin, 10_000.0)

        live_spec = BUILTIN_DERIVATIVE_ROOTS["GC"].build_spec(
            2026,
            12,
            initial_margin_override=12_500.0,
            maintenance_margin_override=11_250.0,
        )
        self.assertEqual(live_spec.initial_margin, 12_500.0)
        self.assertEqual(live_spec.maintenance_margin, 11_250.0)

        updated = apply_broker_margin_override(
            base_spec, initial_margin=15_000.0, maintenance_margin=13_500.0
        )
        self.assertEqual(updated.initial_margin, 15_000.0)
        self.assertEqual(updated.maintenance_margin, 13_500.0)

        # Invalid overrides rejected
        for im, mm in [(10_000.0, 12_000.0), (0.0, 0.0), (math.nan, 1_000.0)]:
            with self.assertRaises(ValueError):
                apply_broker_margin_override(
                    base_spec, initial_margin=im, maintenance_margin=mm
                )


if __name__ == "__main__":
    unittest.main()
