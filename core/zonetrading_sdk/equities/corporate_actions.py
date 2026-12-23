"""Corporate actions and backward-adjusted OHLCV bars (zero external dependencies)."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Literal, Sequence

from zonetrading_sdk.ohlc.models import CanonicalBar

CorporateActionKind = Literal[
    "split",
    "cash_dividend",
    "stock_dividend",
    "rights_issue",
]


def _finite_float(value: float, default: float = 0.0) -> float:
    """Return a finite float or default if value is NaN/Inf."""
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    return num if math.isfinite(num) else default


@dataclass(frozen=True)
class CorporateAction:
    """Equity corporate action used for backward OHLCV adjustment."""

    symbol: str
    kind: CorporateActionKind
    ex_date_sec: int
    ratio: float = 1.0
    cash_amount: float = 0.0
    subscription_price: float = 0.0
    currency: str = "VND"
    note: str = ""

    def payload(self) -> dict[str, Any]:
        """Serialize corporate action to camelCase JSON-safe dict."""
        return {
            "symbol": str(self.symbol),
            "kind": str(self.kind),
            "exDateSec": int(self.ex_date_sec),
            "ratio": _finite_float(self.ratio, 1.0),
            "cashAmount": _finite_float(self.cash_amount, 0.0),
            "subscriptionPrice": _finite_float(self.subscription_price, 0.0),
            "currency": str(self.currency),
            "note": str(self.note),
        }


@dataclass(frozen=True)
class AdjustedBar:
    """Backward-adjusted OHLCV bar preserving raw close and cumulative factor."""

    time_sec: int
    open: float
    high: float
    low: float
    close: float
    volume: float
    raw_close: float
    adjustment_factor: float
    source: str = ""
    timeframe: str = ""
    closed: bool = True

    def payload(self) -> dict[str, Any]:
        """Serialize adjusted bar to camelCase JSON-safe dict."""
        return {
            "timeSec": int(self.time_sec),
            "open": _finite_float(self.open, 0.0),
            "high": _finite_float(self.high, 0.0),
            "low": _finite_float(self.low, 0.0),
            "close": _finite_float(self.close, 0.0),
            "volume": _finite_float(self.volume, 0.0),
            "rawClose": _finite_float(self.raw_close, 0.0),
            "adjustmentFactor": _finite_float(self.adjustment_factor, 1.0),
            "source": str(self.source),
            "timeframe": str(self.timeframe),
            "closed": bool(self.closed),
        }

    def to_canonical_bar(self) -> CanonicalBar:
        """Convert this adjusted bar into a CanonicalBar for backtesting."""
        return CanonicalBar(
            time_sec=int(self.time_sec),
            open=float(self.open),
            high=float(self.high),
            low=float(self.low),
            close=float(self.close),
            volume=float(self.volume),
            source=str(self.source),
            timeframe=str(self.timeframe),
            closed=bool(self.closed),
        )


def _action_factors(
    action: CorporateAction,
    prev_close: float,
) -> tuple[float, float] | None:
    """Compute ``(price_factor, volume_factor)`` for one action given ``prev_close``.

    Returns ``None`` if the action parameters are invalid or would cause
    non-positive/non-finite prices.
    """
    kind = action.kind

    if kind == "split":
        ratio = float(action.ratio)
        if not math.isfinite(ratio) or ratio <= 0.0:
            return None
        return (1.0 / ratio, ratio)

    if kind == "stock_dividend":
        ratio = float(action.ratio)
        if not math.isfinite(ratio) or ratio <= 0.0:
            return None
        mult = 1.0 + ratio
        return (1.0 / mult, mult)

    if kind == "cash_dividend":
        cash = float(action.cash_amount)
        if (
            not math.isfinite(prev_close)
            or prev_close <= 0.0
            or not math.isfinite(cash)
            or cash <= 0.0
            or cash >= prev_close
        ):
            return None
        price_factor = (prev_close - cash) / prev_close
        if not math.isfinite(price_factor) or price_factor <= 0.0:
            return None
        return (price_factor, 1.0)

    if kind == "rights_issue":
        ratio = float(action.ratio)
        sub_price = float(action.subscription_price)
        if (
            not math.isfinite(prev_close)
            or prev_close <= 0.0
            or not math.isfinite(ratio)
            or ratio <= 0.0
            or not math.isfinite(sub_price)
            or sub_price < 0.0
        ):
            return None
        terp = (prev_close + ratio * sub_price) / (1.0 + ratio)
        if not math.isfinite(terp) or terp <= 0.0:
            return None
        price_factor = terp / prev_close
        volume_factor = prev_close / terp
        if (
            not math.isfinite(price_factor)
            or not math.isfinite(volume_factor)
            or price_factor <= 0.0
            or volume_factor <= 0.0
        ):
            return None
        return (price_factor, volume_factor)

    return None


def adjust_bars(
    bars: Sequence[CanonicalBar],
    actions: Sequence[CorporateAction],
) -> list[AdjustedBar]:
    """Backward-adjust OHLCV bars for splits, dividends, and rights issues.

    Input ``bars`` are never mutated. Bars are sorted chronologically by
    ``time_sec`` and actions by ``ex_date_sec``. For each action, all bars
    strictly before ``action.ex_date_sec`` are multiplied by the action's
    price and volume factors computed against the last raw close strictly
    before ``ex_date_sec``.
    """
    if not bars:
        return []

    sorted_bars = sorted(bars, key=lambda b: int(b.time_sec))
    n = len(sorted_bars)
    price_factors = [1.0] * n
    volume_factors = [1.0] * n

    sorted_actions = sorted(actions, key=lambda a: int(a.ex_date_sec))

    for action in sorted_actions:
        ex_date = int(action.ex_date_sec)

        # Find index of the last bar strictly before ex_date_sec.
        last_pre_idx = -1
        for i in range(n):
            if int(sorted_bars[i].time_sec) < ex_date:
                last_pre_idx = i
            else:
                break

        if last_pre_idx < 0:
            continue

        prev_close = float(sorted_bars[last_pre_idx].close)
        factors = _action_factors(action, prev_close)
        if factors is None:
            continue

        pf, vf = factors
        for i in range(last_pre_idx + 1):
            price_factors[i] *= pf
            volume_factors[i] *= vf

    adjusted: list[AdjustedBar] = []
    for bar, pf, vf in zip(sorted_bars, price_factors, volume_factors):
        safe_pf = pf if (math.isfinite(pf) and pf > 0.0) else 1.0
        safe_vf = vf if (math.isfinite(vf) and vf > 0.0) else 1.0

        raw_o = _finite_float(bar.open, 0.0)
        raw_h = _finite_float(bar.high, raw_o)
        raw_l = _finite_float(bar.low, raw_o)
        raw_c = _finite_float(bar.close, raw_o)
        raw_v = max(0.0, _finite_float(bar.volume, 0.0))

        adj_o = raw_o * safe_pf
        adj_c = raw_c * safe_pf
        adj_h = max(raw_h * safe_pf, adj_o, adj_c)
        adj_l = min(raw_l * safe_pf, adj_o, adj_c)
        if adj_l > adj_h:
            adj_l, adj_h = adj_h, adj_l
        adj_v = max(0.0, raw_v * safe_vf)

        adjusted.append(
            AdjustedBar(
                time_sec=int(bar.time_sec),
                open=adj_o,
                high=adj_h,
                low=adj_l,
                close=adj_c,
                volume=adj_v,
                raw_close=raw_c,
                adjustment_factor=safe_pf,
                source=str(bar.source),
                timeframe=str(bar.timeframe),
                closed=bool(bar.closed),
            )
        )

    return adjusted


def to_canonical_bars(adjusted_bars: Sequence[AdjustedBar]) -> list[CanonicalBar]:
    """Convert a sequence of AdjustedBar instances to CanonicalBar objects."""
    return [bar.to_canonical_bar() for bar in adjusted_bars]


__all__ = [
    "CorporateActionKind",
    "CorporateAction",
    "AdjustedBar",
    "adjust_bars",
    "to_canonical_bars",
]
