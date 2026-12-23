"""Unit tests for zero-dep quant library and standalone PaperEngine."""

from __future__ import annotations

import math
import time
import unittest

from zonetrading_sdk.errors import (
    InsufficientMarginError,
    InvalidQuantityError,
    OrderNotFoundError,
)
from zonetrading_sdk.models import OrderModifyRequest, OrderRequest, SymbolSpec
from zonetrading_sdk.paper import PaperEngine, PaperEngineConfig
from zonetrading_sdk.quant import (
    assess_overfit_risk,
    compute_performance_metrics,
    fixed_risk_pct,
    kelly_fraction,
    monte_carlo_drawdown,
    parameter_sweep,
    round_to_spec,
    split_is_oos,
    volatility_atr_sizing,
    walk_forward_windows,
)


def _assert_all_finite_or_none(test_case: unittest.TestCase, payload: dict) -> None:
    for key, value in payload.items():
        if isinstance(value, float):
            test_case.assertTrue(
                math.isfinite(value),
                f"Metric '{key}' was non-finite: {value!r}",
            )


class TestQuantMetrics(unittest.TestCase):
    def test_standard_metrics_and_excursions(self) -> None:
        trades = [
            {"pnl": 1000.0, "mfe": 1200.0, "mae": 200.0},
            {"pnl": -500.0, "mfe": 100.0, "mae": 600.0},
            {"pnl": -300.0, "mfe": 50.0, "mae": 350.0},
            {"pnl": 2000.0, "mfe": 2500.0, "mae": 150.0},
        ]
        equity_curve = [100000.0, 101000.0, 100500.0, 100200.0, 102200.0]

        m = compute_performance_metrics(
            trades, equity_curve, initial_capital=100000.0, periods_per_year=252
        )
        _assert_all_finite_or_none(self, m)

        self.assertAlmostEqual(m["netProfit"], 2200.0)
        self.assertAlmostEqual(m["netProfitPct"], 2.2)
        self.assertAlmostEqual(m["grossProfit"], 3000.0)
        self.assertAlmostEqual(m["grossLoss"], 800.0)
        self.assertEqual(m["totalTrades"], 4)
        self.assertEqual(m["winTrades"], 2)
        self.assertEqual(m["lossTrades"], 2)
        self.assertAlmostEqual(m["winRate"], 50.0)
        self.assertAlmostEqual(m["profitFactor"], 3.75)
        self.assertAlmostEqual(m["expectancy"], 550.0)
        self.assertAlmostEqual(m["maxDrawdown"], 800.0)
        self.assertAlmostEqual(m["maxDrawdownPct"], (800.0 / 101000.0) * 100.0)
        self.assertEqual(m["maxConsecutiveLosses"], 2)
        self.assertAlmostEqual(m["avgMfe"], (1200.0 + 100.0 + 50.0 + 2500.0) / 4.0)
        self.assertAlmostEqual(m["maxMfe"], 2500.0)
        self.assertAlmostEqual(m["avgMae"], (200.0 + 600.0 + 350.0 + 150.0) / 4.0)
        self.assertAlmostEqual(m["maxMae"], 600.0)
        self.assertIsNotNone(m["sharpe"])
        self.assertGreater(m["sharpe"], 0.0)
        self.assertIsNotNone(m["sortino"])
        self.assertGreater(m["sortino"], 0.0)
        self.assertIsNotNone(m["calmar"])
        self.assertGreater(m["calmar"], 0.0)

    def test_zero_trades_edge_case(self) -> None:
        m = compute_performance_metrics([], [], initial_capital=100000.0)
        _assert_all_finite_or_none(self, m)
        self.assertEqual(m["totalTrades"], 0)
        self.assertEqual(m["netProfit"], 0.0)
        self.assertEqual(m["winRate"], 0.0)
        self.assertEqual(m["profitFactor"], 0.0)
        self.assertEqual(m["maxDrawdown"], 0.0)
        self.assertEqual(m["sharpe"], 0.0)
        self.assertEqual(m["sortino"], 0.0)
        self.assertEqual(m["calmar"], 0.0)
        self.assertEqual(m["maxConsecutiveLosses"], 0)

    def test_zero_losses_and_zero_std_dev_never_nan_or_inf(self) -> None:
        # All winners -> no losses, no downside deviation, zero drawdown
        winners = [{"pnl": 500.0}, {"pnl": 500.0}, {"pnl": 500.0}]
        m_win = compute_performance_metrics(winners, None, initial_capital=10000.0)
        _assert_all_finite_or_none(self, m_win)
        self.assertIsNone(m_win["profitFactor"])
        self.assertIsNone(m_win["sortino"])
        self.assertIsNone(m_win["calmar"])
        self.assertEqual(m_win["maxConsecutiveLosses"], 0)

        # Flat equity -> 0 std dev
        m_flat = compute_performance_metrics(
            [], [10000.0, 10000.0, 10000.0, 10000.0], initial_capital=10000.0
        )
        _assert_all_finite_or_none(self, m_flat)
        self.assertEqual(m_flat["sharpe"], 0.0)
        self.assertEqual(m_flat["sortino"], 0.0)
        self.assertEqual(m_flat["calmar"], 0.0)


class TestQuantSizing(unittest.TestCase):
    def setUp(self) -> None:
        self.gold_spec = SymbolSpec(
            symbol="XAUUSD",
            min_qty=0.01,
            qty_step=0.01,
            max_qty=50.0,
            tick_size=0.01,
            contract_size=100.0,
        )

    def test_round_to_spec_floor_min_max(self) -> None:
        self.assertAlmostEqual(round_to_spec(0.129, self.gold_spec), 0.12)
        self.assertEqual(round_to_spec(0.009, self.gold_spec), 0.0)
        self.assertAlmostEqual(round_to_spec(75.5, self.gold_spec), 50.0)
        self.assertEqual(round_to_spec(-1.0, self.gold_spec), 0.0)

    def test_fixed_risk_pct(self) -> None:
        # Equity 100k, 1% risk = $1000; stop distance = 10.0, contract_size = 100 -> $1000/lot -> 1.0 lot
        qty = fixed_risk_pct(100000.0, 1.0, 2000.0, 1990.0, self.gold_spec)
        self.assertAlmostEqual(qty, 1.0)

        # Non-exact lot floors to 0.01 step: $1000 / (15 * 100) = 0.6666 -> 0.66
        qty2 = fixed_risk_pct(100000.0, 1.0, 2000.0, 1985.0, self.gold_spec)
        self.assertAlmostEqual(qty2, 0.66)

        # Zero stop distance -> 0.0
        self.assertEqual(fixed_risk_pct(100000.0, 1.0, 2000.0, 2000.0, self.gold_spec), 0.0)

    def test_kelly_fraction(self) -> None:
        # p=0.6, avg_win=200, avg_loss=100 -> b=2, full Kelly = 0.6 - 0.4/2 = 0.40 (40%)
        # Half Kelly = 20%, clamped to max_risk_pct=5.0
        self.assertAlmostEqual(
            kelly_fraction(0.6, 200.0, 100.0, fraction=0.5, max_risk_pct=5.0), 5.0
        )
        # Percentage form 55.0 works identically to 0.55:
        # p=0.55, b=1.0 -> full Kelly = 0.10 (10%), quarter Kelly = 2.5%
        self.assertAlmostEqual(
            kelly_fraction(55.0, 100.0, 100.0, fraction=0.25, max_risk_pct=5.0), 2.5
        )
        # Negative edge -> 0.0
        self.assertEqual(kelly_fraction(0.3, 100.0, 100.0), 0.0)

    def test_volatility_atr_sizing(self) -> None:
        # Equity 100k, 1% risk = $1000; ATR=5.0, mult=2.0 -> stop=10.0, contract=100 -> 1.0 lot
        qty = volatility_atr_sizing(100000.0, 1.0, 5.0, 2.0, self.gold_spec)
        self.assertAlmostEqual(qty, 1.0)


class TestQuantValidation(unittest.TestCase):
    def test_split_is_oos(self) -> None:
        bars = list(range(100))
        is_bars, oos_bars = split_is_oos(bars, in_sample_ratio=0.7)
        self.assertEqual(len(is_bars), 70)
        self.assertEqual(len(oos_bars), 30)
        self.assertEqual(is_bars + oos_bars, bars)

    def test_walk_forward_windows(self) -> None:
        bars = list(range(100))
        windows = walk_forward_windows(bars, num_windows=4, train_ratio=0.7)
        self.assertEqual(len(windows), 4)
        for idx, win in enumerate(windows):
            self.assertEqual(win["windowIndex"], idx)
            self.assertTrue(len(win["train"]) > 0)
            self.assertTrue(len(win["test"]) > 0)
            # Chronological: train ends right before test begins
            self.assertEqual(win["train"][-1] + 1, win["test"][0])

    def test_monte_carlo_drawdown_deterministic(self) -> None:
        pnls = [500.0, -300.0, -400.0, 700.0, -250.0, 600.0, -500.0, 400.0]
        mc1 = monte_carlo_drawdown(pnls, initial_capital=10000.0, simulations=500, seed=42)
        mc2 = monte_carlo_drawdown(pnls, initial_capital=10000.0, simulations=500, seed=42)
        self.assertEqual(mc1, mc2)
        self.assertEqual(mc1["simulations"], 500)
        self.assertLessEqual(mc1["medianDrawdownPct"], mc1["p95DrawdownPct"])
        self.assertLessEqual(mc1["p95DrawdownPct"], mc1["p99DrawdownPct"])
        self.assertLessEqual(mc1["p99DrawdownPct"], mc1["worstDrawdownPct"])
        self.assertGreater(mc1["p95DrawdownPct"], 0.0)

    def test_assess_overfit_risk_levels(self) -> None:
        # LOW: healthy trade counts, strong OOS PF, low degradation
        low = assess_overfit_risk(
            {"totalTrades": 100, "profitFactor": 1.8, "sharpe": 1.5},
            {"totalTrades": 50, "profitFactor": 1.6, "sharpe": 1.3},
            min_trades=30,
        )
        self.assertEqual(low["level"], "LOW")
        self.assertEqual(low["reasons"], [])

        # MEDIUM: only OOS trade count below min_trades
        med = assess_overfit_risk(
            {"totalTrades": 80, "profitFactor": 1.8, "sharpe": 1.5},
            {"totalTrades": 15, "profitFactor": 1.6, "sharpe": 1.3},
            min_trades=30,
        )
        self.assertEqual(med["level"], "MEDIUM")
        self.assertTrue(len(med["reasons"]) >= 1)

        # HIGH: low trades + OOS PF < 1.1 + >40% Sharpe degradation
        high = assess_overfit_risk(
            {"totalTrades": 100, "profitFactor": 2.5, "sharpe": 2.0},
            {"totalTrades": 20, "profitFactor": 0.95, "sharpe": 0.3},
            min_trades=30,
        )
        self.assertEqual(high["level"], "HIGH")
        self.assertGreaterEqual(high["score"], 60)
        self.assertGreaterEqual(len(high["reasons"]), 3)


class TestQuantSweep(unittest.TestCase):
    def test_max_combinations_truncation(self) -> None:
        grid = {"a": [1, 2, 3, 4], "b": [10, 20, 30, 40]}  # 16 combinations
        res = parameter_sweep(
            grid,
            lambda p: {"sharpe": float(p["a"] + p["b"])},
            max_combinations=5,
            timeout_sec=10.0,
        )
        self.assertEqual(res["evaluated"], 5)
        self.assertTrue(res["truncated"])
        self.assertFalse(res["timedOut"])

    def test_timeout_cap(self) -> None:
        def slow_eval(p: dict) -> dict:
            time.sleep(0.03)
            return {"sharpe": float(p["x"])}

        res = parameter_sweep(
            {"x": list(range(50))},
            slow_eval,
            max_combinations=50,
            timeout_sec=0.05,
        )
        self.assertTrue(res["timedOut"])
        self.assertLess(res["evaluated"], 50)

    def test_stability_plateau_beats_isolated_spike(self) -> None:
        # 1D grid where index 0 is an isolated spike (5.0 surrounded by 0.1),
        # while indices 3, 4, 5 form a stable interior plateau around 2.5.
        scores = {0: 5.0, 1: 0.1, 2: 0.1, 3: 2.5, 4: 2.6, 5: 2.5, 6: 0.2}
        res = parameter_sweep(
            {"period": [0, 1, 2, 3, 4, 5, 6]},
            lambda p: {"sharpe": scores[p["period"]]},
            max_combinations=20,
        )
        self.assertEqual(res["bestParams"], {"period": 0})
        self.assertAlmostEqual(res["bestScore"], 5.0)
        plateau = res["stabilityPlateau"]
        self.assertIsNotNone(plateau)
        self.assertEqual(plateau["centerParams"], {"period": 4})


class TestPaperEngine(unittest.TestCase):
    def setUp(self) -> None:
        self.btc_spec = SymbolSpec(
            symbol="BTCUSDT",
            min_qty=0.1,
            qty_step=0.1,
            max_qty=100.0,
            tick_size=0.5,
            contract_size=1.0,
        )

    def test_spread_slippage_and_commission_modes(self) -> None:
        # 1. Percent commission + default spread + tick & bps slippage
        cfg_pct = PaperEngineConfig(
            initial_balance=100000.0,
            leverage=10.0,
            commission_type="percent",
            commission_value=0.1,  # 0.1%
            slippage_ticks=2.0,  # 2 * 0.5 = $1.0
            slippage_bps=10.0,  # 0.1%
            default_spread_bps=20.0,  # 0.2% total spread (+/- 0.1% around mid)
        )
        eng = PaperEngine(cfg_pct)
        req = OrderRequest(
            client_order_id="c1",
            symbol="BTCUSDT",
            side="BUY",
            order_type="MARKET",
            quantity=1.0,
        )
        # Mid = 10000 -> bid=9990, ask=10010. Slip = 1.0 + 10010 * 0.001 = 11.01
        receipt = eng.place_order(req, {"price": 10000.0}, self.btc_spec)
        expected_fill = 10010.0 + 1.0 + (10010.0 * 0.001)
        self.assertAlmostEqual(receipt.avg_fill_price, expected_fill, places=6)
        self.assertAlmostEqual(receipt.commission, expected_fill * 0.001, places=6)

        # Close at mid = 10500 -> bid=10489.5, slip = 1.0 + 10489.5 * 0.001
        close_rec = eng.close_position(
            receipt.broker_order_id, None, {"price": 10500.0}, self.btc_spec
        )
        expected_exit = 10489.5 - (1.0 + 10489.5 * 0.001)
        self.assertAlmostEqual(close_rec.avg_fill_price, expected_exit, places=6)
        trades = eng.closed_trades()
        self.assertEqual(len(trades), 1)
        self.assertAlmostEqual(
            eng.snapshot().balance,
            100000.0 + trades[0]["netPnl"],
            places=6,
        )

        # 2. cash_per_lot commission
        eng_lot = PaperEngine(
            PaperEngineConfig(
                initial_balance=50000.0,
                leverage=10.0,
                commission_type="cash_per_lot",
                commission_value=7.0,
            )
        )
        rec_lot = eng_lot.place_order(
            OrderRequest(
                client_order_id="c2",
                symbol="BTCUSDT",
                side="BUY",
                order_type="MARKET",
                quantity=2.0,
            ),
            {"bid": 10000.0, "ask": 10000.0},
            self.btc_spec,
        )
        self.assertAlmostEqual(rec_lot.commission, 14.0)

        # 3. cash_per_order commission
        eng_ord = PaperEngine(
            PaperEngineConfig(
                initial_balance=50000.0,
                leverage=10.0,
                commission_type="cash_per_order",
                commission_value=5.0,
            )
        )
        rec_ord = eng_ord.place_order(
            OrderRequest(
                client_order_id="c3",
                symbol="BTCUSDT",
                side="BUY",
                order_type="MARKET",
                quantity=3.0,
            ),
            {"bid": 10000.0, "ask": 10000.0},
            self.btc_spec,
        )
        self.assertAlmostEqual(rec_ord.commission, 5.0)

    def test_margin_check_raises_insufficient_margin(self) -> None:
        eng = PaperEngine(
            PaperEngineConfig(initial_balance=1000.0, leverage=10.0)
        )
        # Buying 2.0 BTC @ 10000 = $20,000 notional -> $2,000 margin > $1,000 balance
        with self.assertRaises(InsufficientMarginError) as ctx:
            eng.place_order(
                OrderRequest(
                    client_order_id="m1",
                    symbol="BTCUSDT",
                    side="BUY",
                    order_type="MARKET",
                    quantity=2.0,
                ),
                {"bid": 10000.0, "ask": 10000.0},
                self.btc_spec,
            )
        self.assertEqual(ctx.exception.status_code, 400)

    def test_stop_out_liquidation(self) -> None:
        # Initial balance $1000, leverage 10x, stop-out at 50% margin level.
        # Buy 0.5 BTC @ 10000 -> notional $5000, used margin = $500.
        # Stop-out triggers when equity / 500 < 0.50 -> equity < $250 (loss > $750 -> price < $8500).
        eng = PaperEngine(
            PaperEngineConfig(
                initial_balance=1000.0,
                leverage=10.0,
                stop_out_margin_level_pct=50.0,
            )
        )
        eng.place_order(
            OrderRequest(
                client_order_id="so1",
                symbol="BTCUSDT",
                side="BUY",
                order_type="MARKET",
                quantity=0.5,
            ),
            {"bid": 10000.0, "ask": 10000.0},
            self.btc_spec,
        )
        self.assertEqual(len(eng.positions()), 1)

        # Drop price to 8400 -> unrealized PnL = -800, equity = 200, margin level = 40% < 50%
        mtm = eng.mark_to_market(
            {"BTCUSDT": {"bid": 8400.0, "ask": 8400.0}},
            {"BTCUSDT": self.btc_spec},
        )
        self.assertEqual(len(mtm["stoppedOutPositions"]), 1)
        self.assertEqual(mtm["stoppedOutPositions"][0]["exitReason"], "STOP_OUT")
        self.assertEqual(len(eng.positions()), 0)
        self.assertAlmostEqual(eng.snapshot().balance, 200.0)

    def test_crypto_funding_payment(self) -> None:
        eng = PaperEngine(
            PaperEngineConfig(
                initial_balance=50000.0,
                leverage=10.0,
                funding_rate_8h=0.0001,  # 0.01% per 8h
            )
        )
        # Open LONG 1.0 BTC and SHORT 0.5 BTC
        eng.place_order(
            OrderRequest(
                client_order_id="f1",
                symbol="BTCUSDT",
                side="BUY",
                order_type="MARKET",
                quantity=1.0,
            ),
            {"bid": 50000.0, "ask": 50000.0},
            self.btc_spec,
        )
        eng.place_order(
            OrderRequest(
                client_order_id="f2",
                symbol="BTCUSDT",
                side="SELL",
                order_type="MARKET",
                quantity=0.5,
            ),
            {"bid": 50000.0, "ask": 50000.0},
            self.btc_spec,
        )

        # Positive funding rate: LONG pays 50000 * 0.0001 = -5.0, SHORT receives 25000 * 0.0001 = +2.5 -> net -2.5
        net_funding = eng.apply_funding("BTCUSDT", mark_price=50000.0)
        self.assertAlmostEqual(net_funding, -2.5)
        self.assertAlmostEqual(eng.snapshot().balance, 50000.0 - 2.5)

        positions_by_side = {p.side: p for p in eng.positions()}
        self.assertAlmostEqual(positions_by_side["LONG"].swap, -5.0)
        self.assertAlmostEqual(positions_by_side["SHORT"].swap, 2.5)

    def test_partial_close_dust_guard(self) -> None:
        # min_qty = 0.1, qty_step = 0.05 so we can attempt a step-aligned close leaving 0.05 dust (< 0.1)
        spec = SymbolSpec(
            symbol="ETHUSDT",
            min_qty=0.1,
            qty_step=0.05,
            max_qty=100.0,
            tick_size=0.1,
            contract_size=1.0,
        )
        eng = PaperEngine(PaperEngineConfig(initial_balance=50000.0, leverage=10.0))
        rec = eng.place_order(
            OrderRequest(
                client_order_id="d1",
                symbol="ETHUSDT",
                side="BUY",
                order_type="MARKET",
                quantity=0.20,
            ),
            {"bid": 2000.0, "ask": 2000.0},
            spec,
        )

        # Closing 0.15 leaves 0.05 remaining which is > 0 and < min_qty (0.1) -> MUST raise InvalidQuantityError (422)
        with self.assertRaises(InvalidQuantityError) as ctx:
            eng.close_position(
                rec.broker_order_id, 0.15, {"bid": 2050.0, "ask": 2050.0}, spec
            )
        self.assertEqual(ctx.exception.status_code, 422)

        # Closing 0.10 leaves 0.10 remaining (>= min_qty) -> succeeds!
        part_rec = eng.close_position(
            rec.broker_order_id, 0.10, {"bid": 2050.0, "ask": 2050.0}, spec
        )
        self.assertEqual(part_rec.status, "PARTIAL")
        self.assertAlmostEqual(eng.positions()[0].quantity, 0.10)

    def test_pending_limit_modify_cancel_and_sl_tp(self) -> None:
        eng = PaperEngine(PaperEngineConfig(initial_balance=50000.0, leverage=10.0))
        # Place BUY LIMIT at 9500 with SL=9000, TP=10500
        lim_rec = eng.place_order(
            OrderRequest(
                client_order_id="l1",
                symbol="BTCUSDT",
                side="BUY",
                order_type="LIMIT",
                quantity=0.5,
                price=9500.0,
                stop_loss=9000.0,
                take_profit=10500.0,
            ),
            {"bid": 10000.0, "ask": 10000.0},
            self.btc_spec,
        )
        self.assertEqual(lim_rec.status, "PENDING")
        self.assertEqual(len(eng.open_orders()), 1)

        # Modify pending order price to 9600
        eng.modify_order(
            lim_rec.broker_order_id,
            OrderModifyRequest(price=9600.0, fields_set=frozenset({"price"})),
        )
        self.assertAlmostEqual(eng.open_orders()[0].price, 9600.0)

        # Trigger limit fill via mark_to_market
        mtm1 = eng.mark_to_market(
            {"BTCUSDT": {"bid": 9590.0, "ask": 9595.0}},
            {"BTCUSDT": self.btc_spec},
        )
        self.assertEqual(len(mtm1["filledOrders"]), 1)
        self.assertEqual(len(eng.open_orders()), 0)
        self.assertEqual(len(eng.positions()), 1)

        # Trigger TP at 10500
        mtm2 = eng.mark_to_market(
            {"BTCUSDT": {"bid": 10510.0, "ask": 10515.0}},
            {"BTCUSDT": self.btc_spec},
        )
        self.assertEqual(len(mtm2["closedPositions"]), 1)
        self.assertEqual(mtm2["closedPositions"][0]["exitReason"], "TAKE_PROFIT")
        self.assertEqual(len(eng.positions()), 0)

        # Cancel a pending order and verify OrderNotFoundError on duplicate cancel
        stop_rec = eng.place_order(
            OrderRequest(
                client_order_id="s1",
                symbol="BTCUSDT",
                side="SELL",
                order_type="STOP",
                quantity=0.5,
                price=9000.0,
            ),
            {"bid": 10000.0, "ask": 10000.0},
            self.btc_spec,
        )
        can_rec = eng.cancel_order(stop_rec.broker_order_id)
        self.assertEqual(can_rec.status, "CANCELLED")
        with self.assertRaises(OrderNotFoundError):
            eng.cancel_order(stop_rec.broker_order_id)


if __name__ == "__main__":
    unittest.main()
