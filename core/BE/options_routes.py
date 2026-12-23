"""REST endpoints for Options Chain, Black-Scholes Greeks & IV solver (Issue #68)."""

from __future__ import annotations

import math
from datetime import date, timedelta
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator

from BE import access_control, agent_auth
from zonetrading_sdk.options import (
    MAX_SIGMA,
    MIN_SIGMA,
    OptionPosition,
    OptionSpec,
    aggregate_portfolio_greeks,
    black_scholes_greeks,
    check_naked_short_option_risk,
    implied_volatility,
    price_option_chain,
    time_to_expiry_years,
)

router = APIRouter(prefix="/api/options", tags=["options"])


def _default_expiries(valuation_date: date) -> list[str]:
    return [
        (valuation_date + timedelta(days=7)).isoformat(),
        (valuation_date + timedelta(days=30)).isoformat(),
        (valuation_date + timedelta(days=60)).isoformat(),
    ]


def _default_strikes(spot: float, count: int) -> list[float]:
    if spot >= 1000:
        step = 25.0
    elif spot >= 200:
        step = 5.0
    elif spot >= 50:
        step = 2.5
    else:
        step = 1.0
    atm = round(spot / step) * step
    half = count // 2
    strikes = [round(max(step, atm + (i - half) * step), 2) for i in range(count)]
    return sorted(set(strikes))


class OptionLegRequest(BaseModel):
    underlying: str = Field(default="SPY", min_length=1, max_length=24)
    expiryDate: str = Field(..., min_length=10, max_length=10)
    strike: float = Field(..., gt=0)
    right: Literal["CALL", "PUT"]
    exerciseStyle: Literal["EUROPEAN", "AMERICAN"] = "EUROPEAN"
    contractMultiplier: float = Field(default=100.0, gt=0)
    quantity: float = Field(default=1.0)
    avgPrice: float = Field(default=0.0, ge=0.0)
    marketPrice: float | None = Field(default=None, ge=0.0)

    @field_validator("strike", "contractMultiplier", "quantity", "avgPrice", "marketPrice")
    @classmethod
    def _validate_finite(cls, v: float | None) -> float | None:
        if v is not None and not math.isfinite(v):
            raise ValueError("value must be finite")
        return v

    @field_validator("expiryDate")
    @classmethod
    def _validate_iso_date(cls, v: str) -> str:
        date.fromisoformat(v.strip())
        return v.strip()


class GreeksRequest(BaseModel):
    spot: float = Field(..., gt=0)
    rate: float = Field(default=0.04, ge=-0.5, le=1.0)
    vol: float = Field(default=0.25, ge=MIN_SIGMA, le=MAX_SIGMA)
    dividendYield: float = Field(default=0.0, ge=0.0, le=0.5)
    valuationDate: str | None = None
    underlyingShares: float = Field(default=0.0, ge=0.0)
    cashAvailable: float = Field(default=0.0, ge=0.0)
    blockNakedShorts: bool = False
    positions: list[OptionLegRequest] = Field(..., min_length=1, max_length=200)

    @field_validator("spot", "rate", "vol", "dividendYield", "underlyingShares", "cashAvailable")
    @classmethod
    def _validate_finite(cls, v: float) -> float:
        if not math.isfinite(v):
            raise ValueError("value must be finite")
        return v

    @field_validator("valuationDate")
    @classmethod
    def _validate_val_date(cls, v: str | None) -> str | None:
        if v is not None and v.strip():
            date.fromisoformat(v.strip())
            return v.strip()
        return None


@router.get("/chain")
def get_options_chain(
    underlying: str = Query(default="SPY", min_length=1, max_length=24),
    spot: float = Query(default=580.0, gt=0),
    expiry: str | None = Query(default=None),
    rate: float = Query(default=0.04, ge=-0.5, le=1.0),
    vol: float = Query(default=0.22, ge=MIN_SIGMA, le=MAX_SIGMA),
    dividendYield: float = Query(default=0.013, ge=0.0, le=0.5),
    strikesCount: int = Query(default=11, ge=3, le=41),
    principal: access_control.Principal = Depends(access_control.market_principal),
) -> dict[str, Any]:
    """Return a structured Expiry × Strike option chain priced via Black-Scholes-Merton."""
    if principal.is_agent:
        agent_auth.require_agent_scope(principal, "read:market", allow_human=True)

    if not all(math.isfinite(v) for v in (spot, rate, vol, dividendYield)):
        raise HTTPException(
            422, {"code": "non_finite_input", "message": "Numeric parameters must be finite."}
        )

    val_date = date.today()
    if expiry is not None and expiry.strip():
        try:
            date.fromisoformat(expiry.strip())
        except ValueError as exc:
            raise HTTPException(
                422, {"code": "invalid_expiry", "message": f"Invalid ISO expiry date: {expiry}"}
            ) from exc
        expiries = [expiry.strip()]
    else:
        expiries = _default_expiries(val_date)

    strikes = _default_strikes(spot, strikesCount)
    try:
        snapshot = price_option_chain(
            underlying=underlying.strip().upper(),
            spot=spot,
            strikes=strikes,
            expiries=expiries,
            rate=rate,
            vol=vol,
            q=dividendYield,
            valuation_date=val_date,
            solve_iv=True,
        )
    except ValueError as exc:
        raise HTTPException(422, {"code": "invalid_option_chain", "message": str(exc)}) from exc

    return snapshot.to_dict()


@router.post("/greeks")
def post_options_greeks(
    payload: GreeksRequest,
    principal: access_control.Principal = Depends(access_control.market_principal),
) -> dict[str, Any]:
    """Compute single-contract or multi-leg portfolio net Greeks, optional IV, and risk guards."""
    if principal.is_agent:
        agent_auth.require_agent_scope(principal, "read:market", allow_human=True)

    val_date = (
        date.fromisoformat(payload.valuationDate) if payload.valuationDate else date.today()
    )

    positions: list[OptionPosition] = []
    legs_out: list[dict[str, Any]] = []
    vol_by_key: dict[tuple[str, str, float, str], float] = {}
    spot_by_underlying: dict[str, float] = {}

    for leg in payload.positions:
        spec = OptionSpec(
            underlying=leg.underlying,
            expiry_date=leg.expiryDate,
            strike=leg.strike,
            right=leg.right,
            exercise_style=leg.exerciseStyle,
            contract_multiplier=leg.contractMultiplier,
        )
        pos = OptionPosition(spec=spec, quantity=leg.quantity, avg_price=leg.avgPrice)
        positions.append(pos)
        spot_by_underlying[spec.underlying] = payload.spot

        t = time_to_expiry_years(spec.expiry_date, val_date)
        sigma = payload.vol
        if leg.marketPrice is not None and t > 0.0:
            sigma = implied_volatility(
                target_price=leg.marketPrice,
                spot=payload.spot,
                strike=spec.strike,
                t=t,
                rate=payload.rate,
                right=spec.right,
                q=payload.dividendYield,
            )
            vol_by_key[(spec.underlying, spec.expiry_date, spec.strike, spec.right)] = sigma

        greeks = black_scholes_greeks(
            spot=payload.spot,
            strike=spec.strike,
            t=t,
            rate=payload.rate,
            sigma=sigma,
            right=spec.right,
            q=payload.dividendYield,
        )
        legs_out.append(
            {
                "spec": spec.to_dict(),
                "quantity": leg.quantity,
                "timeToExpiryYears": round(t, 6),
                "greeks": greeks.to_dict(),
            }
        )

    shares_map = {sym: payload.underlyingShares for sym in spot_by_underlying}
    cash_map = {sym: payload.cashAvailable for sym in spot_by_underlying}
    portfolio_map = aggregate_portfolio_greeks(
        positions=positions,
        spot_by_underlying=spot_by_underlying,
        rate=payload.rate,
        vol=payload.vol,
        q=payload.dividendYield,
        valuation_date=val_date,
        underlying_shares=shares_map,
        cash_available=cash_map,
        vol_by_key=vol_by_key or None,
    )
    risk = check_naked_short_option_risk(
        positions=positions,
        underlying_shares=payload.underlyingShares,
        cash_available=payload.cashAvailable,
        block_naked_shorts=payload.blockNakedShorts,
    )

    return {
        "spot": payload.spot,
        "rate": payload.rate,
        "vol": payload.vol,
        "dividendYield": payload.dividendYield,
        "valuationDate": val_date.isoformat(),
        "legs": legs_out,
        "portfolio": {sym: summary.to_dict() for sym, summary in portfolio_map.items()},
        "risk": risk.to_dict(),
    }
