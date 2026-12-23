"""Market regime detection and Bailey & López de Prado Deflated Sharpe Ratio."""

from __future__ import annotations

import math
import statistics
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

from zonetrading_sdk.ohlc.models import CanonicalBar

RegimeLabel = Literal["TREND_UP", "TREND_DOWN", "SIDEWAY", "HIGH_VOL"]

_EULER_MASCHERONI = 0.5772156649015329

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


def _norm_cdf(x: float) -> float:
    if not math.isfinite(x):
        return 0.5
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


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


@dataclass(frozen=True)
class RegimeState:
    """Detected market regime state with supporting indicators."""

    label: RegimeLabel
    adx: float | None
    trend_slope: float | None
    volatility_pct: float | None
    volatility_percentile: float | None
    confidence: float

    def payload(self) -> dict[str, Any]:
        return {
            "label": self.label,
            "adx": _to_finite(self.adx),
            "trendSlope": _to_finite(self.trend_slope),
            "volatilityPct": _to_finite(self.volatility_pct),
            "volatilityPercentile": _to_finite(self.volatility_percentile),
            "confidence": _to_finite_or_zero(self.confidence),
        }


@dataclass(frozen=True)
class DeflatedSharpeReport:
    """Bailey & López de Prado Deflated Sharpe Ratio report."""

    observed_sharpe: float
    benchmark_sharpe: float
    deflated_sharpe_prob: float
    trials: int
    observations: int
    skewness: float
    excess_kurtosis: float
    is_statistically_significant: bool

    def payload(self) -> dict[str, Any]:
        return {
            "observedSharpe": _to_finite_or_zero(self.observed_sharpe),
            "benchmarkSharpe": _to_finite_or_zero(self.benchmark_sharpe),
            "deflatedSharpeProb": _to_finite_or_zero(self.deflated_sharpe_prob),
            "trials": int(self.trials),
            "observations": int(self.observations),
            "skewness": _to_finite_or_zero(self.skewness),
            "excessKurtosis": _to_finite_or_zero(self.excess_kurtosis),
            "isStatisticallySignificant": bool(self.is_statistically_significant),
        }


def _extract_hlc(bar: CanonicalBar | Mapping[str, Any]) -> tuple[float, float, float] | None:
    if isinstance(bar, Mapping):
        raw_h = bar.get("high") if bar.get("high") is not None else bar.get("h")
        raw_l = bar.get("low") if bar.get("low") is not None else bar.get("l")
        raw_c = bar.get("close") if bar.get("close") is not None else bar.get("c")
    else:
        raw_h = getattr(bar, "high", None)
        if raw_h is None:
            raw_h = getattr(bar, "h", None)
        raw_l = getattr(bar, "low", None)
        if raw_l is None:
            raw_l = getattr(bar, "l", None)
        raw_c = getattr(bar, "close", None)
        if raw_c is None:
            raw_c = getattr(bar, "c", None)

    if raw_h is None or raw_l is None or raw_c is None:
        return None
    try:
        h = float(raw_h)
        low = float(raw_l)
        c = float(raw_c)
    except (TypeError, ValueError):
        return None
    if not (math.isfinite(h) and math.isfinite(low) and math.isfinite(c)):
        return None
    high_safe = max(h, low, c)
    low_safe = min(h, low, c)
    return (high_safe, low_safe, c)


def _compute_adx(
    highs: Sequence[float],
    lows: Sequence[float],
    closes: Sequence[float],
    period: int,
) -> float | None:
    n = len(closes)
    p = max(1, int(period))
    if n < p + 1:
        return None

    trs: list[float] = []
    pdms: list[float] = []
    mdms: list[float] = []

    for i in range(1, n):
        tr = max(
            highs[i] - lows[i],
            abs(highs[i] - closes[i - 1]),
            abs(lows[i] - closes[i - 1]),
        )
        up_move = highs[i] - highs[i - 1]
        down_move = lows[i - 1] - lows[i]
        pdm = up_move if (up_move > down_move and up_move > 0.0) else 0.0
        mdm = down_move if (down_move > up_move and down_move > 0.0) else 0.0
        trs.append(tr)
        pdms.append(pdm)
        mdms.append(mdm)

    if len(trs) < p:
        return None

    tr_smooth = sum(trs[:p])
    pdm_smooth = sum(pdms[:p])
    mdm_smooth = sum(mdms[:p])

    dxs: list[float] = []
    for idx in range(p - 1, len(trs)):
        if idx > p - 1:
            tr_smooth = tr_smooth - (tr_smooth / p) + trs[idx]
            pdm_smooth = pdm_smooth - (pdm_smooth / p) + pdms[idx]
            mdm_smooth = mdm_smooth - (mdm_smooth / p) + mdms[idx]

        if tr_smooth > 1e-12:
            plus_di = 100.0 * pdm_smooth / tr_smooth
            minus_di = 100.0 * mdm_smooth / tr_smooth
        else:
            plus_di = 0.0
            minus_di = 0.0

        di_sum = plus_di + minus_di
        dx = (100.0 * abs(plus_di - minus_di) / di_sum) if di_sum > 1e-12 else 0.0
        dxs.append(dx)

    if not dxs:
        return None

    if len(dxs) < p:
        return _to_finite(statistics.fmean(dxs))

    adx = statistics.fmean(dxs[:p])
    for dx in dxs[p:]:
        adx = ((adx * (p - 1)) + dx) / p
    return _to_finite(max(0.0, min(100.0, adx)))


def _compute_normalized_slope(closes: Sequence[float], period: int) -> float | None:
    n = len(closes)
    if n < 2:
        return None
    k = min(n, max(2, int(period)))
    window = closes[-k:]
    mean_y = statistics.fmean(window)
    if abs(mean_y) <= 1e-12:
        return 0.0
    mean_x = (k - 1) / 2.0
    denom = sum((x - mean_x) ** 2 for x in range(k))
    if denom <= 1e-18:
        return 0.0
    slope = sum((x - mean_x) * (y - mean_y) for x, y in enumerate(window)) / denom
    return _to_finite(slope / abs(mean_y))


def detect_market_regime(
    bars: Sequence[CanonicalBar | Mapping[str, Any]],
    *,
    adx_period: int = 14,
    slope_period: int = 20,
    vol_period: int = 20,
    vol_lookback: int = 100,
) -> RegimeState:
    """Classify the current market regime as TREND_UP, TREND_DOWN, SIDEWAY, or HIGH_VOL."""

    highs: list[float] = []
    lows: list[float] = []
    closes: list[float] = []
    for bar in bars:
        hlc = _extract_hlc(bar)
        if hlc is not None:
            highs.append(hlc[0])
            lows.append(hlc[1])
            closes.append(hlc[2])

    n = len(closes)
    if n < 2:
        return RegimeState(
            label="SIDEWAY",
            adx=None,
            trend_slope=None,
            volatility_pct=None,
            volatility_percentile=None,
            confidence=0.0,
        )

    adx = _compute_adx(highs, lows, closes, adx_period)
    trend_slope = _compute_normalized_slope(closes, slope_period)

    returns: list[float] = []
    for i in range(1, n):
        prev = closes[i - 1]
        if prev > 0.0:
            r = (closes[i] - prev) / prev
            if math.isfinite(r):
                returns.append(r)

    vp = max(2, int(vol_period))
    vlb = max(1, int(vol_lookback))

    volatility_pct: float | None = None
    volatility_percentile: float | None = None
    vol_expansion_ratio = 1.0

    if len(returns) >= vp:
        rolling_vols = [
            statistics.stdev(returns[end - vp : end])
            for end in range(vp, len(returns) + 1)
        ]
        lookback_vols = rolling_vols[-vlb:]
        current_vol = lookback_vols[-1]
        volatility_pct = _to_finite(current_vol * 100.0)

        if len(lookback_vols) == 1:
            volatility_percentile = 50.0
        else:
            below = sum(1 for v in lookback_vols if v < current_vol)
            equal = sum(1 for v in lookback_vols if v == current_vol)
            pct = ((below + 0.5 * equal) / len(lookback_vols)) * 100.0
            volatility_percentile = _to_finite(max(0.0, min(100.0, pct)))

        med_vol = statistics.median(lookback_vols)
        if med_vol > 1e-12:
            vol_expansion_ratio = current_vol / med_vol
        elif current_vol > 1e-12:
            vol_expansion_ratio = 10.0
    elif len(returns) >= 2:
        current_vol = statistics.stdev(returns)
        volatility_pct = _to_finite(current_vol * 100.0)
        volatility_percentile = 50.0

    # Classification priority:
    # 1. Extreme volatility expansion -> HIGH_VOL
    is_high_vol = False
    if (
        volatility_percentile is not None
        and volatility_pct is not None
        and volatility_percentile >= 90.0
        and vol_expansion_ratio >= 1.5
        and volatility_pct >= 0.5
    ):
        is_high_vol = True
    elif volatility_pct is not None and volatility_pct >= 4.0 and (adx is None or adx < 25.0):
        is_high_vol = True

    if is_high_vol:
        label: RegimeLabel = "HIGH_VOL"
        conf_base = (volatility_percentile / 100.0) if volatility_percentile is not None else 0.75
        confidence = max(0.5, min(1.0, conf_base))
    elif (
        trend_slope is not None
        and abs(trend_slope) > 1e-4
        and ((adx is not None and adx >= 25.0) or (adx is None and abs(trend_slope) >= 0.002))
    ):
        label = "TREND_UP" if trend_slope > 0.0 else "TREND_DOWN"
        if adx is not None:
            confidence = max(0.5, min(1.0, adx / 50.0))
        else:
            confidence = 0.6
    else:
        label = "SIDEWAY"
        if adx is not None:
            confidence = max(0.3, min(1.0, 1.0 - (adx / 50.0)))
        else:
            confidence = 0.5

    return RegimeState(
        label=label,
        adx=adx,
        trend_slope=trend_slope,
        volatility_pct=volatility_pct,
        volatility_percentile=volatility_percentile,
        confidence=_to_finite_or_zero(confidence),
    )


def deflated_sharpe_ratio(
    sharpe: float,
    *,
    trials: int,
    n_obs: int,
    skew: float = 0.0,
    kurtosis: float = 3.0,
) -> DeflatedSharpeReport:
    """Compute Bailey & López de Prado Deflated Sharpe Ratio (DSR).

    Args:
        sharpe: Observed non-annualized (per-period) Sharpe ratio.
        trials: Number of independent strategy/parameter trials tested (>= 1).
        n_obs: Number of return observations (>= 2 for valid inference).
        skew: Sample skewness of returns (0.0 for Normal).
        kurtosis: Pearson kurtosis of returns (3.0 for Normal; excess = kurtosis - 3.0).
    """

    sr = _to_finite_or_zero(sharpe)
    sk = _to_finite_or_zero(skew)
    kurt = float(kurtosis) if (kurtosis is not None and math.isfinite(float(kurtosis))) else 3.0
    excess_kurt = _to_finite_or_zero(kurt - 3.0)

    n_trials = max(1, int(trials))
    obs = max(0, int(n_obs))

    if obs <= 1:
        prob = 0.5 if sr == 0.0 else (1.0 if sr > 0.0 else 0.0)
        return DeflatedSharpeReport(
            observed_sharpe=sr,
            benchmark_sharpe=0.0,
            deflated_sharpe_prob=prob,
            trials=n_trials,
            observations=obs,
            skewness=sk,
            excess_kurtosis=excess_kurt,
            is_statistically_significant=False,
        )

    sqrt_t = math.sqrt(float(obs - 1))

    if n_trials == 1:
        sr_benchmark = 0.0
    else:
        z1 = _norm_ppf(1.0 - (1.0 / n_trials))
        z2 = _norm_ppf(1.0 - (1.0 / (n_trials * math.e)))
        expected_max_z = (1.0 - _EULER_MASCHERONI) * z1 + _EULER_MASCHERONI * z2
        sr_benchmark = _to_finite_or_zero(expected_max_z / sqrt_t)

    # Non-normality variance adjustment (Lo 2002 / Bailey & López de Prado 2014).
    # For Normal (skew=0, kurtosis=3): 1 - 0 + ((3 - 1)/4) * SR^2 = 1 + 0.5 * SR^2.
    var_factor = 1.0 - (sk * sr) + (((kurt - 1.0) / 4.0) * (sr * sr))
    denom = math.sqrt(max(var_factor, 1e-12))

    z_stat = ((sr - sr_benchmark) * sqrt_t) / denom
    dsr_prob = max(0.0, min(1.0, _norm_cdf(z_stat)))

    return DeflatedSharpeReport(
        observed_sharpe=sr,
        benchmark_sharpe=sr_benchmark,
        deflated_sharpe_prob=_to_finite_or_zero(dsr_prob),
        trials=n_trials,
        observations=obs,
        skewness=sk,
        excess_kurtosis=excess_kurt,
        is_statistically_significant=dsr_prob >= 0.95,
    )


__all__ = [
    "DeflatedSharpeReport",
    "RegimeLabel",
    "RegimeState",
    "deflated_sharpe_ratio",
    "detect_market_regime",
]
