"""Equity fundamental snapshots and cross-sectional multi-factor scoring."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Mapping, Sequence

DEFAULT_FACTOR_WEIGHTS: dict[str, float] = {
    "value": 0.25,
    "quality": 0.25,
    "growth": 0.25,
    "momentum": 0.25,
}


def _clean_optional_float(value: float | int | None) -> float | None:
    """Return a finite float or None if missing/NaN/Inf."""
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


@dataclass(frozen=True)
class FundamentalSnapshot:
    """Point-in-time fundamental and liquidity snapshot for an equity symbol.

    Ratio metrics (``roe``, ``roa``, ``eps_growth``, ``revenue_growth``,
    ``debt_to_equity``) are expressed as decimals (e.g. ``0.18`` = 18%).
    """

    symbol: str
    pe: float | None = None
    pb: float | None = None
    roe: float | None = None
    roa: float | None = None
    eps_growth: float | None = None
    revenue_growth: float | None = None
    debt_to_equity: float | None = None
    free_cash_flow: float | None = None
    market_cap: float | None = None
    avg_daily_value: float | None = None
    sector: str = ""
    currency: str = "VND"
    as_of_sec: int = 0

    def payload(self) -> dict[str, Any]:
        """Serialize snapshot to camelCase JSON-safe dict."""
        return {
            "symbol": str(self.symbol),
            "pe": _clean_optional_float(self.pe),
            "pb": _clean_optional_float(self.pb),
            "roe": _clean_optional_float(self.roe),
            "roa": _clean_optional_float(self.roa),
            "epsGrowth": _clean_optional_float(self.eps_growth),
            "revenueGrowth": _clean_optional_float(self.revenue_growth),
            "debtToEquity": _clean_optional_float(self.debt_to_equity),
            "freeCashFlow": _clean_optional_float(self.free_cash_flow),
            "marketCap": _clean_optional_float(self.market_cap),
            "avgDailyValue": _clean_optional_float(self.avg_daily_value),
            "sector": str(self.sector),
            "currency": str(self.currency),
            "asOfSec": int(self.as_of_sec),
        }


@dataclass(frozen=True)
class FactorScore:
    """Cross-sectional factor scores normalized to 0..100."""

    symbol: str
    value_score: float | None
    quality_score: float | None
    growth_score: float | None
    momentum_score: float | None
    composite_score: float

    def payload(self) -> dict[str, Any]:
        """Serialize factor score to camelCase JSON-safe dict."""
        comp = _clean_optional_float(self.composite_score)
        return {
            "symbol": str(self.symbol),
            "valueScore": _clean_optional_float(self.value_score),
            "qualityScore": _clean_optional_float(self.quality_score),
            "growthScore": _clean_optional_float(self.growth_score),
            "momentumScore": _clean_optional_float(self.momentum_score),
            "compositeScore": 0.0 if comp is None else comp,
        }


def _percentile_ranks(
    values_by_symbol: Mapping[str, float | None],
    *,
    higher_is_better: bool = True,
) -> dict[str, float | None]:
    """Compute tie-aware cross-sectional percentile ranks on [0.0, 100.0]."""
    valid: list[tuple[str, float]] = [
        (sym, val)
        for sym, val in values_by_symbol.items()
        if val is not None and math.isfinite(val)
    ]
    out: dict[str, float | None] = {sym: None for sym in values_by_symbol}
    k = len(valid)
    if k == 0:
        return out
    if k == 1:
        out[valid[0][0]] = 50.0
        return out

    all_vals = [val for _, val in valid]
    denom = float(k - 1)
    for sym, val in valid:
        if higher_is_better:
            worse = sum(1 for other in all_vals if other < val)
        else:
            worse = sum(1 for other in all_vals if other > val)
        equal = sum(1 for other in all_vals if other == val)
        avg_rank = worse + (equal - 1) / 2.0
        score = 100.0 * (avg_rank / denom)
        out[sym] = max(0.0, min(100.0, score))
    return out


def _positive_inverse(value: float | None) -> float | None:
    """Convert valuation multiple (PE/PB) into yield so lower positive multiple ranks highest.

    Non-positive multiples (negative earnings/book value) map to ``-1.0`` so
    they rank strictly below every profitable/positive multiple.
    """
    cleaned = _clean_optional_float(value)
    if cleaned is None:
        return None
    if cleaned > 0.0:
        return 1.0 / cleaned
    return -1.0


def _mean_non_none(values: Sequence[float | None]) -> float | None:
    valid = [v for v in values if v is not None and math.isfinite(v)]
    if not valid:
        return None
    return sum(valid) / len(valid)


def _normalize_weights(weights: Mapping[str, float] | None) -> dict[str, float]:
    if not weights:
        return dict(DEFAULT_FACTOR_WEIGHTS)
    resolved: dict[str, float] = {}
    for key in ("value", "quality", "growth", "momentum"):
        raw = _clean_optional_float(weights.get(key))
        resolved[key] = raw if (raw is not None and raw >= 0.0) else 0.0
    if sum(resolved.values()) <= 0.0:
        return dict(DEFAULT_FACTOR_WEIGHTS)
    return resolved


def score_universe_factors(
    snapshots: Sequence[FundamentalSnapshot],
    *,
    momentum_returns: Mapping[str, float] | None = None,
    weights: Mapping[str, float] | None = None,
) -> list[FactorScore]:
    """Compute cross-sectional Value, Quality, Growth, Momentum, and Composite scores.

    Returns ``FactorScore`` entries sorted by ``composite_score`` descending
    (with ``symbol`` ascending as tie-breaker). Missing metrics are handled
    gracefully without producing ``NaN`` or ``Inf``.
    """
    if not snapshots:
        return []

    # Deduplicate by symbol preserving the last snapshot if duplicates appear.
    by_symbol: dict[str, FundamentalSnapshot] = {}
    for snap in snapshots:
        by_symbol[str(snap.symbol)] = snap
    symbols = list(by_symbol.keys())

    # Value metrics: lower positive PE, lower positive PB, higher FCF.
    pe_ranks = _percentile_ranks(
        {s: _positive_inverse(by_symbol[s].pe) for s in symbols},
        higher_is_better=True,
    )
    pb_ranks = _percentile_ranks(
        {s: _positive_inverse(by_symbol[s].pb) for s in symbols},
        higher_is_better=True,
    )
    fcf_ranks = _percentile_ranks(
        {s: _clean_optional_float(by_symbol[s].free_cash_flow) for s in symbols},
        higher_is_better=True,
    )

    # Quality metrics: higher ROE, higher ROA, lower debt_to_equity.
    roe_ranks = _percentile_ranks(
        {s: _clean_optional_float(by_symbol[s].roe) for s in symbols},
        higher_is_better=True,
    )
    roa_ranks = _percentile_ranks(
        {s: _clean_optional_float(by_symbol[s].roa) for s in symbols},
        higher_is_better=True,
    )
    de_ranks = _percentile_ranks(
        {s: _clean_optional_float(by_symbol[s].debt_to_equity) for s in symbols},
        higher_is_better=False,
    )

    # Growth metrics: higher EPS growth, higher revenue growth.
    eps_g_ranks = _percentile_ranks(
        {s: _clean_optional_float(by_symbol[s].eps_growth) for s in symbols},
        higher_is_better=True,
    )
    rev_g_ranks = _percentile_ranks(
        {s: _clean_optional_float(by_symbol[s].revenue_growth) for s in symbols},
        higher_is_better=True,
    )

    # Momentum metric: higher return.
    mom_map: dict[str, float | None] = {
        s: _clean_optional_float(momentum_returns.get(s)) if momentum_returns is not None else None
        for s in symbols
    }
    mom_ranks = _percentile_ranks(mom_map, higher_is_better=True)

    factor_weights = _normalize_weights(weights)

    results: list[FactorScore] = []
    for sym in symbols:
        value_score = _mean_non_none((pe_ranks[sym], pb_ranks[sym], fcf_ranks[sym]))
        quality_score = _mean_non_none((roe_ranks[sym], roa_ranks[sym], de_ranks[sym]))
        growth_score = _mean_non_none((eps_g_ranks[sym], rev_g_ranks[sym]))
        momentum_score = mom_ranks[sym]

        weighted_sum = 0.0
        weight_total = 0.0
        for name, score in (
            ("value", value_score),
            ("quality", quality_score),
            ("growth", growth_score),
            ("momentum", momentum_score),
        ):
            w = factor_weights[name]
            if score is not None and math.isfinite(score) and w > 0.0:
                weighted_sum += w * score
                weight_total += w

        composite = (weighted_sum / weight_total) if weight_total > 0.0 else 0.0
        composite = max(0.0, min(100.0, composite))

        results.append(
            FactorScore(
                symbol=sym,
                value_score=value_score,
                quality_score=quality_score,
                growth_score=growth_score,
                momentum_score=momentum_score,
                composite_score=composite,
            )
        )

    results.sort(key=lambda item: (-item.composite_score, item.symbol))
    return results


__all__ = [
    "DEFAULT_FACTOR_WEIGHTS",
    "FundamentalSnapshot",
    "FactorScore",
    "score_universe_factors",
]
