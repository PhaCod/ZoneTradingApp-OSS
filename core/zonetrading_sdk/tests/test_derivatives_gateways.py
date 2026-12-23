"""Issue #67: Commodities & Futures Gateways Test Suite.

Covers:
1. Full Shared Adapter Contract (#74) across ALL THREE connectors:
   - Vn30fDerivativesConnector (DNSE LightSpeed & SSI FastConnect)
   - CqgConnector (Protobuf binary WS transport)
   - IbkrConnector (mockable IbkrTransport)
2. VN30F domain guards: ContractMaster alias resolution (VN30F1! -> VN30F2612),
   HNX ATO/ATC/lunch/closed session checks, ±7% daily price-limit guard,
   and contract_multiplier=100_000 margin/PnL parsing.
3. CQG Protobuf binary wire-format encode/decode roundtrip & MXV/CME commodities.
4. IBKR contract qualification (COMEX/NYMEX/CBOT/ICE futures + SMART equities)
   and graceful offline degradation when ``ib_async`` is absent.
5. DatabentoFuturesLoader -> LocalMarketDataCache (#36) roundtrip under
   canonical ``databento:futures:{SYMBOL}`` + graceful ImportError when absent.
"""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any
from unittest.mock import patch
from zoneinfo import ZoneInfo

from BE import agent_risk, runtime_config, user_sync
from BE.market_data.local_cache import LocalMarketDataCache
from zonetrading_sdk.capabilities import ExecutionCapabilities
from zonetrading_sdk.connectors.base import BrokerConnector
from zonetrading_sdk.connectors.cqg import (
    CqgConnector,
    canonical_cqg_instrument_id,
    decode_client_msg,
    decode_server_msg,
    decode_varint,
    encode_client_msg,
    encode_server_msg,
    encode_varint,
)
from zonetrading_sdk.connectors.ibkr import (
    IbkrConnector,
    IbkrContract,
    IbkrError,
    canonical_ibkr_instrument_id,
)
from zonetrading_sdk.connectors.resilience import (
    ProviderCircuitBreaker,
    WeightAwareRateLimiter,
)
from zonetrading_sdk.connectors.vn30f import (
    VN30F_CONTRACT_MULTIPLIER,
    Vn30fDerivativesConnector,
    canonical_vn30f_instrument_id,
)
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
    TradeMode,
)
from zonetrading_sdk.ohlc.databento_loader import (
    DATABENTO_FIXED_PRICE_SCALE,
    DATABENTO_FUTURES_SOURCE,
    DatabentoFuturesLoader,
    canonical_databento_instrument_id,
)

_ICT = ZoneInfo("Asia/Ho_Chi_Minh")


# ---------------------------------------------------------------------------
# Deterministic Offline Mock Transports
# ---------------------------------------------------------------------------


class _MockVn30fHttpServer:
    """In-memory DNSE LightSpeed & SSI FastConnect derivatives mock HTTP transport."""

    def __init__(self, *, is_ssi: bool = False) -> None:
        self.is_ssi = is_ssi
        self.balance_vnd = 250_000_000.0
        self.orders: dict[str, dict[str, Any]] = {}
        self.positions: dict[str, dict[str, Any]] = {}
        self.next_id = 1001
        self.post_count = 0
        self.last_headers: dict[str, str] = {}
        self.last_payload: dict[str, Any] = {}
        self.fault_queue: list[dict[str, Any]] = []

    def inject_fault(self, fault: dict[str, Any]) -> None:
        self.fault_queue.append(fault)

    def __call__(
        self,
        method: str,
        url: str,
        headers: dict[str, str],
        body: str | None,
        timeout: float,
    ) -> tuple[int, dict[str, str], str]:
        self.last_headers = dict(headers)
        payload = json.loads(body) if body else {}
        if method == "POST":
            self.post_count += 1
            self.last_payload = dict(payload)

        if self.fault_queue:
            next_fault = self.fault_queue[0]
            if next_fault.get("kind") != "drop" or (
                method == "POST" and ("orders" in url or "derNewOrder" in url)
            ):
                fault = self.fault_queue.pop(0)
                kind = fault.get("kind")
                if kind == "drop":
                    if fault.get("record_before_drop"):
                        self._record_order(payload)
                    raise TimeoutError("Simulated VN30F socket timeout")
                if kind == "http":
                    return (
                        int(fault.get("status", 500)),
                        dict(fault.get("headers", {})),
                        json.dumps(fault.get("body", {"message": "error"})),
                    )

        # Route endpoints
        if "balance" in url or "derivAccountBalance" in url:
            return (
                200,
                {},
                json.dumps(
                    {
                        "data": {
                            "cashBalance": self.balance_vnd,
                            "netAssetValue": self.balance_vnd,
                            "initialMargin": 20_000_000.0 if self.positions else 0.0,
                            "availableCash": self.balance_vnd - (20_000_000.0 if self.positions else 0.0),
                            "unrealizedPnl": 0.0,
                        }
                    }
                ),
            )

        if "positions" in url or "derivPosition" in url:
            return 200, {}, json.dumps({"data": list(self.positions.values())})

        if method == "GET" and ("orders" in url or "orderBook" in url or "orderHistory" in url):
            return 200, {}, json.dumps({"data": list(self.orders.values())})

        if method == "POST" and ("derCancelOrder" in url):
            oid = str(payload.get("orderID") or "")
            if oid not in self.orders:
                return 404, {}, json.dumps({"message": "Order not found"})
            self.orders[oid]["status"] = "CANCELLED"
            return 200, {}, json.dumps({"data": self.orders[oid]})

        if method == "POST" and ("orders" in url or "derNewOrder" in url):
            order = self._record_order(payload)
            return 200, {}, json.dumps({"data": order})

        if method == "PUT":
            oid = str(payload.get("orderId") or url.rstrip("/").split("/")[-1])
            if oid not in self.orders:
                return 404, {}, json.dumps({"message": "Order not found"})
            if "price" in payload:
                self.orders[oid]["price"] = payload["price"]
            if "stopLoss" in payload:
                self.orders[oid]["stopLoss"] = payload["stopLoss"]
            return 200, {}, json.dumps({"data": self.orders[oid]})

        if method == "DELETE":
            oid = url.split("?")[0].rstrip("/").split("/")[-1]
            if oid not in self.orders:
                return 404, {}, json.dumps({"message": "Order not found"})
            self.orders[oid]["status"] = "CANCELLED"
            return 200, {}, json.dumps({"data": self.orders[oid]})

        return 404, {}, json.dumps({"message": f"Unknown route {method} {url}"})

    def _record_order(self, payload: dict[str, Any]) -> dict[str, Any]:
        oid = f"VN-{self.next_id}"
        self.next_id += 1
        sym = str(payload.get("symbol") or payload.get("instrumentID") or "VN30F2612")
        cid = str(payload.get("clientOrderId") or payload.get("requestID") or "")
        raw_side = str(payload.get("side") or payload.get("buySell") or "NB").upper()
        is_buy = raw_side in ("NB", "B", "BUY")
        otype = str(payload.get("orderType") or "LO").upper()
        qty = float(payload.get("quantity") or 1.0)
        is_market = otype in ("MTL", "ATO", "ATC", "MARKET")
        fill_px = float(payload.get("price") or 1300.0) if not is_market else 1300.0
        status = "FILLED" if is_market else "OPEN"
        order = {
            "id": oid,
            "clientOrderId": cid,
            "symbol": sym,
            "side": "BUY" if is_buy else "SELL",
            "orderType": "MARKET" if is_market else ("STOP" if otype == "STOP" else "LIMIT"),
            "quantity": qty,
            "filledQuantity": qty if is_market else 0.0,
            "price": fill_px,
            "avgFillPrice": fill_px if is_market else 0.0,
            "stopLoss": payload.get("stopLoss"),
            "status": status,
        }
        self.orders[oid] = order
        if is_market:
            signed = qty if is_buy else -qty
            cur = self.positions.get(sym)
            prev_net = float(cur["netQty"]) if cur else 0.0
            new_net = prev_net + signed
            if abs(new_net) <= 1e-9:
                self.positions.pop(sym, None)
            else:
                self.positions[sym] = {
                    "symbol": sym,
                    "netQty": new_net,
                    "side": "LONG" if new_net > 0 else "SHORT",
                    "avgPrice": fill_px,
                    "marketPrice": fill_px + 2.5,
                    "contractMultiplier": VN30F_CONTRACT_MULTIPLIER,
                }
        return order


class _MockCqgWsServer:
    """In-memory CQG WebAPI Protobuf binary WS server for deterministic testing."""

    def __init__(self, *, valid_password: str = "cqg-secret-pw") -> None:
        self.valid_password = valid_password
        self.balance = 100_000.0
        self.orders: dict[str, dict[str, Any]] = {}
        self.positions: dict[str, dict[str, Any]] = {}
        self.next_id = 5001
        self.new_order_count = 0
        self.fault_queue: list[dict[str, Any]] = []
        self.closed = False

    def inject_fault(self, fault: dict[str, Any]) -> None:
        self.fault_queue.append(fault)

    def close(self) -> None:
        self.closed = True

    def send_recv(self, frame: bytes) -> bytes:
        msg_type, body = decode_client_msg(frame)

        if self.fault_queue:
            next_fault = self.fault_queue[0]
            if next_fault.get("kind") != "drop" or (
                msg_type == "order_request" and body.get("action") == "NEW"
            ):
                fault = self.fault_queue.pop(0)
                if fault.get("kind") == "drop":
                    if fault.get("record_before_drop"):
                        self._record_order(body)
                    raise ConnectionResetError("Simulated CQG WS drop")
                if fault.get("kind") == "error":
                    err_body: dict[str, Any] = {
                        "error_code": int(fault.get("code", 500)),
                        "text_message": str(fault.get("message", "CQG error")),
                    }
                    if "retry_after" in fault:
                        err_body["retry_after"] = float(fault["retry_after"])
                    return encode_server_msg("error", err_body)

        if msg_type == "logon":
            if body.get("password") != self.valid_password:
                return encode_server_msg(
                    "logon_result",
                    {
                        "result_code": 401,
                        "text_message": f"Invalid credentials password={body.get('password')}",
                    },
                )
            return encode_server_msg(
                "logon_result",
                {"result_code": 0, "session_token": "cqg-tok-secret-999", "text_message": "OK"},
            )

        if msg_type == "account_query":
            return encode_server_msg(
                "collateral_status",
                {
                    "currency": "USD",
                    "balance": self.balance,
                    "equity": self.balance,
                    "margin": 11_000.0 if self.positions else 0.0,
                    "free_margin": self.balance - (11_000.0 if self.positions else 0.0),
                    "unrealized_pnl": 0.0,
                    "leverage": 10,
                    "trading_allowed": True,
                },
            )

        if msg_type == "position_query":
            return encode_server_msg("position_status", {"positions": list(self.positions.values())})

        if msg_type == "open_orders_query":
            return encode_server_msg("open_orders_report", {"orders": list(self.orders.values())})

        if msg_type == "reconcile_query":
            cid = str(body.get("cl_order_id") or "")
            for order in self.orders.values():
                if order.get("cl_order_id") == cid:
                    return encode_server_msg("reconcile_report", {**order, "found": True})
            return encode_server_msg("reconcile_report", {"found": False})

        if msg_type == "order_request":
            action = str(body.get("action") or "NEW").upper()
            if action == "NEW":
                self.new_order_count += 1
                order = self._record_order(body)
                return encode_server_msg("order_status", order)
            if action == "MODIFY":
                oid = str(body.get("order_id") or "")
                if oid not in self.orders:
                    return encode_server_msg("error", {"error_code": 404, "text_message": "Order not found"})
                if "price" in body:
                    self.orders[oid]["price"] = float(body["price"])
                if "stop_loss" in body:
                    self.orders[oid]["stop_loss"] = float(body["stop_loss"])
                return encode_server_msg("order_status", self.orders[oid])
            if action == "CANCEL":
                oid = str(body.get("order_id") or "")
                if oid not in self.orders:
                    return encode_server_msg("error", {"error_code": 404, "text_message": "Order not found"})
                self.orders[oid]["status"] = "CANCELLED"
                return encode_server_msg("order_status", self.orders[oid])

        return encode_server_msg("error", {"error_code": 400, "text_message": f"Unhandled {msg_type}"})

    def _record_order(self, body: dict[str, Any]) -> dict[str, Any]:
        oid = f"CQG-{self.next_id}"
        self.next_id += 1
        sym = str(body.get("symbol") or "GCZ26")
        side = str(body.get("side") or "BUY").upper()
        otype = str(body.get("order_type") or "MARKET").upper()
        qty = float(body.get("qty") or 1.0)
        is_market = otype == "MARKET"
        px = 2650.0 if is_market else float(body.get("price") or 2640.0)
        order = {
            "order_id": oid,
            "cl_order_id": str(body.get("cl_order_id") or ""),
            "symbol": sym,
            "side": side,
            "order_type": otype,
            "qty": qty,
            "filled_qty": qty if is_market else 0.0,
            "price": px,
            "avg_fill_price": px if is_market else 0.0,
            "status": "FILLED" if is_market else "WORKING",
        }
        self.orders[oid] = order
        if is_market:
            signed = qty if side == "BUY" else -qty
            prev = float(self.positions[sym]["qty"]) if sym in self.positions else 0.0
            new_qty = prev + signed
            if abs(new_qty) <= 1e-9:
                self.positions.pop(sym, None)
            else:
                self.positions[sym] = {
                    "symbol": sym,
                    "side": "LONG" if new_qty > 0 else "SHORT",
                    "qty": new_qty,
                    "entry_price": px,
                    "current_price": px,
                    "unrealized_pnl": 0.0,
                    "exchange": "COMEX",
                    "currency": "USD",
                }
        return order


class _MockIbkrTransport:
    """In-memory deterministic IBKR TWS/Gateway transport."""

    def __init__(self) -> None:
        self.connected = False
        self.balance = 150_000.0
        self.orders: dict[str, dict[str, Any]] = {}
        self.positions: dict[str, dict[str, Any]] = {}
        self.next_id = 9001
        self.next_con_id = 400001
        self.place_count = 0
        self.fault_queue: list[dict[str, Any]] = []

    def inject_fault(self, fault: dict[str, Any]) -> None:
        self.fault_queue.append(fault)

    def _maybe_fault(self, *, op: str, contract: IbkrContract | None = None, order: dict[str, Any] | None = None) -> None:
        if not self.fault_queue:
            return
        if self.fault_queue[0].get("kind") == "drop" and op != "place_order":
            return
        fault = self.fault_queue.pop(0)
        if fault.get("kind") == "drop":
            if fault.get("record_before_drop") and contract and order:
                self._record_order(contract, order)
            raise TimeoutError("Simulated IBKR gateway timeout")
        if fault.get("kind") == "error":
            raise IbkrError(
                int(fault.get("code", 500)),
                str(fault.get("message", "IBKR error")),
                retry_after=fault.get("retry_after"),
            )

    def connect(self, host: str, port: int, client_id: int) -> None:
        self._maybe_fault(op="connect")
        self.connected = True

    def disconnect(self) -> None:
        self.connected = False

    def qualify_contract(self, contract: IbkrContract) -> IbkrContract:
        cid = self.next_con_id
        self.next_con_id += 1
        return IbkrContract(
            con_id=cid,
            symbol=contract.symbol,
            local_symbol=contract.local_symbol,
            sec_type=contract.sec_type,
            exchange=contract.exchange,
            currency=contract.currency,
            last_trade_date=contract.last_trade_date,
            multiplier=contract.multiplier,
            tick_size=contract.tick_size,
        )

    def get_account_summary(self, account_id: str) -> dict[str, Any]:
        self._maybe_fault(op="account_summary")
        return {
            "Currency": "USD",
            "TotalCashValue": self.balance,
            "NetLiquidation": self.balance,
            "InitMarginReq": 11_000.0 if self.positions else 0.0,
            "AvailableFunds": self.balance - (11_000.0 if self.positions else 0.0),
            "UnrealizedPnL": 0.0,
            "Leverage": 4,
            "TradingAllowed": True,
        }

    def get_positions(self, account_id: str) -> list[dict[str, Any]]:
        self._maybe_fault(op="positions")
        return list(self.positions.values())

    def get_open_orders(self, account_id: str) -> list[dict[str, Any]]:
        self._maybe_fault(op="open_orders")
        return list(self.orders.values())

    def place_order(self, contract: IbkrContract, order: dict[str, Any]) -> dict[str, Any]:
        self._maybe_fault(op="place_order", contract=contract, order=order)
        self.place_count += 1
        return self._record_order(contract, order)

    def _record_order(self, contract: IbkrContract, order: dict[str, Any]) -> dict[str, Any]:
        oid = f"IB-{self.next_id}"
        self.next_id += 1
        otype = str(order.get("orderType") or "MKT").upper()
        is_market = otype == "MKT"
        qty = float(order.get("quantity") or 1.0)
        side = str(order.get("action") or "BUY").upper()
        px = 2650.0 if is_market else float(order.get("price") or 2640.0)
        rec = {
            "orderId": oid,
            "clientOrderId": str(order.get("clientOrderId") or ""),
            "symbol": contract.local_symbol,
            "side": side,
            "orderType": otype,
            "quantity": qty,
            "filledQuantity": qty if is_market else 0.0,
            "price": px,
            "avgFillPrice": px if is_market else 0.0,
            "stopLoss": order.get("stopLoss"),
            "status": "Filled" if is_market else "Submitted",
        }
        self.orders[oid] = rec
        if is_market:
            signed = qty if side == "BUY" else -qty
            key = contract.local_symbol
            prev = float(self.positions[key]["qty"]) if key in self.positions else 0.0
            new_qty = prev + signed
            if abs(new_qty) <= 1e-9:
                self.positions.pop(key, None)
            else:
                self.positions[key] = {
                    "symbol": key,
                    "secType": contract.sec_type,
                    "exchange": contract.exchange,
                    "currency": contract.currency,
                    "qty": new_qty,
                    "avgCost": px,
                    "marketPrice": px,
                    "unrealizedPnl": 0.0,
                }
        return rec

    def modify_order(self, order_id: str, mod: dict[str, Any]) -> dict[str, Any]:
        self._maybe_fault(op="modify_order")
        if order_id not in self.orders:
            raise IbkrError(135, f"Order {order_id} not found")
        if "price" in mod:
            self.orders[order_id]["price"] = float(mod["price"])
        if "stopLoss" in mod:
            self.orders[order_id]["stopLoss"] = float(mod["stopLoss"])
        return self.orders[order_id]

    def cancel_order(self, order_id: str) -> dict[str, Any]:
        self._maybe_fault(op="cancel_order")
        if order_id not in self.orders:
            raise IbkrError(135, f"Order {order_id} not found")
        self.orders[order_id]["status"] = "Cancelled"
        return self.orders[order_id]

    def reconcile_order(self, client_order_id: str, symbol: str | None = None) -> dict[str, Any] | None:
        for rec in self.orders.values():
            if rec.get("clientOrderId") == client_order_id:
                return rec
        return None


# ---------------------------------------------------------------------------
# Shared Adapter Contract Tests (#74) across ALL THREE Derivatives Gateways
# ---------------------------------------------------------------------------


@dataclass
class _DerivCase:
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
    secrets: tuple[str, ...]
    inject_rate_limit: Any
    inject_insufficient_margin: Any
    inject_auth_leak: Any
    inject_drop: Any
    get_submit_count: Any


class DerivativesGatewaysContractTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        db_path = os.path.join(self.tmpdir.name, "deriv_contract.sqlite3")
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
        self.owner_id = "deriv_contract_owner"
        agent_risk.save_policy(
            self.owner_id,
            {
                "max_lot": 500.0,
                "require_sl": False,
                "allow_live_execution": True,
            },
        )

    def _build_cases(self) -> list[_DerivCase]:
        # Fixed open-market timestamp: 2026-12-02 10:00 ICT (Wednesday morning continuous)
        open_ict = datetime(2026, 12, 2, 10, 0, tzinfo=_ICT)
        fixed_ts = open_ict.timestamp()

        dnse_mock = _MockVn30fHttpServer(is_ssi=False)
        vn_dnse = Vn30fDerivativesConnector(
            provider_id="vn30f-dnse",
            account_id="0001888",
            auth_mode="dnse_lightspeed",
            api_key="dnse-key-topsecret",
            api_secret="dnse-sec-topsecret",
            trade_mode="REAL",
            transport=dnse_mock,
            clock=lambda: fixed_ts,
            now_fn=lambda: open_ict,
            reference_prices={"VN30F2612": 1300.0},
        )

        ssi_mock = _MockVn30fHttpServer(is_ssi=True)
        vn_ssi = Vn30fDerivativesConnector(
            provider_id="vn30f-ssi",
            account_id="SSI-888",
            auth_mode="ssi_fastconnect",
            access_token="ssi-bearer-topsecret",
            trading_token="ssi-trade-topsecret",
            trade_mode="REAL",
            transport=ssi_mock,
            clock=lambda: fixed_ts,
            now_fn=lambda: open_ict,
            reference_prices={"VN30F2612": 1300.0},
        )

        cqg_mock = _MockCqgWsServer(valid_password="cqg-pw-topsecret")
        cqg = CqgConnector(
            username="trader01",
            password="cqg-pw-topsecret",
            account_id="CQG-ACC-1",
            demo=True,
            transport=cqg_mock,
            clock=lambda: fixed_ts,
        )

        ibkr_mock = _MockIbkrTransport()
        ibkr = IbkrConnector(
            host="127.0.0.1",
            port=7497,
            client_id=7,
            account_id="DU123456",
            paper=True,
            api_token="ibkr-tok-topsecret",
            gateway_password="ibkr-gw-topsecret",
            transport=ibkr_mock,
            clock=lambda: fixed_ts,
        )

        return [
            _DerivCase(
                name="vn30f_dnse",
                connector=vn_dnse,
                canonical_id="vn30f-dnse:vn_derivatives:VN30F2612",
                symbol="VN30F2612",
                trade_mode="REAL",
                valid_qty=2.0,
                bad_lot_qty=1.5,
                limit_price=1295.0,
                bad_tick_price=1295.05,
                valid_sl=1285.0,
                bad_sl_too_close=1294.8,
                secrets=("dnse-key-topsecret", "dnse-sec-topsecret"),
                inject_rate_limit=lambda: dnse_mock.inject_fault(
                    {"kind": "http", "status": 429, "headers": {"Retry-After": "3"}, "body": {"message": "Rate limited"}}
                ),
                inject_insufficient_margin=lambda: dnse_mock.inject_fault(
                    {"kind": "http", "status": 400, "body": {"message": "Insufficient margin for VN30F"}}
                ),
                inject_auth_leak=lambda: dnse_mock.inject_fault(
                    {
                        "kind": "http",
                        "status": 401,
                        "body": {"message": "Auth expired key=dnse-key-topsecret sec=dnse-sec-topsecret"},
                    }
                ),
                inject_drop=lambda rec: dnse_mock.inject_fault({"kind": "drop", "record_before_drop": rec}),
                get_submit_count=lambda: dnse_mock.post_count,
            ),
            _DerivCase(
                name="vn30f_ssi",
                connector=vn_ssi,
                canonical_id="vn30f-ssi:vn_derivatives:VN30F2612",
                symbol="VN30F2612",
                trade_mode="REAL",
                valid_qty=2.0,
                bad_lot_qty=1.5,
                limit_price=1295.0,
                bad_tick_price=1295.05,
                valid_sl=1285.0,
                bad_sl_too_close=1294.8,
                secrets=("ssi-bearer-topsecret", "ssi-trade-topsecret"),
                inject_rate_limit=lambda: ssi_mock.inject_fault(
                    {"kind": "http", "status": 429, "headers": {"Retry-After": "3"}, "body": {"message": "Rate limited"}}
                ),
                inject_insufficient_margin=lambda: ssi_mock.inject_fault(
                    {"kind": "http", "status": 400, "body": {"message": "Insufficient margin"}}
                ),
                inject_auth_leak=lambda: ssi_mock.inject_fault(
                    {
                        "kind": "http",
                        "status": 401,
                        "body": {"message": "Expired ssi-bearer-topsecret / ssi-trade-topsecret"},
                    }
                ),
                inject_drop=lambda rec: ssi_mock.inject_fault({"kind": "drop", "record_before_drop": rec}),
                get_submit_count=lambda: ssi_mock.post_count,
            ),
            _DerivCase(
                name="cqg_commodities",
                connector=cqg,
                canonical_id="cqg:futures:GCZ26",
                symbol="GCZ26",
                trade_mode="DEMO",
                valid_qty=1.0,
                bad_lot_qty=0.5,
                limit_price=2640.0,
                bad_tick_price=2640.05,
                valid_sl=2630.0,
                bad_sl_too_close=2639.8,
                secrets=("cqg-pw-topsecret",),
                inject_rate_limit=lambda: cqg_mock.inject_fault(
                    {"kind": "error", "code": 429, "message": "Rate limit exceeded", "retry_after": 3.0}
                ),
                inject_insufficient_margin=lambda: cqg_mock.inject_fault(
                    {"kind": "error", "code": 1002, "message": "Insufficient margin collateral"}
                ),
                inject_auth_leak=lambda: cqg_mock.inject_fault(
                    {"kind": "error", "code": 401, "message": "Auth expired pw=cqg-pw-topsecret"}
                ),
                inject_drop=lambda rec: cqg_mock.inject_fault({"kind": "drop", "record_before_drop": rec}),
                get_submit_count=lambda: cqg_mock.new_order_count,
            ),
            _DerivCase(
                name="ibkr_futures",
                connector=ibkr,
                canonical_id="ibkr:futures:GCZ26",
                symbol="GCZ26",
                trade_mode="DEMO",
                valid_qty=1.0,
                bad_lot_qty=0.5,
                limit_price=2640.0,
                bad_tick_price=2640.05,
                valid_sl=2630.0,
                bad_sl_too_close=2639.8,
                secrets=("ibkr-tok-topsecret", "ibkr-gw-topsecret"),
                inject_rate_limit=lambda: ibkr_mock.inject_fault(
                    {"kind": "error", "code": 100, "message": "Pacing violation", "retry_after": 3.0}
                ),
                inject_insufficient_margin=lambda: ibkr_mock.inject_fault(
                    {"kind": "error", "code": 201, "message": "Order rejected: insufficient margin"}
                ),
                inject_auth_leak=lambda: ibkr_mock.inject_fault(
                    {
                        "kind": "error",
                        "code": 401,
                        "message": "Auth failed tok=ibkr-tok-topsecret gw=ibkr-gw-topsecret",
                    }
                ),
                inject_drop=lambda rec: ibkr_mock.inject_fault({"kind": "drop", "record_before_drop": rec}),
                get_submit_count=lambda: ibkr_mock.place_count,
            ),
        ]

    def test_shared_adapter_contract_lifecycle_across_all_three_gateways(self) -> None:
        inst_reg = InstrumentRegistry()
        for case in self._build_cases():
            with self.subTest(gateway=case.name):
                conn = case.connector
                self.assertIsInstance(conn, BrokerConnector)

                # Secret redaction in __repr__
                rep = repr(conn)
                for sec in case.secrets:
                    self.assertNotIn(sec, rep)

                conn.connect()
                health = conn.health()
                self.assertTrue(health["ok"])
                self.assertEqual(health["providerId"], conn.provider_id)
                self.assertIn("circuitBreaker", health)
                self.assertIn("rateLimiter", health)

                caps = conn.capabilities()
                self.assertIsInstance(caps, ExecutionCapabilities)
                self.assertTrue(caps.supports_short)
                self.assertTrue(caps.supports_margin)
                self.assertTrue(caps.supports_modify_sl_tp)

                iid = InstrumentId.parse(case.canonical_id)
                spec = conn.get_symbol_spec(case.symbol)
                self.assertIsInstance(spec, SymbolSpec)
                self.assertGreater(spec.tick_size, 0.0)
                inst_spec = conn.to_instrument_spec(case.symbol)  # type: ignore[attr-defined]
                self.assertEqual(inst_spec.canonical_id, iid.canonical)
                inst_reg.register(inst_spec)

                snap = conn.get_account_snapshot()
                self.assertIsInstance(snap, AccountSnapshot)
                self.assertEqual(snap.provider_id, conn.provider_id)
                self.assertEqual(snap.trade_mode, case.trade_mode)
                self.assertGreater(snap.balance, 0.0)

                reg = ConnectorRegistry()
                key = reg.register(conn)
                router = ExecutionRouter(reg)

                # Bad lot step -> InvalidQuantityError (422)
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

                # Bad tick size -> InvalidQuantityError (422)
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

                # Stops too close -> StopsTooCloseError (422)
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

                # LIMIT -> get_open_orders -> modify -> cancel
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
                self.assertIn(lim.status, ("OPEN", "PENDING"))
                open_orders = conn.get_open_orders()
                self.assertTrue(any(o.order_id == lim.broker_order_id for o in open_orders))

                mod = conn.modify_order(
                    lim.broker_order_id,
                    OrderModifyRequest(price=round(case.limit_price - spec.tick_size, 4)),
                )
                self.assertIn(mod.status, ("OPEN", "PENDING"))

                can = conn.cancel_order(lim.broker_order_id)
                self.assertEqual(can.status, "CANCELLED")

                # MARKET BUY -> get_positions -> close_position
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
                self.assertEqual(len(positions), 1)
                self.assertEqual(positions[0].symbol, case.symbol)

                closed = conn.close_position(positions[0].position_id)
                self.assertEqual(closed.status, "FILLED")
                self.assertEqual(conn.get_positions(), [])

                conn.disconnect()
                self.assertFalse(conn.health()["ok"])

    def test_idempotency_reconcile_canonical_errors_and_redaction(self) -> None:
        for case in self._build_cases():
            with self.subTest(gateway=case.name):
                conn = case.connector
                conn.connect()
                reg = ConnectorRegistry()
                key = reg.register(conn)
                router1 = ExecutionRouter(reg)

                # 1. Idempotent replay & 409 conflict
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
                count_after_first = case.get_submit_count()

                router2 = ExecutionRouter(reg)
                replayed = router2.submit_order(self.owner_id, key, req)
                self.assertEqual(replayed.broker_order_id, first.broker_order_id)
                self.assertEqual(case.get_submit_count(), count_after_first)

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

                # 2. RateLimitedError (429)
                case.inject_rate_limit()
                with self.assertRaises(RateLimitedError) as rl_ctx:
                    conn.place_order(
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
                # Reset rate limiter block so subsequent calls proceed
                conn.rate_limiter._blocked_until = 0.0  # type: ignore[attr-defined]

                # 3. InsufficientMarginError (400)
                case.inject_insufficient_margin()
                with self.assertRaises(InsufficientMarginError) as im_ctx:
                    conn.place_order(
                        OrderRequest(
                            client_order_id=f"{case.name}-margin",
                            symbol=case.symbol,
                            side="BUY",
                            quantity=case.valid_qty,
                            expected_trade_mode=case.trade_mode,
                        )
                    )
                self.assertEqual(im_ctx.exception.code, "INSUFFICIENT_MARGIN")

                # 4. AuthExpiredError (401) + strict secret redaction
                case.inject_auth_leak()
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
                self.assertEqual(auth_ctx.exception.code, "AUTH_EXPIRED")
                for secret in case.secrets:
                    self.assertNotIn(secret, str(auth_ctx.exception))
                self.assertIn("[REDACTED]", str(auth_ctx.exception))

                # 5. ORDER_UNKNOWN -> reconcile_order() recovery vs unrecorded 502
                case.inject_drop(True)
                rec = router1.submit_order(
                    self.owner_id,
                    key,
                    OrderRequest(
                        client_order_id=f"{case.name}-drop-rec",
                        symbol=case.symbol,
                        side="BUY",
                        quantity=case.valid_qty,
                        expected_trade_mode=case.trade_mode,
                    ),
                )
                self.assertEqual(rec.status, "FILLED")

                case.inject_drop(False)
                with self.assertRaises(OrderUnknownError) as unk_ctx:
                    router1.submit_order(
                        self.owner_id,
                        key,
                        OrderRequest(
                            client_order_id=f"{case.name}-drop-unrec",
                            symbol=case.symbol,
                            side="BUY",
                            quantity=case.valid_qty,
                            expected_trade_mode=case.trade_mode,
                        ),
                    )
                self.assertEqual(unk_ctx.exception.code, "ORDER_UNKNOWN")
                self.assertEqual(unk_ctx.exception.status_code, 502)


# ---------------------------------------------------------------------------
# Domain-Specific Tests: VN30F, CQG Protobuf, IBKR Qualification, Databento
# ---------------------------------------------------------------------------


class Vn30fSpecificTests(unittest.TestCase):
    def test_contract_master_resolution_and_multiplier_pnl(self) -> None:
        moment = datetime(2026, 12, 2, 10, 0, tzinfo=_ICT)
        mock = _MockVn30fHttpServer(is_ssi=False)
        conn = Vn30fDerivativesConnector(
            api_key="k",
            api_secret="s",
            transport=mock,
            clock=lambda: moment.timestamp(),
            now_fn=lambda: moment,
            reference_prices={"VN30F1!": 1300.0},
        )
        # VN30F1! resolves to VN30F2612 on 2026-12-02
        self.assertEqual(conn.resolve_symbol("VN30F1!"), "VN30F2612")
        self.assertEqual(
            canonical_vn30f_instrument_id("VN30F2612", provider="dnse"),
            "dnse:vn_derivatives:VN30F2612",
        )
        spec = conn.get_symbol_spec("VN30F1!")
        self.assertEqual(spec.symbol, "VN30F2612")
        self.assertEqual(spec.contract_size, 100_000.0)
        self.assertEqual(spec.price_band_low, 1209.0)
        self.assertEqual(spec.price_band_high, 1391.0)

        # Place BUY 2 contracts -> mock moves marketPrice by +2.5 pts -> PnL = 2.5 * 2 * 100_000 = 500_000 VND
        conn.place_order(
            OrderRequest(
                client_order_id="vn-pnl-1",
                symbol="VN30F1!",
                side="BUY",
                order_type="MARKET",
                quantity=2.0,
                expected_trade_mode="REAL",
            )
        )
        # Verify DNSE LightSpeed signature headers were attached
        self.assertIn("x-api-key", mock.last_headers)
        self.assertIn("X-Signature", mock.last_headers)
        self.assertIn("nonce=", mock.last_headers["X-Signature"])

        positions = conn.get_positions()
        self.assertEqual(len(positions), 1)
        self.assertEqual(positions[0].symbol, "VN30F2612")
        self.assertAlmostEqual(positions[0].unrealized_pnl, 500_000.0, places=2)
        self.assertEqual(positions[0].extra["contractMultiplier"], 100_000.0)

    def test_price_limit_7pct_guard_rejects_ceiling_and_floor_breaches(self) -> None:
        moment = datetime(2026, 12, 2, 10, 0, tzinfo=_ICT)
        mock = _MockVn30fHttpServer()
        conn = Vn30fDerivativesConnector(
            api_key="k",
            api_secret="s",
            transport=mock,
            clock=lambda: moment.timestamp(),
            now_fn=lambda: moment,
            reference_prices={"VN30F2612": 1300.0},
        )
        # Ceiling = 1391.0, Floor = 1209.0
        with self.assertRaises(InvalidQuantityError) as ceil_ctx:
            conn.place_order(
                OrderRequest(
                    client_order_id="vn-ceil-fail",
                    symbol="VN30F2612",
                    side="BUY",
                    order_type="LIMIT",
                    quantity=1.0,
                    price=1391.1,
                    expected_trade_mode="REAL",
                )
            )
        self.assertEqual(ceil_ctx.exception.code, "PRICE_LIMIT_EXCEEDED")
        self.assertEqual(ceil_ctx.exception.extra["ceiling"], 1391.0)

        with self.assertRaises(InvalidQuantityError) as floor_ctx:
            conn.place_order(
                OrderRequest(
                    client_order_id="vn-floor-fail",
                    symbol="VN30F2612",
                    side="SELL",
                    order_type="LIMIT",
                    quantity=1.0,
                    price=1208.9,
                    expected_trade_mode="REAL",
                )
            )
        self.assertEqual(floor_ctx.exception.code, "PRICE_LIMIT_EXCEEDED")
        self.assertEqual(floor_ctx.exception.extra["floor"], 1209.0)

        # Boundary prices (1391.0 and 1209.0) MUST pass
        ok_rec = conn.place_order(
            OrderRequest(
                client_order_id="vn-ceil-ok",
                symbol="VN30F2612",
                side="BUY",
                order_type="LIMIT",
                quantity=1.0,
                price=1391.0,
                expected_trade_mode="REAL",
            )
        )
        self.assertEqual(ok_rec.status, "OPEN")

    def test_hnx_ato_atc_lunch_and_closed_session_guards(self) -> None:
        mock = _MockVn30fHttpServer()
        clock_box = [datetime(2026, 12, 2, 12, 0, tzinfo=_ICT)]  # Lunch break
        conn = Vn30fDerivativesConnector(
            api_key="k",
            api_secret="s",
            transport=mock,
            clock=lambda: clock_box[0].timestamp(),
            now_fn=lambda: clock_box[0],
            enforce_session_hours=True,
        )

        # 12:00 ICT -> LUNCH_BREAK -> MarketClosedError
        with self.assertRaises(MarketClosedError) as lunch_ctx:
            conn.place_order(
                OrderRequest(
                    client_order_id="vn-lunch",
                    symbol="VN30F2612",
                    side="BUY",
                    order_type="MARKET",
                    quantity=1.0,
                    expected_trade_mode="REAL",
                )
            )
        self.assertEqual(lunch_ctx.exception.extra["sessionState"], "LUNCH_BREAK")

        # 08:50 ICT -> ATO: STOP rejected, MARKET mapped to ATO
        clock_box[0] = datetime(2026, 12, 2, 8, 50, tzinfo=_ICT)
        with self.assertRaises(MarketClosedError) as ato_stop_ctx:
            conn.place_order(
                OrderRequest(
                    client_order_id="vn-ato-stop",
                    symbol="VN30F2612",
                    side="BUY",
                    order_type="STOP",
                    quantity=1.0,
                    price=1305.0,
                    expected_trade_mode="REAL",
                )
            )
        self.assertEqual(ato_stop_ctx.exception.extra["sessionState"], "ATO")

        ato_mkt = conn.place_order(
            OrderRequest(
                client_order_id="vn-ato-mkt",
                symbol="VN30F2612",
                side="BUY",
                order_type="MARKET",
                quantity=1.0,
                expected_trade_mode="REAL",
            )
        )
        self.assertEqual(ato_mkt.status, "FILLED")
        self.assertEqual(mock.last_payload["orderType"], "ATO")

        # 14:35 ICT -> ATC: block_auction_sessions=True rejects all orders
        clock_box[0] = datetime(2026, 12, 2, 14, 35, tzinfo=_ICT)
        conn.block_auction_sessions = True
        with self.assertRaises(MarketClosedError) as atc_ctx:
            conn.place_order(
                OrderRequest(
                    client_order_id="vn-atc-blocked",
                    symbol="VN30F2612",
                    side="BUY",
                    order_type="LIMIT",
                    quantity=1.0,
                    price=1300.0,
                    expected_trade_mode="REAL",
                )
            )
        self.assertEqual(atc_ctx.exception.extra["sessionState"], "ATC")


class CqgProtobufWireTests(unittest.TestCase):
    def test_protobuf_binary_wire_roundtrip(self) -> None:
        for val in (0, 1, 127, 128, 300, 16384, 2**32 + 7):
            enc = encode_varint(val)
            dec, pos = decode_varint(enc, 0)
            self.assertEqual(dec, val)
            self.assertEqual(pos, len(enc))

        client_payload = {
            "action": "NEW",
            "account_id": "MXV-001",
            "cl_order_id": "cid-pb-42",
            "symbol": "GCZ26",
            "side": "BUY",
            "order_type": "LIMIT",
            "qty": 3.0,
            "price": 2655.4,
            "reduce_only": True,
            "protocol_version": 2100,
        }
        wire = encode_client_msg("order_request", client_payload)
        self.assertIsInstance(wire, bytes)
        self.assertGreater(len(wire), 20)
        msg_type, decoded = decode_client_msg(wire)
        self.assertEqual(msg_type, "order_request")
        self.assertEqual(decoded["symbol"], "GCZ26")
        self.assertEqual(decoded["qty"], 3.0)
        self.assertAlmostEqual(decoded["price"], 2655.4, places=6)
        self.assertIs(decoded["reduce_only"], True)
        self.assertEqual(decoded["protocol_version"], 2100)

        # Nested list of dicts (positions) in ServerMsg
        server_payload = {
            "positions": [
                {"symbol": "GCZ26", "qty": 2.0, "entry_price": 2650.1, "unrealized_pnl": -125.5},
                {"symbol": "CLF27", "qty": -1.0, "entry_price": 71.25, "unrealized_pnl": 400.0},
            ]
        }
        srv_wire = encode_server_msg("position_status", server_payload)
        srv_type, srv_dec = decode_server_msg(srv_wire)
        self.assertEqual(srv_type, "position_status")
        self.assertEqual(len(srv_dec["positions"]), 2)
        self.assertEqual(srv_dec["positions"][0]["symbol"], "GCZ26")
        self.assertAlmostEqual(srv_dec["positions"][1]["entry_price"], 71.25, places=6)

    def test_cqg_mxv_commodities_canonical_ids_and_circuit_breaker(self) -> None:
        now = [datetime(2026, 11, 10, 14, 0, tzinfo=timezone.utc).timestamp()]
        cb = ProviderCircuitBreaker("cqg", failure_threshold=2, base_backoff_sec=2.0, jitter_ratio=0.0, clock=lambda: now[0])
        rl = WeightAwareRateLimiter("cqg", weight_limit_per_min=100, clock=lambda: now[0])
        mock = _MockCqgWsServer(valid_password="pw")
        conn = CqgConnector(
            username="mxv",
            password="pw",
            transport=mock,
            clock=lambda: now[0],
            circuit_breaker=cb,
            rate_limiter=rl,
        )
        for alias, expected_prefix in (("GC1!", "cqg:futures:GC"), ("CL1!", "cqg:futures:CL"), ("ZS1!", "cqg:futures:ZS"), ("ZC1!", "cqg:futures:ZC")):
            spec = conn.to_instrument_spec(alias)
            self.assertTrue(spec.canonical_id.startswith(expected_prefix), spec.canonical_id)
            self.assertEqual(canonical_cqg_instrument_id(spec.raw_symbol), spec.canonical_id)

        # Circuit breaker trips OPEN after 2 consecutive 503 failures
        mock.inject_fault({"kind": "error", "code": 503, "message": "Gateway unavailable"})
        mock.inject_fault({"kind": "error", "code": 503, "message": "Gateway unavailable"})
        for _ in range(2):
            with self.assertRaises(BrokerUnavailableError):
                conn.get_account_snapshot()
        self.assertEqual(cb.state, "OPEN")
        with self.assertRaises(BrokerUnavailableError):
            conn.get_account_snapshot()


class IbkrSpecificTests(unittest.TestCase):
    def test_contract_qualification_futures_and_equities(self) -> None:
        fixed_ts = datetime(2026, 11, 10, 14, 0, tzinfo=timezone.utc).timestamp()
        mock = _MockIbkrTransport()
        conn = IbkrConnector(transport=mock, clock=lambda: fixed_ts)

        gc = conn.qualify_contract("GC1!")
        self.assertEqual(gc.sec_type, "FUT")
        self.assertEqual(gc.exchange, "COMEX")
        self.assertEqual(gc.multiplier, 100.0)
        self.assertTrue(gc.canonical_id.startswith("ibkr:futures:GC"))
        self.assertGreater(gc.con_id, 0)

        cl = conn.qualify_contract("CL1!")
        self.assertEqual(cl.exchange, "NYMEX")
        self.assertEqual(cl.multiplier, 1000.0)

        brn = conn.qualify_contract("BRNZ26")
        self.assertEqual(brn.sec_type, "FUT")
        self.assertEqual(brn.exchange, "ICE")
        self.assertEqual(brn.canonical_id, "ibkr:futures:BRNZ26")

        aapl = conn.qualify_contract("AAPL")
        self.assertEqual(aapl.sec_type, "STK")
        self.assertEqual(aapl.exchange, "SMART")
        self.assertEqual(aapl.canonical_id, "ibkr:stock:AAPL")
        self.assertEqual(canonical_ibkr_instrument_id("AAPL"), "ibkr:stock:AAPL")

    def test_ibkr_graceful_unavailable_without_ib_async(self) -> None:
        conn = IbkrConnector()  # No mock transport
        with patch("zonetrading_sdk.connectors.ibkr.has_ib_async_runtime", return_value=False):
            with self.assertRaises(BrokerUnavailableError) as ctx:
                conn.connect()
        self.assertIn("ib_async", str(ctx.exception))


class DatabentoLoaderCacheTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        db_path = os.path.join(self.tmpdir.name, "databento_cache.sqlite3")
        self.env_patch = patch.dict(
            os.environ,
            {
                "OPENCHARTS_USERS_DB": db_path,
                "ZONETRADING_MARKET_CACHE_DIR": os.path.join(self.tmpdir.name, "market_cache"),
            },
        )
        self.env_patch.start()
        self.addCleanup(self.env_patch.stop)

    def test_databento_records_and_csv_roundtrip_into_local_market_data_cache(self) -> None:
        loader = DatabentoFuturesLoader(api_key="db-live-topsecret")
        self.assertNotIn("db-live-topsecret", repr(loader))
        self.assertEqual(canonical_databento_instrument_id("GCZ26"), "databento:futures:GCZ26")

        # 1. Fixed-point DBN nanosecond records
        scale = int(DATABENTO_FIXED_PRICE_SCALE)
        records = [
            {
                "ts_event": 1700000060 * 1_000_000_000,
                "open": int(2651.0 * scale),
                "high": int(2653.5 * scale),
                "low": int(2650.0 * scale),
                "close": int(2652.2 * scale),
                "volume": 420,
            },
            {
                "ts_event": 1700000000 * 1_000_000_000,
                "open": int(2650.0 * scale),
                "high": int(2651.5 * scale),
                "low": int(2649.5 * scale),
                "close": int(2651.0 * scale),
                "volume": 310,
            },
        ]
        bars = loader.load_from_records("GCZ26", "1m", records, fixed_point_prices=True)
        self.assertEqual(len(bars), 2)
        self.assertEqual(bars[0].time_sec, 1700000000)
        self.assertAlmostEqual(bars[0].close, 2651.0, places=6)
        self.assertEqual(bars[0].source, DATABENTO_FUTURES_SOURCE)

        # 2. Sync into LocalMarketDataCache (#36) and verify canonical index & read-back
        cache = LocalMarketDataCache(os.path.join(self.tmpdir.name, "market_cache"))
        summary = loader.sync_to_cache(cache, "GCZ26", "1m", bars)
        self.assertEqual(summary["instrumentId"], "databento:futures:GCZ26")
        self.assertEqual(summary["barCount"], 2)

        loaded = cache.load_series(DATABENTO_FUTURES_SOURCE, "GCZ26", "1m")
        self.assertEqual(len(loaded), 2)
        self.assertEqual(loaded[0].time_sec, 1700000000)
        self.assertAlmostEqual(loaded[1].close, 2652.2, places=6)

        idx = cache.list_index(source=DATABENTO_FUTURES_SOURCE)
        self.assertEqual(len(idx), 1)
        self.assertEqual(idx[0]["instrumentId"], "databento:futures:GCZ26")
        self.assertEqual(idx[0]["barCount"], 2)

        # 3. CSV loader path
        csv_text = (
            "ts_event,open,high,low,close,volume\n"
            "2026-12-01T00:00:00Z,71.00,71.50,70.80,71.25,1200\n"
            "2026-12-01T01:00:00Z,71.25,71.90,71.10,71.80,980\n"
        )
        cl_bars = loader.load_from_csv("databento:futures:CLF27", "1h", csv_text)
        self.assertEqual(len(cl_bars), 2)
        self.assertAlmostEqual(cl_bars[1].close, 71.80, places=6)
        cl_sum = loader.sync_to_cache(cache, "CLF27", "1h", cl_bars)
        self.assertEqual(cl_sum["instrumentId"], "databento:futures:CLF27")

    def test_databento_graceful_import_error_and_injectable_client_factory(self) -> None:
        loader = DatabentoFuturesLoader(api_key="db-key-secret-123")
        with patch("zonetrading_sdk.ohlc.databento_loader.has_databento_runtime", return_value=False):
            with self.assertRaises(ImportError) as ctx:
                loader.load_from_databento("GCZ26", "1m", start="2026-12-01", end="2026-12-02")
        self.assertIn("databento", str(ctx.exception))

        # Injectable client_factory + secret redaction on upstream error
        class _FailingClient:
            class timeseries:
                @staticmethod
                def get_range(**kwargs: Any) -> Any:
                    raise ValueError("Invalid api_key=db-key-secret-123")

        failing_loader = DatabentoFuturesLoader(
            api_key="db-key-secret-123",
            client_factory=lambda _k: _FailingClient(),
        )
        with self.assertRaises(RuntimeError) as err_ctx:
            failing_loader.load_from_databento("GCZ26", "1m", start="2026-12-01", end="2026-12-02")
        self.assertNotIn("db-key-secret-123", str(err_ctx.exception))
        self.assertIn("[REDACTED]", str(err_ctx.exception))


if __name__ == "__main__":
    unittest.main()
