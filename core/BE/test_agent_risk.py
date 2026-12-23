"""Unit tests for BE.agent_risk (RiskPolicy persistence & Risk Gate evaluations)."""

from __future__ import annotations

import os
import tempfile
import unittest
from unittest.mock import patch

from fastapi import HTTPException

from BE import agent_risk


class AgentRiskTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        patcher = patch.dict(
            os.environ,
            {"OPENCHARTS_USERS_DB": os.path.join(self.directory.name, "risk.sqlite3")},
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_default_policy_and_persistence(self) -> None:
        default = agent_risk.get_policy("user-1")
        self.assertEqual(
            default.to_dict(),
            {
                "max_lot": 1.0,
                "max_daily_drawdown_pct": 3.0,
                "max_open_positions": 5,
                "allowed_symbols": [],
                "require_sl": True,
                "allow_live_execution": False,
            },
        )

        saved = agent_risk.save_policy(
            "user-1",
            {
                "max_lot": 0.5,
                "max_daily_drawdown_pct": 2.5,
                "max_open_positions": 3,
                "allowed_symbols": ["xauusd", "EURUSD", "XAUUSD"],
                "require_sl": True,
                "allow_live_execution": False,
            },
        )
        self.assertEqual(saved.allowed_symbols, ("XAUUSD", "EURUSD"))
        reloaded = agent_risk.get_policy("user-1")
        self.assertEqual(reloaded, saved)
        # Other users remain isolated with defaults.
        self.assertEqual(agent_risk.get_policy("user-2").max_lot, 1.0)

    def test_invalid_policy_values_rejected(self) -> None:
        for bad in (
            {"max_lot": 0},
            {"max_lot": -1.0},
            {"max_daily_drawdown_pct": 101.0},
            {"max_open_positions": -1},
            {"allowed_symbols": "XAUUSD"},
            {"require_sl": "yes"},
            {"allow_live_execution": 1},
        ):
            with self.assertRaises(HTTPException) as ctx:
                agent_risk.save_policy("user-1", bad)
            self.assertEqual(ctx.exception.status_code, 422)

    def test_evaluate_live_order_rules(self) -> None:
        policy = agent_risk.RiskPolicy(
            max_lot=0.5,
            max_daily_drawdown_pct=3.0,
            max_open_positions=2,
            allowed_symbols=("XAUUSD",),
            require_sl=True,
            allow_live_execution=False,
        )
        valid_order = {
            "symbol": "xauusd",
            "side": "BUY",
            "orderKind": "LIMIT",
            "quantity": 0.25,
            "price": 2642.5,
            "stopLoss": 2634.0,
            "takeProfit": 2665.0,
        }
        result = agent_risk.evaluate_live_order(
            policy, valid_order, open_positions_count=1, daily_drawdown_pct=1.0
        )
        self.assertTrue(result["passed"])
        self.assertEqual(result["violations"], [])
        self.assertEqual(
            [w["code"] for w in result["warnings"]], ["live_execution_disabled"]
        )

        # for_execution=True turns live_execution_disabled into a hard violation.
        exec_res = agent_risk.evaluate_live_order(
            policy, valid_order, for_execution=True
        )
        self.assertFalse(exec_res["passed"])
        self.assertIn(
            "live_execution_disabled", [v["code"] for v in exec_res["violations"]]
        )

        # Violate lot, symbol, SL, positions, drawdown, and missing LIMIT price.
        bad_order = {
            "symbol": "BTCUSD",
            "side": "BUY",
            "orderKind": "LIMIT",
            "quantity": 1.5,
            "stopLoss": None,
        }
        bad_res = agent_risk.evaluate_live_order(
            policy, bad_order, open_positions_count=2, daily_drawdown_pct=3.5
        )
        self.assertFalse(bad_res["passed"])
        codes = {v["code"] for v in bad_res["violations"]}
        self.assertTrue(
            {
                "symbol_not_allowed",
                "max_lot_exceeded",
                "stop_loss_required",
                "max_open_positions_exceeded",
                "max_daily_drawdown_exceeded",
                "price_required",
            }.issubset(codes)
        )

    def test_evaluate_portfolio_adjustment(self) -> None:
        policy = agent_risk.RiskPolicy(max_lot=1.0, require_sl=True)
        valid_payload = {
            "targetAccount": "paper",
            "changes": [
                {
                    "action": "close_partial",
                    "symbol": "XAUUSD",
                    "ticket": "12",
                    "quantity": 0.2,
                },
                {
                    "action": "update_copy_route",
                    "sourceInstanceId": "default",
                    "targetInstanceIds": ["acc1", "acc2"],
                    "lotMultiplier": 0.5,
                    "enabled": True,
                },
            ],
        }
        res = agent_risk.evaluate_portfolio_adjustment(policy, valid_payload)
        self.assertTrue(res["passed"])

        # Unsupported action & removing SL when require_sl=True fail.
        bad_payload = {
            "changes": [
                {"action": "nuke_everything"},
                {"action": "modify_sl_tp", "symbol": "XAUUSD", "stopLoss": 0},
            ]
        }
        bad_res = agent_risk.evaluate_portfolio_adjustment(policy, bad_payload)
        self.assertFalse(bad_res["passed"])
        codes = {v["code"] for v in bad_res["violations"]}
        self.assertIn("unsupported_action", codes)
        self.assertIn("stop_loss_required", codes)

    def test_evaluate_paper_order(self) -> None:
        policy = agent_risk.RiskPolicy(max_lot=0.5, require_sl=True)
        ok = agent_risk.evaluate_paper_order(
            policy,
            {"action": "place", "symbol": "XAUUSD", "quantity": 0.2, "stopLoss": 2600.0},
        )
        self.assertTrue(ok["passed"])

        too_big = agent_risk.evaluate_paper_order(
            policy,
            {"action": "place", "symbol": "XAUUSD", "quantity": 1.0, "stopLoss": 2600.0},
        )
        self.assertFalse(too_big["passed"])
        self.assertIn("max_lot_exceeded", [v["code"] for v in too_big["violations"]])

        # Closing an existing paper position is allowed without SL or lot limit.
        close_res = agent_risk.evaluate_paper_order(
            policy, {"action": "close", "symbol": "XAUUSD", "ticket": "1"}
        )
        self.assertTrue(close_res["passed"])


if __name__ == "__main__":
    unittest.main()
