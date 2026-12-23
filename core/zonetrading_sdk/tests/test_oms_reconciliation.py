"""Unit & integration tests for Issue #44: Strict OMS, WAL EventStore & Broker Reconciler."""

from __future__ import annotations

import os
import tempfile
import time
import unittest
from pathlib import Path
from typing import Any
from unittest.mock import patch

from BE import runtime_config
from zonetrading_sdk.capabilities import PAPER_CAPABILITIES
from zonetrading_sdk.execution.event_store import ExecutionEventStore
from zonetrading_sdk.execution.oms import (
    InvalidOrderTransitionError,
    OMSOrderState,
    OrderStateMachine,
)
from zonetrading_sdk.execution.reconciler import ExecutionReconciler, ReconciliationReport
from zonetrading_sdk.execution.registry import ConnectorRegistry
from zonetrading_sdk.execution.router import ExecutionRouter
from zonetrading_sdk.models import (
    AccountSnapshot,
    CanonicalOrder,
    CanonicalPosition,
    ExecutionReceipt,
    OrderModifyRequest,
    OrderRequest,
    SymbolSpec,
)
from zonetrading_sdk.runtime.events import OrderEvent, PositionEvent, RiskEvent


class _ReconcileFakeConnector:
    """In-memory BrokerConnector whose open orders & positions can be mutated externally."""

    def __init__(
        self,
        *,
        provider_id: str = "fake",
        account_id: str = "acc44",
        trade_mode: str = "PAPER",
        balance: float = 50000.0,
    ) -> None:
        self.provider_id = provider_id
        self.account_id = account_id
        self.label = f"Fake {provider_id}:{account_id}"
        self._trade_mode = trade_mode
        self.balance = balance
        self.open_orders: list[CanonicalOrder] = []
        self.positions: list[CanonicalPosition] = []
        self.reconcile_receipts: dict[str, ExecutionReceipt] = {}
        self.reject_next: bool = False
        self._seq = 100
        self._spec = SymbolSpec(
            symbol="XAUUSD",
            min_qty=0.01,
            qty_step=0.01,
            max_qty=100.0,
            tick_size=0.01,
            contract_size=100.0,
            stops_level=0.0,
        )

    def capabilities(self):
        return PAPER_CAPABILITIES

    def connect(self) -> None:
        return None

    def disconnect(self) -> None:
        return None

    def health(self) -> dict[str, Any]:
        return {"ok": True, "status": "connected"}

    def get_account_snapshot(self) -> AccountSnapshot:
        upnl = sum(p.unrealized_pnl for p in self.positions)
        return AccountSnapshot(
            provider_id=self.provider_id,
            account_id=self.account_id,
            trade_mode=self._trade_mode,  # type: ignore[arg-type]
            currency="USD",
            balance=self.balance,
            equity=self.balance + upnl,
            margin=0.0,
            free_margin=self.balance + upnl,
            unrealized_pnl=upnl,
            leverage=100,
            trading_allowed=True,
            as_of_ms=int(time.time() * 1000),
        )

    def get_positions(self) -> list[CanonicalPosition]:
        return list(self.positions)

    def get_open_orders(self) -> list[CanonicalOrder]:
        return list(self.open_orders)

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        return self._spec

    def place_order(self, req: OrderRequest) -> ExecutionReceipt:
        if self.reject_next:
            self.reject_next = False
            from zonetrading_sdk.errors import InsufficientMarginError

            raise InsufficientMarginError("Simulated insufficient margin")
        self._seq += 1
        oid = f"BRK-{self._seq}"
        now_ms = int(time.time() * 1000)
        if req.order_type == "MARKET":
            px = req.price or 2650.0
            self.positions.append(
                CanonicalPosition(
                    position_id=f"POS-{self._seq}",
                    symbol=req.symbol,
                    side="LONG" if req.side == "BUY" else "SHORT",
                    quantity=req.quantity,
                    entry_price=px,
                    current_price=px,
                    stop_loss=req.stop_loss,
                    take_profit=req.take_profit,
                    unrealized_pnl=0.0,
                    opened_at_ms=now_ms,
                    extra={"strategyId": req.strategy_id} if req.strategy_id else {},
                )
            )
            return ExecutionReceipt(
                client_order_id=req.client_order_id,
                broker_order_id=oid,
                status="FILLED",
                filled_qty=req.quantity,
                avg_fill_price=px,
                commission=1.25,
                retcode=10009,
                message="filled",
                latency_ms=2,
            )
        self.open_orders.append(
            CanonicalOrder(
                order_id=oid,
                client_order_id=req.client_order_id,
                symbol=req.symbol,
                side=req.side,
                order_type=req.order_type,
                quantity=req.quantity,
                filled_quantity=0.0,
                price=req.price,
                stop_loss=req.stop_loss,
                take_profit=req.take_profit,
                status="OPEN",
                created_at_ms=now_ms,
                updated_at_ms=now_ms,
            )
        )
        return ExecutionReceipt(
            client_order_id=req.client_order_id,
            broker_order_id=oid,
            status="OPEN",
            filled_qty=0.0,
            avg_fill_price=0.0,
            retcode=10008,
            message="accepted",
            latency_ms=2,
        )

    def modify_order(self, order_id: str, mod: OrderModifyRequest) -> ExecutionReceipt:
        return ExecutionReceipt(
            client_order_id=f"mod-{order_id}",
            broker_order_id=order_id,
            status="OPEN",
            filled_qty=0.0,
            avg_fill_price=0.0,
            retcode=10009,
            message="modified",
        )

    def cancel_order(self, order_id: str) -> ExecutionReceipt:
        self.open_orders = [o for o in self.open_orders if o.order_id != order_id]
        return ExecutionReceipt(
            client_order_id=f"can-{order_id}",
            broker_order_id=order_id,
            status="CANCELLED",
            filled_qty=0.0,
            avg_fill_price=0.0,
            retcode=10009,
            message="cancelled",
        )

    def close_position(
        self, position_id: str, quantity: float | None = None
    ) -> ExecutionReceipt:
        self.positions = [p for p in self.positions if p.position_id != position_id]
        return ExecutionReceipt(
            client_order_id=f"cls-{position_id}",
            broker_order_id=position_id,
            status="FILLED",
            filled_qty=quantity or 1.0,
            avg_fill_price=2660.0,
            retcode=10009,
            message="closed",
        )

    def reconcile_order(
        self, client_order_id: str, symbol: str | None = None
    ) -> ExecutionReceipt | None:
        return self.reconcile_receipts.get(client_order_id)


class TestOrderStateMachine(unittest.TestCase):
    """Verify strict OMS state transitions, out-of-order blocking & fill deduplication."""

    def test_canonical_lifecycle_and_weighted_fills(self) -> None:
        oms = OrderStateMachine(strict=True)
        order = oms.register_order(
            client_order_id="ord-1",
            symbol="BTCUSDT",
            side="BUY",
            order_type="LIMIT",
            quantity=1.0,
            price=60000.0,
            strategy_id="strat_trend",
        )
        self.assertEqual(order.state, OMSOrderState.INITIALIZED)
        self.assertTrue(order.is_open)

        oms.transition("ord-1", OMSOrderState.SUBMITTED)
        oms.transition("ord-1", OMSOrderState.ACCEPTED, broker_order_id="EX-1")
        oms.transition("ord-1", OMSOrderState.PENDING_UPDATE)
        oms.transition("ord-1", OMSOrderState.ACCEPTED)

        r1 = oms.apply_fill(
            "ord-1", fill_id="fill-1", fill_qty=0.4, fill_price=60000.0, commission=2.0
        )
        self.assertTrue(r1.accepted)
        self.assertEqual(order.state, OMSOrderState.PARTIALLY_FILLED)
        self.assertAlmostEqual(order.filled_qty, 0.4)
        self.assertAlmostEqual(order.avg_fill_price, 60000.0)

        r2 = oms.apply_fill(
            "ord-1", fill_id="fill-2", fill_qty=0.6, fill_price=60100.0, commission=3.0
        )
        self.assertTrue(r2.accepted)
        self.assertEqual(order.state, OMSOrderState.FILLED)
        self.assertTrue(order.is_terminal)
        self.assertAlmostEqual(order.filled_qty, 1.0)
        self.assertAlmostEqual(order.avg_fill_price, 60060.0)
        self.assertAlmostEqual(order.commission, 5.0)
        self.assertEqual(oms.get_by_broker_order_id("EX-1"), order)
        self.assertEqual(order.to_canonical_order().status, "FILLED")

    def test_100pct_out_of_order_and_duplicate_fills_blocked(self) -> None:
        oms = OrderStateMachine(strict=True)
        order = oms.register_order(
            client_order_id="ord-strict",
            symbol="XAUUSD",
            side="BUY",
            order_type="LIMIT",
            quantity=10.0,
            price=2650.0,
        )
        oms.transition("ord-strict", OMSOrderState.SUBMITTED)
        oms.transition("ord-strict", OMSOrderState.ACCEPTED)
        oms.apply_fill("ord-strict", fill_id="f1", fill_qty=4.0, fill_price=2650.0)

        # Duplicate fill_id blocked (strict raises; non-strict returns rejected without corrupting state)
        with self.assertRaises(InvalidOrderTransitionError) as ctx:
            oms.apply_fill("ord-strict", fill_id="f1", fill_qty=4.0, fill_price=2650.0)
        self.assertTrue(ctx.exception.is_duplicate)
        self.assertAlmostEqual(order.filled_qty, 4.0)

        # Duplicate cumulative filled_qty blocked
        res_dup_cum = oms.apply_fill(
            "ord-strict",
            cumulative_filled_qty=4.0,
            fill_price=2650.0,
            raise_on_invalid=False,
        )
        self.assertFalse(res_dup_cum.accepted)
        self.assertTrue(res_dup_cum.is_duplicate)
        self.assertAlmostEqual(order.filled_qty, 4.0)

        # Regressive out-of-order cumulative filled_qty blocked
        res_reg = oms.apply_fill(
            "ord-strict",
            cumulative_filled_qty=2.0,
            fill_price=2650.0,
            raise_on_invalid=False,
        )
        self.assertFalse(res_reg.accepted)
        self.assertAlmostEqual(order.filled_qty, 4.0)

        # Overfill blocked
        with self.assertRaises(InvalidOrderTransitionError):
            oms.apply_fill("ord-strict", fill_id="f-over", fill_qty=7.0, fill_price=2651.0)
        self.assertAlmostEqual(order.filled_qty, 4.0)

        # Complete fill -> FILLED
        oms.apply_fill("ord-strict", fill_id="f2", fill_qty=6.0, fill_price=2652.0)
        self.assertEqual(order.state, OMSOrderState.FILLED)

        # 100% of illegal post-FILLED transitions blocked (including OPEN/ACCEPTED/CANCELED/FILLED)
        illegal_targets = [
            OMSOrderState.INITIALIZED,
            OMSOrderState.SUBMITTED,
            OMSOrderState.ACCEPTED,
            "OPEN",
            OMSOrderState.PARTIALLY_FILLED,
            OMSOrderState.FILLED,
            OMSOrderState.PENDING_CANCEL,
            OMSOrderState.CANCELED,
            OMSOrderState.PENDING_UPDATE,
            OMSOrderState.REJECTED,
            OMSOrderState.EXPIRED,
        ]
        blocked = 0
        for target in illegal_targets:
            with self.assertRaises(InvalidOrderTransitionError):
                oms.transition("ord-strict", target)
            res = oms.transition("ord-strict", target, raise_on_invalid=False)
            self.assertFalse(res.accepted)
            blocked += 1
        self.assertEqual(blocked, len(illegal_targets))
        self.assertEqual(order.state, OMSOrderState.FILLED)
        self.assertAlmostEqual(order.filled_qty, 10.0)

    def test_cancel_and_post_cancel_transitions_blocked(self) -> None:
        oms = OrderStateMachine(strict=True)
        order = oms.register_order(
            client_order_id="ord-can",
            symbol="EURUSD",
            side="SELL",
            order_type="LIMIT",
            quantity=1.0,
            price=1.0900,
        )
        oms.transition("ord-can", OMSOrderState.SUBMITTED)
        oms.transition("ord-can", OMSOrderState.ACCEPTED)
        oms.transition("ord-can", OMSOrderState.PENDING_CANCEL)
        oms.transition("ord-can", OMSOrderState.CANCELED)
        self.assertEqual(order.state, OMSOrderState.CANCELED)
        self.assertTrue(order.is_terminal)

        for illegal in ("OPEN", OMSOrderState.ACCEPTED, OMSOrderState.FILLED, OMSOrderState.PARTIALLY_FILLED):
            with self.assertRaises(InvalidOrderTransitionError):
                oms.transition("ord-can", illegal)
        self.assertEqual(order.state, OMSOrderState.CANCELED)


class TestExecutionEventStoreAndRecovery(unittest.TestCase):
    """Verify SQLite WAL event persistence and deterministic crash/restart replay."""

    def test_wal_mode_and_multi_strategy_crash_recovery_benchmark(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            db_path = Path(tmpdir) / "exec_events.sqlite3"
            store = ExecutionEventStore(db_path)
            self.assertEqual(store.journal_mode(), "wal")

            base_ns = 1_700_000_000_000_000_000
            seqs: list[int] = []

            # Strategy A: 1 open limit order, 1 filled order, 1 open position, 2 closed positions (+350.50 PnL)
            seqs.append(
                store.append_order_event(
                    OrderEvent(
                        order_id="B-A1",
                        client_order_id="cid-a-open",
                        symbol="XAUUSD",
                        side="BUY",
                        order_type="LIMIT",
                        status="OPEN",
                        quantity=2.0,
                        filled_qty=0.0,
                        avg_fill_price=0.0,
                        ts_event_ns=base_ns + 1,
                        ts_init_ns=base_ns + 1,
                        strategy_id="strat_alpha",
                    ),
                    owner_id="owner-1",
                    account_key="paper:acc1",
                    oms_state=OMSOrderState.ACCEPTED,
                    price=2640.0,
                )
            )
            seqs.append(
                store.append_position_event(
                    PositionEvent(
                        position_id="pos-a-open",
                        symbol="XAUUSD",
                        side="LONG",
                        quantity=1.5,
                        entry_price=2650.0,
                        current_price=2655.0,
                        unrealized_pnl=750.0,
                        realized_pnl=0.0,
                        status="OPENED",
                        ts_event_ns=base_ns + 2,
                        ts_init_ns=base_ns + 2,
                        strategy_id="strat_alpha",
                    ),
                    owner_id="owner-1",
                    account_key="paper:acc1",
                )
            )
            for idx, pnl in enumerate((200.0, 150.50), start=1):
                pid = f"pos-a-closed-{idx}"
                seqs.append(
                    store.append_position_event(
                        PositionEvent(
                            position_id=pid,
                            symbol="XAUUSD",
                            side="LONG",
                            quantity=1.0,
                            entry_price=2600.0,
                            current_price=2600.0,
                            unrealized_pnl=0.0,
                            realized_pnl=0.0,
                            status="OPENED",
                            ts_event_ns=base_ns + 10 + idx,
                            ts_init_ns=base_ns + 10 + idx,
                            strategy_id="strat_alpha",
                        ),
                        owner_id="owner-1",
                        account_key="paper:acc1",
                    )
                )
                seqs.append(
                    store.append_position_event(
                        PositionEvent(
                            position_id=pid,
                            symbol="XAUUSD",
                            side="LONG",
                            quantity=0.0,
                            entry_price=2600.0,
                            current_price=2602.0,
                            unrealized_pnl=0.0,
                            realized_pnl=pnl,
                            status="CLOSED",
                            ts_event_ns=base_ns + 20 + idx,
                            ts_init_ns=base_ns + 20 + idx,
                            strategy_id="strat_alpha",
                        ),
                        owner_id="owner-1",
                        account_key="paper:acc1",
                    )
                )

            # Strategy B: 200 historical filled orders + 1 open order + closed position (-42.25 PnL)
            for i in range(200):
                cid = f"cid-b-hist-{i}"
                store.append_order_event(
                    OrderEvent(
                        order_id=f"B-BH-{i}",
                        client_order_id=cid,
                        symbol="BTCUSDT",
                        side="BUY",
                        order_type="MARKET",
                        status="FILLED",
                        quantity=0.1,
                        filled_qty=0.1,
                        avg_fill_price=60000.0 + i,
                        ts_event_ns=base_ns + 100 + i,
                        ts_init_ns=base_ns + 100 + i,
                        strategy_id="strat_beta",
                    ),
                    owner_id="owner-1",
                    account_key="paper:acc1",
                    oms_state=OMSOrderState.FILLED,
                )
            store.append_order_event(
                OrderEvent(
                    order_id="B-B-OPEN",
                    client_order_id="cid-b-open",
                    symbol="BTCUSDT",
                    side="SELL",
                    order_type="LIMIT",
                    status="OPEN",
                    quantity=0.5,
                    filled_qty=0.0,
                    avg_fill_price=0.0,
                    ts_event_ns=base_ns + 500,
                    ts_init_ns=base_ns + 500,
                    strategy_id="strat_beta",
                ),
                owner_id="owner-1",
                account_key="paper:acc1",
                oms_state=OMSOrderState.ACCEPTED,
                price=62000.0,
            )
            store.append_position_event(
                PositionEvent(
                    position_id="pos-b-closed",
                    symbol="BTCUSDT",
                    side="SHORT",
                    quantity=0.0,
                    entry_price=61000.0,
                    current_price=61084.5,
                    unrealized_pnl=0.0,
                    realized_pnl=-42.25,
                    status="CLOSED",
                    ts_event_ns=base_ns + 501,
                    ts_init_ns=base_ns + 501,
                    strategy_id="strat_beta",
                ),
                owner_id="owner-1",
                account_key="paper:acc1",
            )

            # Verify strictly monotonic seq
            self.assertEqual(seqs, sorted(seqs))
            self.assertEqual(len(set(seqs)), len(seqs))

            # Simulate process crash & restart (close store and reopen from disk)
            store.close()
            recovered_store = ExecutionEventStore(db_path)
            try:
                t0 = time.perf_counter()
                state = recovered_store.replay_state(owner_id="owner-1")
                recovery_ms = (time.perf_counter() - t0) * 1000.0
                print(f"BENCH_ISSUE44_RECOVERY_MS={recovery_ms:.3f}")

                self.assertEqual(set(state.open_orders.keys()), {"cid-a-open", "cid-b-open"})
                self.assertEqual(set(state.positions.keys()), {"pos-a-open"})
                self.assertAlmostEqual(state.realized_pnl_for_strategy("strat_alpha"), 350.50)
                self.assertAlmostEqual(state.realized_pnl_for_strategy("strat_beta"), -42.25)
                self.assertAlmostEqual(state.total_realized_pnl, 308.25)

                # Per-strategy filtered replay
                alpha_state = recovered_store.replay_state(
                    owner_id="owner-1", strategy_id="strat_alpha"
                )
                self.assertEqual(set(alpha_state.open_orders.keys()), {"cid-a-open"})
                self.assertEqual(set(alpha_state.positions.keys()), {"pos-a-open"})
                self.assertAlmostEqual(alpha_state.total_realized_pnl, 350.50)
            finally:
                recovered_store.close()


class TestExecutionReconciler(unittest.TestCase):
    """Verify startup/reconnect reconciliation against Broker Source-of-Truth."""

    def test_external_close_ghost_order_external_fill_and_restart_recovery(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            db_path = Path(tmpdir) / "reconcile.sqlite3"
            store = ExecutionEventStore(db_path)
            now_ns = time.time_ns()

            # Pre-crash local state:
            # 1) pos-ext-closed (opened by strat_1, will be closed externally on exchange app)
            # 2) pos-qty-drift (qty 2.0 locally, partially closed to 0.75 on broker)
            # 3) ord-ghost (open locally, canceled externally on broker)
            # 4) ord-ext-filled (open locally, filled externally on broker with receipt)
            # 5) ord-still-open (open on both local & broker)
            store.append_position_event(
                PositionEvent(
                    position_id="pos-ext-closed",
                    symbol="XAUUSD",
                    side="LONG",
                    quantity=1.0,
                    entry_price=2650.0,
                    current_price=2660.0,
                    unrealized_pnl=100.0,
                    realized_pnl=0.0,
                    status="OPENED",
                    ts_event_ns=now_ns,
                    ts_init_ns=now_ns,
                    strategy_id="strat_1",
                ),
                owner_id="u1",
                account_key="fake:acc44",
            )
            store.append_position_event(
                PositionEvent(
                    position_id="pos-qty-drift",
                    symbol="BTCUSDT",
                    side="LONG",
                    quantity=2.0,
                    entry_price=60000.0,
                    current_price=60500.0,
                    unrealized_pnl=1000.0,
                    realized_pnl=0.0,
                    status="OPENED",
                    ts_event_ns=now_ns + 1,
                    ts_init_ns=now_ns + 1,
                    strategy_id="strat_1",
                ),
                owner_id="u1",
                account_key="fake:acc44",
            )
            for cid, oid, sym in (
                ("ord-ghost", "BRK-GHOST", "XAUUSD"),
                ("ord-ext-filled", "BRK-EXTFILL", "ETHUSDT"),
                ("ord-still-open", "BRK-OPEN", "XAUUSD"),
            ):
                store.append_order_event(
                    OrderEvent(
                        order_id=oid,
                        client_order_id=cid,
                        symbol=sym,
                        side="BUY",
                        order_type="LIMIT",
                        status="OPEN",
                        quantity=1.0,
                        filled_qty=0.0,
                        avg_fill_price=0.0,
                        ts_event_ns=now_ns + 2,
                        ts_init_ns=now_ns + 2,
                        strategy_id="strat_1",
                    ),
                    owner_id="u1",
                    account_key="fake:acc44",
                    oms_state=OMSOrderState.ACCEPTED,
                    price=2640.0,
                )

            # Simulate backend crash
            store.close()

            # Broker Source-of-Truth after external app mutations:
            # - pos-ext-closed is GONE
            # - pos-qty-drift has qty=0.75
            # - pos-broker-new was opened manually on mobile app
            # - ord-still-open is OPEN
            # - ord-broker-manual was placed manually on mobile app
            # - ord-ext-filled has a FILLED receipt via reconcile_order
            # - ord-ghost is GONE
            connector = _ReconcileFakeConnector()
            now_ms = int(time.time() * 1000)
            connector.positions = [
                CanonicalPosition(
                    position_id="pos-qty-drift",
                    symbol="BTCUSDT",
                    side="LONG",
                    quantity=0.75,
                    entry_price=60000.0,
                    current_price=60600.0,
                    stop_loss=None,
                    take_profit=None,
                    unrealized_pnl=450.0,
                    opened_at_ms=now_ms,
                ),
                CanonicalPosition(
                    position_id="pos-broker-new",
                    symbol="ETHUSDT",
                    side="SHORT",
                    quantity=5.0,
                    entry_price=3200.0,
                    current_price=3190.0,
                    stop_loss=None,
                    take_profit=None,
                    unrealized_pnl=50.0,
                    opened_at_ms=now_ms,
                ),
            ]
            connector.open_orders = [
                CanonicalOrder(
                    order_id="BRK-OPEN",
                    client_order_id="ord-still-open",
                    symbol="XAUUSD",
                    side="BUY",
                    order_type="LIMIT",
                    quantity=1.0,
                    filled_quantity=0.0,
                    price=2640.0,
                    stop_loss=None,
                    take_profit=None,
                    status="OPEN",
                    created_at_ms=now_ms,
                    updated_at_ms=now_ms,
                ),
                CanonicalOrder(
                    order_id="BRK-MANUAL",
                    client_order_id="ord-broker-manual",
                    symbol="SOLUSDT",
                    side="BUY",
                    order_type="LIMIT",
                    quantity=10.0,
                    filled_quantity=0.0,
                    price=150.0,
                    stop_loss=None,
                    take_profit=None,
                    status="OPEN",
                    created_at_ms=now_ms,
                    updated_at_ms=now_ms,
                ),
            ]
            connector.reconcile_receipts["ord-ext-filled"] = ExecutionReceipt(
                client_order_id="ord-ext-filled",
                broker_order_id="BRK-EXTFILL",
                status="FILLED",
                filled_qty=1.0,
                avg_fill_price=3210.0,
                commission=0.5,
                retcode=10009,
                message="filled externally",
            )

            # Restart backend: reopen WAL store and run ExecutionReconciler
            restarted_store = ExecutionEventStore(db_path)
            halted: list[tuple[ReconciliationReport, RiskEvent]] = []
            emitted_risk: list[RiskEvent] = []
            reconciler = ExecutionReconciler(
                event_store=restarted_store,
                max_discrepancies_before_halt=2,
                on_risk_event=emitted_risk.append,
                on_halt=lambda rep, ev: halted.append((rep, ev)),
            )
            try:
                report = reconciler.reconcile(
                    connector, owner_id="u1", account_key="fake:acc44"
                )
                self.assertFalse(report.is_clean)
                self.assertTrue(report.halt_triggered)
                self.assertEqual(len(halted), 1)
                self.assertEqual(len(emitted_risk), 1)
                self.assertEqual(emitted_risk[0].severity, "CRITICAL")
                self.assertEqual(len(report.external_closes), 1)
                self.assertEqual(len(report.phantom_positions), 1)
                self.assertEqual(len(report.ghost_orders), 1)
                self.assertEqual(len(report.external_fills), 1)
                self.assertEqual(len(report.untracked_broker_orders), 1)
                self.assertEqual(len(report.untracked_broker_positions), 1)

                # Replay after repair: exact broker positions & open orders, 0 phantoms, 0 duplicates
                repaired = restarted_store.replay_state(
                    owner_id="u1", account_key="fake:acc44"
                )
                self.assertEqual(
                    set(repaired.positions.keys()),
                    {"pos-qty-drift", "pos-broker-new"},
                )
                self.assertAlmostEqual(repaired.positions["pos-qty-drift"].quantity, 0.75)
                self.assertNotIn("pos-ext-closed", repaired.positions)
                self.assertEqual(
                    set(repaired.open_orders.keys()),
                    {"ord-still-open", "ord-broker-manual"},
                )
                self.assertEqual(repaired.orders["ord-ghost"].state, OMSOrderState.CANCELED)
                self.assertEqual(repaired.orders["ord-ext-filled"].state, OMSOrderState.FILLED)

                # Idempotency: second reconcile immediately after repair is 100% clean
                report2 = reconciler.reconcile(
                    connector, owner_id="u1", account_key="fake:acc44"
                )
                self.assertTrue(report2.is_clean)
                self.assertEqual(len(report2.discrepancies), 0)
                self.assertFalse(report2.halt_triggered)
                self.assertEqual(report2.final_open_orders_count, 2)
                self.assertEqual(report2.final_positions_count, 2)
            finally:
                restarted_store.close()


class TestRouterOptionalOMSHook(unittest.TestCase):
    """Verify optional OMS & ExecutionEventStore hook in ExecutionRouter is 100% backward compatible."""

    def test_router_records_oms_and_event_store_across_lifecycle(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            ev_db = os.path.join(tmpdir, "events.sqlite3")
            with patch.dict(
                os.environ,
                {
                    "OPENCHARTS_USERS_DB": os.path.join(tmpdir, "users.sqlite3"),
                    "ZONETRADING_DATA_DIR": tmpdir,
                },
            ):
                runtime_config.reset_access_policy_cache()
                connector = _ReconcileFakeConnector()
                registry = ConnectorRegistry()
                account_key = registry.register(connector)
                oms = OrderStateMachine(strict=True)
                store = ExecutionEventStore(ev_db)
                router = ExecutionRouter(registry, oms=oms, event_store=store)
                try:
                    # 1. Market order -> FILLED
                    rec1 = router.submit_order(
                        "owner-r",
                        account_key,
                        OrderRequest(
                            client_order_id="r-mkt-1",
                            symbol="XAUUSD",
                            side="BUY",
                            order_type="MARKET",
                            quantity=0.5,
                            stop_loss=2550.0,
                            expected_trade_mode="PAPER",
                            strategy_id="strat_router",
                        ),
                    )
                    self.assertEqual(rec1.status, "FILLED")
                    self.assertEqual(oms.get_order("r-mkt-1").state, OMSOrderState.FILLED)  # type: ignore[union-attr]

                    # 2. Limit order -> ACCEPTED -> CANCELED
                    rec2 = router.submit_order(
                        "owner-r",
                        account_key,
                        OrderRequest(
                            client_order_id="r-lim-1",
                            symbol="XAUUSD",
                            side="BUY",
                            order_type="LIMIT",
                            quantity=0.25,
                            price=2600.0,
                            stop_loss=2550.0,
                            expected_trade_mode="PAPER",
                            strategy_id="strat_router",
                        ),
                    )
                    self.assertEqual(rec2.status, "OPEN")
                    self.assertEqual(oms.get_order("r-lim-1").state, OMSOrderState.ACCEPTED)  # type: ignore[union-attr]

                    router.cancel_order("owner-r", account_key, rec2.broker_order_id)
                    self.assertEqual(oms.get_order("r-lim-1").state, OMSOrderState.CANCELED)  # type: ignore[union-attr]

                    # 3. Rejected order -> REJECTED
                    connector.reject_next = True
                    with self.assertRaises(Exception):
                        router.submit_order(
                            "owner-r",
                            account_key,
                            OrderRequest(
                                client_order_id="r-rej-1",
                                symbol="XAUUSD",
                                side="BUY",
                                order_type="MARKET",
                                quantity=0.5,
                                stop_loss=2550.0,
                                expected_trade_mode="PAPER",
                                strategy_id="strat_router",
                            ),
                        )
                    self.assertEqual(oms.get_order("r-rej-1").state, OMSOrderState.REJECTED)  # type: ignore[union-attr]

                    # Verify WAL replay matches OMS state
                    replayed = store.replay_state(owner_id="owner-r", account_key=account_key)
                    self.assertEqual(replayed.orders["r-mkt-1"].state, OMSOrderState.FILLED)
                    self.assertEqual(replayed.orders["r-lim-1"].state, OMSOrderState.CANCELED)
                    self.assertEqual(replayed.orders["r-rej-1"].state, OMSOrderState.REJECTED)
                    self.assertEqual(len(replayed.open_orders), 0)
                finally:
                    store.close()


if __name__ == "__main__":
    unittest.main()
