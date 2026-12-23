"""Unit tests for portfolio optimizer and rebalancer modules."""

from __future__ import annotations

import json
import math
import random
import unittest

from zonetrading_sdk.capabilities import MT5_CAPABILITIES, VN_STOCK_CAPABILITIES
from zonetrading_sdk.models import CanonicalPosition, SymbolSpec
from zonetrading_sdk.portfolio.optimizer import (
    AllocationPlan,
    equal_weight,
    inverse_volatility,
    max_sharpe,
    min_variance,
    project_weights,
    risk_parity,
)
from zonetrading_sdk.portfolio.rebalancer import (
    build_rebalance_plan,
    positions_from_snapshots,
)


def _make_synthetic_returns(n_obs: int = 300, seed: int = 42) -> dict[str, list[float]]:
    """Generate deterministic multi-asset returns with distinct vols, correlations, and alphas."""

    rng = random.Random(seed)
    market = [rng.gauss(0.0003, 0.01) for _ in range(n_obs)]

    # LOW_VOL: low vol, modest positive return
    low_vol = [0.25 * m + rng.gauss(0.00025, 0.003) for m in market]
    # ALPHA_STAR: moderate vol, strong positive alpha (high Sharpe)
    alpha_star = [0.40 * m + rng.gauss(0.0014, 0.008) for m in market]
    # HIGH_VOL: high vol, low return
    high_vol = [1.20 * m + rng.gauss(0.0001, 0.025) for m in market]
    # HEDGE: negatively correlated with market, moderate vol
    hedge = [-0.55 * m + rng.gauss(0.0002, 0.007) for m in market]

    return {
        "LOW_VOL": low_vol,
        "ALPHA_STAR": alpha_star,
        "HIGH_VOL": high_vol,
        "HEDGE": hedge,
    }


def _assert_valid_plan(
    tc: unittest.TestCase,
    plan: AllocationPlan,
    expected_symbols: list[str],
    min_w: float = 0.0,
    max_w: float = 1.0,
) -> None:
    tc.assertEqual(list(plan.weights.keys()), expected_symbols)
    total_w = sum(plan.weights.values())
    tc.assertAlmostEqual(total_w, 1.0, delta=1e-6)
    for sym, w in plan.weights.items():
        tc.assertTrue(math.isfinite(w), f"Non-finite weight for {sym}")
        tc.assertGreaterEqual(w, min_w - 1e-6)
        tc.assertLessEqual(w, max_w + 1e-6)

    payload = plan.payload()
    serialized = json.dumps(payload, allow_nan=False)
    tc.assertIsInstance(serialized, str)
    expected_keys = {
        "method",
        "weights",
        "expectedReturnAnnual",
        "expectedVolatilityAnnual",
        "expectedSharpe",
        "riskContributions",
        "iterations",
        "converged",
    }
    tc.assertEqual(set(payload.keys()), expected_keys)


class TestProjectWeights(unittest.TestCase):
    def test_simplex_and_box_bounds(self) -> None:
        proj = project_weights([0.9, -0.2, 0.5, 0.1], min_weight=0.1, max_weight=0.5)
        self.assertAlmostEqual(sum(proj), 1.0, delta=1e-9)
        for w in proj:
            self.assertGreaterEqual(w, 0.1 - 1e-9)
            self.assertLessEqual(w, 0.5 + 1e-9)

    def test_infeasible_bounds_raise(self) -> None:
        with self.assertRaises(ValueError):
            project_weights([0.5, 0.5], min_weight=0.6, max_weight=1.0)
        with self.assertRaises(ValueError):
            project_weights([0.5, 0.5], min_weight=0.0, max_weight=0.4)
        with self.assertRaises(ValueError):
            project_weights([0.5, 0.5], min_weight=0.5, max_weight=0.2)

    def test_non_finite_input_sanitized(self) -> None:
        proj = project_weights([float("nan"), float("inf"), 0.5], 0.0, 1.0)
        self.assertAlmostEqual(sum(proj), 1.0, delta=1e-9)
        self.assertTrue(all(math.isfinite(w) for w in proj))


class TestPortfolioOptimizer(unittest.TestCase):
    def setUp(self) -> None:
        self.returns = _make_synthetic_returns()
        self.symbols = list(self.returns.keys())

    def test_all_five_methods_sum_to_one_and_json_safe(self) -> None:
        plans = [
            equal_weight(self.symbols, return_series=self.returns),
            inverse_volatility(self.returns),
            risk_parity(self.returns),
            min_variance(self.returns),
            max_sharpe(self.returns, risk_free_rate_annual=0.02),
        ]
        for plan in plans:
            _assert_valid_plan(self, plan, self.symbols)
            self.assertIsNotNone(plan.expected_volatility_annual)
            self.assertAlmostEqual(sum(plan.risk_contributions.values()), 1.0, delta=1e-5)

    def test_bounds_respected_across_optimizers(self) -> None:
        min_w, max_w = 0.10, 0.45
        for fn in (inverse_volatility, risk_parity, min_variance, max_sharpe):
            plan = fn(self.returns, min_weight=min_w, max_weight=max_w)
            _assert_valid_plan(self, plan, self.symbols, min_w=min_w, max_w=max_w)

    def test_risk_parity_equalizes_risk_contributions(self) -> None:
        plan = risk_parity(self.returns, tol=1e-10)
        _assert_valid_plan(self, plan, self.symbols)
        self.assertTrue(plan.converged)
        target_rc = 1.0 / len(self.symbols)
        for sym, rc in plan.risk_contributions.items():
            self.assertAlmostEqual(
                rc,
                target_rc,
                delta=1e-3,
                msg=f"Risk contribution for {sym} was {rc}, expected ~{target_rc}",
            )
        # Low-vol asset should get significantly more weight than high-vol asset.
        self.assertGreater(plan.weights["LOW_VOL"], plan.weights["HIGH_VOL"])

    def test_min_variance_beats_equal_weight(self) -> None:
        eq = equal_weight(self.symbols, return_series=self.returns)
        mv = min_variance(self.returns)
        _assert_valid_plan(self, mv, self.symbols)
        assert eq.expected_volatility_annual is not None
        assert mv.expected_volatility_annual is not None
        self.assertLessEqual(mv.expected_volatility_annual, eq.expected_volatility_annual + 1e-9)
        self.assertLess(mv.expected_volatility_annual, eq.expected_volatility_annual)

    def test_max_sharpe_beats_equal_weight(self) -> None:
        eq = equal_weight(self.symbols, return_series=self.returns, risk_free_rate_annual=0.02)
        mv = min_variance(self.returns, risk_free_rate_annual=0.02)
        ms = max_sharpe(self.returns, risk_free_rate_annual=0.02)
        _assert_valid_plan(self, ms, self.symbols)
        assert eq.expected_sharpe is not None
        assert mv.expected_sharpe is not None
        assert ms.expected_sharpe is not None
        self.assertGreaterEqual(ms.expected_sharpe, eq.expected_sharpe - 1e-9)
        self.assertGreater(ms.expected_sharpe, eq.expected_sharpe)
        self.assertGreaterEqual(ms.expected_sharpe, mv.expected_sharpe - 1e-6)
        # ALPHA_STAR has strong positive alpha and should outweigh low-Sharpe HIGH_VOL.
        self.assertGreater(ms.weights["ALPHA_STAR"], ms.weights["HIGH_VOL"])

    def test_edge_cases_empty_zero_vol_and_nan(self) -> None:
        empty_plan = min_variance({})
        self.assertEqual(empty_plan.weights, {})
        json.dumps(empty_plan.payload(), allow_nan=False)

        zero_vol = {"A": [0.0] * 20, "B": [0.0] * 20}
        for fn in (inverse_volatility, risk_parity, min_variance, max_sharpe):
            plan = fn(zero_vol)
            _assert_valid_plan(self, plan, ["A", "B"])
            self.assertEqual(plan.expected_volatility_annual, 0.0)
            self.assertIsNone(plan.expected_sharpe)

        noisy = {
            "A": [0.01, float("nan"), -0.005, 0.004, float("inf"), 0.003, -0.002],
            "B": [0.002, 0.001, 0.003, -0.001, 0.002, 0.004, -0.003],
        }
        plan = max_sharpe(noisy)
        _assert_valid_plan(self, plan, ["A", "B"])


class TestPortfolioRebalancer(unittest.TestCase):
    def _vn_spec(self, symbol: str) -> SymbolSpec:
        return SymbolSpec(
            symbol=symbol,
            min_qty=100.0,
            qty_step=100.0,
            max_qty=1_000_000.0,
            tick_size=100.0,
            contract_size=1.0,
            quote_currency="VND",
        )

    def test_vn_stock_lot_100_rounding_and_min_qty_skip(self) -> None:
        specs = {
            "HPG": self._vn_spec("HPG"),
            "FPT": self._vn_spec("FPT"),
            "VCB": self._vn_spec("VCB"),
        }
        caps = {sym: VN_STOCK_CAPABILITIES for sym in specs}
        # Total equity: 100,000,000 VND
        # HPG price 28,000: target 40% = 40M -> raw qty 1428.57 -> floor to 1400
        # FPT price 120,000: target 30% = 30M -> raw qty 250.0 -> floor to 200
        # VCB price 95,000: current 100 shares (9.5M = 9.5%), target 15% (15M) -> delta 5.5M -> raw qty 57.89 < 100 -> skipped
        plan = build_rebalance_plan(
            target_weights={"HPG": 0.40, "FPT": 0.30, "VCB": 0.15},
            current_positions={"HPG": 0.0, "FPT": 0.0, "VCB": 100.0},
            prices={"HPG": 28_000.0, "FPT": 120_000.0, "VCB": 95_000.0},
            total_equity=100_000_000.0,
            symbol_specs=specs,
            capabilities_by_symbol=caps,
            drift_threshold=0.02,
            reporting_currency="VND",
            provider_id="vnstock_ssi",
            account_id="acc_01",
        )

        orders_by_sym = {o.symbol: o for o in plan.orders}
        self.assertIn("HPG", orders_by_sym)
        self.assertEqual(orders_by_sym["HPG"].quantity, 1400.0)
        self.assertEqual(orders_by_sym["HPG"].side, "BUY")
        self.assertEqual(orders_by_sym["HPG"].action_hint, "open_or_add")

        self.assertIn("FPT", orders_by_sym)
        self.assertEqual(orders_by_sym["FPT"].quantity, 200.0)

        self.assertNotIn("VCB", orders_by_sym)
        skipped_vcb = [s for s in plan.skipped if s.get("symbol") == "VCB"]
        self.assertEqual(len(skipped_vcb), 1)
        self.assertEqual(skipped_vcb[0]["reason"], "below_min_qty")

        json.dumps(plan.payload(), allow_nan=False)

    def test_supports_short_false_blocks_and_caps_sells(self) -> None:
        specs = {
            "HPG": self._vn_spec("HPG"),
            "SSI": self._vn_spec("SSI"),
        }
        caps = {
            "HPG": VN_STOCK_CAPABILITIES,
            "SSI": VN_STOCK_CAPABILITIES,
        }
        # HPG: hold 500 shares, target -0.20 (would try to sell > 500) -> MUST cap at 500 & close_full!
        # SSI: hold 0 shares, target -0.10 (would open short) -> MUST skip with short_not_supported!
        plan = build_rebalance_plan(
            target_weights={"HPG": -0.20, "SSI": -0.10},
            current_positions={"HPG": 500.0, "SSI": 0.0},
            prices={"HPG": 30_000.0, "SSI": 25_000.0},
            total_equity=100_000_000.0,
            symbol_specs=specs,
            capabilities_by_symbol=caps,
            drift_threshold=0.01,
            reporting_currency="VND",
        )

        orders_by_sym = {o.symbol: o for o in plan.orders}
        self.assertIn("HPG", orders_by_sym)
        hpg_order = orders_by_sym["HPG"]
        self.assertEqual(hpg_order.side, "SELL")
        self.assertEqual(hpg_order.quantity, 500.0)
        self.assertEqual(hpg_order.action_hint, "close_full")
        self.assertTrue(
            any("short_not_supported" in w for w in hpg_order.warnings)
        )

        self.assertNotIn("SSI", orders_by_sym)
        skipped_ssi = [s for s in plan.skipped if s.get("symbol") == "SSI"]
        self.assertEqual(len(skipped_ssi), 1)
        self.assertEqual(skipped_ssi[0]["reason"], "short_not_supported")

    def test_supports_short_true_allows_short_open(self) -> None:
        plan = build_rebalance_plan(
            target_weights={"XAUUSD": -0.20},
            current_positions={"XAUUSD": 0.0},
            prices={"XAUUSD": 2000.0},
            total_equity=100_000.0,
            capabilities_by_symbol={"XAUUSD": MT5_CAPABILITIES},
            drift_threshold=0.02,
        )
        self.assertEqual(len(plan.orders), 1)
        self.assertEqual(plan.orders[0].side, "SELL")
        self.assertEqual(plan.orders[0].action_hint, "open_or_add")
        self.assertAlmostEqual(plan.orders[0].quantity, 10.0, delta=1e-6)
        # Opening a new short is not a close_partial/close_full adjustment.
        self.assertEqual(plan.to_portfolio_adjustment_payload(), {"changes": []})

    def test_drift_threshold_and_zero_equity(self) -> None:
        # Current weight = 51%, target = 50% -> drift = 1% < 2% threshold -> skipped.
        plan = build_rebalance_plan(
            target_weights={"BTCUSDT": 0.50},
            current_positions={"BTCUSDT": 1.02},
            prices={"BTCUSDT": 50_000.0},
            total_equity=100_000.0,
            drift_threshold=0.02,
        )
        self.assertFalse(plan.needs_rebalance)
        self.assertEqual(plan.orders, ())
        self.assertEqual(plan.skipped[0]["reason"], "below_drift_threshold")

        zero_eq = build_rebalance_plan(
            target_weights={"BTCUSDT": 0.50},
            current_positions={"BTCUSDT": 1.0},
            prices={"BTCUSDT": 50_000.0},
            total_equity=0.0,
        )
        self.assertFalse(zero_eq.needs_rebalance)
        self.assertEqual(zero_eq.orders, ())
        json.dumps(zero_eq.payload(), allow_nan=False)

    def test_positions_from_snapshots_and_proposal_payloads(self) -> None:
        snapshots = [
            CanonicalPosition(
                position_id="p1",
                symbol="AAPL",
                side="LONG",
                quantity=200.0,
                entry_price=190.0,
                current_price=200.0,
                stop_loss=None,
                take_profit=None,
                unrealized_pnl=2000.0,
            ),
            CanonicalPosition(
                position_id="p2",
                symbol="MSFT",
                side="LONG",
                quantity=100.0,
                entry_price=390.0,
                current_price=400.0,
                stop_loss=None,
                take_profit=None,
                unrealized_pnl=1000.0,
            ),
        ]
        pos_map = positions_from_snapshots(snapshots)
        self.assertEqual(pos_map, {"AAPL": 200.0, "MSFT": 100.0})

        # Total equity 100,000:
        # AAPL current = 40,000 (40%), target = 20% -> SELL 100 (close_partial)
        # MSFT current = 40,000 (40%), target = 0% -> SELL 100 (close_full)
        # NVDA current = 0 (0%), target = 50% -> BUY 500 (open_or_add)
        plan = build_rebalance_plan(
            target_weights={"AAPL": 0.20, "MSFT": 0.0, "NVDA": 0.50},
            current_positions=snapshots,
            prices={"AAPL": 200.0, "MSFT": 400.0, "NVDA": 100.0},
            total_equity=100_000.0,
            drift_threshold=0.02,
            reporting_currency="USD",
            provider_id="paper",
            account_id="main",
        )

        self.assertTrue(plan.needs_rebalance)
        adj_payload = plan.to_portfolio_adjustment_payload()
        changes = adj_payload["changes"]
        self.assertEqual(len(changes), 2)
        actions_by_sym = {c["symbol"]: c["action"] for c in changes}
        self.assertEqual(actions_by_sym["AAPL"], "close_partial")
        self.assertEqual(actions_by_sym["MSFT"], "close_full")

        # Verify compatibility with BE.agent_risk.ALLOWED_ADJUSTMENT_ACTIONS.
        try:
            from BE import agent_risk

            for c in changes:
                self.assertIn(c["action"], agent_risk.ALLOWED_ADJUSTMENT_ACTIONS)
            risk_res = agent_risk.evaluate_portfolio_adjustment(
                agent_risk.RiskPolicy(max_lot=500.0, require_sl=False),
                adj_payload,
            )
            self.assertTrue(risk_res["passed"], f"Unexpected risk violations: {risk_res}")
        except ImportError:
            pass

        live_payloads = plan.to_live_order_payloads()
        self.assertEqual(len(live_payloads), 1)
        buy = live_payloads[0]
        self.assertEqual(buy["symbol"], "NVDA")
        self.assertEqual(buy["side"], "BUY")
        self.assertEqual(buy["orderType"], "MARKET")
        self.assertEqual(buy["orderKind"], "MARKET")
        self.assertAlmostEqual(buy["quantity"], 500.0, delta=1e-6)
        self.assertEqual(buy["providerId"], "paper")
        self.assertEqual(buy["accountId"], "main")
        self.assertTrue(buy["rationale"])

        json.dumps(plan.payload(), allow_nan=False)
        json.dumps(adj_payload, allow_nan=False)
        json.dumps(live_payloads, allow_nan=False)


if __name__ == "__main__":
    unittest.main()
