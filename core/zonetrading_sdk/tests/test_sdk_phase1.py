"""Comprehensive Phase 1 unit tests for core/zonetrading_sdk."""

from __future__ import annotations

import os
import tempfile
import time
import unittest
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

from fastapi import HTTPException

from BE import agent_risk, runtime_config
from BE.live_trading import LiveTrading
from BE.priority_lock import PriorityLock
from zonetrading_sdk import (
    MT5_CAPABILITIES,
    PAPER_CAPABILITIES,
    VN_STOCK_CAPABILITIES,
    AccountSnapshot,
    BrokerConnector,
    BrokerUnavailableError,
    CanonicalBrokerError,
    CanonicalOrder,
    CanonicalPosition,
    CapabilityUnsupportedError,
    ConnectorRegistry,
    ExecutionCapabilities,
    ExecutionReceipt,
    ExecutionRouter,
    InsufficientMarginError,
    InvalidQuantityError,
    MarketClosedError,
    Mt5Connector,
    OrderModifyRequest,
    OrderNotFoundError,
    OrderRequest,
    OrderUnknownError,
    PaperConnector,
    RateLimitedError,
    StopsTooCloseError,
    SymbolSpec,
    TokenBucketRateLimiter,
    TradeModeMismatchError,
    UnavailableConnector,
    normalize_mt5_retcode,
)


def _fake_quote_provider(symbol: str) -> tuple[dict[str, float], dict[str, Any]]:
    quotes = {
        "XAUUSD": {"bid": 2650.0, "ask": 2650.5},
        "EURUSD": {"bid": 1.0850, "ask": 1.0852},
    }
    quote = quotes.get(symbol.upper(), {"bid": 100.0, "ask": 100.2})
    instrument = {
        "minLot": 0.01,
        "lotStep": 0.01,
        "maxLot": 100.0,
        "tickSize": 0.01,
        "valuePerPrice": 100.0 if symbol.upper() == "XAUUSD" else 1.0,
        "stopsLevel": 0.5 if symbol.upper() == "XAUUSD" else 0.0,
    }
    return quote, instrument


class FakeConnector:
    """Configurable in-memory BrokerConnector for testing capabilities & edge cases."""

    def __init__(
        self,
        *,
        provider_id: str = "fake",
        account_id: str = "acc1",
        trade_mode: str = "PAPER",
        caps: ExecutionCapabilities = PAPER_CAPABILITIES,
        spec: SymbolSpec | None = None,
        fail_with_unknown: bool = False,
        reconcile_receipt: ExecutionReceipt | None = None,
    ) -> None:
        self.provider_id = provider_id
        self.account_id = account_id
        self.label = f"Fake {provider_id}:{account_id}"
        self._trade_mode = trade_mode
        self._caps = caps
        self._spec = spec or SymbolSpec(
            symbol="XAUUSD",
            min_qty=0.01,
            qty_step=0.01,
            max_qty=100.0,
            tick_size=0.01,
            contract_size=100.0,
            stops_level=0.0,
        )
        self.fail_with_unknown = fail_with_unknown
        self.reconcile_receipt = reconcile_receipt
        self.place_calls: list[OrderRequest] = []
        self.modify_calls: list[tuple[str, OrderModifyRequest]] = []
        self.cancel_calls: list[str] = []
        self.close_calls: list[tuple[str, float | None]] = []
        self.reconcile_calls: list[tuple[str, str | None]] = []
        self.positions: list[CanonicalPosition] = []
        self._seq = 1

    def capabilities(self) -> ExecutionCapabilities:
        return self._caps

    def connect(self) -> None:
        return None

    def disconnect(self) -> None:
        return None

    def health(self) -> dict[str, Any]:
        return {
            "ok": True,
            "status": "connected",
            "providerId": self.provider_id,
            "accountId": self.account_id,
            "tradeMode": self._trade_mode,
        }

    def get_account_snapshot(self) -> AccountSnapshot:
        return AccountSnapshot(
            provider_id=self.provider_id,
            account_id=self.account_id,
            trade_mode=self._trade_mode,  # type: ignore[arg-type]
            currency="USD",
            balance=100000.0,
            equity=100000.0,
            margin=0.0,
            free_margin=100000.0,
            unrealized_pnl=0.0,
            leverage=100,
            trading_allowed=True,
            as_of_ms=int(time.time() * 1000),
        )

    def get_positions(self) -> list[CanonicalPosition]:
        return list(self.positions)

    def get_open_orders(self) -> list[CanonicalOrder]:
        return []

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        return self._spec

    def place_order(self, req: OrderRequest) -> ExecutionReceipt:
        self.place_calls.append(req)
        if self.fail_with_unknown:
            raise OrderUnknownError("Simulated transport timeout")
        order_id = str(self._seq)
        self._seq += 1
        return ExecutionReceipt(
            client_order_id=req.client_order_id,
            broker_order_id=order_id,
            status="FILLED" if req.order_type == "MARKET" else "PENDING",
            filled_qty=req.quantity if req.order_type == "MARKET" else 0.0,
            avg_fill_price=req.price or 100.0,
            retcode=10009,
            message="ok",
            latency_ms=3,
        )

    def modify_order(
        self, order_id: str, mod: OrderModifyRequest
    ) -> ExecutionReceipt:
        self.modify_calls.append((order_id, mod))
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
        self.cancel_calls.append(order_id)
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
        self.close_calls.append((position_id, quantity))
        return ExecutionReceipt(
            client_order_id=f"cls-{position_id}",
            broker_order_id=position_id,
            status="FILLED",
            filled_qty=quantity or 1.0,
            avg_fill_price=100.0,
            retcode=10009,
            message="closed",
        )

    def reconcile_order(
        self, client_order_id: str, symbol: str | None = None
    ) -> ExecutionReceipt | None:
        self.reconcile_calls.append((client_order_id, symbol))
        return self.reconcile_receipt


class MockMt5Module:
    """Minimal mock of the MetaTrader5 module for offline Mt5Connector tests."""

    POSITION_TYPE_BUY = 0
    POSITION_TYPE_SELL = 1
    ORDER_TYPE_BUY = 0
    ORDER_TYPE_SELL = 1
    ORDER_TYPE_BUY_LIMIT = 2
    ORDER_TYPE_SELL_LIMIT = 3
    ORDER_TYPE_BUY_STOP = 4
    ORDER_TYPE_SELL_STOP = 5
    TRADE_ACTION_DEAL = 1
    TRADE_ACTION_PENDING = 5
    TRADE_ACTION_SLTP = 6
    TRADE_ACTION_MODIFY = 7
    TRADE_ACTION_REMOVE = 8
    ORDER_TIME_GTC = 0
    ORDER_FILLING_FOK = 0
    ORDER_FILLING_IOC = 1
    ORDER_FILLING_RETURN = 2
    SYMBOL_TRADE_EXECUTION_MARKET = 2
    TRADE_RETCODE_PLACED = 10008
    TRADE_RETCODE_DONE = 10009
    TRADE_RETCODE_DONE_PARTIAL = 10010
    TRADE_RETCODE_NO_CHANGES = 10025

    def __init__(self, trade_mode: int = 0) -> None:
        self.trade_mode = trade_mode
        self.positions: list[Any] = []
        self.orders: list[Any] = []
        self.sent_requests: list[dict[str, Any]] = []
        self.next_ticket = 5001
        self.next_retcode = self.TRADE_RETCODE_DONE
        self.next_comment = "Done"

    def account_info(self) -> Any:
        return SimpleNamespace(
            login=123456,
            server="MockBroker-Demo",
            trade_mode=self.trade_mode,
            currency="USD",
            balance=50000.0,
            equity=50120.0,
            margin=500.0,
            margin_free=49620.0,
            profit=120.0,
            leverage=100,
            trade_allowed=True,
            trade_expert=True,
        )

    def terminal_info(self) -> Any:
        return SimpleNamespace(trade_allowed=True, tradeapi_disabled=False)

    def symbol_info(self, symbol: str) -> Any:
        return SimpleNamespace(
            name=symbol,
            volume_min=0.01,
            volume_step=0.01,
            volume_max=100.0,
            point=0.01,
            trade_tick_size=0.01,
            trade_tick_value=1.0,
            trade_contract_size=100.0,
            trade_stops_level=50,  # 50 * 0.01 = 0.50
            currency_profit="USD",
            filling_mode=2,  # IOC
            trade_exemode=self.SYMBOL_TRADE_EXECUTION_MARKET,
        )

    def symbol_info_tick(self, symbol: str) -> Any:
        return SimpleNamespace(
            bid=2650.0,
            ask=2650.5,
            time_msc=int(time.time() * 1000),
        )

    def positions_get(self, ticket: int | None = None, symbol: str | None = None) -> tuple[Any, ...]:
        rows = list(self.positions)
        if ticket is not None:
            rows = [p for p in rows if int(p.ticket) == int(ticket)]
        if symbol is not None:
            rows = [p for p in rows if p.symbol == symbol]
        return tuple(rows)

    def orders_get(self, ticket: int | None = None, symbol: str | None = None) -> tuple[Any, ...]:
        rows = list(self.orders)
        if ticket is not None:
            rows = [o for o in rows if int(o.ticket) == int(ticket)]
        if symbol is not None:
            rows = [o for o in rows if o.symbol == symbol]
        return tuple(rows)

    def order_check(self, request: dict[str, Any]) -> Any:
        return SimpleNamespace(retcode=0, comment="OK")

    def order_send(self, request: dict[str, Any]) -> Any:
        self.sent_requests.append(dict(request))
        retcode = self.next_retcode
        if retcode not in (
            self.TRADE_RETCODE_DONE,
            self.TRADE_RETCODE_DONE_PARTIAL,
            self.TRADE_RETCODE_PLACED,
            self.TRADE_RETCODE_NO_CHANGES,
        ):
            return SimpleNamespace(
                retcode=retcode,
                order=0,
                deal=0,
                volume=0.0,
                price=0.0,
                comment=self.next_comment,
            )
        ticket = self.next_ticket
        self.next_ticket += 1
        action = request["action"]
        if action == self.TRADE_ACTION_DEAL and "position" not in request:
            is_buy = request["type"] == self.ORDER_TYPE_BUY
            price = 2650.5 if is_buy else 2650.0
            self.positions.append(
                SimpleNamespace(
                    ticket=ticket,
                    symbol=request["symbol"],
                    type=self.POSITION_TYPE_BUY if is_buy else self.POSITION_TYPE_SELL,
                    volume=float(request["volume"]),
                    price_open=price,
                    price_current=price,
                    sl=float(request.get("sl", 0.0)),
                    tp=float(request.get("tp", 0.0)),
                    profit=0.0,
                    commission=0.0,
                    swap=0.0,
                    time=int(time.time()),
                )
            )
            return SimpleNamespace(
                retcode=self.TRADE_RETCODE_DONE,
                order=ticket,
                deal=ticket,
                volume=float(request["volume"]),
                price=price,
                comment="Executed",
            )
        if action == self.TRADE_ACTION_PENDING:
            self.orders.append(
                SimpleNamespace(
                    ticket=ticket,
                    symbol=request["symbol"],
                    type=request["type"],
                    volume_initial=float(request["volume"]),
                    volume_current=float(request["volume"]),
                    price_open=float(request["price"]),
                    sl=float(request.get("sl", 0.0)),
                    tp=float(request.get("tp", 0.0)),
                    type_time=self.ORDER_TIME_GTC,
                    time_expiration=0,
                    time_setup=int(time.time()),
                )
            )
            return SimpleNamespace(
                retcode=self.TRADE_RETCODE_PLACED,
                order=ticket,
                deal=0,
                volume=float(request["volume"]),
                price=float(request["price"]),
                comment="Placed",
            )
        if action == self.TRADE_ACTION_SLTP:
            for pos in self.positions:
                if int(pos.ticket) == int(request["position"]):
                    pos.sl = float(request.get("sl", 0.0))
                    pos.tp = float(request.get("tp", 0.0))
            return SimpleNamespace(
                retcode=self.TRADE_RETCODE_DONE,
                order=int(request["position"]),
                deal=0,
                volume=0.0,
                price=0.0,
                comment="Modified",
            )
        if action == self.TRADE_ACTION_REMOVE:
            self.orders = [o for o in self.orders if int(o.ticket) != int(request["order"])]
            return SimpleNamespace(
                retcode=self.TRADE_RETCODE_DONE,
                order=int(request["order"]),
                deal=0,
                volume=0.0,
                price=0.0,
                comment="Removed",
            )
        if action == self.TRADE_ACTION_DEAL and "position" in request:
            pos_id = int(request["position"])
            close_vol = float(request["volume"])
            for pos in list(self.positions):
                if int(pos.ticket) == pos_id:
                    rem = round(pos.volume - close_vol, 8)
                    if rem <= 1e-8:
                        self.positions.remove(pos)
                    else:
                        pos.volume = rem
            return SimpleNamespace(
                retcode=self.TRADE_RETCODE_DONE,
                order=pos_id,
                deal=ticket,
                volume=close_vol,
                price=2650.0,
                comment="Closed",
            )
        return SimpleNamespace(
            retcode=self.TRADE_RETCODE_DONE,
            order=ticket,
            deal=0,
            volume=0.0,
            price=0.0,
            comment="Done",
        )

    def last_error(self) -> tuple[int, str]:
        return (0, "OK")


class SdkPhase1Tests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        self.env_patch = patch.dict(
            os.environ,
            {
                "OPENCHARTS_USERS_DB": os.path.join(self.tmpdir.name, "users.sqlite3"),
                "ZONETRADING_DATA_DIR": self.tmpdir.name,
            },
        )
        self.env_patch.start()
        self.addCleanup(self.env_patch.stop)
        runtime_config.reset_access_policy_cache()
        self.addCleanup(runtime_config.reset_access_policy_cache)
        self.owner_id = "user_sdk_test"

    def test_capabilities_matrix_enforcement_vn_stock(self) -> None:
        vn_spec = SymbolSpec(
            symbol="VCB",
            min_qty=100.0,
            qty_step=100.0,
            max_qty=500000.0,
            tick_size=100.0,
            contract_size=1.0,
            quote_currency="VND",
            price_band_low=85000.0,
            price_band_high=95000.0,
        )
        vn_conn = FakeConnector(
            provider_id="vn_stock",
            account_id="ssi1",
            trade_mode="PAPER",
            caps=VN_STOCK_CAPABILITIES,
            spec=vn_spec,
        )
        self.assertIsInstance(vn_conn, BrokerConnector)

        reg = ConnectorRegistry()
        key = reg.register(vn_conn)
        router = ExecutionRouter(reg)

        # 1. Opening a SHORT on VN stock must be blocked by supports_short=False
        short_req = OrderRequest(
            client_order_id="vn-short-001",
            symbol="VCB",
            side="SELL",
            order_type="LIMIT",
            quantity=100.0,
            price=90000.0,
            expected_trade_mode="PAPER",
            reduce_only=False,
        )
        with self.assertRaises(CapabilityUnsupportedError) as ctx:
            router.submit_order(self.owner_id, key, short_req)
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertEqual(ctx.exception.code, "CAPABILITY_UNSUPPORTED")
        self.assertEqual(len(vn_conn.place_calls), 0)

        # 2. STOP order blocked when supports_stop_orders=False
        stop_req = OrderRequest(
            client_order_id="vn-stop-001",
            symbol="VCB",
            side="BUY",
            order_type="STOP",
            quantity=100.0,
            price=91000.0,
            expected_trade_mode="PAPER",
        )
        with self.assertRaises(CapabilityUnsupportedError):
            router.submit_order(self.owner_id, key, stop_req)

        # 3. modify_order SL/TP blocked when supports_modify_sl_tp=False
        with self.assertRaises(CapabilityUnsupportedError) as mod_ctx:
            router.modify_order(
                self.owner_id,
                key,
                "1001",
                OrderModifyRequest(stop_loss=88000.0),
            )
        self.assertEqual(mod_ctx.exception.status_code, 400)
        self.assertEqual(len(vn_conn.modify_calls), 0)

    def test_expected_trade_mode_mismatch_blocks_before_connector(self) -> None:
        live_conn = FakeConnector(
            provider_id="mt5", account_id="real1", trade_mode="REAL"
        )
        reg = ConnectorRegistry()
        key = reg.register(live_conn)
        router = ExecutionRouter(reg)

        req = OrderRequest(
            client_order_id="mode-mismatch-001",
            symbol="XAUUSD",
            side="BUY",
            order_type="MARKET",
            quantity=0.1,
            stop_loss=2640.0,
            expected_trade_mode="PAPER",
        )
        with self.assertRaises(TradeModeMismatchError) as ctx:
            router.submit_order(self.owner_id, key, req)
        self.assertEqual(ctx.exception.status_code, 409)
        self.assertEqual(ctx.exception.code, "TRADE_MODE_MISMATCH")
        self.assertEqual(len(live_conn.place_calls), 0)

    def test_symbol_spec_pre_trade_validation(self) -> None:
        spec = SymbolSpec(
            symbol="VCB",
            min_qty=100.0,
            qty_step=100.0,
            max_qty=10000.0,
            tick_size=100.0,
            contract_size=1.0,
            stops_level=500.0,
            quote_currency="VND",
            price_band_low=85000.0,
            price_band_high=95000.0,
        )
        conn = FakeConnector(
            provider_id="fake", account_id="spec1", trade_mode="PAPER", spec=spec
        )
        reg = ConnectorRegistry()
        key = reg.register(conn)
        router = ExecutionRouter(reg)

        # Invalid lot step (150 not multiple of 100)
        with self.assertRaises(InvalidQuantityError) as ctx1:
            router.submit_order(
                self.owner_id,
                key,
                OrderRequest(
                    client_order_id="spec-qty-001",
                    symbol="VCB",
                    side="BUY",
                    order_type="LIMIT",
                    quantity=150.0,
                    price=90000.0,
                    stop_loss=88000.0,
                    expected_trade_mode="PAPER",
                ),
            )
        self.assertEqual(ctx1.exception.status_code, 422)

        # Price outside price_band_low..high
        with self.assertRaises(InvalidQuantityError) as ctx2:
            router.submit_order(
                self.owner_id,
                key,
                OrderRequest(
                    client_order_id="spec-band-001",
                    symbol="VCB",
                    side="BUY",
                    order_type="LIMIT",
                    quantity=100.0,
                    price=99000.0,
                    stop_loss=88000.0,
                    expected_trade_mode="PAPER",
                ),
            )
        self.assertEqual(ctx2.exception.status_code, 422)
        self.assertEqual(ctx2.exception.code, "PRICE_OUT_OF_BAND")

        # Stop loss within stops_level (90000 - 89800 = 200 < 500)
        with self.assertRaises(StopsTooCloseError) as ctx3:
            router.submit_order(
                self.owner_id,
                key,
                OrderRequest(
                    client_order_id="spec-stops-001",
                    symbol="VCB",
                    side="BUY",
                    order_type="LIMIT",
                    quantity=100.0,
                    price=90000.0,
                    stop_loss=89800.0,
                    expected_trade_mode="PAPER",
                ),
            )
        self.assertEqual(ctx3.exception.status_code, 422)
        self.assertEqual(ctx3.exception.code, "STOPS_TOO_CLOSE")
        self.assertEqual(len(conn.place_calls), 0)

    def test_unified_risk_gate_integration(self) -> None:
        agent_risk.save_policy(
            self.owner_id,
            {
                "max_lot": 0.5,
                "allowed_symbols": ["XAUUSD"],
                "require_sl": True,
                "allow_live_execution": False,
            },
        )
        conn = FakeConnector(provider_id="paper", account_id="r1", trade_mode="PAPER")
        reg = ConnectorRegistry()
        key = reg.register(conn)
        router = ExecutionRouter(reg)

        # Exceeds max_lot
        with self.assertRaises(HTTPException) as ctx_lot:
            router.submit_order(
                self.owner_id,
                key,
                OrderRequest(
                    client_order_id="risk-lot-001",
                    symbol="XAUUSD",
                    side="BUY",
                    quantity=0.8,
                    stop_loss=2640.0,
                    expected_trade_mode="PAPER",
                ),
            )
        self.assertEqual(ctx_lot.exception.status_code, 422)
        self.assertEqual(ctx_lot.exception.detail["code"], "agent_risk_rejected")

        # Symbol not in allowed_symbols
        with self.assertRaises(HTTPException) as ctx_sym:
            router.submit_order(
                self.owner_id,
                key,
                OrderRequest(
                    client_order_id="risk-sym-001",
                    symbol="EURUSD",
                    side="BUY",
                    quantity=0.1,
                    stop_loss=1.08,
                    expected_trade_mode="PAPER",
                ),
            )
        self.assertEqual(ctx_sym.exception.status_code, 422)

        # Missing SL when require_sl=True
        with self.assertRaises(HTTPException) as ctx_sl:
            router.submit_order(
                self.owner_id,
                key,
                OrderRequest(
                    client_order_id="risk-sl-001",
                    symbol="XAUUSD",
                    side="BUY",
                    quantity=0.1,
                    stop_loss=None,
                    expected_trade_mode="PAPER",
                ),
            )
        self.assertEqual(ctx_sl.exception.status_code, 422)
        self.assertEqual(len(conn.place_calls), 0)

    def test_persistent_sqlite_idempotency_across_router_restarts_and_conflict(self) -> None:
        conn = FakeConnector(provider_id="paper", account_id="idem1", trade_mode="PAPER")
        reg = ConnectorRegistry()
        key = reg.register(conn)

        req = OrderRequest(
            client_order_id="idem-order-12345",
            symbol="XAUUSD",
            side="BUY",
            order_type="MARKET",
            quantity=0.1,
            stop_loss=2640.0,
            expected_trade_mode="PAPER",
        )
        router1 = ExecutionRouter(reg)
        receipt1 = router1.submit_order(self.owner_id, key, req)
        self.assertEqual(len(conn.place_calls), 1)

        # Simulate process restart with a brand new ExecutionRouter instance
        router2 = ExecutionRouter(reg)
        receipt2 = router2.submit_order(self.owner_id, key, req)
        self.assertEqual(receipt1.broker_order_id, receipt2.broker_order_id)
        self.assertEqual(len(conn.place_calls), 1)  # Zero duplicate sends!

        # Same client_order_id with different fingerprint -> 409 conflict
        mutated = OrderRequest(
            client_order_id="idem-order-12345",
            symbol="XAUUSD",
            side="BUY",
            order_type="MARKET",
            quantity=0.2,
            stop_loss=2640.0,
            expected_trade_mode="PAPER",
        )
        with self.assertRaises(CanonicalBrokerError) as ctx:
            router2.submit_order(self.owner_id, key, mutated)
        self.assertEqual(ctx.exception.status_code, 409)
        self.assertEqual(ctx.exception.code, "IDEMPOTENCY_CONFLICT")
        self.assertEqual(len(conn.place_calls), 1)

    def test_per_account_rate_limiter_isolation(self) -> None:
        conn_a = FakeConnector(provider_id="paper", account_id="acctA", trade_mode="PAPER")
        conn_b = FakeConnector(provider_id="paper", account_id="acctB", trade_mode="PAPER")
        reg = ConnectorRegistry()
        key_a = reg.register(conn_a)
        key_b = reg.register(conn_b)

        now = [1000.0]
        limiter = TokenBucketRateLimiter(rate_per_sec=0.1, burst=1.0, clock=lambda: now[0])
        router = ExecutionRouter(reg, rate_limiter=limiter)

        # First call on account A consumes its 1 token
        router.submit_order(
            self.owner_id,
            key_a,
            OrderRequest(
                client_order_id="rl-a-1",
                symbol="XAUUSD",
                side="BUY",
                quantity=0.1,
                stop_loss=2640.0,
                expected_trade_mode="PAPER",
            ),
        )
        # Second immediate call on account A hits 429
        with self.assertRaises(RateLimitedError) as ctx:
            router.submit_order(
                self.owner_id,
                key_a,
                OrderRequest(
                    client_order_id="rl-a-2",
                    symbol="XAUUSD",
                    side="BUY",
                    quantity=0.1,
                    stop_loss=2640.0,
                    expected_trade_mode="PAPER",
                ),
            )
        self.assertEqual(ctx.exception.status_code, 429)
        self.assertIsNotNone(ctx.exception.retry_after)

        # Account B is completely unaffected and succeeds immediately
        receipt_b = router.submit_order(
            self.owner_id,
            key_b,
            OrderRequest(
                client_order_id="rl-b-1",
                symbol="XAUUSD",
                side="BUY",
                quantity=0.1,
                stop_loss=2640.0,
                expected_trade_mode="PAPER",
            ),
        )
        self.assertEqual(receipt_b.status, "FILLED")

    def test_order_unknown_reconciliation(self) -> None:
        reconciled = ExecutionReceipt(
            client_order_id="unk-001",
            broker_order_id="broker-999",
            status="FILLED",
            filled_qty=0.1,
            avg_fill_price=2650.5,
            retcode=10009,
            message="Reconciled from broker",
        )
        conn = FakeConnector(
            provider_id="paper",
            account_id="rec1",
            trade_mode="PAPER",
            fail_with_unknown=True,
            reconcile_receipt=reconciled,
        )
        reg = ConnectorRegistry()
        key = reg.register(conn)
        router = ExecutionRouter(reg)

        receipt = router.submit_order(
            self.owner_id,
            key,
            OrderRequest(
                client_order_id="unk-001",
                symbol="XAUUSD",
                side="BUY",
                quantity=0.1,
                stop_loss=2640.0,
                expected_trade_mode="PAPER",
            ),
        )
        self.assertEqual(receipt.broker_order_id, "broker-999")
        self.assertEqual(len(conn.reconcile_calls), 1)

    def test_paper_connector_end_to_end(self) -> None:
        paper = PaperConnector(
            account_id="e2e",
            quote_provider=_fake_quote_provider,
            in_memory=True,
        )
        self.assertIsInstance(paper, BrokerConnector)
        self.assertEqual(paper.capabilities(), PAPER_CAPABILITIES)
        self.assertEqual(paper.get_account_snapshot().trade_mode, "PAPER")

        # Place MARKET BUY
        r_market = paper.place_order(
            OrderRequest(
                client_order_id="paper-mkt-001",
                symbol="XAUUSD",
                side="BUY",
                order_type="MARKET",
                quantity=0.2,
                stop_loss=2640.0,
                take_profit=2670.0,
                expected_trade_mode="PAPER",
            )
        )
        self.assertEqual(r_market.status, "FILLED")
        positions = paper.get_positions()
        self.assertEqual(len(positions), 1)
        pos_id = positions[0].position_id

        # Modify SL/TP on open position
        paper.modify_order(
            pos_id,
            OrderModifyRequest(stop_loss=2642.0, take_profit=2675.0),
        )
        self.assertEqual(paper.get_positions()[0].stop_loss, 2642.0)

        # Partial close 0.1 of 0.2
        r_partial = paper.close_position(pos_id, quantity=0.1)
        self.assertEqual(r_partial.status, "PARTIAL")
        self.assertAlmostEqual(paper.get_positions()[0].quantity, 0.1)

        # Close remainder
        r_full = paper.close_position(pos_id)
        self.assertEqual(r_full.status, "FILLED")
        self.assertEqual(len(paper.get_positions()), 0)

        # Place LIMIT BUY + cancel
        r_limit = paper.place_order(
            OrderRequest(
                client_order_id="paper-lim-001",
                symbol="XAUUSD",
                side="BUY",
                order_type="LIMIT",
                quantity=0.1,
                price=2600.0,
                stop_loss=2590.0,
                expected_trade_mode="PAPER",
            )
        )
        self.assertEqual(r_limit.status, "PENDING")
        self.assertEqual(len(paper.get_open_orders()), 1)

        r_cancel = paper.cancel_order(r_limit.broker_order_id)
        self.assertEqual(r_cancel.status, "CANCELLED")
        self.assertEqual(len(paper.get_open_orders()), 0)

    def test_mt5_connector_end_to_end_mocked(self) -> None:
        mock_mt5 = MockMt5Module(trade_mode=0)
        lt = LiveTrading(
            mock_mt5,
            PriorityLock(),
            lambda: None,
            lambda sym: sym,
            lambda info: {"login": info.login, "server": info.server},
            lambda rows: [],
            lambda ts: "2026-01-01T00:00:00Z",
        )
        mt5_conn = Mt5Connector(live_trading=lt, account_id="mock-demo")
        self.assertIsInstance(mt5_conn, BrokerConnector)
        self.assertEqual(mt5_conn.capabilities(), MT5_CAPABILITIES)

        # Trade mode mapping 0->DEMO, 1->CONTEST, 2->REAL
        self.assertEqual(mt5_conn.get_account_snapshot().trade_mode, "DEMO")
        mock_mt5.trade_mode = 1
        self.assertEqual(mt5_conn.get_account_snapshot().trade_mode, "CONTEST")
        mock_mt5.trade_mode = 2
        self.assertEqual(mt5_conn.get_account_snapshot().trade_mode, "REAL")
        mock_mt5.trade_mode = 0

        # SymbolSpec
        spec = mt5_conn.get_symbol_spec("XAUUSD")
        self.assertAlmostEqual(spec.min_qty, 0.01)
        self.assertAlmostEqual(spec.stops_level, 0.50)

        # Place MARKET BUY
        r_buy = mt5_conn.place_order(
            OrderRequest(
                client_order_id="mt5-mkt-001",
                symbol="XAUUSD",
                side="BUY",
                order_type="MARKET",
                quantity=0.2,
                stop_loss=2640.0,
                take_profit=2670.0,
                expected_trade_mode="DEMO",
            )
        )
        self.assertEqual(r_buy.status, "FILLED")
        positions = mt5_conn.get_positions()
        self.assertEqual(len(positions), 1)
        pos_id = positions[0].position_id

        # Modify SL/TP
        mt5_conn.modify_order(pos_id, OrderModifyRequest(stop_loss=2642.0))
        self.assertEqual(mt5_conn.get_positions()[0].stop_loss, 2642.0)

        # Partial close + full close
        r_part = mt5_conn.close_position(pos_id, quantity=0.1)
        self.assertEqual(r_part.status, "PARTIAL")
        r_cls = mt5_conn.close_position(pos_id)
        self.assertEqual(r_cls.status, "FILLED")
        self.assertEqual(len(mt5_conn.get_positions()), 0)

        # Place LIMIT + cancel
        r_lim = mt5_conn.place_order(
            OrderRequest(
                client_order_id="mt5-lim-001",
                symbol="XAUUSD",
                side="BUY",
                order_type="LIMIT",
                quantity=0.1,
                price=2600.0,
                stop_loss=2590.0,
                expected_trade_mode="DEMO",
            )
        )
        self.assertEqual(r_lim.status, "PENDING")
        self.assertEqual(len(mt5_conn.get_open_orders()), 1)
        mt5_conn.cancel_order(r_lim.broker_order_id)
        self.assertEqual(len(mt5_conn.get_open_orders()), 0)

        # MT5 retcode normalization
        self.assertIsInstance(normalize_mt5_retcode(10019), InsufficientMarginError)
        self.assertIsInstance(normalize_mt5_retcode(10014), InvalidQuantityError)
        self.assertIsInstance(normalize_mt5_retcode(10016), StopsTooCloseError)
        self.assertIsInstance(normalize_mt5_retcode(10018), MarketClosedError)
        self.assertIsInstance(normalize_mt5_retcode(None), OrderUnknownError)

        # UnavailableConnector
        unavail = UnavailableConnector("mt5", "down", "Down MT5", "offline")
        self.assertFalse(unavail.health()["ok"])
        with self.assertRaises(BrokerUnavailableError):
            unavail.get_account_snapshot()


if __name__ == "__main__":
    unittest.main()
