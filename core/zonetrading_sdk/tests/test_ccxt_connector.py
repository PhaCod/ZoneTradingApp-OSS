"""Issue #75: CCXT Connector contract, resilience, sandbox, and redaction tests."""

from __future__ import annotations

import os
import tempfile
import time
import unittest
from typing import Any
from unittest.mock import patch

import ccxt

from BE import agent_risk, runtime_config, user_sync
from zonetrading_sdk.capabilities import ExecutionCapabilities
from zonetrading_sdk.connectors.base import BrokerConnector
from zonetrading_sdk.connectors.ccxt_connector import (
    CcxtConnector,
    canonical_ccxt_symbol_segment,
    resolve_ccxt_raw_symbol,
)
from zonetrading_sdk.connectors.resilience import (
    ProviderCircuitBreaker,
    WeightAwareRateLimiter,
)
from zonetrading_sdk.errors import (
    AuthExpiredError,
    BrokerUnavailableError,
    CanonicalBrokerError,
    CapabilityUnsupportedError,
    InsufficientMarginError,
    InvalidQuantityError,
    OrderNotFoundError,
    OrderUnknownError,
    RateLimitedError,
    StopsTooCloseError,
)
from zonetrading_sdk.execution.registry import ConnectorRegistry
from zonetrading_sdk.execution.router import ExecutionRouter
from zonetrading_sdk.models import (
    AccountSnapshot,
    AmbiguousInstrumentError,
    InstrumentId,
    InstrumentRegistry,
    OrderModifyRequest,
    OrderRequest,
    SymbolSpec,
)
from zonetrading_sdk.tests.test_adapter_contract import AdapterCase


class FakeCcxtClient:
    """In-memory CCXT exchange mock implementing spot & swap order/account lifecycle."""

    def __init__(self, exchange_id: str = "okx", *, market_mode: str = "spot") -> None:
        self.id = exchange_id
        self.market_mode = market_mode
        self.sandbox_enabled = False
        self.headers: dict[str, str] = {}
        self.markets: dict[str, dict[str, Any]] = {
            "BTC/USDT": {
                "id": "BTC-USDT" if exchange_id == "okx" else "BTCUSDT",
                "symbol": "BTC/USDT",
                "base": "BTC",
                "quote": "USDT",
                "settle": None,
                "type": "spot",
                "spot": True,
                "swap": False,
                "contractSize": 1.0,
                "active": True,
                "precision": {"amount": 0.001, "price": 0.01},
                "limits": {"amount": {"min": 0.001, "max": 1000.0}},
            },
            "BTC/USDT:USDT": {
                "id": "BTC-USDT-SWAP" if exchange_id == "okx" else "BTCUSDT",
                "symbol": "BTC/USDT:USDT",
                "base": "BTC",
                "quote": "USDT",
                "settle": "USDT",
                "type": "swap",
                "spot": False,
                "swap": True,
                "linear": True,
                "contractSize": 1.0,
                "active": True,
                "precision": {"amount": 0.001, "price": 0.01},
                "limits": {"amount": {"min": 0.001, "max": 1000.0}},
            },
        }
        self._next_id = 1000
        self.orders: dict[str, dict[str, Any]] = {}
        self.spot_balances: dict[str, float] = {"USDT": 25000.0}
        self.futures_positions: dict[str, dict[str, Any]] = {}
        self.create_calls: int = 0
        self.fault_queue: list[tuple[Exception, bool]] = []
        self.balance_info: dict[str, Any] = {}

    def set_sandbox_mode(self, enabled: bool) -> None:
        self.sandbox_enabled = bool(enabled)

    def load_markets(self) -> dict[str, dict[str, Any]]:
        return dict(self.markets)

    def market(self, symbol: str) -> dict[str, Any]:
        if symbol not in self.markets:
            raise ccxt.BadSymbol(f"Unknown symbol {symbol}")
        return self.markets[symbol]

    def fetch_ticker(self, symbol: str) -> dict[str, Any]:
        return {
            "symbol": symbol,
            "bid": 68000.0,
            "ask": 68010.0,
            "last": 68005.0,
            "timestamp": int(time.time() * 1000),
        }

    def fetch_balance(self) -> dict[str, Any]:
        total = dict(self.spot_balances)
        free = dict(self.spot_balances)
        used = {k: 0.0 for k in total}
        return {
            "total": total,
            "free": free,
            "used": used,
            "timestamp": int(time.time() * 1000),
            "info": dict(self.balance_info),
        }

    def fetch_positions(self) -> list[dict[str, Any]]:
        return [
            dict(pos)
            for pos in self.futures_positions.values()
            if abs(float(pos.get("contracts") or 0.0)) > 1e-12
        ]

    def fetch_open_orders(self, symbol: str | None = None) -> list[dict[str, Any]]:
        return [
            dict(o)
            for o in self.orders.values()
            if o["status"] == "open" and (symbol is None or o["symbol"] == symbol)
        ]

    def fetch_closed_orders(self, symbol: str | None = None) -> list[dict[str, Any]]:
        return [
            dict(o)
            for o in self.orders.values()
            if o["status"] != "open" and (symbol is None or o["symbol"] == symbol)
        ]

    def fetch_orders(self, symbol: str | None = None) -> list[dict[str, Any]]:
        return [
            dict(o)
            for o in self.orders.values()
            if symbol is None or o["symbol"] == symbol
        ]

    def _apply_order(
        self,
        symbol: str,
        order_type: str,
        side: str,
        amount: float,
        price: float | None,
        params: dict[str, Any],
    ) -> dict[str, Any]:
        self._next_id += 1
        oid = f"ccxt-{self.id}-{self._next_id}"
        cid = params.get("clientOrderId")
        now_ms = int(time.time() * 1000)

        if order_type == "market":
            fill_px = 68005.0
            order = {
                "id": oid,
                "clientOrderId": cid,
                "symbol": symbol,
                "type": "market",
                "side": side,
                "amount": float(amount),
                "filled": float(amount),
                "price": fill_px,
                "average": fill_px,
                "status": "closed",
                "fee": {"cost": 0.5, "currency": "USDT"},
                "timestamp": now_ms,
                "lastUpdateTimestamp": now_ms,
            }
            self.orders[oid] = order
            signed_qty = float(amount) if side == "buy" else -float(amount)
            if ":" in symbol:
                existing = self.futures_positions.get(symbol)
                prev_qty = float(existing["contracts"]) if existing else 0.0
                if existing and existing["side"] == "short":
                    prev_qty = -prev_qty
                new_qty = prev_qty + signed_qty
                if abs(new_qty) <= 1e-12:
                    self.futures_positions.pop(symbol, None)
                else:
                    self.futures_positions[symbol] = {
                        "symbol": symbol,
                        "contracts": abs(new_qty),
                        "side": "long" if new_qty > 0 else "short",
                        "entryPrice": fill_px,
                        "markPrice": fill_px,
                        "unrealizedPnl": 0.0,
                        "leverage": 5.0,
                        "marginMode": "cross",
                        "liquidationPrice": 50000.0,
                        "timestamp": now_ms,
                    }
            else:
                base = symbol.split("/", 1)[0]
                self.spot_balances[base] = max(0.0, self.spot_balances.get(base, 0.0) + signed_qty)
            return dict(order)

        order = {
            "id": oid,
            "clientOrderId": cid,
            "symbol": symbol,
            "type": order_type,
            "side": side,
            "amount": float(amount),
            "filled": 0.0,
            "price": float(price or 0.0),
            "average": None,
            "stopLossPrice": params.get("stopLossPrice"),
            "takeProfitPrice": params.get("takeProfitPrice"),
            "status": "open",
            "timestamp": now_ms,
            "lastUpdateTimestamp": now_ms,
        }
        self.orders[oid] = order
        return dict(order)

    def create_order(
        self,
        symbol: str,
        order_type: str,
        side: str,
        amount: float,
        price: float | None = None,
        params: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        self.create_calls += 1
        params = dict(params or {})
        if self.fault_queue:
            exc, record_before = self.fault_queue.pop(0)
            if record_before:
                self._apply_order(symbol, order_type, side, amount, price, params)
            raise exc
        return self._apply_order(symbol, order_type, side, amount, price, params)

    def edit_order(
        self,
        order_id: str,
        symbol: str,
        order_type: str,
        side: str | None = None,
        amount: float | None = None,
        price: float | None = None,
        params: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        order = self.orders.get(order_id)
        if order is None:
            raise ccxt.OrderNotFound(f"Order {order_id} not found")
        if price is not None:
            order["price"] = float(price)
        if params:
            if "stopLossPrice" in params:
                order["stopLossPrice"] = params["stopLossPrice"]
            if "takeProfitPrice" in params:
                order["takeProfitPrice"] = params["takeProfitPrice"]
        order["lastUpdateTimestamp"] = int(time.time() * 1000)
        return dict(order)

    def cancel_order(self, order_id: str, symbol: str | None = None) -> dict[str, Any]:
        order = self.orders.get(order_id)
        if order is None:
            raise ccxt.OrderNotFound(f"Order {order_id} not found")
        order["status"] = "canceled"
        order["lastUpdateTimestamp"] = int(time.time() * 1000)
        return dict(order)


class CcxtConnectorContractTests(unittest.TestCase):
    """Parameterized BrokerConnector & ExecutionRouter contract suite for CCXT."""

    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        db_path = os.path.join(self.tmpdir.name, "ccxt_contract.sqlite3")
        self.env_patch = patch.dict(
            os.environ,
            {
                "OPENCHARTS_USERS_DB": db_path,
                "ZONETRADING_DATA_DIR": self.tmpdir.name,
            },
        )
        self.env_patch.start()
        self.addCleanup(self.env_patch.stop)
        user_sync._initialized_databases.clear()
        runtime_config.reset_access_policy_cache()
        self.addCleanup(runtime_config.reset_access_policy_cache)
        self.owner_id = "ccxt_contract_owner"
        agent_risk.save_policy(
            self.owner_id,
            {
                "max_lot": 500.0,
                "require_sl": False,
                "allow_live_execution": True,
            },
        )

    def _build_cases(self) -> list[tuple[AdapterCase, FakeCcxtClient]]:
        cases: list[tuple[AdapterCase, FakeCcxtClient]] = []
        for eid in ("okx", "bybit"):
            spot_client = FakeCcxtClient(eid, market_mode="spot")
            spot_conn = CcxtConnector(
                exchange_id=eid,
                api_key=f"{eid}-key-SECRET123",
                api_secret=f"{eid}-sec-SECRET456",
                passphrase="pass-SECRET789" if eid == "okx" else None,
                account_id=f"{eid}-spot-1",
                market="spot",
                testnet=True,
                client=spot_client,
            )
            cases.append(
                (
                    AdapterCase(
                        name=f"{eid}_spot",
                        connector=spot_conn,
                        canonical_id=f"{eid}:spot:BTC/USDT",
                        symbol="BTC/USDT",
                        trade_mode="DEMO",
                        valid_qty=0.01,
                        bad_lot_qty=0.0005,
                        limit_price=67000.0,
                        bad_tick_price=67000.005,
                        valid_sl=66000.0,
                        bad_sl_too_close=67500.0,
                        supports_short=False,
                        supports_modify_sl_tp=False,
                    ),
                    spot_client,
                )
            )

            fut_client = FakeCcxtClient(eid, market_mode="futures")
            fut_conn = CcxtConnector(
                exchange_id=eid,
                api_key=f"{eid}-key-SECRET123",
                api_secret=f"{eid}-sec-SECRET456",
                passphrase="pass-SECRET789" if eid == "okx" else None,
                account_id=f"{eid}-fut-1",
                market="futures",
                testnet=True,
                client=fut_client,
            )
            cases.append(
                (
                    AdapterCase(
                        name=f"{eid}_futures",
                        connector=fut_conn,
                        canonical_id=f"{eid}:futures:BTC-USDT-SWAP",
                        symbol="BTC-USDT-SWAP",
                        trade_mode="DEMO",
                        valid_qty=0.01,
                        bad_lot_qty=0.0005,
                        limit_price=67000.0,
                        bad_tick_price=67000.005,
                        valid_sl=66000.0,
                        bad_sl_too_close=67500.0,
                        supports_short=True,
                        supports_modify_sl_tp=True,
                    ),
                    fut_client,
                )
            )
        return cases

    def test_contract_protocol_lifecycle_and_canonical_instrument_ids(self) -> None:
        inst_reg = InstrumentRegistry()
        for case, client in self._build_cases():
            with self.subTest(adapter=case.name):
                conn = case.connector
                assert isinstance(conn, CcxtConnector)
                self.assertIsInstance(conn, BrokerConnector)
                self.assertTrue(client.sandbox_enabled)
                if conn.provider_id == "okx":
                    self.assertEqual(client.headers.get("x-simulated-trading"), "1")

                conn.connect()
                self.assertTrue(conn.health()["ok"])

                caps = conn.capabilities()
                self.assertIsInstance(caps, ExecutionCapabilities)
                self.assertEqual(caps.supports_short, case.supports_short)
                self.assertEqual(caps.supports_modify_sl_tp, case.supports_modify_sl_tp)

                # Canonical InstrumentId (colon-free 3rd segment) + raw CCXT symbol preservation
                iid = InstrumentId.parse(case.canonical_id)
                inst_spec = conn.to_instrument_spec(case.symbol)
                self.assertEqual(inst_spec.canonical_id, iid.canonical)
                if case.name.endswith("_futures"):
                    self.assertEqual(inst_spec.raw_symbol, "BTC/USDT:USDT")
                    self.assertNotIn(":", inst_spec.instrument_id.symbol)
                else:
                    self.assertEqual(inst_spec.raw_symbol, "BTC/USDT")
                inst_reg.register(inst_spec)

                spec = conn.get_symbol_spec(case.symbol)
                self.assertIsInstance(spec, SymbolSpec)
                self.assertGreater(spec.min_qty, 0.0)
                self.assertGreater(spec.qty_step, 0.0)
                self.assertGreater(spec.tick_size, 0.0)

                snap = conn.get_account_snapshot()
                self.assertIsInstance(snap, AccountSnapshot)
                self.assertEqual(snap.provider_id, conn.provider_id)
                self.assertEqual(snap.trade_mode, case.trade_mode)
                self.assertGreater(snap.balance, 0.0)

                reg = ConnectorRegistry()
                key = reg.register(conn)
                router = ExecutionRouter(reg)

                # Lot/tick/stops validation
                with self.assertRaises(InvalidQuantityError):
                    router.submit_order(
                        self.owner_id,
                        key,
                        OrderRequest(
                            client_order_id=f"{case.name}-badlot",
                            symbol=case.symbol,
                            side="BUY",
                            order_type="LIMIT",
                            quantity=case.bad_lot_qty,
                            price=case.limit_price,
                            expected_trade_mode=case.trade_mode,
                        ),
                    )
                with self.assertRaises(InvalidQuantityError):
                    router.submit_order(
                        self.owner_id,
                        key,
                        OrderRequest(
                            client_order_id=f"{case.name}-badtick",
                            symbol=case.symbol,
                            side="BUY",
                            order_type="LIMIT",
                            quantity=case.valid_qty,
                            price=case.bad_tick_price,
                            expected_trade_mode=case.trade_mode,
                        ),
                    )
                with self.assertRaises(StopsTooCloseError):
                    router.submit_order(
                        self.owner_id,
                        key,
                        OrderRequest(
                            client_order_id=f"{case.name}-badsl",
                            symbol=case.symbol,
                            side="BUY",
                            order_type="LIMIT",
                            quantity=case.valid_qty,
                            price=case.limit_price,
                            stop_loss=case.bad_sl_too_close,
                            expected_trade_mode=case.trade_mode,
                        ),
                    )

                # LIMIT -> open_orders -> modify -> cancel
                lim = router.submit_order(
                    self.owner_id,
                    key,
                    OrderRequest(
                        client_order_id=f"{case.name}-lim-1",
                        symbol=case.symbol,
                        side="BUY",
                        order_type="LIMIT",
                        quantity=case.valid_qty,
                        price=case.limit_price,
                        stop_loss=case.valid_sl,
                        expected_trade_mode=case.trade_mode,
                    ),
                )
                self.assertEqual(lim.status, "OPEN")
                self.assertTrue(any(o.order_id == lim.broker_order_id for o in conn.get_open_orders()))

                if case.supports_modify_sl_tp:
                    mod = conn.modify_order(
                        lim.broker_order_id,
                        OrderModifyRequest(stop_loss=case.valid_sl - spec.tick_size),
                    )
                    self.assertEqual(mod.status, "OPEN")
                else:
                    with self.assertRaises(CapabilityUnsupportedError):
                        conn.modify_order(
                            lim.broker_order_id,
                            OrderModifyRequest(price=case.limit_price),
                        )

                can = conn.cancel_order(lim.broker_order_id)
                self.assertEqual(can.status, "CANCELLED")

                # MARKET -> positions -> close_position
                mkt = router.submit_order(
                    self.owner_id,
                    key,
                    OrderRequest(
                        client_order_id=f"{case.name}-mkt-1",
                        symbol=case.symbol,
                        side="BUY",
                        order_type="MARKET",
                        quantity=case.valid_qty,
                        expected_trade_mode=case.trade_mode,
                    ),
                )
                self.assertEqual(mkt.status, "FILLED")
                positions = conn.get_positions()
                self.assertGreaterEqual(len(positions), 1)
                target = next(p for p in positions if case.symbol.startswith(p.symbol[:3]))
                closed = conn.close_position(target.position_id)
                self.assertEqual(closed.status, "FILLED")

                conn.disconnect()
                self.assertFalse(conn.health()["ok"])

        # Cross-provider ambiguity check on BTC/USDT (okx:spot:BTC/USDT vs bybit:spot:BTC/USDT)
        with self.assertRaises(AmbiguousInstrumentError) as amb_ctx:
            inst_reg.resolve("BTC/USDT")
        self.assertEqual(amb_ctx.exception.status_code, 409)

    def test_contract_idempotency_and_kill_switch_reduce_only(self) -> None:
        for case, client in self._build_cases():
            with self.subTest(adapter=case.name):
                reg = ConnectorRegistry()
                key = reg.register(case.connector)
                router1 = ExecutionRouter(reg)

                req = OrderRequest(
                    client_order_id=f"{case.name}-idem-1",
                    symbol=case.symbol,
                    side="BUY",
                    order_type="MARKET",
                    quantity=case.valid_qty,
                    expected_trade_mode=case.trade_mode,
                )
                first = router1.submit_order(self.owner_id, key, req)
                self.assertEqual(first.status, "FILLED")
                calls_after_first = client.create_calls

                router2 = ExecutionRouter(reg)
                replay = router2.submit_order(self.owner_id, key, req)
                self.assertEqual(replay.broker_order_id, first.broker_order_id)
                self.assertEqual(client.create_calls, calls_after_first)

                mutated = OrderRequest(
                    client_order_id=f"{case.name}-idem-1",
                    symbol=case.symbol,
                    side="BUY",
                    order_type="MARKET",
                    quantity=case.valid_qty * 2,
                    expected_trade_mode=case.trade_mode,
                )
                with self.assertRaises(CanonicalBrokerError) as conflict_ctx:
                    router2.submit_order(self.owner_id, key, mutated)
                self.assertEqual(conflict_ctx.exception.status_code, 409)
                self.assertEqual(conflict_ctx.exception.code, "IDEMPOTENCY_CONFLICT")
                self.assertEqual(client.create_calls, calls_after_first)

                # Kill switch blocks entry but allows reduce_only=True exit
                router2.autonomous_guard.set_kill_switch(
                    self.owner_id, active=True, reason="ccxt-contract"
                )
                try:
                    with self.assertRaises(CanonicalBrokerError) as ks_ctx:
                        router2.submit_order(
                            self.owner_id,
                            key,
                            OrderRequest(
                                client_order_id=f"{case.name}-ks-entry",
                                symbol=case.symbol,
                                side="BUY",
                                order_type="MARKET",
                                quantity=case.valid_qty,
                                expected_trade_mode=case.trade_mode,
                                reduce_only=False,
                            ),
                            actor_type="bot",
                            bot_id="bot-ccxt",
                        )
                    self.assertEqual(ks_ctx.exception.status_code, 423)

                    exit_res = router2.submit_order(
                        self.owner_id,
                        key,
                        OrderRequest(
                            client_order_id=f"{case.name}-ks-exit",
                            symbol=case.symbol,
                            side="SELL",
                            order_type="MARKET",
                            quantity=case.valid_qty,
                            expected_trade_mode=case.trade_mode,
                            reduce_only=True,
                        ),
                        actor_type="bot",
                        bot_id="bot-ccxt",
                    )
                    self.assertEqual(exit_res.status, "FILLED")
                finally:
                    router2.autonomous_guard.set_kill_switch(self.owner_id, active=False)

    def test_error_mapping_redaction_reconcile_and_resilience(self) -> None:
        for case, client in self._build_cases():
            with self.subTest(adapter=case.name):
                conn = case.connector
                assert isinstance(conn, CcxtConnector)
                reg = ConnectorRegistry()
                key = reg.register(conn)
                router = ExecutionRouter(reg)

                # __repr__ never leaks credentials
                rep = repr(conn)
                self.assertNotIn("SECRET123", rep)
                self.assertNotIn("SECRET456", rep)
                self.assertNotIn("SECRET789", rep)

                # 1. RateLimitExceeded -> RateLimitedError (429)
                client.fault_queue.append((ccxt.RateLimitExceeded("429 too many requests"), False))
                with self.assertRaises(RateLimitedError):
                    conn.place_order(
                        OrderRequest(
                            client_order_id=f"{case.name}-rl",
                            symbol=case.symbol,
                            side="BUY",
                            quantity=case.valid_qty,
                            expected_trade_mode=case.trade_mode,
                        )
                    )
                # Clear rate limiter block window for subsequent checks
                conn.rate_limiter = WeightAwareRateLimiter(conn.provider_id, weight_limit_per_min=1200)

                # 2. InsufficientFunds -> InsufficientMarginError (400)
                client.fault_queue.append((ccxt.InsufficientFunds("Not enough margin"), False))
                with self.assertRaises(InsufficientMarginError):
                    conn.place_order(
                        OrderRequest(
                            client_order_id=f"{case.name}-insuff",
                            symbol=case.symbol,
                            side="BUY",
                            quantity=case.valid_qty,
                            expected_trade_mode=case.trade_mode,
                        )
                    )

                # 3. AuthenticationError -> AuthExpiredError (401) + redacts key/secret/passphrase
                client.fault_queue.append(
                    (
                        ccxt.AuthenticationError(
                            f"Bad credentials key={conn._api_key} secret={conn._api_secret} pass={conn._passphrase}"
                        ),
                        False,
                    )
                )
                with self.assertRaises(AuthExpiredError) as auth_ctx:
                    conn.place_order(
                        OrderRequest(
                            client_order_id=f"{case.name}-auth",
                            symbol=case.symbol,
                            side="BUY",
                            quantity=case.valid_qty,
                            expected_trade_mode=case.trade_mode,
                        )
                    )
                msg = str(auth_ctx.exception)
                self.assertNotIn("SECRET123", msg)
                self.assertNotIn("SECRET456", msg)
                if conn._passphrase:
                    self.assertNotIn("SECRET789", msg)
                self.assertIn("[REDACTED]", msg)

                # 4. OrderNotFound -> OrderNotFoundError (404) (must precede InvalidOrder!)
                with self.assertRaises(OrderNotFoundError):
                    conn.cancel_order("non-existent-id")

                # 5. InvalidOrder -> InvalidQuantityError or StopsTooCloseError (422)
                client.fault_queue.append((ccxt.InvalidOrder("Stop loss trigger too close"), False))
                with self.assertRaises(StopsTooCloseError):
                    conn.place_order(
                        OrderRequest(
                            client_order_id=f"{case.name}-stops",
                            symbol=case.symbol,
                            side="BUY",
                            quantity=case.valid_qty,
                            expected_trade_mode=case.trade_mode,
                        )
                    )

                client.fault_queue.append((ccxt.InvalidOrder("Amount precision invalid"), False))
                with self.assertRaises(InvalidQuantityError):
                    conn.place_order(
                        OrderRequest(
                            client_order_id=f"{case.name}-qty",
                            symbol=case.symbol,
                            side="BUY",
                            quantity=case.valid_qty,
                            expected_trade_mode=case.trade_mode,
                        )
                    )

                # 6. RequestTimeout on order submission -> recorded on exchange -> router reconciles!
                client.fault_queue.append((ccxt.RequestTimeout("socket timeout"), True))
                rec = router.submit_order(
                    self.owner_id,
                    key,
                    OrderRequest(
                        client_order_id=f"{case.name}-rec-1",
                        symbol=case.symbol,
                        side="BUY",
                        quantity=case.valid_qty,
                        expected_trade_mode=case.trade_mode,
                    ),
                )
                self.assertEqual(rec.status, "FILLED")
                self.assertTrue(
                    router.has_completed_idempotency(
                        self.owner_id, key, f"{case.name}-rec-1"
                    )
                )

                # 7. Unrecorded NetworkError on order submission -> OrderUnknownError (502)
                client.fault_queue.append((ccxt.NetworkError("drop"), False))
                with self.assertRaises(OrderUnknownError) as unk_ctx:
                    router.submit_order(
                        self.owner_id,
                        key,
                        OrderRequest(
                            client_order_id=f"{case.name}-unrec-1",
                            symbol=case.symbol,
                            side="BUY",
                            quantity=case.valid_qty,
                            expected_trade_mode=case.trade_mode,
                        ),
                    )
                self.assertEqual(unk_ctx.exception.status_code, 502)

    def test_circuit_breaker_trips_and_bitget_gate_supported(self) -> None:
        now = [100.0]
        cb = ProviderCircuitBreaker(
            "okx", failure_threshold=2, base_backoff_sec=3.0, jitter_ratio=0.0, clock=lambda: now[0]
        )
        client = FakeCcxtClient("okx", market_mode="spot")
        conn = CcxtConnector(
            exchange_id="okx",
            api_key="k",
            api_secret="s",
            passphrase="p",
            client=client,
            circuit_breaker=cb,
        )
        client.fault_queue.append((ccxt.NetworkError("down1"), False))
        client.fault_queue.append((ccxt.NetworkError("down2"), False))
        for i in range(2):
            with self.assertRaises(OrderUnknownError):
                conn.place_order(
                    OrderRequest(
                        client_order_id=f"cb-{i}",
                        symbol="BTC/USDT",
                        side="BUY",
                        quantity=0.01,
                        expected_trade_mode="DEMO",
                    )
                )
        self.assertEqual(cb.state, "OPEN")
        with self.assertRaises(BrokerUnavailableError):
            conn.get_account_snapshot()

        # Bitget and Gate instantiate cleanly and resolve colon-free futures segments
        for eid in ("bitget", "gate"):
            c = CcxtConnector(
                exchange_id=eid,
                api_key="k",
                api_secret="s",
                market="futures",
                client=FakeCcxtClient(eid, market_mode="futures"),
            )
            self.assertEqual(c.provider_id, eid)
            self.assertEqual(canonical_ccxt_symbol_segment("BTC/USDT:USDT", "futures"), "BTC-USDT-SWAP")
            self.assertEqual(resolve_ccxt_raw_symbol("futures:BTC-USDT-SWAP", market="futures"), "BTC/USDT:USDT")


if __name__ == "__main__":
    unittest.main()
