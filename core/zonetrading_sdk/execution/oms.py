"""Strict Order State Machine (OMS) with transition validation and fill deduplication."""

from __future__ import annotations

import math
import threading
import time
from dataclasses import dataclass, field
from enum import Enum
from typing import Any

from zonetrading_sdk.errors import CanonicalBrokerError
from zonetrading_sdk.models import CanonicalOrder, OrderSide, OrderStatus, OrderType
from zonetrading_sdk.runtime.events import OrderEvent


class OMSOrderState(str, Enum):
    """Canonical Nautilus-style order lifecycle states."""

    INITIALIZED = "INITIALIZED"
    SUBMITTED = "SUBMITTED"
    ACCEPTED = "ACCEPTED"
    PARTIALLY_FILLED = "PARTIALLY_FILLED"
    FILLED = "FILLED"
    PENDING_CANCEL = "PENDING_CANCEL"
    CANCELED = "CANCELED"
    PENDING_UPDATE = "PENDING_UPDATE"
    REJECTED = "REJECTED"
    EXPIRED = "EXPIRED"


TERMINAL_OMS_STATES: frozenset[OMSOrderState] = frozenset(
    {
        OMSOrderState.FILLED,
        OMSOrderState.CANCELED,
        OMSOrderState.REJECTED,
        OMSOrderState.EXPIRED,
    }
)

OPEN_OMS_STATES: frozenset[OMSOrderState] = frozenset(
    {
        OMSOrderState.INITIALIZED,
        OMSOrderState.SUBMITTED,
        OMSOrderState.ACCEPTED,
        OMSOrderState.PARTIALLY_FILLED,
        OMSOrderState.PENDING_CANCEL,
        OMSOrderState.PENDING_UPDATE,
    }
)

ALLOWED_TRANSITIONS: dict[OMSOrderState, frozenset[OMSOrderState]] = {
    OMSOrderState.INITIALIZED: frozenset(
        {
            OMSOrderState.SUBMITTED,
            OMSOrderState.REJECTED,
            OMSOrderState.CANCELED,
            OMSOrderState.EXPIRED,
        }
    ),
    OMSOrderState.SUBMITTED: frozenset(
        {
            OMSOrderState.ACCEPTED,
            OMSOrderState.PARTIALLY_FILLED,
            OMSOrderState.FILLED,
            OMSOrderState.PENDING_CANCEL,
            OMSOrderState.CANCELED,
            OMSOrderState.REJECTED,
            OMSOrderState.EXPIRED,
        }
    ),
    OMSOrderState.ACCEPTED: frozenset(
        {
            OMSOrderState.PARTIALLY_FILLED,
            OMSOrderState.FILLED,
            OMSOrderState.PENDING_CANCEL,
            OMSOrderState.CANCELED,
            OMSOrderState.PENDING_UPDATE,
            OMSOrderState.REJECTED,
            OMSOrderState.EXPIRED,
        }
    ),
    OMSOrderState.PARTIALLY_FILLED: frozenset(
        {
            OMSOrderState.PARTIALLY_FILLED,
            OMSOrderState.FILLED,
            OMSOrderState.PENDING_CANCEL,
            OMSOrderState.CANCELED,
            OMSOrderState.PENDING_UPDATE,
            OMSOrderState.EXPIRED,
        }
    ),
    OMSOrderState.PENDING_CANCEL: frozenset(
        {
            OMSOrderState.CANCELED,
            OMSOrderState.PARTIALLY_FILLED,
            OMSOrderState.FILLED,
            OMSOrderState.ACCEPTED,
            OMSOrderState.REJECTED,
        }
    ),
    OMSOrderState.PENDING_UPDATE: frozenset(
        {
            OMSOrderState.ACCEPTED,
            OMSOrderState.PARTIALLY_FILLED,
            OMSOrderState.FILLED,
            OMSOrderState.PENDING_CANCEL,
            OMSOrderState.CANCELED,
            OMSOrderState.REJECTED,
            OMSOrderState.EXPIRED,
        }
    ),
    OMSOrderState.FILLED: frozenset(),
    OMSOrderState.CANCELED: frozenset(),
    OMSOrderState.REJECTED: frozenset(),
    OMSOrderState.EXPIRED: frozenset(),
}

_STATUS_ALIAS_MAP: dict[str, OMSOrderState] = {
    "INITIALIZED": OMSOrderState.INITIALIZED,
    "INIT": OMSOrderState.INITIALIZED,
    "NEW": OMSOrderState.ACCEPTED,
    "PENDING": OMSOrderState.SUBMITTED,
    "SUBMITTED": OMSOrderState.SUBMITTED,
    "OPEN": OMSOrderState.ACCEPTED,
    "ACCEPTED": OMSOrderState.ACCEPTED,
    "PARTIAL": OMSOrderState.PARTIALLY_FILLED,
    "PARTIALLY_FILLED": OMSOrderState.PARTIALLY_FILLED,
    "FILLED": OMSOrderState.FILLED,
    "PENDING_CANCEL": OMSOrderState.PENDING_CANCEL,
    "CANCELLED": OMSOrderState.CANCELED,
    "CANCELED": OMSOrderState.CANCELED,
    "PENDING_UPDATE": OMSOrderState.PENDING_UPDATE,
    "REJECTED": OMSOrderState.REJECTED,
    "EXPIRED": OMSOrderState.EXPIRED,
}


def normalize_oms_state(status: str | OMSOrderState) -> OMSOrderState:
    """Normalize broker/canonical OrderStatus or OMS state string into OMSOrderState."""
    if isinstance(status, OMSOrderState):
        return status
    key = str(status or "").strip().upper()
    if key in _STATUS_ALIAS_MAP:
        return _STATUS_ALIAS_MAP[key]
    raise ValueError(f"Unknown order state/status: {status!r}")


def oms_state_to_order_status(state: OMSOrderState) -> OrderStatus:
    """Map OMSOrderState to canonical SDK OrderStatus."""
    if state in (OMSOrderState.INITIALIZED, OMSOrderState.SUBMITTED):
        return "PENDING"
    if state in (
        OMSOrderState.ACCEPTED,
        OMSOrderState.PENDING_CANCEL,
        OMSOrderState.PENDING_UPDATE,
    ):
        return "OPEN"
    if state == OMSOrderState.PARTIALLY_FILLED:
        return "PARTIAL"
    if state == OMSOrderState.FILLED:
        return "FILLED"
    if state in (OMSOrderState.CANCELED, OMSOrderState.EXPIRED):
        return "CANCELLED"
    return "REJECTED"


class InvalidOrderTransitionError(CanonicalBrokerError):
    """Raised when an order transition violates strict OMS invariants."""

    status_code: int = 409
    code: str = "INVALID_ORDER_TRANSITION"

    def __init__(
        self,
        message: str,
        *,
        client_order_id: str,
        current_state: OMSOrderState,
        target_state: OMSOrderState,
        is_duplicate: bool = False,
        fill_id: str | None = None,
    ) -> None:
        super().__init__(
            message,
            code="DUPLICATE_FILL_EVENT" if is_duplicate else "INVALID_ORDER_TRANSITION",
            status_code=409,
            extra={
                "clientOrderId": client_order_id,
                "currentState": current_state.value,
                "targetState": target_state.value,
                "isDuplicate": is_duplicate,
                "fillId": fill_id,
            },
        )
        self.client_order_id = client_order_id
        self.current_state = current_state
        self.target_state = target_state
        self.is_duplicate = is_duplicate
        self.fill_id = fill_id


@dataclass(frozen=True)
class OrderTransitionResult:
    """Structured result of an OMS state transition attempt."""

    accepted: bool
    client_order_id: str
    from_state: OMSOrderState
    to_state: OMSOrderState
    reason: str = ""
    is_duplicate: bool = False
    fill_id: str | None = None
    filled_qty: float = 0.0
    avg_fill_price: float = 0.0
    ts_ns: int = 0

    def payload(self) -> dict[str, Any]:
        return {
            "accepted": self.accepted,
            "clientOrderId": self.client_order_id,
            "fromState": self.from_state.value,
            "toState": self.to_state.value,
            "reason": self.reason,
            "isDuplicate": self.is_duplicate,
            "fillId": self.fill_id,
            "filledQty": float(self.filled_qty),
            "avgFillPrice": float(self.avg_fill_price),
            "tsNs": int(self.ts_ns),
        }


@dataclass
class ManagedOrder:
    """Mutable OMS order record protected by OrderStateMachine."""

    client_order_id: str
    symbol: str
    side: OrderSide
    order_type: OrderType
    quantity: float
    owner_id: str = ""
    account_key: str = ""
    strategy_id: str | None = None
    broker_order_id: str | None = None
    price: float | None = None
    stop_loss: float | None = None
    take_profit: float | None = None
    filled_qty: float = 0.0
    avg_fill_price: float = 0.0
    commission: float = 0.0
    state: OMSOrderState = OMSOrderState.INITIALIZED
    seen_fill_ids: set[str] = field(default_factory=set)
    created_at_ns: int = 0
    updated_at_ns: int = 0
    last_reason: str = ""
    history: list[OrderTransitionResult] = field(default_factory=list)

    @property
    def is_terminal(self) -> bool:
        return self.state in TERMINAL_OMS_STATES

    @property
    def is_open(self) -> bool:
        return self.state in OPEN_OMS_STATES

    @property
    def remaining_qty(self) -> float:
        return max(0.0, float(self.quantity) - float(self.filled_qty))

    def to_canonical_order(self) -> CanonicalOrder:
        return CanonicalOrder(
            order_id=str(self.broker_order_id or self.client_order_id),
            client_order_id=self.client_order_id,
            symbol=self.symbol,
            side=self.side,
            order_type=self.order_type,
            quantity=float(self.quantity),
            filled_quantity=float(self.filled_qty),
            price=self.price if self.price is not None else (self.avg_fill_price or None),
            stop_loss=self.stop_loss,
            take_profit=self.take_profit,
            status=oms_state_to_order_status(self.state),
            created_at_ms=self.created_at_ns // 1_000_000 if self.created_at_ns else 0,
            updated_at_ms=self.updated_at_ns // 1_000_000 if self.updated_at_ns else 0,
        )

    def payload(self) -> dict[str, Any]:
        return {
            "clientOrderId": self.client_order_id,
            "brokerOrderId": self.broker_order_id,
            "ownerId": self.owner_id,
            "accountKey": self.account_key,
            "strategyId": self.strategy_id,
            "symbol": self.symbol,
            "side": self.side,
            "orderType": self.order_type,
            "quantity": float(self.quantity),
            "filledQty": float(self.filled_qty),
            "remainingQty": float(self.remaining_qty),
            "avgFillPrice": float(self.avg_fill_price),
            "price": self.price,
            "stopLoss": self.stop_loss,
            "takeProfit": self.take_profit,
            "commission": float(self.commission),
            "state": self.state.value,
            "status": oms_state_to_order_status(self.state),
            "isTerminal": self.is_terminal,
            "isOpen": self.is_open,
            "createdAtNs": int(self.created_at_ns),
            "updatedAtNs": int(self.updated_at_ns),
            "lastReason": self.last_reason,
        }


class OrderStateMachine:
    """Thread-safe strict Order State Machine enforcing legal transitions & fill deduplication."""

    def __init__(self, *, strict: bool = True) -> None:
        self.strict = bool(strict)
        self._lock = threading.RLock()
        self._orders: dict[str, ManagedOrder] = {}
        self._broker_index: dict[str, str] = {}
        self._rejected_count: int = 0
        self._duplicate_fill_count: int = 0

    @property
    def rejected_count(self) -> int:
        with self._lock:
            return self._rejected_count

    @property
    def duplicate_fill_count(self) -> int:
        with self._lock:
            return self._duplicate_fill_count

    def register_order(
        self,
        *,
        client_order_id: str,
        symbol: str,
        side: OrderSide,
        order_type: OrderType,
        quantity: float,
        owner_id: str = "",
        account_key: str = "",
        strategy_id: str | None = None,
        broker_order_id: str | None = None,
        price: float | None = None,
        stop_loss: float | None = None,
        take_profit: float | None = None,
        initial_state: OMSOrderState | str = OMSOrderState.INITIALIZED,
        ts_ns: int | None = None,
    ) -> ManagedOrder:
        """Register a new order in INITIALIZED (or explicit initial) state."""
        cid = str(client_order_id or "").strip()
        if not cid:
            raise ValueError("client_order_id must be non-empty.")
        qty = float(quantity)
        if not math.isfinite(qty) or qty <= 0.0:
            raise ValueError(f"Order quantity must be positive and finite, got {quantity!r}.")
        state = normalize_oms_state(initial_state)
        now_ns = int(ts_ns if ts_ns is not None else time.time_ns())

        with self._lock:
            existing = self._orders.get(cid)
            if existing is not None:
                if broker_order_id and not existing.broker_order_id:
                    existing.broker_order_id = str(broker_order_id)
                    self._broker_index[str(broker_order_id)] = cid
                return existing

            order = ManagedOrder(
                client_order_id=cid,
                symbol=str(symbol),
                side=side,
                order_type=order_type,
                quantity=qty,
                owner_id=str(owner_id or ""),
                account_key=str(account_key or ""),
                strategy_id=strategy_id,
                broker_order_id=str(broker_order_id) if broker_order_id else None,
                price=float(price) if price is not None else None,
                stop_loss=float(stop_loss) if stop_loss is not None else None,
                take_profit=float(take_profit) if take_profit is not None else None,
                state=state,
                created_at_ns=now_ns,
                updated_at_ns=now_ns,
            )
            self._orders[cid] = order
            if order.broker_order_id:
                self._broker_index[order.broker_order_id] = cid
            return order

    def get_order(self, client_order_id: str) -> ManagedOrder | None:
        with self._lock:
            return self._orders.get(str(client_order_id))

    def get_by_broker_order_id(self, broker_order_id: str) -> ManagedOrder | None:
        with self._lock:
            cid = self._broker_index.get(str(broker_order_id))
            if cid is None:
                return None
            return self._orders.get(cid)

    def resolve_order(self, order_id_or_client_id: str) -> ManagedOrder | None:
        with self._lock:
            key = str(order_id_or_client_id)
            order = self._orders.get(key)
            if order is not None:
                return order
            cid = self._broker_index.get(key)
            return self._orders.get(cid) if cid else None

    def list_orders(
        self,
        *,
        owner_id: str | None = None,
        account_key: str | None = None,
        strategy_id: str | None = None,
        open_only: bool = False,
    ) -> list[ManagedOrder]:
        with self._lock:
            out: list[ManagedOrder] = []
            for order in self._orders.values():
                if owner_id is not None and order.owner_id != owner_id:
                    continue
                if account_key is not None and order.account_key != account_key:
                    continue
                if strategy_id is not None and order.strategy_id != strategy_id:
                    continue
                if open_only and not order.is_open:
                    continue
                out.append(order)
            return out

    def _reject(
        self,
        order: ManagedOrder,
        target: OMSOrderState,
        reason: str,
        *,
        is_duplicate: bool,
        fill_id: str | None,
        ts_ns: int,
        should_raise: bool,
    ) -> OrderTransitionResult:
        self._rejected_count += 1
        if is_duplicate:
            self._duplicate_fill_count += 1
        result = OrderTransitionResult(
            accepted=False,
            client_order_id=order.client_order_id,
            from_state=order.state,
            to_state=target,
            reason=reason,
            is_duplicate=is_duplicate,
            fill_id=fill_id,
            filled_qty=order.filled_qty,
            avg_fill_price=order.avg_fill_price,
            ts_ns=ts_ns,
        )
        if should_raise:
            raise InvalidOrderTransitionError(
                reason,
                client_order_id=order.client_order_id,
                current_state=order.state,
                target_state=target,
                is_duplicate=is_duplicate,
                fill_id=fill_id,
            )
        return result

    def transition(
        self,
        client_order_id: str,
        target_state: OMSOrderState | str,
        *,
        broker_order_id: str | None = None,
        filled_qty: float | None = None,
        delta_fill_qty: float | None = None,
        fill_price: float | None = None,
        avg_fill_price: float | None = None,
        fill_id: str | None = None,
        commission: float = 0.0,
        reason: str = "",
        ts_ns: int | None = None,
        raise_on_invalid: bool | None = None,
    ) -> OrderTransitionResult:
        """Apply a strict state transition to an existing order."""
        target = normalize_oms_state(target_state)
        now_ns = int(ts_ns if ts_ns is not None else time.time_ns())
        should_raise = self.strict if raise_on_invalid is None else bool(raise_on_invalid)

        with self._lock:
            order = self._orders.get(str(client_order_id))
            if order is None:
                raise KeyError(f"Unknown client_order_id: {client_order_id!r}")

            # 1. Duplicate fill_id check (applies even if order is already terminal!)
            clean_fill_id = str(fill_id).strip() if fill_id is not None and str(fill_id).strip() else None
            if clean_fill_id is not None and clean_fill_id in order.seen_fill_ids:
                return self._reject(
                    order,
                    target,
                    f"Duplicate fill_id '{clean_fill_id}' for order '{order.client_order_id}'.",
                    is_duplicate=True,
                    fill_id=clean_fill_id,
                    ts_ns=now_ns,
                    should_raise=should_raise,
                )

            # 2. Validate transition legality
            allowed = ALLOWED_TRANSITIONS.get(order.state, frozenset())
            if target not in allowed:
                is_dup = target == order.state and target == OMSOrderState.FILLED
                return self._reject(
                    order,
                    target,
                    f"Illegal order transition {order.state.value} -> {target.value} "
                    f"for '{order.client_order_id}'.",
                    is_duplicate=is_dup,
                    fill_id=clean_fill_id,
                    ts_ns=now_ns,
                    should_raise=should_raise,
                )

            # 3. Validate fill quantities & compute new cumulative filled_qty / avg_fill_price
            new_filled = order.filled_qty
            new_avg_price = order.avg_fill_price
            is_fill_transition = target in (
                OMSOrderState.PARTIALLY_FILLED,
                OMSOrderState.FILLED,
            )

            if delta_fill_qty is not None:
                dq = float(delta_fill_qty)
                if not math.isfinite(dq) or dq <= 0.0:
                    return self._reject(
                        order,
                        target,
                        f"Incremental fill qty must be positive, got {delta_fill_qty!r}.",
                        is_duplicate=(dq == 0.0),
                        fill_id=clean_fill_id,
                        ts_ns=now_ns,
                        should_raise=should_raise,
                    )
                new_filled = order.filled_qty + dq
                if new_filled > order.quantity + 1e-9:
                    return self._reject(
                        order,
                        target,
                        f"Overfill rejected: cumulative {new_filled} exceeds order qty {order.quantity}.",
                        is_duplicate=False,
                        fill_id=clean_fill_id,
                        ts_ns=now_ns,
                        should_raise=should_raise,
                    )
                if fill_price is not None and math.isfinite(float(fill_price)) and float(fill_price) > 0.0:
                    prev_notional = order.filled_qty * order.avg_fill_price
                    new_avg_price = (prev_notional + dq * float(fill_price)) / new_filled
                elif avg_fill_price is not None:
                    new_avg_price = float(avg_fill_price)
            elif filled_qty is not None:
                cum = float(filled_qty)
                if not math.isfinite(cum) or cum < 0.0:
                    return self._reject(
                        order,
                        target,
                        f"Cumulative filled_qty must be non-negative finite, got {filled_qty!r}.",
                        is_duplicate=False,
                        fill_id=clean_fill_id,
                        ts_ns=now_ns,
                        should_raise=should_raise,
                    )
                if is_fill_transition:
                    if cum < order.filled_qty - 1e-12:
                        return self._reject(
                            order,
                            target,
                            f"Out-of-order fill rejected: cumulative filled_qty {cum} < current {order.filled_qty}.",
                            is_duplicate=False,
                            fill_id=clean_fill_id,
                            ts_ns=now_ns,
                            should_raise=should_raise,
                        )
                    if abs(cum - order.filled_qty) <= 1e-12 and order.filled_qty > 0.0:
                        return self._reject(
                            order,
                            target,
                            f"Duplicate cumulative filled_qty {cum} for '{order.client_order_id}'.",
                            is_duplicate=True,
                            fill_id=clean_fill_id,
                            ts_ns=now_ns,
                            should_raise=should_raise,
                        )
                    if cum > order.quantity + 1e-9:
                        return self._reject(
                            order,
                            target,
                            f"Overfill rejected: cumulative {cum} exceeds order qty {order.quantity}.",
                            is_duplicate=False,
                            fill_id=clean_fill_id,
                            ts_ns=now_ns,
                            should_raise=should_raise,
                        )
                new_filled = max(order.filled_qty, cum)
                if avg_fill_price is not None and math.isfinite(float(avg_fill_price)):
                    new_avg_price = float(avg_fill_price)
                elif fill_price is not None and math.isfinite(float(fill_price)) and new_filled > order.filled_qty:
                    dq = new_filled - order.filled_qty
                    prev_notional = order.filled_qty * order.avg_fill_price
                    new_avg_price = (prev_notional + dq * float(fill_price)) / new_filled
            elif is_fill_transition and target == OMSOrderState.FILLED:
                new_filled = order.quantity
                if avg_fill_price is not None and math.isfinite(float(avg_fill_price)):
                    new_avg_price = float(avg_fill_price)
                elif fill_price is not None and math.isfinite(float(fill_price)):
                    new_avg_price = float(fill_price)

            # Auto-promote PARTIALLY_FILLED to FILLED if cumulative reaches order.quantity
            effective_target = target
            if (
                target == OMSOrderState.PARTIALLY_FILLED
                and new_filled >= order.quantity - 1e-9
            ):
                effective_target = OMSOrderState.FILLED

            # Commit mutation atomically
            prev_state = order.state
            order.state = effective_target
            order.filled_qty = min(order.quantity, new_filled) if is_fill_transition else new_filled
            order.avg_fill_price = new_avg_price
            if commission:
                order.commission += float(commission)
            if broker_order_id:
                order.broker_order_id = str(broker_order_id)
                self._broker_index[str(broker_order_id)] = order.client_order_id
            if clean_fill_id is not None:
                order.seen_fill_ids.add(clean_fill_id)
            order.updated_at_ns = max(order.updated_at_ns, now_ns)
            if reason:
                order.last_reason = reason

            res = OrderTransitionResult(
                accepted=True,
                client_order_id=order.client_order_id,
                from_state=prev_state,
                to_state=effective_target,
                reason=reason,
                is_duplicate=False,
                fill_id=clean_fill_id,
                filled_qty=order.filled_qty,
                avg_fill_price=order.avg_fill_price,
                ts_ns=now_ns,
            )
            order.history.append(res)
            return res

    def apply_fill(
        self,
        client_order_id: str,
        *,
        fill_id: str | None = None,
        fill_qty: float | None = None,
        cumulative_filled_qty: float | None = None,
        fill_price: float = 0.0,
        avg_fill_price: float | None = None,
        commission: float = 0.0,
        broker_order_id: str | None = None,
        ts_ns: int | None = None,
        raise_on_invalid: bool | None = None,
    ) -> OrderTransitionResult:
        """Apply a partial or full fill event with strict deduplication."""
        with self._lock:
            order = self._orders.get(str(client_order_id))
            if order is None:
                raise KeyError(f"Unknown client_order_id: {client_order_id!r}")

            if fill_qty is not None:
                projected = order.filled_qty + float(fill_qty)
            elif cumulative_filled_qty is not None:
                projected = float(cumulative_filled_qty)
            else:
                projected = order.quantity

            target = (
                OMSOrderState.FILLED
                if projected >= order.quantity - 1e-9
                else OMSOrderState.PARTIALLY_FILLED
            )
            return self.transition(
                client_order_id,
                target,
                broker_order_id=broker_order_id,
                filled_qty=cumulative_filled_qty,
                delta_fill_qty=fill_qty,
                fill_price=fill_price if fill_price else None,
                avg_fill_price=avg_fill_price,
                fill_id=fill_id,
                commission=commission,
                ts_ns=ts_ns,
                raise_on_invalid=raise_on_invalid,
            )

    def apply_order_event(
        self,
        event: OrderEvent,
        *,
        owner_id: str = "",
        account_key: str = "",
        oms_state: OMSOrderState | str | None = None,
        fill_id: str | None = None,
        price: float | None = None,
        stop_loss: float | None = None,
        take_profit: float | None = None,
        raise_on_invalid: bool | None = None,
    ) -> OrderTransitionResult:
        """Register (if new) and apply a runtime OrderEvent to the OMS."""
        target = normalize_oms_state(oms_state if oms_state is not None else event.status)
        with self._lock:
            order = self._orders.get(event.client_order_id)
            if order is None:
                order = self.register_order(
                    client_order_id=event.client_order_id,
                    symbol=event.symbol,
                    side=event.side,
                    order_type=event.order_type,
                    quantity=event.quantity,
                    owner_id=owner_id,
                    account_key=account_key,
                    strategy_id=event.strategy_id,
                    broker_order_id=event.order_id or None,
                    price=price,
                    stop_loss=stop_loss,
                    take_profit=take_profit,
                    initial_state=OMSOrderState.INITIALIZED,
                    ts_ns=event.ts_event_ns,
                )
                if target == OMSOrderState.INITIALIZED:
                    return OrderTransitionResult(
                        accepted=True,
                        client_order_id=order.client_order_id,
                        from_state=OMSOrderState.INITIALIZED,
                        to_state=OMSOrderState.INITIALIZED,
                        ts_ns=event.ts_event_ns,
                    )
                if target != OMSOrderState.SUBMITTED and target not in ALLOWED_TRANSITIONS[OMSOrderState.INITIALIZED]:
                    # Fast-forward INITIALIZED -> SUBMITTED when hydrating from a mid-lifecycle event
                    self.transition(
                        order.client_order_id,
                        OMSOrderState.SUBMITTED,
                        broker_order_id=event.order_id or None,
                        ts_ns=event.ts_event_ns,
                        raise_on_invalid=False,
                    )
            return self.transition(
                event.client_order_id,
                target,
                broker_order_id=event.order_id or None,
                filled_qty=event.filled_qty if target in (OMSOrderState.PARTIALLY_FILLED, OMSOrderState.FILLED) else None,
                avg_fill_price=event.avg_fill_price if event.avg_fill_price else None,
                fill_id=fill_id,
                commission=event.commission,
                reason=event.reason,
                ts_ns=event.ts_event_ns,
                raise_on_invalid=raise_on_invalid,
            )

    def force_sync_from_broker(
        self,
        *,
        client_order_id: str,
        target_state: OMSOrderState | str,
        broker_order_id: str | None = None,
        filled_qty: float | None = None,
        avg_fill_price: float | None = None,
        reason: str = "broker_reconciliation",
        ts_ns: int | None = None,
    ) -> OrderTransitionResult:
        """Authoritative reconciliation sync from broker Source-of-Truth."""
        target = normalize_oms_state(target_state)
        now_ns = int(ts_ns if ts_ns is not None else time.time_ns())
        with self._lock:
            order = self._orders.get(str(client_order_id))
            if order is None:
                raise KeyError(f"Unknown client_order_id: {client_order_id!r}")
            prev_state = order.state
            order.state = target
            if broker_order_id:
                order.broker_order_id = str(broker_order_id)
                self._broker_index[str(broker_order_id)] = order.client_order_id
            if filled_qty is not None:
                order.filled_qty = max(0.0, min(order.quantity, float(filled_qty)))
            if avg_fill_price is not None and float(avg_fill_price) > 0.0:
                order.avg_fill_price = float(avg_fill_price)
            order.updated_at_ns = max(order.updated_at_ns, now_ns)
            order.last_reason = reason
            res = OrderTransitionResult(
                accepted=True,
                client_order_id=order.client_order_id,
                from_state=prev_state,
                to_state=target,
                reason=reason,
                filled_qty=order.filled_qty,
                avg_fill_price=order.avg_fill_price,
                ts_ns=now_ns,
            )
            order.history.append(res)
            return res


__all__ = [
    "ALLOWED_TRANSITIONS",
    "InvalidOrderTransitionError",
    "ManagedOrder",
    "OMSOrderState",
    "OPEN_OMS_STATES",
    "OrderStateMachine",
    "OrderTransitionResult",
    "TERMINAL_OMS_STATES",
    "normalize_oms_state",
    "oms_state_to_order_status",
]
