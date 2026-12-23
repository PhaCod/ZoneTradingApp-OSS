"""Multi-factor fundamental, technical, and liquidity equity universe screener."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Literal, Mapping, Sequence

from zonetrading_sdk.equities.corporate_actions import AdjustedBar
from zonetrading_sdk.equities.fundamentals import (
    FactorScore,
    FundamentalSnapshot,
    score_universe_factors,
)
from zonetrading_sdk.indicators.ta import atr, ema, rsi, sma
from zonetrading_sdk.ohlc.models import CanonicalBar

ScreenerOperator = Literal["gt", "gte", "lt", "lte", "eq", "between"]
ScreenerDomain = Literal["fundamental", "technical", "liquidity", "factor"]

BarLike = CanonicalBar | AdjustedBar | Mapping[str, Any]


def _clean_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


def _bar_field(bar: BarLike, key: str) -> float | None:
    if isinstance(bar, Mapping):
        return _clean_float(bar.get(key))
    return _clean_float(getattr(bar, key, None))


def _last_valid(series: Sequence[float | None]) -> float | None:
    if not series:
        return None
    return _clean_float(series[-1])


def _period_return(closes: Sequence[float | None], lookback: int) -> float | None:
    if len(closes) <= lookback:
        return None
    end = closes[-1]
    start = closes[-1 - lookback]
    if end is None or start is None or start <= 0.0:
        return None
    ret = (end - start) / start
    return ret if math.isfinite(ret) else None


def compute_technical_metrics(bars: Sequence[BarLike] | None) -> dict[str, float | None]:
    """Compute built-in technical and liquidity metrics from OHLCV bars."""
    empty: dict[str, float | None] = {
        "close": None,
        "sma_20": None,
        "sma_50": None,
        "ema_20": None,
        "rsi_14": None,
        "atr_14": None,
        "return_20d": None,
        "return_60d": None,
        "avg_daily_value": None,
        "price_above_sma_50": None,
        "sma_20_above_sma_50": None,
    }
    if not bars:
        return empty

    highs = [_bar_field(b, "high") for b in bars]
    lows = [_bar_field(b, "low") for b in bars]
    closes = [_bar_field(b, "close") for b in bars]
    volumes = [_bar_field(b, "volume") for b in bars]

    close_last = _last_valid(closes)
    sma_20 = _last_valid(sma(closes, 20))
    sma_50 = _last_valid(sma(closes, 50))
    ema_20 = _last_valid(ema(closes, 20))
    rsi_14 = _last_valid(rsi(closes, 14))
    atr_14 = _last_valid(atr(highs, lows, closes, 14))
    return_20d = _period_return(closes, 20)
    return_60d = _period_return(closes, 60)

    # Average daily traded value over the most recent up to 20 bars.
    recent_values: list[float] = []
    for c_val, v_val in zip(closes[-20:], volumes[-20:]):
        if c_val is not None and v_val is not None and c_val >= 0.0 and v_val >= 0.0:
            prod = c_val * v_val
            if math.isfinite(prod):
                recent_values.append(prod)
    avg_daily_value = (
        (sum(recent_values) / len(recent_values)) if recent_values else None
    )

    price_above_sma_50: float | None = None
    if close_last is not None and sma_50 is not None:
        price_above_sma_50 = 1.0 if close_last > sma_50 else 0.0

    sma_20_above_sma_50: float | None = None
    if sma_20 is not None and sma_50 is not None:
        sma_20_above_sma_50 = 1.0 if sma_20 > sma_50 else 0.0

    return {
        "close": close_last,
        "sma_20": sma_20,
        "sma_50": sma_50,
        "ema_20": ema_20,
        "rsi_14": rsi_14,
        "atr_14": atr_14,
        "return_20d": return_20d,
        "return_60d": return_60d,
        "avg_daily_value": avg_daily_value,
        "price_above_sma_50": price_above_sma_50,
        "sma_20_above_sma_50": sma_20_above_sma_50,
    }


@dataclass(frozen=True)
class ScreenerRule:
    """Single declarative filter rule evaluated against a candidate's metrics."""

    field: str
    operator: ScreenerOperator
    value: float
    upper_value: float | None = None
    domain: ScreenerDomain = "fundamental"
    required: bool = True

    def label(self) -> str:
        """Human-readable deterministic identifier for this rule."""
        if self.operator == "between":
            return f"{self.field} between [{self.value}, {self.upper_value}]"
        return f"{self.field} {self.operator} {self.value}"

    def payload(self) -> dict[str, Any]:
        """Serialize rule to camelCase JSON-safe dict."""
        val = _clean_float(self.value)
        return {
            "field": str(self.field),
            "operator": str(self.operator),
            "value": 0.0 if val is None else val,
            "upperValue": _clean_float(self.upper_value),
            "domain": str(self.domain),
            "required": bool(self.required),
        }


@dataclass(frozen=True)
class ScreenerCandidate:
    """Evaluated symbol result returned by UniverseScreener."""

    symbol: str
    passed: bool
    composite_score: float
    matched_rules: tuple[str, ...]
    failed_rules: tuple[str, ...]
    metrics: dict[str, float | None]

    def payload(self) -> dict[str, Any]:
        """Serialize candidate to camelCase JSON-safe dict."""
        comp = _clean_float(self.composite_score)
        safe_metrics = {str(k): _clean_float(v) for k, v in self.metrics.items()}
        return {
            "symbol": str(self.symbol),
            "passed": bool(self.passed),
            "compositeScore": 0.0 if comp is None else comp,
            "matchedRules": list(self.matched_rules),
            "failedRules": list(self.failed_rules),
            "metrics": safe_metrics,
        }


def _evaluate_rule(metric: float | None, rule: ScreenerRule) -> bool | None:
    """Evaluate a single rule.

    Returns ``True`` if matched, ``False`` if failed, or ``None`` if the metric
    is missing and ``rule.required`` is ``False``.
    """
    val = _clean_float(metric)
    threshold = _clean_float(rule.value)
    if val is None:
        return False if rule.required else None
    if threshold is None:
        return False

    op = rule.operator
    if op == "gt":
        return val > threshold
    if op == "gte":
        return val >= threshold
    if op == "lt":
        return val < threshold
    if op == "lte":
        return val <= threshold
    if op == "eq":
        return math.isclose(val, threshold, rel_tol=1e-9, abs_tol=1e-9)
    if op == "between":
        upper = _clean_float(rule.upper_value)
        if upper is None:
            return False
        lo, hi = (threshold, upper) if threshold <= upper else (upper, threshold)
        return lo <= val <= hi
    return False


def _derive_momentum_returns(
    symbols: Sequence[str],
    tech_by_symbol: Mapping[str, Mapping[str, float | None]],
    bars_by_symbol: Mapping[str, Sequence[BarLike]] | None,
) -> dict[str, float]:
    """Derive momentum returns from technical metrics/bars when not provided."""
    derived: dict[str, float] = {}
    for sym in symbols:
        tech = tech_by_symbol.get(sym, {})
        ret = tech.get("return_60d")
        if ret is None:
            ret = tech.get("return_20d")
        if ret is None and bars_by_symbol is not None:
            sym_bars = bars_by_symbol.get(sym)
            if sym_bars and len(sym_bars) >= 2:
                first_c = _bar_field(sym_bars[0], "close")
                last_c = _bar_field(sym_bars[-1], "close")
                if first_c is not None and last_c is not None and first_c > 0.0:
                    cand = (last_c - first_c) / first_c
                    if math.isfinite(cand):
                        ret = cand
        if ret is not None and math.isfinite(ret):
            derived[sym] = float(ret)
    return derived


class UniverseScreener:
    """Screens and ranks an equity universe across fundamental, technical, liquidity, and factor rules."""

    def __init__(
        self,
        rules: Sequence[ScreenerRule] = (),
        *,
        factor_weights: Mapping[str, float] | None = None,
    ) -> None:
        self.rules: tuple[ScreenerRule, ...] = tuple(rules)
        self.factor_weights: dict[str, float] | None = (
            dict(factor_weights) if factor_weights is not None else None
        )

    def screen(
        self,
        snapshots: Sequence[FundamentalSnapshot],
        *,
        bars_by_symbol: Mapping[str, Sequence[BarLike]] | None = None,
        rules: Sequence[ScreenerRule] | None = None,
        momentum_returns: Mapping[str, float] | None = None,
        factor_weights: Mapping[str, float] | None = None,
        only_passed: bool = False,
        top_n: int | None = None,
    ) -> list[ScreenerCandidate]:
        """Evaluate rules and factor scores across ``snapshots`` and return ranked candidates."""
        if not snapshots:
            return []

        active_rules = tuple(self.rules if rules is None else rules)
        active_weights = self.factor_weights if factor_weights is None else factor_weights

        snap_by_symbol: dict[str, FundamentalSnapshot] = {
            str(s.symbol): s for s in snapshots
        }
        symbols = list(snap_by_symbol.keys())

        tech_by_symbol: dict[str, dict[str, float | None]] = {}
        for sym in symbols:
            sym_bars = bars_by_symbol.get(sym) if bars_by_symbol is not None else None
            tech_by_symbol[sym] = compute_technical_metrics(sym_bars)

        resolved_momentum: Mapping[str, float] | None = momentum_returns
        if resolved_momentum is None and bars_by_symbol is not None:
            derived = _derive_momentum_returns(symbols, tech_by_symbol, bars_by_symbol)
            resolved_momentum = derived if derived else None

        factor_scores = score_universe_factors(
            list(snap_by_symbol.values()),
            momentum_returns=resolved_momentum,
            weights=active_weights,
        )
        score_by_symbol: dict[str, FactorScore] = {
            fs.symbol: fs for fs in factor_scores
        }

        candidates: list[ScreenerCandidate] = []
        for sym in symbols:
            snap = snap_by_symbol[sym]
            tech = tech_by_symbol[sym]
            fs = score_by_symbol[sym]

            snap_adv = _clean_float(snap.avg_daily_value)
            resolved_adv = snap_adv if snap_adv is not None else tech.get("avg_daily_value")

            metrics: dict[str, float | None] = {
                # Fundamental & liquidity
                "pe": _clean_float(snap.pe),
                "pb": _clean_float(snap.pb),
                "roe": _clean_float(snap.roe),
                "roa": _clean_float(snap.roa),
                "eps_growth": _clean_float(snap.eps_growth),
                "revenue_growth": _clean_float(snap.revenue_growth),
                "debt_to_equity": _clean_float(snap.debt_to_equity),
                "free_cash_flow": _clean_float(snap.free_cash_flow),
                "market_cap": _clean_float(snap.market_cap),
                "avg_daily_value": resolved_adv,
                # Technical
                "close": tech["close"],
                "sma_20": tech["sma_20"],
                "sma_50": tech["sma_50"],
                "ema_20": tech["ema_20"],
                "rsi_14": tech["rsi_14"],
                "atr_14": tech["atr_14"],
                "return_20d": tech["return_20d"],
                "return_60d": tech["return_60d"],
                "price_above_sma_50": tech["price_above_sma_50"],
                "sma_20_above_sma_50": tech["sma_20_above_sma_50"],
                # Factors
                "value_score": _clean_float(fs.value_score),
                "quality_score": _clean_float(fs.quality_score),
                "growth_score": _clean_float(fs.growth_score),
                "momentum_score": _clean_float(fs.momentum_score),
                "composite_score": _clean_float(fs.composite_score) or 0.0,
            }

            matched: list[str] = []
            failed: list[str] = []
            for rule in active_rules:
                outcome = _evaluate_rule(metrics.get(rule.field), rule)
                label = rule.label()
                if outcome is True:
                    matched.append(label)
                elif outcome is False:
                    failed.append(label)

            passed = len(failed) == 0
            if only_passed and not passed:
                continue

            candidates.append(
                ScreenerCandidate(
                    symbol=sym,
                    passed=passed,
                    composite_score=float(fs.composite_score),
                    matched_rules=tuple(matched),
                    failed_rules=tuple(failed),
                    metrics=metrics,
                )
            )

        candidates.sort(key=lambda c: (not c.passed, -c.composite_score, c.symbol))
        if top_n is not None and top_n >= 0:
            return candidates[:top_n]
        return candidates


__all__ = [
    "ScreenerOperator",
    "ScreenerDomain",
    "ScreenerRule",
    "ScreenerCandidate",
    "UniverseScreener",
    "compute_technical_metrics",
]
