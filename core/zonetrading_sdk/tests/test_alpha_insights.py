"""Issue #83 unit tests: Modular Alpha-Insight Scoring Pipeline (pure stdlib).

Verifies:
- AlphaInsight validation (directions, confidence bounds, expiry, finite floats)
- Exponential time-decay formula exp(-ln(2) * age / half_life)
- InsightScorer accuracy (hit-rate, realized/expected return, Brier/calibration)
- Multi-source causal weighting via InsightScorer
- Portfolio optimizer compatibility (project_weights, risk_parity/equal_weight tilt)
- Strict 0% lookahead bias (future insights excluded, premature outcome eval rejected,
  as_of_sec causal replay isolation)
"""

from __future__ import annotations

import math
import unittest

from zonetrading_sdk.alpha import (
    AlphaInsight,
    CombinedSignal,
    InsightScorer,
    LookaheadBiasError,
    apply_alpha_tilts,
    combine_insights,
    expected_returns_from_signals,
    exponential_decay_weight,
    target_weights_from_signals,
)
from zonetrading_sdk.portfolio.optimizer import equal_weight, risk_parity


class TestAlphaInsightValidation(unittest.TestCase):
    def test_direction_normalization_and_fields(self) -> None:
        ins_long = AlphaInsight(
            symbol="BTCUSDT",
            direction="LONG",
            magnitude=0.025,
            confidence=0.8,
            expiry_sec=3600.0,
            source_id="momentum_v1",
            generated_at_sec=1_700_000_000.0,
            metadata={"timeframe": "1h"},
        )
        self.assertEqual(ins_long.direction, 1)
        self.assertEqual(ins_long.direction_label, "LONG")
        self.assertAlmostEqual(ins_long.signed_expected_return, 0.025)
        self.assertEqual(ins_long.expires_at_sec, 1_700_003_600.0)
        self.assertTrue(ins_long.insight_id)
        self.assertEqual(ins_long.payload()["directionLabel"], "LONG")

        ins_short = AlphaInsight(
            symbol="ETHUSDT",
            direction="short",
            magnitude=0.015,
            confidence=0.6,
            expiry_sec=1800.0,
            source_id="mean_rev",
        )
        self.assertEqual(ins_short.direction, -1)
        self.assertAlmostEqual(ins_short.signed_expected_return, -0.015)

        ins_flat = AlphaInsight(
            symbol="XAUUSD",
            direction="FLAT",
            magnitude=0.0,
            confidence=0.5,
            expiry_sec=600.0,
            source_id="regime",
        )
        self.assertEqual(ins_flat.direction, 0)
        self.assertEqual(ins_flat.signed_expected_return, 0.0)

    def test_invalid_inputs_raise_value_error(self) -> None:
        base = dict(
            symbol="BTCUSDT",
            direction=1,
            magnitude=0.01,
            confidence=0.7,
            expiry_sec=600.0,
            source_id="src_a",
            generated_at_sec=1000.0,
        )
        invalid_cases = [
            {"symbol": "   "},
            {"source_id": ""},
            {"direction": 2},
            {"direction": True},
            {"direction": "SIDEWAYS"},
            {"confidence": -0.01},
            {"confidence": 1.01},
            {"confidence": float("nan")},
            {"magnitude": -0.05},
            {"magnitude": float("inf")},
            {"expiry_sec": 0.0},
            {"expiry_sec": -10.0},
            {"generated_at_sec": float("nan")},
        ]
        for overrides in invalid_cases:
            kwargs = {**base, **overrides}
            with self.subTest(overrides=overrides):
                with self.assertRaises(ValueError):
                    AlphaInsight(**kwargs)


class TestExponentialDecay(unittest.TestCase):
    def test_exact_half_life_decay_and_boundaries(self) -> None:
        self.assertAlmostEqual(exponential_decay_weight(0.0, 100.0), 1.0, places=12)
        self.assertAlmostEqual(exponential_decay_weight(100.0, 100.0), 0.5, places=12)
        self.assertAlmostEqual(exponential_decay_weight(200.0, 100.0), 0.25, places=12)
        self.assertAlmostEqual(
            exponential_decay_weight(50.0, 100.0), math.exp(-math.log(2.0) * 0.5), places=12
        )
        # Future age (< 0) strictly yields 0.0 (no lookahead)
        self.assertEqual(exponential_decay_weight(-1.0, 100.0), 0.0)

        ins = AlphaInsight(
            symbol="BTCUSDT",
            direction=1,
            magnitude=0.02,
            confidence=0.9,
            expiry_sec=400.0,
            source_id="src_a",
            generated_at_sec=1000.0,
        )
        # Default half-life is expiry_sec / 2 = 200s
        self.assertEqual(ins.decay_weight(999.0), 0.0)  # future
        self.assertAlmostEqual(ins.decay_weight(1000.0), 1.0, places=12)
        self.assertAlmostEqual(ins.decay_weight(1200.0), 0.5, places=12)
        self.assertEqual(ins.decay_weight(1400.0), 0.0)  # expired (at boundary)
        self.assertEqual(ins.decay_weight(1500.0), 0.0)  # expired


class TestInsightScorerAndZeroLookahead(unittest.TestCase):
    def test_scoring_accuracy_brier_and_calibration(self) -> None:
        scorer = InsightScorer(prior_strength=2.0, prior_weight=0.5)
        t0 = 1_700_000_000.0

        # Source A: 4 directional insights, 3 hits (75% hit rate), conf=0.80 -> well calibrated
        returns_a = [0.02, 0.015, -0.01, 0.03]  # 3 hits, 1 miss for LONG
        for i, r in enumerate(returns_a):
            ins = AlphaInsight(
                symbol="BTCUSDT",
                direction=1,
                magnitude=0.02,
                confidence=0.8,
                expiry_sec=300.0,
                source_id="alpha_good",
                generated_at_sec=t0 + i * 600.0,
            )
            scorer.record_outcome(
                ins,
                realized_return=r,
                eval_ts_sec=ins.generated_at_sec + 300.0,
            )

        # Source B: 4 directional insights, 1 hit (25% hit rate), conf=0.90 -> poorly calibrated
        returns_b = [-0.02, -0.015, 0.01, -0.025]
        for i, r in enumerate(returns_b):
            ins = AlphaInsight(
                symbol="BTCUSDT",
                direction=1,
                magnitude=0.02,
                confidence=0.9,
                expiry_sec=300.0,
                source_id="alpha_bad",
                generated_at_sec=t0 + i * 600.0,
            )
            scorer.record_outcome(
                ins,
                realized_return=r,
                eval_ts_sec=ins.generated_at_sec + 300.0,
            )

        score_a = scorer.get_source_score("alpha_good")
        score_b = scorer.get_source_score("alpha_bad")
        overall = scorer.get_overall_score()

        self.assertEqual(score_a.total_evaluated, 4)
        self.assertEqual(score_a.hits, 3)
        self.assertAlmostEqual(score_a.hit_rate, 0.75, places=9)
        # Brier for A: (3 * (0.8-1)^2 + 1 * (0.8-0)^2) / 4 = (0.12 + 0.64)/4 = 0.19
        self.assertAlmostEqual(score_a.brier_score, 0.19, places=9)
        self.assertAlmostEqual(score_a.calibration_error, abs(0.8 - 0.75), places=9)
        self.assertAlmostEqual(
            score_a.mean_signed_realized_return, sum(returns_a) / 4.0, places=9
        )

        self.assertAlmostEqual(score_b.hit_rate, 0.25, places=9)
        # Brier for B: (1 * (0.9-1)^2 + 3 * (0.9-0)^2) / 4 = (0.01 + 2.43)/4 = 0.61
        self.assertAlmostEqual(score_b.brier_score, 0.61, places=9)
        self.assertAlmostEqual(score_b.calibration_error, abs(0.9 - 0.25), places=9)

        # Better calibrated & higher hit-rate source receives strictly higher weight
        self.assertGreater(score_a.quality_weight, score_b.quality_weight)

        # Overall metrics aggregate both sources
        self.assertEqual(overall.total_evaluated, 8)
        self.assertEqual(overall.hits, 4)
        self.assertAlmostEqual(overall.hit_rate, 0.5, places=9)
        self.assertAlmostEqual(overall.brier_score, (0.19 + 0.61) / 2.0, places=9)

    def test_strict_zero_lookahead_bias_in_scorer_and_combiner(self) -> None:
        scorer = InsightScorer()
        t0 = 10_000.0
        ins = AlphaInsight(
            symbol="EURUSD",
            direction="LONG",
            magnitude=0.01,
            confidence=0.75,
            expiry_sec=600.0,
            source_id="fx_model",
            generated_at_sec=t0,
        )

        # Premature evaluation (before generated_at_sec + horizon) MUST raise LookaheadBiasError
        with self.assertRaises(LookaheadBiasError):
            scorer.record_outcome(ins, realized_return=0.012, eval_ts_sec=t0 + 599.0)

        # Custom horizon check: horizon=120s requires eval_ts >= t0 + 120s
        with self.assertRaises(LookaheadBiasError):
            scorer.record_outcome(
                ins, realized_return=0.012, eval_ts_sec=t0 + 60.0, horizon_sec=120.0
            )

        # Valid causal evaluation at t0 + 600s succeeds
        scorer.record_outcome(ins, realized_return=0.012, eval_ts_sec=t0 + 600.0)

        # Querying as_of_sec BEFORE eval_ts_sec MUST see 0 outcomes (0% lookahead in replay)
        past_summary = scorer.get_source_score("fx_model", as_of_sec=t0 + 500.0)
        self.assertEqual(past_summary.total_evaluated, 0)
        self.assertEqual(past_summary.hits, 0)

        # Querying as_of_sec AT eval_ts_sec sees the outcome
        now_summary = scorer.get_source_score("fx_model", as_of_sec=t0 + 600.0)
        self.assertEqual(now_summary.total_evaluated, 1)
        self.assertEqual(now_summary.hits, 1)

        # Combiner MUST exclude future insights (generated_at_sec > now_sec) and expired insights
        past_expired = AlphaInsight(
            symbol="EURUSD",
            direction="SHORT",
            magnitude=0.05,
            confidence=1.0,
            expiry_sec=100.0,
            source_id="expired_src",
            generated_at_sec=t0 - 200.0,  # expired at t0 - 100
        )
        active_now = AlphaInsight(
            symbol="EURUSD",
            direction="LONG",
            magnitude=0.01,
            confidence=0.8,
            expiry_sec=600.0,
            source_id="fx_model",
            generated_at_sec=t0,
        )
        future_leak = AlphaInsight(
            symbol="EURUSD",
            direction="SHORT",
            magnitude=0.99,
            confidence=1.0,
            expiry_sec=600.0,
            source_id="oracle_future",
            generated_at_sec=t0 + 1.0,  # 1s in the future!
        )

        # Generator input (single-pass) also works cleanly
        combined = combine_insights(
            (x for x in (past_expired, active_now, future_leak)),
            now_sec=t0,
            scorer=scorer,
        )
        self.assertEqual(set(combined.keys()), {"EURUSD"})
        sig = combined["EURUSD"]
        self.assertIsInstance(sig, CombinedSignal)
        self.assertEqual(sig.active_insight_count, 1)
        self.assertEqual(sig.direction, 1)
        self.assertAlmostEqual(sig.expected_return, 0.01, places=12)
        self.assertEqual(list(sig.source_contributions.keys()), ["fx_model"])


class TestMultiSourceCombinerAndOptimizerCompatibility(unittest.TestCase):
    def test_multi_source_weighting_favors_higher_scored_source(self) -> None:
        scorer = InsightScorer(prior_strength=1.0, prior_weight=0.5)
        t0 = 50_000.0

        # Train scorer causally before t_now = t0 + 10_000
        for i in range(6):
            g = AlphaInsight("BTCUSDT", 1, 0.02, 0.85, 100.0, "pro_alpha", t0 + i * 200.0)
            scorer.record_outcome(g, realized_return=0.02, eval_ts_sec=g.generated_at_sec + 100.0)
            b = AlphaInsight("BTCUSDT", 1, 0.02, 0.85, 100.0, "noisy_alpha", t0 + i * 200.0)
            scorer.record_outcome(b, realized_return=-0.02, eval_ts_sec=b.generated_at_sec + 100.0)

        t_now = t0 + 10_000.0
        # Conflicting signals of equal magnitude & confidence: pro_alpha LONG, noisy_alpha SHORT
        i_pro = AlphaInsight("BTCUSDT", "LONG", 0.02, 0.8, 1000.0, "pro_alpha", t_now)
        i_noisy = AlphaInsight("BTCUSDT", "SHORT", 0.02, 0.8, 1000.0, "noisy_alpha", t_now)

        combined = combine_insights([i_pro, i_noisy], now_sec=t_now, scorer=scorer)
        sig = combined["BTCUSDT"]
        # pro_alpha dominates -> net LONG expected return
        self.assertGreater(sig.expected_return, 0.0)
        self.assertEqual(sig.direction, 1)
        self.assertGreater(
            sig.source_contributions["pro_alpha"],
            sig.source_contributions["noisy_alpha"],
        )

    def test_optimizer_compatibility_and_alpha_tilts(self) -> None:
        t_now = 1_700_000_000.0
        insights = [
            AlphaInsight("BTCUSDT", "LONG", 0.04, 0.9, 3600.0, "mom", t_now),
            AlphaInsight("ETHUSDT", "LONG", 0.02, 0.8, 3600.0, "mom", t_now),
            AlphaInsight("SOLUSDT", "SHORT", 0.03, 0.7, 3600.0, "rev", t_now),
        ]

        # Long-only mode compatible with simplex projection
        long_only_signals = combine_insights(
            insights,
            now_sec=t_now,
            long_only=True,
            min_weight=0.05,
            max_weight=0.75,
        )
        weights = {s: sig.target_weight for s, sig in long_only_signals.items()}
        self.assertAlmostEqual(sum(weights.values()), 1.0, places=9)
        for w in weights.values():
            self.assertGreaterEqual(w, 0.05 - 1e-9)
            self.assertLessEqual(w, 0.75 + 1e-9)
        self.assertGreater(weights["BTCUSDT"], weights["ETHUSDT"])
        self.assertGreater(weights["ETHUSDT"], weights["SOLUSDT"])

        # Extractors work directly with portfolio.optimizer AllocationPlan
        exp_rets = expected_returns_from_signals(long_only_signals)
        self.assertGreater(exp_rets["BTCUSDT"], 0.0)
        self.assertLess(exp_rets["SOLUSDT"], 0.0)

        target_w = target_weights_from_signals(
            long_only_signals, long_only=True, min_weight=0.0, max_weight=0.8
        )
        self.assertAlmostEqual(sum(target_w.values()), 1.0, places=9)

        # Blend with risk_parity / equal_weight plan from portfolio/optimizer.py
        return_series = {
            "BTCUSDT": [0.01, -0.005, 0.012, 0.008, -0.004, 0.015, 0.006, -0.002],
            "ETHUSDT": [0.015, -0.01, 0.018, 0.005, -0.009, 0.02, 0.004, -0.005],
            "SOLUSDT": [0.025, -0.02, 0.03, -0.01, -0.015, 0.028, -0.012, 0.008],
        }
        rp_plan = risk_parity(return_series)
        eq_plan = equal_weight(["BTCUSDT", "ETHUSDT", "SOLUSDT"])

        tilted_rp = apply_alpha_tilts(
            rp_plan, long_only_signals, tilt_strength=0.4, min_weight=0.05, max_weight=0.70
        )
        self.assertAlmostEqual(sum(tilted_rp.values()), 1.0, places=9)
        # Positive alpha BTCUSDT weight increases relative to base risk_parity
        self.assertGreater(tilted_rp["BTCUSDT"], rp_plan.weights["BTCUSDT"])
        # Negative alpha SOLUSDT weight decreases relative to equal_weight
        tilted_eq = apply_alpha_tilts(eq_plan, long_only_signals, tilt_strength=0.5)
        self.assertLess(tilted_eq["SOLUSDT"], eq_plan.weights["SOLUSDT"])


if __name__ == "__main__":
    unittest.main()
