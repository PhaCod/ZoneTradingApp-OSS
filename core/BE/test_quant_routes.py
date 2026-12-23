"""Integration tests for BE.quant_routes (/api/quant/*) and SDK exports.

Runs against FastAPI TestClient + AccessControlMiddleware + isolated temporary
SQLite workspace DB. Never imports or touches live MT5 or live brokers.
"""

from __future__ import annotations

import json
import math
import os
import sys
import tempfile
import unittest
from typing import Any
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE import (
    access_control,
    agent_proposals,
    agent_routes,
    quant_routes,
    runtime_config,
    user_access,
)
from BE.user_sync import router as auth_router

PASSWORD = "quant-suite-password-99"


def _build_test_app() -> FastAPI:
    app = FastAPI()
    app.include_router(auth_router)
    app.include_router(agent_routes.router)
    app.include_router(quant_routes.router)
    access_control.install_access_control(app)
    return app


def _make_trending_bars(count: int = 80, start_price: float = 100.0, step: float = 0.6) -> list[dict[str, Any]]:
    bars: list[dict[str, Any]] = []
    base_ts = 1_700_000_000
    price = start_price
    for i in range(count):
        open_p = price
        close_p = round(price + step + (0.15 if i % 2 == 0 else -0.05), 4)
        high_p = round(max(open_p, close_p) + 0.5, 4)
        low_p = round(min(open_p, close_p) - 0.4, 4)
        bars.append(
            {
                "time_sec": base_ts + i * 86400,
                "open": open_p,
                "high": high_p,
                "low": low_p,
                "close": close_p,
                "volume": 50_000.0 + i * 250.0,
            }
        )
        price = close_p
    return bars


class QuantRoutesIntegrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        env = {
            "OPENCHARTS_USERS_DB": os.path.join(self.directory.name, "users.sqlite3"),
        }
        patcher = patch.dict(os.environ, env)
        patcher.start()
        self.addCleanup(patcher.stop)
        runtime_config.reset_access_policy_cache()
        user_access.invalidate_cache()
        self.addCleanup(runtime_config.reset_access_policy_cache)

        self.app = _build_test_app()
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)

        self.user = user_access.create_user(
            "quant-owner@example.test",
            PASSWORD,
            display_name="Quant Researcher",
            trade_instances=("default",),
        )
        self.human_jwt = self._login_jwt("quant-owner@example.test")

    def _login_jwt(self, email: str) -> str:
        resp = self.client.post(
            "/api/auth/login", json={"email": email, "password": PASSWORD}
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()["accessToken"]

    def _auth_header(self, token: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {token}"}

    def _mint_pat(self, scopes: list[str], name: str = "Quant Agent") -> str:
        resp = self.client.post(
            "/api/agent/tokens",
            headers=self._auth_header(self.human_jwt),
            json={"name": name, "scopes": scopes, "expiresInDays": 30},
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()["token"]

    # --- Safety & Auth Tests --------------------------------------------------

    def test_unauthenticated_requests_return_401(self) -> None:
        r1 = self.client.post("/api/quant/benchmark-risk", json={})
        r2 = self.client.post(
            "/api/quant/rebalance/plan",
            json={"totalEquity": 10000.0, "targetWeights": {"AAPL": 1.0}},
        )
        r3 = self.client.post("/api/quant/screen", json={"snapshots": []})
        self.assertEqual(r1.status_code, 401)
        self.assertEqual(r2.status_code, 401)
        self.assertEqual(r3.status_code, 401)

    def test_agent_missing_scope_returns_403(self) -> None:
        pat = self._mint_pat(["write:workspace"], name="Wrong Scope Agent")
        headers = self._auth_header(pat)

        r1 = self.client.post("/api/quant/benchmark-risk", headers=headers, json={})
        r2 = self.client.post(
            "/api/quant/rebalance/plan",
            headers=headers,
            json={"totalEquity": 10000.0, "targetWeights": {"AAPL": 1.0}},
        )
        r3 = self.client.post("/api/quant/screen", headers=headers, json={"snapshots": []})

        self.assertEqual(r1.status_code, 403)
        self.assertEqual(r2.status_code, 403)
        self.assertEqual(r3.status_code, 403)

    # --- /api/quant/benchmark-risk Tests --------------------------------------

    def test_benchmark_risk_with_human_jwt_and_agent_scopes(self) -> None:
        strat_returns = [0.012, -0.004, 0.018, 0.005, -0.009, 0.014, 0.007, -0.002, 0.011, 0.006]
        bench_returns = [0.008, -0.005, 0.012, 0.004, -0.010, 0.009, 0.005, -0.003, 0.007, 0.004]
        return_series = {
            "BTC": [0.02, -0.01, 0.03, 0.01, -0.02, 0.025, 0.015, -0.005, 0.02, 0.01],
            "XAU": [0.005, 0.002, -0.001, 0.004, 0.006, 0.001, 0.003, 0.002, -0.002, 0.004],
        }
        payload = {
            "strategyReturns": strat_returns,
            "benchmarkReturns": bench_returns,
            "returnSeries": return_series,
            "weights": {"BTC": 0.4, "XAU": 0.6},
            "portfolioValue": 100_000.0,
            "bars": _make_trending_bars(60),
            "sharpe": 0.22,
            "trials": 10,
            "nObs": 252,
            "skew": -0.1,
            "kurtosis": 3.2,
            "periodsPerYear": 252.0,
            "riskFreeRateAnnual": 0.03,
        }

        # Human JWT
        resp = self.client.post(
            "/api/quant/benchmark-risk",
            headers=self._auth_header(self.human_jwt),
            json=payload,
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()

        # Strictly finite JSON (0 NaN/Inf)
        json.dumps(data, allow_nan=False)

        self.assertIsNotNone(data["benchmarkReport"])
        self.assertIsNotNone(data["riskReport"])
        self.assertIsNotNone(data["regimeState"])
        self.assertIsNotNone(data["deflatedSharpe"])

        br = data["benchmarkReport"]
        self.assertEqual(br["observations"], 10)
        self.assertIsNotNone(br["alpha"])
        self.assertIsNotNone(br["beta"])
        self.assertTrue(math.isfinite(br["alpha"]))
        self.assertTrue(math.isfinite(br["beta"]))

        rr = data["riskReport"]
        self.assertGreaterEqual(rr["var95"]["historicalCvarPct"], rr["var95"]["historicalVarPct"])
        self.assertGreaterEqual(rr["var99"]["historicalCvarPct"], rr["var99"]["historicalVarPct"])
        self.assertIn("BTC", rr["correlationMatrix"])
        self.assertIn("XAU", rr["covarianceMatrix"])

        rs = data["regimeState"]
        self.assertIn(rs["label"], ("TREND_UP", "TREND_DOWN", "SIDEWAY", "HIGH_VOL"))

        dsr = data["deflatedSharpe"]
        self.assertGreaterEqual(dsr["deflatedSharpeProb"], 0.0)
        self.assertLessEqual(dsr["deflatedSharpeProb"], 1.0)

        # Agent PAT with read:portfolio -> 200
        pat_portfolio = self._mint_pat(["read:portfolio"], name="Portfolio Reader")
        r_port = self.client.post(
            "/api/quant/benchmark-risk",
            headers=self._auth_header(pat_portfolio),
            json={
                "strategyEquity": [100.0, 102.0, 101.0, 105.0, 108.0],
                "benchmarkEquity": [100.0, 101.0, 100.5, 103.0, 104.0],
            },
        )
        self.assertEqual(r_port.status_code, 200, r_port.text)
        self.assertEqual(r_port.json()["benchmarkReport"]["observations"], 4)

        # Agent PAT with run:backtest -> 200
        pat_bt = self._mint_pat(["run:backtest"], name="Backtest Runner")
        r_bt = self.client.post(
            "/api/quant/benchmark-risk",
            headers=self._auth_header(pat_bt),
            json={"sharpe": 0.15, "trials": 5, "nObs": 100},
        )
        self.assertEqual(r_bt.status_code, 200, r_bt.text)
        self.assertIsNotNone(r_bt.json()["deflatedSharpe"])

    # --- /api/quant/rebalance/plan Tests --------------------------------------

    def test_rebalance_plan_scope_gating_and_proposal_creation(self) -> None:
        return_series = {
            "BTCUSD": [0.02, -0.015, 0.03, -0.01, 0.025, 0.01, -0.02, 0.015],
            "XAUUSD": [0.004, 0.002, -0.003, 0.005, 0.001, 0.003, -0.001, 0.002],
        }
        # Current positions: overweight BTCUSD (0.8 lots @ 50000 = 40000 = 80%), underweight XAUUSD (5 lots @ 2000 = 10000 = 20%)
        # Keep quantities small (<= 1.0 lot for BUY) by using high price or appropriate totalEquity
        base_request: dict[str, Any] = {
            "method": "risk_parity",
            "returnSeries": return_series,
            "currentPositions": {"BTCUSD": 0.9, "XAUUSD": 0.1},
            "prices": {"BTCUSD": 50_000.0, "XAUUSD": 50_000.0},
            "totalEquity": 50_000.0,
            "symbolSpecs": {
                "BTCUSD": {"minQty": 0.01, "qtyStep": 0.01, "maxQty": 100.0, "tickSize": 0.1, "contractSize": 1.0},
                "XAUUSD": {"minQty": 0.01, "qtyStep": 0.01, "maxQty": 100.0, "tickSize": 0.1, "contractSize": 1.0},
            },
            "driftThreshold": 0.02,
            "reportingCurrency": "USD",
            "providerId": "paper",
            "accountId": "acct-1",
            "createProposal": False,
        }

        # 1. Agent PAT with read:portfolio ONLY can plan with createProposal=false -> 200
        pat_read = self._mint_pat(["read:portfolio"], name="Rebalance Reader")
        r_plan = self.client.post(
            "/api/quant/rebalance/plan",
            headers=self._auth_header(pat_read),
            json=base_request,
        )
        self.assertEqual(r_plan.status_code, 200, r_plan.text)
        plan_data = r_plan.json()
        json.dumps(plan_data, allow_nan=False)
        self.assertIsNotNone(plan_data["allocationPlan"])
        self.assertEqual(plan_data["allocationPlan"]["method"], "risk_parity")
        self.assertTrue(plan_data["rebalancePlan"]["needsRebalance"])
        self.assertEqual(plan_data["createdProposals"], [])
        # Risk parity should allocate more to lower-vol XAUUSD than higher-vol BTCUSD
        self.assertGreater(
            plan_data["allocationPlan"]["weights"]["XAUUSD"],
            plan_data["allocationPlan"]["weights"]["BTCUSD"],
        )

        # 2. Same read-only PAT gets 403 when createProposal=true (missing propose:live)
        proposal_request = {
            **base_request,
            "createProposal": True,
            "stopLossPct": 0.05,
            "proposalTitle": "Weekly Risk Parity Rebalance",
        }
        r_forbidden = self.client.post(
            "/api/quant/rebalance/plan",
            headers=self._auth_header(pat_read),
            json=proposal_request,
        )
        self.assertEqual(r_forbidden.status_code, 403)
        self.assertEqual(r_forbidden.json()["detail"]["code"], "agent_scope_required")

        # 3. Agent PAT with read:portfolio + propose:live succeeds and creates pending proposals
        pat_propose = self._mint_pat(
            ["read:portfolio", "propose:live"], name="Rebalance Proposer"
        )
        r_created = self.client.post(
            "/api/quant/rebalance/plan",
            headers=self._auth_header(pat_propose),
            json=proposal_request,
        )
        self.assertEqual(r_created.status_code, 200, r_created.text)
        created_data = r_created.json()
        json.dumps(created_data, allow_nan=False)

        proposals = created_data["createdProposals"]
        self.assertGreaterEqual(len(proposals), 2)
        kinds = {p["kind"] for p in proposals}
        self.assertIn("portfolio_adjustment", kinds)
        self.assertIn("live_order", kinds)

        for prop in proposals:
            self.assertEqual(prop["status"], "pending")
            self.assertIsNone(prop["executionResult"])
            if prop["kind"] == "live_order":
                self.assertEqual(prop["payload"]["side"], "BUY")
                self.assertGreater(prop["payload"]["stopLoss"], 0.0)
                self.assertAlmostEqual(
                    prop["payload"]["stopLoss"],
                    prop["payload"]["estimatedPrice"] * 0.95,
                    places=4,
                )

        # Verify persisted in agent_proposals DB
        stored = agent_proposals.list_proposals(self.user.user_id, status="pending")
        self.assertEqual(len(stored), len(proposals))

    # --- /api/quant/screen Tests ----------------------------------------------

    def test_screen_multi_criteria_ranking_and_scopes(self) -> None:
        snapshots = [
            {
                "symbol": "FPT",
                "pe": 14.5,
                "pb": 3.2,
                "roe": 0.24,
                "epsGrowth": 0.22,
                "revenueGrowth": 0.19,
                "debtToEquity": 0.35,
                "avgDailyValue": 250_000_000_000.0,
                "sector": "Technology",
            },
            {
                "symbol": "VCB",
                "pe": 13.0,
                "pb": 2.5,
                "roe": 0.20,
                "epsGrowth": 0.14,
                "revenueGrowth": 0.12,
                "debtToEquity": 0.60,
                "avgDailyValue": 180_000_000_000.0,
                "sector": "Banking",
            },
            {
                "symbol": "PENNY",
                "pe": 45.0,
                "pb": 5.5,
                "roe": 0.04,
                "epsGrowth": -0.10,
                "revenueGrowth": -0.05,
                "debtToEquity": 2.4,
                "avgDailyValue": 500_000_000.0,
                "sector": "Speculative",
            },
        ]
        bars_by_symbol = {
            "FPT": _make_trending_bars(65, start_price=80.0, step=0.5),
            "VCB": _make_trending_bars(65, start_price=90.0, step=0.2),
            "PENNY": _make_trending_bars(65, start_price=10.0, step=-0.05),
        }
        rules = [
            {"field": "pe", "operator": "lte", "value": 20.0, "domain": "fundamental"},
            {"field": "roe", "operator": "gte", "value": 0.15, "domain": "fundamental"},
            {"field": "price_above_sma_50", "operator": "eq", "value": 1.0, "domain": "technical"},
            {"field": "avg_daily_value", "operator": "gte", "value": 10_000_000_000.0, "domain": "liquidity"},
        ]

        # Agent PAT with read:portfolio only -> 403
        pat_port = self._mint_pat(["read:portfolio"], name="No Market Scope")
        r_denied = self.client.post(
            "/api/quant/screen",
            headers=self._auth_header(pat_port),
            json={"snapshots": snapshots, "rules": rules},
        )
        self.assertEqual(r_denied.status_code, 403)

        # Agent PAT with read:market -> 200
        pat_mkt = self._mint_pat(["read:market"], name="Market Screener")
        resp = self.client.post(
            "/api/quant/screen",
            headers=self._auth_header(pat_mkt),
            json={
                "snapshots": snapshots,
                "barsBySymbol": bars_by_symbol,
                "rules": rules,
                "onlyPassed": False,
            },
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        json.dumps(data, allow_nan=False)

        self.assertEqual(data["totalCount"], 3)
        self.assertEqual(data["passedCount"], 2)
        self.assertEqual(len(data["candidates"]), 3)
        # Passed candidates ranked ahead of failed candidate
        self.assertTrue(data["candidates"][0]["passed"])
        self.assertTrue(data["candidates"][1]["passed"])
        self.assertFalse(data["candidates"][2]["passed"])
        self.assertEqual(data["candidates"][2]["symbol"], "PENNY")

        # onlyPassed=true + topN=1 with run:backtest PAT -> 200
        pat_bt = self._mint_pat(["run:backtest"], name="Backtest Screener")
        resp_top = self.client.post(
            "/api/quant/screen",
            headers=self._auth_header(pat_bt),
            json={
                "snapshots": snapshots,
                "barsBySymbol": bars_by_symbol,
                "rules": rules,
                "onlyPassed": True,
                "topN": 1,
            },
        )
        self.assertEqual(resp_top.status_code, 200, resp_top.text)
        top_data = resp_top.json()
        self.assertEqual(top_data["totalCount"], 3)
        self.assertEqual(top_data["passedCount"], 2)
        self.assertEqual(len(top_data["candidates"]), 1)
        self.assertTrue(top_data["candidates"][0]["passed"])

    # --- SDK Export & Import Safety Tests -------------------------------------

    def test_sdk_exports_and_no_mt5_import(self) -> None:
        import zonetrading_sdk
        from zonetrading_sdk import equities, portfolio, quant

        for name in (
            "BenchmarkReport",
            "compute_benchmark_report",
            "equity_to_returns",
            "PortfolioRiskReport",
            "compute_portfolio_risk_report",
            "RegimeState",
            "DeflatedSharpeReport",
            "detect_market_regime",
            "deflated_sharpe_ratio",
        ):
            self.assertTrue(hasattr(quant, name), f"Missing quant.{name}")
            self.assertTrue(hasattr(zonetrading_sdk, name), f"Missing zonetrading_sdk.{name}")

        for name in (
            "AllocationPlan",
            "equal_weight",
            "inverse_volatility",
            "risk_parity",
            "min_variance",
            "max_sharpe",
            "RebalancePlan",
            "RebalanceOrderProposal",
            "build_rebalance_plan",
        ):
            self.assertTrue(hasattr(portfolio, name), f"Missing portfolio.{name}")
            self.assertTrue(hasattr(zonetrading_sdk, name), f"Missing zonetrading_sdk.{name}")

        for name in (
            "CorporateAction",
            "AdjustedBar",
            "adjust_bars",
            "FundamentalSnapshot",
            "FactorScore",
            "score_universe_factors",
            "ScreenerRule",
            "ScreenerCandidate",
            "UniverseScreener",
        ):
            self.assertTrue(hasattr(equities, name), f"Missing equities.{name}")
            self.assertTrue(hasattr(zonetrading_sdk, name), f"Missing zonetrading_sdk.{name}")

        for name in (
            "BacktestContext",
            "MultiAssetBacktestRequest",
            "MultiAssetBacktestResult",
            "MultiAssetBacktester",
            "HistoricalBarCache",
        ):
            self.assertTrue(hasattr(zonetrading_sdk, name), f"Missing zonetrading_sdk.{name}")

        # quant_routes must never import MetaTrader5 or BE.app
        self.assertNotIn("MetaTrader5", sys.modules)
        self.assertNotIn("BE.app", sys.modules)


if __name__ == "__main__":
    unittest.main()
