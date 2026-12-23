"""Unit tests for ZoneTrading SDK pure-Python TA library, @indicator, registry, and SQLite store."""

from __future__ import annotations

from dataclasses import dataclass
import math
import os
import tempfile
import unittest
from unittest.mock import patch

from zonetrading_sdk.indicators import (
    IndicatorBase,
    IndicatorNotFoundError,
    IndicatorParam,
    IndicatorRegistry,
    IndicatorValidationError,
    default_registry,
    delete_custom_indicator,
    evaluate_formula_definition,
    get_custom_indicator,
    indicator,
    list_custom_indicators,
    save_custom_indicator,
    ta,
)


@dataclass
class _DummyBar:
    time: int
    open: float
    high: float
    low: float
    close: float
    volume: float


def _sample_bars(count: int = 60, start_ts: int = 1704067200, step: int = 3600) -> list[dict]:
    bars = []
    price = 100.0
    for i in range(count):
        delta = math.sin(i / 4.0) * 3.0 + 0.15
        o = price
        c = round(price + delta, 4)
        h = round(max(o, c) + 1.5, 4)
        l = round(min(o, c) - 1.2, 4)
        bars.append(
            {
                "time": start_ts + i * step,
                "open": o,
                "high": h,
                "low": l,
                "close": c,
                "volume": float(100 + (i % 5) * 50),
            }
        )
        price = c
    return bars


class TechnicalAnalysisTests(unittest.TestCase):
    def test_sma_accuracy_and_short_series(self) -> None:
        self.assertEqual(ta.sma([], 3), [])
        self.assertEqual(ta.sma([10.0, 20.0], 3), [None, None])
        res = ta.sma([1, 2, 3, 4, 5], 3)
        self.assertEqual(res[:2], [None, None])
        self.assertAlmostEqual(res[2], 2.0)
        self.assertAlmostEqual(res[3], 3.0)
        self.assertAlmostEqual(res[4], 4.0)
        with self.assertRaises(ValueError):
            ta.sma([1, 2, 3], 0)

    def test_ema_sma_seed_and_recursion(self) -> None:
        vals = [2.0, 4.0, 6.0, 8.0, 10.0]
        res = ta.ema(vals, 3)
        # alpha = 2 / (3 + 1) = 0.5; seed at idx 2 = (2+4+6)/3 = 4.0
        self.assertEqual(res[:2], [None, None])
        self.assertAlmostEqual(res[2], 4.0)
        self.assertAlmostEqual(res[3], 0.5 * 8.0 + 0.5 * 4.0)  # 6.0
        self.assertAlmostEqual(res[4], 0.5 * 10.0 + 0.5 * 6.0)  # 8.0
        self.assertEqual(ta.ema([1.0], 5), [None])

    def test_rma_wilder_formula(self) -> None:
        vals = [10.0, 20.0, 30.0, 40.0]
        res = ta.rma(vals, 2)
        # alpha = 1/2 = 0.5; seed at idx 1 = (10+20)/2 = 15.0
        self.assertEqual(res[0], None)
        self.assertAlmostEqual(res[1], 15.0)
        self.assertAlmostEqual(res[2], 0.5 * 30.0 + 0.5 * 15.0)  # 22.5
        self.assertAlmostEqual(res[3], 0.5 * 40.0 + 0.5 * 22.5)  # 31.25

    def test_wma_linear_weights(self) -> None:
        res = ta.wma([10.0, 20.0, 30.0, 40.0], 3)
        # (10*1 + 20*2 + 30*3) / 6 = 140 / 6
        self.assertEqual(res[:2], [None, None])
        self.assertAlmostEqual(res[2], 140.0 / 6.0)
        # (20*1 + 30*2 + 40*3) / 6 = 200 / 6
        self.assertAlmostEqual(res[3], 200.0 / 6.0)

    def test_rsi_bounds_and_exact_wilder(self) -> None:
        # Strictly rising -> RSI = 100
        rising = [float(i) for i in range(1, 25)]
        rsi_up = ta.rsi(rising, 14)
        self.assertTrue(all(v is None for v in rsi_up[:14]))
        self.assertAlmostEqual(rsi_up[14], 100.0)
        self.assertAlmostEqual(rsi_up[-1], 100.0)

        # Strictly falling -> RSI = 0
        falling = [float(50 - i) for i in range(25)]
        rsi_dn = ta.rsi(falling, 14)
        self.assertAlmostEqual(rsi_dn[14], 0.0)

        # Alternating +2, -1 -> avg gain = 1.0, avg loss = 0.5 => RS = 2 => RSI = 66.6667
        alt = [100.0]
        for i in range(4):
            alt.append(alt[-1] + (2.0 if i % 2 == 0 else -1.0))
        rsi_alt = ta.rsi(alt, 4)
        self.assertAlmostEqual(rsi_alt[4], 100.0 - 100.0 / (1.0 + 2.0), places=6)

        # Short series
        self.assertEqual(ta.rsi([1.0, 2.0], 14), [None, None])

    def test_macd_lines_and_histogram(self) -> None:
        vals = [100.0 + i * 0.5 + math.sin(i / 3.0) * 2.0 for i in range(50)]
        res = ta.macd(vals, fast=12, slow=26, signal=9)
        self.assertEqual(set(res.keys()), {"macd", "signal", "histogram"})
        self.assertEqual(len(res["macd"]), 50)
        # macd starts at index 25 (slow - 1), signal starts at 25 + 8 = 33
        self.assertIsNone(res["macd"][24])
        self.assertIsNotNone(res["macd"][25])
        self.assertIsNone(res["signal"][32])
        self.assertIsNotNone(res["signal"][33])
        for i in range(33, 50):
            self.assertAlmostEqual(
                res["histogram"][i], res["macd"][i] - res["signal"][i], places=9
            )

    def test_atr_true_range_and_wilder(self) -> None:
        highs = [12.0, 14.0, 15.0, 13.0]
        lows = [10.0, 11.0, 12.0, 10.0]
        closes = [11.0, 13.0, 12.5, 11.0]
        # TR: [2.0, max(3,3,0)=3.0, max(3,2,1)=3.0, max(3,0.5,2.5)=3.0]
        res = ta.atr(highs, lows, closes, length=2)
        self.assertIsNone(res[0])
        self.assertAlmostEqual(res[1], 2.5)  # (2 + 3) / 2
        self.assertAlmostEqual(res[2], 2.75)  # (2.5 + 3) / 2
        self.assertAlmostEqual(res[3], 2.875)  # (2.75 + 3) / 2
        self.assertEqual(ta.atr([], [], [], 14), [])

    def test_bollinger_population_stdev(self) -> None:
        vals = [10.0, 12.0, 14.0, 16.0]
        res = ta.bollinger(vals, length=3, mult=2.0)
        # Window [10, 12, 14]: mean=12, pop variance = (4+0+4)/3 = 8/3
        expected_sd = math.sqrt(8.0 / 3.0)
        self.assertIsNone(res["basis"][1])
        self.assertAlmostEqual(res["basis"][2], 12.0)
        self.assertAlmostEqual(res["upper"][2], 12.0 + 2.0 * expected_sd)
        self.assertAlmostEqual(res["lower"][2], 12.0 - 2.0 * expected_sd)

    def test_stochastic_k_and_d(self) -> None:
        highs = [10.0, 12.0, 15.0, 14.0, 16.0]
        lows = [5.0, 6.0, 8.0, 7.0, 9.0]
        closes = [8.0, 10.0, 15.0, 10.0, 12.5]
        res = ta.stochastic(highs, lows, closes, k_length=3, k_smooth=1, d_smooth=2)
        # idx 2: hh=15, ll=5, c=15 -> 100.0
        # idx 3: hh=15, ll=6, c=10 -> 100 * 4 / 9
        # idx 4: hh=16, ll=7, c=12.5 -> 100 * 5.5 / 9
        self.assertIsNone(res["k"][1])
        self.assertAlmostEqual(res["k"][2], 100.0)
        self.assertAlmostEqual(res["k"][3], 400.0 / 9.0)
        self.assertAlmostEqual(res["d"][3], (100.0 + 400.0 / 9.0) / 2.0)

    def test_vwap_cumulative_and_daily_utc_reset(self) -> None:
        highs = [12.0, 15.0, 21.0]
        lows = [9.0, 12.0, 18.0]
        closes = [9.0, 12.0, 21.0]
        # tp = [10.0, 13.0, 20.0]
        vols = [100.0, 200.0, 50.0]

        # Without timestamps: cumulative across all bars
        cum = ta.vwap(highs, lows, closes, vols)
        self.assertAlmostEqual(cum[0], 10.0)
        self.assertAlmostEqual(cum[1], (10.0 * 100 + 13.0 * 200) / 300.0)
        self.assertAlmostEqual(cum[2], (10.0 * 100 + 13.0 * 200 + 20.0 * 50) / 350.0)

        # With timestamps crossing UTC midnight on bar 2 -> resets at bar 2
        times = [1704067200, 1704070800, 1704067200 + 86400]
        daily = ta.vwap(highs, lows, closes, vols, times_sec=times)
        self.assertAlmostEqual(daily[1], (10.0 * 100 + 13.0 * 200) / 300.0)
        self.assertAlmostEqual(daily[2], 20.0)

    def test_supertrend_direction_and_flip(self) -> None:
        # Uptrend then sharp crash -> direction flips from 1 to -1
        highs, lows, closes = [], [], []
        for i in range(15):
            c = 100.0 + i * 2.0
            highs.append(c + 1.0)
            lows.append(c - 1.0)
            closes.append(c)
        for i in range(10):
            c = 128.0 - (i + 1) * 5.0
            highs.append(c + 1.0)
            lows.append(c - 1.0)
            closes.append(c)

        res = ta.supertrend(highs, lows, closes, period=5, factor=2.0)
        self.assertTrue(all(v is None for v in res["direction"][:4]))
        self.assertEqual(res["direction"][10], 1)
        self.assertEqual(res["direction"][-1], -1)
        # In bullish trend supertrend sits below close; in bearish trend above close
        self.assertLess(res["supertrend"][10], closes[10])
        self.assertGreater(res["supertrend"][-1], closes[-1])

    def test_crossover_and_crossunder(self) -> None:
        a = [1.0, 2.0, 3.0, 2.0, 1.0]
        b = [2.0, 2.0, 2.0, 2.0, 2.0]
        self.assertEqual(ta.crossover(a, b), [False, False, True, False, False])
        self.assertEqual(ta.crossunder(a, b), [False, False, False, False, True])
        # Scalar threshold support
        self.assertEqual(ta.crossover(a, 2.0), [False, False, True, False, False])
        self.assertEqual(ta.crossunder(a, 2.0), [False, False, False, False, True])

    def test_pivothigh_and_pivotlow(self) -> None:
        highs = [10.0, 12.0, 15.0, 13.0, 11.0, 14.0, 12.0]
        ph = ta.pivothigh(highs, left=2, right=2)
        # Peak 15.0 at index 2 is confirmed at index 2 + 2 = 4
        self.assertEqual(ph, [None, None, None, None, 15.0, None, None])

        lows = [20.0, 18.0, 12.0, 15.0, 17.0, 16.0, 19.0]
        pl = ta.pivotlow(lows, left=2, right=2)
        # Trough 12.0 at index 2 is confirmed at index 2 + 2 = 4
        self.assertEqual(pl, [None, None, None, None, 12.0, None, None])


class IndicatorSDKBaseAndRegistryTests(unittest.TestCase):
    def test_builtin_registry_defaults(self) -> None:
        names = {item["name"] for item in default_registry.list_indicators()}
        self.assertTrue({"ema_ribbon", "rsi_standard", "supertrend_default"}.issubset(names))

        bars = _sample_bars(60)
        ribbon = default_registry.run("ema_ribbon", bars, {"fast": 5, "mid": 10, "slow": 20})
        self.assertEqual(set(ribbon.keys()), {"fast", "mid", "slow"})
        self.assertEqual(len(ribbon["fast"]), 60)
        self.assertIsNotNone(ribbon["slow"][-1])

    def test_decorator_custom_indicator_and_canonical_bar_objects(self) -> None:
        reg = IndicatorRegistry()

        @indicator(
            "hl_mid_ema",
            title="HL2 EMA",
            overlay=True,
            params=(IndicatorParam("length", "int", 5, min_value=1, max_value=100),),
            registry=reg,
        )
        def hl_mid_ema(bars, params):
            hl2 = [(b["high"] + b["low"]) / 2.0 for b in bars]
            return {"mid_ema": ta.ema(hl2, params["length"])}

        self.assertTrue(reg.has("hl_mid_ema"))
        raw_bars = _sample_bars(15)
        bar_objs = [_DummyBar(**b) for b in raw_bars]

        full = reg.run("hl_mid_ema", bar_objs, {"length": 4})
        self.assertEqual(len(full["mid_ema"]), 15)

        # Incremental update matches full history bar-by-bar
        state: dict = {}
        streamed = []
        for bar in bar_objs:
            step = hl_mid_ema.update(bar, state, {"length": 4})
            streamed.append(step["mid_ema"])
        self.assertEqual(streamed, full["mid_ema"])

        # Param validation errors
        with self.assertRaises(ValueError):
            hl_mid_ema.validate_params({"length": 0})
        with self.assertRaises(ValueError):
            hl_mid_ema.validate_params({"unknown_param": 1})

        # Unregister
        self.assertTrue(reg.unregister("hl_mid_ema"))
        self.assertFalse(reg.has("hl_mid_ema"))

    def test_subclass_custom_incremental_update(self) -> None:
        reg = IndicatorRegistry()

        @indicator("running_max", overlay=True, registry=reg)
        class RunningMax(IndicatorBase):
            def compute(self, bars, params=None):
                out = []
                best = None
                for b in bars:
                    best = b["high"] if best is None else max(best, b["high"])
                    out.append(best)
                return {"max_high": out}

            def update(self, bar, state, params=None):
                hi = float(bar["high"])
                prev = state.get("max_high")
                best = hi if prev is None else max(prev, hi)
                state["max_high"] = best
                return {"max_high": best}

        bars = _sample_bars(10)
        full = reg.run("running_max", bars)["max_high"]
        state: dict = {}
        inc = [reg.get("running_max").update(b, state)["max_high"] for b in bars]
        self.assertEqual(inc, full)


class CustomIndicatorStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        patcher = patch.dict(
            os.environ,
            {"OPENCHARTS_USERS_DB": os.path.join(self.tmp.name, "users.sqlite3")},
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_crud_and_owner_isolation(self) -> None:
        owner_a = "user:alice"
        owner_b = "user:bob"

        created = save_custom_indicator(
            owner_a,
            name="Fast EMA 9",
            title="Fast EMA (9)",
            kind="formula",
            overlay=True,
            params={"length": 9},
            definition={"op": "ema", "source": "close", "args": {"length": "$length"}},
        )
        ind_id = created["id"]
        self.assertEqual(created["name"], "Fast EMA 9")
        self.assertEqual(created["kind"], "formula")
        self.assertTrue(created["overlay"])

        # Owner A sees it; Owner B does not
        self.assertEqual(len(list_custom_indicators(owner_a)), 1)
        self.assertEqual(len(list_custom_indicators(owner_b)), 0)
        self.assertIsNone(get_custom_indicator(owner_b, ind_id))

        # Evaluate declarative formula safely
        bars = _sample_bars(20)
        result = evaluate_formula_definition(created["definition"], bars, created["params"])
        self.assertEqual(len(result["ema"]), 20)
        self.assertIsNotNone(result["ema"][-1])

        # Update preserves createdAt
        updated = save_custom_indicator(
            owner_a,
            indicator_id=ind_id,
            name="Fast EMA 12",
            kind="formula",
            overlay=True,
            params={"length": 12},
            definition={"op": "ema", "source": "close", "args": {"length": 12}},
        )
        self.assertEqual(updated["createdAt"], created["createdAt"])
        self.assertEqual(updated["name"], "Fast EMA 12")

        # Owner B cannot delete Owner A's indicator
        with self.assertRaises(IndicatorNotFoundError):
            delete_custom_indicator(owner_b, ind_id)

        # Owner A can delete
        deleted = delete_custom_indicator(owner_a, ind_id)
        self.assertEqual(deleted, {"deleted": True, "id": ind_id})
        self.assertEqual(list_custom_indicators(owner_a), [])

    def test_pine_and_validation_rejects_unsafe_ops(self) -> None:
        owner = "user:alice"
        pine = save_custom_indicator(
            owner,
            name="My Pine RSI",
            kind="pine",
            overlay=False,
            definition={"source": "//@version=6\nindicator('RSI')\nplot(ta.rsi(close, 14))"},
        )
        self.assertEqual(pine["kind"], "pine")
        self.assertFalse(pine["overlay"])

        # Unsupported formula op is rejected (no eval/exec)
        with self.assertRaises(IndicatorValidationError):
            save_custom_indicator(
                owner,
                name="Bad Op",
                kind="formula",
                definition={"op": "__import__('os').system", "args": {}},
            )

        # Unsupported kind is rejected
        with self.assertRaises(IndicatorValidationError):
            save_custom_indicator(
                owner,
                name="Bad Kind",
                kind="python_exec",
                definition={"source": "print(1)"},
            )


if __name__ == "__main__":
    unittest.main()
