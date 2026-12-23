"""Issue #74: Shared Adapter Contract Test Suite & Local Mock Exchange Harness tests.

Executes a parameterized contract suite across ALL 4 broker adapter families:
- PaperConnector (in-memory)
- BinanceConnector (Spot & Futures via HttpTransport -> MockExchangeHarness)
- VnStockConnector (DNSE LightSpeed & SSI Bearer via HttpTransport -> MockExchangeHarness)
- Mt5Connector (with MockMt5Module + LiveTrading)

Target runtime: < 2.0s. Zero live network calls.
"""

from __future__ import annotations

import os
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from types import SimpleNamespace
from typing import Any, Callable
from unittest.mock import patch

from BE import agent_risk, runtime_config, user_sync
from BE.live_trading import LiveTrading
from BE.priority_lock import PriorityLock
from zonetrading_sdk.capabilities import ExecutionCapabilities
from zonetrading_sdk.connectors.base import (
    BrokerConnector,
    ClockSync,
    ProviderCircuitBreaker,
    WeightAwareRateLimiter,
)
from zonetrading_sdk.connectors.binance import BinanceConnector
from zonetrading_sdk.connectors.mt5 import Mt5Connector
from zonetrading_sdk.connectors.paper import PaperConnector
from zonetrading_sdk.connectors.vn_stock import VN_DNSE_LIGHTSPEED_URL, VnStockConnector
from zonetrading_sdk.errors import (
    AuthExpiredError,
    BrokerUnavailableError,
    CanonicalBrokerError,
    CapabilityUnsupportedError,
    InsufficientMarginError,
    InvalidQuantityError,
    OrderUnknownError,
    RateLimitedError,
    StopsTooCloseError,
)
from zonetrading_sdk.execution.registry import ConnectorRegistry
from zonetrading_sdk.execution.router import ExecutionRouter, TokenBucketRateLimiter
from zonetrading_sdk.models import (
    AccountSnapshot,
    AmbiguousInstrumentError,
    InstrumentId,
    InstrumentRegistry,
    InstrumentSpec,
    OrderModifyRequest,
    OrderRequest,
    SymbolSpec,
    TradeMode,
    resolve_underlying,
)
from zonetrading_sdk.tests.mock_exchange_harness import (
    FaultInjection,
    MockExchangeHarness,
    MockWebSocketStream,
    decode_ws_frame,
    encode_ws_frame,
)


def _paper_quote_provider(symbol: str) -> tuple[dict[str, float], dict[str, Any]]:
    quotes = {
        "XAUUSD": {"bid": 2650.0, "ask": 2650.5},
        "BTCUSDT": {"bid": 68000.0, "ask": 68010.0},
    }
    q = quotes.get(symbol.upper(), {"bid": 100.0, "ask": 100.2})
    inst = {
        "minLot": 0.01,
        "lotStep": 0.01,
        "maxLot": 100.0,
        "tickSize": 0.01,
        "valuePerPrice": 100.0 if symbol.upper() == "XAUUSD" else 1.0,
        "stopsLevel": 0.5,
    }
    return q, inst


class _MockMt5Module:
    """Minimal pure-Python MetaTrader5 module mock for Mt5Connector contract tests."""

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
        self.next_ticket = 7001
        self.next_retcode: int | None = self.TRADE_RETCODE_DONE
        self.next_comment = "Done"
        self.return_none_on_send = False
        self.record_before_none = False

    def account_info(self) -> Any:
        return SimpleNamespace(
            login=998877,
            server="MockMT5-Demo",
            trade_mode=self.trade_mode,
            currency="USD",
            balance=50000.0,
            equity=50000.0,
            margin=0.0,
            margin_free=50000.0,
            profit=0.0,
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
            trade_stops_level=50,  # 0.50
            currency_profit="USD",
            filling_mode=2,
            trade_exemode=self.SYMBOL_TRADE_EXECUTION_MARKET,
        )

    def symbol_info_tick(self, symbol: str) -> Any:
        return SimpleNamespace(bid=2650.0, ask=2650.5, time_msc=int(time.time() * 1000))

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
        if self.return_none_on_send:
            self.return_none_on_send = False
            if self.record_before_none:
                self.record_before_none = False
                self._apply_send(request)
            return None
        retcode = self.next_retcode
        if retcode not in (
            self.TRADE_RETCODE_DONE,
            self.TRADE_RETCODE_DONE_PARTIAL,
            self.TRADE_RETCODE_PLACED,
            self.TRADE_RETCODE_NO_CHANGES,
        ):
            self.next_retcode = self.TRADE_RETCODE_DONE
            return SimpleNamespace(
                retcode=retcode,
                order=0,
                deal=0,
                volume=0.0,
                price=0.0,
                comment=self.next_comment,
            )
        return self._apply_send(request)

    def _apply_send(self, request: dict[str, Any]) -> Any:
        ticket = self.next_ticket
        self.next_ticket += 1
        action = request["action"]
        if action == self.TRADE_ACTION_DEAL and "position" not in request:
            is_buy = request["type"] == self.ORDER_TYPE_BUY
            px = 2650.5 if is_buy else 2650.0
            self.positions.append(
                SimpleNamespace(
                    ticket=ticket,
                    symbol=request["symbol"],
                    type=self.POSITION_TYPE_BUY if is_buy else self.POSITION_TYPE_SELL,
                    volume=float(request["volume"]),
                    price_open=px,
                    price_current=px,
                    sl=float(request.get("sl", 0.0)),
                    tp=float(request.get("tp", 0.0)),
                    profit=0.0,
                    commission=0.0,
                    swap=0.0,
                    time=int(time.time()),
                    magic=int(request.get("magic", 2601029)),
                    comment=str(request.get("comment", "")),
                )
            )
            return SimpleNamespace(
                retcode=self.TRADE_RETCODE_DONE,
                order=ticket,
                deal=ticket,
                volume=float(request["volume"]),
                price=px,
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
                    magic=int(request.get("magic", 2601029)),
                    comment=str(request.get("comment", "")),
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


@dataclass
class AdapterCase:
    name: str
    connector: BrokerConnector
    canonical_id: str
    symbol: str
    trade_mode: TradeMode
    valid_qty: float
    bad_lot_qty: float
    limit_price: float
    bad_tick_price: float
    valid_sl: float
    bad_sl_too_close: float
    supports_short: bool
    supports_modify_sl_tp: bool
    inject_seed_position: Callable[[], None] | None = None
    mt5_mock: _MockMt5Module | None = None
    path_pattern: str = ".*"


class SharedAdapterContractTests(unittest.TestCase):
    harness: MockExchangeHarness

    @classmethod
    def setUpClass(cls) -> None:
        cls.harness = MockExchangeHarness().start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.harness.stop()

    def setUp(self) -> None:
        self.harness.reset()
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        db_path = os.path.join(self.tmpdir.name, "contract.sqlite3")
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
        self.owner_id = "contract_owner"
        agent_risk.save_policy(
            self.owner_id,
            {
                "max_lot": 500.0,
                "require_sl": False,
                "allow_live_execution": True,
            },
        )

    def _build_cases(self) -> list[AdapterCase]:
        h = self.harness

        paper = PaperConnector(
            account_id="paper-contract",
            quote_provider=_paper_quote_provider,
            in_memory=True,
        )
        binance_spot = BinanceConnector(
            api_key=h.binance_api_key,
            api_secret=h.binance_api_secret,
            account_id="spot-contract",
            market="spot",
            testnet=True,
            transport=h.make_binance_transport(),
        )
        binance_futures = BinanceConnector(
            api_key=h.binance_api_key,
            api_secret=h.binance_api_secret,
            account_id="fut-contract",
            market="futures",
            testnet=True,
            transport=h.make_binance_transport(),
        )
        vn_dnse = VnStockConnector(
            provider_id="vn-dnse",
            account_id=h.dnse_account_id,
            api_key=h.dnse_api_key,
            api_secret=h.dnse_api_secret,
            auth_mode="dnse_lightspeed",
            base_url=h.base_url,
            trade_mode="REAL",
            enforce_session_hours=False,
            symbol_specs={
                "HPG": SymbolSpec(
                    symbol="HPG",
                    min_qty=100.0,
                    qty_step=100.0,
                    max_qty=500_000.0,
                    tick_size=50.0,
                    contract_size=1.0,
                    stops_level=100.0,
                    quote_currency="VND",
                )
            },
            transport=h.make_vn_transport(),
        )
        vn_ssi = VnStockConnector(
            provider_id="vn-ssi",
            account_id=h.ssi_account_id,
            access_token=h.vn_access_token,
            trading_token=h.vn_trading_token,
            auth_mode="bearer",
            base_url=h.base_url,
            trade_mode="REAL",
            enforce_session_hours=False,
            symbol_specs={
                "VNM": SymbolSpec(
                    symbol="VNM",
                    min_qty=100.0,
                    qty_step=100.0,
                    max_qty=500_000.0,
                    tick_size=100.0,
                    contract_size=1.0,
                    stops_level=200.0,
                    quote_currency="VND",
                )
            },
            transport=h.make_vn_transport(),
        )
        mt5_mock = _MockMt5Module(trade_mode=0)
        lt = LiveTrading(
            mt5_mock,
            PriorityLock(),
            lambda: None,
            lambda sym: sym,
            lambda info: {"login": info.login, "server": info.server},
            lambda rows: [],
            lambda ts: "2026-12-22T10:00:00Z",
        )
        mt5 = Mt5Connector(live_trading=lt, account_id="mt5-contract")

        return [
            AdapterCase(
                name="paper",
                connector=paper,
                canonical_id="paper:paper:XAUUSD",
                symbol="XAUUSD",
                trade_mode="PAPER",
                valid_qty=0.1,
                bad_lot_qty=0.015,
                limit_price=2640.0,
                bad_tick_price=2640.005,
                valid_sl=2630.0,
                bad_sl_too_close=2639.8,
                supports_short=True,
                supports_modify_sl_tp=True,
            ),
            AdapterCase(
                name="binance_spot",
                connector=binance_spot,
                canonical_id="binance:spot:BTCUSDT",
                symbol="BTCUSDT",
                trade_mode="DEMO",
                valid_qty=0.01,
                bad_lot_qty=0.0005,
                limit_price=67000.0,
                bad_tick_price=67000.005,
                valid_sl=66000.0,
                bad_sl_too_close=67500.0,
                supports_short=False,
                supports_modify_sl_tp=False,
                path_pattern=r"^/api/v3/",
            ),
            AdapterCase(
                name="binance_futures",
                connector=binance_futures,
                canonical_id="binance-futures:futures:BTCUSDT",
                symbol="BTCUSDT",
                trade_mode="DEMO",
                valid_qty=0.01,
                bad_lot_qty=0.0005,
                limit_price=67000.0,
                bad_tick_price=67000.005,
                valid_sl=66000.0,
                bad_sl_too_close=67500.0,
                supports_short=True,
                supports_modify_sl_tp=True,
                path_pattern=r"^/fapi/",
            ),
            AdapterCase(
                name="vn_dnse",
                connector=vn_dnse,
                canonical_id="vn-dnse:stock:HPG",
                symbol="HPG",
                trade_mode="REAL",
                valid_qty=100.0,
                bad_lot_qty=50.0,
                limit_price=28000.0,
                bad_tick_price=28015.0,
                valid_sl=27000.0,
                bad_sl_too_close=27950.0,
                supports_short=False,
                supports_modify_sl_tp=False,
                inject_seed_position=lambda: h.seed_vn_position("HPG", 200.0),
                path_pattern=r"^/order-service/",
            ),
            AdapterCase(
                name="vn_ssi",
                connector=vn_ssi,
                canonical_id="vn-ssi:stock:VNM",
                symbol="VNM",
                trade_mode="REAL",
                valid_qty=100.0,
                bad_lot_qty=50.0,
                limit_price=72000.0,
                bad_tick_price=72025.0,
                valid_sl=70000.0,
                bad_sl_too_close=71900.0,
                supports_short=False,
                supports_modify_sl_tp=False,
                inject_seed_position=lambda: h.seed_vn_position("VNM", 200.0),
                path_pattern=r"^/api/v2/Trading/",
            ),
            AdapterCase(
                name="mt5",
                connector=mt5,
                canonical_id="mt5:forex:XAUUSD",
                symbol="XAUUSD",
                trade_mode="DEMO",
                valid_qty=0.1,
                bad_lot_qty=0.015,
                limit_price=2640.0,
                bad_tick_price=2640.005,
                valid_sl=2630.0,
                bad_sl_too_close=2639.8,
                supports_short=True,
                supports_modify_sl_tp=True,
                mt5_mock=mt5_mock,
            ),
        ]

    def test_protocol_capabilities_canonical_ids_and_lifecycle(self) -> None:
        cases = self._build_cases()
        inst_reg = InstrumentRegistry()
        for case in cases:
            with self.subTest(adapter=case.name):
                self.harness.reset()
                conn = case.connector
                self.assertIsInstance(conn, BrokerConnector)

                conn.connect()
                health = conn.health()
                self.assertTrue(health["ok"])
                self.assertEqual(health["providerId"], conn.provider_id)

                caps = conn.capabilities()
                self.assertIsInstance(caps, ExecutionCapabilities)
                self.assertEqual(caps.supports_short, case.supports_short)
                self.assertEqual(caps.supports_modify_sl_tp, case.supports_modify_sl_tp)

                # Canonical InstrumentId & InstrumentRegistry
                iid = InstrumentId.parse(case.canonical_id)
                spec = conn.get_symbol_spec(case.symbol)
                self.assertIsInstance(spec, SymbolSpec)
                self.assertGreater(spec.min_qty, 0.0)
                self.assertGreater(spec.qty_step, 0.0)
                self.assertGreater(spec.tick_size, 0.0)
                inst_reg.register(
                    InstrumentSpec(
                        instrument_id=iid,
                        raw_symbol=case.symbol,
                        underlying=resolve_underlying(case.canonical_id),
                        tick_size=spec.tick_size,
                        min_lot=spec.min_qty,
                        lot_step=spec.qty_step,
                        quote_currency=spec.quote_currency,
                    )
                )

                snap = conn.get_account_snapshot()
                self.assertIsInstance(snap, AccountSnapshot)
                self.assertEqual(snap.provider_id, conn.provider_id)
                self.assertEqual(snap.trade_mode, case.trade_mode)
                self.assertGreater(snap.balance, 0.0)

                # Router lot/tick/stops validation + full order lifecycle
                reg = ConnectorRegistry()
                key = reg.register(conn)
                router = ExecutionRouter(reg)

                # Bad lot step -> InvalidQuantityError (422)
                with self.assertRaises(InvalidQuantityError) as lot_ctx:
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
                self.assertEqual(lot_ctx.exception.code, "INVALID_LOT_STEP")
                self.assertEqual(lot_ctx.exception.status_code, 422)

                # Bad tick size -> InvalidQuantityError (422)
                with self.assertRaises(InvalidQuantityError) as tick_ctx:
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
                self.assertEqual(tick_ctx.exception.code, "INVALID_LOT_STEP")

                # Stops too close / wrong side -> StopsTooCloseError (422)
                with self.assertRaises(StopsTooCloseError) as sl_ctx:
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
                self.assertEqual(sl_ctx.exception.code, "STOPS_TOO_CLOSE")
                self.assertEqual(sl_ctx.exception.status_code, 422)

                # LIMIT order -> get_open_orders -> modify (or CapabilityUnsupportedError) -> cancel
                lim_receipt = router.submit_order(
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
                self.assertIn(lim_receipt.status, ("OPEN", "PENDING"))
                open_orders = conn.get_open_orders()
                self.assertTrue(any(o.order_id == lim_receipt.broker_order_id for o in open_orders))

                if case.supports_modify_sl_tp:
                    mod_req = (
                        OrderModifyRequest(price=case.limit_price - spec.tick_size)
                        if case.name == "binance_futures"
                        else OrderModifyRequest(stop_loss=case.valid_sl - spec.tick_size)
                    )
                    mod_res = conn.modify_order(lim_receipt.broker_order_id, mod_req)
                    self.assertIn(mod_res.status, ("OPEN", "PENDING"))
                else:
                    with self.assertRaises(CapabilityUnsupportedError):
                        conn.modify_order(lim_receipt.broker_order_id, OrderModifyRequest(price=case.limit_price))

                can_res = conn.cancel_order(lim_receipt.broker_order_id)
                self.assertEqual(can_res.status, "CANCELLED")

                # MARKET BUY -> get_positions -> close_position
                mkt_receipt = router.submit_order(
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
                self.assertEqual(mkt_receipt.status, "FILLED")
                positions = conn.get_positions()
                self.assertGreaterEqual(len(positions), 1)
                target_pos = next(p for p in positions if case.symbol.startswith(p.symbol[:3]))
                close_res = conn.close_position(target_pos.position_id)
                self.assertEqual(close_res.status, "FILLED")

                conn.disconnect()
                self.assertFalse(conn.health()["ok"])

        # Cross-provider bare symbol collision check (BTCUSDT on binance spot vs binance-futures)
        with self.assertRaises(AmbiguousInstrumentError) as amb_ctx:
            inst_reg.resolve("BTCUSDT")
        self.assertEqual(amb_ctx.exception.status_code, 409)
        self.assertEqual(amb_ctx.exception.code, "ambiguous_instrument")

    def test_idempotent_replay_and_409_conflict_across_all_adapters(self) -> None:
        for case in self._build_cases():
            with self.subTest(adapter=case.name):
                self.harness.reset()
                reg = ConnectorRegistry()
                key = reg.register(case.connector)
                router1 = ExecutionRouter(reg)

                req = OrderRequest(
                    client_order_id=f"{case.name}-idem-001",
                    symbol=case.symbol,
                    side="BUY",
                    order_type="MARKET",
                    quantity=case.valid_qty,
                    expected_trade_mode=case.trade_mode,
                )
                first = router1.submit_order(self.owner_id, key, req)
                self.assertEqual(first.status, "FILLED")
                post_calls_after_first = sum(
                    1 for r in self.harness.request_log if r["method"] == "POST"
                )
                mt5_calls_after_first = len(case.mt5_mock.sent_requests) if case.mt5_mock else 0

                # Replay via a fresh ExecutionRouter backed by the same temp SQLite DB
                router2 = ExecutionRouter(reg)
                replayed = router2.submit_order(self.owner_id, key, req)
                self.assertEqual(replayed.broker_order_id, first.broker_order_id)
                self.assertEqual(
                    sum(1 for r in self.harness.request_log if r["method"] == "POST"),
                    post_calls_after_first,
                )
                if case.mt5_mock:
                    self.assertEqual(len(case.mt5_mock.sent_requests), mt5_calls_after_first)

                # Mutated payload with same client_order_id -> 409 IDEMPOTENCY_CONFLICT
                mutated = OrderRequest(
                    client_order_id=f"{case.name}-idem-001",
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
                self.assertEqual(
                    sum(1 for r in self.harness.request_log if r["method"] == "POST"),
                    post_calls_after_first,
                )
                if case.mt5_mock:
                    self.assertEqual(len(case.mt5_mock.sent_requests), mt5_calls_after_first)

    def test_reduce_only_bypasses_kill_switch_across_all_adapters(self) -> None:
        for case in self._build_cases():
            with self.subTest(adapter=case.name):
                self.harness.reset()
                if case.inject_seed_position:
                    case.inject_seed_position()

                reg = ConnectorRegistry()
                key = reg.register(case.connector)
                router = ExecutionRouter(reg)

                # Engage Kill Switch for this owner
                router.autonomous_guard.set_kill_switch(
                    self.owner_id, active=True, reason="Contract kill-switch check"
                )
                try:
                    # Bot entry (reduce_only=False) MUST be blocked (< 1ms)
                    with self.assertRaises(CanonicalBrokerError) as ks_ctx:
                        router.submit_order(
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
                            bot_id="bot-contract",
                        )
                    self.assertEqual(ks_ctx.exception.status_code, 423)
                    self.assertEqual(ks_ctx.exception.code, "kill_switch_active")

                    # Bot exit (reduce_only=True) MUST be allowed
                    exit_res = router.submit_order(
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
                        bot_id="bot-contract",
                    )
                    self.assertEqual(exit_res.status, "FILLED")
                finally:
                    router.autonomous_guard.set_kill_switch(self.owner_id, active=False)

    def test_normalized_error_taxonomy_and_order_unknown_reconcile(self) -> None:
        h = self.harness
        for case in self._build_cases():
            with self.subTest(adapter=case.name):
                h.reset()
                reg = ConnectorRegistry()
                key = reg.register(case.connector)
                router = ExecutionRouter(reg)

                # 1. RATE_LIMITED (429)
                if case.name == "paper":
                    tight_router = ExecutionRouter(
                        reg,
                        rate_limiter=TokenBucketRateLimiter(rate_per_sec=0.01, burst=1.0),
                    )
                    tight_router.submit_order(
                        self.owner_id,
                        key,
                        OrderRequest(
                            client_order_id="paper-rl-1",
                            symbol=case.symbol,
                            side="BUY",
                            quantity=case.valid_qty,
                            expected_trade_mode=case.trade_mode,
                        ),
                    )
                    with self.assertRaises(RateLimitedError) as rl_ctx:
                        tight_router.submit_order(
                            self.owner_id,
                            key,
                            OrderRequest(
                                client_order_id="paper-rl-2",
                                symbol=case.symbol,
                                side="BUY",
                                quantity=case.valid_qty,
                                expected_trade_mode=case.trade_mode,
                            ),
                        )
                    self.assertEqual(rl_ctx.exception.code, "RATE_LIMITED")
                elif case.mt5_mock is not None:
                    case.mt5_mock.next_retcode = 10024
                    case.mt5_mock.next_comment = "Too many requests"
                    with self.assertRaises(RateLimitedError) as rl_ctx:
                        case.connector.place_order(
                            OrderRequest(
                                client_order_id="mt5-rl-1",
                                symbol=case.symbol,
                                side="BUY",
                                quantity=case.valid_qty,
                                expected_trade_mode=case.trade_mode,
                            )
                        )
                    self.assertEqual(rl_ctx.exception.code, "RATE_LIMITED")
                else:
                    h.inject_rate_limit(case.path_pattern, retry_after=3, used_weight=1199)
                    with self.assertRaises(RateLimitedError) as rl_ctx:
                        case.connector.place_order(
                            OrderRequest(
                                client_order_id=f"{case.name}-rl",
                                symbol=case.symbol,
                                side="BUY",
                                quantity=case.valid_qty,
                                expected_trade_mode=case.trade_mode,
                            )
                        )
                    self.assertEqual(rl_ctx.exception.code, "RATE_LIMITED")
                    self.assertEqual(rl_ctx.exception.retry_after, 3.0)

                # 2. INSUFFICIENT_MARGIN (400) & AUTH_EXPIRED (401)
                if case.mt5_mock is not None:
                    case.mt5_mock.next_retcode = 10019
                    with self.assertRaises(InsufficientMarginError) as m_ctx:
                        case.connector.place_order(
                            OrderRequest(
                                client_order_id="mt5-nomoney",
                                symbol=case.symbol,
                                side="BUY",
                                quantity=case.valid_qty,
                                expected_trade_mode=case.trade_mode,
                            )
                        )
                    self.assertEqual(m_ctx.exception.code, "INSUFFICIENT_MARGIN")

                    case.mt5_mock.next_retcode = 10016
                    with self.assertRaises(StopsTooCloseError) as st_ctx:
                        case.connector.place_order(
                            OrderRequest(
                                client_order_id="mt5-stops",
                                symbol=case.symbol,
                                side="BUY",
                                quantity=case.valid_qty,
                                expected_trade_mode=case.trade_mode,
                            )
                        )
                    self.assertEqual(st_ctx.exception.code, "STOPS_TOO_CLOSE")

                    case.mt5_mock.next_retcode = 10027
                    with self.assertRaises(AuthExpiredError) as a_ctx:
                        case.connector.place_order(
                            OrderRequest(
                                client_order_id="mt5-auth",
                                symbol=case.symbol,
                                side="BUY",
                                quantity=case.valid_qty,
                                expected_trade_mode=case.trade_mode,
                            )
                        )
                    self.assertEqual(a_ctx.exception.code, "AUTH_EXPIRED")
                elif case.name != "paper":
                    if case.name.startswith("binance"):
                        margin_body = {"code": -2019, "msg": "Margin is insufficient."}
                        leaked_secrets = (h.binance_api_key, h.binance_api_secret)
                        auth_body = {
                            "code": -2015,
                            "msg": f"Invalid key={h.binance_api_key} secret={h.binance_api_secret}",
                        }
                    elif case.name == "vn_dnse":
                        margin_body = {"message": "Insufficient margin / buying power"}
                        leaked_secrets = (h.dnse_api_key, h.dnse_api_secret)
                        auth_body = {
                            "message": f"Auth expired key={h.dnse_api_key} secret={h.dnse_api_secret}"
                        }
                    else:
                        margin_body = {"message": "Insufficient margin / buying power"}
                        leaked_secrets = (h.vn_access_token, h.vn_trading_token)
                        auth_body = {
                            "message": f"Auth expired token={h.vn_access_token} trading={h.vn_trading_token}"
                        }

                    h.inject_fault(
                        FaultInjection(
                            kind="http_error",
                            path_pattern=case.path_pattern,
                            method="POST",
                            status_code=400,
                            body=margin_body,
                        )
                    )
                    with self.assertRaises(InsufficientMarginError) as m_ctx:
                        case.connector.place_order(
                            OrderRequest(
                                client_order_id=f"{case.name}-nomoney",
                                symbol=case.symbol,
                                side="BUY",
                                quantity=case.valid_qty,
                                expected_trade_mode=case.trade_mode,
                            )
                        )
                    self.assertEqual(m_ctx.exception.code, "INSUFFICIENT_MARGIN")

                    h.inject_fault(
                        FaultInjection(
                            kind="http_error",
                            path_pattern=case.path_pattern,
                            method="POST",
                            status_code=401,
                            body=auth_body,
                        )
                    )
                    with self.assertRaises(AuthExpiredError) as a_ctx:
                        case.connector.place_order(
                            OrderRequest(
                                client_order_id=f"{case.name}-auth",
                                symbol=case.symbol,
                                side="BUY",
                                quantity=case.valid_qty,
                                expected_trade_mode=case.trade_mode,
                            )
                        )
                    self.assertEqual(a_ctx.exception.code, "AUTH_EXPIRED")
                    for secret in leaked_secrets:
                        self.assertNotIn(secret, str(a_ctx.exception))
                    self.assertIn("[REDACTED]", str(a_ctx.exception))
                else:
                    # PaperConnector disconnected -> BrokerUnavailableError + wrong-side SL -> StopsTooCloseError
                    with self.assertRaises(StopsTooCloseError):
                        case.connector.place_order(
                            OrderRequest(
                                client_order_id="paper-stops",
                                symbol=case.symbol,
                                side="BUY",
                                quantity=case.valid_qty,
                                stop_loss=2700.0,
                                expected_trade_mode="PAPER",
                            )
                        )

                # 3. ORDER_UNKNOWN -> ExecutionRouter reconcile_order() recovery
                if case.mt5_mock is not None:
                    case.mt5_mock.return_none_on_send = True
                    case.mt5_mock.record_before_none = True
                    rec = router.submit_order(
                        self.owner_id,
                        key,
                        OrderRequest(
                            client_order_id="mt5-drop-reconcile-01",
                            symbol=case.symbol,
                            side="BUY",
                            quantity=case.valid_qty,
                            expected_trade_mode=case.trade_mode,
                        ),
                    )
                    self.assertEqual(rec.status, "FILLED")
                elif case.name != "paper":
                    h.inject_order_drop(case.path_pattern, record_before_drop=True, count=1)
                    rec = router.submit_order(
                        self.owner_id,
                        key,
                        OrderRequest(
                            client_order_id=f"{case.name}-drop-rec-01",
                            symbol=case.symbol,
                            side="BUY",
                            quantity=case.valid_qty,
                            expected_trade_mode=case.trade_mode,
                        ),
                    )
                    self.assertEqual(rec.status, "FILLED")
                    self.assertTrue(
                        router.has_completed_idempotency(
                            self.owner_id, key, f"{case.name}-drop-rec-01"
                        )
                    )

                    # Unrecorded drop raises OrderUnknownError (502)
                    h.inject_order_drop(case.path_pattern, record_before_drop=False, count=1)
                    with self.assertRaises(OrderUnknownError) as unk_ctx:
                        router.submit_order(
                            self.owner_id,
                            key,
                            OrderRequest(
                                client_order_id=f"{case.name}-drop-unrec-01",
                                symbol=case.symbol,
                                side="BUY",
                                quantity=case.valid_qty,
                                expected_trade_mode=case.trade_mode,
                            ),
                        )
                    self.assertEqual(unk_ctx.exception.code, "ORDER_UNKNOWN")
                    self.assertEqual(unk_ctx.exception.status_code, 502)

    def test_harness_signatures_clock_drift_circuit_breaker_rate_limiter_and_ws(self) -> None:
        h = self.harness
        h.reset()

        # 1. DNSE LightSpeed OpenAPI use_nonce=True signature verified against real HTTP server
        dnse_ls = VnStockConnector(
            provider_id="vn-dnse",
            account_id=h.dnse_account_id,
            api_key=h.dnse_api_key,
            api_secret=h.dnse_api_secret,
            auth_mode="dnse_lightspeed",
            base_url=VN_DNSE_LIGHTSPEED_URL,
            enforce_session_hours=False,
            transport=h.make_vn_transport(),
        )
        snap = dnse_ls.get_account_snapshot()
        self.assertEqual(snap.currency, "VND")
        self.assertEqual(snap.balance, h.vn_cash_vnd)

        # Tampered secret fails real HMAC check -> AuthExpiredError (401)
        bad_dnse = VnStockConnector(
            provider_id="vn-dnse",
            account_id=h.dnse_account_id,
            api_key=h.dnse_api_key,
            api_secret="wrong-secret",
            auth_mode="dnse_lightspeed",
            base_url=VN_DNSE_LIGHTSPEED_URL,
            transport=h.make_vn_transport(),
        )
        with self.assertRaises(AuthExpiredError):
            bad_dnse.get_account_snapshot()

        # 2. Binance -1021 timestamp drift -> auto sync_time() + ClockSync recovery
        h.server_time_offset_ms = 12_500
        for market in ("spot", "futures"):
            conn = BinanceConnector(
                api_key=h.binance_api_key,
                api_secret=h.binance_api_secret,
                market=market,  # type: ignore[arg-type]
                testnet=True,
                transport=h.make_binance_transport(),
            )
            acc = conn.get_account_snapshot()
            self.assertGreater(acc.balance, 0.0)
            self.assertGreater(conn._time_offset_ms, 10_000)

        now = [1000.0]
        cs = ClockSync(
            "binance-futures",
            fetcher=lambda: h.server_time_ms(),
            local_time_ms=lambda: int(now[0] * 1000),
            clock=lambda: now[0],
        )
        offset = cs.sync(force=True)
        self.assertNotEqual(offset, 0)
        h.server_time_offset_ms = 0

        # 3. HTTP 429 + WeightAwareRateLimiter per-provider isolation
        rl_binance = WeightAwareRateLimiter("binance", weight_limit_per_min=1200, clock=lambda: now[0])
        rl_dnse = WeightAwareRateLimiter("vn-dnse", weight_limit_per_min=1200, clock=lambda: now[0])

        h.inject_rate_limit(r"^/api/v3/account$", retry_after=5, used_weight=1190)
        status, resp_headers, _ = h.make_binance_transport()(
            "GET", f"{h.base_url}/api/v3/ping", {}, 2.0
        )
        self.assertEqual(status, 200)

        spot = BinanceConnector(
            api_key=h.binance_api_key,
            api_secret=h.binance_api_secret,
            market="spot",
            testnet=True,
            transport=h.make_binance_transport(),
        )
        try:
            spot.get_account_snapshot()
        except RateLimitedError as err:
            rl_binance.observe_headers(
                {"Retry-After": str(err.retry_after), "x-mbx-used-weight-1m": "1190"},
                status_code=429,
            )
        with self.assertRaises(RateLimitedError):
            rl_binance.acquire(1)
        # Sibling provider unaffected
        rl_dnse.acquire(10)

        # 4. HTTP 503 storm -> ProviderCircuitBreaker trips OPEN -> HALF_OPEN -> CLOSED
        cb_binance = ProviderCircuitBreaker(
            "binance", failure_threshold=3, base_backoff_sec=2.0, jitter_ratio=0.0, clock=lambda: now[0]
        )
        cb_dnse = ProviderCircuitBreaker(
            "vn-dnse", failure_threshold=3, base_backoff_sec=2.0, jitter_ratio=0.0, clock=lambda: now[0]
        )
        h.inject_503_storm(r"^/api/v3/ping$", count=3)
        for _ in range(3):
            cb_binance.before_call()
            try:
                spot.connect()
            except CanonicalBrokerError:
                cb_binance.record_failure()
        self.assertEqual(cb_binance.state, "OPEN")
        with self.assertRaises(BrokerUnavailableError):
            cb_binance.before_call()
        # Sibling provider circuit breaker stays CLOSED
        cb_dnse.before_call()
        dnse_ls.connect()
        cb_dnse.record_success()
        self.assertEqual(cb_dnse.state, "CLOSED")

        # Advance past backoff -> HALF_OPEN -> probe succeeds -> CLOSED
        now[0] += 2.5
        self.assertEqual(cb_binance.state, "HALF_OPEN")
        cb_binance.before_call()
        spot.connect()
        cb_binance.record_success()
        self.assertEqual(cb_binance.state, "CLOSED")

        # 5. Lightweight WS frame helper & MockWebSocketStream
        payload = '{"stream":"btcusdt@bookTicker","data":{"s":"BTCUSDT","b":"68000.0","a":"68001.0"}}'
        raw_frame = encode_ws_frame(payload, masked=True)
        opcode, decoded, consumed = decode_ws_frame(raw_frame)
        self.assertEqual(opcode, 0x1)
        self.assertEqual(decoded.decode("utf-8"), payload)
        self.assertEqual(consumed, len(raw_frame))

        with MockWebSocketStream() as ws:
            ws.push_json({"e": "executionReport", "c": "cid-ws-1", "X": "FILLED"})
            msg = ws.recv(timeout=0.5)
            self.assertIn("executionReport", msg)
            ws.inject_drop()
            with self.assertRaises(ConnectionResetError):
                ws.recv(timeout=0.5)

    def test_concurrent_http_requests_no_backlog_drops(self) -> None:
        """Regression test: >= 12 concurrent worker threads must not overflow TCP listen backlog."""
        h = self.harness
        h.reset()

        fut = BinanceConnector(
            api_key=h.binance_api_key,
            api_secret=h.binance_api_secret,
            market="futures",
            testnet=True,
            transport=h.make_binance_transport(),
        )
        dnse = VnStockConnector(
            provider_id="vn-dnse",
            account_id=h.dnse_account_id,
            api_key=h.dnse_api_key,
            api_secret=h.dnse_api_secret,
            auth_mode="dnse_lightspeed",
            base_url=h.base_url,
            enforce_session_hours=False,
            transport=h.make_vn_transport(),
        )

        def worker(idx: int) -> tuple[float, str]:
            if idx % 2 == 0:
                snap = fut.get_account_snapshot()
                rec = fut.place_order(
                    OrderRequest(
                        client_order_id=f"conc-fut-{idx}",
                        symbol="BTCUSDT",
                        side="BUY",
                        order_type="MARKET",
                        quantity=0.01,
                        expected_trade_mode="DEMO",
                    )
                )
                return snap.balance, rec.status
            snap = dnse.get_account_snapshot()
            rec = dnse.place_order(
                OrderRequest(
                    client_order_id=f"conc-vn-{idx}",
                    symbol="HPG",
                    side="BUY",
                    order_type="MARKET",
                    quantity=100.0,
                    expected_trade_mode="REAL",
                )
            )
            return snap.balance, rec.status

        with ThreadPoolExecutor(max_workers=12) as pool:
            results = list(pool.map(worker, range(24)))

        self.assertEqual(len(results), 24)
        self.assertTrue(all(bal > 0.0 and st == "FILLED" for bal, st in results))


if __name__ == "__main__":
    unittest.main()
