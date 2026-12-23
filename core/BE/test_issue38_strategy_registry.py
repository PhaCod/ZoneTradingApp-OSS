"""Issue #38 tests & quantitative benchmarks:
- Strategy Registry (strategies, strategy_versions, backtest_runs, strategy_orders)
- 100% Order Attribution accuracy (strategy_id <= 31-char tag across ExecutionRouter & Paper)
- 100 backtest history API response < 300ms
- POST /api/agent/backtest/multi-asset with finite JSON (allow_nan=False)
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE import access_control, agent_risk, agent_routes, strategy_routes, strategy_store
from zonetrading_sdk import (
    ConnectorRegistry,
    ExecutionRouter,
    OrderRequest,
    PaperConnector,
)


class Issue38StrategyRegistryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db_path = Path(self.tmp.name) / "issue38.sqlite3"
        self.env = patch.dict(os.environ, {"OPENCHARTS_USERS_DB": str(self.db_path)})
        self.env.start()
        self.addCleanup(self.env.stop)

        self.principal = SimpleNamespace(
            authenticated=True,
            user_id="user-38",
            email="quant38@example.com",
            is_agent=True,
            agent_token_id="tok_codex_1",
            agent_token_name="Codex Local",
            agent_scopes=frozenset(
                {
                    "read:market",
                    "read:portfolio",
                    "run:backtest",
                    "write:workspace",
                    "trade:paper",
                    "propose:live",
                }
            ),
        )
        self.patch_principal = patch.object(
            access_control, "principal_for", return_value=self.principal
        )
        self.patch_principal.start()
        self.addCleanup(self.patch_principal.stop)

        self.app = FastAPI()
        self.app.include_router(strategy_routes.router)
        self.app.include_router(agent_routes.router)
        self.app.dependency_overrides[agent_routes.get_paper_quote_provider] = (
            lambda: lambda _sym: (
                {"bid": 2000.0, "ask": 2000.2},
                {"minLot": 0.01, "lotStep": 0.01, "maxLot": 100.0, "valuePerPrice": 100.0},
            )
        )

    def test_strategy_crud_versions_and_100_backtests_under_300ms(self):
        with TestClient(self.app) as client:
            headers = {"Authorization": "Bearer fake-agent-pat"}
            created = client.post(
                "/api/strategies",
                headers=headers,
                json={
                    "name": "EMA Trend v1",
                    "symbol": "binance:BTCUSDT",
                    "timeframe": "1h",
                    "engine": "pine",
                    "sourceCode": "//@version=6\nstrategy('EMA')\nplot(close)",
                    "params": {"fast": 9, "slow": 21},
                },
            )
            self.assertEqual(created.status_code, 200, created.text)
            strat = created.json()
            sid = strat["id"]
            self.assertTrue(sid.startswith("str_"))
            self.assertEqual(strat["createdByActor"], "agent")
            self.assertEqual(strat["createdByLabel"], "Codex Local")

            # Add v2
            v2 = client.post(
                f"/api/strategies/{sid}/versions",
                headers=headers,
                json={
                    "sourceCode": "//@version=6\nstrategy('EMA v2')\nplot(close)",
                    "params": {"fast": 12, "slow": 26},
                    "notes": "Tuned EMA lengths",
                },
            )
            self.assertEqual(v2.status_code, 200)
            self.assertEqual(v2.json()["versionNumber"], 2)

            # Seed 100 backtest runs
            for i in range(100):
                strategy_store.record_backtest_run(
                    "user-38",
                    strategy_id=sid,
                    strategy_version_id=v2.json()["id"],
                    mode="single_pine",
                    symbol_or_basket="binance:BTCUSDT",
                    timeframe="1h",
                    metrics={"netProfit": 100.0 + i, "sharpe": 1.5, "totalTrades": 20 + i},
                    equity_curve=[{"time": 1700000000 + j * 3600, "equity": 100000 + j * 10} for j in range(50)],
                    trades=[],
                )

            # Benchmark: GET 100 backtest history < 300ms
            t0 = time.perf_counter()
            res = client.get(f"/api/strategies/{sid}/backtests?limit=100", headers=headers)
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.json()["count"], 100)
            self.assertLess(elapsed_ms, 300.0, f"100 backtests API took {elapsed_ms:.2f}ms")

            detail = client.get(f"/api/strategies/{sid}", headers=headers).json()
            self.assertEqual(len(detail["versions"]), 2)
            self.assertEqual(detail["lifecycleStatus"], "backtested")
            self.assertIsNotNone(detail["latestBacktest"])

    def test_100_percent_order_attribution_through_execution_router_and_paper_routes(self):
        agent_risk.save_policy("user-38", {"max_open_positions": 30})
        # 2 strategies: 10 orders each (5 via ExecutionRouter + 5 via /api/agent/paper/orders)
        s1 = strategy_store.create_strategy("user-38", name="Alpha", symbol="XAUUSD", timeframe="1h")
        s2 = strategy_store.create_strategy("user-38", name="Beta", symbol="XAUUSD", timeframe="1h")
        sid1, sid2 = s1["id"], s2["id"]

        reg = ConnectorRegistry()
        paper = PaperConnector(
            owner_id="user-38",
            in_memory=True,
            quote_provider=lambda _sym: (
                {"bid": 2000.0, "ask": 2000.2},
                {"minLot": 0.01, "lotStep": 0.01, "maxLot": 100.0, "valuePerPrice": 100.0},
            ),
        )
        acct_key = reg.register(paper)
        router = ExecutionRouter(reg)

        for idx in range(5):
            for sid in (sid1, sid2):
                req = OrderRequest(
                    client_order_id=f"req-{sid[-4:]}-{idx:02d}",
                    symbol="XAUUSD",
                    side="BUY",
                    order_type="MARKET",
                    quantity=0.1,
                    stop_loss=1990.0,
                    expected_trade_mode="PAPER",
                    strategy_id=sid,
                    deployment_id="dep_test",
                )
                receipt = router.submit_order("user-38", acct_key, req, actor_type="agent")
                self.assertEqual(receipt.status, "FILLED")

        # Backward compatibility: strategy_id=None still works cleanly
        plain_req = OrderRequest(
            client_order_id="plain-order-001",
            symbol="XAUUSD",
            side="BUY",
            order_type="MARKET",
            quantity=0.1,
            stop_loss=1990.0,
            expected_trade_mode="PAPER",
        )
        self.assertEqual(router.submit_order("user-38", acct_key, plain_req).status, "FILLED")

        # 5 paper API orders per strategy
        with TestClient(self.app) as client:
            headers = {"Authorization": "Bearer fake-agent-pat"}
            for idx in range(5):
                for sid in (sid1, sid2):
                    r = client.post(
                        "/api/agent/paper/orders",
                        headers=headers,
                        json={
                            "requestId": f"paper-{sid[-4:]}-00{idx}",
                            "action": "place",
                            "symbol": "XAUUSD",
                            "side": "BUY",
                            "kind": "MARKET",
                            "quantity": 0.1,
                            "stopLoss": 1990.0,
                            "strategyId": sid,
                            "signalReason": "EMA crossover",
                        },
                    )
                    self.assertEqual(r.status_code, 200, r.text)

            orders1 = client.get(f"/api/strategies/{sid1}/orders?limit=50", headers=headers).json()["orders"]
            orders2 = client.get(f"/api/strategies/{sid2}/orders?limit=50", headers=headers).json()["orders"]
            self.assertEqual(len(orders1), 10)
            self.assertEqual(len(orders2), 10)
            for o in orders1:
                self.assertEqual(o["strategyId"], sid1)
                self.assertLessEqual(len(o["clientOrderId"]), 31)
                self.assertEqual(strategy_store.parse_strategy_id_from_tag(o["clientOrderId"]), sid1)
            for o in orders2:
                self.assertEqual(o["strategyId"], sid2)
                self.assertLessEqual(len(o["clientOrderId"]), 31)
                self.assertEqual(strategy_store.parse_strategy_id_from_tag(o["clientOrderId"]), sid2)

    def test_multi_asset_backtest_endpoint_returns_finite_json_and_persists(self):
        strat = strategy_store.create_strategy(
            "user-38", name="Basket", symbol="XAUUSD,BTCUSDT", timeframe="1d", engine="python_sdk"
        )
        base_ts = 1_700_000_000
        bars_a = [
            {"time": base_ts + i * 86400, "open": 100 + i, "high": 102 + i, "low": 99 + i, "close": 101 + i, "volume": 10}
            for i in range(15)
        ]
        bars_b = [
            {"time": base_ts + i * 86400, "open": 50 + i * 0.5, "high": 51 + i * 0.5, "low": 49 + i * 0.5, "close": 50.5 + i * 0.5, "volume": 20}
            for i in range(15)
        ]
        with TestClient(self.app) as client:
            res = client.post(
                "/api/agent/backtest/multi-asset",
                headers={"Authorization": "Bearer fake-agent-pat"},
                json={
                    "barsBySymbol": {"XAUUSD": bars_a, "BTCUSDT": bars_b},
                    "initialCapital": 100000.0,
                    "timeframe": "1d",
                    "strategyId": strat["id"],
                },
            )
            self.assertEqual(res.status_code, 200, res.text)
            payload = res.json()
            # Strictly finite JSON check
            json.dumps(payload, allow_nan=False)
            self.assertTrue(payload["ok"])
            self.assertIn("backtestRunId", payload)
            runs = strategy_store.list_backtest_runs("user-38", strat["id"])
            self.assertEqual(len(runs), 1)
            self.assertEqual(runs[0]["mode"], "multi_asset")


if __name__ == "__main__":
    unittest.main()
