"""Issue #37 unit & integration tests + benchmarks:
- BinanceConnector Spot mark-to-market pricing (stablecoins=1.0, dust/delisted=0.0, free+locked equity)
- PortfolioAggregator holdings & 3D allocation (VN-stock VND normalization + T+2.5 locked_qty,
  closed-market lastClose fallback, Futures/MT5 leveraged notional isolated from Net Worth,
  strict REAL vs DEMO/PAPER separation, fault isolation into degradedAccounts)
- GET /api/portfolio/holdings & GET /api/portfolio/allocation (0 NaN/Inf, SDK=0 fallback, latency < 50ms)
"""

from __future__ import annotations

import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from typing import Any
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE import connections_routes
from zonetrading_sdk.capabilities import (
    BINANCE_FUTURES_CAPABILITIES,
    MT5_CAPABILITIES,
    VN_STOCK_CAPABILITIES,
)
from zonetrading_sdk.connectors.binance import BinanceConnector
from zonetrading_sdk.execution.registry import ConnectorRegistry
from zonetrading_sdk.models import AccountSnapshot, CanonicalPosition
from zonetrading_sdk.portfolio.aggregator import PortfolioAggregator


class _StaticConnector:
    def __init__(
        self,
        *,
        provider_id: str,
        account_id: str,
        label: str,
        capabilities: Any,
        snapshot: AccountSnapshot,
        positions: list[CanonicalPosition],
        should_fail: bool = False,
    ) -> None:
        self.provider_id = provider_id
        self.account_id = account_id
        self.label = label
        self.capabilities = capabilities
        self._snapshot = snapshot
        self._positions = positions
        self._should_fail = should_fail

    def get_account_snapshot(self) -> AccountSnapshot:
        if self._should_fail:
            raise RuntimeError("broker_timeout_simulated")
        return self._snapshot

    def get_positions(self) -> list[CanonicalPosition]:
        if self._should_fail:
            raise RuntimeError("broker_timeout_simulated")
        return list(self._positions)


class Issue37PortfolioHoldingsTests(unittest.TestCase):
    def test_binance_spot_mark_to_market_stablecoins_and_dust(self) -> None:
        calls: list[tuple[str, str]] = []

        def mock_transport(
            method: str,
            url: str,
            headers: dict[str, str],
            body: bytes | None = None,
            timeout: float = 10.0,
        ) -> tuple[int, dict[str, str], str]:
            calls.append((method, url))
            if "/api/v3/account" in url:
                return 200, {}, json.dumps(
                    {
                        "canTrade": True,
                        "updateTime": 1735000000000,
                        "balances": [
                            {"asset": "USDT", "free": "1000.0", "locked": "250.0"},
                            {"asset": "USDC", "free": "500.0", "locked": "0.0"},
                            {"asset": "FDUSD", "free": "250.0", "locked": "0.0"},
                            {"asset": "BTC", "free": "0.5", "locked": "0.1"},
                            {"asset": "ETH", "free": "2.0", "locked": "0.0"},
                            {"asset": "LDDELIST", "free": "123.45", "locked": "0.0"},
                        ],
                    }
                )
            if "/api/v3/ticker/price" in url:
                return 200, {}, json.dumps(
                    [
                        {"symbol": "BTCUSDT", "price": "90000.0"},
                        {"symbol": "ETHUSDT", "price": "3000.0"},
                    ]
                )
            if "/api/v3/ticker/24hr" in url:
                return 200, {}, json.dumps(
                    [
                        {"symbol": "BTCUSDT", "priceChangePercent": "2.50"},
                        {"symbol": "ETHUSDT", "priceChangePercent": "-1.20"},
                    ]
                )
            return 404, {}, "{}"

        conn = BinanceConnector(
            account_id="spot-main",
            api_key="test-key",
            api_secret="test-secret",
            market="spot",
            testnet=False,
            transport=mock_transport,
        )

        snap = conn.get_account_snapshot()
        # Expected equity = (1000+250 USDT + 500 USDC + 250 FDUSD) + 0.6*90000 BTC + 2*3000 ETH + 0 dust
        expected_stable = 2000.0
        expected_equity = 2000.0 + 54000.0 + 6000.0
        self.assertAlmostEqual(snap.balance, expected_stable, places=6)
        self.assertAlmostEqual(snap.equity, expected_equity, places=6)

        positions = conn.get_positions()
        by_sym = {p.symbol: p for p in positions}
        self.assertIn("BTCUSDT", by_sym)
        self.assertIn("ETHUSDT", by_sym)
        self.assertIn("LDDELISTUSDT", by_sym)
        self.assertAlmostEqual(by_sym["BTCUSDT"].current_price, 90000.0, places=6)
        self.assertAlmostEqual(by_sym["BTCUSDT"].extra["freeQty"], 0.5, places=6)
        self.assertAlmostEqual(by_sym["BTCUSDT"].extra["lockedQty"], 0.1, places=6)
        self.assertAlmostEqual(by_sym["BTCUSDT"].extra["change24hPct"], 2.5, places=6)
        # Dust/delisted coin safely falls back to 0.0 without failing
        self.assertEqual(by_sym["LDDELISTUSDT"].current_price, 0.0)
        # Stablecoins never queried as USDTUSDT / USDCUSDT
        self.assertFalse(any("USDTUSDT" in url or "USDCUSDT" in url for _, url in calls))

    def test_aggregator_vn_stock_closed_market_futures_notional_and_api_benchmark(self) -> None:
        reg = ConnectorRegistry()

        # 1. Crypto Spot (REAL)
        reg.register(
            _StaticConnector(
                provider_id="binance_spot",
                account_id="spot-1",
                label="Binance Spot",
                capabilities=BINANCE_FUTURES_CAPABILITIES,
                snapshot=AccountSnapshot(
                    provider_id="binance_spot",
                    account_id="spot-1",
                    trade_mode="REAL",
                    currency="USDT",
                    balance=1000.0,
                    equity=10000.0,
                    margin=0.0,
                    free_margin=1000.0,
                    unrealized_pnl=0.0,
                ),
                positions=[
                    CanonicalPosition(
                        position_id="BTCUSDT:SPOT",
                        symbol="BTCUSDT",
                        side="LONG",
                        quantity=0.1,
                        entry_price=85000.0,
                        current_price=90000.0,
                        stop_loss=None,
                        take_profit=None,
                        unrealized_pnl=500.0,
                        extra={"freeQty": 0.08, "lockedQty": 0.02, "change24hPct": 1.8},
                    )
                ],
            )
        )

        # 2. Crypto Futures (REAL, 10x leverage -> notional 50k must NOT inflate equity 5k)
        reg.register(
            _StaticConnector(
                provider_id="binance_futures",
                account_id="fut-1",
                label="Binance Futures",
                capabilities=BINANCE_FUTURES_CAPABILITIES,
                snapshot=AccountSnapshot(
                    provider_id="binance_futures",
                    account_id="fut-1",
                    trade_mode="REAL",
                    currency="USDT",
                    balance=4500.0,
                    equity=5000.0,
                    margin=5000.0,
                    free_margin=0.0,
                    unrealized_pnl=500.0,
                    leverage=10,
                ),
                positions=[
                    CanonicalPosition(
                        position_id="ETHUSDT:LONG",
                        symbol="ETHUSDT",
                        side="LONG",
                        quantity=20.0,
                        entry_price=2475.0,
                        current_price=2500.0,
                        stop_loss=None,
                        take_profit=None,
                        unrealized_pnl=500.0,
                        extra={
                            "leverage": 10,
                            "marginMode": "cross",
                            "liquidationPrice": 2250.0,
                            "fundingAccumulated": -12.5,
                        },
                    )
                ],
            )
        )

        # 3. VN-Stock (REAL, market closed current_price=0.0, refPrice=95.5 thousand VND -> 95_500 VND)
        reg.register(
            _StaticConnector(
                provider_id="dnse",
                account_id="dnse-01",
                label="DNSE VN-Stock",
                capabilities=VN_STOCK_CAPABILITIES,
                snapshot=AccountSnapshot(
                    provider_id="dnse",
                    account_id="dnse-01",
                    trade_mode="REAL",
                    currency="VND",
                    balance=50_000_000.0,
                    equity=145_500_000.0,
                    margin=0.0,
                    free_margin=50_000_000.0,
                    unrealized_pnl=5_500_000.0,
                ),
                positions=[
                    CanonicalPosition(
                        position_id="FPT:VN",
                        symbol="VN:FPT",
                        side="LONG",
                        quantity=1000.0,
                        entry_price=90.0,  # 90 thousand VND -> normalized to 90,000 VND
                        current_price=0.0,  # Closed market -> falls back to refPrice
                        stop_loss=None,
                        take_profit=None,
                        unrealized_pnl=5_500_000.0,
                        extra={
                            "sellableQty": 700.0,
                            "tPlusPending": 300.0,
                            "refPrice": 95.5,  # 95.5 thousand -> 95,500 VND
                            "ceilingPrice": 102.1,
                            "floorPrice": 88.9,
                            "sector": "Technology",
                        },
                    )
                ],
            )
        )

        # 4. MT5 Forex/CFD (DEMO — must stay strictly in VIRTUAL bucket)
        reg.register(
            _StaticConnector(
                provider_id="mt5",
                account_id="mt5-demo",
                label="MT5 Demo",
                capabilities=MT5_CAPABILITIES,
                snapshot=AccountSnapshot(
                    provider_id="mt5",
                    account_id="mt5-demo",
                    trade_mode="DEMO",
                    currency="USD",
                    balance=10000.0,
                    equity=10250.0,
                    margin=500.0,
                    free_margin=9750.0,
                    unrealized_pnl=250.0,
                    leverage=100,
                ),
                positions=[
                    CanonicalPosition(
                        position_id="ticket_9901",
                        symbol="XAUUSD",
                        side="LONG",
                        quantity=0.1,
                        entry_price=2640.0,
                        current_price=2665.0,
                        stop_loss=2620.0,
                        take_profit=2700.0,
                        unrealized_pnl=250.0,
                        commission=-1.5,
                        swap=-0.8,
                    )
                ],
            )
        )

        # 5. Degraded broker (fault isolation)
        reg.register(
            _StaticConnector(
                provider_id="ssi",
                account_id="ssi-broken",
                label="SSI Down",
                capabilities=VN_STOCK_CAPABILITIES,
                snapshot=AccountSnapshot(
                    provider_id="ssi",
                    account_id="ssi-broken",
                    trade_mode="REAL",
                    currency="VND",
                    balance=0.0,
                    equity=0.0,
                    margin=0.0,
                    free_margin=0.0,
                    unrealized_pnl=0.0,
                ),
                positions=[],
                should_fail=True,
            )
        )

        app = FastAPI()
        app.include_router(connections_routes.router)
        app.dependency_overrides[connections_routes.get_registry_builder] = lambda: (
            lambda owner_id, vault: reg
        )

        with patch("BE.connections_routes._require_human", return_value=(None, "user-37")):
            with TestClient(app) as client:
                t0 = time.perf_counter()
                r_hold = client.get("/api/portfolio/holdings?currency=USD")
                r_alloc = client.get("/api/portfolio/allocation?currency=USD")
                elapsed_ms = (time.perf_counter() - t0) * 1000.0

                self.assertEqual(r_hold.status_code, 200)
                self.assertEqual(r_alloc.status_code, 200)
                self.assertLess(elapsed_ms, 50.0, f"Portfolio API took {elapsed_ms:.2f}ms")

                hold_data = r_hold.json()
                alloc_data = r_alloc.json()

                # Strict finite JSON check (0 NaN / Inf)
                json.dumps(hold_data, allow_nan=False)
                json.dumps(alloc_data, allow_nan=False)

                # Fault isolation
                self.assertEqual(len(hold_data["degradedAccounts"]), 1)
                self.assertEqual(hold_data["degradedAccounts"][0]["providerId"], "ssi")

                # REAL equity = 10000 (Spot) + 5000 (Futures) + 145.5M/25000 (5820 VN) = 20820 USD
                # Futures 50k notional MUST NOT inflate realTotalEquity!
                self.assertAlmostEqual(hold_data["realTotalEquity"], 20820.0, places=2)
                self.assertGreater(hold_data["realTotalExposure"], 60000.0)
                # DEMO MT5 stays in virtualTotalEquity
                self.assertAlmostEqual(hold_data["virtualTotalEquity"], 10250.0, places=2)

                # Check VN-Stock closed-market fallback + VND normalization + T+2.5 split
                vn_rows = [h for h in hold_data["holdings"] if h["assetClass"] == "vn_stock"]
                self.assertEqual(len(vn_rows), 1)
                fpt = vn_rows[0]
                self.assertAlmostEqual(fpt["freeQty"], 700.0)
                self.assertAlmostEqual(fpt["lockedQty"], 300.0)
                # 95_500 VND / 25_000 = 3.82 USD
                self.assertAlmostEqual(fpt["marketPrice"], 95500.0 / 25000.0, places=4)
                self.assertAlmostEqual(fpt["extra"]["refPrice"], 95500.0, places=2)

                # Check Futures extra fields
                fut_rows = [h for h in hold_data["holdings"] if h["assetClass"] == "crypto_futures"]
                self.assertEqual(len(fut_rows), 1)
                self.assertEqual(fut_rows[0]["extra"]["leverage"], 10.0)
                self.assertEqual(fut_rows[0]["extra"]["liquidationPrice"], 2250.0)

                # Check 3D Allocation dimensions
                self.assertTrue(len(alloc_data["byAssetClass"]) >= 3)
                self.assertTrue(len(alloc_data["byProvider"]) >= 3)
                self.assertTrue(len(alloc_data["byUnderlying"]) >= 3)

                # Check ZONETRADING_SDK_ENABLED=0 fallback
                with patch.dict(os.environ, {"ZONETRADING_SDK_ENABLED": "0"}):
                    r_fb = client.get("/api/portfolio/holdings?currency=USD")
                    self.assertEqual(r_fb.status_code, 200)
                    self.assertTrue(r_fb.json()["fallbackMode"])


if __name__ == "__main__":
    unittest.main()
