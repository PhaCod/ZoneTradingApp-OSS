"""Zero-dependency position sizing helpers respecting SymbolSpec constraints."""

from __future__ import annotations

import math
from decimal import ROUND_FLOOR, Decimal

from zonetrading_sdk.models import SymbolSpec


def round_to_spec(qty: float, spec: SymbolSpec) -> float:
    """Floor ``qty`` to ``spec.qty_step``, return ``0.0`` if below ``min_qty``, clamp to ``max_qty``."""

    if not math.isfinite(qty) or qty <= 0.0:
        return 0.0

    capped = min(qty, spec.max_qty) if spec.max_qty > 0.0 else qty
    step = spec.qty_step
    if step > 0.0 and math.isfinite(step):
        d_qty = Decimal(str(capped))
        d_step = Decimal(str(step))
        steps = (d_qty / d_step).to_integral_value(rounding=ROUND_FLOOR)
        rounded = float(steps * d_step)
    else:
        rounded = float(capped)

    if rounded < spec.min_qty - 1e-12:
        return 0.0
    if spec.max_qty > 0.0 and rounded > spec.max_qty:
        return float(spec.max_qty)
    return rounded


def fixed_risk_pct(
    equity: float,
    risk_pct: float,
    entry_price: float,
    stop_loss: float,
    spec: SymbolSpec,
) -> float:
    """Calculate position size risking ``risk_pct``% of ``equity`` to ``stop_loss``."""

    if (
        not math.isfinite(equity)
        or not math.isfinite(risk_pct)
        or not math.isfinite(entry_price)
        or not math.isfinite(stop_loss)
    ):
        return 0.0
    if equity <= 0.0 or risk_pct <= 0.0 or entry_price <= 0.0 or spec.contract_size <= 0.0:
        return 0.0

    stop_distance = abs(entry_price - stop_loss)
    if stop_distance <= 1e-12:
        return 0.0

    risk_amount = equity * (risk_pct / 100.0)
    risk_per_unit = stop_distance * spec.contract_size
    if risk_per_unit <= 0.0:
        return 0.0

    return round_to_spec(risk_amount / risk_per_unit, spec)


def kelly_fraction(
    win_rate: float,
    avg_win: float,
    avg_loss: float,
    *,
    fraction: float = 0.5,
    max_risk_pct: float = 5.0,
) -> float:
    """Return a safe, clamped fractional Kelly risk percentage in ``[0.0, max_risk_pct]``.

    Accepts ``win_rate`` either as a probability in ``[0, 1]`` or a percentage in ``(1, 100]``.
    """

    if (
        not math.isfinite(win_rate)
        or not math.isfinite(avg_win)
        or not math.isfinite(avg_loss)
        or not math.isfinite(fraction)
        or not math.isfinite(max_risk_pct)
    ):
        return 0.0
    if avg_win <= 0.0 or avg_loss <= 0.0 or fraction <= 0.0 or max_risk_pct <= 0.0:
        return 0.0

    p = win_rate / 100.0 if 1.0 < win_rate <= 100.0 else win_rate
    if p <= 0.0 or p > 1.0:
        return 0.0

    payoff_ratio = avg_win / abs(avg_loss)
    if payoff_ratio <= 0.0:
        return 0.0

    full_kelly = p - ((1.0 - p) / payoff_ratio)
    if full_kelly <= 0.0:
        return 0.0

    risk_pct = full_kelly * fraction * 100.0
    return round(min(max_risk_pct, max(0.0, risk_pct)), 6)


def volatility_atr_sizing(
    equity: float,
    risk_pct: float,
    atr_value: float,
    atr_mult: float,
    spec: SymbolSpec,
) -> float:
    """Calculate position size using an ATR-based stop distance (``atr_value * atr_mult``)."""

    if (
        not math.isfinite(equity)
        or not math.isfinite(risk_pct)
        or not math.isfinite(atr_value)
        or not math.isfinite(atr_mult)
    ):
        return 0.0
    if (
        equity <= 0.0
        or risk_pct <= 0.0
        or atr_value <= 0.0
        or atr_mult <= 0.0
        or spec.contract_size <= 0.0
    ):
        return 0.0

    stop_distance = atr_value * atr_mult
    risk_amount = equity * (risk_pct / 100.0)
    risk_per_unit = stop_distance * spec.contract_size
    if risk_per_unit <= 0.0:
        return 0.0

    return round_to_spec(risk_amount / risk_per_unit, spec)
