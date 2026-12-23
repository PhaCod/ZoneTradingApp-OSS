"""Unit tests for quant.benchmark, quant.risk_analytics, and quant.regime."""

from __future__ import annotations

import json
import math
import unittest

from zonetrading_sdk.ohlc.models import CanonicalBar
from zonetrading_sdk.quant.benchmark import (
    BenchmarkReport,
    compute_benchmark_report,
    equity_to_returns,
)
from zonetrading_sdk.quant.regime import (
    DeflatedSharpeReport,
    RegimeState,
    _norm_cdf,
    _norm_ppf,
    deflated_sharpe_ratio,
    detect_market_regime,
)
from zonetrading_sdk.quant.risk_analytics import (
    PortfolioRiskReport,
    compute_portfolio_risk_report,
    correlation_matrix,
    covariance_matrix,
    historical_var_cvar,
    parametric_var,
    stress_test_scenarios,
)


def _assert_json_safe(test_case: unittest.TestCase, payload: dict) -> None:
    encoded = json.dumps(payload, allow_nan=False)
    test_case.assertIsInstance(encoded, str)


class TestBenchmarkReport(unittest.TestCase):
    def test_equity_to_returns_basic_and_edge_cases(self) -> None:
        self.assertEqual(equity_to_returns([]), [])
        self.assertEqual(equity_to_returns([100.0]), [])

        rets = equity_to_returns([100.0, 110.0, 99.0])
        self.assertEqual(len(rets), 2)
        self.assertAlmostEqual(rets[0], 0.10, places=12)
        self.assertAlmostEqual(rets[1], -0.10, places=12)

        # Non-finite and non-positive entries are skipped safely
        dirty = [100.0, float("nan"), 0.0, 100.0, 105.0, float("inf")]
        clean_rets = equity_to_returns(dirty)
        self.assertEqual(len(clean_rets), 1)
        self.assertAlmostEqual(clean_rets[0], 0.05, places=12)

    def test_exact_linear_alpha_beta_r_squared(self) -> None:
        # Rs = a + b * Rb with a = 0.001 per period, b = 2.0, Rf = 0
        bench = [0.01, -0.02, 0.015, -0.005, 0.02, -0.01, 0.005, 0.03, -0.015, 0.01]
        a = 0.001
        b = 2.0
        strat = [a + b * r for r in bench]
        ppy = 252.0

        report = compute_benchmark_report(
            strat,
            bench,
            periods_per_year=ppy,
            risk_free_rate_annual=0.0,
        )
        self.assertIsInstance(report, BenchmarkReport)
        self.assertEqual(report.observations, len(bench))
        self.assertIsNotNone(report.beta)
        self.assertIsNotNone(report.alpha_annual)
        self.assertIsNotNone(report.r_squared)
        self.assertIsNotNone(report.tracking_error_annual)
        self.assertIsNotNone(report.information_ratio)
        self.assertIsNotNone(report.treynor_ratio)
        self.assertIsNotNone(report.capture_ratio_up)
        self.assertIsNotNone(report.capture_ratio_down)

        self.assertAlmostEqual(report.beta, 2.0, places=10)
        self.assertAlmostEqual(report.alpha_annual, a * ppy, places=10)
        self.assertAlmostEqual(report.r_squared, 1.0, places=10)
        self.assertGreater(report.capture_ratio_up, 1.9)
        self.assertGreater(report.capture_ratio_down, 1.5)

        payload = report.payload()
        expected_keys = {
            "observations",
            "periodsPerYear",
            "riskFreeRateAnnual",
            "strategyTotalReturn",
            "benchmarkTotalReturn",
            "strategyCagr",
            "benchmarkCagr",
            "alpha",
            "beta",
            "rSquared",
            "trackingError",
            "informationRatio",
            "treynorRatio",
            "captureRatioUp",
            "captureRatioDown",
        }
        self.assertEqual(set(payload.keys()), expected_keys)
        _assert_json_safe(self, payload)

    def test_constant_series_and_empty_and_nan_inputs(self) -> None:
        empty = compute_benchmark_report([], [])
        self.assertEqual(empty.observations, 0)
        self.assertEqual(empty.strategy_total_return, 0.0)
        self.assertIsNone(empty.beta)
        self.assertIsNone(empty.alpha_annual)
        _assert_json_safe(self, empty.payload())

        single = compute_benchmark_report([0.05], [0.02])
        self.assertEqual(single.observations, 1)
        self.assertAlmostEqual(single.strategy_total_return, 0.05, places=12)
        self.assertIsNone(single.beta)
        self.assertIsNone(single.tracking_error_annual)
        _assert_json_safe(self, single.payload())

        # Constant benchmark => zero variance => beta/alpha/r2/treynor must be None
        const = compute_benchmark_report([0.01, 0.02, 0.03], [0.0, 0.0, 0.0])
        self.assertIsNone(const.beta)
        self.assertIsNone(const.alpha_annual)
        self.assertIsNone(const.r_squared)
        self.assertIsNone(const.treynor_ratio)
        _assert_json_safe(self, const.payload())

        # NaN / Inf filtered safely
        noisy = compute_benchmark_report(
            [0.01, float("nan"), 0.02, float("inf"), -0.01],
            [0.005, 0.01, 0.01, 0.02, -0.005],
        )
        self.assertEqual(noisy.observations, 3)
        self.assertAlmostEqual(noisy.beta, 2.0, places=10)
        _assert_json_safe(self, noisy.payload())


class TestRiskAnalytics(unittest.TestCase):
    def test_correlation_and_covariance_known_answers(self) -> None:
        # Orthogonal series: x = [1, -1, 1, -1], z = [1, 1, -1, -1]
        x = [0.01, -0.01, 0.01, -0.01]
        y_pos = [0.02, -0.02, 0.02, -0.02]   # corr = +1
        y_neg = [-0.03, 0.03, -0.03, 0.03]   # corr = -1
        z_orth = [0.01, 0.01, -0.01, -0.01]  # corr = 0
        const = [0.005, 0.005, 0.005, 0.005]  # zero variance

        series = {"X": x, "POS": y_pos, "NEG": y_neg, "ORTH": z_orth, "CONST": const}
        corr = correlation_matrix(series)
        cov = covariance_matrix(series, ddof=1)

        self.assertAlmostEqual(corr["X"]["X"], 1.0, places=12)
        self.assertAlmostEqual(corr["X"]["POS"], 1.0, places=12)
        self.assertAlmostEqual(corr["X"]["NEG"], -1.0, places=12)
        self.assertAlmostEqual(corr["X"]["ORTH"], 0.0, places=12)
        self.assertAlmostEqual(corr["X"]["CONST"], 0.0, places=12)
        self.assertAlmostEqual(corr["CONST"]["CONST"], 1.0, places=12)

        # Sample variance of x = (4 * 0.0001) / 3
        self.assertAlmostEqual(cov["X"]["X"], 0.0004 / 3.0, places=12)
        self.assertAlmostEqual(cov["X"]["POS"], 0.0008 / 3.0, places=12)
        self.assertAlmostEqual(cov["X"]["NEG"], -0.0012 / 3.0, places=12)
        self.assertAlmostEqual(cov["X"]["ORTH"], 0.0, places=12)

    def test_var_cvar_ordering_and_values(self) -> None:
        # 20 returns from -0.10 to +0.09
        returns = [(-10 + i) / 100.0 for i in range(20)]
        var95, cvar95 = historical_var_cvar(returns, confidence=0.95)
        var99, cvar99 = historical_var_cvar(returns, confidence=0.99)
        pvar95 = parametric_var(returns, confidence=0.95)
        pvar99 = parametric_var(returns, confidence=0.99)

        self.assertGreaterEqual(cvar95, var95)
        self.assertGreaterEqual(var95, 0.0)
        self.assertGreaterEqual(cvar99, var99)
        self.assertGreaterEqual(var99, var95)
        self.assertGreaterEqual(pvar99, pvar95)
        self.assertGreaterEqual(pvar95, 0.0)

        # All-positive returns => zero loss VaR/CVaR
        pos_var, pos_cvar = historical_var_cvar([0.01, 0.02, 0.03, 0.04], confidence=0.95)
        self.assertEqual(pos_var, 0.0)
        self.assertEqual(pos_cvar, 0.0)

        # Empty and NaN safety
        self.assertEqual(historical_var_cvar([]), (0.0, 0.0))
        self.assertEqual(parametric_var([]), 0.0)
        nan_var, nan_cvar = historical_var_cvar([float("nan"), float("inf"), -0.05])
        self.assertAlmostEqual(nan_var, 5.0, places=10)
        self.assertAlmostEqual(nan_cvar, 5.0, places=10)

    def test_stress_scenarios_and_portfolio_risk_report(self) -> None:
        returns_a = [0.01, -0.02, 0.015, -0.01, 0.005, -0.03, 0.02, -0.005, 0.01, -0.015]
        returns_b = [-0.005, 0.01, -0.01, 0.005, 0.01, -0.02, 0.015, 0.005, -0.005, 0.01]

        stress = stress_test_scenarios(returns_a, portfolio_value=100_000.0)
        names = [s.name for s in stress]
        self.assertIn("equity_shock_minus_10pct", names)
        self.assertIn("equity_shock_minus_20pct", names)
        self.assertIn("volatility_spike_2x", names)

        shock_10 = next(s for s in stress if s.name == "equity_shock_minus_10pct")
        self.assertAlmostEqual(shock_10.estimated_pnl_pct, -10.0, places=10)
        self.assertAlmostEqual(shock_10.estimated_pnl_value, -10_000.0, places=10)

        vol_2x = next(s for s in stress if s.name == "volatility_spike_2x")
        base_var95, _ = historical_var_cvar(returns_a, confidence=0.95)
        self.assertGreater(vol_2x.stressed_var_95_pct, base_var95)

        report = compute_portfolio_risk_report(
            {"A": returns_a, "B": returns_b},
            {"A": 0.6, "B": 0.4},
            portfolio_value=200_000.0,
            periods_per_year=252.0,
        )
        self.assertIsInstance(report, PortfolioRiskReport)
        self.assertEqual(report.symbols, ("A", "B"))
        self.assertIsNotNone(report.portfolio_volatility_annual)
        self.assertGreater(report.portfolio_volatility_annual, 0.0)
        self.assertGreaterEqual(report.var_95.historical_cvar_pct, report.var_95.historical_var_pct)
        self.assertGreaterEqual(report.var_99.historical_cvar_pct, report.var_99.historical_var_pct)
        self.assertGreaterEqual(report.var_99.historical_var_pct, report.var_95.historical_var_pct)

        payload = report.payload()
        expected_keys = {
            "symbols",
            "weights",
            "portfolioVolatilityAnnual",
            "correlationMatrix",
            "covarianceMatrix",
            "var95",
            "var99",
            "stressTests",
        }
        self.assertEqual(set(payload.keys()), expected_keys)
        _assert_json_safe(self, payload)

        # Empty portfolio risk report must also be JSON safe
        empty_report = compute_portfolio_risk_report({}, {})
        self.assertIsNone(empty_report.portfolio_volatility_annual)
        _assert_json_safe(self, empty_report.payload())


class TestRegimeAndDeflatedSharpe(unittest.TestCase):
    def _make_canonical_bars(self, closes: list[float], spread_pct: float = 0.004) -> list[CanonicalBar]:
        bars: list[CanonicalBar] = []
        for idx, c in enumerate(closes):
            h = c * (1.0 + spread_pct)
            low = c * (1.0 - spread_pct)
            bars.append(
                CanonicalBar(
                    time_sec=1_700_000_000 + idx * 86400,
                    open=c,
                    high=h,
                    low=low,
                    close=c,
                    volume=1000.0,
                    source="test",
                    timeframe="1d",
                )
            )
        return bars

    def test_detect_trend_up_canonical_bars(self) -> None:
        closes = [100.0 * (1.008 ** i) for i in range(60)]
        bars = self._make_canonical_bars(closes)
        state = detect_market_regime(bars)
        self.assertIsInstance(state, RegimeState)
        self.assertEqual(state.label, "TREND_UP")
        self.assertIsNotNone(state.adx)
        self.assertGreater(state.adx, 25.0)
        self.assertIsNotNone(state.trend_slope)
        self.assertGreater(state.trend_slope, 0.0)
        self.assertGreaterEqual(state.confidence, 0.5)
        self.assertLessEqual(state.confidence, 1.0)
        _assert_json_safe(self, state.payload())

    def test_detect_trend_down_short_dict_bars(self) -> None:
        closes = [200.0 * (0.992 ** i) for i in range(60)]
        bars = [{"h": c * 1.003, "l": c * 0.997, "c": c} for c in closes]
        state = detect_market_regime(bars)
        self.assertEqual(state.label, "TREND_DOWN")
        self.assertIsNotNone(state.adx)
        self.assertGreater(state.adx, 25.0)
        self.assertIsNotNone(state.trend_slope)
        self.assertLess(state.trend_slope, 0.0)
        _assert_json_safe(self, state.payload())

    def test_detect_sideway_regime(self) -> None:
        closes = [100.0 + (0.4 if i % 2 == 0 else -0.4) for i in range(60)]
        bars = [{"high": c + 0.5, "low": c - 0.5, "close": c} for c in closes]
        state = detect_market_regime(bars)
        self.assertEqual(state.label, "SIDEWAY")
        _assert_json_safe(self, state.payload())

    def test_detect_high_vol_spike_regime(self) -> None:
        # 80 calm bars (±0.2%) followed by 20 high-vol spike bars (±6%)
        closes = [100.0]
        for i in range(1, 80):
            step = 1.002 if i % 2 == 0 else 0.998
            closes.append(closes[-1] * step)
        for i in range(20):
            step = 1.06 if i % 2 == 0 else 0.94
            closes.append(closes[-1] * step)
        bars = self._make_canonical_bars(closes, spread_pct=0.01)
        state = detect_market_regime(bars, vol_period=15, vol_lookback=80)
        self.assertEqual(state.label, "HIGH_VOL")
        self.assertIsNotNone(state.volatility_percentile)
        self.assertGreaterEqual(state.volatility_percentile, 90.0)
        _assert_json_safe(self, state.payload())

    def test_regime_edge_cases(self) -> None:
        empty = detect_market_regime([])
        self.assertEqual(empty.label, "SIDEWAY")
        self.assertIsNone(empty.adx)
        _assert_json_safe(self, empty.payload())

        single = detect_market_regime([{"high": 101.0, "low": 99.0, "close": 100.0}])
        self.assertEqual(single.label, "SIDEWAY")
        _assert_json_safe(self, single.payload())

        dirty = detect_market_regime(
            [
                {"high": float("nan"), "low": 99.0, "close": 100.0},
                {"high": 100.0, "low": 100.0, "close": 100.0},
                {"high": 100.0, "low": 100.0, "close": 100.0},
            ]
        )
        self.assertEqual(dirty.label, "SIDEWAY")
        _assert_json_safe(self, dirty.payload())

    def test_norm_ppf_cdf_roundtrip(self) -> None:
        for p in (0.001, 0.01, 0.05, 0.25, 0.5, 0.75, 0.95, 0.99, 0.999):
            z = _norm_ppf(p)
            self.assertAlmostEqual(_norm_cdf(z), p, places=7)

    def test_deflated_sharpe_ratio_monotonic_in_trials_and_moments(self) -> None:
        r1 = deflated_sharpe_ratio(0.18, trials=1, n_obs=252)
        r10 = deflated_sharpe_ratio(0.18, trials=10, n_obs=252)
        r100 = deflated_sharpe_ratio(0.18, trials=100, n_obs=252)
        r1000 = deflated_sharpe_ratio(0.18, trials=1000, n_obs=252)

        self.assertIsInstance(r1, DeflatedSharpeReport)
        self.assertEqual(r1.benchmark_sharpe, 0.0)
        self.assertTrue(r1.is_statistically_significant)
        self.assertGreater(r1.deflated_sharpe_prob, r10.deflated_sharpe_prob)
        self.assertGreater(r10.deflated_sharpe_prob, r100.deflated_sharpe_prob)
        self.assertGreater(r100.deflated_sharpe_prob, r1000.deflated_sharpe_prob)
        self.assertFalse(r1000.is_statistically_significant)

        # Negative skew & fat tails (kurtosis=8) reduce DSR for positive Sharpe
        r_normal = deflated_sharpe_ratio(0.20, trials=5, n_obs=252, skew=0.0, kurtosis=3.0)
        r_fat_neg = deflated_sharpe_ratio(0.20, trials=5, n_obs=252, skew=-1.5, kurtosis=8.0)
        self.assertAlmostEqual(r_fat_neg.excess_kurtosis, 5.0, places=12)
        self.assertLess(r_fat_neg.deflated_sharpe_prob, r_normal.deflated_sharpe_prob)

        # Edge cases: tiny n_obs, NaN/Inf inputs, extreme skew
        for report in (
            deflated_sharpe_ratio(0.5, trials=10, n_obs=1),
            deflated_sharpe_ratio(float("nan"), trials=0, n_obs=0),
            deflated_sharpe_ratio(float("inf"), trials=5, n_obs=100, skew=float("nan"), kurtosis=float("inf")),
            deflated_sharpe_ratio(2.0, trials=10, n_obs=50, skew=10.0, kurtosis=1.0),
        ):
            self.assertGreaterEqual(report.deflated_sharpe_prob, 0.0)
            self.assertLessEqual(report.deflated_sharpe_prob, 1.0)
            _assert_json_safe(self, report.payload())


if __name__ == "__main__":
    unittest.main()
