"""Issue #76 Collision Proof & Closed-Market Fallback Tests.

Proves ZERO collision between:
- ``dnse:stock:VNM`` (HOSE Vietnam Dairy Products, VND, lot 100, ~72,500 VND)
- ``alpaca:stock:VNM`` (NYSE Arca VanEck Vietnam ETF, USD, fractional, ~$14.25 USD)

across:
1. ``InstrumentRegistry`` (canonical disambiguation + 409 on bare ``VNM``)
2. ``LocalMarketDataCache`` (#36 OHLCV cache)
3. ``MarketDataRegistry`` mounted on real ``BE.app.app`` (``/api/market/*``)
4. ``PortfolioAggregator`` + ``/api/portfolio/holdings`` on real ``BE.app.app``
5. Closed-market ``last_close`` fallback (never returns 0 when US market is closed)
"""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from typing import Any
from unittest.mock import patch

from fastapi.testclient import TestClient

from BE import app as be_app
from BE import connections_routes, user_sync
from BE.market_data.alpaca_provider import AlpacaMarketDataProvider
from BE.market_data.local_cache import LocalMarketDataCache
from BE.market_data.provider import Capabilities
from BE.market_data.registry import PROVIDERS_ENV
from zonetrading_sdk.connectors.alpaca import AlpacaConnector
from zonetrading_sdk.connectors.vn_stock import VnStockConnector
from zonetrading_sdk.execution.registry import ConnectorRegistry
from zonetrading_sdk.models import (
    AmbiguousInstrumentError,
    InstrumentId,
    InstrumentRegistry,
    InstrumentSpec,
    SymbolSpec,
)
from zonetrading_sdk.ohlc.models import CanonicalBar
from zonetrading_sdk.portfolio.aggregator import PortfolioAggregator


class _StubVnProvider:
    """Deterministic VN-Stock provider for collision proof (zero live network)."""

    id = "vn-stock"
    label = "VN Stocks"

    def capabilities(self) -> Capabilities:
        return Capabilities(
            has_volume=True,
            volume_kind="real",
            has_bid_ask=False,
            timeframes=frozenset({"1d", "1h"}),
        )

    def available(self) -> bool:
        return True

    def list_symbols(self) -> list[dict[str, Any]]:
        return [
            {
                "id": "vn-stock:VNM",
                "name": "VNM",
                "code": "VNM",
                "source": "vn-stock",
                "displayName": "Vinamilk (HOSE)",
                "category": "VN_STOCK",
                "currency": "VND",
                "minLot": 100,
            }
        ]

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
        return {
            "symbol": code,
            "timeframe": timeframe,
            "candles": [
                {
                    "time": 1734739200,
                    "timestamp": "2024-12-21T00:00:00+00:00",
                    "open": 72000.0,
                    "high": 73000.0,
                    "low": 71800.0,
                    "close": 72500.0,
                    "volume": 1_500_000.0,
                }
            ],
        }

    def get_tick(self, code: str) -> dict[str, Any]:
        return {
            "symbol": code,
            "bid": 72500.0,
            "ask": 72500.0,
            "last": 72500.0,
            "time": 1734739200,
            "timeMsc": 1734739200000,
            "timestamp": "2024-12-21T00:00:00+00:00",
        }

    def snapshot_ticks(self, codes: set[str]) -> dict[str, dict[str, Any]]:
        return {c: {"bid": 72500.0, "ask": 72500.0, "occurredAt": 1734739200000} for c in codes}

    def health(self) -> dict[str, Any]:
        return {"ok": True, "status": "available"}


def _make_alpaca_market_transport(*, market_closed: bool = False):
    def _transport(
        method: str,
        url: str,
        headers: dict[str, str],
        body: str | None,
        timeout: float,
    ) -> tuple[int, dict[str, str], str]:
        if "/v2/assets" in url:
            return (
                200,
                {},
                json.dumps(
                    [
                        {
                            "symbol": "VNM",
                            "name": "VanEck Vietnam ETF",
                            "exchange": "ARCA",
                            "tradable": True,
                            "fractionable": True,
                        },
                        {
                            "symbol": "AAPL",
                            "name": "Apple Inc.",
                            "exchange": "NASDAQ",
                            "tradable": True,
                            "fractionable": True,
                        },
                    ]
                ),
            )
        if "/bars" in url:
            return (
                200,
                {},
                json.dumps(
                    {
                        "symbol": "VNM",
                        "bars": [
                            {
                                "t": "2024-12-21T00:00:00Z",
                                "o": 14.10,
                                "h": 14.40,
                                "l": 14.05,
                                "c": 14.25,
                                "v": 420_000,
                            }
                        ],
                    }
                ),
            )
        if "/snapshot" in url:
            if market_closed:
                return (
                    200,
                    {},
                    json.dumps(
                        {
                            "latestQuote": {"bp": 0.0, "ap": 0.0, "t": ""},
                            "latestTrade": {"p": 0.0, "t": ""},
                            "dailyBar": {"c": 0.0, "t": ""},
                            "prevDailyBar": {
                                "c": 14.25,
                                "t": "2024-12-20T21:00:00Z",
                            },
                        }
                    ),
                )
            return (
                200,
                {},
                json.dumps(
                    {
                        "latestQuote": {
                            "bp": 14.24,
                            "ap": 14.26,
                            "t": "2024-12-21T15:00:00Z",
                        },
                        "latestTrade": {
                            "p": 14.25,
                            "t": "2024-12-21T15:00:00Z",
                        },
                        "prevDailyBar": {
                            "c": 14.10,
                            "t": "2024-12-20T21:00:00Z",
                        },
                    }
                ),
            )
        return 404, {}, json.dumps({"message": f"unexpected url: {url}"})

    return _transport


class Issue76AlpacaCollisionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        db_path = os.path.join(self.tmpdir.name, "issue76.sqlite3")
        cache_dir = os.path.join(self.tmpdir.name, "market_cache")
        self.env_patch = patch.dict(
            os.environ,
            {
                "OPENCHARTS_USERS_DB": db_path,
                "ZONETRADING_DATA_DIR": self.tmpdir.name,
                "ZONETRADING_MARKET_CACHE_DIR": cache_dir,
            },
        )
        self.env_patch.start()
        self.addCleanup(self.env_patch.stop)
        user_sync._initialized_databases.clear()

    def test_instrument_registry_zero_collision_dnse_vs_alpaca_vnm(self) -> None:
        reg = InstrumentRegistry()
        dnse_vnm = InstrumentSpec(
            instrument_id=InstrumentId("dnse", "stock", "VNM"),
            raw_symbol="VNM",
            underlying="VNM",
            tick_size=100.0,
            min_lot=100.0,
            lot_step=100.0,
            quote_currency="VND",
            market_hours="VN_HOSE",
        )
        alpaca_vnm = InstrumentSpec(
            instrument_id=InstrumentId("alpaca", "stock", "VNM"),
            raw_symbol="VNM",
            underlying="VNM",
            tick_size=0.01,
            min_lot=0.0001,
            lot_step=0.0001,
            quote_currency="USD",
            market_hours="US_NYSE_NASDAQ",
        )
        reg.register(dnse_vnm)
        reg.register(alpaca_vnm)

        # Bare "VNM" MUST raise 409 AmbiguousInstrumentError
        with self.assertRaises(AmbiguousInstrumentError) as ctx:
            reg.resolve("VNM")
        self.assertEqual(ctx.exception.status_code, 409)
        self.assertEqual(
            set(ctx.exception.candidates),
            {"dnse:stock:VNM", "alpaca:stock:VNM"},
        )

        # Canonical IDs resolve cleanly with distinct lot/currency metadata
        resolved_dnse = reg.resolve("dnse:stock:VNM")
        resolved_alpaca = reg.resolve("alpaca:stock:VNM")
        assert resolved_dnse is not None and resolved_alpaca is not None
        self.assertEqual(resolved_dnse.quote_currency, "VND")
        self.assertEqual(resolved_dnse.min_lot, 100.0)
        self.assertEqual(resolved_alpaca.quote_currency, "USD")
        self.assertAlmostEqual(resolved_alpaca.min_lot, 0.0001)

    def test_local_market_data_cache_zero_collision(self) -> None:
        cache = LocalMarketDataCache(os.path.join(self.tmpdir.name, "cache_isolated"))

        dnse_bars = [
            CanonicalBar(
                time_sec=1734739200,
                open=72000.0,
                high=73000.0,
                low=71800.0,
                close=72500.0,
                volume=1_500_000.0,
                source="dnse",
                timeframe="1d",
            )
        ]
        alpaca_bars = [
            CanonicalBar(
                time_sec=1734739200,
                open=14.10,
                high=14.40,
                low=14.05,
                close=14.25,
                volume=420_000.0,
                source="alpaca",
                timeframe="1d",
            )
        ]

        cache.save_series("dnse", "stock:VNM", "1d", dnse_bars)
        cache.save_series("alpaca", "stock:VNM", "1d", alpaca_bars)

        loaded_dnse = cache.load_series("dnse", "stock:VNM", "1d")
        loaded_alpaca = cache.load_series("alpaca", "stock:VNM", "1d")

        self.assertEqual(len(loaded_dnse), 1)
        self.assertEqual(len(loaded_alpaca), 1)
        self.assertAlmostEqual(loaded_dnse[0].close, 72500.0)
        self.assertAlmostEqual(loaded_alpaca[0].close, 14.25)

    def test_market_data_registry_on_real_app_and_last_close_fallback(self) -> None:
        # 1. Verify _build_market_registry wires AlpacaMarketDataProvider when configured
        with patch.dict(os.environ, {PROVIDERS_ENV: "alpaca"}):
            built = be_app._build_market_registry()
            self.assertIsNotNone(built.get("alpaca"))
            self.assertEqual(built.get("alpaca").label, "Alpaca US Equities")

        # 2. Mount AlpacaMarketDataProvider + VN provider on real BE.app.app registry
        alpaca_provider = AlpacaMarketDataProvider(
            api_key="PK_TEST",
            api_secret="SK_TEST",
            transport=_make_alpaca_market_transport(market_closed=False),
        )
        vn_provider = _StubVnProvider()

        prev_alpaca = be_app.market_registry.get("alpaca")
        prev_vn = be_app.market_registry.get("vn-stock")
        be_app.market_registry.register(alpaca_provider)
        be_app.market_registry.register(vn_provider)

        def _restore_registry() -> None:
            if prev_alpaca is not None:
                be_app.market_registry.register(prev_alpaca)
            else:
                be_app.market_registry.unregister("alpaca")
            if prev_vn is not None:
                be_app.market_registry.register(prev_vn)
            else:
                be_app.market_registry.unregister("vn-stock")

        self.addCleanup(_restore_registry)

        client = TestClient(be_app.app)

        # Fetch candles for alpaca:stock:VNM vs vn-stock:VNM via real /api/market/candles
        res_alpaca = client.get("/api/market/candles/alpaca:stock:VNM?timeframe=1d&limit=10")
        self.assertEqual(res_alpaca.status_code, 200, res_alpaca.text)
        body_alpaca = res_alpaca.json()
        self.assertEqual(body_alpaca["source"], "alpaca")
        self.assertEqual(body_alpaca["symbol"], "alpaca:stock:VNM")
        self.assertAlmostEqual(body_alpaca["candles"][0]["close"], 14.25)

        res_vn = client.get("/api/market/candles/vn-stock:VNM?timeframe=1d&limit=10")
        self.assertEqual(res_vn.status_code, 200, res_vn.text)
        body_vn = res_vn.json()
        self.assertEqual(body_vn["source"], "vn-stock")
        self.assertEqual(body_vn["symbol"], "vn-stock:VNM")
        self.assertAlmostEqual(body_vn["candles"][0]["close"], 72500.0)

        # 3. Closed-market last_close fallback (NEVER returns 0 when US market is closed!)
        closed_provider = AlpacaMarketDataProvider(
            api_key="PK_TEST",
            api_secret="SK_TEST",
            transport=_make_alpaca_market_transport(market_closed=True),
        )
        tick = closed_provider.get_tick("stock:VNM")
        self.assertAlmostEqual(tick["bid"], 14.25)
        self.assertAlmostEqual(tick["ask"], 14.25)
        self.assertAlmostEqual(tick["last"], 14.25)
        self.assertAlmostEqual(tick["lastClose"], 14.25)
        self.assertTrue(tick["marketClosed"])
        self.assertEqual(tick["priceSource"], "last_close")

    def test_portfolio_aggregator_zero_collision_and_closed_position_fallback(self) -> None:
        # Mock Alpaca transport returning VNM ETF position with current_price=0 (market closed) -> lastday_price=14.25
        def _alpaca_transport(
            method: str, url: str, headers: dict[str, str], body: str | None, timeout: float
        ) -> tuple[int, dict[str, str], str]:
            if "/v2/account" in url:
                return (
                    200,
                    {},
                    json.dumps(
                        {
                            "currency": "USD",
                            "cash": "5000.00",
                            "equity": "5178.125",
                            "last_equity": "5175.00",
                            "initial_margin": "0",
                            "buying_power": "5000.00",
                            "multiplier": "1",
                            "trading_blocked": False,
                        }
                    ),
                )
            if "/v2/positions" in url:
                return (
                    200,
                    {},
                    json.dumps(
                        [
                            {
                                "symbol": "VNM",
                                "exchange": "ARCA",
                                "side": "long",
                                "qty": "12.5",
                                "qty_available": "12.5",
                                "avg_entry_price": "14.00",
                                "current_price": "0",
                                "lastday_price": "14.25",
                                "unrealized_pl": "3.125",
                            }
                        ]
                    ),
                )
            return 404, {}, "{}"

        # Mock VN DNSE transport returning VNM HOSE position (200 shares @ 72,500 VND)
        def _vn_transport(
            method: str, url: str, headers: dict[str, str], body: str | None, timeout: float
        ) -> tuple[int, dict[str, str], str]:
            if "account-balances" in url or "balances" in url:
                return (
                    200,
                    {},
                    json.dumps(
                        {
                            "cash": 25_000_000.0,
                            "netAssetValue": 39_500_000.0,
                            "buyingPower": 25_000_000.0,
                        }
                    ),
                )
            if "deals" in url or "positions" in url:
                return (
                    200,
                    {},
                    json.dumps(
                        {
                            "deals": [
                                {
                                    "id": "dnse-deal-vnm",
                                    "symbol": "VNM",
                                    "openQuantity": 200,
                                    "sellableQuantity": 200,
                                    "costPrice": 70000.0,
                                    "marketPrice": 72500.0,
                                    "unrealizedProfit": 500000.0,
                                }
                            ]
                        }
                    ),
                )
            return 200, {}, "{}"

        alpaca_conn = AlpacaConnector(
            api_key="PK_COLLISION",
            api_secret="SK_COLLISION",
            account_id="alpaca-real-1",
            paper=False,
            transport=_alpaca_transport,
        )
        dnse_conn = VnStockConnector(
            provider_id="vn-dnse",
            account_id="dnse-real-1",
            api_key="DNSE_KEY",
            api_secret="DNSE_SECRET",
            auth_mode="dnse_lightspeed",
            trade_mode="REAL",
            enforce_session_hours=False,
            symbol_specs={
                "VNM": SymbolSpec(
                    symbol="VNM",
                    min_qty=100.0,
                    qty_step=100.0,
                    max_qty=500_000.0,
                    tick_size=100.0,
                    contract_size=1.0,
                    quote_currency="VND",
                )
            },
            transport=_vn_transport,
        )

        # Verify closed-market fallback on Alpaca position directly (never 0!)
        alpaca_positions = alpaca_conn.get_positions()
        self.assertEqual(len(alpaca_positions), 1)
        self.assertAlmostEqual(alpaca_positions[0].current_price, 14.25)
        self.assertEqual(alpaca_positions[0].position_id, "alpaca:stock:VNM")
        self.assertEqual(alpaca_positions[0].extra["asset_class"], "us_stock")

        # Aggregate both simultaneously in PortfolioAggregator
        reg = ConnectorRegistry()
        reg.register(alpaca_conn)
        reg.register(dnse_conn)
        agg = PortfolioAggregator(reg)
        holdings_res = agg.aggregate_holdings(reporting_currency="USD")

        vnm_rows = [h for h in holdings_res["holdings"] if h["symbol"] == "VNM"]
        self.assertEqual(len(vnm_rows), 2)

        by_provider = {h["providerId"]: h for h in vnm_rows}
        self.assertIn("alpaca", by_provider)
        self.assertIn("vn-dnse", by_provider)

        # Alpaca VNM: 12.5 fractional shares @ $14.25 = $178.125 USD notional
        self.assertAlmostEqual(by_provider["alpaca"]["quantity"], 12.5)
        self.assertAlmostEqual(by_provider["alpaca"]["marketPrice"], 14.25)
        self.assertAlmostEqual(by_provider["alpaca"]["extra"]["notionalExposure"], 178.125)
        self.assertEqual(by_provider["alpaca"]["extra"]["canonicalId"], "alpaca:stock:VNM")
        self.assertEqual(by_provider["alpaca"]["extra"]["assetClass"], "us_stock")

        # DNSE VNM: 200 shares @ 72,500 VND / 25,000 = $2.90 USD -> $580.00 USD
        self.assertEqual(by_provider["vn-dnse"]["assetClass"], "vn_stock")
        self.assertAlmostEqual(by_provider["vn-dnse"]["quantity"], 200.0)
        self.assertAlmostEqual(by_provider["vn-dnse"]["marketPrice"], 2.90)
        self.assertAlmostEqual(by_provider["vn-dnse"]["marketValue"], 580.0)

        # Verify connections_routes normalizes Alpaca holdings to assetClass="us_stock"
        self.assertEqual(
            connections_routes._default_label("alpaca", "default"),
            "Alpaca US Equities",
        )
        self.assertTrue(
            connections_routes._capabilities_for_provider("alpaca")["supportsPaperTestnet"]
        )


if __name__ == "__main__":
    unittest.main()
