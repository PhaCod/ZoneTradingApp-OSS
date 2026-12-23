"""Pure-stdlib Black-Scholes-Merton options pricing, Greeks, IV solver, and risk guards.

Conventions:
- Uses only Python standard library ``math`` (zero scipy, zero GPL/AGPL dependencies).
- ``theta`` is reported **per calendar day** (annual theta divided by ``365.0``).
- ``vega`` is reported **per 1% volatility change** (raw dV/dSigma divided by ``100.0``).
- ``rho`` is reported **per 1% interest rate change** (raw dV/dr divided by ``100.0``).
- ``implied_volatility`` uses Newton-Raphson safeguarded with bisection fallback,
  clamped cleanly inside ``[1e-6, 5.0]``.
- All numeric outputs are guaranteed finite (no ``NaN`` or ``Infinity``).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import date
from typing import Literal, Mapping, Sequence

OptionRight = Literal["CALL", "PUT"]
ExerciseStyle = Literal["EUROPEAN", "AMERICAN"]

DAYS_PER_YEAR: float = 365.0
MIN_SIGMA: float = 1e-6
MAX_SIGMA: float = 5.0

_SQRT_2: float = math.sqrt(2.0)
_INV_SQRT_2PI: float = 1.0 / math.sqrt(2.0 * math.pi)


def _norm_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / _SQRT_2))


def _norm_pdf(x: float) -> float:
    return _INV_SQRT_2PI * math.exp(-0.5 * x * x)


def _check_finite(name: str, value: float) -> float:
    val = float(value)
    if not math.isfinite(val):
        raise ValueError(f"{name} must be a finite number, got {value!r}")
    return val


def _check_positive(name: str, value: float) -> float:
    val = _check_finite(name, value)
    if val <= 0.0:
        raise ValueError(f"{name} must be > 0, got {value!r}")
    return val


def _normalize_right(right: str) -> OptionRight:
    norm = str(right).strip().upper()
    if norm not in ("CALL", "PUT"):
        raise ValueError(f"right must be 'CALL' or 'PUT', got {right!r}")
    return norm  # type: ignore[return-value]


def _normalize_exercise_style(style: str) -> ExerciseStyle:
    norm = str(style).strip().upper()
    if norm not in ("EUROPEAN", "AMERICAN"):
        raise ValueError(f"exercise_style must be 'EUROPEAN' or 'AMERICAN', got {style!r}")
    return norm  # type: ignore[return-value]


def _finite_zero(value: float) -> float:
    return value if math.isfinite(value) else 0.0


def _clean_zero(value: float) -> float:
    val = _finite_zero(value)
    return 0.0 if val == 0.0 else val


@dataclass(frozen=True)
class OptionSpec:
    """Canonical immutable option contract specification."""

    underlying: str
    expiry_date: str
    strike: float
    right: OptionRight
    exercise_style: ExerciseStyle = "EUROPEAN"
    contract_multiplier: float = 100.0

    def __post_init__(self) -> None:
        underlying = str(self.underlying).strip().upper()
        if not underlying:
            raise ValueError("underlying must be non-empty")
        expiry_date = str(self.expiry_date).strip()
        if not expiry_date:
            raise ValueError("expiry_date must be non-empty")
        # Validate ISO date format
        date.fromisoformat(expiry_date)
        strike = _check_positive("strike", self.strike)
        right = _normalize_right(self.right)
        style = _normalize_exercise_style(self.exercise_style)
        multiplier = _check_positive("contract_multiplier", self.contract_multiplier)

        object.__setattr__(self, "underlying", underlying)
        object.__setattr__(self, "expiry_date", expiry_date)
        object.__setattr__(self, "strike", strike)
        object.__setattr__(self, "right", right)
        object.__setattr__(self, "exercise_style", style)
        object.__setattr__(self, "contract_multiplier", multiplier)

    def to_dict(self) -> dict[str, object]:
        return {
            "underlying": self.underlying,
            "expiryDate": self.expiry_date,
            "strike": self.strike,
            "right": self.right,
            "exerciseStyle": self.exercise_style,
            "contractMultiplier": self.contract_multiplier,
        }


@dataclass(frozen=True)
class OptionGreeks:
    """Option price and first/second-order Black-Scholes-Merton Greeks.

    - ``theta``: per calendar day (annual / 365.0)
    - ``vega``: per 1% vol change (raw / 100.0)
    - ``rho``: per 1% rate change (raw / 100.0)
    """

    price: float
    delta: float
    gamma: float
    theta: float
    vega: float
    rho: float
    implied_vol: float

    def to_dict(self) -> dict[str, float]:
        return {
            "price": _clean_zero(self.price),
            "delta": _clean_zero(self.delta),
            "gamma": _clean_zero(self.gamma),
            "theta": _clean_zero(self.theta),
            "vega": _clean_zero(self.vega),
            "rho": _clean_zero(self.rho),
            "impliedVol": _clean_zero(self.implied_vol),
        }


@dataclass(frozen=True)
class OptionQuote:
    """Market/synthetic quote paired with its computed Greeks."""

    spec: OptionSpec
    bid: float
    ask: float
    mid: float
    last: float
    volume: int
    open_interest: int
    greeks: OptionGreeks

    def to_dict(self) -> dict[str, object]:
        return {
            "spec": self.spec.to_dict(),
            "bid": _clean_zero(self.bid),
            "ask": _clean_zero(self.ask),
            "mid": _clean_zero(self.mid),
            "last": _clean_zero(self.last),
            "volume": int(self.volume),
            "openInterest": int(self.open_interest),
            "greeks": self.greeks.to_dict(),
        }


@dataclass(frozen=True)
class OptionPosition:
    """Signed option position (positive = long, negative = short)."""

    spec: OptionSpec
    quantity: float
    avg_price: float = 0.0

    def __post_init__(self) -> None:
        qty = _check_finite("quantity", self.quantity)
        avg = _check_finite("avg_price", self.avg_price)
        if avg < 0.0:
            raise ValueError(f"avg_price must be >= 0, got {avg!r}")
        object.__setattr__(self, "quantity", qty)
        object.__setattr__(self, "avg_price", avg)

    def to_dict(self) -> dict[str, object]:
        return {
            "spec": self.spec.to_dict(),
            "quantity": _clean_zero(self.quantity),
            "avgPrice": _clean_zero(self.avg_price),
        }


@dataclass(frozen=True)
class OptionChainRow:
    """Single strike row holding matching Call and Put quotes."""

    strike: float
    call: OptionQuote
    put: OptionQuote

    def to_dict(self) -> dict[str, object]:
        return {
            "strike": _clean_zero(self.strike),
            "call": self.call.to_dict(),
            "put": self.put.to_dict(),
        }


@dataclass(frozen=True)
class OptionChainSnapshot:
    """Full Expiry × Strike option chain snapshot."""

    underlying: str
    spot: float
    rate: float
    dividend_yield: float
    valuation_date: str
    expiries: tuple[str, ...]
    chains: dict[str, tuple[OptionChainRow, ...]]

    def to_dict(self) -> dict[str, object]:
        return {
            "underlying": self.underlying,
            "spot": _clean_zero(self.spot),
            "rate": _clean_zero(self.rate),
            "dividendYield": _clean_zero(self.dividend_yield),
            "valuationDate": self.valuation_date,
            "expiries": list(self.expiries),
            "chains": {
                exp: [row.to_dict() for row in rows] for exp, rows in self.chains.items()
            },
        }


@dataclass(frozen=True)
class NakedShortRiskReport:
    """Result of evaluating multi-leg positions for unbounded naked short exposure."""

    has_naked_short: bool
    blocked: bool
    warnings: tuple[str, ...]
    unbounded_call_qty: float
    uncovered_put_qty: float

    def to_dict(self) -> dict[str, object]:
        return {
            "hasNakedShort": self.has_naked_short,
            "blocked": self.blocked,
            "warnings": list(self.warnings),
            "unboundedCallQty": _clean_zero(self.unbounded_call_qty),
            "uncoveredPutQty": _clean_zero(self.uncovered_put_qty),
        }


@dataclass(frozen=True)
class PortfolioGreeksSummary:
    """Aggregated portfolio Greeks and naked-short status for a single underlying."""

    underlying: str
    net_delta: float
    net_gamma: float
    net_theta: float
    net_vega: float
    net_rho: float
    net_value: float
    position_count: int
    has_naked_short: bool
    naked_short_warnings: tuple[str, ...]

    def to_dict(self) -> dict[str, object]:
        return {
            "underlying": self.underlying,
            "netDelta": _clean_zero(self.net_delta),
            "netGamma": _clean_zero(self.net_gamma),
            "netTheta": _clean_zero(self.net_theta),
            "netVega": _clean_zero(self.net_vega),
            "netRho": _clean_zero(self.net_rho),
            "netValue": _clean_zero(self.net_value),
            "positionCount": int(self.position_count),
            "hasNakedShort": self.has_naked_short,
            "nakedShortWarnings": list(self.naked_short_warnings),
        }


def time_to_expiry_years(expiry_date: str, valuation_date: str | date | None = None) -> float:
    """Compute calendar time-to-expiry in years using ``365.0`` day-count."""
    exp = date.fromisoformat(str(expiry_date).strip())
    if valuation_date is None:
        val = date.today()
    elif isinstance(valuation_date, date):
        val = valuation_date
    else:
        val = date.fromisoformat(str(valuation_date).strip())
    delta_days = (exp - val).days
    return max(0.0, delta_days / DAYS_PER_YEAR)


def _intrinsic_value(spot: float, strike: float, right: OptionRight) -> float:
    if right == "CALL":
        return max(0.0, spot - strike)
    return max(0.0, strike - spot)


def _discounted_intrinsic(
    spot: float, strike: float, t: float, rate: float, q: float, right: OptionRight
) -> float:
    fwd_s = spot * math.exp(-q * t)
    disc_k = strike * math.exp(-rate * t)
    if right == "CALL":
        return max(0.0, fwd_s - disc_k)
    return max(0.0, disc_k - fwd_s)


def black_scholes_price(
    spot: float,
    strike: float,
    t: float,
    rate: float,
    sigma: float,
    right: OptionRight = "CALL",
    q: float = 0.0,
) -> float:
    """Compute Black-Scholes-Merton European option price with dividend yield ``q``."""
    s = _check_positive("spot", spot)
    k = _check_positive("strike", strike)
    tt = _check_finite("t", t)
    r = _check_finite("rate", rate)
    vol = _check_finite("sigma", sigma)
    div = _check_finite("q", q)
    opt_right = _normalize_right(right)

    if tt <= 0.0:
        return _clean_zero(_intrinsic_value(s, k, opt_right))
    if vol <= 0.0:
        return _clean_zero(_discounted_intrinsic(s, k, tt, r, div, opt_right))

    sqrt_t = math.sqrt(tt)
    vol_sqrt_t = vol * sqrt_t
    d1 = (math.log(s / k) + (r - div + 0.5 * vol * vol) * tt) / vol_sqrt_t
    d2 = d1 - vol_sqrt_t

    disc_q = math.exp(-div * tt)
    disc_r = math.exp(-r * tt)

    if opt_right == "CALL":
        price = s * disc_q * _norm_cdf(d1) - k * disc_r * _norm_cdf(d2)
    else:
        price = k * disc_r * _norm_cdf(-d2) - s * disc_q * _norm_cdf(-d1)

    return _clean_zero(max(0.0, price))


def black_scholes_greeks(
    spot: float,
    strike: float,
    t: float,
    rate: float,
    sigma: float,
    right: OptionRight = "CALL",
    q: float = 0.0,
) -> OptionGreeks:
    """Compute Black-Scholes-Merton price and Greeks.

    Units:
    - ``theta``: per calendar day (annual / ``365.0``)
    - ``vega``: per 1% volatility move (raw / ``100.0``)
    - ``rho``: per 1% risk-free rate move (raw / ``100.0``)
    """
    s = _check_positive("spot", spot)
    k = _check_positive("strike", strike)
    tt = _check_finite("t", t)
    r = _check_finite("rate", rate)
    vol = _check_finite("sigma", sigma)
    div = _check_finite("q", q)
    opt_right = _normalize_right(right)

    # Edge case: expired or at expiry
    if tt <= 0.0:
        price = _intrinsic_value(s, k, opt_right)
        if opt_right == "CALL":
            delta = 1.0 if s > k else 0.0
        else:
            delta = -1.0 if s < k else 0.0
        return OptionGreeks(
            price=_clean_zero(price),
            delta=_clean_zero(delta),
            gamma=0.0,
            theta=0.0,
            vega=0.0,
            rho=0.0,
            implied_vol=_clean_zero(max(0.0, vol)),
        )

    # Edge case: zero/negative volatility
    if vol <= 0.0:
        disc_q = math.exp(-div * tt)
        disc_r = math.exp(-r * tt)
        fwd_s = s * disc_q
        disc_k = k * disc_r
        price = _discounted_intrinsic(s, k, tt, r, div, opt_right)
        if opt_right == "CALL":
            delta = disc_q if fwd_s > disc_k else 0.0
        else:
            delta = -disc_q if fwd_s < disc_k else 0.0
        return OptionGreeks(
            price=_clean_zero(price),
            delta=_clean_zero(delta),
            gamma=0.0,
            theta=0.0,
            vega=0.0,
            rho=0.0,
            implied_vol=0.0,
        )

    sqrt_t = math.sqrt(tt)
    vol_sqrt_t = vol * sqrt_t
    d1 = (math.log(s / k) + (r - div + 0.5 * vol * vol) * tt) / vol_sqrt_t
    d2 = d1 - vol_sqrt_t

    disc_q = math.exp(-div * tt)
    disc_r = math.exp(-r * tt)
    pdf_d1 = _norm_pdf(d1)
    nd1 = _norm_cdf(d1)
    nd2 = _norm_cdf(d2)

    if opt_right == "CALL":
        price = max(0.0, s * disc_q * nd1 - k * disc_r * nd2)
        delta = disc_q * nd1
        theta_annual = (
            -(s * disc_q * pdf_d1 * vol) / (2.0 * sqrt_t)
            - r * k * disc_r * nd2
            + div * s * disc_q * nd1
        )
        rho_raw = k * tt * disc_r * nd2
    else:
        n_neg_d1 = _norm_cdf(-d1)
        n_neg_d2 = _norm_cdf(-d2)
        price = max(0.0, k * disc_r * n_neg_d2 - s * disc_q * n_neg_d1)
        delta = disc_q * (nd1 - 1.0)
        theta_annual = (
            -(s * disc_q * pdf_d1 * vol) / (2.0 * sqrt_t)
            + r * k * disc_r * n_neg_d2
            - div * s * disc_q * n_neg_d1
        )
        rho_raw = -k * tt * disc_r * n_neg_d2

    gamma = (disc_q * pdf_d1) / (s * vol_sqrt_t)
    vega_raw = s * disc_q * pdf_d1 * sqrt_t

    return OptionGreeks(
        price=_clean_zero(price),
        delta=_clean_zero(delta),
        gamma=_clean_zero(gamma),
        theta=_clean_zero(theta_annual / DAYS_PER_YEAR),
        vega=_clean_zero(vega_raw / 100.0),
        rho=_clean_zero(rho_raw / 100.0),
        implied_vol=_clean_zero(vol),
    )


def implied_volatility(
    target_price: float,
    spot: float,
    strike: float,
    t: float,
    rate: float,
    right: OptionRight = "CALL",
    q: float = 0.0,
    tol: float = 1e-7,
    max_iter: int = 100,
) -> float:
    """Solve Black-Scholes-Merton implied volatility using safeguarded Newton-Raphson.

    Falls back to bisection whenever Vega is tiny or a Newton step exits the bracket.
    Result is always finite and clamped inside ``[MIN_SIGMA, MAX_SIGMA]``.
    """
    target = _check_finite("target_price", target_price)
    s = _check_positive("spot", spot)
    k = _check_positive("strike", strike)
    tt = _check_finite("t", t)
    r = _check_finite("rate", rate)
    div = _check_finite("q", q)
    opt_right = _normalize_right(right)

    if tt <= 0.0:
        return MIN_SIGMA

    disc_q = math.exp(-div * tt)
    disc_r = math.exp(-r * tt)
    if opt_right == "CALL":
        lower_bound = max(0.0, s * disc_q - k * disc_r)
        upper_bound = s * disc_q
    else:
        lower_bound = max(0.0, k * disc_r - s * disc_q)
        upper_bound = k * disc_r

    if target <= lower_bound + 1e-12:
        return MIN_SIGMA
    if target >= upper_bound - 1e-12:
        return MAX_SIGMA

    lo = MIN_SIGMA
    hi = MAX_SIGMA
    # Check bracket endpoints explicitly against MAX_SIGMA / MIN_SIGMA
    p_lo = black_scholes_price(s, k, tt, r, lo, opt_right, div)
    if target <= p_lo:
        return MIN_SIGMA
    p_hi = black_scholes_price(s, k, tt, r, hi, opt_right, div)
    if target >= p_hi:
        return MAX_SIGMA

    sqrt_t = math.sqrt(tt)
    # Brenner-Subrahmanyam-like initial guess, clamped safely inside bracket
    sigma = math.sqrt(2.0 * math.pi / tt) * (target / s)
    if not math.isfinite(sigma) or sigma <= lo or sigma >= hi:
        sigma = 0.25
    sigma = min(max(sigma, lo + 1e-6), hi - 1e-6)

    for _ in range(max_iter):
        vol_sqrt_t = sigma * sqrt_t
        d1 = (math.log(s / k) + (r - div + 0.5 * sigma * sigma) * tt) / vol_sqrt_t
        d2 = d1 - vol_sqrt_t
        if opt_right == "CALL":
            price = s * disc_q * _norm_cdf(d1) - k * disc_r * _norm_cdf(d2)
        else:
            price = k * disc_r * _norm_cdf(-d2) - s * disc_q * _norm_cdf(-d1)

        diff = price - target
        if abs(diff) <= tol:
            return _clean_zero(min(max(sigma, MIN_SIGMA), MAX_SIGMA))

        if diff < 0.0:
            lo = sigma
        else:
            hi = sigma

        if hi - lo <= 1e-9:
            return _clean_zero(min(max(0.5 * (lo + hi), MIN_SIGMA), MAX_SIGMA))

        vega_raw = s * disc_q * _norm_pdf(d1) * sqrt_t
        if vega_raw > 1e-10:
            candidate = sigma - diff / vega_raw
            if lo < candidate < hi and math.isfinite(candidate):
                sigma = candidate
                continue

        # Bisection fallback for deep ITM/OTM or near-expiry
        sigma = 0.5 * (lo + hi)

    return _clean_zero(min(max(0.5 * (lo + hi), MIN_SIGMA), MAX_SIGMA))


def price_option_chain(
    underlying: str,
    spot: float,
    strikes: Sequence[float],
    expiries: Sequence[str],
    rate: float = 0.04,
    vol: float = 0.25,
    q: float = 0.0,
    valuation_date: str | date | None = None,
    contract_multiplier: float = 100.0,
    solve_iv: bool = True,
) -> OptionChainSnapshot:
    """Price an ``Expiry × Strike`` option chain with full Greeks and optional IV solving."""
    sym = str(underlying).strip().upper()
    if not sym:
        raise ValueError("underlying must be non-empty")
    s = _check_positive("spot", spot)
    r = _check_finite("rate", rate)
    base_vol = _check_finite("vol", vol)
    div = _check_finite("q", q)
    if base_vol < 0.0:
        raise ValueError(f"vol must be >= 0, got {vol!r}")

    if valuation_date is None:
        val_date = date.today()
    elif isinstance(valuation_date, date):
        val_date = valuation_date
    else:
        val_date = date.fromisoformat(str(valuation_date).strip())
    val_date_str = val_date.isoformat()

    sorted_strikes = tuple(sorted({_check_positive("strike", float(k)) for k in strikes}))
    sorted_expiries = tuple(sorted({str(e).strip() for e in expiries}))
    if not sorted_strikes:
        raise ValueError("strikes must be non-empty")
    if not sorted_expiries:
        raise ValueError("expiries must be non-empty")

    chains: dict[str, tuple[OptionChainRow, ...]] = {}
    for exp_idx, exp in enumerate(sorted_expiries):
        t = time_to_expiry_years(exp, val_date)
        rows: list[OptionChainRow] = []
        for k_idx, strike in enumerate(sorted_strikes):
            # Subtle deterministic volatility smile so chain displays realistic skew
            moneyness = math.log(strike / s)
            smile_vol = max(
                MIN_SIGMA,
                min(MAX_SIGMA, base_vol + 0.08 * (moneyness * moneyness) - 0.03 * moneyness),
            )

            call_spec = OptionSpec(
                underlying=sym,
                expiry_date=exp,
                strike=strike,
                right="CALL",
                exercise_style="EUROPEAN",
                contract_multiplier=contract_multiplier,
            )
            put_spec = OptionSpec(
                underlying=sym,
                expiry_date=exp,
                strike=strike,
                right="PUT",
                exercise_style="EUROPEAN",
                contract_multiplier=contract_multiplier,
            )

            call_greeks = black_scholes_greeks(s, strike, t, r, smile_vol, "CALL", div)
            put_greeks = black_scholes_greeks(s, strike, t, r, smile_vol, "PUT", div)

            if solve_iv and t > 0.0:
                if call_greeks.price > 1e-4:
                    c_iv = implied_volatility(call_greeks.price, s, strike, t, r, "CALL", div)
                    call_greeks = OptionGreeks(
                        price=call_greeks.price,
                        delta=call_greeks.delta,
                        gamma=call_greeks.gamma,
                        theta=call_greeks.theta,
                        vega=call_greeks.vega,
                        rho=call_greeks.rho,
                        implied_vol=c_iv,
                    )
                if put_greeks.price > 1e-4:
                    p_iv = implied_volatility(put_greeks.price, s, strike, t, r, "PUT", div)
                    put_greeks = OptionGreeks(
                        price=put_greeks.price,
                        delta=put_greeks.delta,
                        gamma=put_greeks.gamma,
                        theta=put_greeks.theta,
                        vega=put_greeks.vega,
                        rho=put_greeks.rho,
                        implied_vol=p_iv,
                    )

            def _make_quote(spec: OptionSpec, greeks: OptionGreeks, seed: int) -> OptionQuote:
                mid = max(0.0, greeks.price)
                half_spread = max(0.01, round(mid * 0.015, 4)) if mid > 0.0 else 0.01
                bid = max(0.0, round(mid - half_spread, 4))
                ask = round(mid + half_spread, 4)
                volume = 50 + (seed * 37) % 1200
                oi = 250 + (seed * 113) % 5000
                return OptionQuote(
                    spec=spec,
                    bid=bid,
                    ask=ask,
                    mid=round(mid, 4),
                    last=round(mid, 4),
                    volume=volume,
                    open_interest=oi,
                    greeks=greeks,
                )

            seed_base = (exp_idx + 1) * 1000 + (k_idx + 1) * 17
            rows.append(
                OptionChainRow(
                    strike=strike,
                    call=_make_quote(call_spec, call_greeks, seed_base),
                    put=_make_quote(put_spec, put_greeks, seed_base + 500),
                )
            )
        chains[exp] = tuple(rows)

    return OptionChainSnapshot(
        underlying=sym,
        spot=_clean_zero(s),
        rate=_clean_zero(r),
        dividend_yield=_clean_zero(div),
        valuation_date=val_date_str,
        expiries=sorted_expiries,
        chains=chains,
    )


def check_naked_short_option_risk(
    positions: Sequence[OptionPosition],
    underlying_shares: float = 0.0,
    cash_available: float = 0.0,
    block_naked_shorts: bool = True,
) -> NakedShortRiskReport:
    """Detect unbounded naked short option exposure across a single underlying's positions.

    Recognizes defined-risk spreads (e.g. bull/bear vertical spreads, iron condors) by
    matching short calls against long calls (same or higher expiry coverage) and short
    puts against long puts or available cash collateral. Short calls may also be covered
    by ``underlying_shares``.
    """
    shares_remaining = max(0.0, _check_finite("underlying_shares", underlying_shares))
    cash_remaining = max(0.0, _check_finite("cash_available", cash_available))

    warnings: list[str] = []
    unbounded_call_qty = 0.0
    uncovered_put_qty = 0.0

    # Group by (underlying, expiry_date)
    by_expiry: dict[tuple[str, str], list[OptionPosition]] = {}
    for pos in positions:
        if pos.quantity == 0.0:
            continue
        key = (pos.spec.underlying, pos.spec.expiry_date)
        by_expiry.setdefault(key, []).append(pos)

    for (underlying, expiry), group in sorted(by_expiry.items()):
        long_calls: list[list[float]] = []  # [strike, remaining_qty, multiplier]
        short_calls: list[tuple[float, float, float]] = []
        long_puts: list[list[float]] = []
        short_puts: list[tuple[float, float, float]] = []

        for pos in group:
            if pos.spec.right == "CALL":
                if pos.quantity > 0:
                    long_calls.append([pos.spec.strike, pos.quantity, pos.spec.contract_multiplier])
                else:
                    short_calls.append(
                        (pos.spec.strike, abs(pos.quantity), pos.spec.contract_multiplier)
                    )
            else:
                if pos.quantity > 0:
                    long_puts.append([pos.spec.strike, pos.quantity, pos.spec.contract_multiplier])
                else:
                    short_puts.append(
                        (pos.spec.strike, abs(pos.quantity), pos.spec.contract_multiplier)
                    )

        # Match short calls against long calls (at any strike >= 0, covering upside)
        # Sorting ascending lets lower-strike long calls cover first cleanly.
        long_calls.sort(key=lambda x: x[0])
        for strike, qty, mult in sorted(short_calls, key=lambda x: x[0]):
            remaining = qty
            for lc in long_calls:
                if remaining <= 1e-9:
                    break
                if lc[1] <= 1e-9:
                    continue
                cover = min(remaining, lc[1])
                remaining -= cover
                lc[1] -= cover
            # Cover with underlying shares (covered call)
            if remaining > 1e-9 and shares_remaining > 0.0:
                covered_by_shares = min(remaining, shares_remaining / mult)
                remaining -= covered_by_shares
                shares_remaining -= covered_by_shares * mult
            if remaining > 1e-9:
                unbounded_call_qty += remaining
                warnings.append(
                    f"Naked short CALL on {underlying} {expiry} K={strike:g} (qty={remaining:g}): "
                    "unbounded upside loss exposure."
                )

        # Match short puts against long puts (defined-risk put spread / iron condor wing)
        long_puts.sort(key=lambda x: x[0], reverse=True)
        for strike, qty, mult in sorted(short_puts, key=lambda x: x[0], reverse=True):
            remaining = qty
            for lp in long_puts:
                if remaining <= 1e-9:
                    break
                if lp[1] <= 1e-9:
                    continue
                cover = min(remaining, lp[1])
                remaining -= cover
                lp[1] -= cover
            # Cover with cash collateral (cash-secured put)
            if remaining > 1e-9 and cash_remaining > 0.0:
                req_per_contract = strike * mult
                if req_per_contract > 0.0:
                    covered_by_cash = min(remaining, cash_remaining / req_per_contract)
                    remaining -= covered_by_cash
                    cash_remaining -= covered_by_cash * req_per_contract
            if remaining > 1e-9:
                uncovered_put_qty += remaining
                warnings.append(
                    f"Uncovered short PUT on {underlying} {expiry} K={strike:g} (qty={remaining:g}): "
                    "substantial downside exposure without protective put or cash collateral."
                )

    has_naked = bool(warnings)
    return NakedShortRiskReport(
        has_naked_short=has_naked,
        blocked=has_naked and block_naked_shorts,
        warnings=tuple(warnings),
        unbounded_call_qty=_clean_zero(unbounded_call_qty),
        uncovered_put_qty=_clean_zero(uncovered_put_qty),
    )


def aggregate_portfolio_greeks(
    positions: Sequence[OptionPosition],
    spot_by_underlying: Mapping[str, float],
    rate: float = 0.04,
    vol: float = 0.25,
    q: float = 0.0,
    valuation_date: str | date | None = None,
    underlying_shares: Mapping[str, float] | None = None,
    cash_available: Mapping[str, float] | None = None,
    vol_by_key: Mapping[tuple[str, str, float, str], float] | None = None,
) -> dict[str, PortfolioGreeksSummary]:
    """Aggregate net Greeks (delta, gamma, theta, vega, rho) per underlying.

    All Greeks are scaled by ``quantity * contract_multiplier``.
    """
    grouped: dict[str, list[OptionPosition]] = {}
    for pos in positions:
        grouped.setdefault(pos.spec.underlying, []).append(pos)

    summaries: dict[str, PortfolioGreeksSummary] = {}
    for underlying, pos_list in sorted(grouped.items()):
        if underlying not in spot_by_underlying:
            raise ValueError(f"Missing spot price for underlying {underlying!r}")
        spot = _check_positive(f"spot[{underlying}]", spot_by_underlying[underlying])

        net_delta = 0.0
        net_gamma = 0.0
        net_theta = 0.0
        net_vega = 0.0
        net_rho = 0.0
        net_value = 0.0

        for pos in pos_list:
            t = time_to_expiry_years(pos.spec.expiry_date, valuation_date)
            key = (pos.spec.underlying, pos.spec.expiry_date, pos.spec.strike, pos.spec.right)
            sigma = vol_by_key.get(key, vol) if vol_by_key else vol
            greeks = black_scholes_greeks(
                spot=spot,
                strike=pos.spec.strike,
                t=t,
                rate=rate,
                sigma=sigma,
                right=pos.spec.right,
                q=q,
            )
            weight = pos.quantity * pos.spec.contract_multiplier
            net_delta += greeks.delta * weight
            net_gamma += greeks.gamma * weight
            net_theta += greeks.theta * weight
            net_vega += greeks.vega * weight
            net_rho += greeks.rho * weight
            net_value += greeks.price * weight

        shares = underlying_shares.get(underlying, 0.0) if underlying_shares else 0.0
        cash = cash_available.get(underlying, 0.0) if cash_available else 0.0
        risk = check_naked_short_option_risk(
            pos_list, underlying_shares=shares, cash_available=cash
        )

        summaries[underlying] = PortfolioGreeksSummary(
            underlying=underlying,
            net_delta=_clean_zero(net_delta),
            net_gamma=_clean_zero(net_gamma),
            net_theta=_clean_zero(net_theta),
            net_vega=_clean_zero(net_vega),
            net_rho=_clean_zero(net_rho),
            net_value=_clean_zero(net_value),
            position_count=len(pos_list),
            has_naked_short=risk.has_naked_short,
            naked_short_warnings=risk.warnings,
        )

    return summaries
