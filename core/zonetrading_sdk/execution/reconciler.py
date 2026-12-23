"""Startup & Reconnect ExecutionReconciler against Broker Source-of-Truth."""

from __future__ import annotations

import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Literal

from zonetrading_sdk.connectors.base import BrokerConnector
from zonetrading_sdk.execution.event_store import (
    ExecutionEventStore,
    ReplayedPosition,
)
from zonetrading_sdk.execution.oms import (
    ManagedOrder,
    OMSOrderState,
    OrderStateMachine,
    normalize_oms_state,
    oms_state_to_order_status,
)
from zonetrading_sdk.models import AccountSnapshot, CanonicalOrder, CanonicalPosition
from zonetrading_sdk.runtime.events import OrderEvent, PositionEvent, RiskEvent, RiskSeverity

DiscrepancyKind = Literal[
    "EXTERNAL_FILL",
    "EXTERNAL_CLOSE",
    "PHANTOM_POSITION",
    "GHOST_ORDER",
    "UNTRACKED_BROKER_ORDER",
    "UNTRACKED_BROKER_POSITION",
    "POSITION_QTY_MISMATCH",
    "ORDER_FILL_MISMATCH",
]


@dataclass(frozen=True)
class ReconciliationDiscrepancy:
    """Single detected discrepancy between local OMS/EventStore state and broker truth."""

    kind: DiscrepancyKind
    entity_type: Literal["ORDER", "POSITION"]
    entity_id: str
    symbol: str
    strategy_id: str | None
    local_value: dict[str, Any] | None
    broker_value: dict[str, Any] | None
    action_taken: str
    severity: RiskSeverity = "WARNING"

    def payload(self) -> dict[str, Any]:
        return {
            "kind": self.kind,
            "entityType": self.entity_type,
            "entityId": self.entity_id,
            "symbol": self.symbol,
            "strategyId": self.strategy_id,
            "localValue": self.local_value,
            "brokerValue": self.broker_value,
            "actionTaken": self.action_taken,
            "severity": self.severity,
        }


@dataclass(frozen=True)
class ReconciliationReport:
    """Structured report emitted after startup/reconnect reconciliation."""

    owner_id: str
    account_key: str
    as_of_ns: int
    duration_ms: float
    broker_account: AccountSnapshot
    broker_open_orders: list[CanonicalOrder]
    broker_positions: list[CanonicalPosition]
    discrepancies: list[ReconciliationDiscrepancy]
    repaired_count: int
    halt_triggered: bool
    risk_events: list[RiskEvent]
    final_open_orders_count: int
    final_positions_count: int
    metadata: dict[str, Any] = field(default_factory=dict)

    @property
    def is_clean(self) -> bool:
        return len(self.discrepancies) == 0

    @property
    def external_fills(self) -> list[ReconciliationDiscrepancy]:
        return [d for d in self.discrepancies if d.kind in ("EXTERNAL_FILL", "ORDER_FILL_MISMATCH")]

    @property
    def external_closes(self) -> list[ReconciliationDiscrepancy]:
        return [d for d in self.discrepancies if d.kind == "EXTERNAL_CLOSE"]

    @property
    def phantom_positions(self) -> list[ReconciliationDiscrepancy]:
        return [d for d in self.discrepancies if d.kind in ("PHANTOM_POSITION", "EXTERNAL_CLOSE")]

    @property
    def ghost_orders(self) -> list[ReconciliationDiscrepancy]:
        return [d for d in self.discrepancies if d.kind == "GHOST_ORDER"]

    @property
    def untracked_broker_orders(self) -> list[ReconciliationDiscrepancy]:
        return [d for d in self.discrepancies if d.kind == "UNTRACKED_BROKER_ORDER"]

    @property
    def untracked_broker_positions(self) -> list[ReconciliationDiscrepancy]:
        return [d for d in self.discrepancies if d.kind == "UNTRACKED_BROKER_POSITION"]

    def payload(self) -> dict[str, Any]:
        return {
            "ownerId": self.owner_id,
            "accountKey": self.account_key,
            "asOfNs": int(self.as_of_ns),
            "durationMs": round(float(self.duration_ms), 3),
            "isClean": self.is_clean,
            "brokerAccount": self.broker_account.payload(),
            "brokerOpenOrdersCount": len(self.broker_open_orders),
            "brokerPositionsCount": len(self.broker_positions),
            "finalOpenOrdersCount": self.final_open_orders_count,
            "finalPositionsCount": self.final_positions_count,
            "repairedCount": self.repaired_count,
            "haltTriggered": self.halt_triggered,
            "discrepancyCount": len(self.discrepancies),
            "discrepancies": [d.payload() for d in self.discrepancies],
            "riskEvents": [e.payload() for e in self.risk_events],
            "metadata": dict(self.metadata),
        }


class ExecutionReconciler:
    """Reconciles broker Source-of-Truth snapshots against local OMS & ExecutionEventStore."""

    def __init__(
        self,
        *,
        oms: OrderStateMachine | None = None,
        event_store: ExecutionEventStore | None = None,
        max_discrepancies_before_halt: int | None = None,
        emit_risk_events: bool = True,
        on_risk_event: Callable[[RiskEvent], None] | None = None,
        on_halt: Callable[[ReconciliationReport, RiskEvent], None] | None = None,
    ) -> None:
        self.oms = oms
        self.event_store = event_store
        self.max_discrepancies_before_halt = max_discrepancies_before_halt
        self.emit_risk_events = bool(emit_risk_events)
        self.on_risk_event = on_risk_event
        self.on_halt = on_halt

    def reconcile(
        self,
        connector: BrokerConnector,
        *,
        owner_id: str,
        account_key: str,
        local_positions: dict[str, ReplayedPosition] | None = None,
        oms: OrderStateMachine | None = None,
        event_store: ExecutionEventStore | None = None,
    ) -> ReconciliationReport:
        """Fetch broker snapshot and repair local OMS / EventStore state to match broker truth."""
        started = time.perf_counter()
        now_ns = time.time_ns()

        store = event_store or self.event_store
        active_oms = oms or self.oms

        # Hydrate local state from EventStore if not supplied
        replayed = None
        if store is not None:
            replayed = store.replay_state(owner_id=owner_id, account_key=account_key)
            if active_oms is None:
                active_oms = replayed.oms
            else:
                # Ensure any persisted open orders not yet in active_oms are hydrated
                for cid, persisted in replayed.open_orders.items():
                    if active_oms.get_order(cid) is None:
                        active_oms.register_order(
                            client_order_id=persisted.client_order_id,
                            symbol=persisted.symbol,
                            side=persisted.side,
                            order_type=persisted.order_type,
                            quantity=persisted.quantity,
                            owner_id=persisted.owner_id or owner_id,
                            account_key=persisted.account_key or account_key,
                            strategy_id=persisted.strategy_id,
                            broker_order_id=persisted.broker_order_id,
                            price=persisted.price,
                            stop_loss=persisted.stop_loss,
                            take_profit=persisted.take_profit,
                            initial_state=persisted.state,
                            ts_ns=persisted.updated_at_ns or now_ns,
                        )
                        if persisted.filled_qty > 0.0:
                            active_oms.force_sync_from_broker(
                                client_order_id=cid,
                                target_state=persisted.state,
                                broker_order_id=persisted.broker_order_id,
                                filled_qty=persisted.filled_qty,
                                avg_fill_price=persisted.avg_fill_price,
                                reason="hydrate_from_event_store",
                                ts_ns=persisted.updated_at_ns or now_ns,
                            )

        if active_oms is None:
            active_oms = OrderStateMachine(strict=True)

        local_pos_map: dict[str, ReplayedPosition] = {}
        if local_positions is not None:
            local_pos_map = dict(local_positions)
        elif replayed is not None:
            local_pos_map = dict(replayed.positions)

        # Fetch Broker Source-of-Truth snapshot
        broker_account = connector.get_account_snapshot()
        broker_open_orders = list(connector.get_open_orders())
        broker_positions = list(connector.get_positions())

        discrepancies: list[ReconciliationDiscrepancy] = []
        repaired_count = 0

        # ------------------------------------------------------------------
        # 1. Reconcile Orders (Ghost Orders, External Fills, Untracked Orders)
        # ------------------------------------------------------------------
        broker_orders_by_cid: dict[str, CanonicalOrder] = {}
        broker_orders_by_bid: dict[str, CanonicalOrder] = {}
        for bo in broker_open_orders:
            if bo.client_order_id:
                broker_orders_by_cid[str(bo.client_order_id)] = bo
            if bo.order_id:
                broker_orders_by_bid[str(bo.order_id)] = bo

        matched_broker_order_ids: set[str] = set()
        local_open_orders = active_oms.list_orders(
            owner_id=owner_id, account_key=account_key, open_only=True
        )
        # Only include untagged (empty owner/account_key) orders if single-tenant OMS;
        # never pull in another tenant's open orders.
        if not local_open_orders:
            local_open_orders = [
                o
                for o in active_oms.list_orders(open_only=True)
                if not o.owner_id and not o.account_key
            ]

        reconcile_order_fn = getattr(connector, "reconcile_order", None)

        for lo in local_open_orders:
            matched_bo = broker_orders_by_cid.get(lo.client_order_id)
            if matched_bo is None and lo.broker_order_id:
                matched_bo = broker_orders_by_bid.get(lo.broker_order_id)

            if matched_bo is not None:
                matched_broker_order_ids.add(str(matched_bo.order_id))
                # Check if broker reports higher filled_quantity than local OMS
                if matched_bo.filled_quantity > lo.filled_qty + 1e-9:
                    prev_local = {"filledQty": lo.filled_qty, "state": lo.state.value}
                    target_state = (
                        OMSOrderState.FILLED
                        if matched_bo.filled_quantity >= lo.quantity - 1e-9
                        else OMSOrderState.PARTIALLY_FILLED
                    )
                    active_oms.force_sync_from_broker(
                        client_order_id=lo.client_order_id,
                        target_state=target_state,
                        broker_order_id=matched_bo.order_id,
                        filled_qty=matched_bo.filled_quantity,
                        avg_fill_price=matched_bo.price or lo.avg_fill_price,
                        reason="reconciliation:order_fill_sync",
                        ts_ns=now_ns,
                    )
                    if store is not None:
                        store.append_order_event(
                            OrderEvent(
                                order_id=matched_bo.order_id,
                                client_order_id=lo.client_order_id,
                                symbol=lo.symbol,
                                side=lo.side,
                                order_type=lo.order_type,
                                status=oms_state_to_order_status(target_state),
                                quantity=lo.quantity,
                                filled_qty=matched_bo.filled_quantity,
                                avg_fill_price=float(matched_bo.price or lo.avg_fill_price or 0.0),
                                ts_event_ns=now_ns,
                                ts_init_ns=now_ns,
                                strategy_id=lo.strategy_id,
                                reason="reconciliation:order_fill_sync",
                            ),
                            owner_id=owner_id,
                            account_key=account_key,
                            oms_state=target_state,
                            force_sync=True,
                        )
                    discrepancies.append(
                        ReconciliationDiscrepancy(
                            kind="ORDER_FILL_MISMATCH",
                            entity_type="ORDER",
                            entity_id=lo.client_order_id,
                            symbol=lo.symbol,
                            strategy_id=lo.strategy_id,
                            local_value=prev_local,
                            broker_value={"filledQty": matched_bo.filled_quantity, "status": matched_bo.status},
                            action_taken=f"synced_filled_qty_to_{matched_bo.filled_quantity}",
                            severity="WARNING",
                        )
                    )
                    repaired_count += 1
            else:
                # Local thinks order is open, but broker does NOT list it in open orders.
                receipt = None
                if callable(reconcile_order_fn):
                    try:
                        receipt = reconcile_order_fn(lo.client_order_id, lo.symbol)
                    except Exception:
                        receipt = None

                if receipt is not None and normalize_oms_state(receipt.status) == OMSOrderState.FILLED:
                    prev_local = {"state": lo.state.value, "filledQty": lo.filled_qty}
                    active_oms.force_sync_from_broker(
                        client_order_id=lo.client_order_id,
                        target_state=OMSOrderState.FILLED,
                        broker_order_id=receipt.broker_order_id or lo.broker_order_id,
                        filled_qty=receipt.filled_qty or lo.quantity,
                        avg_fill_price=receipt.avg_fill_price,
                        reason="reconciliation:external_fill",
                        ts_ns=now_ns,
                    )
                    if store is not None:
                        store.append_order_event(
                            OrderEvent(
                                order_id=receipt.broker_order_id or lo.broker_order_id or lo.client_order_id,
                                client_order_id=lo.client_order_id,
                                symbol=lo.symbol,
                                side=lo.side,
                                order_type=lo.order_type,
                                status="FILLED",
                                quantity=lo.quantity,
                                filled_qty=receipt.filled_qty or lo.quantity,
                                avg_fill_price=receipt.avg_fill_price,
                                ts_event_ns=now_ns,
                                ts_init_ns=now_ns,
                                strategy_id=lo.strategy_id,
                                commission=receipt.commission,
                                reason="reconciliation:external_fill",
                            ),
                            owner_id=owner_id,
                            account_key=account_key,
                            oms_state=OMSOrderState.FILLED,
                            force_sync=True,
                        )
                    discrepancies.append(
                        ReconciliationDiscrepancy(
                            kind="EXTERNAL_FILL",
                            entity_type="ORDER",
                            entity_id=lo.client_order_id,
                            symbol=lo.symbol,
                            strategy_id=lo.strategy_id,
                            local_value=prev_local,
                            broker_value=receipt.payload(),
                            action_taken="marked_order_filled_from_broker_receipt",
                            severity="WARNING",
                        )
                    )
                    repaired_count += 1
                else:
                    # Ghost order: local open order no longer exists on broker
                    prev_local = {"state": lo.state.value, "brokerOrderId": lo.broker_order_id}
                    target_state = (
                        normalize_oms_state(receipt.status)
                        if receipt is not None
                        else OMSOrderState.CANCELED
                    )
                    if target_state not in (
                        OMSOrderState.CANCELED,
                        OMSOrderState.REJECTED,
                        OMSOrderState.EXPIRED,
                    ):
                        target_state = OMSOrderState.CANCELED
                    active_oms.force_sync_from_broker(
                        client_order_id=lo.client_order_id,
                        target_state=target_state,
                        broker_order_id=lo.broker_order_id,
                        reason="reconciliation:ghost_order",
                        ts_ns=now_ns,
                    )
                    if store is not None:
                        store.append_order_event(
                            OrderEvent(
                                order_id=lo.broker_order_id or lo.client_order_id,
                                client_order_id=lo.client_order_id,
                                symbol=lo.symbol,
                                side=lo.side,
                                order_type=lo.order_type,
                                status=oms_state_to_order_status(target_state),
                                quantity=lo.quantity,
                                filled_qty=lo.filled_qty,
                                avg_fill_price=lo.avg_fill_price,
                                ts_event_ns=now_ns,
                                ts_init_ns=now_ns,
                                strategy_id=lo.strategy_id,
                                reason="reconciliation:ghost_order",
                            ),
                            owner_id=owner_id,
                            account_key=account_key,
                            oms_state=target_state,
                            force_sync=True,
                        )
                    discrepancies.append(
                        ReconciliationDiscrepancy(
                            kind="GHOST_ORDER",
                            entity_type="ORDER",
                            entity_id=lo.client_order_id,
                            symbol=lo.symbol,
                            strategy_id=lo.strategy_id,
                            local_value=prev_local,
                            broker_value=None,
                            action_taken=f"closed_ghost_order_as_{target_state.value}",
                            severity="WARNING",
                        )
                    )
                    repaired_count += 1

        # Adopt untracked broker open orders without creating duplicates
        for bo in broker_open_orders:
            if str(bo.order_id) in matched_broker_order_ids:
                continue
            cid = str(bo.client_order_id or f"broker:{bo.order_id}")
            existing = active_oms.get_order(cid) or active_oms.get_by_broker_order_id(bo.order_id)
            if existing is not None and existing.is_open:
                continue
            target_state = normalize_oms_state(bo.status)
            if target_state == OMSOrderState.INITIALIZED:
                target_state = OMSOrderState.ACCEPTED
            if existing is None:
                active_oms.register_order(
                    client_order_id=cid,
                    symbol=bo.symbol,
                    side=bo.side,
                    order_type=bo.order_type,
                    quantity=bo.quantity,
                    owner_id=owner_id,
                    account_key=account_key,
                    broker_order_id=bo.order_id,
                    price=bo.price,
                    stop_loss=bo.stop_loss,
                    take_profit=bo.take_profit,
                    initial_state=target_state,
                    ts_ns=now_ns,
                )
            else:
                active_oms.force_sync_from_broker(
                    client_order_id=existing.client_order_id,
                    target_state=target_state,
                    broker_order_id=bo.order_id,
                    filled_qty=bo.filled_quantity,
                    avg_fill_price=bo.price,
                    reason="reconciliation:adopt_broker_order",
                    ts_ns=now_ns,
                )
            if bo.filled_quantity > 0.0:
                active_oms.force_sync_from_broker(
                    client_order_id=cid if existing is None else existing.client_order_id,
                    target_state=target_state,
                    broker_order_id=bo.order_id,
                    filled_qty=bo.filled_quantity,
                    avg_fill_price=bo.price,
                    reason="reconciliation:adopt_broker_order",
                    ts_ns=now_ns,
                )
            if store is not None:
                store.append_order_event(
                    OrderEvent(
                        order_id=bo.order_id,
                        client_order_id=cid if existing is None else existing.client_order_id,
                        symbol=bo.symbol,
                        side=bo.side,
                        order_type=bo.order_type,
                        status=bo.status,
                        quantity=bo.quantity,
                        filled_qty=bo.filled_quantity,
                        avg_fill_price=float(bo.price or 0.0),
                        ts_event_ns=now_ns,
                        ts_init_ns=now_ns,
                        reason="reconciliation:adopt_broker_order",
                    ),
                    owner_id=owner_id,
                    account_key=account_key,
                    oms_state=target_state,
                    price=bo.price,
                    stop_loss=bo.stop_loss,
                    take_profit=bo.take_profit,
                    force_sync=True,
                )
            discrepancies.append(
                ReconciliationDiscrepancy(
                    kind="UNTRACKED_BROKER_ORDER",
                    entity_type="ORDER",
                    entity_id=cid,
                    symbol=bo.symbol,
                    strategy_id=None,
                    local_value=None,
                    broker_value=bo.payload(),
                    action_taken="adopted_broker_open_order",
                    severity="WARNING",
                )
            )
            repaired_count += 1

        # ------------------------------------------------------------------
        # 2. Reconcile Positions (External Closes, Phantom Positions, Qty Mismatch, Untracked)
        # ------------------------------------------------------------------
        broker_pos_by_id: dict[str, CanonicalPosition] = {
            str(p.position_id): p for p in broker_positions
        }

        # 2a. Local positions missing on broker -> External Close / Phantom Position
        for pid, lpos in list(local_pos_map.items()):
            if pid not in broker_pos_by_id:
                kind: DiscrepancyKind = (
                    "EXTERNAL_CLOSE" if lpos.strategy_id else "PHANTOM_POSITION"
                )
                local_pos_map.pop(pid, None)
                if store is not None:
                    store.append_position_event(
                        PositionEvent(
                            position_id=pid,
                            symbol=lpos.symbol,
                            side=lpos.side,
                            quantity=0.0,
                            entry_price=lpos.entry_price,
                            current_price=lpos.current_price,
                            unrealized_pnl=0.0,
                            realized_pnl=lpos.unrealized_pnl,
                            status="CLOSED",
                            ts_event_ns=now_ns,
                            ts_init_ns=now_ns,
                            strategy_id=lpos.strategy_id,
                            stop_loss=lpos.stop_loss,
                            take_profit=lpos.take_profit,
                        ),
                        owner_id=owner_id,
                        account_key=account_key,
                        strategy_id=lpos.strategy_id,
                    )
                discrepancies.append(
                    ReconciliationDiscrepancy(
                        kind=kind,
                        entity_type="POSITION",
                        entity_id=pid,
                        symbol=lpos.symbol,
                        strategy_id=lpos.strategy_id,
                        local_value=lpos.payload(),
                        broker_value=None,
                        action_taken="closed_phantom_or_externally_closed_position",
                        severity="CRITICAL",
                    )
                )
                repaired_count += 1

        # 2b. Broker positions missing locally or mismatched in quantity/side
        for pid, bpos in broker_pos_by_id.items():
            lpos = local_pos_map.get(pid)
            b_strategy = (
                str(bpos.extra.get("strategyId"))
                if isinstance(bpos.extra, dict) and bpos.extra.get("strategyId")
                else None
            )
            if lpos is None:
                local_pos_map[pid] = ReplayedPosition(
                    position_id=pid,
                    symbol=bpos.symbol,
                    side=bpos.side,
                    quantity=bpos.quantity,
                    entry_price=bpos.entry_price,
                    current_price=bpos.current_price,
                    unrealized_pnl=bpos.unrealized_pnl,
                    realized_pnl=0.0,
                    status="OPENED",
                    owner_id=owner_id,
                    account_key=account_key,
                    strategy_id=b_strategy,
                    stop_loss=bpos.stop_loss,
                    take_profit=bpos.take_profit,
                    opened_at_ns=now_ns,
                    updated_at_ns=now_ns,
                )
                if store is not None:
                    store.append_position_event(
                        PositionEvent(
                            position_id=pid,
                            symbol=bpos.symbol,
                            side=bpos.side,
                            quantity=bpos.quantity,
                            entry_price=bpos.entry_price,
                            current_price=bpos.current_price,
                            unrealized_pnl=bpos.unrealized_pnl,
                            realized_pnl=0.0,
                            status="OPENED",
                            ts_event_ns=now_ns,
                            ts_init_ns=now_ns,
                            strategy_id=b_strategy,
                            stop_loss=bpos.stop_loss,
                            take_profit=bpos.take_profit,
                        ),
                        owner_id=owner_id,
                        account_key=account_key,
                        strategy_id=b_strategy,
                    )
                discrepancies.append(
                    ReconciliationDiscrepancy(
                        kind="UNTRACKED_BROKER_POSITION",
                        entity_type="POSITION",
                        entity_id=pid,
                        symbol=bpos.symbol,
                        strategy_id=b_strategy,
                        local_value=None,
                        broker_value=bpos.payload(),
                        action_taken="adopted_broker_position",
                        severity="WARNING",
                    )
                )
                repaired_count += 1
            elif (
                abs(float(lpos.quantity) - float(bpos.quantity)) > 1e-8
                or lpos.side != bpos.side
            ):
                prev_snapshot = lpos.payload()
                lpos.quantity = float(bpos.quantity)
                lpos.side = bpos.side
                lpos.entry_price = float(bpos.entry_price)
                lpos.current_price = float(bpos.current_price)
                lpos.unrealized_pnl = float(bpos.unrealized_pnl)
                lpos.stop_loss = bpos.stop_loss
                lpos.take_profit = bpos.take_profit
                lpos.updated_at_ns = now_ns
                if store is not None:
                    store.append_position_event(
                        PositionEvent(
                            position_id=pid,
                            symbol=bpos.symbol,
                            side=bpos.side,
                            quantity=bpos.quantity,
                            entry_price=bpos.entry_price,
                            current_price=bpos.current_price,
                            unrealized_pnl=bpos.unrealized_pnl,
                            realized_pnl=0.0,
                            status="UPDATED",
                            ts_event_ns=now_ns,
                            ts_init_ns=now_ns,
                            strategy_id=lpos.strategy_id or b_strategy,
                            stop_loss=bpos.stop_loss,
                            take_profit=bpos.take_profit,
                        ),
                        owner_id=owner_id,
                        account_key=account_key,
                        strategy_id=lpos.strategy_id or b_strategy,
                    )
                discrepancies.append(
                    ReconciliationDiscrepancy(
                        kind="POSITION_QTY_MISMATCH",
                        entity_type="POSITION",
                        entity_id=pid,
                        symbol=bpos.symbol,
                        strategy_id=lpos.strategy_id or b_strategy,
                        local_value=prev_snapshot,
                        broker_value=bpos.payload(),
                        action_taken=f"synced_position_qty_to_{bpos.quantity}",
                        severity="WARNING",
                    )
                )
                repaired_count += 1

        # ------------------------------------------------------------------
        # 3. Emit RiskEvents & Optional Halt Callback
        # ------------------------------------------------------------------
        risk_events: list[RiskEvent] = []
        halt_triggered = (
            self.max_discrepancies_before_halt is not None
            and len(discrepancies) >= int(self.max_discrepancies_before_halt)
            and len(discrepancies) > 0
        )

        if discrepancies and self.emit_risk_events:
            severity: RiskSeverity = (
                "CRITICAL"
                if halt_triggered or any(d.severity == "CRITICAL" for d in discrepancies)
                else "WARNING"
            )
            ev = RiskEvent(
                account_key=account_key,
                event_type=(
                    "RECONCILIATION_HALT"
                    if halt_triggered
                    else "RECONCILIATION_DISCREPANCY"
                ),
                severity=severity,
                message=(
                    f"Broker reconciliation detected {len(discrepancies)} discrepancy(ies) "
                    f"on '{account_key}' (repaired={repaired_count}, halt={halt_triggered})."
                ),
                ts_event_ns=now_ns,
                ts_init_ns=now_ns,
                details={
                    "discrepancyCount": len(discrepancies),
                    "repairedCount": repaired_count,
                    "haltTriggered": halt_triggered,
                    "kinds": [d.kind for d in discrepancies],
                },
            )
            risk_events.append(ev)
            if store is not None:
                store.append_risk_event(ev, owner_id=owner_id)
            if self.on_risk_event is not None:
                self.on_risk_event(ev)

        final_open_orders = active_oms.list_orders(
            owner_id=owner_id, account_key=account_key, open_only=True
        )
        if not final_open_orders and not broker_open_orders:
            final_open_orders_count = 0
        else:
            final_open_orders_count = len(final_open_orders) or len(
                [
                    o
                    for o in active_oms.list_orders(open_only=True)
                    if not o.owner_id and not o.account_key
                ]
            )

        duration_ms = (time.perf_counter() - started) * 1000.0
        report = ReconciliationReport(
            owner_id=owner_id,
            account_key=account_key,
            as_of_ns=now_ns,
            duration_ms=duration_ms,
            broker_account=broker_account,
            broker_open_orders=broker_open_orders,
            broker_positions=broker_positions,
            discrepancies=discrepancies,
            repaired_count=repaired_count,
            halt_triggered=halt_triggered,
            risk_events=risk_events,
            final_open_orders_count=final_open_orders_count,
            final_positions_count=len(local_pos_map),
            metadata={"brokerBalance": broker_account.balance, "brokerEquity": broker_account.equity},
        )

        if halt_triggered and self.on_halt is not None and risk_events:
            self.on_halt(report, risk_events[-1])

        return report


def classify_close_reason(
    orig_type: str,
    exec_type: str = "",
    reduce_only: bool = False,
) -> str:
    """Classify a broker close/fill event into a canonical close reason."""
    upper = str(orig_type or "").upper()
    if "STOP" in upper:
        return "SL_HIT"
    if "TAKE_PROFIT" in upper:
        return "TP_HIT"
    if reduce_only:
        return "REDUCE_ONLY_FILL"
    if str(exec_type or "").upper() == "LIQUIDATION":
        return "LIQUIDATION"
    return "EXTERNAL_CLOSE"


_BROKER_ORDER_STATUS_MAP: dict[str, str] = {
    "NEW": "OPEN",
    "PARTIALLY_FILLED": "PARTIAL",
    "FILLED": "FILLED",
    "CANCELED": "CANCELLED",
    "CANCELLED": "CANCELLED",
    "PENDING_CANCEL": "OPEN",
    "REJECTED": "REJECTED",
    "EXPIRED": "REJECTED",
    "EXPIRED_IN_MATCH": "REJECTED",
}


def normalize_broker_order_status(raw_status: str, default: str = "OPEN") -> str:
    """Map venue-specific raw order statuses (e.g. Binance) to canonical ``OrderStatus``."""
    return _BROKER_ORDER_STATUS_MAP.get(str(raw_status or "").upper(), default)


__all__ = [
    "DiscrepancyKind",
    "ExecutionReconciler",
    "ReconciliationDiscrepancy",
    "ReconciliationReport",
    "classify_close_reason",
    "normalize_broker_order_status",
]
