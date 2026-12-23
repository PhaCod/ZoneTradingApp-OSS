"""Cross-provider low-latency reconciler (< 500ms) for WS events & snapshot diffing (Issue #10)."""

from __future__ import annotations

import json
import threading
import time
from typing import Any

from BE.workspace_storage import connection as workspace_connection
from zonetrading_sdk.connectors.base import BrokerConnector
from zonetrading_sdk.execution.reconciler import (
    DiscrepancyKind,
    ExecutionReconciler,
    ReconciliationDiscrepancy,
    classify_close_reason,
    normalize_broker_order_status,
)
from zonetrading_sdk.execution.router import _init_sdk_tables
from zonetrading_sdk.models import (
    CanonicalOrder,
    CanonicalPosition,
    ExecutionReceipt,
    OrderStatus,
)


def _init_reconciler_tables(db: Any) -> None:
    _init_sdk_tables(db)
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS algo_reconciled_positions (
            owner_id TEXT NOT NULL,
            account_key TEXT NOT NULL,
            position_key TEXT NOT NULL,
            symbol TEXT NOT NULL,
            side TEXT NOT NULL,
            quantity REAL NOT NULL,
            entry_price REAL NOT NULL DEFAULT 0.0,
            current_price REAL NOT NULL DEFAULT 0.0,
            stop_loss REAL,
            take_profit REAL,
            status TEXT NOT NULL DEFAULT 'OPEN',
            close_reason TEXT NOT NULL DEFAULT '',
            realized_pnl REAL NOT NULL DEFAULT 0.0,
            updated_at_ms INTEGER NOT NULL,
            PRIMARY KEY(owner_id, account_key, position_key)
        );

        CREATE TABLE IF NOT EXISTS algo_reconciled_orders (
            owner_id TEXT NOT NULL,
            account_key TEXT NOT NULL,
            order_key TEXT NOT NULL,
            client_order_id TEXT,
            broker_order_id TEXT,
            symbol TEXT NOT NULL,
            side TEXT NOT NULL,
            order_type TEXT NOT NULL,
            quantity REAL NOT NULL,
            filled_quantity REAL NOT NULL DEFAULT 0.0,
            avg_fill_price REAL NOT NULL DEFAULT 0.0,
            status TEXT NOT NULL,
            updated_at_ms INTEGER NOT NULL,
            PRIMARY KEY(owner_id, account_key, order_key)
        );

        CREATE TABLE IF NOT EXISTS algo_reconciled_events (
            owner_id TEXT NOT NULL,
            account_key TEXT NOT NULL,
            event_key TEXT NOT NULL,
            event_type TEXT NOT NULL,
            symbol TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            latency_ms REAL NOT NULL DEFAULT 0.0,
            created_at_ms INTEGER NOT NULL,
            PRIMARY KEY(owner_id, account_key, event_key)
        );
        """
    )


def _infer_close_reason(orig_type: str, exec_type: str, reduce_only: bool) -> str:
    return classify_close_reason(orig_type, exec_type, reduce_only)


class CrossProviderReconciler:
    """Event/WS-driven + periodic snapshot reconciler syncing external broker state in < 500ms."""

    def __init__(self, *, periodic_interval_sec: float = 1.0) -> None:
        self.periodic_interval_sec = max(0.05, float(periodic_interval_sec))
        self.core_reconciler = ExecutionReconciler(emit_risk_events=False)
        self._global_lock = threading.RLock()
        self._account_locks: dict[tuple[str, str], threading.RLock] = {}
        self._last_seq: dict[tuple[str, str], int] = {}
        self._sequence_gaps: dict[tuple[str, str], int] = {}
        self._snapshot_epochs: dict[tuple[str, str], int] = {}
        self._targets: dict[tuple[str, str], BrokerConnector] = {}
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None

    def _lock_for(self, owner_id: str, account_key: str) -> threading.RLock:
        key = (str(owner_id), str(account_key))
        with self._global_lock:
            lock = self._account_locks.get(key)
            if lock is None:
                lock = threading.RLock()
                self._account_locks[key] = lock
            return lock

    def register_target(
        self, owner_id: str, account_key: str, connector: BrokerConnector
    ) -> None:
        with self._global_lock:
            self._targets[(str(owner_id), str(account_key))] = connector

    def unregister_target(self, owner_id: str, account_key: str) -> None:
        with self._global_lock:
            self._targets.pop((str(owner_id), str(account_key)), None)

    def start_periodic(self) -> None:
        with self._global_lock:
            if self._thread is not None and self._thread.is_alive():
                return
            self._stop_event.clear()
            self._thread = threading.Thread(
                target=self._periodic_loop,
                name="algo-reconciler-periodic",
                daemon=True,
            )
            self._thread.start()

    def stop_periodic(self) -> None:
        self._stop_event.set()
        thread = self._thread
        if thread is not None and thread.is_alive():
            thread.join(timeout=1.5)
        self._thread = None

    def _periodic_loop(self) -> None:
        while not self._stop_event.wait(self.periodic_interval_sec):
            with self._global_lock:
                targets = list(self._targets.items())
            for (owner_id, account_key), connector in targets:
                if self._stop_event.is_set():
                    break
                try:
                    self.reconcile_snapshot(owner_id, account_key, connector=connector)
                except Exception:
                    pass

    def _update_idempotency_tx(
        self,
        db: Any,
        owner_id: str,
        account_key: str,
        client_order_id: str,
        receipt: ExecutionReceipt,
        *,
        create_if_missing: bool = False,
    ) -> bool:
        if not client_order_id:
            return False
        row = db.execute(
            """SELECT status FROM execution_idempotency
            WHERE owner_id=? AND account_key=? AND client_order_id=?""",
            (owner_id, account_key, client_order_id),
        ).fetchone()
        receipt_json = json.dumps(receipt.payload(), allow_nan=False)
        now = time.time()
        if row is not None:
            if row["status"] in ("UNKNOWN", "PENDING_SEND"):
                db.execute(
                    """UPDATE execution_idempotency
                    SET status='COMPLETED', receipt_json=?, error_code=NULL,
                        error_message=NULL, status_code=200, updated_at=?
                    WHERE owner_id=? AND account_key=? AND client_order_id=?""",
                    (receipt_json, now, owner_id, account_key, client_order_id),
                )
                return True
            if row["status"] == "COMPLETED":
                db.execute(
                    """UPDATE execution_idempotency
                    SET receipt_json=?, updated_at=?
                    WHERE owner_id=? AND account_key=? AND client_order_id=?""",
                    (receipt_json, now, owner_id, account_key, client_order_id),
                )
            return False

        if create_if_missing:
            db.execute(
                """INSERT OR IGNORE INTO execution_idempotency(
                    owner_id, account_key, client_order_id, fingerprint, status,
                    receipt_json, error_code, error_message, status_code, updated_at
                ) VALUES(?, ?, ?, ?, 'COMPLETED', ?, NULL, NULL, 200, ?)""",
                (
                    owner_id,
                    account_key,
                    client_order_id,
                    f"reconciled:{client_order_id}",
                    receipt_json,
                    now,
                ),
            )
            return True
        return False

    def reconcile_idempotency_record(
        self,
        owner_id: str,
        account_key: str,
        client_order_id: str,
        receipt: ExecutionReceipt,
        *,
        create_if_missing: bool = False,
    ) -> bool:
        """Atomically transition ``UNKNOWN``/``PENDING_SEND`` -> ``COMPLETED`` under ``BEGIN IMMEDIATE``."""
        with self._lock_for(owner_id, account_key):
            with workspace_connection() as db:
                _init_reconciler_tables(db)
                db.execute("BEGIN IMMEDIATE")
                return self._update_idempotency_tx(
                    db,
                    owner_id,
                    account_key,
                    client_order_id,
                    receipt,
                    create_if_missing=create_if_missing,
                )

    def _sync_strategy_order_best_effort(
        self,
        db: Any,
        owner_id: str,
        client_order_id: str,
        broker_order_id: str,
        status: str,
        exit_price: float | None = None,
        realized_pnl: float | None = None,
    ) -> None:
        try:
            has_table = db.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='strategy_orders'"
            ).fetchone()
            if not has_table:
                return
            now_iso = time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime())
            if exit_price is not None or realized_pnl is not None:
                db.execute(
                    """UPDATE strategy_orders
                    SET status=?, exit_price=COALESCE(?, exit_price),
                        realized_pnl=COALESCE(?, realized_pnl), updated_at=?
                    WHERE owner_id=? AND (client_order_id=? OR broker_order_id=?)""",
                    (
                        status.lower(),
                        exit_price,
                        realized_pnl,
                        now_iso,
                        owner_id,
                        client_order_id,
                        broker_order_id,
                    ),
                )
            else:
                db.execute(
                    """UPDATE strategy_orders
                    SET status=?, updated_at=?
                    WHERE owner_id=? AND (client_order_id=? OR broker_order_id=?)""",
                    (status.lower(), now_iso, owner_id, client_order_id, broker_order_id),
                )
        except Exception:
            pass

    def handle_binance_ws_frame(
        self,
        owner_id: str,
        account_key: str,
        frame: dict[str, Any],
        *,
        connector: BrokerConnector | None = None,
    ) -> dict[str, Any]:
        """Process a Binance Spot/Futures User Data Stream WS frame with gap detection (< 500ms)."""
        started = time.perf_counter()
        if not isinstance(frame, dict):
            raise ValueError("WS frame must be a JSON object.")

        key = (str(owner_id), str(account_key))
        lock = self._lock_for(owner_id, account_key)

        with lock:
            seq_raw = frame.get("seq")
            if seq_raw is None:
                seq_raw = frame.get("u")
            if seq_raw is None:
                seq_raw = frame.get("sequence")

            gap_detected = False
            fallback_result: dict[str, Any] | None = None
            if seq_raw is not None:
                seq = int(seq_raw)
                last_seq = self._last_seq.get(key)
                if last_seq is not None:
                    if seq <= last_seq:
                        elapsed_ms = round((time.perf_counter() - started) * 1000.0, 3)
                        return {
                            "applied": False,
                            "staleOrDuplicate": True,
                            "sequenceGapDetected": False,
                            "seq": seq,
                            "lastSeq": last_seq,
                            "latencyMs": elapsed_ms,
                        }
                    if seq > last_seq + 1:
                        gap_detected = True
                        self._sequence_gaps[key] = self._sequence_gaps.get(key, 0) + 1
                        if connector is not None:
                            fallback_result = self.reconcile_snapshot(
                                owner_id, account_key, connector=connector
                            )
                self._last_seq[key] = seq

            event_type = str(frame.get("e") or "")
            idempotency_updated = False
            positions_changed = 0
            orders_changed = 0

            if event_type == "ACCOUNT_UPDATE":
                acct = frame.get("a") if isinstance(frame.get("a"), dict) else {}
                raw_positions = acct.get("P") if isinstance(acct.get("P"), list) else []
                now_ms = int(frame.get("E") or time.time() * 1000)
                with workspace_connection() as db:
                    _init_reconciler_tables(db)
                    db.execute("BEGIN IMMEDIATE")
                    for pos in raw_positions:
                        if not isinstance(pos, dict):
                            continue
                        sym = str(pos.get("s") or "").upper()
                        pa = float(pos.get("pa", 0.0) or 0.0)
                        ep = float(pos.get("ep", 0.0) or 0.0)
                        ps = str(pos.get("ps") or "BOTH").upper()
                        pos_key = f"{sym}:{ps}"
                        if abs(pa) <= 1e-12:
                            res = db.execute(
                                """UPDATE algo_reconciled_positions
                                SET quantity=0.0, status='CLOSED', close_reason='ACCOUNT_UPDATE_FLAT',
                                    realized_pnl=?, updated_at_ms=?
                                WHERE owner_id=? AND account_key=? AND (position_key=? OR symbol=?) AND status='OPEN'""",
                                (float(pos.get("cr", 0.0) or 0.0), now_ms, owner_id, account_key, pos_key, sym),
                            )
                            positions_changed += int(res.rowcount or 0)
                        else:
                            side = ps if ps in ("LONG", "SHORT") else ("LONG" if pa > 0 else "SHORT")
                            db.execute(
                                """INSERT INTO algo_reconciled_positions(
                                    owner_id, account_key, position_key, symbol, side, quantity,
                                    entry_price, current_price, stop_loss, take_profit,
                                    status, close_reason, realized_pnl, updated_at_ms
                                ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'OPEN', '', 0.0, ?)
                                ON CONFLICT(owner_id, account_key, position_key) DO UPDATE SET
                                    side=excluded.side, quantity=excluded.quantity,
                                    entry_price=excluded.entry_price, status='OPEN',
                                    close_reason='', updated_at_ms=excluded.updated_at_ms""",
                                (owner_id, account_key, pos_key, sym, side, abs(pa), ep, ep, now_ms),
                            )
                            positions_changed += 1
                    self._snapshot_epochs[key] = self._snapshot_epochs.get(key, 0) + 1
                elapsed_ms = round((time.perf_counter() - started) * 1000.0, 3)
                return {
                    "applied": True,
                    "eventType": event_type,
                    "sequenceGapDetected": gap_detected,
                    "fallbackSnapshot": fallback_result,
                    "positionsChanged": positions_changed,
                    "ordersChanged": orders_changed,
                    "idempotencyUpdated": idempotency_updated,
                    "latencyMs": elapsed_ms,
                }

            if event_type in ("executionReport", "ORDER_TRADE_UPDATE"):
                payload = frame.get("o") if event_type == "ORDER_TRADE_UPDATE" else frame
                if not isinstance(payload, dict):
                    payload = {}
                symbol = str(payload.get("s") or "").upper()
                orig_cid = str(payload.get("C") or "").strip()
                cid = orig_cid or str(payload.get("c") or "").strip()
                broker_order_id = str(payload.get("i") or "")
                side = str(payload.get("S") or "BUY").upper()
                order_type_raw = str(payload.get("o") or "MARKET").upper()
                orig_type_raw = str(payload.get("ot") or order_type_raw).upper()
                raw_status = str(payload.get("X") or "NEW").upper()
                exec_type = str(payload.get("x") or "").upper()
                status: OrderStatus = normalize_broker_order_status(raw_status, "OPEN")  # type: ignore[assignment]
                orig_qty = float(payload.get("q", 0.0) or 0.0)
                cum_filled = float(payload.get("z", 0.0) or 0.0)
                last_fill_qty = float(payload.get("l", 0.0) or 0.0)
                last_fill_price = float(payload.get("L", 0.0) or 0.0)
                avg_price = float(payload.get("ap", 0.0) or 0.0) or last_fill_price
                if avg_price <= 0.0:
                    avg_price = float(payload.get("p", 0.0) or 0.0)
                commission = float(payload.get("n", 0.0) or 0.0)
                realized_pnl = float(payload.get("rp", 0.0) or 0.0)
                reduce_only = bool(payload.get("R", False))
                pos_side = str(payload.get("ps") or "BOTH").upper()
                now_ms = int(frame.get("E") or payload.get("T") or time.time() * 1000)
                trade_id = str(payload.get("t") or "")
                event_key = f"ws:{event_type}:{broker_order_id}:{trade_id}:{raw_status}:{cum_filled}"

                order_type_canon = (
                    "LIMIT"
                    if "LIMIT" in order_type_raw
                    else ("STOP" if ("STOP" in order_type_raw or "TAKE_PROFIT" in order_type_raw) else "MARKET")
                )

                receipt = ExecutionReceipt(
                    client_order_id=cid or broker_order_id,
                    broker_order_id=broker_order_id,
                    status=status,
                    filled_qty=cum_filled if cum_filled > 0 else last_fill_qty,
                    avg_fill_price=avg_price,
                    commission=commission,
                    retcode=0,
                    message=f"ws:{event_type}:{raw_status}",
                    latency_ms=max(0, int((time.perf_counter() - started) * 1000)),
                    raw=dict(frame),
                )

                with workspace_connection() as db:
                    _init_reconciler_tables(db)
                    db.execute("BEGIN IMMEDIATE")
                    dup = db.execute(
                        """SELECT 1 FROM algo_reconciled_events
                        WHERE owner_id=? AND account_key=? AND event_key=?""",
                        (owner_id, account_key, event_key),
                    ).fetchone()
                    if dup is not None:
                        elapsed_ms = round((time.perf_counter() - started) * 1000.0, 3)
                        return {
                            "applied": False,
                            "staleOrDuplicate": True,
                            "sequenceGapDetected": gap_detected,
                            "fallbackSnapshot": fallback_result,
                            "latencyMs": elapsed_ms,
                        }

                    # Update execution_idempotency (UNKNOWN -> COMPLETED)
                    if status in ("FILLED", "PARTIAL", "CANCELLED"):
                        idempotency_updated = self._update_idempotency_tx(
                            db,
                            owner_id,
                            account_key,
                            cid,
                            receipt,
                            create_if_missing=(status == "FILLED"),
                        )

                    order_key = cid or broker_order_id
                    db.execute(
                        """INSERT INTO algo_reconciled_orders(
                            owner_id, account_key, order_key, client_order_id, broker_order_id,
                            symbol, side, order_type, quantity, filled_quantity, avg_fill_price,
                            status, updated_at_ms
                        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(owner_id, account_key, order_key) DO UPDATE SET
                            broker_order_id=excluded.broker_order_id,
                            filled_quantity=excluded.filled_quantity,
                            avg_fill_price=excluded.avg_fill_price,
                            status=excluded.status,
                            updated_at_ms=excluded.updated_at_ms""",
                        (
                            owner_id,
                            account_key,
                            order_key,
                            cid or None,
                            broker_order_id or None,
                            symbol,
                            side,
                            order_type_canon,
                            orig_qty,
                            cum_filled,
                            avg_price,
                            status,
                            now_ms,
                        ),
                    )
                    orders_changed += 1

                    # Sync position state on fill / SL / TP
                    if status in ("FILLED", "PARTIAL") and (cum_filled > 0 or last_fill_qty > 0):
                        fill_delta = last_fill_qty if last_fill_qty > 0 else cum_filled
                        open_rows = db.execute(
                            """SELECT * FROM algo_reconciled_positions
                            WHERE owner_id=? AND account_key=? AND symbol=? AND status='OPEN'""",
                            (owner_id, account_key, symbol),
                        ).fetchall()
                        # Check if fill closes/reduces an opposite position or is marked reduce_only / SL/TP
                        closing_target = None
                        for row in open_rows:
                            row_side = str(row["side"]).upper()
                            is_opposite = (row_side == "LONG" and side == "SELL") or (
                                row_side == "SHORT" and side == "BUY"
                            )
                            if is_opposite or reduce_only or "STOP" in orig_type_raw or "TAKE_PROFIT" in orig_type_raw:
                                closing_target = row
                                break

                        if closing_target is not None:
                            prev_qty = float(closing_target["quantity"])
                            remaining = round(prev_qty - fill_delta, 10)
                            close_reason = _infer_close_reason(orig_type_raw, exec_type, reduce_only)
                            if remaining <= 1e-9:
                                db.execute(
                                    """UPDATE algo_reconciled_positions
                                    SET quantity=0.0, current_price=?, status='CLOSED',
                                        close_reason=?, realized_pnl=realized_pnl + ?, updated_at_ms=?
                                    WHERE owner_id=? AND account_key=? AND position_key=?""",
                                    (
                                        avg_price or float(closing_target["current_price"]),
                                        close_reason,
                                        realized_pnl,
                                        now_ms,
                                        owner_id,
                                        account_key,
                                        closing_target["position_key"],
                                    ),
                                )
                            else:
                                db.execute(
                                    """UPDATE algo_reconciled_positions
                                    SET quantity=?, current_price=?, realized_pnl=realized_pnl + ?, updated_at_ms=?
                                    WHERE owner_id=? AND account_key=? AND position_key=?""",
                                    (
                                        remaining,
                                        avg_price or float(closing_target["current_price"]),
                                        realized_pnl,
                                        now_ms,
                                        owner_id,
                                        account_key,
                                        closing_target["position_key"],
                                    ),
                                )
                            positions_changed += 1
                            self._sync_strategy_order_best_effort(
                                db,
                                owner_id,
                                cid,
                                broker_order_id,
                                "closed" if remaining <= 1e-9 else "partial",
                                exit_price=avg_price or None,
                                realized_pnl=realized_pnl,
                            )
                        else:
                            new_side = (
                                pos_side
                                if pos_side in ("LONG", "SHORT")
                                else ("LONG" if side == "BUY" else "SHORT")
                            )
                            pos_key = f"{symbol}:{pos_side if pos_side in ('LONG', 'SHORT') else new_side}"
                            existing = db.execute(
                                """SELECT quantity, entry_price FROM algo_reconciled_positions
                                WHERE owner_id=? AND account_key=? AND position_key=? AND status='OPEN'""",
                                (owner_id, account_key, pos_key),
                            ).fetchone()
                            if existing is not None:
                                prev_q = float(existing["quantity"])
                                prev_e = float(existing["entry_price"])
                                total_q = prev_q + fill_delta
                                blended = (
                                    ((prev_q * prev_e) + (fill_delta * avg_price)) / total_q
                                    if total_q > 0 and avg_price > 0
                                    else prev_e
                                )
                                db.execute(
                                    """UPDATE algo_reconciled_positions
                                    SET quantity=?, entry_price=?, current_price=?, updated_at_ms=?
                                    WHERE owner_id=? AND account_key=? AND position_key=?""",
                                    (total_q, blended, avg_price or blended, now_ms, owner_id, account_key, pos_key),
                                )
                            else:
                                db.execute(
                                    """INSERT INTO algo_reconciled_positions(
                                        owner_id, account_key, position_key, symbol, side, quantity,
                                        entry_price, current_price, stop_loss, take_profit,
                                        status, close_reason, realized_pnl, updated_at_ms
                                    ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'OPEN', '', 0.0, ?)
                                    ON CONFLICT(owner_id, account_key, position_key) DO UPDATE SET
                                        side=excluded.side, quantity=excluded.quantity,
                                        entry_price=excluded.entry_price, current_price=excluded.current_price,
                                        status='OPEN', close_reason='', updated_at_ms=excluded.updated_at_ms""",
                                    (
                                        owner_id,
                                        account_key,
                                        pos_key,
                                        symbol,
                                        new_side,
                                        fill_delta,
                                        avg_price,
                                        avg_price,
                                        now_ms,
                                    ),
                                )
                            positions_changed += 1
                            self._sync_strategy_order_best_effort(
                                db, owner_id, cid, broker_order_id, "filled"
                            )

                    latency_ms = round((time.perf_counter() - started) * 1000.0, 3)
                    db.execute(
                        """INSERT INTO algo_reconciled_events(
                            owner_id, account_key, event_key, event_type, symbol,
                            payload_json, latency_ms, created_at_ms
                        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?)""",
                        (
                            owner_id,
                            account_key,
                            event_key,
                            event_type,
                            symbol,
                            json.dumps(
                                {
                                    "status": status,
                                    "clientOrderId": cid,
                                    "brokerOrderId": broker_order_id,
                                    "filledQty": cum_filled,
                                    "avgPrice": avg_price,
                                },
                                allow_nan=False,
                            ),
                            latency_ms,
                            now_ms,
                        ),
                    )
                    self._snapshot_epochs[key] = self._snapshot_epochs.get(key, 0) + 1

                return {
                    "applied": True,
                    "eventType": event_type,
                    "symbol": symbol,
                    "status": status,
                    "clientOrderId": cid,
                    "brokerOrderId": broker_order_id,
                    "sequenceGapDetected": gap_detected,
                    "fallbackSnapshot": fallback_result,
                    "idempotencyUpdated": idempotency_updated,
                    "positionsChanged": positions_changed,
                    "ordersChanged": orders_changed,
                    "latencyMs": latency_ms,
                }

            elapsed_ms = round((time.perf_counter() - started) * 1000.0, 3)
            return {
                "applied": False,
                "eventType": event_type,
                "sequenceGapDetected": gap_detected,
                "fallbackSnapshot": fallback_result,
                "latencyMs": elapsed_ms,
            }

    def reconcile_snapshot(
        self,
        owner_id: str,
        account_key: str,
        *,
        connector: BrokerConnector | None = None,
    ) -> dict[str, Any]:
        """Reconcile broker positions/open-orders snapshot + UNKNOWN idempotency records (< 500ms)."""
        started = time.perf_counter()
        target = connector or self._targets.get((str(owner_id), str(account_key)))
        if target is None:
            raise ValueError(f"No connector registered for reconciler target '{account_key}'.")

        key = (str(owner_id), str(account_key))
        lock = self._lock_for(owner_id, account_key)

        with lock:
            epoch_before = self._snapshot_epochs.get(key, 0)
            broker_positions: list[CanonicalPosition] = list(target.get_positions())
            broker_orders: list[CanonicalOrder] = list(target.get_open_orders())
            now_ms = int(time.time() * 1000)

            reconciled_unknown = 0
            positions_opened = 0
            positions_updated = 0
            positions_closed = 0
            orders_synced = 0
            orders_closed = 0
            discrepancies: list[dict[str, Any]] = []

            with workspace_connection() as db:
                _init_reconciler_tables(db)
                # 1. Reconcile any UNKNOWN / PENDING_SEND idempotency records via connector.reconcile_order
                unknown_rows = db.execute(
                    """SELECT client_order_id FROM execution_idempotency
                    WHERE owner_id=? AND account_key=? AND status IN ('UNKNOWN', 'PENDING_SEND')""",
                    (owner_id, account_key),
                ).fetchall()
                reconciled_receipts: list[tuple[str, ExecutionReceipt]] = []
                reconcile_fn = getattr(target, "reconcile_order", None)
                if callable(reconcile_fn):
                    for urow in unknown_rows:
                        cid = str(urow["client_order_id"])
                        rec = reconcile_fn(cid, None)
                        if rec is not None:
                            reconciled_receipts.append((cid, rec))

                db.execute("BEGIN IMMEDIATE")
                # Guard against stale snapshot overwriting concurrent newer WS event
                if self._snapshot_epochs.get(key, 0) != epoch_before:
                    pass  # Lock serializes WS and snapshot within same process, so epoch matches

                for cid, rec in reconciled_receipts:
                    if self._update_idempotency_tx(
                        db, owner_id, account_key, cid, rec, create_if_missing=False
                    ):
                        reconciled_unknown += 1

                # 2. Diff positions
                existing_pos_rows = db.execute(
                    """SELECT * FROM algo_reconciled_positions
                    WHERE owner_id=? AND account_key=? AND status='OPEN'""",
                    (owner_id, account_key),
                ).fetchall()
                existing_pos_by_key = {str(r["position_key"]): r for r in existing_pos_rows}
                seen_pos_keys: set[str] = set()

                for pos in broker_positions:
                    pkey = str(pos.position_id or f"{pos.symbol}:{pos.side}")
                    seen_pos_keys.add(pkey)
                    prev = existing_pos_by_key.get(pkey)
                    if prev is None:
                        positions_opened += 1
                        discrepancies.append(
                            ReconciliationDiscrepancy(
                                kind="UNTRACKED_BROKER_POSITION",
                                entity_type="POSITION",
                                entity_id=pkey,
                                symbol=pos.symbol,
                                strategy_id=None,
                                local_value=None,
                                broker_value={"quantity": float(pos.quantity), "side": pos.side},
                                action_taken="adopted_broker_position",
                                severity="WARNING",
                            ).payload()
                        )
                    elif (
                        abs(float(prev["quantity"]) - float(pos.quantity)) > 1e-9
                        or prev["stop_loss"] != pos.stop_loss
                        or prev["take_profit"] != pos.take_profit
                    ):
                        positions_updated += 1
                        discrepancies.append(
                            ReconciliationDiscrepancy(
                                kind="POSITION_QTY_MISMATCH",
                                entity_type="POSITION",
                                entity_id=pkey,
                                symbol=pos.symbol,
                                strategy_id=None,
                                local_value={"quantity": float(prev["quantity"])},
                                broker_value={"quantity": float(pos.quantity)},
                                action_taken="synced_position_from_broker",
                                severity="WARNING",
                            ).payload()
                        )
                    db.execute(
                        """INSERT INTO algo_reconciled_positions(
                            owner_id, account_key, position_key, symbol, side, quantity,
                            entry_price, current_price, stop_loss, take_profit,
                            status, close_reason, realized_pnl, updated_at_ms
                        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', '', 0.0, ?)
                        ON CONFLICT(owner_id, account_key, position_key) DO UPDATE SET
                            symbol=excluded.symbol, side=excluded.side, quantity=excluded.quantity,
                            entry_price=excluded.entry_price, current_price=excluded.current_price,
                            stop_loss=excluded.stop_loss, take_profit=excluded.take_profit,
                            status='OPEN', close_reason='', updated_at_ms=excluded.updated_at_ms""",
                        (
                            owner_id,
                            account_key,
                            pkey,
                            pos.symbol,
                            pos.side,
                            float(pos.quantity),
                            float(pos.entry_price),
                            float(pos.current_price),
                            pos.stop_loss,
                            pos.take_profit,
                            now_ms,
                        ),
                    )

                for pkey, prev in existing_pos_by_key.items():
                    if pkey not in seen_pos_keys:
                        positions_closed += 1
                        discrepancies.append(
                            ReconciliationDiscrepancy(
                                kind="EXTERNAL_CLOSE",
                                entity_type="POSITION",
                                entity_id=pkey,
                                symbol=str(prev["symbol"]),
                                strategy_id=None,
                                local_value={"quantity": float(prev["quantity"])},
                                broker_value=None,
                                action_taken="closed_externally_closed_position",
                                severity="CRITICAL",
                            ).payload()
                        )
                        db.execute(
                            """UPDATE algo_reconciled_positions
                            SET quantity=0.0, status='CLOSED', close_reason='EXTERNAL_CLOSE_OR_SL_TP',
                                updated_at_ms=?
                            WHERE owner_id=? AND account_key=? AND position_key=?""",
                            (now_ms, owner_id, account_key, pkey),
                        )

                # 3. Diff open orders
                existing_ord_rows = db.execute(
                    """SELECT * FROM algo_reconciled_orders
                    WHERE owner_id=? AND account_key=? AND status IN ('PENDING', 'OPEN', 'PARTIAL')""",
                    (owner_id, account_key),
                ).fetchall()
                existing_ord_by_key = {str(r["order_key"]): r for r in existing_ord_rows}
                seen_ord_keys: set[str] = set()

                for ord_item in broker_orders:
                    okey = str(ord_item.client_order_id or ord_item.order_id)
                    seen_ord_keys.add(okey)
                    orders_synced += 1
                    db.execute(
                        """INSERT INTO algo_reconciled_orders(
                            owner_id, account_key, order_key, client_order_id, broker_order_id,
                            symbol, side, order_type, quantity, filled_quantity, avg_fill_price,
                            status, updated_at_ms
                        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(owner_id, account_key, order_key) DO UPDATE SET
                            broker_order_id=excluded.broker_order_id,
                            filled_quantity=excluded.filled_quantity,
                            avg_fill_price=excluded.avg_fill_price,
                            status=excluded.status,
                            updated_at_ms=excluded.updated_at_ms""",
                        (
                            owner_id,
                            account_key,
                            okey,
                            ord_item.client_order_id,
                            ord_item.order_id,
                            ord_item.symbol,
                            ord_item.side,
                            ord_item.order_type,
                            float(ord_item.quantity),
                            float(ord_item.filled_quantity),
                            float(ord_item.price or 0.0),
                            ord_item.status,
                            now_ms,
                        ),
                    )

                for okey, prev_ord in existing_ord_by_key.items():
                    if okey not in seen_ord_keys:
                        orders_closed += 1
                        final_status = "CANCELLED"
                        cid = str(prev_ord["client_order_id"] or "")
                        disc_kind: DiscrepancyKind = "GHOST_ORDER"
                        if callable(reconcile_fn) and cid:
                            rec = reconcile_fn(cid, str(prev_ord["symbol"]))
                            if rec is not None:
                                final_status = rec.status
                                if rec.status == "FILLED":
                                    disc_kind = "EXTERNAL_FILL"
                                if rec.status in ("FILLED", "PARTIAL", "CANCELLED"):
                                    if self._update_idempotency_tx(
                                        db, owner_id, account_key, cid, rec, create_if_missing=False
                                    ):
                                        reconciled_unknown += 1
                        discrepancies.append(
                            ReconciliationDiscrepancy(
                                kind=disc_kind,
                                entity_type="ORDER",
                                entity_id=okey,
                                symbol=str(prev_ord["symbol"]),
                                strategy_id=None,
                                local_value={"status": str(prev_ord["status"])},
                                broker_value={"status": final_status},
                                action_taken=f"synced_order_as_{final_status}",
                                severity="WARNING",
                            ).payload()
                        )
                        db.execute(
                            """UPDATE algo_reconciled_orders
                            SET status=?, updated_at_ms=?
                            WHERE owner_id=? AND account_key=? AND order_key=?""",
                            (final_status, now_ms, owner_id, account_key, okey),
                        )

                self._snapshot_epochs[key] = epoch_before + 1

            latency_ms = round((time.perf_counter() - started) * 1000.0, 3)
            return {
                "ownerId": owner_id,
                "accountKey": account_key,
                "reconciledUnknown": reconciled_unknown,
                "positionsOpened": positions_opened,
                "positionsUpdated": positions_updated,
                "positionsClosed": positions_closed,
                "openPositionsCount": len(broker_positions),
                "ordersSynced": orders_synced,
                "ordersClosed": orders_closed,
                "openOrdersCount": len(broker_orders),
                "discrepancies": discrepancies,
                "latencyMs": latency_ms,
            }

    def get_state(self, owner_id: str, account_key: str | None = None) -> dict[str, Any]:
        with workspace_connection() as db:
            _init_reconciler_tables(db)
            if account_key:
                pos_rows = db.execute(
                    """SELECT * FROM algo_reconciled_positions
                    WHERE owner_id=? AND account_key=? ORDER BY updated_at_ms DESC""",
                    (owner_id, account_key),
                ).fetchall()
                ord_rows = db.execute(
                    """SELECT * FROM algo_reconciled_orders
                    WHERE owner_id=? AND account_key=? ORDER BY updated_at_ms DESC""",
                    (owner_id, account_key),
                ).fetchall()
                evt_rows = db.execute(
                    """SELECT * FROM algo_reconciled_events
                    WHERE owner_id=? AND account_key=? ORDER BY created_at_ms DESC LIMIT 50""",
                    (owner_id, account_key),
                ).fetchall()
            else:
                pos_rows = db.execute(
                    """SELECT * FROM algo_reconciled_positions
                    WHERE owner_id=? ORDER BY updated_at_ms DESC""",
                    (owner_id,),
                ).fetchall()
                ord_rows = db.execute(
                    """SELECT * FROM algo_reconciled_orders
                    WHERE owner_id=? ORDER BY updated_at_ms DESC""",
                    (owner_id,),
                ).fetchall()
                evt_rows = db.execute(
                    """SELECT * FROM algo_reconciled_events
                    WHERE owner_id=? ORDER BY created_at_ms DESC LIMIT 50""",
                    (owner_id,),
                ).fetchall()

        return {
            "positions": [
                {
                    "accountKey": r["account_key"],
                    "positionKey": r["position_key"],
                    "symbol": r["symbol"],
                    "side": r["side"],
                    "quantity": float(r["quantity"]),
                    "entryPrice": float(r["entry_price"]),
                    "currentPrice": float(r["current_price"]),
                    "stopLoss": r["stop_loss"],
                    "takeProfit": r["take_profit"],
                    "status": r["status"],
                    "closeReason": r["close_reason"],
                    "realizedPnl": float(r["realized_pnl"]),
                    "updatedAtMs": int(r["updated_at_ms"]),
                }
                for r in pos_rows
            ],
            "orders": [
                {
                    "accountKey": r["account_key"],
                    "orderKey": r["order_key"],
                    "clientOrderId": r["client_order_id"],
                    "brokerOrderId": r["broker_order_id"],
                    "symbol": r["symbol"],
                    "side": r["side"],
                    "orderType": r["order_type"],
                    "quantity": float(r["quantity"]),
                    "filledQuantity": float(r["filled_quantity"]),
                    "avgFillPrice": float(r["avg_fill_price"]),
                    "status": r["status"],
                    "updatedAtMs": int(r["updated_at_ms"]),
                }
                for r in ord_rows
            ],
            "recentEvents": [
                {
                    "accountKey": r["account_key"],
                    "eventKey": r["event_key"],
                    "eventType": r["event_type"],
                    "symbol": r["symbol"],
                    "payload": json.loads(r["payload_json"]),
                    "latencyMs": float(r["latency_ms"]),
                    "createdAtMs": int(r["created_at_ms"]),
                }
                for r in evt_rows
            ],
            "sequenceGaps": {
                f"{oid}:{akey}": cnt
                for (oid, akey), cnt in self._sequence_gaps.items()
                if oid == owner_id and (account_key is None or akey == account_key)
            },
        }
