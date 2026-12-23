"""Execution Slicing Engine (TWAP, VWAP, Iceberg) built on ExecutionRouter.

Issue #47:
- Pure Python stdlib + canonical ExecutionRouter / SymbolSpec / OrderRequest models.
- Exact Decimal quantity conservation & SymbolSpec.qty_step rounding with
  remainder carry-forward and < min_qty dust folding (0 orphan dust).
- Deterministic client_order_id (`f"{client_order_id_prefix}_s{idx}"`) so
  retries / resumptions leverage ExecutionRouter's SQLite idempotency store.
- Kill Switch & Circuit Breaker enforcement via ExecutionRouter, aborting
  cleanly mid-way unless ``reduce_only=True``.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from decimal import Decimal, ROUND_CEILING, ROUND_FLOOR
import math
import time
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from fastapi import HTTPException

from zonetrading_sdk.errors import CanonicalBrokerError, InvalidQuantityError
from zonetrading_sdk.models import (
    ExecutionReceipt,
    OrderRequest,
    OrderSide,
    OrderType,
    SymbolSpec,
    TradeMode,
)

if TYPE_CHECKING:
    from zonetrading_sdk.execution.router import ExecutionRouter

_EPS = Decimal("1e-9")


def _to_decimal(value: float | int) -> Decimal:
    return Decimal(str(float(value)))


def _floor_to_step(value: Decimal, step: Decimal) -> Decimal:
    if value <= 0:
        return Decimal("0")
    if step <= 0:
        return value
    units = int(((value / step) + _EPS).to_integral_value(rounding=ROUND_FLOOR))
    return Decimal(max(0, units)) * step


def _ceil_to_step(value: Decimal, step: Decimal) -> Decimal:
    if value <= 0:
        return Decimal("0")
    if step <= 0:
        return value
    units = int(((value / step) - _EPS).to_integral_value(rounding=ROUND_CEILING))
    out = Decimal(max(0, units)) * step
    if out + Decimal("1e-12") < value:
        out += step
    return out


def _clean_float(value: Decimal) -> float:
    return float(value.normalize()) if value != 0 else 0.0


def _validate_spec_and_target(
    target_qty: float, spec: SymbolSpec
) -> tuple[Decimal, Decimal, Decimal, Decimal]:
    if (
        not isinstance(target_qty, (int, float))
        or isinstance(target_qty, bool)
        or not math.isfinite(float(target_qty))
        or float(target_qty) <= 0
    ):
        raise InvalidQuantityError(
            f"target_qty must be a positive finite number (got {target_qty})."
        )

    if (
        not math.isfinite(float(spec.min_qty))
        or float(spec.min_qty) <= 0
        or not math.isfinite(float(spec.max_qty))
        or float(spec.max_qty) < float(spec.min_qty)
    ):
        raise InvalidQuantityError(
            f"Invalid SymbolSpec bounds for {spec.symbol}: "
            f"min_qty={spec.min_qty}, max_qty={spec.max_qty}."
        )

    min_qty = _to_decimal(spec.min_qty)
    max_qty = _to_decimal(spec.max_qty)
    qty_step = _to_decimal(spec.qty_step) if spec.qty_step > 0 else Decimal("0")
    target_d = _to_decimal(target_qty)

    if target_d + Decimal("1e-12") < min_qty:
        raise InvalidQuantityError(
            f"target_qty {target_qty} is below min_qty {spec.min_qty} for {spec.symbol}.",
            extra={"symbol": spec.symbol, "minQty": spec.min_qty},
        )

    rounded_target = _floor_to_step(target_d, qty_step)
    if rounded_target + Decimal("1e-12") < min_qty:
        raise InvalidQuantityError(
            f"Rounded target_qty { _clean_float(rounded_target) } is below min_qty {spec.min_qty} for {spec.symbol}.",
            extra={"symbol": spec.symbol, "minQty": spec.min_qty, "qtyStep": spec.qty_step},
        )

    return rounded_target, min_qty, qty_step, max_qty


def _fold_remainder_into_slices(
    slices: list[Decimal],
    slice_slots: list[int],
    rem: Decimal,
    *,
    min_qty: Decimal,
    qty_step: Decimal,
    max_qty: Decimal,
    symbol: str,
) -> None:
    """Fold or rebalance any remaining quantity so sum(slices) == rounded_target with 0 < min_qty dust."""
    if rem <= 0:
        return

    max_chunk = _floor_to_step(max_qty, qty_step) if qty_step > 0 else max_qty
    if max_chunk < min_qty:
        raise InvalidQuantityError(
            f"max_qty {max_qty} aligned to qty_step {qty_step} is below min_qty {min_qty} for {symbol}."
        )

    last_slot = slice_slots[-1] if slice_slots else 0

    while rem > max_chunk:
        slices.append(max_chunk)
        slice_slots.append(last_slot)
        rem -= max_chunk

    if rem <= 0:
        return

    if rem + Decimal("1e-12") >= min_qty:
        slices.append(rem)
        slice_slots.append(last_slot)
        return

    # 0 < rem < min_qty: fold dust into last slice (within max_qty), or rebalance backwards.
    for idx in range(len(slices) - 1, -1, -1):
        room = max_qty - slices[idx]
        if qty_step > 0:
            room = _floor_to_step(room, qty_step)
        if room <= 0:
            continue
        add = min(rem, room)
        if qty_step > 0:
            add = _floor_to_step(add, qty_step)
        if add > 0:
            slices[idx] += add
            rem -= add
            if rem <= 0:
                return

    # If all existing slices are capped near max_qty, borrow from last slice to form a >= min_qty tail.
    if slices:
        needed = _ceil_to_step(min_qty - rem, qty_step)
        if slices[-1] - needed + Decimal("1e-12") >= min_qty and rem + needed <= max_qty + Decimal("1e-12"):
            slices[-1] -= needed
            slices.append(rem + needed)
            slice_slots.append(last_slot)
            return

    raise InvalidQuantityError(
        f"Cannot slice quantity without creating < min_qty ({min_qty}) dust within max_qty ({max_qty}) for {symbol}.",
        extra={"symbol": symbol, "minQty": float(min_qty), "maxQty": float(max_qty)},
    )


@dataclass(frozen=True)
class SliceScheduleItem:
    """Single planned child order within a sliced execution schedule."""

    index: int
    quantity: float
    delay_seconds: float = 0.0
    weight: float = 1.0
    client_order_id: str = ""

    def payload(self) -> dict[str, Any]:
        return {
            "index": self.index,
            "quantity": self.quantity,
            "delaySeconds": self.delay_seconds,
            "weight": self.weight,
            "clientOrderId": self.client_order_id,
        }


@dataclass(frozen=True)
class SlicingReport:
    """Execution outcome summary for TWAP, VWAP, and Iceberg slicing."""

    algorithm: str
    symbol: str
    side: OrderSide
    target_qty: float
    rounded_target_qty: float
    submitted_qty: float
    filled_qty: float
    remaining_qty: float
    avg_fill_price: float
    total_commission: float
    num_slices_planned: int
    num_slices_executed: int
    status: str
    client_order_id_prefix: str
    aborted_reason: str | None = None
    aborted_error_code: str | None = None
    receipts: list[ExecutionReceipt] = field(default_factory=list)
    schedule: list[SliceScheduleItem] = field(default_factory=list)

    @property
    def total_filled_qty(self) -> float:
        return self.filled_qty

    def payload(self) -> dict[str, Any]:
        return {
            "algorithm": self.algorithm,
            "symbol": self.symbol,
            "side": self.side,
            "targetQty": self.target_qty,
            "roundedTargetQty": self.rounded_target_qty,
            "submittedQty": self.submitted_qty,
            "filledQty": self.filled_qty,
            "remainingQty": self.remaining_qty,
            "avgFillPrice": self.avg_fill_price,
            "totalCommission": self.total_commission,
            "numSlicesPlanned": self.num_slices_planned,
            "numSlicesExecuted": self.num_slices_executed,
            "status": self.status,
            "clientOrderIdPrefix": self.client_order_id_prefix,
            "abortedReason": self.aborted_reason,
            "abortedErrorCode": self.aborted_error_code,
            "receipts": [r.payload() for r in self.receipts],
            "schedule": [s.payload() for s in self.schedule],
        }


class BaseSlicingExecutor:
    """Base execution slicer dispatching child orders through ``ExecutionRouter``."""

    algorithm: str = "BASE"

    def __init__(
        self,
        router: ExecutionRouter,
        *,
        interval_seconds: float = 0.0,
        sleep_fn: Callable[[float], None] | None = None,
        clock: Callable[[], float] | None = None,
    ) -> None:
        if not math.isfinite(float(interval_seconds)) or float(interval_seconds) < 0:
            raise ValueError("interval_seconds must be a finite non-negative number.")
        self.router = router
        self.interval_seconds = float(interval_seconds)
        self._sleep = sleep_fn or time.sleep
        self._clock = clock or time.monotonic

    def build_schedule(
        self,
        target_qty: float,
        spec: SymbolSpec,
        *,
        client_order_id_prefix: str = "",
    ) -> list[SliceScheduleItem]:
        raise NotImplementedError

    def _build_weighted_schedule(
        self,
        target_qty: float,
        spec: SymbolSpec,
        weights: Sequence[float],
        *,
        client_order_id_prefix: str = "",
    ) -> list[SliceScheduleItem]:
        rounded_target, min_qty, qty_step, max_qty = _validate_spec_and_target(
            target_qty, spec
        )
        weight_decimals = [Decimal(str(float(w))) for w in weights]
        total_weight = sum(weight_decimals)
        if total_weight <= 0:
            raise ValueError("weights must have a positive sum.")

        max_chunk = _floor_to_step(max_qty, qty_step) if qty_step > 0 else max_qty
        slices: list[Decimal] = []
        slice_slots: list[int] = []
        slice_weights: list[float] = []
        carry = Decimal("0")
        allocated = Decimal("0")

        for slot_idx, w in enumerate(weight_decimals):
            if allocated >= rounded_target:
                break
            norm_w = w / total_weight
            desired = rounded_target * norm_w + carry
            remaining_total = rounded_target - allocated
            if desired > remaining_total:
                desired = remaining_total

            q = _floor_to_step(desired, qty_step)
            if q + Decimal("1e-12") < min_qty:
                carry = desired
                continue

            if q > max_chunk:
                q = max_chunk
                if q + Decimal("1e-12") < min_qty:
                    raise InvalidQuantityError(
                        f"max_qty {spec.max_qty} is incompatible with min_qty {spec.min_qty} for {spec.symbol}."
                    )

            slices.append(q)
            slice_slots.append(slot_idx)
            slice_weights.append(float(norm_w))
            allocated += q
            carry = desired - q

        rem = rounded_target - allocated
        if rem > 0:
            prev_len = len(slices)
            _fold_remainder_into_slices(
                slices,
                slice_slots,
                rem,
                min_qty=min_qty,
                qty_step=qty_step,
                max_qty=max_qty,
                symbol=spec.symbol,
            )
            while len(slice_weights) < len(slices):
                slice_weights.append(0.0 if prev_len > 0 else 1.0)

        schedule: list[SliceScheduleItem] = []
        prev_slot: int | None = None
        for idx, (q, slot_idx, w_val) in enumerate(zip(slices, slice_slots, slice_weights)):
            if idx == 0 or self.interval_seconds <= 0:
                delay = 0.0
            else:
                slot_delta = max(1, slot_idx - (prev_slot if prev_slot is not None else 0))
                delay = float(slot_delta * self.interval_seconds)
            prev_slot = slot_idx
            cid = f"{client_order_id_prefix}_s{idx}" if client_order_id_prefix else ""
            schedule.append(
                SliceScheduleItem(
                    index=idx,
                    quantity=_clean_float(q),
                    delay_seconds=delay,
                    weight=round(w_val, 8),
                    client_order_id=cid,
                )
            )
        return schedule

    def execute(
        self,
        *,
        owner_id: str,
        account_key: str,
        symbol: str,
        side: OrderSide,
        target_qty: float,
        expected_trade_mode: TradeMode = "PAPER",
        order_type: OrderType = "MARKET",
        price: float | None = None,
        stop_loss: float | None = None,
        take_profit: float | None = None,
        reduce_only: bool = False,
        client_order_id_prefix: str = "",
        symbol_spec: SymbolSpec | None = None,
        actor_type: str = "bot",
        bot_id: str | None = None,
    ) -> SlicingReport:
        resolved_spec = symbol_spec
        if resolved_spec is None:
            connector = self.router._require_connector(account_key)
            resolved_spec = connector.get_symbol_spec(symbol)

        rounded_target_d, _, _, _ = _validate_spec_and_target(target_qty, resolved_spec)
        prefix = str(client_order_id_prefix or "").strip() or f"{self.algorithm.lower()}_{uuid4().hex[:12]}"

        schedule = self.build_schedule(
            target_qty,
            resolved_spec,
            client_order_id_prefix=prefix,
        )

        is_bot = actor_type == "bot" or bot_id is not None
        receipts: list[ExecutionReceipt] = []
        submitted_d = Decimal("0")
        aborted_reason: str | None = None
        aborted_error_code: str | None = None

        for item in schedule:
            cid = item.client_order_id or f"{prefix}_s{item.index}"
            already_completed = self.router.has_completed_idempotency(
                owner_id, account_key, cid
            )

            if item.delay_seconds > 0 and not already_completed:
                kill_active = (
                    is_bot
                    and not reduce_only
                    and self.router.autonomous_guard.is_kill_switch_active(owner_id)
                )
                if not kill_active:
                    self._sleep(item.delay_seconds)

            req = OrderRequest(
                client_order_id=cid,
                symbol=symbol,
                side=side,
                order_type=order_type,
                quantity=item.quantity,
                price=price,
                stop_loss=stop_loss,
                take_profit=take_profit,
                expected_trade_mode=expected_trade_mode,
                reduce_only=reduce_only,
            )

            try:
                receipt = self.router.submit_order(
                    owner_id,
                    account_key,
                    req,
                    actor_type=actor_type,
                    bot_id=bot_id,
                )
            except CanonicalBrokerError as err:
                aborted_reason = str(err)
                aborted_error_code = err.code
                break
            except HTTPException as err:
                detail = err.detail
                if isinstance(detail, dict):
                    aborted_reason = str(detail.get("message") or detail)
                    aborted_error_code = str(detail.get("code") or f"HTTP_{err.status_code}")
                else:
                    aborted_reason = str(detail)
                    aborted_error_code = f"HTTP_{err.status_code}"
                break

            receipts.append(receipt)
            submitted_d += _to_decimal(item.quantity)

        remaining_d = max(Decimal("0"), rounded_target_d - submitted_d)
        filled_qty = sum(float(r.filled_qty) for r in receipts)
        total_commission = sum(float(r.commission) for r in receipts)
        priced_notional = sum(
            float(r.filled_qty) * float(r.avg_fill_price)
            for r in receipts
            if float(r.filled_qty) > 0 and float(r.avg_fill_price) > 0
        )
        priced_qty = sum(
            float(r.filled_qty)
            for r in receipts
            if float(r.filled_qty) > 0 and float(r.avg_fill_price) > 0
        )
        avg_fill_price = (priced_notional / priced_qty) if priced_qty > 0 else 0.0

        status = "ABORTED" if aborted_reason is not None else "COMPLETED"
        return SlicingReport(
            algorithm=self.algorithm,
            symbol=symbol,
            side=side,
            target_qty=float(target_qty),
            rounded_target_qty=_clean_float(rounded_target_d),
            submitted_qty=_clean_float(submitted_d),
            filled_qty=round(filled_qty, 12),
            remaining_qty=_clean_float(remaining_d),
            avg_fill_price=avg_fill_price,
            total_commission=total_commission,
            num_slices_planned=len(schedule),
            num_slices_executed=len(receipts),
            status=status,
            client_order_id_prefix=prefix,
            aborted_reason=aborted_reason,
            aborted_error_code=aborted_error_code,
            receipts=receipts,
            schedule=schedule,
        )


class TWAPExecutor(BaseSlicingExecutor):
    """Time-Weighted Average Price slicer splitting equally across ``num_slices``."""

    algorithm: str = "TWAP"

    def __init__(
        self,
        router: ExecutionRouter,
        *,
        num_slices: int = 5,
        duration_seconds: float = 0.0,
        interval_seconds: float | None = None,
        sleep_fn: Callable[[float], None] | None = None,
        clock: Callable[[], float] | None = None,
    ) -> None:
        if isinstance(num_slices, bool) or int(num_slices) < 1:
            raise ValueError("num_slices must be >= 1.")
        if not math.isfinite(float(duration_seconds)) or float(duration_seconds) < 0:
            raise ValueError("duration_seconds must be a finite non-negative number.")

        self.num_slices = int(num_slices)
        self.duration_seconds = float(duration_seconds)
        if interval_seconds is None:
            resolved_interval = (
                self.duration_seconds / (self.num_slices - 1)
                if self.num_slices > 1 and self.duration_seconds > 0
                else 0.0
            )
        else:
            resolved_interval = float(interval_seconds)
        super().__init__(
            router,
            interval_seconds=resolved_interval,
            sleep_fn=sleep_fn,
            clock=clock,
        )

    def build_schedule(
        self,
        target_qty: float,
        spec: SymbolSpec,
        *,
        client_order_id_prefix: str = "",
    ) -> list[SliceScheduleItem]:
        return self._build_weighted_schedule(
            target_qty,
            spec,
            [1.0] * self.num_slices,
            client_order_id_prefix=client_order_id_prefix,
        )


class VWAPExecutor(BaseSlicingExecutor):
    """Volume-Weighted Average Price slicer using ``volume_profile`` (or uniform fallback)."""

    algorithm: str = "VWAP"

    def __init__(
        self,
        router: ExecutionRouter,
        *,
        volume_profile: Sequence[float] | None = None,
        num_slices: int | None = None,
        duration_seconds: float = 0.0,
        interval_seconds: float | None = None,
        sleep_fn: Callable[[float], None] | None = None,
        clock: Callable[[], float] | None = None,
    ) -> None:
        if not math.isfinite(float(duration_seconds)) or float(duration_seconds) < 0:
            raise ValueError("duration_seconds must be a finite non-negative number.")

        if volume_profile is not None:
            raw_profile = list(volume_profile)
            if not raw_profile:
                raise ValueError("volume_profile cannot be empty when provided.")
            cleaned: list[float] = []
            for w in raw_profile:
                if isinstance(w, bool) or not math.isfinite(float(w)) or float(w) < 0:
                    raise ValueError("volume_profile weights must be finite and >= 0.")
                cleaned.append(float(w))
            if sum(cleaned) <= 0:
                raise ValueError("volume_profile must have a positive sum.")
            if num_slices is not None and int(num_slices) != len(cleaned):
                raise ValueError(
                    f"num_slices ({num_slices}) must match len(volume_profile) ({len(cleaned)})."
                )
            self.volume_profile = cleaned
            self.num_slices = len(cleaned)
        else:
            resolved_slices = 5 if num_slices is None else int(num_slices)
            if resolved_slices < 1:
                raise ValueError("num_slices must be >= 1.")
            self.num_slices = resolved_slices
            self.volume_profile = [1.0] * resolved_slices

        self.duration_seconds = float(duration_seconds)
        if interval_seconds is None:
            resolved_interval = (
                self.duration_seconds / (self.num_slices - 1)
                if self.num_slices > 1 and self.duration_seconds > 0
                else 0.0
            )
        else:
            resolved_interval = float(interval_seconds)

        super().__init__(
            router,
            interval_seconds=resolved_interval,
            sleep_fn=sleep_fn,
            clock=clock,
        )

    def build_schedule(
        self,
        target_qty: float,
        spec: SymbolSpec,
        *,
        client_order_id_prefix: str = "",
    ) -> list[SliceScheduleItem]:
        return self._build_weighted_schedule(
            target_qty,
            spec,
            self.volume_profile,
            client_order_id_prefix=client_order_id_prefix,
        )


class IcebergExecutor(BaseSlicingExecutor):
    """Iceberg slicer exposing fixed ``visible_qty`` tranches with dust folding."""

    algorithm: str = "ICEBERG"

    def __init__(
        self,
        router: ExecutionRouter,
        *,
        visible_qty: float,
        interval_seconds: float = 0.0,
        sleep_fn: Callable[[float], None] | None = None,
        clock: Callable[[], float] | None = None,
    ) -> None:
        if (
            not isinstance(visible_qty, (int, float))
            or isinstance(visible_qty, bool)
            or not math.isfinite(float(visible_qty))
            or float(visible_qty) <= 0
        ):
            raise InvalidQuantityError(
                f"visible_qty must be a positive finite number (got {visible_qty})."
            )
        self.visible_qty = float(visible_qty)
        super().__init__(
            router,
            interval_seconds=interval_seconds,
            sleep_fn=sleep_fn,
            clock=clock,
        )

    def build_schedule(
        self,
        target_qty: float,
        spec: SymbolSpec,
        *,
        client_order_id_prefix: str = "",
    ) -> list[SliceScheduleItem]:
        rounded_target, min_qty, qty_step, max_qty = _validate_spec_and_target(
            target_qty, spec
        )
        max_chunk = _floor_to_step(max_qty, qty_step) if qty_step > 0 else max_qty
        min_chunk = _ceil_to_step(min_qty, qty_step) if qty_step > 0 else min_qty
        if max_chunk < min_chunk:
            raise InvalidQuantityError(
                f"max_qty {spec.max_qty} aligned to qty_step {spec.qty_step} is below min_qty {spec.min_qty} for {spec.symbol}."
            )

        chunk = _floor_to_step(_to_decimal(self.visible_qty), qty_step)
        if chunk < min_chunk:
            chunk = min_chunk
        if chunk > max_chunk:
            chunk = max_chunk

        slices: list[Decimal] = []
        slice_slots: list[int] = []
        rem = rounded_target
        slot = 0

        while rem + Decimal("1e-12") >= chunk and rem + Decimal("1e-12") >= min_qty:
            emit = min(chunk, rem)
            slices.append(emit)
            slice_slots.append(slot)
            rem -= emit
            slot += 1

        if rem > 0:
            _fold_remainder_into_slices(
                slices,
                slice_slots,
                rem,
                min_qty=min_qty,
                qty_step=qty_step,
                max_qty=max_qty,
                symbol=spec.symbol,
            )

        total_dec = sum(slices)
        schedule: list[SliceScheduleItem] = []
        for idx, q in enumerate(slices):
            delay = 0.0 if idx == 0 or self.interval_seconds <= 0 else self.interval_seconds
            cid = f"{client_order_id_prefix}_s{idx}" if client_order_id_prefix else ""
            weight = float(q / total_dec) if total_dec > 0 else 1.0
            schedule.append(
                SliceScheduleItem(
                    index=idx,
                    quantity=_clean_float(q),
                    delay_seconds=delay,
                    weight=round(weight, 8),
                    client_order_id=cid,
                )
            )
        return schedule


__all__ = [
    "BaseSlicingExecutor",
    "IcebergExecutor",
    "SliceScheduleItem",
    "SlicingReport",
    "TWAPExecutor",
    "VWAPExecutor",
]
