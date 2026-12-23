"""Tests for MultiAssetBacktester and HistoricalBarCache."""

from __future__ import annotations

import builtins
import json
import math
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from zonetrading_sdk.backtest import (
    BacktestContext,
    MultiAssetBacktester,
    MultiAssetBacktestRequest,
    MultiAssetBacktestResult,
)
from zonetrading_sdk.models import OrderRequest, SymbolSpec
from zonetrading_sdk.ohlc.models import CanonicalBar
from zonetrading_sdk.storage import HistoricalBarCache


def _make_series(
    *,
    start_sec: int = 1_700_000_000,
    step_sec: int = 86_400,
    count: int = 40,
    base_price: float = 100.0,
    drift: float = 0.004,
    wave_amp: float = 0.015,
    phase: float = 0.0,
    source: str = "synthetic",
    timeframe: str = "1d",
) -> list[CanonicalBar]:
    bars: list[CanonicalBar] = []
    price = float(base_price)
    for i in range(count):
        ts = start_sec + i * step_sec
        ret = drift + wave_amp * math.sin((i + phase) * 0.65)
        open_p = price
        close_p = max(1.0, price * (1.0 + ret))
        high_p = max(open_p, close_p) * 1.008
        low_p = min(open_p, close_p) * 0.992
        bars.append(
            CanonicalBar(
                time_sec=ts,
                open=round(open_p, 4),
                high=round(high_p, 4),
                low=round(low_p, 4),
                close=round(close_p, 4),
                volume=10_000.0 + (i * 150.0),
                source=source,
                timeframe=timeframe,
                closed=True,
            )
        )
        price = close_p
    return bars


class TestMultiAssetBacktester(unittest.TestCase):
    def _five_symbol_universe(self, count: int = 45) -> dict[str, list[CanonicalBar]]:
        return {
            "AAPL": _make_series(count=count, base_price=150.0, drift=0.004, phase=0.0),
            "MSFT": _make_series(count=count, base_price=300.0, drift=0.003, phase=0.7),
            "GOOG": _make_series(count=count, base_price=120.0, drift=0.002, phase=1.4),
            "AMZN": _make_series(count=count, base_price=140.0, drift=0.005, phase=2.1),
            "NVDA": _make_series(count=count, base_price=400.0, drift=0.006, phase=2.8),
        }

    def test_five_symbols_shared_equity_no_lookahead_and_reports(self) -> None:
        bars_by_symbol = self._five_symbol_universe(count=45)
        benchmark_bars = _make_series(
            count=45, base_price=500.0, drift=0.003, wave_amp=0.01, phase=0.3
        )
        step_counter = {"n": 0}
        opened_symbols: set[str] = set()

        def strategy(ctx: BacktestContext) -> list[OrderRequest]:
            step_counter["n"] += 1
            # Strictly verify zero look-ahead across all symbols
            for sym, hist in ctx.history.items():
                if hist:
                    self.assertLessEqual(hist[-1].time_sec, ctx.time_sec)
                    self.assertEqual(hist[-1].time_sec, ctx.latest_bars[sym].time_sec)

            orders: list[OrderRequest] = []
            # Step 1: open a position in all 5 symbols sharing the same account
            if step_counter["n"] == 2:
                for idx, sym in enumerate(sorted(ctx.latest_bars.keys())):
                    price = ctx.latest_bars[sym].close
                    qty = round(10_000.0 / price, 2)
                    opened_symbols.add(sym)
                    orders.append(
                        OrderRequest(
                            client_order_id=f"open-{sym}-{idx}",
                            symbol=sym,
                            side="BUY",
                            order_type="MARKET",
                            quantity=qty,
                        )
                    )
            # Step 25: close half of each position via reduce_only
            elif step_counter["n"] == 25:
                for pos in ctx.positions:
                    orders.append(
                        OrderRequest(
                            client_order_id=f"trim-{pos.symbol}",
                            symbol=pos.symbol,
                            side="SELL",
                            order_type="MARKET",
                            quantity=round(pos.quantity / 2.0, 2),
                            reduce_only=True,
                        )
                    )
            return orders

        req = MultiAssetBacktestRequest(
            bars_by_symbol=bars_by_symbol,
            initial_balance=100_000.0,
            leverage=1.0,
            commission_type="percent",
            commission_value=0.05,
            slippage_bps=1.0,
            default_spread_bps=2.0,
            benchmark_bars=benchmark_bars,
            periods_per_year=252.0,
            trials=5,
        )

        result = MultiAssetBacktester().run(req, strategy)
        self.assertIsInstance(result, MultiAssetBacktestResult)
        self.assertEqual(len(result.symbols), 5)
        self.assertEqual(opened_symbols, set(bars_by_symbol.keys()))
        self.assertEqual(result.bar_count, 45)
        self.assertEqual(len(result.equity_curve), 45)
        self.assertEqual(len(result.rejected_orders), 0)
        self.assertEqual(len(result.trades), 5)
        self.assertGreater(result.final_equity, 0.0)

        # Shared margin & equity check: after opening ~50k across 5 symbols, freeMargin < equity
        eq_pt = result.equity_curve[1]
        self.assertLess(eq_pt["freeMargin"], eq_pt["equity"])
        self.assertAlmostEqual(
            eq_pt["equity"] - eq_pt["freeMargin"], 50_000.0, delta=1_500.0
        )

        # Analytics reports populated
        self.assertIsNotNone(result.benchmark_report)
        assert result.benchmark_report is not None
        self.assertGreater(result.benchmark_report.observations, 30)

        self.assertIsNotNone(result.risk_report)
        assert result.risk_report is not None
        self.assertEqual(len(result.risk_report.symbols), 5)
        self.assertAlmostEqual(sum(result.risk_report.weights.values()), 1.0, places=6)

        self.assertIn("level", result.overfit_risk)
        self.assertIn("score", result.overfit_risk)
        self.assertIn("deflatedSharpe", result.overfit_risk)
        dsr = result.overfit_risk["deflatedSharpe"]
        self.assertEqual(dsr["trials"], 5)
        self.assertGreaterEqual(dsr["deflatedSharpeProb"], 0.0)
        self.assertLessEqual(dsr["deflatedSharpeProb"], 1.0)

        # Strict JSON serialization with allow_nan=False
        serialized = json.dumps(result.payload(), allow_nan=False)
        self.assertIsInstance(serialized, str)
        self.assertGreater(len(serialized), 200)

    def test_margin_exhaustion_rejects_orders_without_crashing(self) -> None:
        bars_by_symbol = self._five_symbol_universe(count=15)
        submitted_once = {"done": False}

        def greedy_strategy(ctx: BacktestContext) -> list[OrderRequest]:
            if submitted_once["done"]:
                return []
            submitted_once["done"] = True
            # Each order requires ~$60,000 margin on a $100,000 1x account -> only 1st fills, 4 reject
            orders: list[OrderRequest] = []
            for sym in sorted(ctx.latest_bars.keys()):
                price = ctx.latest_bars[sym].close
                qty = round(60_000.0 / price, 2)
                orders.append(
                    OrderRequest(
                        client_order_id=f"huge-{sym}",
                        symbol=sym,
                        side="BUY",
                        order_type="MARKET",
                        quantity=qty,
                    )
                )
            # Also include an invalid quantity order to verify rejection handling
            orders.append(
                OrderRequest(
                    client_order_id="bad-qty",
                    symbol="AAPL",
                    side="BUY",
                    order_type="MARKET",
                    quantity=-5.0,
                )
            )
            return orders

        req = MultiAssetBacktestRequest(
            bars_by_symbol=bars_by_symbol,
            initial_balance=100_000.0,
            leverage=1.0,
            benchmark_symbol="AAPL",
        )
        result = MultiAssetBacktester().run(req, greedy_strategy)
        self.assertEqual(result.bar_count, 15)
        # 4 margin rejections + 1 invalid quantity rejection
        self.assertEqual(len(result.rejected_orders), 5)
        margin_rejections = [
            r for r in result.rejected_orders if r["errorType"] == "InsufficientMarginError"
        ]
        qty_rejections = [
            r for r in result.rejected_orders if r["errorType"] == "InvalidQuantityError"
        ]
        self.assertEqual(len(margin_rejections), 4)
        self.assertEqual(len(qty_rejections), 1)
        self.assertIsNotNone(result.benchmark_report)
        json.dumps(result.payload(), allow_nan=False)

    def test_deterministic_reproducibility(self) -> None:
        bars_by_symbol = self._five_symbol_universe(count=30)

        def make_strategy():
            def strategy(ctx: BacktestContext) -> list[OrderRequest]:
                orders: list[OrderRequest] = []
                # Buy on bar 3, close on bar 18
                aapl_len = len(ctx.history["AAPL"])
                if aapl_len == 3:
                    for sym in ("AAPL", "MSFT", "NVDA"):
                        orders.append(
                            OrderRequest(
                                client_order_id=f"entry-{sym}",
                                symbol=sym,
                                side="BUY",
                                order_type="MARKET",
                                quantity=10.0,
                            )
                        )
                elif aapl_len == 18:
                    for pos in ctx.positions:
                        orders.append(
                            OrderRequest(
                                client_order_id=f"exit-{pos.symbol}",
                                symbol=pos.symbol,
                                side="SELL",
                                order_type="MARKET",
                                quantity=pos.quantity,
                                reduce_only=True,
                            )
                        )
                return orders

            return strategy

        req = MultiAssetBacktestRequest(
            bars_by_symbol=bars_by_symbol,
            symbol_specs={
                "AAPL": SymbolSpec(
                    symbol="AAPL",
                    min_qty=1.0,
                    qty_step=1.0,
                    max_qty=10_000.0,
                    tick_size=0.01,
                    contract_size=1.0,
                )
            },
            initial_balance=50_000.0,
            leverage=2.0,
            commission_type="percent",
            commission_value=0.1,
            slippage_bps=2.0,
            benchmark_symbol="MSFT",
            trials=3,
        )

        res1 = MultiAssetBacktester().run(req, make_strategy())
        res2 = MultiAssetBacktester().run(req, make_strategy())
        payload1 = res1.payload()
        payload2 = res2.payload()

        self.assertEqual(payload1, payload2)
        self.assertEqual(
            json.dumps(payload1, sort_keys=True, allow_nan=False),
            json.dumps(payload2, sort_keys=True, allow_nan=False),
        )

    def test_empty_universe_is_json_safe(self) -> None:
        req = MultiAssetBacktestRequest(bars_by_symbol={})
        result = MultiAssetBacktester().run(req, lambda _ctx: None)
        self.assertEqual(result.bar_count, 0)
        self.assertEqual(result.symbols, ())
        self.assertIsNone(result.benchmark_report)
        self.assertIsNone(result.risk_report)
        json.dumps(result.payload(), allow_nan=False)


class TestHistoricalBarCache(unittest.TestCase):
    def test_jsonl_gz_roundtrip_dedupe_sort_filter_and_list(self) -> None:
        bars = _make_series(count=10, source="binance", timeframe="1d")
        # Intentionally shuffle and add a duplicate timestamp with updated close
        updated_bar = CanonicalBar(
            time_sec=bars[2].time_sec,
            open=bars[2].open,
            high=bars[2].high + 5.0,
            low=bars[2].low,
            close=bars[2].close + 2.5,
            volume=bars[2].volume + 100.0,
            source="binance",
            timeframe="1d",
            closed=True,
        )
        scrambled = [bars[5], bars[0], bars[2], bars[9], bars[1], updated_bar, bars[3]]

        with tempfile.TemporaryDirectory() as tmpdir:
            cache = HistoricalBarCache(tmpdir, backend="jsonl_gz")
            saved_path = cache.save_bars("binance", "BTC/USDT", "1d", scrambled)
            self.assertTrue(saved_path.exists())
            self.assertTrue(str(saved_path).endswith(".jsonl.gz"))

            loaded = cache.load_bars("binance", "BTC/USDT", "1d")
            self.assertEqual(len(loaded), 6)
            # Strictly sorted ascending by time_sec
            self.assertEqual(
                [b.time_sec for b in loaded], sorted(b.time_sec for b in loaded)
            )
            # Duplicate timestamp kept the last write
            by_ts = {b.time_sec: b for b in loaded}
            self.assertAlmostEqual(
                by_ts[bars[2].time_sec].close, updated_bar.close, places=6
            )

            # Filter by start_sec and end_sec
            filtered = cache.load_bars(
                "binance",
                "BTC/USDT",
                "1d",
                start_sec=bars[1].time_sec,
                end_sec=bars[3].time_sec,
            )
            self.assertEqual(
                [b.time_sec for b in filtered],
                [bars[1].time_sec, bars[2].time_sec, bars[3].time_sec],
            )

            # Empty bar list save/load
            empty_path = cache.save_bars("binance", "ETHUSDT", "1h", [])
            self.assertTrue(empty_path.exists())
            self.assertEqual(cache.load_bars("binance", "ETHUSDT", "1h"), [])

            # Missing symbol returns empty list
            self.assertEqual(cache.load_bars("binance", "UNKNOWN", "1d"), [])

            # list_cached reports all cached entries
            listed = cache.list_cached()
            self.assertEqual(len(listed), 2)
            symbols = {item["symbol"] for item in listed}
            self.assertEqual(symbols, {"BTC/USDT", "ETHUSDT"})
            for item in listed:
                self.assertEqual(item["source"], "binance")
                self.assertEqual(item["backend"], "jsonl_gz")
                self.assertGreaterEqual(item["sizeBytes"], 0)

    def test_auto_backend_roundtrip(self) -> None:
        bars = _make_series(count=8, source="vnstock", timeframe="1d")
        with tempfile.TemporaryDirectory() as tmpdir:
            cache = HistoricalBarCache(tmpdir, backend="auto")
            path = cache.save_bars("vnstock", "VNM", "1d", bars)
            self.assertTrue(path.exists())

            loaded = cache.load_bars("vnstock", "VNM", "1d")
            self.assertEqual(loaded, bars)

            listed = cache.list_cached()
            self.assertEqual(len(listed), 1)
            self.assertEqual(listed[0]["symbol"], "VNM")
            self.assertEqual(listed[0]["timeframe"], "1d")

    def test_optional_backend_missing_raises_clear_import_error(self) -> None:
        bars = _make_series(count=3)
        real_import = builtins.__import__

        def blocked_import(name: str, *args, **kwargs):
            if name in ("pyarrow", "pyarrow.parquet", "duckdb"):
                raise ImportError(f"Simulated missing package: {name}")
            return real_import(name, *args, **kwargs)

        with tempfile.TemporaryDirectory() as tmpdir:
            with mock.patch("builtins.__import__", side_effect=blocked_import):
                pq_cache = HistoricalBarCache(tmpdir, backend="parquet")
                with self.assertRaises(ImportError) as pq_ctx:
                    pq_cache.save_bars("src", "SYM", "1d", bars)
                self.assertIn("pyarrow", str(pq_ctx.exception))

                db_cache = HistoricalBarCache(tmpdir, backend="duckdb")
                with self.assertRaises(ImportError) as db_ctx:
                    db_cache.save_bars("src", "SYM", "1d", bars)
                self.assertIn("duckdb", str(db_ctx.exception))

            with self.assertRaises(ValueError):
                HistoricalBarCache(tmpdir, backend="invalid")  # type: ignore[arg-type]


if __name__ == "__main__":
    unittest.main()
