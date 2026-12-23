"""Issue #76: AlpacaConnector unit + Shared Adapter Contract (#74) tests.

Runs against a real local Mock Alpaca HTTP Server (ThreadingHTTPServer on
127.0.0.1 ephemeral port — zero live network calls).
"""

from __future__ import annotations

import json
import os
import tempfile
import threading
import unittest
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from unittest.mock import patch

from BE import agent_risk, runtime_config, user_sync
from zonetrading_sdk.capabilities import ExecutionCapabilities
from zonetrading_sdk.connectors.alpaca import (
    ALPACA_LIVE_URL,
    ALPACA_PAPER_URL,
    AlpacaConnector,
    canonical_alpaca_instrument_id,
    strip_alpaca_symbol,
)
from zonetrading_sdk.connectors.base import BrokerConnector
from zonetrading_sdk.errors import (
    AuthExpiredError,
    BrokerUnavailableError,
    CanonicalBrokerError,
    InsufficientMarginError,
    InvalidQuantityError,
    MarketClosedError,
    OrderNotFoundError,
    OrderUnknownError,
    RateLimitedError,
    StopsTooCloseError,
)
from zonetrading_sdk.execution.registry import ConnectorRegistry
from zonetrading_sdk.execution.router import ExecutionRouter
from zonetrading_sdk.models import (
    AccountSnapshot,
    InstrumentId,
    InstrumentRegistry,
    OrderModifyRequest,
    OrderRequest,
    SymbolSpec,
)


class _MockAlpacaState:
    def __init__(self) -> None:
        self.api_key = "PK_MOCK_ALPACA_KEY_SECRET_001"
        self.api_secret = "SK_MOCK_ALPACA_SECRET_999"
        self.reset()

    def reset(self) -> None:
        self.cash = 100_000.0
        self.equity = 100_000.0
        self.positions: dict[str, dict[str, Any]] = {}
        self.orders: dict[str, dict[str, Any]] = {}
        self.orders_by_cid: dict[str, str] = {}
        self.next_order_num = 1
        self.request_log: list[dict[str, Any]] = []
        self.forced_error: tuple[int, dict[str, Any], dict[str, str]] | None = None
        self.prices: dict[str, float] = {
            "AAPL": 225.50,
            "VNM": 14.25,
            "SPY": 590.00,
        }


class _MockAlpacaServer:
    def __init__(self) -> None:
        self.state = _MockAlpacaState()
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None

    @property
    def base_url(self) -> str:
        assert self._server is not None
        host, port = self._server.server_address
        return f"http://{host}:{port}"

    def start(self) -> _MockAlpacaServer:
        state = self.state

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

            def _send(
                self,
                status: int,
                payload: Any = None,
                extra_headers: dict[str, str] | None = None,
            ) -> None:
                raw = b"" if payload is None else json.dumps(payload).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                for k, v in (extra_headers or {}).items():
                    self.send_header(k, v)
                self.end_headers()
                if raw:
                    self.wfile.write(raw)

            def _check_auth(self) -> bool:
                k = self.headers.get("APCA-API-KEY-ID")
                s = self.headers.get("APCA-API-SECRET-KEY")
                if k != state.api_key or s != state.api_secret:
                    self._send(401, {"code": 40110000, "message": "forbidden / invalid credentials"})
                    return False
                return True

            def _handle(self, method: str) -> None:
                parsed = urllib.parse.urlsplit(self.path)
                qs = urllib.parse.parse_qs(parsed.query)
                length = int(self.headers.get("Content-Length") or "0")
                raw_body = self.rfile.read(length).decode("utf-8") if length > 0 else ""
                body = json.loads(raw_body) if raw_body.strip() else {}

                state.request_log.append(
                    {"method": method, "path": parsed.path, "query": qs, "body": body}
                )

                if not self._check_auth():
                    return

                if state.forced_error is not None:
                    code, err_payload, err_headers = state.forced_error
                    state.forced_error = None
                    self._send(code, err_payload, err_headers)
                    return

                path = parsed.path

                if method == "GET" and path == "/v2/account":
                    self._send(
                        200,
                        {
                            "id": "acct-alpaca-paper-1",
                            "currency": "USD",
                            "cash": str(state.cash),
                            "equity": str(state.equity),
                            "last_equity": str(state.equity),
                            "initial_margin": "0",
                            "buying_power": str(state.cash * 2),
                            "multiplier": "2",
                            "trading_blocked": False,
                            "account_blocked": False,
                        },
                    )
                    return

                if method == "GET" and path.startswith("/v2/assets/"):
                    sym = urllib.parse.unquote(path.split("/v2/assets/", 1)[1]).upper()
                    if sym == "INVALIDXYZ":
                        self._send(404, {"code": 40410000, "message": f"asset not found: {sym}"})
                        return
                    self._send(
                        200,
                        {
                            "symbol": sym,
                            "name": f"{sym} US Equity",
                            "exchange": "ARCA" if sym == "VNM" else "NASDAQ",
                            "class": "us_equity",
                            "tradable": True,
                            "fractionable": True,
                        },
                    )
                    return

                if method == "GET" and path == "/v2/positions":
                    self._send(200, list(state.positions.values()))
                    return

                if method == "DELETE" and path.startswith("/v2/positions/"):
                    sym = urllib.parse.unquote(path.split("/v2/positions/", 1)[1]).upper()
                    pos = state.positions.get(sym)
                    if pos is None:
                        self._send(404, {"code": 40410000, "message": f"position {sym} not found"})
                        return
                    cur_qty = float(pos["qty"])
                    close_qty = float(qs["qty"][0]) if "qty" in qs else cur_qty
                    rem = round(cur_qty - close_qty, 8)
                    if rem <= 1e-8:
                        state.positions.pop(sym, None)
                    else:
                        pos["qty"] = str(rem)
                        pos["qty_available"] = str(rem)
                    oid = f"alp-close-{state.next_order_num}"
                    state.next_order_num += 1
                    px = state.prices.get(sym, 100.0)
                    order = {
                        "id": oid,
                        "client_order_id": f"close-{oid}",
                        "symbol": sym,
                        "qty": str(close_qty),
                        "filled_qty": str(close_qty),
                        "filled_avg_price": str(px),
                        "side": "sell" if pos["side"] == "long" else "buy",
                        "type": "market",
                        "status": "filled",
                        "created_at": "2026-12-22T15:00:00Z",
                        "updated_at": "2026-12-22T15:00:00Z",
                    }
                    state.orders[oid] = order
                    self._send(200, order)
                    return

                if method == "GET" and path == "/v2/orders:by_client_order_id":
                    cid = (qs.get("client_order_id") or [""])[0]
                    oid = state.orders_by_cid.get(cid)
                    if not oid or oid not in state.orders:
                        self._send(404, {"code": 40410000, "message": "order not found"})
                        return
                    self._send(200, state.orders[oid])
                    return

                if method == "GET" and path == "/v2/orders":
                    status_filter = (qs.get("status") or ["open"])[0]
                    rows = [
                        o
                        for o in state.orders.values()
                        if status_filter == "all"
                        or (status_filter == "open" and o["status"] in ("new", "accepted", "partially_filled"))
                    ]
                    self._send(200, rows)
                    return

                if method == "POST" and path == "/v2/orders":
                    sym = str(body.get("symbol") or "").upper()
                    qty = float(body.get("qty") or 0.0)
                    side = str(body.get("side") or "buy").lower()
                    otype = str(body.get("type") or "market").lower()
                    cid = str(body.get("client_order_id") or f"cid-{state.next_order_num}")
                    oid = f"alp-ord-{state.next_order_num}"
                    state.next_order_num += 1
                    px = state.prices.get(sym, 100.0)

                    if otype == "market":
                        status = "filled"
                        filled_qty = qty
                        fill_px = px
                        existing = state.positions.get(sym)
                        cur_q = float(existing["qty"]) if existing else 0.0
                        signed = qty if side == "buy" else -qty
                        new_q = round(cur_q + signed, 8)
                        if abs(new_q) <= 1e-8:
                            state.positions.pop(sym, None)
                        else:
                            state.positions[sym] = {
                                "symbol": sym,
                                "exchange": "ARCA" if sym == "VNM" else "NASDAQ",
                                "side": "long" if new_q > 0 else "short",
                                "qty": str(abs(new_q)),
                                "qty_available": str(abs(new_q)),
                                "avg_entry_price": str(fill_px),
                                "current_price": str(fill_px),
                                "lastday_price": str(fill_px),
                                "market_value": str(abs(new_q) * fill_px),
                                "unrealized_pl": "0.0",
                            }
                    else:
                        status = "new"
                        filled_qty = 0.0
                        fill_px = float(body.get("limit_price") or body.get("stop_price") or px)

                    order = {
                        "id": oid,
                        "client_order_id": cid,
                        "symbol": sym,
                        "qty": str(qty),
                        "filled_qty": str(filled_qty),
                        "filled_avg_price": str(fill_px) if filled_qty > 0 else None,
                        "limit_price": body.get("limit_price"),
                        "stop_price": body.get("stop_price"),
                        "side": side,
                        "type": otype,
                        "time_in_force": body.get("time_in_force", "day"),
                        "status": status,
                        "created_at": "2026-12-22T15:00:00Z",
                        "updated_at": "2026-12-22T15:00:00Z",
                    }
                    state.orders[oid] = order
                    state.orders_by_cid[cid] = oid
                    self._send(200, order)
                    return

                if method == "PATCH" and path.startswith("/v2/orders/"):
                    oid = urllib.parse.unquote(path.split("/v2/orders/", 1)[1])
                    order = state.orders.get(oid)
                    if order is None:
                        self._send(404, {"code": 40410000, "message": "order not found"})
                        return
                    if "limit_price" in body:
                        order["limit_price"] = body["limit_price"]
                    if "stop_price" in body:
                        order["stop_price"] = body["stop_price"]
                    order["status"] = "accepted"
                    self._send(200, order)
                    return

                if method == "DELETE" and path.startswith("/v2/orders/"):
                    oid = urllib.parse.unquote(path.split("/v2/orders/", 1)[1])
                    order = state.orders.get(oid)
                    if order is None:
                        self._send(404, {"code": 40410000, "message": "order not found"})
                        return
                    order["status"] = "canceled"
                    self._send(204, None)
                    return

                self._send(404, {"message": f"unhandled mock path: {method} {path}"})

            def do_GET(self) -> None:
                self._handle("GET")

            def do_POST(self) -> None:
                self._handle("POST")

            def do_PATCH(self) -> None:
                self._handle("PATCH")

            def do_DELETE(self) -> None:
                self._handle("DELETE")

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return self

    def stop(self) -> None:
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()
            self._server = None


class AlpacaConnectorContractTests(unittest.TestCase):
    mock_server: _MockAlpacaServer

    @classmethod
    def setUpClass(cls) -> None:
        cls.mock_server = _MockAlpacaServer().start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.mock_server.stop()

    def setUp(self) -> None:
        self.mock_server.state.reset()
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        db_path = os.path.join(self.tmpdir.name, "alpaca_contract.sqlite3")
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
        self.owner_id = "alpaca_contract_owner"
        agent_risk.save_policy(
            self.owner_id,
            {
                "max_lot": 500.0,
                "require_sl": False,
                "allow_live_execution": True,
            },
        )

    def _make_connector(self, *, paper: bool = True) -> AlpacaConnector:
        return AlpacaConnector(
            api_key=self.mock_server.state.api_key,
            api_secret=self.mock_server.state.api_secret,
            account_id="alpaca-paper-01" if paper else "alpaca-live-01",
            paper=paper,
            base_url=self.mock_server.base_url,
        )

    def test_paper_and_live_default_urls_and_secret_redaction(self) -> None:
        paper_conn = AlpacaConnector(
            api_key="PK_SECRET_123",
            api_secret="SK_SUPER_SECRET_456",
            paper=True,
        )
        live_conn = AlpacaConnector(
            api_key="PK_SECRET_123",
            api_secret="SK_SUPER_SECRET_456",
            paper=False,
        )
        self.assertEqual(paper_conn.base_url, ALPACA_PAPER_URL)
        self.assertEqual(paper_conn.trade_mode, "DEMO")
        self.assertEqual(live_conn.base_url, ALPACA_LIVE_URL)
        self.assertEqual(live_conn.trade_mode, "REAL")

        # Secrets MUST NEVER appear in repr or health()
        self.assertNotIn("PK_SECRET_123", repr(paper_conn))
        self.assertNotIn("SK_SUPER_SECRET_456", repr(paper_conn))
        health_json = json.dumps(paper_conn.health())
        self.assertNotIn("PK_SECRET_123", health_json)
        self.assertNotIn("SK_SUPER_SECRET_456", health_json)

        # Canonical symbol helpers
        self.assertEqual(canonical_alpaca_instrument_id("vnm"), "alpaca:stock:VNM")
        self.assertEqual(canonical_alpaca_instrument_id("stock:AAPL"), "alpaca:stock:AAPL")
        self.assertEqual(strip_alpaca_symbol("alpaca:stock:VNM"), "VNM")

    def test_shared_adapter_contract_lifecycle_and_fractional_qty(self) -> None:
        conn = self._make_connector(paper=True)
        self.assertIsInstance(conn, BrokerConnector)

        conn.connect()
        health = conn.health()
        self.assertTrue(health["ok"])
        self.assertEqual(health["providerId"], "alpaca")

        caps = conn.capabilities()
        self.assertIsInstance(caps, ExecutionCapabilities)
        self.assertTrue(caps.supports_paper_testnet)
        self.assertTrue(caps.supports_limit_orders)
        self.assertTrue(caps.supports_stop_orders)
        self.assertTrue(caps.supports_modify_sl_tp)

        # Canonical InstrumentId & SymbolSpec
        spec = conn.get_symbol_spec("alpaca:stock:AAPL")
        self.assertIsInstance(spec, SymbolSpec)
        self.assertEqual(spec.symbol, "AAPL")
        self.assertEqual(spec.quote_currency, "USD")
        self.assertAlmostEqual(spec.min_qty, 0.0001)
        self.assertAlmostEqual(spec.tick_size, 0.01)

        inst_spec = conn.to_instrument_spec("AAPL")
        self.assertEqual(inst_spec.canonical_id, "alpaca:stock:AAPL")
        inst_reg = InstrumentRegistry()
        inst_reg.register(inst_spec)
        self.assertEqual(inst_reg.resolve("alpaca:stock:AAPL").raw_symbol, "AAPL")

        # Account snapshot
        snap = conn.get_account_snapshot()
        self.assertIsInstance(snap, AccountSnapshot)
        self.assertEqual(snap.provider_id, "alpaca")
        self.assertEqual(snap.currency, "USD")
        self.assertEqual(snap.trade_mode, "DEMO")
        self.assertGreater(snap.balance, 0.0)

        # ExecutionRouter validation + full order lifecycle
        reg = ConnectorRegistry()
        key = reg.register(conn)
        router = ExecutionRouter(reg)

        # Bad lot step -> InvalidQuantityError (422)
        with self.assertRaises(InvalidQuantityError) as lot_ctx:
            router.submit_order(
                self.owner_id,
                key,
                OrderRequest(
                    client_order_id="alpaca-badlot",
                    symbol="AAPL",
                    side="BUY",
                    order_type="LIMIT",
                    quantity=0.00005,
                    price=220.0,
                    expected_trade_mode="DEMO",
                ),
            )
        self.assertEqual(lot_ctx.exception.status_code, 422)

        # Bad tick size -> InvalidQuantityError (422)
        with self.assertRaises(InvalidQuantityError):
            router.submit_order(
                self.owner_id,
                key,
                OrderRequest(
                    client_order_id="alpaca-badtick",
                    symbol="AAPL",
                    side="BUY",
                    order_type="LIMIT",
                    quantity=1.0,
                    price=220.005,
                    expected_trade_mode="DEMO",
                ),
            )

        # Stops too close -> StopsTooCloseError (422)
        with self.assertRaises(StopsTooCloseError) as sl_ctx:
            router.submit_order(
                self.owner_id,
                key,
                OrderRequest(
                    client_order_id="alpaca-badsl",
                    symbol="AAPL",
                    side="BUY",
                    order_type="LIMIT",
                    quantity=1.0,
                    price=220.0,
                    stop_loss=220.5,
                    expected_trade_mode="DEMO",
                ),
            )
        self.assertEqual(sl_ctx.exception.status_code, 422)

        # LIMIT -> open_orders -> modify -> cancel
        lim = router.submit_order(
            self.owner_id,
            key,
            OrderRequest(
                client_order_id="alpaca-lim-1",
                symbol="AAPL",
                side="BUY",
                order_type="LIMIT",
                quantity=2.0,
                price=215.0,
                expected_trade_mode="DEMO",
            ),
        )
        self.assertIn(lim.status, ("OPEN", "PENDING"))
        open_orders = conn.get_open_orders()
        self.assertTrue(any(o.order_id == lim.broker_order_id for o in open_orders))

        mod_res = conn.modify_order(lim.broker_order_id, OrderModifyRequest(price=214.5))
        self.assertIn(mod_res.status, ("OPEN", "PENDING"))

        can_res = conn.cancel_order(lim.broker_order_id)
        self.assertEqual(can_res.status, "CANCELLED")

        # MARKET BUY with FRACTIONAL quantity (0.25 shares)
        mkt = router.submit_order(
            self.owner_id,
            key,
            OrderRequest(
                client_order_id="alpaca-frac-1",
                symbol="AAPL",
                side="BUY",
                order_type="MARKET",
                quantity=0.25,
                expected_trade_mode="DEMO",
            ),
        )
        self.assertEqual(mkt.status, "FILLED")
        self.assertAlmostEqual(mkt.filled_qty, 0.25)

        positions = conn.get_positions()
        self.assertEqual(len(positions), 1)
        pos = positions[0]
        self.assertEqual(pos.position_id, "alpaca:stock:AAPL")
        self.assertEqual(pos.symbol, "AAPL")
        self.assertAlmostEqual(pos.quantity, 0.25)
        self.assertEqual(pos.extra["asset_class"], "us_stock")
        self.assertEqual(pos.extra["currency"], "USD")

        # Partial fractional close (0.10) then full close
        partial_close = conn.close_position(pos.position_id, quantity=0.10)
        self.assertEqual(partial_close.status, "FILLED")
        self.assertAlmostEqual(conn.get_positions()[0].quantity, 0.15)

        full_close = conn.close_position(pos.position_id)
        self.assertEqual(full_close.status, "FILLED")
        self.assertEqual(len(conn.get_positions()), 0)

        conn.disconnect()
        self.assertFalse(conn.health()["ok"])

    def test_idempotency_reconcile_and_kill_switch_invariants(self) -> None:
        conn = self._make_connector(paper=True)
        reg = ConnectorRegistry()
        key = reg.register(conn)
        router1 = ExecutionRouter(reg)

        req = OrderRequest(
            client_order_id="alpaca-idem-001",
            symbol="VNM",
            side="BUY",
            order_type="MARKET",
            quantity=1.5,
            expected_trade_mode="DEMO",
        )
        first = router1.submit_order(self.owner_id, key, req)
        self.assertEqual(first.status, "FILLED")
        posts_after_first = sum(
            1 for r in self.mock_server.state.request_log if r["method"] == "POST"
        )

        # Replay via fresh router -> 0 extra POST calls
        router2 = ExecutionRouter(reg)
        replayed = router2.submit_order(self.owner_id, key, req)
        self.assertEqual(replayed.broker_order_id, first.broker_order_id)
        self.assertEqual(
            sum(1 for r in self.mock_server.state.request_log if r["method"] == "POST"),
            posts_after_first,
        )

        # Mutated payload -> 409 IDEMPOTENCY_CONFLICT
        mutated = OrderRequest(
            client_order_id="alpaca-idem-001",
            symbol="VNM",
            side="BUY",
            order_type="MARKET",
            quantity=3.0,
            expected_trade_mode="DEMO",
        )
        with self.assertRaises(CanonicalBrokerError) as conflict_ctx:
            router2.submit_order(self.owner_id, key, mutated)
        self.assertEqual(conflict_ctx.exception.status_code, 409)
        self.assertEqual(conflict_ctx.exception.code, "IDEMPOTENCY_CONFLICT")

        # Reconcile order by client_order_id
        reconciled = conn.reconcile_order("alpaca-idem-001")
        self.assertIsNotNone(reconciled)
        assert reconciled is not None
        self.assertEqual(reconciled.broker_order_id, first.broker_order_id)
        self.assertIsNone(conn.reconcile_order("does-not-exist-cid"))

        # Kill Switch blocks new bot entries (423 kill_switch_active) but allows reduce_only exits
        router1.autonomous_guard.set_kill_switch(
            self.owner_id, active=True, reason="Contract kill-switch"
        )
        try:
            with self.assertRaises(CanonicalBrokerError) as ks_ctx:
                router1.submit_order(
                    self.owner_id,
                    key,
                    OrderRequest(
                        client_order_id="alpaca-ks-blocked",
                        symbol="VNM",
                        side="BUY",
                        order_type="MARKET",
                        quantity=1.0,
                        expected_trade_mode="DEMO",
                        reduce_only=False,
                    ),
                    actor_type="bot",
                    bot_id="bot-alpaca-contract",
                )
            self.assertEqual(ks_ctx.exception.status_code, 423)
            self.assertEqual(ks_ctx.exception.code, "kill_switch_active")
            exit_receipt = router1.submit_order(
                self.owner_id,
                key,
                OrderRequest(
                    client_order_id="alpaca-ks-reduce",
                    symbol="VNM",
                    side="SELL",
                    order_type="MARKET",
                    quantity=1.5,
                    expected_trade_mode="DEMO",
                    reduce_only=True,
                ),
                actor_type="bot",
                bot_id="bot-alpaca-contract",
            )
            self.assertEqual(exit_receipt.status, "FILLED")
        finally:
            router1.autonomous_guard.set_kill_switch(self.owner_id, active=False)

    def test_canonical_error_mapping_and_secret_redaction(self) -> None:
        conn = self._make_connector(paper=True)

        # Invalid credentials -> AuthExpiredError (401)
        bad_conn = AlpacaConnector(
            api_key="WRONG_KEY",
            api_secret="WRONG_SECRET",
            base_url=self.mock_server.base_url,
        )
        with self.assertRaises(AuthExpiredError):
            bad_conn.connect()

        # 429 -> RateLimitedError (use dedicated connector so Retry-After cooldown doesn't block subsequent checks)
        rl_conn = self._make_connector(paper=True)
        self.mock_server.state.forced_error = (
            429,
            {"message": "too many requests"},
            {"Retry-After": "2"},
        )
        with self.assertRaises(RateLimitedError) as rl_ctx:
            rl_conn.get_account_snapshot()
        self.assertGreaterEqual(rl_ctx.exception.retry_after or 0.0, 2.0)

        # 403 insufficient buying power -> InsufficientMarginError
        self.mock_server.state.forced_error = (
            403,
            {"code": 40310000, "message": "insufficient buying power"},
            {},
        )
        with self.assertRaises(InsufficientMarginError):
            conn.place_order(
                OrderRequest(
                    client_order_id="err-margin",
                    symbol="AAPL",
                    side="BUY",
                    order_type="MARKET",
                    quantity=100.0,
                    expected_trade_mode="DEMO",
                )
            )

        # 422 market closed -> MarketClosedError
        self.mock_server.state.forced_error = (
            422,
            {"message": "market is closed for extended order"},
            {},
        )
        with self.assertRaises(MarketClosedError):
            conn.place_order(
                OrderRequest(
                    client_order_id="err-closed",
                    symbol="AAPL",
                    side="BUY",
                    order_type="MARKET",
                    quantity=1.0,
                    expected_trade_mode="DEMO",
                )
            )

        # 404 -> OrderNotFoundError
        with self.assertRaises(OrderNotFoundError):
            conn.cancel_order("non-existent-order-id")

        # 503 with echoed secret -> BrokerUnavailableError with redacted message
        self.mock_server.state.forced_error = (
            503,
            {"message": f"upstream error echoing {self.mock_server.state.api_secret}"},
            {},
        )
        with self.assertRaises(BrokerUnavailableError) as err_ctx:
            conn.get_account_snapshot()
        self.assertNotIn(self.mock_server.state.api_secret, str(err_ctx.exception))
        self.assertIn("[REDACTED]", str(err_ctx.exception))

        # Network timeout during order submission -> OrderUnknownError
        def _timeout_transport(
            method: str, url: str, headers: dict[str, str], body: str | None, timeout: float
        ) -> tuple[int, dict[str, str], str]:
            raise TimeoutError("simulated timeout")

        timeout_conn = AlpacaConnector(
            api_key="PK_T",
            api_secret="SK_T",
            base_url="http://127.0.0.1:9",
            transport=_timeout_transport,
        )
        with self.assertRaises(OrderUnknownError):
            timeout_conn.place_order(
                OrderRequest(
                    client_order_id="err-timeout",
                    symbol="AAPL",
                    side="BUY",
                    order_type="MARKET",
                    quantity=1.0,
                    expected_trade_mode="DEMO",
                )
            )


if __name__ == "__main__":
    unittest.main()
