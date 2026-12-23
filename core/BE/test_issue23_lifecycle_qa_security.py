"""Issue #23 tests & quantitative benchmarks:
1. Strategy Versioning (v1, v2, ...): StrategySpec + Pine source + IS/OOS metrics,
   code/metrics diff, immutable rollback, lifecycle promotion state machine + owner_id isolation (404)
2. Grounded Trade Q&A: inspect_backtest_trade(backtestId, tradeIndex) -> [entryBar-5..exitBar+2],
   verifiedFacts (factId), OpenMobius RAG, exact Pine lines, < 20ms latency
3. Pine-to-Paper Forward-Test Runner: executes approved paper_running strategies on closed candles
   into paper_broker + strategy_orders and computes Backtest-vs-Paper drift
4. Legacy AI Security (ISS-25 & ISS-26):
   - ISS-25: Guest omitting cookies on /api/trading-ai/chat still hits 429 at 20 req/min (0% bypass)
   - ISS-26: 0 untrusted context in role="system"; screen_proposal() screens Personal AI & operation="update"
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

from BE import (
    chart_assistant,
    chart_assistant_analysis,
    paper_forward_runner,
    strategy_routes,
    strategy_store,
)
from BE.internal_agent.tools import ChatTools
from BE.trading_ai import prompt as trading_ai_prompt
from BE.trading_ai import router as trading_ai_router
from BE.trading_ai.config import Settings


def _make_principal(user_id: str) -> SimpleNamespace:
    return SimpleNamespace(
        authenticated=True,
        user_id=user_id,
        email=f"{user_id}@example.com",
        is_agent=False,
        agent_token_id=None,
        agent_token_name=None,
        agent_scopes=frozenset(),
    )


class Issue23LifecycleQaSecurityTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db_path = Path(self.tmp.name) / "issue23.sqlite3"
        self.env = patch.dict(os.environ, {"OPENCHARTS_USERS_DB": str(self.db_path)})
        self.env.start()
        self.addCleanup(self.env.stop)

        self.app = FastAPI()
        self.app.include_router(strategy_routes.router)
        self.app.include_router(trading_ai_router.router, prefix="/api")
        self.app.include_router(chart_assistant.router, prefix="/api")

    def test_versioning_diff_rollback_lifecycle_promotion_and_owner_isolation(self) -> None:
        p_alice = _make_principal("alice-23")
        p_bob = _make_principal("bob-23")

        def auth_router(header: str | None) -> SimpleNamespace:
            if header and "bob" in header:
                return p_bob
            return p_alice

        with patch("BE.strategy_routes._require_principal", side_effect=auth_router):
            with TestClient(self.app) as client:
                h_alice = {"Authorization": "Bearer alice"}
                h_bob = {"Authorization": "Bearer bob"}

                # Create strategy (draft, v1)
                s = strategy_store.create_strategy(
                    "alice-23",
                    name="EMA Trend v1",
                    symbol="XAUUSD",
                    timeframe="1h",
                    source_code="//@version=6\nstrategy('EMA')\nfast = 9\nstrategy.entry('L', strategy.long)",
                    params={"fast": 9},
                )
                sid = s["id"]

                # Add v2 with StrategySpec & IS/OOS metrics
                v2 = strategy_store.add_strategy_version(
                    "alice-23",
                    sid,
                    source_code="//@version=6\nstrategy('EMA')\nfast = 12\nstrategy.entry('L', strategy.long)",
                    params={"fast": 12},
                    strategy_spec={"symbols": ["XAUUSD"], "timeframe": "1h", "entryRules": ["EMA12>EMA26"]},
                    is_oos_metrics={"isSharpe": 1.8, "oosSharpe": 1.5, "oosDrawdownPct": 5.2},
                    notes="Tuned fast EMA",
                )
                self.assertEqual(v2["versionNumber"], 2)
                self.assertEqual(v2["strategySpec"]["timeframe"], "1h")

                # Illegal jump: draft -> paper_running MUST return 409 Conflict
                r_bad = client.post(
                    f"/api/strategies/{sid}/promote",
                    headers=h_alice,
                    json={"targetStatus": "paper_running"},
                )
                self.assertEqual(r_bad.status_code, 409)

                # Valid chain: draft -> validated -> backtested -> paper_running -> live_proposed
                for nxt in ("validated", "backtested", "paper_running", "live_proposed"):
                    r_ok = client.post(
                        f"/api/strategies/{sid}/promote",
                        headers=h_alice,
                        json={"targetStatus": nxt},
                    )
                    self.assertEqual(r_ok.status_code, 200)
                    self.assertEqual(r_ok.json()["lifecycleStatus"], nxt)

                # Diff v1 -> v2
                r_diff = client.get(
                    f"/api/strategies/{sid}/diff?fromVersion=1&toVersion=2",
                    headers=h_alice,
                )
                self.assertEqual(r_diff.status_code, 200)
                diff_data = r_diff.json()
                self.assertGreaterEqual(diff_data["addedLines"], 1)
                self.assertGreaterEqual(diff_data["removedLines"], 1)
                self.assertIn("oosSharpe", diff_data["metricsDelta"])

                # Immutable rollback to v1 -> creates v3 with v1 sourceCode
                r_rb = client.post(
                    f"/api/strategies/{sid}/rollback",
                    headers=h_alice,
                    json={"targetVersion": 1, "notes": "Revert to v1"},
                )
                self.assertEqual(r_rb.status_code, 200)
                self.assertEqual(r_rb.json()["versionNumber"], 3)
                self.assertIn("fast = 9", r_rb.json()["sourceCode"])

                # Strict owner_id isolation: Bob gets 404 on diff, rollback, promote
                self.assertEqual(
                    client.get(f"/api/strategies/{sid}/diff?fromVersion=1&toVersion=2", headers=h_bob).status_code,
                    404,
                )
                self.assertEqual(
                    client.post(f"/api/strategies/{sid}/rollback", headers=h_bob, json={"targetVersion": 1}).status_code,
                    404,
                )
                self.assertEqual(
                    client.post(f"/api/strategies/{sid}/promote", headers=h_bob, json={"targetStatus": "paused"}).status_code,
                    404,
                )

    def test_grounded_trade_qa_and_pine_to_paper_forward_runner(self) -> None:
        pine_src = (
            "//@version=6\n"
            "strategy('EMA Cross')\n"
            "bull = ta.crossover(close, open)\n"
            "if bull\n"
            "    strategy.entry('Long', strategy.long)\n"
            "strategy.exit('Exit', 'Long', stop=2630, limit=2680)\n"
        )
        s = strategy_store.create_strategy(
            "alice-23",
            name="Forward Test Alpha",
            symbol="XAUUSD",
            timeframe="1h",
            source_code=pine_src,
        )
        sid = s["id"]
        bars = [
            {"time": 1700000000 + i * 3600, "open": 2640.0 + i, "high": 2645.0 + i, "low": 2638.0 + i, "close": 2642.0 + i, "volume": 100.0}
            for i in range(30)
        ]
        bt = strategy_store.record_backtest_run(
            "alice-23",
            strategy_id=sid,
            mode="single_pine",
            symbol_or_basket="XAUUSD",
            timeframe="1h",
            metrics={"netProfit": 400.0, "winRate": 60.0, "totalTrades": 4},
            equity_curve=[],
            trades=[
                {
                    "entryBar": 10,
                    "exitBar": 12,
                    "side": "BUY",
                    "entryPrice": 2652.0,
                    "exitPrice": 2656.0,
                    "pnl": 100.0,
                    "reason": "EMA bullish crossover",
                }
            ],
        )

        # Grounded inspect_backtest_trade benchmark (< 20ms warm) + exact citations
        _ = strategy_store.inspect_backtest_trade("alice-23", bt["id"], 0, bars=bars)
        t0 = time.perf_counter()
        inspected = strategy_store.inspect_backtest_trade(
            "alice-23", bt["id"], 0, bars=bars
        )
        qa_ms = (time.perf_counter() - t0) * 1000.0
        self.assertLess(qa_ms, 20.0, f"inspect_backtest_trade took {qa_ms:.2f}ms")
        self.assertEqual(inspected["windowRange"], {"fromBar": 5, "toBar": 14})
        self.assertEqual(len(inspected["candleWindow"]), 10)  # bars 5..14 inclusive
        self.assertEqual(inspected["citations"]["tradeIndex"], 0)
        self.assertTrue(len(inspected["citations"]["factIds"]) >= 3)
        self.assertTrue(len(inspected["citations"]["pineLineNumbers"]) >= 3)

        # Also verify Internal Agent ChatTools exposes inspect_backtest_trade
        tools = ChatTools()
        self.assertIn("inspect_backtest_trade", tools.tool_names)
        tool_res = tools.execute(
            "inspect_backtest_trade",
            {"backtestId": bt["id"], "tradeIndex": 0},
            owner_id="alice-23",
        )
        self.assertTrue(tool_res["ok"])

        # Strict owner_id isolation on backtest trade inspection
        with self.assertRaises(KeyError):
            strategy_store.inspect_backtest_trade("bob-23", bt["id"], 0)

        # Pine-to-Paper Forward-Test Runner requires paper_running status
        runner = paper_forward_runner.PinePaperForwardRunner(
            signal_evaluator=lambda src, win: (
                {"side": "BUY", "quantity": 0.1, "reason": "closed_candle_cross", "simulatedPnl": 85.0}
                if len(win) in (2, 4)
                else None
            )
        )
        # Currently 'backtested' -> must reject until promoted to paper_running
        with self.assertRaises(ValueError):
            runner.step_closed_candles("alice-23", sid, bars[:5])

        strategy_store.promote_strategy_lifecycle("alice-23", sid, "paper_running")
        fwd = runner.step_closed_candles("alice-23", sid, bars[:5])
        self.assertEqual(fwd.orders_executed, 2)
        self.assertEqual(fwd.drift["paperTrades"], 2)
        self.assertIn("winRateDriftPct", fwd.drift)
        print(f"BENCH_ISSUE23_QA_MS={qa_ms:.2f}ms forward_orders={fwd.orders_executed}")

    def test_iss25_guest_cookie_omission_rate_limit_and_iss26_system_prompt_and_screen_proposal(self) -> None:
        from dataclasses import replace

        # 1. ISS-26a: Untrusted context MUST NOT appear in role="system"
        fake_cfg = replace(
            trading_ai_router.settings(),
            key="test-key",
            model="llama-3.3-70b",
            model_override=True,
            concurrency=2,
            context_budget=32000,
            retrieval_limit=2,
        )
        body = trading_ai_router.TradingChat(
            messages=[{"role": "user", "content": "Analyze XAUUSD H1"}],
            context={
                "targetPaneId": "pane-1",
                "panes": [{"paneId": "pane-1", "symbol": "INJECT_SYSTEM_MARKER", "timeframe": "1h", "status": "ok"}],
            },
        )
        route = {"kind": "trading", "schools": ["smc"]}
        market = {
            "targetPaneId": "pane-1",
            "panes": [{"paneId": "pane-1", "symbol": "INJECT_SYSTEM_MARKER", "timeframe": "1h", "status": "ok"}],
        }
        msgs = trading_ai_prompt.build_messages(body, route, [], market, fake_cfg)
        self.assertEqual(msgs[0]["role"], "system")
        self.assertNotIn("INJECT_SYSTEM_MARKER", msgs[0]["content"])
        self.assertTrue(
            any(m["role"] == "user" and "INJECT_SYSTEM_MARKER" in m["content"] for m in msgs[1:])
        )

        # 2. ISS-26b: screen_proposal() screens BOTH operation="add" AND operation="update"
        ctx = {
            "targetPaneId": "p1",
            "workspace": {
                "panes": [
                    {
                        "paneId": "p1",
                        "candles": [
                            {"time": 1700000000, "open": 100.0, "high": 105.0, "low": 95.0, "close": 102.0},
                            {"time": 1700003600, "open": 102.0, "high": 108.0, "low": 100.0, "close": 106.0},
                        ],
                    }
                ]
            },
        }
        proposal = {
            "message": "Update zone",
            "drawings": [
                {"operation": "update", "id": "d1", "type": "horizontal", "price": 999999.0, "time": 1700000000},
                {"operation": "update", "id": "d2", "type": "horizontal", "price": 103.0, "time": 1700000000},
            ],
        }
        screened, rejected = chart_assistant_analysis.screen_proposal(proposal, ctx, None)
        self.assertEqual(rejected, 1)
        self.assertEqual(len(screened["drawings"]), 1)
        self.assertEqual(screened["drawings"][0]["id"], "d2")

        # 3. ISS-25: Guest omitting cookies on /api/trading-ai/chat STILL hits 429 after 20 reqs
        with trading_ai_router._lock:
            trading_ai_router._active.clear()
            trading_ai_router._windows.clear()

        with patch("BE.trading_ai.router.settings", return_value=fake_cfg), \
             patch("BE.trading_ai.router.stream_tokens", return_value=iter(['{"message":"ok","pine":null,"drawings":[]}'])), \
             patch("BE.trading_ai.router.resolve_model", return_value=("llama-3.3-70b", "override")):
            with TestClient(self.app) as client:
                statuses = []
                for _ in range(25):
                    client.cookies.clear()  # Deliberately omit guest cookie on EVERY request!
                    r = client.post(
                        "/api/trading-ai/chat",
                        json={"messages": [{"role": "user", "content": "hi"}], "context": {}},
                        headers={"X-ZoneTrading-Stream": "buffered"},
                    )
                    statuses.append(r.status_code)
                ok_200 = statuses.count(200)
                rl_429 = statuses.count(429)
                self.assertEqual(ok_200, 20)
                self.assertEqual(rl_429, 5)
                print(f"BENCH_ISS25_GUEST_NO_COOKIE: 200={ok_200} 429={rl_429} (0% bypass)")


if __name__ == "__main__":
    unittest.main()
