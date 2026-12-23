"""Unit tests for zonetrading_sdk.equities (corporate actions, fundamentals, screener)."""

from __future__ import annotations

import json
import math
import unittest

from zonetrading_sdk.equities import (
    AdjustedBar,
    CorporateAction,
    FactorScore,
    FundamentalSnapshot,
    ScreenerCandidate,
    ScreenerRule,
    UniverseScreener,
    adjust_bars,
    compute_technical_metrics,
    score_universe_factors,
    to_canonical_bars,
)
from zonetrading_sdk.ohlc.models import CanonicalBar

DAY_SEC = 86_400
BASE_TS = 1_700_000_000


def _make_bar(
    day_idx: int,
    close: float,
    *,
    open_: float | None = None,
    high: float | None = None,
    low: float | None = None,
    volume: float = 1_000.0,
) -> CanonicalBar:
    o = close if open_ is None else open_
    h = max(o, close) * 1.01 if high is None else high
    l = min(o, close) * 0.99 if low is None else low
    return CanonicalBar(
        time_sec=BASE_TS + day_idx * DAY_SEC,
        open=o,
        high=h,
        low=l,
        close=close,
        volume=volume,
        source="vnstock",
        timeframe="1d",
        closed=True,
    )


def _assert_json_safe(tc: unittest.TestCase, payload: object) -> None:
    serialized = json.dumps(payload, allow_nan=False)
    tc.assertIsInstance(serialized, str)


def _assert_ohlc_invariants(tc: unittest.TestCase, bar: AdjustedBar) -> None:
    for val in (bar.open, bar.high, bar.low, bar.close, bar.volume, bar.raw_close, bar.adjustment_factor):
        tc.assertTrue(math.isfinite(val), f"Non-finite value in {bar}")
    tc.assertLessEqual(bar.low, min(bar.open, bar.close) + 1e-12)
    tc.assertGreaterEqual(bar.high, max(bar.open, bar.close) - 1e-12)
    tc.assertGreaterEqual(bar.volume, 0.0)


class TestCorporateActions(unittest.TestCase):
    def test_split_2_for_1_removes_price_gap_and_doubles_presplit_volume(self) -> None:
        raw_bars = [
            _make_bar(0, 100.0, open_=98.0, high=102.0, low=97.0, volume=1_000.0),
            _make_bar(1, 100.0, open_=100.0, high=101.0, low=99.0, volume=1_200.0),
            # Ex-date on day 2: price halves from 100 -> 50, volume doubles
            _make_bar(2, 50.0, open_=50.0, high=51.0, low=49.0, volume=2_400.0),
            _make_bar(3, 52.0, open_=50.0, high=53.0, low=49.5, volume=2_500.0),
        ]
        action = CorporateAction(
            symbol="HPG",
            kind="split",
            ex_date_sec=BASE_TS + 2 * DAY_SEC,
            ratio=2.0,
            note="2-for-1 split",
        )
        _assert_json_safe(self, action.payload())

        adjusted = adjust_bars(raw_bars, [action])
        self.assertEqual(len(adjusted), 4)

        # Input bars are never mutated
        self.assertEqual(raw_bars[0].close, 100.0)
        self.assertEqual(raw_bars[0].volume, 1_000.0)

        # Pre-split bars adjusted by 0.5 price, 2.0 volume
        self.assertAlmostEqual(adjusted[0].close, 50.0, places=9)
        self.assertAlmostEqual(adjusted[0].open, 49.0, places=9)
        self.assertAlmostEqual(adjusted[0].high, 51.0, places=9)
        self.assertAlmostEqual(adjusted[0].low, 48.5, places=9)
        self.assertAlmostEqual(adjusted[0].volume, 2_000.0, places=9)
        self.assertAlmostEqual(adjusted[0].raw_close, 100.0, places=9)
        self.assertAlmostEqual(adjusted[0].adjustment_factor, 0.5, places=9)

        self.assertAlmostEqual(adjusted[1].close, 50.0, places=9)
        self.assertAlmostEqual(adjusted[1].volume, 2_400.0, places=9)

        # Post-split bars untouched (factor = 1.0) and gap removed (50 -> 50)
        self.assertAlmostEqual(adjusted[2].close, 50.0, places=9)
        self.assertAlmostEqual(adjusted[2].adjustment_factor, 1.0, places=9)
        self.assertAlmostEqual(adjusted[3].close, 52.0, places=9)

        for bar in adjusted:
            _assert_ohlc_invariants(self, bar)
            _assert_json_safe(self, bar.payload())

        canonical = to_canonical_bars(adjusted)
        self.assertEqual(len(canonical), 4)
        self.assertIsInstance(canonical[0], CanonicalBar)
        self.assertAlmostEqual(canonical[0].close, 50.0, places=9)

    def test_cash_dividend_removes_ex_div_drop(self) -> None:
        raw_bars = [
            _make_bar(0, 100.0, volume=500.0),
            # Ex-div day 1: cash_amount = 5.0 -> raw close drops from 100 to 95
            _make_bar(1, 95.0, volume=600.0),
        ]
        action = CorporateAction(
            symbol="VNM",
            kind="cash_dividend",
            ex_date_sec=BASE_TS + 1 * DAY_SEC,
            cash_amount=5.0,
        )
        adjusted = adjust_bars(raw_bars, [action])
        expected_factor = (100.0 - 5.0) / 100.0
        self.assertAlmostEqual(adjusted[0].adjustment_factor, expected_factor, places=9)
        self.assertAlmostEqual(adjusted[0].close, 95.0, places=9)
        self.assertAlmostEqual(adjusted[0].volume, 500.0, places=9)
        self.assertAlmostEqual(adjusted[1].close, 95.0, places=9)

    def test_stock_dividend_20_percent_matches_analytical(self) -> None:
        raw_bars = [
            _make_bar(0, 60.0, volume=1_000.0),
            _make_bar(1, 50.0, volume=1_200.0),
        ]
        action = CorporateAction(
            symbol="FPT",
            kind="stock_dividend",
            ex_date_sec=BASE_TS + 1 * DAY_SEC,
            ratio=0.2,
        )
        adjusted = adjust_bars(raw_bars, [action])
        expected_pf = 1.0 / 1.2
        self.assertAlmostEqual(adjusted[0].adjustment_factor, expected_pf, places=9)
        self.assertAlmostEqual(adjusted[0].close, 50.0, places=9)
        self.assertAlmostEqual(adjusted[0].volume, 1_200.0, places=9)
        self.assertAlmostEqual(adjusted[1].close, 50.0, places=9)

    def test_rights_issue_terp_matches_analytical(self) -> None:
        # P_prev = 30.0, ratio = 0.5 (1 new for 2 old), subscription_price = 15.0
        # TERP = (30 + 0.5 * 15) / 1.5 = 37.5 / 1.5 = 25.0
        raw_bars = [
            _make_bar(0, 30.0, volume=1_000.0),
            _make_bar(1, 25.0, volume=1_200.0),
        ]
        action = CorporateAction(
            symbol="SSI",
            kind="rights_issue",
            ex_date_sec=BASE_TS + 1 * DAY_SEC,
            ratio=0.5,
            subscription_price=15.0,
        )
        adjusted = adjust_bars(raw_bars, [action])
        expected_terp = 25.0
        expected_pf = expected_terp / 30.0
        expected_vf = 30.0 / expected_terp

        self.assertAlmostEqual(adjusted[0].adjustment_factor, expected_pf, places=9)
        self.assertAlmostEqual(adjusted[0].close, expected_terp, places=9)
        self.assertAlmostEqual(adjusted[0].volume, 1_000.0 * expected_vf, places=9)
        self.assertAlmostEqual(adjusted[1].close, 25.0, places=9)

    def test_stacked_multiple_actions_chronological_and_unordered_input(self) -> None:
        # Day 0: 100 -> Day 1 (cash div 10): 90 -> Day 2 (2:1 split): 45
        raw_bars = [
            _make_bar(0, 100.0, volume=1_000.0),
            _make_bar(1, 90.0, volume=1_000.0),
            _make_bar(2, 45.0, volume=2_000.0),
        ]
        # Pass actions out of chronological order to verify sorting
        actions = [
            CorporateAction(symbol="VCB", kind="split", ex_date_sec=BASE_TS + 2 * DAY_SEC, ratio=2.0),
            CorporateAction(symbol="VCB", kind="cash_dividend", ex_date_sec=BASE_TS + 1 * DAY_SEC, cash_amount=10.0),
        ]
        adjusted = adjust_bars(raw_bars, actions)
        self.assertAlmostEqual(adjusted[0].adjustment_factor, 0.9 * 0.5, places=9)
        self.assertAlmostEqual(adjusted[0].close, 45.0, places=9)
        self.assertAlmostEqual(adjusted[0].volume, 2_000.0, places=9)
        self.assertAlmostEqual(adjusted[1].adjustment_factor, 0.5, places=9)
        self.assertAlmostEqual(adjusted[1].close, 45.0, places=9)
        self.assertAlmostEqual(adjusted[2].adjustment_factor, 1.0, places=9)
        self.assertAlmostEqual(adjusted[2].close, 45.0, places=9)

    def test_edge_cases_empty_and_invalid_actions(self) -> None:
        self.assertEqual(adjust_bars([], []), [])

        bars = [_make_bar(0, 10.0)]
        bad_actions = [
            CorporateAction(symbol="X", kind="cash_dividend", ex_date_sec=BASE_TS + DAY_SEC, cash_amount=20.0),
            CorporateAction(symbol="X", kind="split", ex_date_sec=BASE_TS + DAY_SEC, ratio=-2.0),
            CorporateAction(symbol="X", kind="split", ex_date_sec=BASE_TS - DAY_SEC, ratio=2.0),
        ]
        adjusted = adjust_bars(bars, bad_actions)
        self.assertEqual(len(adjusted), 1)
        self.assertAlmostEqual(adjusted[0].close, 10.0, places=9)
        self.assertAlmostEqual(adjusted[0].adjustment_factor, 1.0, places=9)
        _assert_json_safe(self, adjusted[0].payload())


class TestFundamentalsFactorScoring(unittest.TestCase):
    def test_ranks_top_multifactor_stock_first(self) -> None:
        snapshots = [
            FundamentalSnapshot(
                symbol="ALPHA",
                pe=8.0,
                pb=1.1,
                roe=0.25,
                roa=0.14,
                eps_growth=0.30,
                revenue_growth=0.25,
                debt_to_equity=0.3,
                free_cash_flow=500_000.0,
                avg_daily_value=50_000_000.0,
            ),
            FundamentalSnapshot(
                symbol="MID",
                pe=15.0,
                pb=2.0,
                roe=0.15,
                roa=0.08,
                eps_growth=0.12,
                revenue_growth=0.10,
                debt_to_equity=0.8,
                free_cash_flow=100_000.0,
                avg_daily_value=20_000_000.0,
            ),
            FundamentalSnapshot(
                symbol="WEAK",
                pe=40.0,
                pb=5.0,
                roe=0.04,
                roa=0.01,
                eps_growth=-0.10,
                revenue_growth=-0.05,
                debt_to_equity=2.5,
                free_cash_flow=-50_000.0,
                avg_daily_value=5_000_000.0,
            ),
        ]
        momentum = {"ALPHA": 0.35, "MID": 0.10, "WEAK": -0.15}
        scores = score_universe_factors(snapshots, momentum_returns=momentum)

        self.assertEqual([s.symbol for s in scores], ["ALPHA", "MID", "WEAK"])
        self.assertAlmostEqual(scores[0].value_score or 0.0, 100.0, places=6)
        self.assertAlmostEqual(scores[0].quality_score or 0.0, 100.0, places=6)
        self.assertAlmostEqual(scores[0].growth_score or 0.0, 100.0, places=6)
        self.assertAlmostEqual(scores[0].momentum_score or 0.0, 100.0, places=6)
        self.assertAlmostEqual(scores[0].composite_score, 100.0, places=6)
        self.assertAlmostEqual(scores[-1].composite_score, 0.0, places=6)

        for s in scores:
            _assert_json_safe(self, s.payload())

    def test_negative_pe_not_treated_as_cheap_value(self) -> None:
        snapshots = [
            FundamentalSnapshot(symbol="PROFIT", pe=10.0),
            FundamentalSnapshot(symbol="LOSS", pe=-5.0),
        ]
        scores = score_universe_factors(snapshots)
        self.assertEqual(scores[0].symbol, "PROFIT")
        self.assertGreater(scores[0].value_score or 0.0, scores[1].value_score or 0.0)

    def test_missing_and_non_finite_fields_no_nan(self) -> None:
        snapshots = [
            FundamentalSnapshot(symbol="EMPTY"),
            FundamentalSnapshot(
                symbol="NAN_INF",
                pe=float("nan"),
                roe=float("inf"),
                free_cash_flow=float("-inf"),
            ),
        ]
        scores = score_universe_factors(snapshots, momentum_returns={"EMPTY": float("nan")})
        self.assertEqual(len(scores), 2)
        for snap in snapshots:
            _assert_json_safe(self, snap.payload())
        for s in scores:
            self.assertTrue(math.isfinite(s.composite_score))
            self.assertIsNone(s.value_score)
            self.assertIsNone(s.quality_score)
            self.assertIsNone(s.growth_score)
            self.assertIsNone(s.momentum_score)
            _assert_json_safe(self, s.payload())


class TestUniverseScreener(unittest.TestCase):
    def _build_trend_bars(self, start: float, step: float, count: int = 70, volume: float = 100_000.0) -> list[CanonicalBar]:
        bars: list[CanonicalBar] = []
        for i in range(count):
            close = max(1.0, start + i * step)
            bars.append(
                _make_bar(
                    i,
                    close,
                    open_=max(1.0, close - step * 0.3),
                    high=close * 1.01,
                    low=close * 0.99,
                    volume=volume,
                )
            )
        return bars

    def test_multicriteria_fundamental_technical_liquidity_and_factor_screening(self) -> None:
        snapshots = [
            FundamentalSnapshot(
                symbol="WINNER",
                pe=10.0,
                pb=1.4,
                roe=0.22,
                roa=0.11,
                eps_growth=0.25,
                revenue_growth=0.20,
                debt_to_equity=0.4,
                free_cash_flow=300_000.0,
                # Omit avg_daily_value to verify fallback from bars (close * volume)
                avg_daily_value=None,
            ),
            FundamentalSnapshot(
                symbol="ILLIQUID",
                pe=9.0,
                pb=1.2,
                roe=0.24,
                roa=0.12,
                eps_growth=0.28,
                revenue_growth=0.22,
                debt_to_equity=0.3,
                free_cash_flow=320_000.0,
                avg_daily_value=50_000.0,
            ),
            FundamentalSnapshot(
                symbol="DOWNTREND",
                pe=11.0,
                pb=1.5,
                roe=0.20,
                roa=0.10,
                eps_growth=0.18,
                revenue_growth=0.15,
                debt_to_equity=0.5,
                free_cash_flow=200_000.0,
                avg_daily_value=20_000_000.0,
            ),
        ]

        bars_by_symbol = {
            "WINNER": self._build_trend_bars(50.0, 0.5, count=70, volume=500_000.0),
            "ILLIQUID": self._build_trend_bars(50.0, 0.5, count=70, volume=1_000.0),
            "DOWNTREND": self._build_trend_bars(120.0, -0.8, count=70, volume=500_000.0),
        }

        rules = [
            ScreenerRule(field="pe", operator="lte", value=15.0, domain="fundamental"),
            ScreenerRule(field="roe", operator="gte", value=0.15, domain="fundamental"),
            ScreenerRule(field="avg_daily_value", operator="gt", value=1_000_000.0, domain="liquidity"),
            ScreenerRule(field="price_above_sma_50", operator="eq", value=1.0, domain="technical"),
            ScreenerRule(field="sma_20_above_sma_50", operator="eq", value=1.0, domain="technical"),
            ScreenerRule(field="rsi_14", operator="between", value=40.0, upper_value=100.0, domain="technical"),
            ScreenerRule(field="composite_score", operator="gte", value=50.0, domain="factor"),
            # Optional rule with missing field must not fail candidate
            ScreenerRule(field="non_existent_metric", operator="gt", value=10.0, required=False),
        ]

        screener = UniverseScreener(rules)
        all_candidates = screener.screen(snapshots, bars_by_symbol=bars_by_symbol, only_passed=False)
        self.assertEqual(len(all_candidates), 3)
        self.assertEqual(all_candidates[0].symbol, "WINNER")
        self.assertTrue(all_candidates[0].passed)
        self.assertEqual(len(all_candidates[0].failed_rules), 0)

        # Verify fallback avg_daily_value was computed for WINNER
        self.assertIsNotNone(all_candidates[0].metrics["avg_daily_value"])
        self.assertGreater(all_candidates[0].metrics["avg_daily_value"] or 0.0, 1_000_000.0)
        self.assertIsNotNone(all_candidates[0].metrics["atr_14"])
        self.assertIsNotNone(all_candidates[0].metrics["ema_20"])
        self.assertIsNotNone(all_candidates[0].metrics["return_20d"])
        self.assertIsNotNone(all_candidates[0].metrics["return_60d"])

        # Filtered view returns only WINNER
        passed_only = screener.screen(snapshots, bars_by_symbol=bars_by_symbol, only_passed=True)
        self.assertEqual([c.symbol for c in passed_only], ["WINNER"])

        for rule in rules:
            _assert_json_safe(self, rule.payload())
        for cand in all_candidates:
            _assert_json_safe(self, cand.payload())

    def test_empty_bars_and_missing_fields_json_safe(self) -> None:
        tech = compute_technical_metrics([])
        self.assertTrue(all(v is None for v in tech.values()))

        screener = UniverseScreener(
            [ScreenerRule(field="rsi_14", operator="lt", value=70.0, domain="technical", required=True)]
        )
        candidates = screener.screen(
            [FundamentalSnapshot(symbol="NODATA")],
            bars_by_symbol={"NODATA": []},
            only_passed=False,
        )
        self.assertEqual(len(candidates), 1)
        self.assertFalse(candidates[0].passed)
        self.assertEqual(candidates[0].composite_score, 0.0)
        _assert_json_safe(self, candidates[0].payload())


if __name__ == "__main__":
    unittest.main()
