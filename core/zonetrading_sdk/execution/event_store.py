"""Append-only SQLite WAL ExecutionEventStore with deterministic crash-recovery replay."""

from __future__ import annotations

import json
import sqlite3
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from zonetrading_sdk.execution.oms import (
    ManagedOrder,
    OMSOrderState,
    OrderStateMachine,
    normalize_oms_state,
)
from zonetrading_sdk.models import CanonicalPosition, OrderSide, OrderType, PositionSide
from zonetrading_sdk.runtime.events import OrderEvent, PositionEvent, RiskEvent


@dataclass(frozen=True)
class StoredExecutionEvent:
    """Immutable row retrieved from the append-only ``execution_events`` log."""

    seq: int
    event_type: str
    owner_id: str
    account_key: str
    strategy_id: str | None
    client_order_id: str | None
    broker_order_id: str | None
    position_id: str | None
    symbol: str | None
    status: str | None
    ts_event_ns: int
    ts_init_ns: int
    payload: dict[str, Any]
    created_at_ns: int


@dataclass
class ReplayedPosition:
    """Position state reconstructed deterministically from PositionEvent log."""

    position_id: str
    symbol: str
    side: PositionSide
    quantity: float
    entry_price: float
    current_price: float
    unrealized_pnl: float
    realized_pnl: float
    status: str
    owner_id: str = ""
    account_key: str = ""
    strategy_id: str | None = None
    stop_loss: float | None = None
    take_profit: float | None = None
    opened_at_ns: int = 0
    updated_at_ns: int = 0

    def to_canonical_position(self) -> CanonicalPosition:
        return CanonicalPosition(
            position_id=self.position_id,
            symbol=self.symbol,
            side=self.side,
            quantity=float(self.quantity),
            entry_price=float(self.entry_price),
            current_price=float(self.current_price),
            stop_loss=self.stop_loss,
            take_profit=self.take_profit,
            unrealized_pnl=float(self.unrealized_pnl),
            opened_at_ms=self.opened_at_ns // 1_000_000 if self.opened_at_ns else 0,
            extra={"strategyId": self.strategy_id} if self.strategy_id else {},
        )

    def payload(self) -> dict[str, Any]:
        return {
            "positionId": self.position_id,
            "symbol": self.symbol,
            "side": self.side,
            "quantity": float(self.quantity),
            "entryPrice": float(self.entry_price),
            "currentPrice": float(self.current_price),
            "unrealizedPnl": float(self.unrealized_pnl),
            "realizedPnl": float(self.realized_pnl),
            "status": self.status,
            "ownerId": self.owner_id,
            "accountKey": self.account_key,
            "strategyId": self.strategy_id,
            "stopLoss": self.stop_loss,
            "takeProfit": self.take_profit,
            "openedAtNs": int(self.opened_at_ns),
            "updatedAtNs": int(self.updated_at_ns),
        }


@dataclass
class ReplayedExecutionState:
    """Complete execution state reconstructed by replaying the event log."""

    oms: OrderStateMachine
    orders: dict[str, ManagedOrder]
    open_orders: dict[str, ManagedOrder]
    closed_orders: dict[str, ManagedOrder]
    positions: dict[str, ReplayedPosition]
    closed_positions: list[ReplayedPosition]
    realized_pnl_by_strategy: dict[str, float]
    total_realized_pnl: float
    last_seq: int
    events_replayed: int
    risk_events: list[dict[str, Any]] = field(default_factory=list)

    def open_orders_for_strategy(self, strategy_id: str) -> list[ManagedOrder]:
        return [o for o in self.open_orders.values() if o.strategy_id == strategy_id]

    def positions_for_strategy(self, strategy_id: str) -> list[ReplayedPosition]:
        return [p for p in self.positions.values() if p.strategy_id == strategy_id]

    def realized_pnl_for_strategy(self, strategy_id: str) -> float:
        return float(self.realized_pnl_by_strategy.get(strategy_id, 0.0))


class ExecutionEventStore:
    """Append-only SQLite WAL event store for OMS orders, positions, and risk events."""

    def __init__(self, db_path: str | Path) -> None:
        self.db_path = str(db_path)
        self._lock = threading.RLock()
        self._is_memory = self.db_path == ":memory:"
        if not self._is_memory:
            Path(self.db_path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(self.db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            try:
                self._conn.execute("PRAGMA journal_mode=WAL")
                self._conn.execute("PRAGMA synchronous=NORMAL")
            except sqlite3.DatabaseError:
                pass
            self._conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS execution_events (
                    seq INTEGER PRIMARY KEY AUTOINCREMENT,
                    event_id TEXT UNIQUE,
                    event_type TEXT NOT NULL,
                    owner_id TEXT NOT NULL,
                    account_key TEXT NOT NULL,
                    strategy_id TEXT,
                    client_order_id TEXT,
                    broker_order_id TEXT,
                    position_id TEXT,
                    symbol TEXT,
                    status TEXT,
                    ts_event_ns INTEGER NOT NULL,
                    ts_init_ns INTEGER NOT NULL,
                    payload_json TEXT NOT NULL,
                    created_at_ns INTEGER NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_exec_events_owner_seq
                    ON execution_events(owner_id, seq);
                CREATE INDEX IF NOT EXISTS idx_exec_events_owner_strategy_seq
                    ON execution_events(owner_id, strategy_id, seq);
                CREATE INDEX IF NOT EXISTS idx_exec_events_client_order
                    ON execution_events(owner_id, account_key, client_order_id, seq);
                CREATE INDEX IF NOT EXISTS idx_exec_events_position
                    ON execution_events(owner_id, account_key, position_id, seq);
                """
            )
            self._conn.commit()

    def journal_mode(self) -> str:
        with self._lock:
            row = self._conn.execute("PRAGMA journal_mode").fetchone()
            return str(row[0]).lower() if row else ""

    def close(self) -> None:
        with self._lock:
            try:
                self._conn.close()
            except Exception:
                pass

    def _insert_row(
        self,
        *,
        event_id: str | None,
        event_type: str,
        owner_id: str,
        account_key: str,
        strategy_id: str | None,
        client_order_id: str | None,
        broker_order_id: str | None,
        position_id: str | None,
        symbol: str | None,
        status: str | None,
        ts_event_ns: int,
        ts_init_ns: int,
        payload: dict[str, Any],
    ) -> int:
        now_ns = time.time_ns()
        payload_json = json.dumps(payload, sort_keys=True, allow_nan=False)
        with self._lock:
            if event_id is not None:
                existing = self._conn.execute(
                    "SELECT seq FROM execution_events WHERE event_id = ?",
                    (event_id,),
                ).fetchone()
                if existing is not None:
                    return int(existing["seq"])
            cur = self._conn.execute(
                """
                INSERT INTO execution_events(
                    event_id, event_type, owner_id, account_key, strategy_id,
                    client_order_id, broker_order_id, position_id, symbol, status,
                    ts_event_ns, ts_init_ns, payload_json, created_at_ns
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    event_id,
                    event_type,
                    str(owner_id),
                    str(account_key),
                    strategy_id,
                    client_order_id,
                    broker_order_id,
                    position_id,
                    symbol,
                    status,
                    int(ts_event_ns),
                    int(ts_init_ns),
                    payload_json,
                    int(now_ns),
                ),
            )
            self._conn.commit()
            return int(cur.lastrowid or 0)

    def append_order_event(
        self,
        event: OrderEvent,
        *,
        owner_id: str,
        account_key: str,
        strategy_id: str | None = None,
        oms_state: OMSOrderState | str | None = None,
        fill_id: str | None = None,
        price: float | None = None,
        stop_loss: float | None = None,
        take_profit: float | None = None,
        force_sync: bool = False,
        event_id: str | None = None,
    ) -> int:
        """Append an OrderEvent record to the WAL event log and return monotonic seq."""
        resolved_strategy = strategy_id if strategy_id is not None else event.strategy_id
        resolved_oms = (
            normalize_oms_state(oms_state).value
            if oms_state is not None
            else normalize_oms_state(event.status).value
        )
        payload = event.payload()
        payload["strategyId"] = resolved_strategy
        payload["omsState"] = resolved_oms
        if fill_id is not None:
            payload["fillId"] = str(fill_id)
        if price is not None:
            payload["price"] = float(price)
        if stop_loss is not None:
            payload["stopLoss"] = float(stop_loss)
        if take_profit is not None:
            payload["takeProfit"] = float(take_profit)
        if force_sync:
            payload["forceSync"] = True

        return self._insert_row(
            event_id=event_id,
            event_type="OrderEvent",
            owner_id=owner_id,
            account_key=account_key,
            strategy_id=resolved_strategy,
            client_order_id=event.client_order_id,
            broker_order_id=event.order_id or None,
            position_id=None,
            symbol=event.symbol,
            status=resolved_oms,
            ts_event_ns=event.ts_event_ns,
            ts_init_ns=event.ts_init_ns,
            payload=payload,
        )

    def append_position_event(
        self,
        event: PositionEvent,
        *,
        owner_id: str,
        account_key: str,
        strategy_id: str | None = None,
        event_id: str | None = None,
    ) -> int:
        """Append a PositionEvent record to the WAL event log and return monotonic seq."""
        resolved_strategy = strategy_id if strategy_id is not None else event.strategy_id
        payload = event.payload()
        payload["strategyId"] = resolved_strategy
        return self._insert_row(
            event_id=event_id,
            event_type="PositionEvent",
            owner_id=owner_id,
            account_key=account_key,
            strategy_id=resolved_strategy,
            client_order_id=None,
            broker_order_id=None,
            position_id=event.position_id,
            symbol=event.symbol,
            status=event.status,
            ts_event_ns=event.ts_event_ns,
            ts_init_ns=event.ts_init_ns,
            payload=payload,
        )

    def append_risk_event(
        self,
        event: RiskEvent,
        *,
        owner_id: str,
        event_id: str | None = None,
    ) -> int:
        """Append a RiskEvent record to the WAL event log and return monotonic seq."""
        return self._insert_row(
            event_id=event_id,
            event_type="RiskEvent",
            owner_id=owner_id,
            account_key=event.account_key,
            strategy_id=event.strategy_id,
            client_order_id=None,
            broker_order_id=None,
            position_id=None,
            symbol=event.symbol,
            status=event.severity,
            ts_event_ns=event.ts_event_ns,
            ts_init_ns=event.ts_init_ns,
            payload=event.payload(),
        )

    def append_event(
        self,
        event: OrderEvent | PositionEvent | RiskEvent,
        *,
        owner_id: str,
        account_key: str = "",
        **kwargs: Any,
    ) -> int:
        """Convenience dispatcher for appending OrderEvent, PositionEvent, or RiskEvent."""
        if isinstance(event, OrderEvent):
            return self.append_order_event(
                event, owner_id=owner_id, account_key=account_key, **kwargs
            )
        if isinstance(event, PositionEvent):
            return self.append_position_event(
                event, owner_id=owner_id, account_key=account_key, **kwargs
            )
        if isinstance(event, RiskEvent):
            return self.append_risk_event(event, owner_id=owner_id, **kwargs)
        raise TypeError(f"Unsupported event type: {type(event).__name__}")

    def list_events(
        self,
        *,
        owner_id: str | None = None,
        account_key: str | None = None,
        strategy_id: str | None = None,
        client_order_id: str | None = None,
        after_seq: int = 0,
        limit: int | None = None,
    ) -> list[StoredExecutionEvent]:
        """Query append-only events in strictly ascending seq order."""
        clauses = ["seq > ?"]
        params: list[Any] = [int(after_seq)]
        if owner_id is not None:
            clauses.append("owner_id = ?")
            params.append(str(owner_id))
        if account_key is not None:
            clauses.append("account_key = ?")
            params.append(str(account_key))
        if strategy_id is not None:
            clauses.append("strategy_id = ?")
            params.append(str(strategy_id))
        if client_order_id is not None:
            clauses.append("client_order_id = ?")
            params.append(str(client_order_id))

        sql = (
            "SELECT seq, event_type, owner_id, account_key, strategy_id, "
            "client_order_id, broker_order_id, position_id, symbol, status, "
            "ts_event_ns, ts_init_ns, payload_json, created_at_ns "
            f"FROM execution_events WHERE {' AND '.join(clauses)} ORDER BY seq ASC"
        )
        if limit is not None:
            sql += " LIMIT ?"
            params.append(int(limit))

        with self._lock:
            rows = self._conn.execute(sql, params).fetchall()

        return [
            StoredExecutionEvent(
                seq=int(r["seq"]),
                event_type=str(r["event_type"]),
                owner_id=str(r["owner_id"]),
                account_key=str(r["account_key"]),
                strategy_id=r["strategy_id"],
                client_order_id=r["client_order_id"],
                broker_order_id=r["broker_order_id"],
                position_id=r["position_id"],
                symbol=r["symbol"],
                status=r["status"],
                ts_event_ns=int(r["ts_event_ns"]),
                ts_init_ns=int(r["ts_init_ns"]),
                payload=json.loads(r["payload_json"]),
                created_at_ns=int(r["created_at_ns"]),
            )
            for r in rows
        ]

    def replay_state(
        self,
        *,
        owner_id: str | None = None,
        account_key: str | None = None,
        strategy_id: str | None = None,
        strict_oms: bool = False,
    ) -> ReplayedExecutionState:
        """Deterministically reconstruct orders, positions, and realized PnL from WAL."""
        events = self.list_events(
            owner_id=owner_id,
            account_key=account_key,
            strategy_id=strategy_id,
        )
        oms = OrderStateMachine(strict=strict_oms)
        open_positions: dict[str, ReplayedPosition] = {}
        closed_positions: list[ReplayedPosition] = []
        closed_position_ids: set[str] = set()
        realized_pnl_by_strategy: dict[str, float] = {}
        risk_events: list[dict[str, Any]] = []
        last_seq = 0

        for rec in events:
            last_seq = rec.seq
            p = rec.payload
            if rec.event_type == "OrderEvent":
                cid = str(p.get("clientOrderId") or rec.client_order_id or "")
                if not cid:
                    continue
                side: OrderSide = "SELL" if str(p.get("side", "BUY")).upper() == "SELL" else "BUY"
                raw_otype = str(p.get("orderType", "MARKET")).upper()
                order_type: OrderType = (
                    raw_otype if raw_otype in ("MARKET", "LIMIT", "STOP") else "MARKET"  # type: ignore[assignment]
                )
                qty = float(p.get("quantity", 0.0) or 0.0)
                if qty <= 0.0:
                    qty = max(1e-9, float(p.get("filledQty", 0.0) or 1.0))
                target_state = normalize_oms_state(
                    p.get("omsState") or rec.status or p.get("status") or "SUBMITTED"
                )
                order = oms.get_order(cid)
                if order is None:
                    oms.register_order(
                        client_order_id=cid,
                        symbol=str(p.get("symbol") or rec.symbol or ""),
                        side=side,
                        order_type=order_type,
                        quantity=qty,
                        owner_id=rec.owner_id,
                        account_key=rec.account_key,
                        strategy_id=rec.strategy_id or p.get("strategyId"),
                        broker_order_id=str(p.get("orderId") or rec.broker_order_id or "") or None,
                        price=p.get("price"),
                        stop_loss=p.get("stopLoss"),
                        take_profit=p.get("takeProfit"),
                        initial_state=OMSOrderState.INITIALIZED,
                        ts_ns=rec.ts_event_ns,
                    )
                    if target_state == OMSOrderState.INITIALIZED:
                        continue
                    if target_state != OMSOrderState.SUBMITTED:
                        oms.transition(
                            cid,
                            OMSOrderState.SUBMITTED,
                            broker_order_id=str(p.get("orderId") or rec.broker_order_id or "") or None,
                            ts_ns=rec.ts_event_ns,
                            raise_on_invalid=False,
                        )
                if p.get("forceSync"):
                    oms.force_sync_from_broker(
                        client_order_id=cid,
                        target_state=target_state,
                        broker_order_id=str(p.get("orderId") or rec.broker_order_id or "") or None,
                        filled_qty=float(p.get("filledQty", 0.0)) if "filledQty" in p else None,
                        avg_fill_price=float(p.get("avgFillPrice", 0.0)) if p.get("avgFillPrice") else None,
                        reason=str(p.get("reason") or "reconciliation"),
                        ts_ns=rec.ts_event_ns,
                    )
                else:
                    oms.transition(
                        cid,
                        target_state,
                        broker_order_id=str(p.get("orderId") or rec.broker_order_id or "") or None,
                        filled_qty=float(p.get("filledQty", 0.0))
                        if target_state in (OMSOrderState.PARTIALLY_FILLED, OMSOrderState.FILLED)
                        else None,
                        avg_fill_price=float(p.get("avgFillPrice", 0.0)) if p.get("avgFillPrice") else None,
                        fill_id=p.get("fillId"),
                        commission=float(p.get("commission", 0.0) or 0.0),
                        reason=str(p.get("reason") or ""),
                        ts_ns=rec.ts_event_ns,
                        raise_on_invalid=strict_oms,
                    )

            elif rec.event_type == "PositionEvent":
                pid = str(p.get("positionId") or rec.position_id or "")
                if not pid:
                    continue
                pos_status = str(p.get("status") or rec.status or "UPDATED").upper()
                sid = rec.strategy_id or p.get("strategyId")
                strat_key = str(sid) if sid else "__unassigned__"
                side_p: PositionSide = "SHORT" if str(p.get("side", "LONG")).upper() == "SHORT" else "LONG"
                qty_p = float(p.get("quantity", 0.0) or 0.0)
                entry_px = float(p.get("entryPrice", 0.0) or 0.0)
                cur_px = float(p.get("currentPrice", entry_px) or entry_px)
                upnl = float(p.get("unrealizedPnl", 0.0) or 0.0)
                rpnl = float(p.get("realizedPnl", 0.0) or 0.0)

                if pos_status == "CLOSED":
                    if pid in closed_position_ids and pid not in open_positions:
                        continue
                    prev = open_positions.pop(pid, None)
                    closed_rec = ReplayedPosition(
                        position_id=pid,
                        symbol=str(p.get("symbol") or (prev.symbol if prev else rec.symbol or "")),
                        side=prev.side if prev else side_p,
                        quantity=0.0,
                        entry_price=entry_px if entry_px > 0.0 else (prev.entry_price if prev else 0.0),
                        current_price=cur_px,
                        unrealized_pnl=0.0,
                        realized_pnl=(prev.realized_pnl if prev else 0.0) + rpnl,
                        status="CLOSED",
                        owner_id=rec.owner_id,
                        account_key=rec.account_key,
                        strategy_id=sid or (prev.strategy_id if prev else None),
                        stop_loss=p.get("stopLoss"),
                        take_profit=p.get("takeProfit"),
                        opened_at_ns=prev.opened_at_ns if prev else rec.ts_event_ns,
                        updated_at_ns=rec.ts_event_ns,
                    )
                    closed_positions.append(closed_rec)
                    closed_position_ids.add(pid)
                    resolved_strat_key = str(closed_rec.strategy_id) if closed_rec.strategy_id else strat_key
                    realized_pnl_by_strategy[resolved_strat_key] = (
                        realized_pnl_by_strategy.get(resolved_strat_key, 0.0) + rpnl
                    )
                else:
                    existing_pos = open_positions.get(pid)
                    if existing_pos is None:
                        open_positions[pid] = ReplayedPosition(
                            position_id=pid,
                            symbol=str(p.get("symbol") or rec.symbol or ""),
                            side=side_p,
                            quantity=qty_p,
                            entry_price=entry_px,
                            current_price=cur_px,
                            unrealized_pnl=upnl,
                            realized_pnl=rpnl,
                            status=pos_status,
                            owner_id=rec.owner_id,
                            account_key=rec.account_key,
                            strategy_id=sid,
                            stop_loss=p.get("stopLoss"),
                            take_profit=p.get("takeProfit"),
                            opened_at_ns=rec.ts_event_ns,
                            updated_at_ns=rec.ts_event_ns,
                        )
                        closed_position_ids.discard(pid)
                    else:
                        existing_pos.quantity = qty_p
                        if entry_px > 0.0:
                            existing_pos.entry_price = entry_px
                        existing_pos.current_price = cur_px
                        existing_pos.unrealized_pnl = upnl
                        existing_pos.realized_pnl += rpnl
                        existing_pos.status = pos_status
                        if sid and not existing_pos.strategy_id:
                            existing_pos.strategy_id = sid
                        if p.get("stopLoss") is not None:
                            existing_pos.stop_loss = p.get("stopLoss")
                        if p.get("takeProfit") is not None:
                            existing_pos.take_profit = p.get("takeProfit")
                        existing_pos.updated_at_ns = rec.ts_event_ns
                    if rpnl != 0.0:
                        pos_after = open_positions.get(pid)
                        resolved_strat_key = (
                            str(pos_after.strategy_id)
                            if (pos_after is not None and pos_after.strategy_id)
                            else strat_key
                        )
                        realized_pnl_by_strategy[resolved_strat_key] = (
                            realized_pnl_by_strategy.get(resolved_strat_key, 0.0) + rpnl
                        )

            elif rec.event_type == "RiskEvent":
                risk_events.append(p)

        all_orders = {o.client_order_id: o for o in oms.list_orders()}
        open_orders = {cid: o for cid, o in all_orders.items() if o.is_open}
        closed_orders = {cid: o for cid, o in all_orders.items() if o.is_terminal}
        total_rpnl = sum(realized_pnl_by_strategy.values())

        # Re-hydrate OMS in strict mode after replay so live transitions remain strictly guarded
        oms.strict = True

        return ReplayedExecutionState(
            oms=oms,
            orders=all_orders,
            open_orders=open_orders,
            closed_orders=closed_orders,
            positions=open_positions,
            closed_positions=closed_positions,
            realized_pnl_by_strategy=realized_pnl_by_strategy,
            total_realized_pnl=total_rpnl,
            last_seq=last_seq,
            events_replayed=len(events),
            risk_events=risk_events,
        )


__all__ = [
    "ExecutionEventStore",
    "ReplayedExecutionState",
    "ReplayedPosition",
    "StoredExecutionEvent",
]
