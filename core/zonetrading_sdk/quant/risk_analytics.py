"""Portfolio risk analytics: correlation, covariance, VaR/CVaR, and stress testing."""

from __future__ import annotations

import math
import statistics
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

# Acklam rational approximation coefficients for inverse standard normal CDF.
_PPF_A = (
    -3.969683028665376e01,
    2.209460984245205e02,
    -2.759285104469687e02,
    1.383577518672690e02,
    -3.066479806614716e01,
    2.506628277459239e00,
)
_PPF_B = (
    -5.447609879822406e01,
    1.615858368580409e02,
    -1.556989798598866e02,
    6.680131188771972e01,
    -1.328068155288572e01,
)
_PPF_C = (
    -7.784894002430293e-03,
    -3.223964580411365e-01,
    -2.400758277161838e00,
    -2.549732539343734e00,
    4.374664141464968e00,
    2.938163982698783e00,
)
_PPF_D = (
    7.784695709041462e-03,
    3.224671290700398e-01,
    2.445134137142996e00,
    3.754408661907416e00,
)

_DEFAULT_STRESS_SCENARIOS: tuple[dict[str, Any], ...] = (
    {
        "name": "equity_shock_minus_10pct",
        "shock_pct": -10.0,
        "vol_multiplier": 1.0,
    },
    {
        "name": "equity_shock_minus_20pct",
        "shock_pct": -20.0,
        "vol_multiplier": 1.0,
    },
    {
        "name": "volatility_spike_2x",
        "shock_pct": 0.0,
        "vol_multiplier": 2.0,
    },
    {
        "name": "crash_shock_minus_20pct_vol_2x",
        "shock_pct": -20.0,
        "vol_multiplier": 2.0,
    },
)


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


def _clean_returns(returns: Sequence[float]) -> list[float]:
    clean: list[float] = []
    for item in returns:
        try:
            val = float(item)
        except (TypeError, ValueError):
            continue
        if math.isfinite(val):
            clean.append(val)
    return clean


def _norm_ppf(p: float) -> float:
    """Inverse standard normal CDF (Acklam's approximation, max error < 1.15e-9)."""

    p_clamped = min(max(float(p), 1e-12), 1.0 - 1e-12)
    p_low = 0.02425
    p_high = 1.0 - p_low

    if p_clamped < p_low:
        q = math.sqrt(-2.0 * math.log(p_clamped))
        num = (((((_PPF_C[0] * q + _PPF_C[1]) * q + _PPF_C[2]) * q + _PPF_C[3]) * q + _PPF_C[4]) * q) + _PPF_C[5]
        den = ((((_PPF_D[0] * q + _PPF_D[1]) * q + _PPF_D[2]) * q + _PPF_D[3]) * q) + 1.0
        return num / den

    if p_clamped <= p_high:
        q = p_clamped - 0.5
        r = q * q
        num = (((((_PPF_A[0] * r + _PPF_A[1]) * r + _PPF_A[2]) * r + _PPF_A[3]) * r + _PPF_A[4]) * r + _PPF_A[5]) * q
        den = (((((_PPF_B[0] * r + _PPF_B[1]) * r + _PPF_B[2]) * r + _PPF_B[3]) * r + _PPF_B[4]) * r) + 1.0
        return num / den

    q = math.sqrt(-2.0 * math.log(1.0 - p_clamped))
    num = (((((_PPF_C[0] * q + _PPF_C[1]) * q + _PPF_C[2]) * q + _PPF_C[3]) * q + _PPF_C[4]) * q) + _PPF_C[5]
    den = ((((_PPF_D[0] * q + _PPF_D[1]) * q + _PPF_D[2]) * q + _PPF_D[3]) * q) + 1.0
    return -(num / den)


def _clamp_confidence(confidence: float) -> float:
    try:
        conf = float(confidence)
    except (TypeError, ValueError):
        return 0.95
    if not math.isfinite(conf) or conf <= 0.0 or conf >= 1.0:
        return 0.95
    return conf


@dataclass(frozen=True)
class VarCvarMetric:
    """Value-at-Risk and Conditional Value-at-Risk (Expected Shortfall) in positive loss %."""

    confidence: float
    historical_var_pct: float
    historical_cvar_pct: float
    parametric_var_pct: float

    def payload(self) -> dict[str, Any]:
        return {
            "confidence": _to_finite_or_zero(self.confidence),
            "historicalVarPct": _to_finite_or_zero(self.historical_var_pct),
            "historicalCvarPct": _to_finite_or_zero(self.historical_cvar_pct),
            "parametricVarPct": _to_finite_or_zero(self.parametric_var_pct),
        }


@dataclass(frozen=True)
class StressScenarioResult:
    """Result of a portfolio shock / volatility expansion stress scenario."""

    name: str
    shock_pct: float
    vol_multiplier: float
    estimated_pnl_pct: float
    estimated_pnl_value: float
    stressed_var_95_pct: float

    def payload(self) -> dict[str, Any]:
        return {
            "name": str(self.name),
            "shockPct": _to_finite_or_zero(self.shock_pct),
            "volMultiplier": _to_finite_or_zero(self.vol_multiplier),
            "estimatedPnlPct": _to_finite_or_zero(self.estimated_pnl_pct),
            "estimatedPnlValue": _to_finite_or_zero(self.estimated_pnl_value),
            "stressedVar95Pct": _to_finite_or_zero(self.stressed_var_95_pct),
        }


@dataclass(frozen=True)
class PortfolioRiskReport:
    """Comprehensive multi-asset portfolio risk report."""

    symbols: tuple[str, ...]
    weights: dict[str, float]
    portfolio_volatility_annual: float | None
    correlation_matrix: dict[str, dict[str, float]]
    covariance_matrix: dict[str, dict[str, float]]
    var_95: VarCvarMetric
    var_99: VarCvarMetric
    stress_tests: tuple[StressScenarioResult, ...]

    def payload(self) -> dict[str, Any]:
        return {
            "symbols": list(self.symbols),
            "weights": {k: _to_finite_or_zero(v) for k, v in self.weights.items()},
            "portfolioVolatilityAnnual": _to_finite(self.portfolio_volatility_annual),
            "correlationMatrix": {
                row: {col: _to_finite_or_zero(val) for col, val in cols.items()}
                for row, cols in self.correlation_matrix.items()
            },
            "covarianceMatrix": {
                row: {col: _to_finite_or_zero(val) for col, val in cols.items()}
                for row, cols in self.covariance_matrix.items()
            },
            "var95": self.var_95.payload(),
            "var99": self.var_99.payload(),
            "stressTests": [item.payload() for item in self.stress_tests],
        }


def _aligned_pairs(
    series_a: Sequence[float],
    series_b: Sequence[float],
) -> tuple[list[float], list[float]]:
    n = min(len(series_a), len(series_b))
    xs: list[float] = []
    ys: list[float] = []
    for idx in range(n):
        try:
            a = float(series_a[idx])
            b = float(series_b[idx])
        except (TypeError, ValueError):
            continue
        if math.isfinite(a) and math.isfinite(b):
            xs.append(a)
            ys.append(b)
    return xs, ys


def covariance_matrix(
    return_series: Mapping[str, Sequence[float]],
    *,
    ddof: int = 1,
) -> dict[str, dict[str, float]]:
    """Compute the symmetric pairwise covariance matrix for symbol return series."""

    symbols = list(return_series.keys())
    ddof_safe = max(0, int(ddof))
    matrix: dict[str, dict[str, float]] = {s: {} for s in symbols}

    for i, sym_i in enumerate(symbols):
        for j in range(i, len(symbols)):
            sym_j = symbols[j]
            xs, ys = _aligned_pairs(return_series[sym_i], return_series[sym_j])
            n = len(xs)
            if n <= ddof_safe or n < 2:
                cov = 0.0
            else:
                mx = statistics.fmean(xs)
                my = statistics.fmean(ys)
                cov = _to_finite_or_zero(
                    sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / (n - ddof_safe)
                )
            matrix[sym_i][sym_j] = cov
            matrix[sym_j][sym_i] = cov

    return matrix


def correlation_matrix(
    return_series: Mapping[str, Sequence[float]],
) -> dict[str, dict[str, float]]:
    """Compute the symmetric pairwise Pearson correlation matrix in [-1.0, 1.0]."""

    symbols = list(return_series.keys())
    matrix: dict[str, dict[str, float]] = {s: {} for s in symbols}

    for i, sym_i in enumerate(symbols):
        for j in range(i, len(symbols)):
            sym_j = symbols[j]
            if sym_i == sym_j:
                matrix[sym_i][sym_j] = 1.0
                continue
            xs, ys = _aligned_pairs(return_series[sym_i], return_series[sym_j])
            n = len(xs)
            if n < 2:
                corr = 0.0
            else:
                mx = statistics.fmean(xs)
                my = statistics.fmean(ys)
                dx = [x - mx for x in xs]
                dy = [y - my for y in ys]
                ss_x = sum(v * v for v in dx)
                ss_y = sum(v * v for v in dy)
                denom = math.sqrt(ss_x * ss_y)
                if denom <= 1e-18:
                    corr = 0.0
                else:
                    raw = sum(a * b for a, b in zip(dx, dy)) / denom
                    corr = _to_finite_or_zero(max(-1.0, min(1.0, raw)))
            matrix[sym_i][sym_j] = corr
            matrix[sym_j][sym_i] = corr

    return matrix


def historical_var_cvar(
    returns: Sequence[float],
    *,
    confidence: float = 0.95,
) -> tuple[float, float]:
    """Compute Historical VaR and CVaR (Expected Shortfall) as positive loss percentages.

    Inputs are decimal returns (e.g. ``-0.025`` for -2.5%).
    Outputs are ``(var_pct, cvar_pct)`` guaranteeing ``cvar_pct >= var_pct >= 0.0``.
    """

    clean = _clean_returns(returns)
    if not clean:
        return (0.0, 0.0)

    conf = _clamp_confidence(confidence)
    alpha = 1.0 - conf
    sorted_r = sorted(clean)
    n = len(sorted_r)

    pos = alpha * (n - 1)
    lo = int(math.floor(pos))
    hi = int(math.ceil(pos))
    frac = pos - lo
    quantile = sorted_r[lo] + frac * (sorted_r[hi] - sorted_r[lo])

    tail = [r for r in sorted_r if r <= quantile]
    if not tail:
        tail = [sorted_r[0]]
    tail_mean = statistics.fmean(tail)

    var_pct = _to_finite_or_zero(max(0.0, -quantile * 100.0))
    cvar_pct = _to_finite_or_zero(max(var_pct, max(0.0, -tail_mean * 100.0)))
    return (var_pct, cvar_pct)


def parametric_var(
    returns: Sequence[float],
    *,
    confidence: float = 0.95,
) -> float:
    """Compute Gaussian parametric VaR as a positive loss percentage.

    Inputs are decimal returns (e.g. ``-0.025`` for -2.5%).
    """

    clean = _clean_returns(returns)
    if not clean:
        return 0.0
    if len(clean) == 1:
        return _to_finite_or_zero(max(0.0, -clean[0] * 100.0))

    conf = _clamp_confidence(confidence)
    mean_r = statistics.fmean(clean)
    std_r = statistics.stdev(clean)
    z = _norm_ppf(conf)
    threshold = mean_r - z * std_r
    return _to_finite_or_zero(max(0.0, -threshold * 100.0))


def stress_test_scenarios(
    returns: Sequence[float],
    *,
    portfolio_value: float = 100000.0,
    scenarios: Sequence[dict[str, Any]] | None = None,
) -> list[StressScenarioResult]:
    """Evaluate portfolio stress scenarios (shocks and volatility multipliers)."""

    clean = _clean_returns(returns)
    pv = _to_finite_or_zero(portfolio_value)
    scenario_list = list(scenarios) if scenarios is not None else list(_DEFAULT_STRESS_SCENARIOS)

    mean_r = statistics.fmean(clean) if clean else 0.0
    results: list[StressScenarioResult] = []

    for idx, sc in enumerate(scenario_list):
        name = str(sc.get("name", f"scenario_{idx + 1}"))
        raw_shock = sc.get("shock_pct", sc.get("shockPct", 0.0))
        raw_vol_mult = sc.get("vol_multiplier", sc.get("volMultiplier", 1.0))

        shock_pct = _to_finite_or_zero(raw_shock)
        vol_mult = max(0.0, _to_finite_or_zero(raw_vol_mult))
        shock_dec = shock_pct / 100.0

        est_pnl_pct = shock_pct
        est_pnl_val = _to_finite_or_zero(pv * shock_dec)

        if clean:
            stressed_returns = [
                mean_r + (r - mean_r) * vol_mult + shock_dec for r in clean
            ]
            stressed_var_95, _ = historical_var_cvar(stressed_returns, confidence=0.95)
        else:
            stressed_var_95 = _to_finite_or_zero(max(0.0, -shock_pct))

        results.append(
            StressScenarioResult(
                name=name,
                shock_pct=shock_pct,
                vol_multiplier=vol_mult,
                estimated_pnl_pct=est_pnl_pct,
                estimated_pnl_value=est_pnl_val,
                stressed_var_95_pct=stressed_var_95,
            )
        )

    return results


def compute_portfolio_risk_report(
    return_series: Mapping[str, Sequence[float]],
    weights: Mapping[str, float],
    *,
    portfolio_value: float = 100000.0,
    periods_per_year: float = 252.0,
) -> PortfolioRiskReport:
    """Compute full portfolio risk report across symbols and weights."""

    symbols = tuple(return_series.keys())
    clean_weights = {
        sym: _to_finite_or_zero(weights.get(sym, 0.0)) for sym in symbols
    }

    ppy = float(periods_per_year)
    if not math.isfinite(ppy) or ppy <= 0.0:
        ppy = 252.0

    corr = correlation_matrix(return_series)
    cov = covariance_matrix(return_series, ddof=1)

    port_returns: list[float] = []
    if symbols:
        min_len = min(len(return_series[sym]) for sym in symbols)
        for t in range(min_len):
            valid = True
            r_p = 0.0
            for sym in symbols:
                try:
                    val = float(return_series[sym][t])
                except (TypeError, ValueError):
                    valid = False
                    break
                if not math.isfinite(val):
                    valid = False
                    break
                r_p += clean_weights[sym] * val
            if valid and math.isfinite(r_p):
                port_returns.append(r_p)

    port_vol_ann: float | None = None
    if len(port_returns) >= 2 and symbols:
        port_var = 0.0
        for sym_a in symbols:
            wa = clean_weights[sym_a]
            for sym_b in symbols:
                port_var += wa * clean_weights[sym_b] * cov[sym_a][sym_b]
        if math.isfinite(port_var):
            port_vol_ann = _to_finite(math.sqrt(max(0.0, port_var) * ppy))

    var95_h, cvar95_h = historical_var_cvar(port_returns, confidence=0.95)
    var95_p = parametric_var(port_returns, confidence=0.95)
    var_95 = VarCvarMetric(
        confidence=0.95,
        historical_var_pct=var95_h,
        historical_cvar_pct=cvar95_h,
        parametric_var_pct=var95_p,
    )

    var99_h, cvar99_h = historical_var_cvar(port_returns, confidence=0.99)
    var99_p = parametric_var(port_returns, confidence=0.99)
    var_99 = VarCvarMetric(
        confidence=0.99,
        historical_var_pct=var99_h,
        historical_cvar_pct=cvar99_h,
        parametric_var_pct=var99_p,
    )

    stresses = tuple(
        stress_test_scenarios(port_returns, portfolio_value=portfolio_value)
    )

    return PortfolioRiskReport(
        symbols=symbols,
        weights=clean_weights,
        portfolio_volatility_annual=port_vol_ann,
        correlation_matrix=corr,
        covariance_matrix=cov,
        var_95=var_95,
        var_99=var_99,
        stress_tests=stresses,
    )


__all__ = [
    "PortfolioRiskReport",
    "StressScenarioResult",
    "VarCvarMetric",
    "compute_portfolio_risk_report",
    "correlation_matrix",
    "covariance_matrix",
    "historical_var_cvar",
    "parametric_var",
    "stress_test_scenarios",
]
