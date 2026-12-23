"""Derivatives Margin Accounting, Daily MTM PnL & Expiry/FND Risk Guard (Issue #66).

Key invariants:
- Exact PnL via ``contract_multiplier`` / ``tick_value`` (never raw ``qty * price``).
- Leveraged notional is strictly separated under ``notional_exposure`` / ``leverage``
  and is NEVER added to Net Worth / Equity.
- ``FndRiskGuard`` blocks new entries on physical-delivery contracts inside the
  configurable pre-FND window while ALWAYS allowing ``reduce_only=True`` closing orders.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any, Literal

from zonetrading_sdk.models import InstrumentSpec, PositionSide


def _coerce_date(value: date | datetime | str) -> date:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        text = value.strip()
        if len(text) == 10:
            return date.fromisoformat(text)
        return datetime.fromisoformat(text.replace("Z", "+00:00")).date()
    raise TypeError(f"Expected date, datetime, or ISO string, got {type(value).__name__}")


def effective_multiplier(spec: InstrumentSpec) -> float:
    """Return the exact contract multiplier for PnL and notional calculations."""
    if spec.contract_multiplier and spec.contract_multiplier != 1.0:
        return float(spec.contract_multiplier)
    if spec.tick_size > 0.0 and spec.tick_value > 0.0:
        return float(spec.tick_value) / float(spec.tick_size)
    return float(spec.contract_size)


def compute_contract_pnl(
    spec: InstrumentSpec,
    side: PositionSide,
    quantity: float,
    entry_price: float,
    mark_or_exit_price: float,
) -> float:
    """Compute exact PnL in quote currency using ``contract_multiplier`` (never raw qty*price)."""
    if quantity < 0.0 or not math.isfinite(quantity):
        raise ValueError(f"quantity must be finite and non-negative, got {quantity!r}")
    sign = 1.0 if side == "LONG" else -1.0
    mult = effective_multiplier(spec)
    return (float(mark_or_exit_price) - float(entry_price)) * sign * float(quantity) * mult


def compute_notional_exposure(
    spec: InstrumentSpec,
    quantity: float,
    mark_price: float,
) -> float:
    """Compute leveraged notional exposure (reported separately from Net Worth/Equity)."""
    return abs(float(quantity)) * float(mark_price) * effective_multiplier(spec)


# ---------------------------------------------------------------------------
# Expiry / First Notice Date (FND) Risk Guard
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ExpiryWarning:
    symbol: str
    severity: Literal["INFO", "WARNING", "CRITICAL"]
    code: str
    message: str
    days_to_expiry: int | None
    days_to_fnd: int | None

    def payload(self) -> dict[str, Any]:
        return {
            "symbol": self.symbol,
            "severity": self.severity,
            "code": self.code,
            "message": self.message,
            "daysToExpiry": self.days_to_expiry,
            "daysToFnd": self.days_to_fnd,
        }


@dataclass(frozen=True)
class FndCheckResult:
    allowed: bool
    action: Literal["ALLOW", "WARN", "BLOCK"]
    reason: str
    warnings: tuple[ExpiryWarning, ...] = ()
    days_to_expiry: int | None = None
    days_to_fnd: int | None = None


class FndRiskViolationError(ValueError):
    """Raised when an order is blocked by FndRiskGuard."""

    def __init__(self, result: FndCheckResult) -> None:
        super().__init__(result.reason)
        self.result = result


class FndRiskGuard:
    """Guards against accidental physical delivery and emits structured expiry/rollover warnings."""

    def __init__(self, pre_fnd_days: int = 3, warning_days: int = 7) -> None:
        if pre_fnd_days < 0:
            raise ValueError("pre_fnd_days must be >= 0")
        self.pre_fnd_days = int(pre_fnd_days)
        self.warning_days = max(int(warning_days), self.pre_fnd_days)

    def check_order(
        self,
        spec: InstrumentSpec,
        as_of: date | datetime | str,
        *,
        reduce_only: bool = False,
    ) -> FndCheckResult:
        ref = _coerce_date(as_of)
        days_to_expiry = (
            (date.fromisoformat(spec.expiry_date) - ref).days if spec.expiry_date else None
        )
        days_to_fnd = (
            (date.fromisoformat(spec.first_notice_date) - ref).days
            if spec.first_notice_date
            else None
        )
        warnings: list[ExpiryWarning] = []

        # Collect structured rollover/expiry warnings
        if spec.settlement_type == "physical" and days_to_fnd is not None:
            if days_to_fnd <= self.pre_fnd_days:
                warnings.append(
                    ExpiryWarning(
                        symbol=spec.raw_symbol,
                        severity="CRITICAL",
                        code="PRE_FND_WINDOW",
                        message=(
                            f"Physical-delivery contract {spec.raw_symbol} is within {days_to_fnd}d "
                            f"of First Notice Date ({spec.first_notice_date}); roll or close position."
                        ),
                        days_to_expiry=days_to_expiry,
                        days_to_fnd=days_to_fnd,
                    )
                )
            elif days_to_fnd <= self.warning_days:
                warnings.append(
                    ExpiryWarning(
                        symbol=spec.raw_symbol,
                        severity="WARNING",
                        code="APPROACHING_FND",
                        message=(
                            f"Physical-delivery contract {spec.raw_symbol} approaches FND "
                            f"in {days_to_fnd}d ({spec.first_notice_date}); plan rollover."
                        ),
                        days_to_expiry=days_to_expiry,
                        days_to_fnd=days_to_fnd,
                    )
                )

        if days_to_expiry is not None:
            if days_to_expiry < 0:
                warnings.append(
                    ExpiryWarning(
                        symbol=spec.raw_symbol,
                        severity="CRITICAL",
                        code="CONTRACT_EXPIRED",
                        message=f"Contract {spec.raw_symbol} expired on {spec.expiry_date}.",
                        days_to_expiry=days_to_expiry,
                        days_to_fnd=days_to_fnd,
                    )
                )
            elif days_to_expiry <= self.warning_days:
                warnings.append(
                    ExpiryWarning(
                        symbol=spec.raw_symbol,
                        severity="WARNING",
                        code="APPROACHING_EXPIRY",
                        message=(
                            f"Contract {spec.raw_symbol} expires in {days_to_expiry}d "
                            f"({spec.expiry_date}); prepare rollover."
                        ),
                        days_to_expiry=days_to_expiry,
                        days_to_fnd=days_to_fnd,
                    )
                )

        # Rule 1: reduce_only closing orders are ALWAYS allowed
        if reduce_only:
            action: Literal["ALLOW", "WARN", "BLOCK"] = "WARN" if warnings else "ALLOW"
            return FndCheckResult(
                allowed=True,
                action=action,
                reason="Reduce-only closing order permitted.",
                warnings=tuple(warnings),
                days_to_expiry=days_to_expiry,
                days_to_fnd=days_to_fnd,
            )

        # Rule 2: Expired contracts block new entries
        if days_to_expiry is not None and days_to_expiry < 0:
            return FndCheckResult(
                allowed=False,
                action="BLOCK",
                reason=f"Contract {spec.raw_symbol} expired on {spec.expiry_date}.",
                warnings=tuple(warnings),
                days_to_expiry=days_to_expiry,
                days_to_fnd=days_to_fnd,
            )

        # Rule 3: Physical-delivery contracts inside pre-FND window block new entries
        if (
            spec.settlement_type == "physical"
            and days_to_fnd is not None
            and days_to_fnd <= self.pre_fnd_days
        ):
            return FndCheckResult(
                allowed=False,
                action="BLOCK",
                reason=(
                    f"Blocked new entry on physical-delivery contract {spec.raw_symbol}: "
                    f"{days_to_fnd}d to FND ({spec.first_notice_date}) <= pre_fnd_days={self.pre_fnd_days}."
                ),
                warnings=tuple(warnings),
                days_to_expiry=days_to_expiry,
                days_to_fnd=days_to_fnd,
            )

        # Rule 4: Cash-settled contracts (e.g. VN30F) allowed until expiry; physical outside pre-FND allowed
        action = "WARN" if warnings else "ALLOW"
        return FndCheckResult(
            allowed=True,
            action=action,
            reason="OK",
            warnings=tuple(warnings),
            days_to_expiry=days_to_expiry,
            days_to_fnd=days_to_fnd,
        )


# ---------------------------------------------------------------------------
# Derivatives Margin & Daily MTM Settlement Engine
# ---------------------------------------------------------------------------


class InsufficientMarginError(ValueError):
    """Raised when free margin is insufficient to open a derivatives position."""


@dataclass
class DerivativesPosition:
    symbol: str
    spec: InstrumentSpec
    side: PositionSide
    quantity: float
    entry_price: float
    last_settlement_price: float
    mark_price: float
    unrealized_pnl: float = 0.0
    realized_pnl: float = 0.0

    @property
    def initial_margin(self) -> float:
        return float(self.spec.initial_margin) * self.quantity

    @property
    def maintenance_margin(self) -> float:
        mm = float(self.spec.maintenance_margin)
        if mm <= 0.0 and self.spec.initial_margin > 0.0:
            mm = float(self.spec.initial_margin) * 0.8
        return mm * self.quantity

    @property
    def notional_exposure(self) -> float:
        return compute_notional_exposure(self.spec, self.quantity, self.mark_price)


@dataclass(frozen=True)
class MarginCallEvent:
    as_of: str
    equity: float
    maintenance_margin: float
    deficit: float


@dataclass(frozen=True)
class LiquidationEvent:
    as_of: str
    symbol: str
    quantity: float
    liquidation_price: float
    realized_pnl: float
    equity_after: float


@dataclass(frozen=True)
class AccountMarginSnapshot:
    cash_balance: float
    equity: float
    unrealized_pnl: float
    initial_margin_used: float
    maintenance_margin_required: float
    free_margin: float
    notional_exposure: float
    leverage: float
    margin_call_active: bool
    liquidation_triggered: bool

    def payload(self) -> dict[str, Any]:
        return {
            "cashBalance": self.cash_balance,
            "equity": self.equity,
            "unrealizedPnl": self.unrealized_pnl,
            "initialMarginUsed": self.initial_margin_used,
            "maintenanceMarginRequired": self.maintenance_margin_required,
            "freeMargin": self.free_margin,
            "notionalExposure": self.notional_exposure,
            "leverage": self.leverage,
            "marginCallActive": self.margin_call_active,
            "liquidationTriggered": self.liquidation_triggered,
        }


class DerivativesMarginAccount:
    """Margin accounting, daily MTM variation-margin settlement, and liquidation engine.

    Net Worth / Equity is strictly ``cash_balance + unrealized_pnl``; leveraged notional is
    tracked exclusively in ``notional_exposure`` and ``leverage``.
    """

    def __init__(
        self,
        initial_cash: float,
        *,
        liquidation_maintenance_ratio: float = 0.5,
        fnd_guard: FndRiskGuard | None = None,
    ) -> None:
        if not math.isfinite(initial_cash) or initial_cash < 0.0:
            raise ValueError(f"initial_cash must be finite and non-negative, got {initial_cash!r}")
        self.cash_balance: float = float(initial_cash)
        self.liquidation_maintenance_ratio: float = float(liquidation_maintenance_ratio)
        self.fnd_guard = fnd_guard
        self.positions: dict[str, DerivativesPosition] = {}
        self.margin_calls: list[MarginCallEvent] = []
        self.liquidations: list[LiquidationEvent] = []
        self.warnings: list[ExpiryWarning] = []

    def open_position(
        self,
        spec: InstrumentSpec,
        side: PositionSide,
        quantity: float,
        price: float,
        *,
        as_of: date | datetime | str | None = None,
        reduce_only: bool = False,
    ) -> DerivativesPosition:
        if quantity <= 0.0 or not math.isfinite(quantity):
            raise ValueError(f"quantity must be positive, got {quantity!r}")
        if price <= 0.0 or not math.isfinite(price):
            raise ValueError(f"price must be positive, got {price!r}")

        if self.fnd_guard is not None and as_of is not None:
            check = self.fnd_guard.check_order(spec, as_of, reduce_only=reduce_only)
            self.warnings.extend(check.warnings)
            if not check.allowed:
                raise FndRiskViolationError(check)

        required_im = float(spec.initial_margin) * float(quantity)
        snap = self.snapshot()
        if required_im > snap.free_margin + 1e-9:
            raise InsufficientMarginError(
                f"Insufficient free margin for {spec.raw_symbol}: required={required_im:.2f}, "
                f"free_margin={snap.free_margin:.2f}"
            )

        sym = spec.raw_symbol
        existing = self.positions.get(sym)
        if existing is not None:
            if existing.side != side:
                raise ValueError(
                    f"Opposite-side position already open for {sym}; use close_position() first."
                )
            total_qty = existing.quantity + quantity
            avg_entry = (existing.entry_price * existing.quantity + price * quantity) / total_qty
            avg_settlement = (
                existing.last_settlement_price * existing.quantity + price * quantity
            ) / total_qty
            existing.quantity = total_qty
            existing.entry_price = avg_entry
            existing.last_settlement_price = avg_settlement
            existing.mark_price = price
            existing.unrealized_pnl = compute_contract_pnl(
                spec, existing.side, existing.quantity, existing.last_settlement_price, price
            )
            return existing

        pos = DerivativesPosition(
            symbol=sym,
            spec=spec,
            side=side,
            quantity=float(quantity),
            entry_price=float(price),
            last_settlement_price=float(price),
            mark_price=float(price),
            unrealized_pnl=0.0,
        )
        self.positions[sym] = pos
        return pos

    def close_position(
        self,
        symbol: str,
        quantity: float,
        price: float,
        *,
        as_of: date | datetime | str | None = None,
    ) -> float:
        pos = self.positions.get(symbol)
        if pos is None:
            raise KeyError(f"No open position for symbol '{symbol}'")
        if quantity <= 0.0 or quantity > pos.quantity + 1e-9:
            raise ValueError(f"Invalid close quantity {quantity} for position size {pos.quantity}")

        if self.fnd_guard is not None and as_of is not None:
            # Closing orders are always reduce_only=True -> never blocked
            check = self.fnd_guard.check_order(pos.spec, as_of, reduce_only=True)
            self.warnings.extend(check.warnings)

        close_qty = min(float(quantity), pos.quantity)
        pnl = compute_contract_pnl(pos.spec, pos.side, close_qty, pos.last_settlement_price, price)
        self.cash_balance += pnl
        pos.realized_pnl += pnl
        pos.quantity = round(pos.quantity - close_qty, 8)
        if pos.quantity <= 1e-8:
            del self.positions[symbol]
        else:
            pos.mark_price = float(price)
            pos.unrealized_pnl = compute_contract_pnl(
                pos.spec, pos.side, pos.quantity, pos.last_settlement_price, price
            )
        return pnl

    def mark_to_market(
        self,
        prices: dict[str, float],
        *,
        settle_daily: bool = False,
        as_of: str = "",
    ) -> AccountMarginSnapshot:
        """Update positions to market prices, optionally run daily MTM cash settlement,
        and evaluate Margin Call and Forced Liquidation triggers.
        """
        for sym, pos in list(self.positions.items()):
            if sym not in prices:
                continue
            mark = float(prices[sym])
            pos.mark_price = mark
            mtm_pnl = compute_contract_pnl(
                pos.spec, pos.side, pos.quantity, pos.last_settlement_price, mark
            )
            if settle_daily:
                self.cash_balance += mtm_pnl
                pos.realized_pnl += mtm_pnl
                pos.last_settlement_price = mark
                pos.unrealized_pnl = 0.0
            else:
                pos.unrealized_pnl = mtm_pnl

        snap = self.snapshot()
        liquidation_triggered = False

        if snap.maintenance_margin_required > 0.0 and snap.equity < snap.maintenance_margin_required:
            self.margin_calls.append(
                MarginCallEvent(
                    as_of=as_of,
                    equity=snap.equity,
                    maintenance_margin=snap.maintenance_margin_required,
                    deficit=snap.maintenance_margin_required - snap.equity,
                )
            )
            liq_threshold = snap.maintenance_margin_required * self.liquidation_maintenance_ratio
            if snap.equity <= liq_threshold:
                liquidation_triggered = True
                for sym, pos in list(self.positions.items()):
                    liq_price = pos.mark_price
                    liq_qty = pos.quantity
                    pnl = self.close_position(sym, liq_qty, liq_price)
                    self.liquidations.append(
                        LiquidationEvent(
                            as_of=as_of,
                            symbol=sym,
                            quantity=liq_qty,
                            liquidation_price=liq_price,
                            realized_pnl=pnl,
                            equity_after=self.snapshot().equity,
                        )
                    )

        final_snap = self.snapshot()
        return AccountMarginSnapshot(
            cash_balance=final_snap.cash_balance,
            equity=final_snap.equity,
            unrealized_pnl=final_snap.unrealized_pnl,
            initial_margin_used=final_snap.initial_margin_used,
            maintenance_margin_required=final_snap.maintenance_margin_required,
            free_margin=final_snap.free_margin,
            notional_exposure=final_snap.notional_exposure,
            leverage=final_snap.leverage,
            margin_call_active=final_snap.margin_call_active or (
                snap.maintenance_margin_required > 0.0 and snap.equity < snap.maintenance_margin_required
            ),
            liquidation_triggered=liquidation_triggered,
        )

    def snapshot(self) -> AccountMarginSnapshot:
        unrealized = sum(p.unrealized_pnl for p in self.positions.values())
        equity = self.cash_balance + unrealized
        im_used = sum(p.initial_margin for p in self.positions.values())
        mm_req = sum(p.maintenance_margin for p in self.positions.values())
        notional = sum(p.notional_exposure for p in self.positions.values())
        free_margin = equity - im_used
        leverage = (notional / equity) if equity > 0.0 else (float("inf") if notional > 0.0 else 0.0)
        margin_call = mm_req > 0.0 and equity < mm_req
        return AccountMarginSnapshot(
            cash_balance=self.cash_balance,
            equity=equity,
            unrealized_pnl=unrealized,
            initial_margin_used=im_used,
            maintenance_margin_required=mm_req,
            free_margin=free_margin,
            notional_exposure=notional,
            leverage=leverage,
            margin_call_active=margin_call,
            liquidation_triggered=False,
        )


__all__ = [
    "AccountMarginSnapshot",
    "DerivativesMarginAccount",
    "DerivativesPosition",
    "ExpiryWarning",
    "FndCheckResult",
    "FndRiskGuard",
    "FndRiskViolationError",
    "InsufficientMarginError",
    "LiquidationEvent",
    "MarginCallEvent",
    "compute_contract_pnl",
    "compute_notional_exposure",
    "effective_multiplier",
]
