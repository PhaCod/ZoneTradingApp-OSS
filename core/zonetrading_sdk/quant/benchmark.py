"""Benchmark comparison and attribution metrics (zero external dependencies)."""

from __future__ import annotations

import math
import statistics
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any


def _to_finite(value: float | None) -> float | None:
    if value is None:
        return None
    val = float(value)
    if not math.isfinite(val):
        return None
    return val


def _to_finite_or_zero(value: float | None) -> float:
    res = _to_finite(value)
    return 0.0 if res is None else res


def _compounded_growth(returns: Sequence[float]) -> float | None:
    growth = 1.0
    for r in returns:
        growth *= 1.0 + r
        if not math.isfinite(growth):
            return None
    return growth


def _compute_cagr(
    growth: float | None,
    observations: int,
    periods_per_year: float,
) -> float | None:
    if growth is None or observations <= 0 or periods_per_year <= 0.0:
        return None
    if growth <= 0.0:
        return None
    try:
        cagr = (growth ** (periods_per_year / observations)) - 1.0
    except (OverflowError, ValueError):
        return None
    return _to_finite(cagr)


def _capture_ratio(
    strat_subset: Sequence[float],
    bench_subset: Sequence[float],
) -> float | None:
    k = len(strat_subset)
    if k == 0 or len(bench_subset) != k:
        return None

    strat_growth = _compounded_growth(strat_subset)
    bench_growth = _compounded_growth(bench_subset)

    if (
        strat_growth is not None
        and bench_growth is not None
        and strat_growth > 0.0
        and bench_growth > 0.0
    ):
        try:
            strat_geom = (strat_growth ** (1.0 / k)) - 1.0
            bench_geom = (bench_growth ** (1.0 / k)) - 1.0
        except (OverflowError, ValueError):
            strat_geom = statistics.fmean(strat_subset)
            bench_geom = statistics.fmean(bench_subset)
        if abs(bench_geom) > 1e-12:
            return _to_finite(strat_geom / bench_geom)
        return None

    strat_avg = statistics.fmean(strat_subset)
    bench_avg = statistics.fmean(bench_subset)
    if abs(bench_avg) <= 1e-12:
        return None
    return _to_finite(strat_avg / bench_avg)


@dataclass(frozen=True)
class BenchmarkReport:
    """Canonical benchmark comparison report between a strategy and a benchmark."""

    observations: int
    periods_per_year: float
    risk_free_rate_annual: float
    strategy_total_return: float
    benchmark_total_return: float
    strategy_cagr: float | None
    benchmark_cagr: float | None
    alpha_annual: float | None
    beta: float | None
    r_squared: float | None
    tracking_error_annual: float | None
    information_ratio: float | None
    treynor_ratio: float | None
    capture_ratio_up: float | None
    capture_ratio_down: float | None

    def payload(self) -> dict[str, Any]:
        """Serialize report to camelCase JSON-safe dict (no NaN/Inf)."""

        return {
            "observations": int(self.observations),
            "periodsPerYear": _to_finite_or_zero(self.periods_per_year),
            "riskFreeRateAnnual": _to_finite_or_zero(self.risk_free_rate_annual),
            "strategyTotalReturn": _to_finite_or_zero(self.strategy_total_return),
            "benchmarkTotalReturn": _to_finite_or_zero(self.benchmark_total_return),
            "strategyCagr": _to_finite(self.strategy_cagr),
            "benchmarkCagr": _to_finite(self.benchmark_cagr),
            "alpha": _to_finite(self.alpha_annual),
            "beta": _to_finite(self.beta),
            "rSquared": _to_finite(self.r_squared),
            "trackingError": _to_finite(self.tracking_error_annual),
            "informationRatio": _to_finite(self.information_ratio),
            "treynorRatio": _to_finite(self.treynor_ratio),
            "captureRatioUp": _to_finite(self.capture_ratio_up),
            "captureRatioDown": _to_finite(self.capture_ratio_down),
        }


def equity_to_returns(equity_curve: Sequence[float]) -> list[float]:
    """Convert a sequence of equity values into periodic simple decimal returns.

    Non-finite values or non-positive denominators are skipped safely.
    """

    if not equity_curve or len(equity_curve) < 2:
        return []

    returns: list[float] = []
    for idx in range(1, len(equity_curve)):
        try:
            prev = float(equity_curve[idx - 1])
            curr = float(equity_curve[idx])
        except (TypeError, ValueError):
            continue
        if not (math.isfinite(prev) and math.isfinite(curr)) or prev <= 0.0:
            continue
        r = (curr - prev) / prev
        if math.isfinite(r):
            returns.append(r)
    return returns


def compute_benchmark_report(
    strategy_returns: Sequence[float],
    benchmark_returns: Sequence[float],
    *,
    periods_per_year: float = 252.0,
    risk_free_rate_annual: float = 0.0,
) -> BenchmarkReport:
    """Compute benchmark attribution metrics from aligned periodic decimal returns."""

    ppy = float(periods_per_year)
    if not math.isfinite(ppy) or ppy <= 0.0:
        ppy = 252.0

    rf_ann = float(risk_free_rate_annual)
    if not math.isfinite(rf_ann):
        rf_ann = 0.0

    aligned_len = min(len(strategy_returns), len(benchmark_returns))
    strat: list[float] = []
    bench: list[float] = []
    for idx in range(aligned_len):
        try:
            rs = float(strategy_returns[idx])
            rb = float(benchmark_returns[idx])
        except (TypeError, ValueError):
            continue
        if math.isfinite(rs) and math.isfinite(rb):
            strat.append(rs)
            bench.append(rb)

    n = len(strat)
    if n == 0:
        return BenchmarkReport(
            observations=0,
            periods_per_year=ppy,
            risk_free_rate_annual=rf_ann,
            strategy_total_return=0.0,
            benchmark_total_return=0.0,
            strategy_cagr=None,
            benchmark_cagr=None,
            alpha_annual=None,
            beta=None,
            r_squared=None,
            tracking_error_annual=None,
            information_ratio=None,
            treynor_ratio=None,
            capture_ratio_up=None,
            capture_ratio_down=None,
        )

    strat_growth = _compounded_growth(strat)
    bench_growth = _compounded_growth(bench)

    strat_total = _to_finite_or_zero((strat_growth - 1.0) if strat_growth is not None else 0.0)
    bench_total = _to_finite_or_zero((bench_growth - 1.0) if bench_growth is not None else 0.0)

    strat_cagr = _compute_cagr(strat_growth, n, ppy)
    bench_cagr = _compute_cagr(bench_growth, n, ppy)

    mean_s = statistics.fmean(strat)
    mean_b = statistics.fmean(bench)
    rf_period = rf_ann / ppy

    beta: float | None = None
    alpha_annual: float | None = None
    r_squared: float | None = None
    tracking_error_annual: float | None = None
    information_ratio: float | None = None
    treynor_ratio: float | None = None

    if n >= 2:
        ss_b = sum((b - mean_b) ** 2 for b in bench)
        ss_s = sum((s - mean_s) ** 2 for s in strat)
        ss_sb = sum((s - mean_s) * (b - mean_b) for s, b in zip(strat, bench))

        var_b = ss_b / (n - 1)
        var_s = ss_s / (n - 1)
        cov_sb = ss_sb / (n - 1)

        if var_b > 1e-18:
            beta = _to_finite(cov_sb / var_b)
            if beta is not None:
                alpha_period = (mean_s - rf_period) - beta * (mean_b - rf_period)
                alpha_annual = _to_finite(alpha_period * ppy)
                if abs(beta) > 1e-12:
                    rp_ann = mean_s * ppy
                    treynor_ratio = _to_finite((rp_ann - rf_ann) / beta)

        if var_b > 1e-18 and var_s > 1e-18:
            denom = math.sqrt(var_s * var_b)
            if denom > 1e-18:
                corr = max(-1.0, min(1.0, cov_sb / denom))
                r_squared = _to_finite(corr * corr)

        active = [s - b for s, b in zip(strat, bench)]
        active_std = statistics.stdev(active)
        tracking_error_annual = _to_finite(active_std * math.sqrt(ppy))
        if tracking_error_annual is not None and tracking_error_annual > 1e-12:
            active_ann = statistics.fmean(active) * ppy
            information_ratio = _to_finite(active_ann / tracking_error_annual)

    up_s = [s for s, b in zip(strat, bench) if b > 0.0]
    up_b = [b for b in bench if b > 0.0]
    down_s = [s for s, b in zip(strat, bench) if b < 0.0]
    down_b = [b for b in bench if b < 0.0]

    capture_up = _capture_ratio(up_s, up_b)
    capture_down = _capture_ratio(down_s, down_b)

    return BenchmarkReport(
        observations=n,
        periods_per_year=ppy,
        risk_free_rate_annual=rf_ann,
        strategy_total_return=strat_total,
        benchmark_total_return=bench_total,
        strategy_cagr=strat_cagr,
        benchmark_cagr=bench_cagr,
        alpha_annual=alpha_annual,
        beta=beta,
        r_squared=r_squared,
        tracking_error_annual=tracking_error_annual,
        information_ratio=information_ratio,
        treynor_ratio=treynor_ratio,
        capture_ratio_up=capture_up,
        capture_ratio_down=capture_down,
    )


__all__ = [
    "BenchmarkReport",
    "compute_benchmark_report",
    "equity_to_returns",
]
