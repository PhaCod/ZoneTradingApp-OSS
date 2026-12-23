"""Golden reference fixture tests for backtest PnL, fees, funding, Max Drawdown, and Sharpe.

All expected values in this module are independently hand-computed from first principles
inside helper constants/formulas (no circular calls to the SDK's metrics or engine) and
cross-validated against ``MultiAssetBacktester``:

1. 24/7 crypto spot (``BTCUSDT``, ``1d``, ``binance``) with percent commission fees.
2. US equity intraday (``AAPL``, ``1h``, ``alpaca``) with auto-inferred
   ``infer_periods_per_year() == 252 * 6.5 == 1638.0``.
3. Perpetual futures with causal ``funding_rates_by_symbol`` (``<= t``, ignoring future
   spikes) and fallback to ``funding_rate_8h`` prior to the first series timestamp.
4. ``fill_timing="next_open"`` vs ``"bar_close"`` exact entry/exit/PnL/Sharpe comparison.
5. Pending ``LIMIT`` and ``STOP`` orders rejected for ``InsufficientMarginError`` surfaced
   in ``MultiAssetBacktestResult.rejected_orders``.
"""

from __future__ import annotations

import math
import statistics
import unittest
from collections.abc import Sequence

from zonetrading_sdk.backtest.multi_asset import (
    BacktestContext,
    MultiAssetBacktestRequest,
    MultiAssetBacktester,
    infer_periods_per_year,
)
from zonetrading_sdk.models import OrderRequest, SymbolSpec
from zonetrading_sdk.ohlc.models import CanonicalBar


def _bar(
    ts: int,
    *,
    open_p: float,
    high: float,
    low: float,
    close_p: float,
    source: str,
    timeframe: str,
) -> CanonicalBar:
    return CanonicalBar(
        time_sec=ts,
        open=open_p,
        high=high,
        low=low,
        close=close_p,
        volume=1_000.0,
        source=source,
        timeframe=timeframe,
    )


def _reference_drawdown_and_sharpe(
    equities: Sequence[float],
    *,
    periods_per_year: float,
) -> tuple[float, float, float]:
    """Independent first-principles Max Drawdown (abs, %) and annualized Sharpe."""
    peak = equities[0]
    max_dd = 0.0
    max_dd_pct = 0.0
    for eq in equities:
        if eq > peak:
            peak = eq
        dd = peak - eq
        if dd > max_dd:
            max_dd = dd
        dd_pct = (dd / peak) * 100.0
        if dd_pct > max_dd_pct:
            max_dd_pct = dd_pct

    returns = [
        (equities[i] - equities[i - 1]) / equities[i - 1]
        for i in range(1, len(equities))
    ]
    mean_r = statistics.fmean(returns)
    std_r = statistics.stdev(returns)  # sample std (ddof=1)
    sharpe = (mean_r / std_r) * math.sqrt(float(periods_per_year))
    return max_dd, max_dd_pct, sharpe


class TestBacktestGoldenFixtures(unittest.TestCase):
    """Cross-validate MultiAssetBacktester outputs against hand-computed fixtures."""

    def test_fixture_1_crypto_spot_percent_commission(self) -> None:
        """Fixture 1: 24/7 crypto spot (BTCUSDT, 1d, binance) + 0.1% commission.

        Hand derivation (initial_balance=10000.0, leverage=1.0, commission_value=0.1%):
          t0 (close=100): BUY 20.0 BTC (notional=2000.0)
            open_comm = 2000.0 * 0.001 = 2.0
            balance   = 10000.0 - 2.0  = 9998.0
            unreal    = 0.0            -> equity[0] = 9998.0
          t1 (close=110): HOLD
            unreal    = (110 - 100) * 20 = +200.0 -> equity[1] = 10198.0 (peak)
          t2 (close=90):  HOLD
            unreal    = (90 - 100) * 20  = -200.0 -> equity[2] = 9798.0
            drawdown  = 10198.0 - 9798.0 = 400.0  (400 / 10198 * 100 = 3.9223377133%)
          t3 (close=120): SELL 20.0 BTC (reduce_only)
            gross_pnl  = (120 - 100) * 20 = +400.0
            close_comm = 2400.0 * 0.001   = 2.4
            total_comm = 2.0 + 2.4        = 4.4
            net_pnl    = 400.0 - 4.4      = 395.6
            balance    = 9998.0 + 400.0 - 2.4 = 10395.6 -> equity[3] = 10395.6
          t4 (close=130): FLAT
            balance    = 10395.6 -> equity[4] = 10395.6
        Periods/year: crypto 1d -> 365.0
        """
        t0 = 1_700_000_000
        step = 86_400
        bars = [
            _bar(t0 + 0 * step, open_p=100.0, high=101.0, low=99.0, close_p=100.0, source="binance", timeframe="1d"),
            _bar(t0 + 1 * step, open_p=100.0, high=111.0, low=99.0, close_p=110.0, source="binance", timeframe="1d"),
            _bar(t0 + 2 * step, open_p=110.0, high=110.0, low=89.0, close_p=90.0, source="binance", timeframe="1d"),
            _bar(t0 + 3 * step, open_p=90.0, high=121.0, low=90.0, close_p=120.0, source="binance", timeframe="1d"),
            _bar(t0 + 4 * step, open_p=120.0, high=131.0, low=119.0, close_p=130.0, source="binance", timeframe="1d"),
        ]

        expected_equities = [9998.0, 10198.0, 9798.0, 10395.6, 10395.6]
        expected_max_dd, expected_max_dd_pct, expected_sharpe = (
            _reference_drawdown_and_sharpe(expected_equities, periods_per_year=365.0)
        )

        def strategy(ctx: BacktestContext):
            n = len(ctx.history["BTCUSDT"])
            if n == 1:
                return [
                    OrderRequest(
                        client_order_id="f1-buy",
                        symbol="BTCUSDT",
                        side="BUY",
                        order_type="MARKET",
                        quantity=20.0,
                    )
                ]
            if n == 4 and ctx.positions:
                return [
                    OrderRequest(
                        client_order_id="f1-sell",
                        symbol="BTCUSDT",
                        side="SELL",
                        order_type="MARKET",
                        quantity=20.0,
                        reduce_only=True,
                    )
                ]
            return []

        res = MultiAssetBacktester().run(
            MultiAssetBacktestRequest(
                bars_by_symbol={"BTCUSDT": bars},
                initial_balance=10_000.0,
                leverage=1.0,
                commission_type="percent",
                commission_value=0.1,
                slippage_bps=0.0,
                default_spread_bps=0.0,
                funding_rate_8h=0.0,
            ),
            strategy,
        )

        self.assertEqual(len(res.trades), 1)
        trade = res.trades[0]
        self.assertLess(abs(trade["grossPnl"] - 400.0), 1e-6)
        self.assertLess(abs(trade["commission"] - 4.4), 1e-6)
        self.assertLess(abs(trade["swap"] - 0.0), 1e-6)
        self.assertLess(abs(trade["netPnl"] - 395.6), 1e-6)
        self.assertLess(abs(res.final_balance - 10395.6), 1e-6)
        self.assertLess(abs(res.final_equity - 10395.6), 1e-6)
        self.assertEqual(len(res.equity_curve), len(expected_equities))
        for pt, exp_eq in zip(res.equity_curve, expected_equities):
            self.assertLess(abs(pt["equity"] - exp_eq), 1e-6)

        self.assertLess(abs(res.metrics["netProfit"] - 395.6), 1e-6)
        self.assertLess(abs(res.metrics["maxDrawdown"] - expected_max_dd), 1e-4)
        self.assertLess(abs(res.metrics["maxDrawdownPct"] - expected_max_dd_pct), 1e-4)
        self.assertLess(abs(res.metrics["sharpe"] - expected_sharpe), 1e-4)

    def test_fixture_2_us_equity_intraday_1h_alpaca(self) -> None:
        """Fixture 2: US equity intraday (AAPL, 1h, source='alpaca').

        Verifies ``infer_periods_per_year`` returns ``252 * 6.5 = 1638.0`` and that
        annualized Sharpe uses ``sqrt(1638)`` when ``periods_per_year=None``.

        Hand derivation (initial_balance=20000.0, leverage=1.0, commission_value=0.05%):
          t0 (close=200): BUY 50.0 AAPL (notional=10000.0)
            open_comm = 10000.0 * 0.0005 = 5.0
            balance   = 19995.0          -> equity[0] = 19995.0
          t1 (close=210): HOLD
            unreal    = +500.0           -> equity[1] = 20495.0 (peak)
          t2 (close=195): HOLD
            unreal    = -250.0           -> equity[2] = 19745.0
            drawdown  = 20495.0 - 19745.0 = 750.0
          t3 (close=208): SELL 50.0 AAPL (reduce_only)
            gross_pnl  = (208 - 200) * 50 = +400.0
            close_comm = 10400.0 * 0.0005 = 5.2
            total_comm = 5.0 + 5.2        = 10.2
            net_pnl    = 400.0 - 10.2     = 389.8
            balance    = 19995.0 + 400.0 - 5.2 = 20389.8 -> equity[3] = 20389.8
          t4 (close=215): FLAT
            balance    = 20389.8 -> equity[4] = 20389.8
        """
        t0 = 1_700_055_000
        step = 3_600
        bars = [
            _bar(t0 + 0 * step, open_p=200.0, high=201.0, low=199.0, close_p=200.0, source="alpaca", timeframe="1h"),
            _bar(t0 + 1 * step, open_p=200.0, high=211.0, low=200.0, close_p=210.0, source="alpaca", timeframe="1h"),
            _bar(t0 + 2 * step, open_p=210.0, high=210.0, low=194.0, close_p=195.0, source="alpaca", timeframe="1h"),
            _bar(t0 + 3 * step, open_p=195.0, high=209.0, low=195.0, close_p=208.0, source="alpaca", timeframe="1h"),
            _bar(t0 + 4 * step, open_p=208.0, high=216.0, low=207.0, close_p=215.0, source="alpaca", timeframe="1h"),
        ]

        ppy = infer_periods_per_year({"AAPL": tuple(bars)})
        self.assertLess(abs(ppy - 1638.0), 1e-6)

        expected_equities = [19995.0, 20495.0, 19745.0, 20389.8, 20389.8]
        expected_max_dd, expected_max_dd_pct, expected_sharpe = (
            _reference_drawdown_and_sharpe(expected_equities, periods_per_year=1638.0)
        )

        def strategy(ctx: BacktestContext):
            n = len(ctx.history["AAPL"])
            if n == 1:
                return [
                    OrderRequest(
                        client_order_id="f2-buy",
                        symbol="AAPL",
                        side="BUY",
                        order_type="MARKET",
                        quantity=50.0,
                    )
                ]
            if n == 4 and ctx.positions:
                return [
                    OrderRequest(
                        client_order_id="f2-sell",
                        symbol="AAPL",
                        side="SELL",
                        order_type="MARKET",
                        quantity=50.0,
                        reduce_only=True,
                    )
                ]
            return []

        res = MultiAssetBacktester().run(
            MultiAssetBacktestRequest(
                bars_by_symbol={"AAPL": bars},
                initial_balance=20_000.0,
                leverage=1.0,
                commission_type="percent",
                commission_value=0.05,
                slippage_bps=0.0,
                default_spread_bps=0.0,
                periods_per_year=None,
            ),
            strategy,
        )

        self.assertEqual(len(res.trades), 1)
        trade = res.trades[0]
        self.assertLess(abs(trade["grossPnl"] - 400.0), 1e-6)
        self.assertLess(abs(trade["commission"] - 10.2), 1e-6)
        self.assertLess(abs(trade["netPnl"] - 389.8), 1e-6)
        self.assertLess(abs(res.final_balance - 20389.8), 1e-6)
        self.assertLess(abs(res.final_equity - 20389.8), 1e-6)
        for pt, exp_eq in zip(res.equity_curve, expected_equities):
            self.assertLess(abs(pt["equity"] - exp_eq), 1e-6)

        self.assertLess(abs(res.metrics["maxDrawdown"] - expected_max_dd), 1e-4)
        self.assertLess(abs(res.metrics["maxDrawdownPct"] - expected_max_dd_pct), 1e-4)
        self.assertLess(abs(res.metrics["sharpe"] - expected_sharpe), 1e-4)

    def test_fixture_3_perp_futures_causal_funding_and_fallback(self) -> None:
        """Fixture 3: Perp futures with causal funding_rates_by_symbol + fallback.

        Exact 8h boundaries: t0..t3 (step 28800s), plus future spike at t_future = t0 + 4*28800.
        funding_rate_8h = 0.001 (fallback)
        funding_rates_by_symbol = {"BTCUSDT": [(t2, 0.004), (t_future, 0.99)]}

        Hand derivation (initial_balance=10000.0, leverage=5.0, commission=0.0):
          t0 (close=100): BUY 10.0 BTC (notional=1000.0)
            no funding at t0 -> balance=10000.0, equity[0]=10000.0
          t1 (close=100): bucket advances; no series entry <= t1 -> fallback 0.001
            funding_1 = -10 * 100 * 0.001 = -1.0
            balance   = 9999.0, equity[1] = 9999.0
          t2 (close=120): bucket advances; causal entry <= t2 is (t2, 0.004)
            funding_2 = -10 * 120 * 0.004 = -4.8
            balance   = 9999.0 - 4.8 = 9994.2
            unreal    = (120 - 100) * 10 = +200.0 -> equity[2] = 10194.2 (peak)
          t3 (close=110): bucket advances; causal entry <= t3 is still (t2, 0.004)
            (future spike 0.99 at t_future > t3 MUST be ignored!)
            funding_3 = -10 * 110 * 0.004 = -4.4
            balance   = 9994.2 - 4.4 = 9989.8
            SELL 10.0 BTC (reduce_only) at close=110:
              gross_pnl  = (110 - 100) * 10 = +100.0
              total_swap = -1.0 - 4.8 - 4.4 = -10.2
              net_pnl    = 100.0 - 10.2     = 89.8
              balance    = 9989.8 + 100.0   = 10089.8 -> equity[3] = 10089.8
        Periods/year: crypto 8h bars -> 365 * (86400 / 28800) = 1095.0
        """
        t0 = 1_700_006_400
        self.assertEqual(t0 % 28800, 0)
        t1 = t0 + 28800
        t2 = t0 + 2 * 28800
        t3 = t0 + 3 * 28800
        t_future = t0 + 4 * 28800

        bars = [
            _bar(t0, open_p=100.0, high=100.0, low=100.0, close_p=100.0, source="binance", timeframe="8h"),
            _bar(t1, open_p=100.0, high=100.0, low=100.0, close_p=100.0, source="binance", timeframe="8h"),
            _bar(t2, open_p=100.0, high=120.0, low=100.0, close_p=120.0, source="binance", timeframe="8h"),
            _bar(t3, open_p=120.0, high=120.0, low=110.0, close_p=110.0, source="binance", timeframe="8h"),
        ]

        expected_equities = [10000.0, 9999.0, 10194.2, 10089.8]
        expected_max_dd, expected_max_dd_pct, expected_sharpe = (
            _reference_drawdown_and_sharpe(expected_equities, periods_per_year=1095.0)
        )

        def strategy(ctx: BacktestContext):
            if ctx.time_sec == t0:
                return [
                    OrderRequest(
                        client_order_id="f3-long",
                        symbol="BTCUSDT",
                        side="BUY",
                        order_type="MARKET",
                        quantity=10.0,
                    )
                ]
            if ctx.time_sec == t3 and ctx.positions:
                return [
                    OrderRequest(
                        client_order_id="f3-close",
                        symbol="BTCUSDT",
                        side="SELL",
                        order_type="MARKET",
                        quantity=10.0,
                        reduce_only=True,
                    )
                ]
            return []

        res = MultiAssetBacktester().run(
            MultiAssetBacktestRequest(
                bars_by_symbol={"BTCUSDT": bars},
                initial_balance=10_000.0,
                leverage=5.0,
                commission_value=0.0,
                slippage_bps=0.0,
                default_spread_bps=0.0,
                funding_rate_8h=0.001,
                funding_rates_by_symbol={
                    "BTCUSDT": [
                        (t2, 0.004),
                        (t_future, 0.99),
                    ]
                },
            ),
            strategy,
        )

        self.assertEqual(len(res.trades), 1)
        trade = res.trades[0]
        self.assertLess(abs(trade["grossPnl"] - 100.0), 1e-6)
        self.assertLess(abs(trade["commission"] - 0.0), 1e-6)
        self.assertLess(abs(trade["swap"] - (-10.2)), 1e-6)
        self.assertLess(abs(trade["netPnl"] - 89.8), 1e-6)
        self.assertLess(abs(res.final_balance - 10089.8), 1e-6)
        self.assertLess(abs(res.final_equity - 10089.8), 1e-6)
        for pt, exp_eq in zip(res.equity_curve, expected_equities):
            self.assertLess(abs(pt["equity"] - exp_eq), 1e-6)

        self.assertLess(abs(res.metrics["maxDrawdown"] - expected_max_dd), 1e-4)
        self.assertLess(abs(res.metrics["maxDrawdownPct"] - expected_max_dd_pct), 1e-4)
        self.assertLess(abs(res.metrics["sharpe"] - expected_sharpe), 1e-4)

    def test_fixture_4_fill_timing_next_open_vs_bar_close(self) -> None:
        """Fixture 4: Exact fill_timing='next_open' vs 'bar_close' comparison.

        Bars (BTCUSDT, 1d, binance, initial_balance=10000.0, commission=0.0):
          t0: open=100, close=105 -> signal BUY 10.0
          t1: open=112, close=114 -> hold
          t2: open=114, close=115 -> signal SELL 10.0 (reduce_only)
          t3: open=120, close=121 -> flat

        bar_close:
          entry=105.0 (t0), exit=115.0 (t2), net_pnl=+100.0
          equities = [10000.0, 10090.0, 10100.0, 10100.0]
        next_open:
          entry=112.0 (t1 open), exit=120.0 (t3 open), net_pnl=+80.0
          equities = [10000.0, 10020.0, 10030.0, 10080.0]
        Exact PnL difference: 100.0 - 80.0 = 20.0
        """
        t0 = 1_700_000_000
        step = 86_400
        bars = [
            _bar(t0 + 0 * step, open_p=100.0, high=106.0, low=99.0, close_p=105.0, source="binance", timeframe="1d"),
            _bar(t0 + 1 * step, open_p=112.0, high=115.0, low=110.0, close_p=114.0, source="binance", timeframe="1d"),
            _bar(t0 + 2 * step, open_p=114.0, high=116.0, low=112.0, close_p=115.0, source="binance", timeframe="1d"),
            _bar(t0 + 3 * step, open_p=120.0, high=122.0, low=118.0, close_p=121.0, source="binance", timeframe="1d"),
        ]

        close_eq = [10000.0, 10090.0, 10100.0, 10100.0]
        next_eq = [10000.0, 10020.0, 10030.0, 10080.0]
        close_dd, close_dd_pct, close_sharpe = _reference_drawdown_and_sharpe(close_eq, periods_per_year=365.0)
        next_dd, next_dd_pct, next_sharpe = _reference_drawdown_and_sharpe(next_eq, periods_per_year=365.0)

        def strategy(ctx: BacktestContext):
            n = len(ctx.history["BTCUSDT"])
            if n == 1:
                return [
                    OrderRequest(
                        client_order_id="f4-buy",
                        symbol="BTCUSDT",
                        side="BUY",
                        order_type="MARKET",
                        quantity=10.0,
                    )
                ]
            if n == 3 and ctx.positions:
                return [
                    OrderRequest(
                        client_order_id="f4-sell",
                        symbol="BTCUSDT",
                        side="SELL",
                        order_type="MARKET",
                        quantity=10.0,
                        reduce_only=True,
                    )
                ]
            return []

        bt = MultiAssetBacktester()
        res_close = bt.run(
            MultiAssetBacktestRequest(
                bars_by_symbol={"BTCUSDT": bars},
                initial_balance=10_000.0,
                leverage=1.0,
                commission_value=0.0,
                slippage_bps=0.0,
                default_spread_bps=0.0,
                fill_timing="bar_close",
            ),
            strategy,
        )
        res_next = bt.run(
            MultiAssetBacktestRequest(
                bars_by_symbol={"BTCUSDT": bars},
                initial_balance=10_000.0,
                leverage=1.0,
                commission_value=0.0,
                slippage_bps=0.0,
                default_spread_bps=0.0,
                fill_timing="next_open",
            ),
            strategy,
        )

        # bar_close assertions
        self.assertEqual(len(res_close.trades), 1)
        self.assertLess(abs(res_close.trades[0]["entryPrice"] - 105.0), 1e-6)
        self.assertLess(abs(res_close.trades[0]["exitPrice"] - 115.0), 1e-6)
        self.assertLess(abs(res_close.trades[0]["netPnl"] - 100.0), 1e-6)
        self.assertLess(abs(res_close.final_balance - 10100.0), 1e-6)
        self.assertLess(abs(res_close.final_equity - 10100.0), 1e-6)
        for pt, exp_eq in zip(res_close.equity_curve, close_eq):
            self.assertLess(abs(pt["equity"] - exp_eq), 1e-6)
        self.assertLess(abs(res_close.metrics["maxDrawdown"] - close_dd), 1e-4)
        self.assertLess(abs(res_close.metrics["maxDrawdownPct"] - close_dd_pct), 1e-4)
        self.assertLess(abs(res_close.metrics["sharpe"] - close_sharpe), 1e-4)

        # next_open assertions
        self.assertEqual(len(res_next.trades), 1)
        self.assertLess(abs(res_next.trades[0]["entryPrice"] - 112.0), 1e-6)
        self.assertLess(abs(res_next.trades[0]["exitPrice"] - 120.0), 1e-6)
        self.assertLess(abs(res_next.trades[0]["netPnl"] - 80.0), 1e-6)
        self.assertLess(abs(res_next.final_balance - 10080.0), 1e-6)
        self.assertLess(abs(res_next.final_equity - 10080.0), 1e-6)
        for pt, exp_eq in zip(res_next.equity_curve, next_eq):
            self.assertLess(abs(pt["equity"] - exp_eq), 1e-6)
        self.assertLess(abs(res_next.metrics["maxDrawdown"] - next_dd), 1e-4)
        self.assertLess(abs(res_next.metrics["maxDrawdownPct"] - next_dd_pct), 1e-4)
        self.assertLess(abs(res_next.metrics["sharpe"] - next_sharpe), 1e-4)

        # Exact difference between fill timings
        self.assertLess(abs((res_close.final_equity - res_next.final_equity) - 20.0), 1e-6)

    def test_fixture_5_pending_limit_and_stop_margin_rejections(self) -> None:
        """Fixture 5: Pending LIMIT and STOP orders rejected for InsufficientMarginError.

        Hand derivation (initial_balance=1000.0, leverage=1.0, commission=0.0):
          t0 (open=100, high=100, low=100, close=100):
            1. Submit LIMIT BUY 5.0 @ 95.0 (req_margin=475 <= 1000 -> accepted pending)
            2. Submit STOP  BUY 4.0 @ 105.0 (req_margin=420 <= 1000 -> accepted pending)
            3. Submit MARKET BUY 8.0 @ 100.0 (req_margin=800 <= 1000 -> fills; free_margin=200)
            equity[0] = 1000.0
          t1 (open=100, high=106, low=94, close=102):
            - LIMIT BUY triggers (low=94 <= 95): needs 475 > free=200 -> InsufficientMarginError
            - STOP  BUY triggers (high=106 >= 105): needs 420 > free=200 -> InsufficientMarginError
            - Open 8.0 BTC marked at close=102 -> unreal=+16.0 -> equity[1] = 1016.0 (peak)
          t2 (open=102, high=105, low=99, close=100):
            - Close 8.0 BTC (reduce_only) at close=100 -> net_pnl=0.0, equity[2] = 1000.0
            - drawdown = 1016.0 - 1000.0 = 16.0
        """
        t0 = 1_700_000_000
        step = 86_400
        t1 = t0 + step
        t2 = t0 + 2 * step
        spec = SymbolSpec(
            symbol="BTCUSDT",
            min_qty=0.1,
            qty_step=0.1,
            max_qty=1000.0,
            tick_size=0.1,
            contract_size=1.0,
        )
        bars = [
            _bar(t0, open_p=100.0, high=100.0, low=100.0, close_p=100.0, source="binance", timeframe="1d"),
            _bar(t1, open_p=100.0, high=106.0, low=94.0, close_p=102.0, source="binance", timeframe="1d"),
            _bar(t2, open_p=102.0, high=105.0, low=99.0, close_p=100.0, source="binance", timeframe="1d"),
        ]

        expected_equities = [1000.0, 1016.0, 1000.0]
        expected_max_dd, expected_max_dd_pct, expected_sharpe = (
            _reference_drawdown_and_sharpe(expected_equities, periods_per_year=365.0)
        )

        def strategy(ctx: BacktestContext):
            if ctx.time_sec == t0:
                return [
                    OrderRequest(
                        client_order_id="f5-lim-reject",
                        symbol="BTCUSDT",
                        side="BUY",
                        order_type="LIMIT",
                        quantity=5.0,
                        price=95.0,
                    ),
                    OrderRequest(
                        client_order_id="f5-stp-reject",
                        symbol="BTCUSDT",
                        side="BUY",
                        order_type="STOP",
                        quantity=4.0,
                        price=105.0,
                    ),
                    OrderRequest(
                        client_order_id="f5-mkt-fill",
                        symbol="BTCUSDT",
                        side="BUY",
                        order_type="MARKET",
                        quantity=8.0,
                    ),
                ]
            if ctx.time_sec == t2 and ctx.positions:
                return [
                    OrderRequest(
                        client_order_id="f5-mkt-close",
                        symbol="BTCUSDT",
                        side="SELL",
                        order_type="MARKET",
                        quantity=8.0,
                        reduce_only=True,
                    )
                ]
            return []

        res = MultiAssetBacktester().run(
            MultiAssetBacktestRequest(
                bars_by_symbol={"BTCUSDT": bars},
                symbol_specs={"BTCUSDT": spec},
                initial_balance=1_000.0,
                leverage=1.0,
                commission_value=0.0,
                slippage_bps=0.0,
                default_spread_bps=0.0,
            ),
            strategy,
        )

        self.assertEqual(len(res.rejected_orders), 2)
        by_id = {r["clientOrderId"]: r for r in res.rejected_orders}
        self.assertIn("f5-lim-reject", by_id)
        self.assertIn("f5-stp-reject", by_id)
        for cid, expected_type in (
            ("f5-lim-reject", "LIMIT"),
            ("f5-stp-reject", "STOP"),
        ):
            rej = by_id[cid]
            self.assertEqual(rej["orderType"], expected_type)
            self.assertEqual(rej["errorType"], "InsufficientMarginError")
            self.assertEqual(rej["code"], "INSUFFICIENT_MARGIN")
            self.assertEqual(rej["timeSec"], t1)

        self.assertEqual(len(res.trades), 1)
        self.assertLess(abs(res.trades[0]["netPnl"] - 0.0), 1e-6)
        self.assertLess(abs(res.final_balance - 1000.0), 1e-6)
        self.assertLess(abs(res.final_equity - 1000.0), 1e-6)
        for pt, exp_eq in zip(res.equity_curve, expected_equities):
            self.assertLess(abs(pt["equity"] - exp_eq), 1e-6)

        self.assertLess(abs(res.metrics["maxDrawdown"] - expected_max_dd), 1e-4)
        self.assertLess(abs(res.metrics["maxDrawdownPct"] - expected_max_dd_pct), 1e-4)
        self.assertLess(abs(res.metrics["sharpe"] - expected_sharpe), 1e-4)


if __name__ == "__main__":
    unittest.main()
