"""Unit tests for the 4 backtest accuracy audit fixes.

1. [P1] fill_timing="bar_close" | "next_open" on MultiAssetBacktestRequest.
2. [P2] Auto-inferred periods_per_year by timeframe & market when periods_per_year=None.
3. [P2] Causal funding_rates_by_symbol lookup (<= t) with fallback to funding_rate_8h.
4. [P3] PaperEngine.mark_to_market() records rejected pending LIMIT/STOP orders on
   InsufficientMarginError and MultiAssetBacktester surfaces them in rejected_orders.
"""

from __future__ import annotations

import unittest

from zonetrading_sdk.backtest.multi_asset import (
    BacktestContext,
    MultiAssetBacktestRequest,
    MultiAssetBacktester,
    infer_periods_per_year,
)
from zonetrading_sdk.models import OrderRequest, SymbolSpec
from zonetrading_sdk.ohlc.models import CanonicalBar
from zonetrading_sdk.paper.engine import PaperEngine, PaperEngineConfig


def _make_bar(
    ts: int,
    *,
    open_p: float,
    high: float,
    low: float,
    close_p: float,
    source: str = "binance",
    timeframe: str = "1d",
) -> CanonicalBar:
    return CanonicalBar(
        time_sec=ts,
        open=open_p,
        high=high,
        low=low,
        close=close_p,
        volume=100.0,
        source=source,
        timeframe=timeframe,
    )


class TestFillTimingNextOpen(unittest.TestCase):
    def test_market_order_fills_at_close_by_default_and_next_open_when_enabled(self) -> None:
        bars = [
            _make_bar(1_700_000_000, open_p=100.0, high=106.0, low=99.0, close_p=105.0),
            _make_bar(1_700_086_400, open_p=112.0, high=115.0, low=110.0, close_p=114.0),
            _make_bar(1_700_172_800, open_p=114.0, high=116.0, low=112.0, close_p=115.0),
            _make_bar(1_700_259_200, open_p=120.0, high=121.0, low=119.0, close_p=120.0),
        ]

        def buy_first_close_second(ctx: BacktestContext):
            if len(ctx.history["BTCUSDT"]) == 1:
                return [
                    OrderRequest(
                        client_order_id="entry-1",
                        symbol="BTCUSDT",
                        side="BUY",
                        order_type="MARKET",
                        quantity=1.0,
                    )
                ]
            if len(ctx.history["BTCUSDT"]) == 3 and ctx.positions:
                return [
                    OrderRequest(
                        client_order_id="exit-1",
                        symbol="BTCUSDT",
                        side="SELL",
                        order_type="MARKET",
                        quantity=1.0,
                        reduce_only=True,
                    )
                ]
            return []

        bt = MultiAssetBacktester()
        res_close = bt.run(
            MultiAssetBacktestRequest(
                bars_by_symbol={"BTCUSDT": bars},
                initial_balance=10_000.0,
                commission_value=0.0,
                slippage_bps=0.0,
                default_spread_bps=0.0,
                fill_timing="bar_close",
            ),
            buy_first_close_second,
        )
        res_next = bt.run(
            MultiAssetBacktestRequest(
                bars_by_symbol={"BTCUSDT": bars},
                initial_balance=10_000.0,
                commission_value=0.0,
                slippage_bps=0.0,
                default_spread_bps=0.0,
                fill_timing="next_open",
            ),
            buy_first_close_second,
        )

        self.assertEqual(len(res_close.trades), 1)
        self.assertAlmostEqual(res_close.trades[0]["entryPrice"], 105.0, places=6)
        self.assertAlmostEqual(res_close.trades[0]["exitPrice"], 115.0, places=6)
        self.assertEqual(len(res_next.trades), 1)
        self.assertAlmostEqual(res_next.trades[0]["entryPrice"], 112.0, places=6)
        self.assertAlmostEqual(res_next.trades[0]["exitPrice"], 120.0, places=6)

    def test_invalid_fill_timing_raises_value_error(self) -> None:
        bars = [_make_bar(1_700_000_000, open_p=100.0, high=101.0, low=99.0, close_p=100.0)]
        with self.assertRaises(ValueError):
            MultiAssetBacktester().run(
                MultiAssetBacktestRequest(
                    bars_by_symbol={"BTCUSDT": bars},
                    fill_timing="bad_mode",  # type: ignore[arg-type]
                ),
                lambda _ctx: [],
            )


class TestInferPeriodsPerYear(unittest.TestCase):
    def test_infers_crypto_and_equities_daily_and_intraday(self) -> None:
        crypto_1d = tuple(
            _make_bar(1_700_000_000 + i * 86_400, open_p=100, high=101, low=99, close_p=100, source="binance", timeframe="1d")
            for i in range(4)
        )
        crypto_1h = tuple(
            _make_bar(1_700_000_000 + i * 3_600, open_p=100, high=101, low=99, close_p=100, source="binance", timeframe="1h")
            for i in range(4)
        )
        eq_1d = tuple(
            _make_bar(1_700_000_000 + i * 86_400, open_p=100, high=101, low=99, close_p=100, source="alpaca", timeframe="1d")
            for i in range(4)
        )
        eq_1h = tuple(
            _make_bar(1_700_000_000 + i * 3_600, open_p=100, high=101, low=99, close_p=100, source="alpaca", timeframe="1h")
            for i in range(4)
        )

        self.assertAlmostEqual(infer_periods_per_year({"BTCUSDT": crypto_1d}), 365.0, places=6)
        self.assertAlmostEqual(infer_periods_per_year({"BTCUSDT": crypto_1h}), 365.0 * 24.0, places=6)
        self.assertAlmostEqual(infer_periods_per_year({"AAPL": eq_1d}), 252.0, places=6)
        self.assertAlmostEqual(infer_periods_per_year({"AAPL": eq_1h}), 252.0 * 6.5, places=6)


class TestCausalFundingRatesBySymbol(unittest.TestCase):
    def test_causal_lookup_and_fallback_to_funding_rate_8h(self) -> None:
        # Three exact 8h boundaries: bucket 0, bucket 1, bucket 2
        t0 = 1_700_006_400  # divisible by 28800
        self.assertEqual(t0 % 28800, 0)
        t1 = t0 + 28800
        t2 = t0 + 2 * 28800
        t_future = t0 + 3 * 28800

        bars = [
            _make_bar(t0, open_p=100.0, high=100.0, low=100.0, close_p=100.0),
            _make_bar(t1, open_p=100.0, high=100.0, low=100.0, close_p=100.0),
            _make_bar(t2, open_p=100.0, high=100.0, low=100.0, close_p=100.0),
        ]

        def open_long_at_t0(ctx: BacktestContext):
            if ctx.time_sec == t0:
                return [
                    OrderRequest(
                        client_order_id="long-1",
                        symbol="BTCUSDT",
                        side="BUY",
                        order_type="MARKET",
                        quantity=10.0,  # notional = 1000
                    )
                ]
            return []

        res = MultiAssetBacktester().run(
            MultiAssetBacktestRequest(
                bars_by_symbol={"BTCUSDT": bars},
                initial_balance=10_000.0,
                leverage=10.0,
                commission_value=0.0,
                funding_rate_8h=0.001,  # fallback at t1 (before first series entry at t2)
                funding_rates_by_symbol={
                    "BTCUSDT": [
                        (t2, 0.005),       # active at t2
                        (t_future, 0.50),  # future rate MUST NOT affect t1 or t2
                    ]
                },
            ),
            open_long_at_t0,
        )

        # Notional = 1000:
        # - t1 pays fallback 0.001 -> -1.0
        # - t2 pays causal 0.005 -> -5.0
        # Total funding deducted = -6.0 (future 0.50 rate ignored!)
        self.assertAlmostEqual(res.final_balance, 10_000.0 - 6.0, places=6)


class TestRejectedPendingOrdersOnInsufficientMargin(unittest.TestCase):
    def test_mark_to_market_and_backtester_record_margin_rejections(self) -> None:
        spec = SymbolSpec(
            symbol="BTCUSDT",
            min_qty=0.1,
            qty_step=0.1,
            max_qty=1000.0,
            tick_size=0.1,
            contract_size=1.0,
        )
        engine = PaperEngine(
            PaperEngineConfig(initial_balance=1_000.0, leverage=1.0, commission_value=0.0)
        )
        # Place pending LIMIT buy of 5.0 BTC at 95 first (free margin=1000 >= 475),
        # then open a 9.0 BTC market buy at 100 (free margin drops to 100 < 475).
        engine.place_order(
            OrderRequest(
                client_order_id="lim-reject-1",
                symbol="BTCUSDT",
                side="BUY",
                order_type="LIMIT",
                quantity=5.0,
                price=95.0,
            ),
            {"close": 100.0, "high": 100.0, "low": 100.0},
            spec,
        )
        engine.place_order(
            OrderRequest(
                client_order_id="m1",
                symbol="BTCUSDT",
                side="BUY",
                order_type="MARKET",
                quantity=9.0,
            ),
            {"close": 100.0, "high": 100.0, "low": 100.0},
            spec,
        )
        mtm = engine.mark_to_market({"BTCUSDT": {"close": 94.0, "high": 96.0, "low": 93.0}})
        self.assertEqual(len(mtm["filledOrders"]), 0)
        self.assertEqual(len(mtm["rejectedOrders"]), 1)
        self.assertEqual(mtm["rejectedOrders"][0]["clientOrderId"], "lim-reject-1")
        self.assertEqual(mtm["rejectedOrders"][0]["errorType"], "InsufficientMarginError")

        # Also verify propagation into MultiAssetBacktestResult.rejected_orders
        bars = [
            _make_bar(1_700_000_000, open_p=100.0, high=100.0, low=100.0, close_p=100.0),
            _make_bar(1_700_086_400, open_p=95.0, high=96.0, low=93.0, close_p=94.0),
        ]

        def submit_limit(ctx: BacktestContext):
            if len(ctx.history["BTCUSDT"]) == 1:
                return [
                    OrderRequest(
                        client_order_id="bt-lim-1",
                        symbol="BTCUSDT",
                        side="BUY",
                        order_type="LIMIT",
                        quantity=5.0,
                        price=95.0,
                    ),
                    OrderRequest(
                        client_order_id="bt-m1",
                        symbol="BTCUSDT",
                        side="BUY",
                        order_type="MARKET",
                        quantity=9.0,
                    ),
                ]
            return []

        res = MultiAssetBacktester().run(
            MultiAssetBacktestRequest(
                bars_by_symbol={"BTCUSDT": bars},
                symbol_specs={"BTCUSDT": spec},
                initial_balance=1_000.0,
                leverage=1.0,
                commission_value=0.0,
            ),
            submit_limit,
        )
        self.assertTrue(any(r.get("clientOrderId") == "bt-lim-1" for r in res.rejected_orders))


if __name__ == "__main__":
    unittest.main()
