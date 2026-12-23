"""Issue #48: Factor IC / RankIC / Quantile Spread / Turnover Diagnostics (Qlib-inspired).

Pure Python stdlib (zero heavy dependencies; 0 ``NaN``/``Inf`` in numeric outputs).
Computes per-period Pearson Information Coefficient (IC), tie-aware Spearman
RankIC, ICIR, RankICIR, Top-vs-Bottom Quantile Spread, and period-over-period
Factor Turnover.
"""

from __future__ import annotations

import math
import statistics
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any


def _clean_float(value: Any) -> float | None:
    """Return a finite float or None if missing/bool/NaN/Inf."""
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


def _safe_finite(value: float, default: float = 0.0) -> float:
    return float(value) if math.isfinite(value) else default


def _average_ranks(values: Sequence[float]) -> list[float]:
    """Compute 1-based average ranks (handling ties by midpoint rank)."""
    n = len(values)
    if n == 0:
        return []
    order = sorted(range(n), key=lambda idx: values[idx])
    ranks = [0.0] * n
    i = 0
    while i < n:
        j = i + 1
        val_i = values[order[i]]
        while j < n and values[order[j]] == val_i:
            j += 1
        # 1-based midpoint rank for slice [i, j)
        avg_rank = ((i + j - 1) / 2.0) + 1.0
        for k in range(i, j):
            ranks[order[k]] = avg_rank
        i = j
    return ranks


def _pearson_corr(xs: Sequence[float], ys: Sequence[float]) -> float:
    """Compute finite Pearson correlation on equal-length sequences; 0.0 on constant/short inputs."""
    n = len(xs)
    if n < 2 or n != len(ys):
        return 0.0
    mean_x = sum(xs) / n
    mean_y = sum(ys) / n
    cov = 0.0
    var_x = 0.0
    var_y = 0.0
    for x, y in zip(xs, ys):
        dx = x - mean_x
        dy = y - mean_y
        cov += dx * dy
        var_x += dx * dx
        var_y += dy * dy
    if var_x <= 1e-24 or var_y <= 1e-24:
        return 0.0
    denom = math.sqrt(var_x * var_y)
    if denom <= 1e-24 or not math.isfinite(denom):
        return 0.0
    corr = cov / denom
    if not math.isfinite(corr):
        return 0.0
    return max(-1.0, min(1.0, corr))


def _spearman_corr(xs: Sequence[float], ys: Sequence[float]) -> float:
    """Compute tie-aware Spearman RankIC using average ranks."""
    if len(xs) < 2 or len(xs) != len(ys):
        return 0.0
    return _pearson_corr(_average_ranks(xs), _average_ranks(ys))


@dataclass(frozen=True)
class PeriodFactorMetrics:
    """Single-period cross-sectional factor diagnostics."""

    period: Any
    sample_size: int
    ic: float
    rank_ic: float
    quantile_spread: float
    top_quantile_return: float
    bottom_quantile_return: float
    turnover: float | None = None

    def payload(self) -> dict[str, Any]:
        """Serialize single-period metrics to JSON-safe camelCase dict."""
        return {
            "period": self.period,
            "sampleSize": int(self.sample_size),
            "ic": _safe_finite(self.ic),
            "rankIc": _safe_finite(self.rank_ic),
            "quantileSpread": _safe_finite(self.quantile_spread),
            "topQuantileReturn": _safe_finite(self.top_quantile_return),
            "bottomQuantileReturn": _safe_finite(self.bottom_quantile_return),
            "turnover": _safe_finite(self.turnover) if self.turnover is not None else None,
        }


@dataclass(frozen=True)
class FactorDiagnosticsReport:
    """Cross-sectional & time-series summary diagnostics for an alpha factor."""

    periods_evaluated: int
    total_observations: int
    quantiles: int
    ic_mean: float
    ic_std: float
    icir: float
    rank_ic_mean: float
    rank_ic_std: float
    rank_ic_ir: float
    quantile_spread: float
    factor_turnover: float
    per_period: tuple[PeriodFactorMetrics, ...] = ()

    def payload(self) -> dict[str, Any]:
        """Serialize report to JSON-safe camelCase dict (0 NaN/Inf)."""
        return {
            "periodsEvaluated": int(self.periods_evaluated),
            "totalObservations": int(self.total_observations),
            "quantiles": int(self.quantiles),
            "icMean": _safe_finite(self.ic_mean),
            "icStd": _safe_finite(self.ic_std),
            "icir": _safe_finite(self.icir),
            "rankIcMean": _safe_finite(self.rank_ic_mean),
            "rankIcStd": _safe_finite(self.rank_ic_std),
            "rankIcIr": _safe_finite(self.rank_ic_ir),
            "quantileSpread": _safe_finite(self.quantile_spread),
            "factorTurnover": _safe_finite(self.factor_turnover),
            "perPeriod": [item.payload() for item in self.per_period],
        }


def _iter_aligned_periods(
    factor_by_period: Any,
    forward_returns_by_period: Any,
) -> list[tuple[Any, Any, Any]]:
    if factor_by_period is None or forward_returns_by_period is None:
        return []

    if isinstance(factor_by_period, Mapping) and isinstance(
        forward_returns_by_period, Mapping
    ):
        common = [k for k in factor_by_period.keys() if k in forward_returns_by_period]
        try:
            ordered_keys = sorted(common)
        except TypeError:
            ordered_keys = common
        return [
            (key, factor_by_period[key], forward_returns_by_period[key])
            for key in ordered_keys
        ]

    if (
        isinstance(factor_by_period, Sequence)
        and isinstance(forward_returns_by_period, Sequence)
        and not isinstance(factor_by_period, (str, bytes))
        and not isinstance(forward_returns_by_period, (str, bytes))
    ):
        n_periods = min(len(factor_by_period), len(forward_returns_by_period))
        return [
            (idx, factor_by_period[idx], forward_returns_by_period[idx])
            for idx in range(n_periods)
        ]

    raise TypeError(
        "factor_by_period and forward_returns_by_period must both be Mappings or Sequences"
    )


def _extract_period_pairs(
    factor_period: Any,
    return_period: Any,
) -> list[tuple[str, float, float]]:
    pairs: list[tuple[str, float, float]] = []
    if isinstance(factor_period, Mapping) and isinstance(return_period, Mapping):
        for sym, raw_f in factor_period.items():
            if sym not in return_period:
                continue
            f_val = _clean_float(raw_f)
            r_val = _clean_float(return_period[sym])
            if f_val is not None and r_val is not None:
                pairs.append((str(sym), f_val, r_val))
        return pairs

    if (
        isinstance(factor_period, Sequence)
        and isinstance(return_period, Sequence)
        and not isinstance(factor_period, (str, bytes))
        and not isinstance(return_period, (str, bytes))
    ):
        limit = min(len(factor_period), len(return_period))
        for idx in range(limit):
            f_val = _clean_float(factor_period[idx])
            r_val = _clean_float(return_period[idx])
            if f_val is not None and r_val is not None:
                pairs.append((str(idx), f_val, r_val))
        return pairs

    return pairs


def _compute_quantile_buckets(
    symbols: Sequence[str],
    factors: Sequence[float],
    returns: Sequence[float],
    quantiles: int,
) -> tuple[float, float, float, set[str]]:
    """Assign tie-aware average-rank quantile buckets and return spread + top symbols."""
    n = len(factors)
    if n < 2:
        return 0.0, 0.0, 0.0, set()

    # Check for constant factor input: all items belong to a single flat group.
    if max(factors) - min(factors) <= 1e-12:
        mean_ret = sum(returns) / n
        return 0.0, mean_ret, mean_ret, set(symbols)

    eff_q = min(max(2, quantiles), n)
    ranks_1_based = _average_ranks(factors)

    buckets: dict[int, list[tuple[str, float]]] = {}
    for sym, rank_val, ret in zip(symbols, ranks_1_based, returns):
        rank_0 = rank_val - 1.0
        bucket_idx = min(eff_q - 1, max(0, int((rank_0 * eff_q) / n)))
        buckets.setdefault(bucket_idx, []).append((sym, ret))

    min_bucket = min(buckets.keys())
    max_bucket = max(buckets.keys())
    bottom_items = buckets[min_bucket]
    top_items = buckets[max_bucket]

    bottom_ret = sum(ret for _, ret in bottom_items) / len(bottom_items)
    top_ret = sum(ret for _, ret in top_items) / len(top_items)
    spread = 0.0 if min_bucket == max_bucket else (top_ret - bottom_ret)
    top_symbols = {sym for sym, _ in top_items}
    return spread, top_ret, bottom_ret, top_symbols


def compute_factor_diagnostics(
    factor_by_period: Mapping[Any, Mapping[str, float | None]]
    | Sequence[Mapping[str, float | None]]
    | Sequence[Sequence[float | None]],
    forward_returns_by_period: Mapping[Any, Mapping[str, float | None]]
    | Sequence[Mapping[str, float | None]]
    | Sequence[Sequence[float | None]],
    *,
    quantiles: int = 5,
) -> FactorDiagnosticsReport:
    """Compute per-period IC/RankIC and aggregate factor diagnostics.

    Parameters
    ----------
    factor_by_period:
        Cross-sectional factor values per period (mapping ``period -> {symbol: val}``
        or sequence of per-period mappings/sequences).
    forward_returns_by_period:
        Realized forward returns aligned with ``factor_by_period``.
    quantiles:
        Target quantile count for Top-vs-Bottom spread and turnover (clamped >= 2).
    """
    q = max(2, int(quantiles))
    aligned = _iter_aligned_periods(factor_by_period, forward_returns_by_period)

    per_period: list[PeriodFactorMetrics] = []
    ics: list[float] = []
    rank_ics: list[float] = []
    spreads: list[float] = []
    turnovers: list[float] = []
    total_obs = 0
    prev_top_symbols: set[str] | None = None

    for period_key, f_period, r_period in aligned:
        pairs = _extract_period_pairs(f_period, r_period)
        if len(pairs) < 2:
            continue

        symbols = [p[0] for p in pairs]
        factors = [p[1] for p in pairs]
        returns = [p[2] for p in pairs]

        ic = _pearson_corr(factors, returns)
        rank_ic = _spearman_corr(factors, returns)
        spread, top_ret, bottom_ret, top_symbols = _compute_quantile_buckets(
            symbols, factors, returns, q
        )

        turnover: float | None = None
        if prev_top_symbols is not None and top_symbols:
            t_val = len(top_symbols - prev_top_symbols) / float(len(top_symbols))
            turnover = max(0.0, min(1.0, _safe_finite(t_val)))
            turnovers.append(turnover)
        prev_top_symbols = top_symbols

        ics.append(ic)
        rank_ics.append(rank_ic)
        spreads.append(spread)
        total_obs += len(pairs)

        per_period.append(
            PeriodFactorMetrics(
                period=period_key,
                sample_size=len(pairs),
                ic=_safe_finite(ic),
                rank_ic=_safe_finite(rank_ic),
                quantile_spread=_safe_finite(spread),
                top_quantile_return=_safe_finite(top_ret),
                bottom_quantile_return=_safe_finite(bottom_ret),
                turnover=turnover,
            )
        )

    n_eval = len(per_period)
    if n_eval == 0:
        return FactorDiagnosticsReport(
            periods_evaluated=0,
            total_observations=0,
            quantiles=q,
            ic_mean=0.0,
            ic_std=0.0,
            icir=0.0,
            rank_ic_mean=0.0,
            rank_ic_std=0.0,
            rank_ic_ir=0.0,
            quantile_spread=0.0,
            factor_turnover=0.0,
            per_period=(),
        )

    ic_mean = _safe_finite(statistics.fmean(ics))
    rank_ic_mean = _safe_finite(statistics.fmean(rank_ics))

    if n_eval >= 2:
        ic_std = _safe_finite(statistics.stdev(ics))
        rank_ic_std = _safe_finite(statistics.stdev(rank_ics))
    else:
        ic_std = 0.0
        rank_ic_std = 0.0

    icir = _safe_finite(ic_mean / ic_std) if ic_std > 1e-12 else 0.0
    rank_ic_ir = _safe_finite(rank_ic_mean / rank_ic_std) if rank_ic_std > 1e-12 else 0.0
    quantile_spread = _safe_finite(statistics.fmean(spreads))
    factor_turnover = (
        max(0.0, min(1.0, _safe_finite(statistics.fmean(turnovers))))
        if turnovers
        else 0.0
    )

    return FactorDiagnosticsReport(
        periods_evaluated=n_eval,
        total_observations=total_obs,
        quantiles=q,
        ic_mean=ic_mean,
        ic_std=ic_std,
        icir=icir,
        rank_ic_mean=rank_ic_mean,
        rank_ic_std=rank_ic_std,
        rank_ic_ir=rank_ic_ir,
        quantile_spread=quantile_spread,
        factor_turnover=factor_turnover,
        per_period=tuple(per_period),
    )


__all__ = [
    "FactorDiagnosticsReport",
    "PeriodFactorMetrics",
    "compute_factor_diagnostics",
]
