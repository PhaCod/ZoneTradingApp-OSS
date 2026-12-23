"""ExecutionRouter: 6-step unified execution pipeline + proposal executor."""

from __future__ import annotations

import hashlib
import json
import logging
import math
import sqlite3
import threading
import time
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any

from fastapi import HTTPException

from BE import agent_auth, agent_proposals, agent_risk
from BE.workspace_storage import connection as workspace_connection
from zonetrading_sdk.connectors.base import BrokerConnector
from zonetrading_sdk.errors import (
    BrokerUnavailableError,
    CanonicalBrokerError,
    CapabilityUnsupportedError,
    InvalidQuantityError,
    OrderUnknownError,
    RateLimitedError,
    StopsTooCloseError,
    TradeModeMismatchError,
)
from zonetrading_sdk.execution.autonomous import (
    AutonomousExecutionGuard,
    default_autonomous_guard,
)
from zonetrading_sdk.execution.registry import ConnectorRegistry
from zonetrading_sdk.models import (
    AccountSnapshot,
    ExecutionReceipt,
    OrderModifyRequest,
    OrderRequest,
    SymbolSpec,
)

logger = logging.getLogger("ZoneTradingSDK")

DEFAULT_RATE_LIMIT_PER_SEC = 10.0
DEFAULT_RATE_LIMIT_BURST = 20.0


class TokenBucketRateLimiter:
    """Thread-safe per-account token bucket rate limiter."""

    def __init__(
        self,
        *,
        rate_per_sec: float = DEFAULT_RATE_LIMIT_PER_SEC,
        burst: float = DEFAULT_RATE_LIMIT_BURST,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self._rate = max(0.001, float(rate_per_sec))
        self._burst = max(1.0, float(burst))
        self._clock = clock or time.monotonic
        self._buckets: dict[str, tuple[float, float]] = {}
        self._lock = threading.Lock()

    def acquire(self, account_key: str, cost: float = 1.0) -> None:
        now = self._clock()
        with self._lock:
            tokens, last = self._buckets.get(account_key, (self._burst, now))
            elapsed = max(0.0, now - last)
            tokens = min(self._burst, tokens + elapsed * self._rate)
            if tokens < cost:
                retry_after = max(0.05, (cost - tokens) / self._rate)
                self._buckets[account_key] = (tokens, now)
                raise RateLimitedError(
                    f"Rate limit exceeded for account '{account_key}'.",
                    retry_after=retry_after,
                    extra={"accountKey": account_key},
                )
            self._buckets[account_key] = (tokens - cost, now)


def _init_sdk_tables(db: Any) -> None:
    try:
        db.execute("PRAGMA journal_mode=WAL")
    except Exception:
        pass
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS execution_idempotency (
            owner_id TEXT NOT NULL,
            account_key TEXT NOT NULL,
            client_order_id TEXT NOT NULL,
            fingerprint TEXT NOT NULL,
            status TEXT NOT NULL,
            receipt_json TEXT,
            error_code TEXT,
            error_message TEXT,
            status_code INTEGER,
            updated_at REAL NOT NULL,
            PRIMARY KEY(owner_id, account_key, client_order_id)
        );

        CREATE TABLE IF NOT EXISTS order_audit_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            request_id TEXT NOT NULL,
            login INTEGER NOT NULL,
            server TEXT NOT NULL,
            trade_mode TEXT,
            action TEXT NOT NULL,
            symbol TEXT,
            side TEXT,
            quantity REAL,
            price REAL,
            status TEXT NOT NULL,
            retcode INTEGER,
            ticket TEXT,
            latency_ms INTEGER NOT NULL,
            detail TEXT,
            created_at REAL NOT NULL
        );
        """
    )


def _order_fingerprint(account_key: str, req: OrderRequest) -> str:
    canonical = json.dumps(
        {
            "accountKey": account_key,
            "symbol": req.symbol,
            "side": req.side,
            "orderType": req.order_type,
            "quantity": req.quantity,
            "price": req.price,
            "stopLoss": req.stop_loss,
            "takeProfit": req.take_profit,
            "expectedTradeMode": req.expected_trade_mode,
            "reduceOnly": req.reduce_only,
        },
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _is_step_aligned(value: float, step: float, tol: float = 1e-6) -> bool:
    if step <= 0:
        return True
    ratio = value / step
    return abs(ratio - round(ratio)) <= tol


def _parse_numeric_login(account_id: str) -> int:
    try:
        return int(account_id)
    except (TypeError, ValueError):
        return 0


def _write_order_audit_row(
    *,
    request_id: str,
    account_id: str,
    account_key: str,
    trade_mode: str | None,
    action: str,
    symbol: str | None,
    side: str | None,
    quantity: float | None,
    price: float | None,
    status: str,
    retcode: int | None,
    ticket: str | None,
    latency_ms: int,
    detail: str | None = None,
) -> None:
    try:
        with workspace_connection() as db:
            _init_sdk_tables(db)
            db.execute(
                """INSERT INTO order_audit_log(
                    request_id, login, server, trade_mode, action, symbol, side,
                    quantity, price, status, retcode, ticket, latency_ms, detail, created_at
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    request_id,
                    _parse_numeric_login(account_id),
                    account_key,
                    trade_mode,
                    action,
                    symbol,
                    side,
                    quantity,
                    price,
                    status,
                    retcode,
                    ticket,
                    latency_ms,
                    detail,
                    time.time(),
                ),
            )
    except Exception:
        logger.exception("Failed to write order_audit_log for request %s", request_id)


class ExecutionRouter:
    """Unified 6-step execution router across all registered BrokerConnectors."""

    def __init__(
        self,
        registry: ConnectorRegistry,
        *,
        rate_limiter: TokenBucketRateLimiter | None = None,
        rate_per_sec: float = DEFAULT_RATE_LIMIT_PER_SEC,
        burst: float = DEFAULT_RATE_LIMIT_BURST,
        protections: Any | None = None,
        autonomous_guard: AutonomousExecutionGuard | None = None,
        instrument_registry: Any | None = None,
        news_blackout: Any | None = None,
        oms: Any | None = None,
        event_store: Any | None = None,
    ) -> None:
        self.registry = registry
        self.rate_limiter = rate_limiter or TokenBucketRateLimiter(
            rate_per_sec=rate_per_sec, burst=burst
        )
        self.protections = protections
        self.autonomous_guard = autonomous_guard or default_autonomous_guard()
        self.instrument_registry = instrument_registry
        self.news_blackout = news_blackout
        self.oms = oms
        self.event_store = event_store

    def _oms_on_submit(
        self, owner_id: str, account_key: str, req: OrderRequest
    ) -> None:
        if self.oms is None and self.event_store is None:
            return
        from zonetrading_sdk.execution.oms import OMSOrderState
        from zonetrading_sdk.runtime.events import OrderEvent

        now_ns = time.time_ns()
        if self.oms is not None:
            self.oms.register_order(
                client_order_id=req.client_order_id,
                symbol=req.symbol,
                side=req.side,
                order_type=req.order_type,
                quantity=req.quantity,
                owner_id=owner_id,
                account_key=account_key,
                strategy_id=req.strategy_id,
                price=req.price,
                stop_loss=req.stop_loss,
                take_profit=req.take_profit,
                ts_ns=now_ns,
            )
            self.oms.transition(
                req.client_order_id,
                OMSOrderState.SUBMITTED,
                ts_ns=now_ns,
                raise_on_invalid=False,
            )
        if self.event_store is not None:
            self.event_store.append_order_event(
                OrderEvent(
                    order_id="",
                    client_order_id=req.client_order_id,
                    symbol=req.symbol,
                    side=req.side,
                    order_type=req.order_type,
                    status="PENDING",
                    quantity=req.quantity,
                    filled_qty=0.0,
                    avg_fill_price=0.0,
                    ts_event_ns=now_ns,
                    ts_init_ns=now_ns,
                    strategy_id=req.strategy_id,
                ),
                owner_id=owner_id,
                account_key=account_key,
                oms_state=OMSOrderState.SUBMITTED,
                price=req.price,
                stop_loss=req.stop_loss,
                take_profit=req.take_profit,
            )

    def _oms_on_receipt(
        self,
        owner_id: str,
        account_key: str,
        req: OrderRequest,
        receipt: ExecutionReceipt,
    ) -> None:
        if self.oms is None and self.event_store is None:
            return
        from zonetrading_sdk.execution.oms import (
            OMSOrderState,
            normalize_oms_state,
            oms_state_to_order_status,
        )
        from zonetrading_sdk.runtime.events import OrderEvent

        now_ns = time.time_ns()
        target = normalize_oms_state(receipt.status)
        if target == OMSOrderState.SUBMITTED:
            target = OMSOrderState.ACCEPTED
        if self.oms is not None:
            self.oms.transition(
                req.client_order_id,
                target,
                broker_order_id=receipt.broker_order_id or None,
                filled_qty=receipt.filled_qty
                if target in (OMSOrderState.PARTIALLY_FILLED, OMSOrderState.FILLED)
                else None,
                avg_fill_price=receipt.avg_fill_price or None,
                commission=receipt.commission,
                reason=receipt.message,
                ts_ns=now_ns,
                raise_on_invalid=False,
            )
        if self.event_store is not None:
            self.event_store.append_order_event(
                OrderEvent(
                    order_id=str(receipt.broker_order_id or ""),
                    client_order_id=req.client_order_id,
                    symbol=req.symbol,
                    side=req.side,
                    order_type=req.order_type,
                    status=oms_state_to_order_status(target),
                    quantity=req.quantity,
                    filled_qty=receipt.filled_qty,
                    avg_fill_price=receipt.avg_fill_price,
                    ts_event_ns=now_ns,
                    ts_init_ns=now_ns,
                    strategy_id=req.strategy_id,
                    commission=receipt.commission,
                    reason=receipt.message,
                ),
                owner_id=owner_id,
                account_key=account_key,
                oms_state=target,
                price=req.price,
                stop_loss=req.stop_loss,
                take_profit=req.take_profit,
            )

    def _oms_on_rejected(
        self,
        owner_id: str,
        account_key: str,
        req: OrderRequest,
        reason: str,
    ) -> None:
        if self.oms is None and self.event_store is None:
            return
        from zonetrading_sdk.execution.oms import OMSOrderState
        from zonetrading_sdk.runtime.events import OrderEvent

        now_ns = time.time_ns()
        if self.oms is not None:
            self.oms.transition(
                req.client_order_id,
                OMSOrderState.REJECTED,
                reason=reason,
                ts_ns=now_ns,
                raise_on_invalid=False,
            )
        if self.event_store is not None:
            self.event_store.append_order_event(
                OrderEvent(
                    order_id="",
                    client_order_id=req.client_order_id,
                    symbol=req.symbol,
                    side=req.side,
                    order_type=req.order_type,
                    status="REJECTED",
                    quantity=req.quantity,
                    filled_qty=0.0,
                    avg_fill_price=0.0,
                    ts_event_ns=now_ns,
                    ts_init_ns=now_ns,
                    strategy_id=req.strategy_id,
                    reason=reason,
                ),
                owner_id=owner_id,
                account_key=account_key,
                oms_state=OMSOrderState.REJECTED,
            )

    def _oms_on_cancel(
        self,
        owner_id: str,
        account_key: str,
        order_id: str,
        receipt: ExecutionReceipt,
    ) -> None:
        if self.oms is None and self.event_store is None:
            return
        from zonetrading_sdk.execution.oms import OMSOrderState
        from zonetrading_sdk.runtime.events import OrderEvent

        now_ns = time.time_ns()
        order = self.oms.resolve_order(order_id) if self.oms is not None else None
        if order is not None and self.oms is not None:
            self.oms.transition(
                order.client_order_id,
                OMSOrderState.PENDING_CANCEL,
                ts_ns=now_ns,
                raise_on_invalid=False,
            )
            self.oms.transition(
                order.client_order_id,
                OMSOrderState.CANCELED,
                reason=receipt.message or "cancelled",
                ts_ns=now_ns,
                raise_on_invalid=False,
            )
        if self.event_store is not None and order is not None:
            self.event_store.append_order_event(
                OrderEvent(
                    order_id=str(order.broker_order_id or order_id),
                    client_order_id=order.client_order_id,
                    symbol=order.symbol,
                    side=order.side,
                    order_type=order.order_type,
                    status="CANCELLED",
                    quantity=order.quantity,
                    filled_qty=order.filled_qty,
                    avg_fill_price=order.avg_fill_price,
                    ts_event_ns=now_ns,
                    ts_init_ns=now_ns,
                    strategy_id=order.strategy_id,
                    reason=receipt.message or "cancelled",
                ),
                owner_id=owner_id,
                account_key=account_key,
                oms_state=OMSOrderState.CANCELED,
            )

    def _require_connector(self, account_key: str) -> BrokerConnector:
        connector = self.registry.get(account_key)
        if connector is None:
            raise BrokerUnavailableError(
                f"No broker connector registered for '{account_key}'.",
                extra={"accountKey": account_key},
            )
        return connector

    def _validate_symbol_spec(
        self,
        connector: BrokerConnector,
        spec: SymbolSpec,
        req: OrderRequest,
    ) -> None:
        qty = req.quantity
        if (
            not isinstance(qty, (int, float))
            or isinstance(qty, bool)
            or not math.isfinite(float(qty))
            or float(qty) <= 0
        ):
            raise InvalidQuantityError(
                f"Quantity must be a positive finite number (got {qty})."
            )
        if float(qty) < spec.min_qty - 1e-9 or float(qty) > spec.max_qty + 1e-9:
            raise InvalidQuantityError(
                f"Quantity {qty} is outside [{spec.min_qty}, {spec.max_qty}] for {spec.symbol}.",
                extra={
                    "symbol": spec.symbol,
                    "minQty": spec.min_qty,
                    "maxQty": spec.max_qty,
                },
            )
        if not _is_step_aligned(float(qty), spec.qty_step):
            raise InvalidQuantityError(
                f"Quantity {qty} does not match qty_step {spec.qty_step} for {spec.symbol}.",
                extra={"symbol": spec.symbol, "qtyStep": spec.qty_step},
            )

        if req.order_type in ("LIMIT", "STOP"):
            if (
                req.price is None
                or not math.isfinite(float(req.price))
                or float(req.price) <= 0
            ):
                raise InvalidQuantityError(
                    f"{req.order_type} order requires a positive finite price."
                )

        if req.price is not None:
            price = float(req.price)
            if not math.isfinite(price) or price <= 0:
                raise InvalidQuantityError("Order price must be positive and finite.")
            if spec.tick_size > 0 and not _is_step_aligned(price, spec.tick_size, tol=1e-5):
                raise InvalidQuantityError(
                    f"Price {price} does not match tick_size {spec.tick_size} for {spec.symbol}.",
                    extra={"symbol": spec.symbol, "tickSize": spec.tick_size},
                )
            if (
                spec.price_band_low is not None
                and price < spec.price_band_low - 1e-9
            ) or (
                spec.price_band_high is not None
                and price > spec.price_band_high + 1e-9
            ):
                raise InvalidQuantityError(
                    f"Price {price} is outside allowed price band [{spec.price_band_low}, {spec.price_band_high}] for {spec.symbol}.",
                    code="PRICE_OUT_OF_BAND",
                    extra={
                        "symbol": spec.symbol,
                        "priceBandLow": spec.price_band_low,
                        "priceBandHigh": spec.price_band_high,
                    },
                )

        # Validate stop_loss / take_profit against stops_level & tick_size.
        reference: float | None = float(req.price) if req.price is not None else None
        if reference is None and (req.stop_loss is not None or req.take_profit is not None):
            ref_fn = getattr(connector, "get_reference_price", None)
            if callable(ref_fn):
                reference = ref_fn(req.symbol)

        sign = 1 if req.side == "BUY" else -1
        for label, value, direction in (
            ("stop_loss", req.stop_loss, -1),
            ("take_profit", req.take_profit, 1),
        ):
            if value is None:
                continue
            val = float(value)
            if not math.isfinite(val) or val <= 0:
                raise StopsTooCloseError(f"{label} must be a positive finite price.")
            if spec.tick_size > 0 and not _is_step_aligned(val, spec.tick_size, tol=1e-5):
                raise StopsTooCloseError(
                    f"{label} {val} does not match tick_size {spec.tick_size}."
                )
            if reference is not None:
                delta = (val - reference) * sign * direction
                if delta <= 0:
                    raise StopsTooCloseError(
                        f"{label} ({val}) is on the wrong side of reference price ({reference})."
                    )
                if spec.stops_level > 0 and abs(val - reference) < spec.stops_level - 1e-9:
                    raise StopsTooCloseError(
                        f"{label} ({val}) is within minimum stops_level ({spec.stops_level}) of {reference}.",
                        extra={
                            "symbol": spec.symbol,
                            "stopsLevel": spec.stops_level,
                        },
                    )

    def _run_risk_gate(
        self,
        owner_id: str,
        connector: BrokerConnector,
        account: AccountSnapshot,
        req: OrderRequest,
        *,
        actor_type: str,
        actor_id: str,
        account_key: str,
    ) -> None:
        if req.reduce_only:
            return
        policy = agent_risk.get_policy(owner_id)
        try:
            open_positions_count = len(connector.get_positions())
        except Exception:
            open_positions_count = 0
        daily_drawdown_pct = (
            max(0.0, (-account.unrealized_pnl / account.balance) * 100.0)
            if account.balance > 0
            else 0.0
        )
        order_dict: dict[str, Any] = {
            "action": "place",
            "symbol": req.symbol,
            "side": req.side,
            "orderKind": req.order_type,
            "kind": req.order_type,
            "quantity": req.quantity,
            "price": req.price,
            "stopLoss": req.stop_loss,
            "takeProfit": req.take_profit,
        }
        if account.trade_mode == "PAPER":
            risk_check = agent_risk.evaluate_paper_order(
                policy,
                order_dict,
                open_positions_count=open_positions_count,
                daily_drawdown_pct=daily_drawdown_pct,
            )
        else:
            risk_check = agent_risk.evaluate_live_order(
                policy,
                order_dict,
                open_positions_count=open_positions_count,
                daily_drawdown_pct=daily_drawdown_pct,
                for_execution=True,
            )

        if not risk_check["passed"]:
            agent_proposals.record_audit(
                owner_id,
                actor_type=actor_type,
                actor_id=actor_id,
                action="sdk.order.submit",
                resource_id=req.client_order_id,
                status="rejected",
                request_summary={
                    "accountKey": account_key,
                    "clientOrderId": req.client_order_id,
                    "symbol": req.symbol,
                    "side": req.side,
                    "quantity": req.quantity,
                },
                response_summary={
                    "code": agent_auth.AGENT_RISK_REJECTED,
                    "violations": risk_check["violations"],
                },
            )
            raise HTTPException(
                422,
                {
                    "code": agent_auth.AGENT_RISK_REJECTED,
                    "message": "Order rejected by Risk Gate.",
                    "violations": risk_check["violations"],
                },
            )

    def has_completed_idempotency(
        self, owner_id: str, account_key: str, client_order_id: str
    ) -> bool:
        """Return True if ``client_order_id`` already has a COMPLETED cached receipt."""
        with workspace_connection() as db:
            _init_sdk_tables(db)
            row = db.execute(
                """SELECT status, receipt_json FROM execution_idempotency
                WHERE owner_id=? AND account_key=? AND client_order_id=?""",
                (owner_id, account_key, client_order_id),
            ).fetchone()
            return bool(
                row is not None
                and row["status"] == "COMPLETED"
                and row["receipt_json"]
            )

    def _idempotency_begin(
        self,
        owner_id: str,
        account_key: str,
        client_order_id: str,
        fingerprint: str,
        connector: BrokerConnector,
        symbol: str,
    ) -> ExecutionReceipt | None:
        """Reserve ``PENDING_SEND`` or return cached receipt; raises 409 on conflict."""

        with workspace_connection() as db:
            _init_sdk_tables(db)
            db.execute("BEGIN IMMEDIATE")
            row = db.execute(
                """SELECT fingerprint, status, receipt_json, error_code, error_message, status_code
                FROM execution_idempotency
                WHERE owner_id=? AND account_key=? AND client_order_id=?""",
                (owner_id, account_key, client_order_id),
            ).fetchone()
            if row is not None:
                if row["fingerprint"] != fingerprint:
                    raise CanonicalBrokerError(
                        "client_order_id was already used for a different order.",
                        code="IDEMPOTENCY_CONFLICT",
                        status_code=409,
                    )
                if row["status"] == "COMPLETED" and row["receipt_json"]:
                    return ExecutionReceipt.from_payload(json.loads(row["receipt_json"]))
                if row["status"] in ("PENDING_SEND", "UNKNOWN"):
                    reconcile_fn = getattr(connector, "reconcile_order", None)
                    if callable(reconcile_fn):
                        reconciled = reconcile_fn(client_order_id, symbol)
                        if reconciled is not None:
                            db.execute(
                                """UPDATE execution_idempotency
                                SET status='COMPLETED', receipt_json=?, error_code=NULL,
                                    error_message=NULL, status_code=200, updated_at=?
                                WHERE owner_id=? AND account_key=? AND client_order_id=?""",
                                (
                                    json.dumps(reconciled.payload(), allow_nan=False),
                                    time.time(),
                                    owner_id,
                                    account_key,
                                    client_order_id,
                                ),
                            )
                            return reconciled
                    raise OrderUnknownError(
                        row["error_message"]
                        or "Previous order status is unknown; reconcile before retrying."
                    )
                # Previous attempt was explicitly REJECTED with the same fingerprint.
                raise CanonicalBrokerError(
                    row["error_message"] or "Previous order attempt was rejected.",
                    code=row["error_code"] or "BROKER_REJECTED",
                    status_code=int(row["status_code"] or 400),
                )

            db.execute(
                """INSERT INTO execution_idempotency(
                    owner_id, account_key, client_order_id, fingerprint, status,
                    receipt_json, error_code, error_message, status_code, updated_at
                ) VALUES(?, ?, ?, ?, 'PENDING_SEND', NULL, NULL, NULL, NULL, ?)""",
                (owner_id, account_key, client_order_id, fingerprint, time.time()),
            )
            return None

    def _idempotency_delete(
        self, owner_id: str, account_key: str, client_order_id: str
    ) -> None:
        with workspace_connection() as db:
            _init_sdk_tables(db)
            db.execute(
                """DELETE FROM execution_idempotency
                WHERE owner_id=? AND account_key=? AND client_order_id=? AND status='PENDING_SEND'""",
                (owner_id, account_key, client_order_id),
            )

    def _idempotency_finish(
        self,
        owner_id: str,
        account_key: str,
        client_order_id: str,
        *,
        status: str,
        receipt: ExecutionReceipt | None = None,
        error: CanonicalBrokerError | None = None,
    ) -> None:
        with workspace_connection() as db:
            _init_sdk_tables(db)
            db.execute(
                """UPDATE execution_idempotency
                SET status=?, receipt_json=?, error_code=?, error_message=?, status_code=?, updated_at=?
                WHERE owner_id=? AND account_key=? AND client_order_id=?""",
                (
                    status,
                    json.dumps(receipt.payload(), allow_nan=False)
                    if receipt is not None
                    else None,
                    error.code if error is not None else None,
                    str(error) if error is not None else None,
                    error.status_code if error is not None else 200,
                    time.time(),
                    owner_id,
                    account_key,
                    client_order_id,
                ),
            )

    def submit_order(
        self,
        owner_id: str,
        account_key: str,
        req: OrderRequest,
        *,
        actor_type: str = "human",
        actor_id: str | None = None,
        bot_id: str | None = None,
        autonomy_mode: str | None = None,
    ) -> ExecutionReceipt:
        """Execute the 6-step order submission pipeline."""

        resolved_actor_id = str(actor_id or owner_id)
        is_bot = actor_type == "bot" or bot_id is not None
        resolved_bot_id = str(bot_id or resolved_actor_id)
        pipeline_started = time.monotonic()

        # Issue #56: Reject ambiguous bare symbols when InstrumentRegistry is attached
        if self.instrument_registry is not None:
            self.instrument_registry.resolve(req.symbol)

        # Fast-path Kill Switch check for bots BEFORE touching connector (< 1ms)
        if is_bot and not req.reduce_only and self.autonomous_guard.is_kill_switch_active(owner_id):
            err = CanonicalBrokerError(
                "Emergency kill switch is active; all new bot orders are blocked.",
                code="kill_switch_active",
                status_code=423,
                extra={"ownerId": owner_id, "botId": resolved_bot_id},
            )
            _write_order_audit_row(
                request_id=req.client_order_id,
                account_id="0",
                account_key=account_key,
                trade_mode=req.expected_trade_mode,
                action="sdk.order.submit",
                symbol=req.symbol,
                side=req.side,
                quantity=req.quantity,
                price=req.price,
                status="blocked",
                retcode=423,
                ticket=None,
                latency_ms=int((time.monotonic() - pipeline_started) * 1000),
                detail=json.dumps(
                    {
                        "actor_type": "bot",
                        "bot_id": resolved_bot_id,
                        "autonomy_mode": autonomy_mode or "AUTONOMOUS",
                        "code": err.code,
                        "message": str(err),
                    }
                ),
            )
            raise err

        # Step 1: Connector lookup + expected_trade_mode + capabilities check
        connector = self._require_connector(account_key)
        account = connector.get_account_snapshot()
        if req.expected_trade_mode != account.trade_mode:
            raise TradeModeMismatchError(
                f"Expected trade_mode '{req.expected_trade_mode}', but account '{account_key}' is '{account.trade_mode}'.",
                extra={
                    "expectedTradeMode": req.expected_trade_mode,
                    "actualTradeMode": account.trade_mode,
                    "accountKey": account_key,
                },
            )

        caps = connector.capabilities()
        if req.order_type == "LIMIT" and not caps.supports_limit_orders:
            raise CapabilityUnsupportedError(
                f"Connector '{account_key}' does not support LIMIT orders."
            )
        if req.order_type == "STOP" and not caps.supports_stop_orders:
            raise CapabilityUnsupportedError(
                f"Connector '{account_key}' does not support STOP orders."
            )
        if req.side == "SELL" and not req.reduce_only and not caps.supports_short:
            raise CapabilityUnsupportedError(
                f"Connector '{account_key}' does not support opening SHORT positions."
            )

        # Step 2: Pre-trade validation against SymbolSpec
        spec = connector.get_symbol_spec(req.symbol)
        self._validate_symbol_spec(connector, spec, req)

        # Step 3: Autonomous Guard (#40) + Pluggable Protections (#46) + Unified Risk Gate
        policy = agent_risk.get_policy(owner_id)
        if is_bot:
            daily_dd_pct = (
                max(0.0, (-account.unrealized_pnl / account.balance) * 100.0)
                if account.balance > 0
                else 0.0
            )
            try:
                self.autonomous_guard.check_pre_trade(
                    owner_id,
                    resolved_bot_id,
                    max_orders_per_minute=getattr(policy, "max_orders_per_minute", 20),
                    max_orders_per_day=getattr(policy, "max_orders_per_day", 200),
                    max_daily_drawdown_pct=policy.max_daily_drawdown_pct,
                    daily_drawdown_pct=daily_dd_pct,
                    reduce_only=bool(req.reduce_only),
                )
            except CanonicalBrokerError as guard_err:
                _write_order_audit_row(
                    request_id=req.client_order_id,
                    account_id=account.account_id,
                    account_key=account_key,
                    trade_mode=account.trade_mode,
                    action="sdk.order.submit",
                    symbol=req.symbol,
                    side=req.side,
                    quantity=req.quantity,
                    price=req.price,
                    status="blocked",
                    retcode=guard_err.status_code,
                    ticket=None,
                    latency_ms=int((time.monotonic() - pipeline_started) * 1000),
                    detail=json.dumps(
                        {
                            "actor_type": "bot",
                            "bot_id": resolved_bot_id,
                            "autonomy_mode": autonomy_mode or getattr(policy, "autonomy_mode", "APPROVAL_REQUIRED"),
                            "code": guard_err.code,
                            "message": str(guard_err),
                        }
                    ),
                )
                raise

        if self.protections is not None:
            lock = self.protections.check_entry(
                req.symbol, reduce_only=bool(req.reduce_only)
            )
            if lock is not None:
                raise CanonicalBrokerError(
                    lock.reason,
                    code="PROTECTION_LOCKED",
                    status_code=422,
                    extra={
                        "protection": lock.protection_name,
                        "scope": lock.scope,
                        "violations": [lock.payload()],
                    },
                )

        if self.news_blackout is not None:
            decision = self.news_blackout.check_order(
                req.symbol, reduce_only=bool(req.reduce_only)
            )
            if getattr(decision, "blocked", False):
                extra = (
                    decision.payload()
                    if hasattr(decision, "payload") and callable(decision.payload)
                    else {"symbol": req.symbol}
                )
                raise CanonicalBrokerError(
                    str(
                        getattr(decision, "reason", "")
                        or "Order blocked by News Blackout Risk Filter."
                    ),
                    code="NEWS_BLACKOUT_ACTIVE",
                    status_code=423,
                    extra=extra,
                )

        self._run_risk_gate(
            owner_id,
            connector,
            account,
            req,
            actor_type=actor_type,
            actor_id=resolved_actor_id,
            account_key=account_key,
        )

        # Step 4: Persistent SQLite idempotency (BEGIN IMMEDIATE)
        fingerprint = _order_fingerprint(account_key, req)
        cached = self._idempotency_begin(
            owner_id, account_key, req.client_order_id, fingerprint, connector, req.symbol
        )
        if cached is not None:
            return cached

        # Step 5: Per-account Token-Bucket Rate Limiter
        try:
            self.rate_limiter.acquire(account_key)
        except RateLimitedError:
            self._idempotency_delete(owner_id, account_key, req.client_order_id)
            raise

        # Step 6: Dispatch -> Reconcile on OrderUnknownError -> Persist -> Audit
        dispatch_req = req
        if req.strategy_id:
            clean_sid = "".join(c for c in str(req.strategy_id) if c.isalnum() or c == "_")
            if not clean_sid.startswith("str_"):
                clean_sid = f"str_{clean_sid}"
            short_seq = "".join(c for c in str(req.client_order_id)[-6:] if c.isalnum())
            tag = f"zt:{clean_sid[:18]}:{short_seq}"[:31] if short_seq else f"zt:{clean_sid[:28]}"[:31]
            dispatch_req = OrderRequest(
                client_order_id=req.client_order_id if f"zt:{clean_sid[:12]}" in req.client_order_id else tag,
                symbol=req.symbol,
                side=req.side,
                order_type=req.order_type,
                quantity=req.quantity,
                price=req.price,
                stop_loss=req.stop_loss,
                take_profit=req.take_profit,
                expected_trade_mode=req.expected_trade_mode,
                reduce_only=req.reduce_only,
                comment=tag,
                strategy_id=req.strategy_id,
                strategy_version_id=req.strategy_version_id,
                deployment_id=req.deployment_id,
            )
        started = time.monotonic()
        self._oms_on_submit(owner_id, account_key, req)
        receipt: ExecutionReceipt | None = None
        try:
            receipt = connector.place_order(dispatch_req)
        except OrderUnknownError as unknown_err:
            reconcile_fn = getattr(connector, "reconcile_order", None)
            if callable(reconcile_fn):
                receipt = reconcile_fn(req.client_order_id, req.symbol)
            if receipt is None:
                latency_ms = int((time.monotonic() - started) * 1000)
                self._idempotency_finish(
                    owner_id,
                    account_key,
                    req.client_order_id,
                    status="UNKNOWN",
                    error=unknown_err,
                )
                self._record_execution_audit(
                    owner_id=owner_id,
                    actor_type=actor_type,
                    actor_id=resolved_actor_id,
                    account=account,
                    account_key=account_key,
                    action="sdk.order.submit",
                    request_id=req.client_order_id,
                    symbol=req.symbol,
                    side=req.side,
                    quantity=req.quantity,
                    price=req.price,
                    status="unknown",
                    latency_ms=latency_ms,
                    error=unknown_err,
                )
                raise
        except CanonicalBrokerError as broker_err:
            latency_ms = int((time.monotonic() - started) * 1000)
            if is_bot:
                self.autonomous_guard.record_broker_reject(
                    owner_id,
                    resolved_bot_id,
                    reason=str(broker_err),
                    max_consecutive_rejects=getattr(policy, "max_consecutive_rejects", 3),
                )
            self._idempotency_finish(
                owner_id,
                account_key,
                req.client_order_id,
                status="REJECTED",
                error=broker_err,
            )
            self._oms_on_rejected(owner_id, account_key, req, str(broker_err))
            self._record_execution_audit(
                owner_id=owner_id,
                actor_type=actor_type,
                actor_id=resolved_actor_id,
                account=account,
                account_key=account_key,
                action="sdk.order.submit",
                request_id=req.client_order_id,
                symbol=req.symbol,
                side=req.side,
                quantity=req.quantity,
                price=req.price,
                status="rejected",
                latency_ms=latency_ms,
                error=broker_err,
            )
            raise

        latency_ms = receipt.latency_ms or int((time.monotonic() - started) * 1000)
        self._idempotency_finish(
            owner_id,
            account_key,
            req.client_order_id,
            status="COMPLETED",
            receipt=receipt,
        )
        self._oms_on_receipt(owner_id, account_key, req, receipt)
        self._record_execution_audit(
            owner_id=owner_id,
            actor_type=actor_type,
            actor_id=resolved_actor_id,
            account=account,
            account_key=account_key,
            action="sdk.order.submit",
            request_id=req.client_order_id,
            symbol=req.symbol,
            side=req.side,
            quantity=receipt.filled_qty or req.quantity,
            price=receipt.avg_fill_price or req.price,
            status="ok",
            latency_ms=latency_ms,
            receipt=receipt,
        )
        if req.strategy_id:
            try:
                from BE.strategy_store import record_strategy_order

                record_strategy_order(
                    owner_id,
                    strategy_id=req.strategy_id,
                    strategy_version_id=req.strategy_version_id,
                    deployment_id=req.deployment_id,
                    account_key=account_key,
                    trade_mode=str(account.trade_mode),
                    client_order_id=dispatch_req.client_order_id,
                    broker_order_id=str(receipt.broker_order_id or ""),
                    symbol=req.symbol,
                    side=req.side,
                    quantity=float(receipt.filled_qty or req.quantity),
                    entry_price=receipt.avg_fill_price or req.price,
                    status=str(receipt.status or "submitted").lower(),
                    actor_type=actor_type,
                )
            except Exception:
                pass
        return receipt

    def submit_autonomous_order(
        self,
        owner_id: str,
        account_key: str,
        req: OrderRequest,
        *,
        bot_id: str = "default-bot",
        actor_id: str | None = None,
    ) -> ExecutionReceipt:
        """Execute a bot order directly without Human-in-the-Loop when opt-in autonomy is active."""
        policy = agent_risk.get_policy(owner_id)
        mode = str(getattr(policy, "autonomy_mode", "APPROVAL_REQUIRED") or "APPROVAL_REQUIRED")
        if mode == "APPROVAL_REQUIRED":
            raise CanonicalBrokerError(
                "Autonomous Bot Mode is OFF (APPROVAL_REQUIRED). Use proposal approval or enable autonomy via Human session.",
                code="autonomy_disabled",
                status_code=403,
                extra={"autonomyMode": mode},
            )
        if mode == "AUTONOMOUS_PAPER" and req.expected_trade_mode == "LIVE":
            raise CanonicalBrokerError(
                "Account is in AUTONOMOUS_PAPER mode; LIVE orders require explicit AUTONOMOUS_LIVE opt-in.",
                code="autonomy_live_not_enabled",
                status_code=403,
                extra={"autonomyMode": mode, "expectedTradeMode": req.expected_trade_mode},
            )
        if mode == "AUTONOMOUS_LIVE" and req.expected_trade_mode == "LIVE" and not policy.allow_live_execution:
            raise CanonicalBrokerError(
                "allow_live_execution must be enabled alongside AUTONOMOUS_LIVE.",
                code="live_execution_disabled",
                status_code=403,
                extra={"autonomyMode": mode},
            )
        return self.submit_order(
            owner_id,
            account_key,
            req,
            actor_type="bot",
            actor_id=actor_id or bot_id,
            bot_id=bot_id,
            autonomy_mode=mode,
        )

    def modify_order(
        self,
        owner_id: str,
        account_key: str,
        order_id: str,
        mod: OrderModifyRequest,
        *,
        actor_type: str = "human",
        actor_id: str | None = None,
    ) -> ExecutionReceipt:
        resolved_actor_id = str(actor_id or owner_id)
        connector = self._require_connector(account_key)
        caps = connector.capabilities()
        if (mod.has_field("stop_loss") or mod.has_field("take_profit")) and not caps.supports_modify_sl_tp:
            raise CapabilityUnsupportedError(
                f"Connector '{account_key}' does not support modifying SL/TP."
            )
        account = connector.get_account_snapshot()
        self.rate_limiter.acquire(account_key)
        started = time.monotonic()
        receipt = connector.modify_order(order_id, mod)
        latency_ms = receipt.latency_ms or int((time.monotonic() - started) * 1000)
        self._record_execution_audit(
            owner_id=owner_id,
            actor_type=actor_type,
            actor_id=resolved_actor_id,
            account=account,
            account_key=account_key,
            action="sdk.order.modify",
            request_id=receipt.client_order_id,
            symbol=None,
            side=None,
            quantity=None,
            price=mod.price,
            status="ok",
            latency_ms=latency_ms,
            receipt=receipt,
        )
        return receipt

    def cancel_order(
        self,
        owner_id: str,
        account_key: str,
        order_id: str,
        *,
        actor_type: str = "human",
        actor_id: str | None = None,
    ) -> ExecutionReceipt:
        resolved_actor_id = str(actor_id or owner_id)
        connector = self._require_connector(account_key)
        account = connector.get_account_snapshot()
        self.rate_limiter.acquire(account_key)
        started = time.monotonic()
        receipt = connector.cancel_order(order_id)
        self._oms_on_cancel(owner_id, account_key, order_id, receipt)
        latency_ms = receipt.latency_ms or int((time.monotonic() - started) * 1000)
        self._record_execution_audit(
            owner_id=owner_id,
            actor_type=actor_type,
            actor_id=resolved_actor_id,
            account=account,
            account_key=account_key,
            action="sdk.order.cancel",
            request_id=receipt.client_order_id,
            symbol=None,
            side=None,
            quantity=None,
            price=None,
            status="ok",
            latency_ms=latency_ms,
            receipt=receipt,
        )
        return receipt

    def close_position(
        self,
        owner_id: str,
        account_key: str,
        position_id: str,
        quantity: float | None = None,
        *,
        actor_type: str = "human",
        actor_id: str | None = None,
    ) -> ExecutionReceipt:
        resolved_actor_id = str(actor_id or owner_id)
        connector = self._require_connector(account_key)
        caps = connector.capabilities()
        if quantity is not None and not caps.supports_partial_close:
            positions = connector.get_positions()
            pos = next((p for p in positions if p.position_id == position_id), None)
            if pos is not None and float(quantity) < pos.quantity - 1e-8:
                raise CapabilityUnsupportedError(
                    f"Connector '{account_key}' does not support partial close."
                )
        account = connector.get_account_snapshot()
        self.rate_limiter.acquire(account_key)
        started = time.monotonic()
        receipt = connector.close_position(position_id, quantity=quantity)
        latency_ms = receipt.latency_ms or int((time.monotonic() - started) * 1000)
        self._record_execution_audit(
            owner_id=owner_id,
            actor_type=actor_type,
            actor_id=resolved_actor_id,
            account=account,
            account_key=account_key,
            action="sdk.position.close",
            request_id=receipt.client_order_id,
            symbol=None,
            side=None,
            quantity=receipt.filled_qty or quantity,
            price=receipt.avg_fill_price,
            status="ok",
            latency_ms=latency_ms,
            receipt=receipt,
        )
        return receipt

    def _record_execution_audit(
        self,
        *,
        owner_id: str,
        actor_type: str,
        actor_id: str,
        account: AccountSnapshot,
        account_key: str,
        action: str,
        request_id: str,
        symbol: str | None,
        side: str | None,
        quantity: float | None,
        price: float | None,
        status: str,
        latency_ms: int,
        receipt: ExecutionReceipt | None = None,
        error: CanonicalBrokerError | None = None,
    ) -> None:
        req_summary = {
            "accountKey": account_key,
            "tradeMode": account.trade_mode,
            "clientOrderId": request_id,
            "symbol": symbol,
            "side": side,
            "quantity": quantity,
            "price": price,
        }
        if receipt is not None:
            res_summary: dict[str, Any] = {
                "brokerOrderId": receipt.broker_order_id,
                "status": receipt.status,
                "filledQty": receipt.filled_qty,
                "avgFillPrice": receipt.avg_fill_price,
                "retcode": receipt.retcode,
                "latencyMs": latency_ms,
            }
        elif error is not None:
            res_summary = error.detail()
        else:
            res_summary = {"status": status}

        proposal_actor_type = "agent" if actor_type == "bot" else actor_type
        agent_proposals.record_audit(
            owner_id,
            actor_type=proposal_actor_type,
            actor_id=actor_id,
            action=action,
            resource_id=receipt.broker_order_id if receipt else request_id,
            status=status,
            request_summary=req_summary,
            response_summary=res_summary,
        )
        _write_order_audit_row(
            request_id=request_id,
            account_id=account.account_id,
            account_key=account_key,
            trade_mode=account.trade_mode,
            action=action,
            symbol=symbol,
            side=side,
            quantity=quantity,
            price=price,
            status=status,
            retcode=receipt.retcode if receipt else None,
            ticket=receipt.broker_order_id if receipt else None,
            latency_ms=latency_ms,
            detail=receipt.message if receipt else (str(error) if error else None),
        )


def _parse_iso_utc(value: Any) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        dt = value
    elif isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        try:
            dt = datetime.fromisoformat(text)
        except ValueError:
            return None
    else:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _load_proposal_db_row(owner_id: str, proposal_id: str) -> dict[str, Any] | None:
    if not owner_id or not proposal_id:
        return None
    try:
        with workspace_connection() as db:
            row = db.execute(
                "SELECT status, decided_by, expires_at FROM agent_proposals WHERE owner_id=? AND id=?",
                (owner_id, proposal_id),
            ).fetchone()
            if row is None:
                return None
            return {
                "status": row["status"],
                "decidedBy": row["decided_by"],
                "expiresAt": row["expires_at"],
            }
    except sqlite3.OperationalError:
        return None


def _verify_proposal_for_execution(
    proposal_snapshot: dict[str, Any],
    *,
    bound_owner_id: str | None = None,
) -> None:
    """Defense-in-depth pre-dispatch verification for proposal execution."""

    proposal_id = str(proposal_snapshot.get("id") or "")
    owner_id = str(proposal_snapshot.get("ownerId") or "")

    if bound_owner_id is not None and owner_id != str(bound_owner_id):
        raise HTTPException(
            403,
            {
                "code": "proposal_owner_mismatch",
                "message": "Proposal owner does not match the bound executor owner.",
                "proposalId": proposal_id,
            },
        )

    if (
        proposal_snapshot.get("decidedByActorType") == "agent"
        or proposal_snapshot.get("actorType") == "agent"
        or proposal_snapshot.get("isAgent") is True
    ):
        raise agent_auth.agent_http_error(403, agent_auth.HUMAN_SESSION_REQUIRED)

    db_row = _load_proposal_db_row(owner_id, proposal_id)

    if "status" in proposal_snapshot:
        effective_status = proposal_snapshot.get("status")
        effective_decided_by = proposal_snapshot.get("decidedBy")
    elif db_row is not None:
        effective_status = db_row["status"]
        effective_decided_by = (
            proposal_snapshot.get("decidedBy") or db_row["decidedBy"]
        )
    else:
        effective_status = None
        effective_decided_by = proposal_snapshot.get("decidedBy")

    raw_expires_at = proposal_snapshot.get("expiresAt")
    if raw_expires_at is None and db_row is not None:
        raw_expires_at = db_row["expiresAt"]

    if effective_status != "approved":
        raise HTTPException(
            409,
            {
                "code": "proposal_not_approved",
                "message": f"Proposal must be explicitly human-approved before execution (status='{effective_status}').",
                "proposalId": proposal_id,
                "status": effective_status,
            },
        )

    if not effective_decided_by or not str(effective_decided_by).strip():
        raise HTTPException(
            409,
            {
                "code": "proposal_not_approved",
                "message": "Proposal is missing human approver (decidedBy).",
                "proposalId": proposal_id,
            },
        )

    if raw_expires_at is not None:
        expires_dt = _parse_iso_utc(raw_expires_at)
        if expires_dt is None or expires_dt <= datetime.now(timezone.utc):
            raise HTTPException(
                409,
                {
                    "code": agent_proposals.PROPOSAL_EXPIRED,
                    "message": "Proposal has expired and cannot be executed.",
                    "proposalId": proposal_id,
                },
            )


def _adjustment_leg_fingerprint(target_key: str, change: dict[str, Any]) -> str:
    canonical = json.dumps(
        {"accountKey": target_key, "change": change},
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def make_proposal_executor(
    router: ExecutionRouter,
    *,
    owner_id: str | None = None,
    default_account_key: str = "paper:default",
) -> Callable[[dict[str, Any]], dict[str, Any]]:
    """Build a ``ProposalExecutor`` compatible with ``BE.agent_proposals.approve_proposal``."""

    bound_owner_id = owner_id

    def _execute(proposal_snapshot: dict[str, Any]) -> dict[str, Any]:
        _verify_proposal_for_execution(
            proposal_snapshot, bound_owner_id=bound_owner_id
        )

        prop_owner_id = str(proposal_snapshot["ownerId"])
        proposal_id = str(proposal_snapshot["id"])
        kind = str(proposal_snapshot["kind"])
        payload = proposal_snapshot.get("payload") or {}
        account_key = str(payload.get("accountKey") or default_account_key)

        if kind == "live_order":
            connector = router.registry.get(account_key)
            if connector is None:
                raise BrokerUnavailableError(
                    f"No connector registered for '{account_key}'."
                ).to_http_exception()

            actual_mode = connector.get_account_snapshot().trade_mode
            raw_expected_mode = payload.get("expectedTradeMode")
            if raw_expected_mode is None or str(raw_expected_mode).strip() == "":
                raw_expected_mode = payload.get("tradeMode")

            if raw_expected_mode is not None and str(raw_expected_mode).strip() != "":
                expected_mode = str(raw_expected_mode).strip().upper()
            else:
                if actual_mode == "REAL":
                    raise TradeModeMismatchError(
                        f"Target account '{account_key}' is REAL; proposal payload must explicitly specify expectedTradeMode='REAL'.",
                        extra={
                            "expectedTradeMode": None,
                            "actualTradeMode": actual_mode,
                            "accountKey": account_key,
                        },
                    ).to_http_exception()
                expected_mode = actual_mode

            client_order_id = f"prop_{proposal_id}"
            was_completed = router.has_completed_idempotency(
                prop_owner_id, account_key, client_order_id
            )

            order_type = str(
                payload.get("orderKind") or payload.get("kind") or "MARKET"
            ).upper()
            side = str(payload.get("side") or "BUY").upper()
            req = OrderRequest(
                client_order_id=client_order_id,
                symbol=str(payload["symbol"]),
                side=side,  # type: ignore[arg-type]
                order_type=order_type,  # type: ignore[arg-type]
                quantity=float(payload["quantity"]),
                price=(
                    float(payload["price"])
                    if payload.get("price") is not None
                    else None
                ),
                stop_loss=(
                    float(payload["stopLoss"])
                    if payload.get("stopLoss") is not None
                    else None
                ),
                take_profit=(
                    float(payload["takeProfit"])
                    if payload.get("takeProfit") is not None
                    else None
                ),
                expected_trade_mode=expected_mode,  # type: ignore[arg-type]
                comment=f"proposal:{proposal_id}",
            )
            try:
                receipt = router.submit_order(
                    prop_owner_id,
                    account_key,
                    req,
                    actor_type="human",
                    actor_id=prop_owner_id,
                )
            except CanonicalBrokerError as error:
                raise error.to_http_exception() from error
            return {
                "executed": True,
                "accountKey": account_key,
                "receipt": receipt.payload(),
                "idempotentReplay": was_completed,
            }

        if kind == "portfolio_adjustment":
            receipts: list[dict[str, Any]] = []
            any_replay = False
            for idx, change in enumerate(payload.get("changes", [])):
                action = str(change.get("action") or "")
                if action == "update_copy_route":
                    leg_id = f"prop_{proposal_id}_{idx}"
                    target_key = f"copy_route:{change.get('sourceInstanceId') or 'default'}"
                    fingerprint = _adjustment_leg_fingerprint(target_key, change)
                    with workspace_connection() as db:
                        _init_sdk_tables(db)
                        db.execute(
                            """CREATE TABLE IF NOT EXISTS copy_trade_routes (
                                owner_id TEXT NOT NULL,
                                source_instance_id TEXT NOT NULL,
                                target_instance_ids TEXT NOT NULL,
                                lot_multiplier REAL NOT NULL DEFAULT 1.0,
                                enabled INTEGER NOT NULL DEFAULT 1,
                                updated_at REAL NOT NULL,
                                PRIMARY KEY(owner_id, source_instance_id)
                            )"""
                        )
                        existing_idem = db.execute(
                            "SELECT status, receipt_json FROM execution_idempotency WHERE owner_id=? AND account_key=? AND client_order_id=?",
                            (prop_owner_id, target_key, leg_id),
                        ).fetchone()
                        if existing_idem and existing_idem["status"] == "COMPLETED" and existing_idem["receipt_json"]:
                            any_replay = True
                            receipts.append(json.loads(existing_idem["receipt_json"]))
                            continue
                        src_id = str(change.get("sourceInstanceId") or "").strip()
                        targets = [str(t) for t in (change.get("targetInstanceIds") or [])]
                        mult = float(change.get("lotMultiplier") or 1.0)
                        enabled = bool(change.get("enabled", True))
                        now_ts = time.time()
                        db.execute(
                            """INSERT INTO copy_trade_routes(
                                owner_id, source_instance_id, target_instance_ids,
                                lot_multiplier, enabled, updated_at
                            ) VALUES(?, ?, ?, ?, ?, ?)
                            ON CONFLICT(owner_id, source_instance_id) DO UPDATE SET
                                target_instance_ids=excluded.target_instance_ids,
                                lot_multiplier=excluded.lot_multiplier,
                                enabled=excluded.enabled,
                                updated_at=excluded.updated_at""",
                            (prop_owner_id, src_id, json.dumps(targets), mult, int(enabled), now_ts),
                        )
                        route_receipt = {
                            "action": "update_copy_route",
                            "clientOrderId": leg_id,
                            "sourceInstanceId": src_id,
                            "targetInstanceIds": targets,
                            "lotMultiplier": mult,
                            "enabled": enabled,
                            "status": "APPLIED",
                        }
                        db.execute(
                            """INSERT OR REPLACE INTO execution_idempotency(
                                owner_id, account_key, client_order_id, fingerprint,
                                status, receipt_json, status_code, updated_at
                            ) VALUES(?, ?, ?, ?, 'COMPLETED', ?, 200, ?)""",
                            (prop_owner_id, target_key, leg_id, fingerprint, json.dumps(route_receipt), now_ts),
                        )
                    agent_proposals.record_audit(
                        prop_owner_id,
                        actor_type="human",
                        actor_id=prop_owner_id,
                        action="sdk.copy_route.update",
                        resource_id=src_id or leg_id,
                        status="ok",
                        request_summary=change,
                        response_summary=route_receipt,
                    )
                    receipts.append(route_receipt)
                    continue
                if action not in {
                    "close_full",
                    "close_partial",
                    "modify_sl_tp",
                    "cancel_order",
                }:
                    continue
                target_key = str(change.get("accountKey") or account_key)
                connector = router.registry.get(target_key)
                if connector is None:
                    raise BrokerUnavailableError(
                        f"No connector registered for '{target_key}'."
                    ).to_http_exception()

                leg_id = f"prop_{proposal_id}_{idx}"
                fingerprint = _adjustment_leg_fingerprint(target_key, change)
                try:
                    cached = router._idempotency_begin(
                        prop_owner_id,
                        target_key,
                        leg_id,
                        fingerprint,
                        connector,
                        str(change.get("symbol") or ""),
                    )
                    if cached is not None:
                        any_replay = True
                        receipts.append(cached.payload())
                        continue

                    if action == "close_full":
                        r = router.close_position(
                            prop_owner_id,
                            target_key,
                            str(change["positionId"]),
                            quantity=None,
                            actor_type="human",
                            actor_id=prop_owner_id,
                        )
                    elif action == "close_partial":
                        r = router.close_position(
                            prop_owner_id,
                            target_key,
                            str(change["positionId"]),
                            quantity=float(change["quantity"]),
                            actor_type="human",
                            actor_id=prop_owner_id,
                        )
                    elif action == "modify_sl_tp":
                        fields: set[str] = set()
                        if "stopLoss" in change:
                            fields.add("stop_loss")
                        if "takeProfit" in change:
                            fields.add("take_profit")
                        mod = OrderModifyRequest(
                            stop_loss=(
                                float(change["stopLoss"])
                                if change.get("stopLoss") is not None
                                else None
                            ),
                            take_profit=(
                                float(change["takeProfit"])
                                if change.get("takeProfit") is not None
                                else None
                            ),
                            fields_set=frozenset(fields),
                        )
                        r = router.modify_order(
                            prop_owner_id,
                            target_key,
                            str(change.get("positionId") or change.get("orderId")),
                            mod,
                            actor_type="human",
                            actor_id=prop_owner_id,
                        )
                    else:  # cancel_order
                        r = router.cancel_order(
                            prop_owner_id,
                            target_key,
                            str(change["orderId"]),
                            actor_type="human",
                            actor_id=prop_owner_id,
                        )

                    router._idempotency_finish(
                        prop_owner_id,
                        target_key,
                        leg_id,
                        status="COMPLETED",
                        receipt=r,
                    )
                    receipts.append(r.payload())
                except CanonicalBrokerError as error:
                    if error.code != "IDEMPOTENCY_CONFLICT":
                        router._idempotency_finish(
                            prop_owner_id,
                            target_key,
                            leg_id,
                            status="REJECTED",
                            error=error,
                        )
                    raise error.to_http_exception() from error
            return {
                "executed": True,
                "accountKey": account_key,
                "receipts": receipts,
                "idempotentReplay": any_replay,
            }

        return {"executed": False, "reason": f"unsupported_kind:{kind}"}

    return _execute
