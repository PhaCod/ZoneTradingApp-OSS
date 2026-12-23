"""CQG WebAPI Protobuf WebSocket Connector (MXV Vietnam & Global Commodities).

Implements:
- Clean pure-stdlib Protobuf binary wire-format encoder/decoder (proto3 wire types 0, 1, 2)
  for CQG ``ClientMsg`` / ``ServerMsg`` frames (Logon, ContractMetadata, OrderRequest,
  OrderStatus, Account/Collateral, PositionStatus, Reconcile), plus optional lazy
  ``google.protobuf`` (BSD) runtime detection.
- Injectable binary WebSocket transport for 100% offline deterministic testing.
- MXV Vietnam & Global Commodities support (``GC``, ``CL``, ``ZS``, ``ZC`` + ``ContractMaster``
  dynamic alias resolution) under canonical ``cqg:futures:{SYMBOL}``.
- Shared Provider Resilience Layer (``WeightAwareRateLimiter`` & ``ProviderCircuitBreaker``).
- Strict password & session-token redaction across ``__repr__`` and all error messages.
"""

from __future__ import annotations

import importlib.util
import math
import struct
import threading
import time
from datetime import datetime, timezone
from typing import Any, Callable, Protocol, runtime_checkable

from zonetrading_sdk.capabilities import ExecutionCapabilities
from zonetrading_sdk.connectors.resilience import (
    ProviderCircuitBreaker,
    WeightAwareRateLimiter,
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
from zonetrading_sdk.models import (
    AccountSnapshot,
    CanonicalOrder,
    CanonicalPosition,
    ExecutionReceipt,
    InstrumentId,
    InstrumentSpec,
    OrderModifyRequest,
    OrderRequest,
    OrderStatus,
    OrderType,
    PositionSide,
    SymbolSpec,
    TradeMode,
)
from zonetrading_sdk.symbology import ContractMaster

CQG_DEMO_WS_URL = "wss://demoapi.cqg.com:443"
CQG_LIVE_WS_URL = "wss://api.cqg.com:443"

CQG_CAPABILITIES = ExecutionCapabilities(
    supports_short=True,
    supports_hedging=False,
    supports_margin=True,
    supports_modify_sl_tp=True,
    supports_partial_close=True,
    supports_limit_orders=True,
    supports_stop_orders=True,
    supports_user_stream_ws=True,
    supports_paper_testnet=True,
    market_hours="CME_GLOBEX",
)

# ---------------------------------------------------------------------------
# Pure-stdlib Protobuf Wire-Format Codec (proto3 compatible, zero GPL deps)
# ---------------------------------------------------------------------------

WIRE_VARINT = 0
WIRE_64BIT = 1
WIRE_LENGTH_DELIMITED = 2


def has_protobuf_runtime() -> bool:
    """Return True if optional ``google.protobuf`` (BSD) package is installed."""
    try:
        return importlib.util.find_spec("google.protobuf") is not None
    except ModuleNotFoundError:
        return False


def encode_varint(value: int) -> bytes:
    """Encode an unsigned/signed 64-bit integer as Protobuf base-128 varint."""
    v = int(value)
    if v < 0:
        v += 1 << 64
    buf = bytearray()
    while True:
        byte = v & 0x7F
        v >>= 7
        if v:
            buf.append(byte | 0x80)
        else:
            buf.append(byte)
            break
    return bytes(buf)


def decode_varint(data: bytes, offset: int = 0) -> tuple[int, int]:
    """Decode a Protobuf base-128 varint starting at ``offset``; return ``(value, next_offset)``."""
    result = 0
    shift = 0
    pos = offset
    end = len(data)
    while pos < end:
        byte = data[pos]
        pos += 1
        result |= (byte & 0x7F) << shift
        if not (byte & 0x80):
            return result, pos
        shift += 7
        if shift >= 70:
            raise ValueError("Malformed protobuf varint (exceeded 64 bits).")
    raise ValueError("Truncated protobuf varint.")


def encode_field_varint(field_num: int, value: int) -> bytes:
    tag = (field_num << 3) | WIRE_VARINT
    return encode_varint(tag) + encode_varint(value)


def encode_field_double(field_num: int, value: float) -> bytes:
    tag = (field_num << 3) | WIRE_64BIT
    return encode_varint(tag) + struct.pack("<d", float(value))


def encode_field_bytes(field_num: int, payload: bytes) -> bytes:
    tag = (field_num << 3) | WIRE_LENGTH_DELIMITED
    return encode_varint(tag) + encode_varint(len(payload)) + payload


def encode_field_string(field_num: int, text: str) -> bytes:
    return encode_field_bytes(field_num, str(text).encode("utf-8"))


def decode_wire_fields(data: bytes) -> list[tuple[int, int, Any]]:
    """Decode raw Protobuf message bytes into ``[(field_num, wire_type, raw_value), ...]``."""
    fields: list[tuple[int, int, Any]] = []
    pos = 0
    end = len(data)
    while pos < end:
        tag, pos = decode_varint(data, pos)
        field_num = tag >> 3
        wire_type = tag & 0x07
        if wire_type == WIRE_VARINT:
            val, pos = decode_varint(data, pos)
            fields.append((field_num, wire_type, val))
        elif wire_type == WIRE_64BIT:
            if pos + 8 > end:
                raise ValueError("Truncated 64-bit protobuf field.")
            val = struct.unpack("<d", data[pos : pos + 8])[0]
            pos += 8
            fields.append((field_num, wire_type, val))
        elif wire_type == WIRE_LENGTH_DELIMITED:
            length, pos = decode_varint(data, pos)
            if pos + length > end:
                raise ValueError("Truncated length-delimited protobuf field.")
            val = data[pos : pos + length]
            pos += length
            fields.append((field_num, wire_type, val))
        else:
            raise ValueError(f"Unsupported protobuf wire type: {wire_type}")
    return fields


def _encode_kv_map(items: dict[str, Any]) -> bytes:
    """Encode a flat dict of str -> (int|float|str|bool|bytes|dict|list) into a nested protobuf message.

    Field layout for each entry submessage (repeated on field 2):
      - field 1 (string): key
      - field 2 (string): string value
      - field 3 (double): float value
      - field 4 (varint): int value (or 1/0 for bool, with field 5=1 marking bool)
      - field 6 (bytes): nested submessage
    """
    out = bytearray()
    for key, val in items.items():
        if val is None:
            continue
        entry = bytearray()
        entry.extend(encode_field_string(1, str(key)))
        if isinstance(val, bool):
            entry.extend(encode_field_varint(4, 1 if val else 0))
            entry.extend(encode_field_varint(5, 1))
        elif isinstance(val, int):
            entry.extend(encode_field_varint(4, val))
        elif isinstance(val, float):
            entry.extend(encode_field_double(3, val))
        elif isinstance(val, bytes):
            entry.extend(encode_field_bytes(6, val))
        elif isinstance(val, dict):
            entry.extend(encode_field_bytes(6, _encode_kv_map(val)))
        elif isinstance(val, list):
            for elem in val:
                if isinstance(elem, dict):
                    entry.extend(encode_field_bytes(7, _encode_kv_map(elem)))
                else:
                    entry.extend(encode_field_string(2, str(elem)))
        else:
            entry.extend(encode_field_string(2, str(val)))
        out.extend(encode_field_bytes(2, bytes(entry)))
    return bytes(out)


def _decode_kv_map(payload: bytes) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for field_num, wire_type, raw in decode_wire_fields(payload):
        if field_num != 2 or wire_type != WIRE_LENGTH_DELIMITED:
            continue
        key = ""
        str_vals: list[str] = []
        float_val: float | None = None
        int_val: int | None = None
        is_bool = False
        bytes_val: bytes | None = None
        list_dicts: list[dict[str, Any]] = []
        for ef, ew, ev in decode_wire_fields(raw):
            if ef == 1 and ew == WIRE_LENGTH_DELIMITED:
                key = ev.decode("utf-8")
            elif ef == 2 and ew == WIRE_LENGTH_DELIMITED:
                str_vals.append(ev.decode("utf-8"))
            elif ef == 3 and ew == WIRE_64BIT:
                float_val = float(ev)
            elif ef == 4 and ew == WIRE_VARINT:
                # Re-interpret unsigned 64-bit two's complement if negative
                int_val = ev - (1 << 64) if ev >= (1 << 63) else ev
            elif ef == 5 and ew == WIRE_VARINT:
                is_bool = bool(ev)
            elif ef == 6 and ew == WIRE_LENGTH_DELIMITED:
                bytes_val = ev
            elif ef == 7 and ew == WIRE_LENGTH_DELIMITED:
                list_dicts.append(_decode_kv_map(ev))
        if not key:
            continue
        if list_dicts:
            result[key] = list_dicts
        elif bytes_val is not None:
            result[key] = _decode_kv_map(bytes_val)
        elif float_val is not None:
            result[key] = float_val
        elif int_val is not None:
            result[key] = bool(int_val) if is_bool else int(int_val)
        elif len(str_vals) == 1:
            result[key] = str_vals[0]
        elif len(str_vals) > 1:
            result[key] = str_vals
    return result


# CQG ClientMsg / ServerMsg top-level field numbers (mirroring CQG WebAPI proto structure)
CLIENT_MSG_FIELDS: dict[str, int] = {
    "logon": 1,
    "logoff": 2,
    "information_request": 3,
    "order_request": 4,
    "account_query": 5,
    "position_query": 6,
    "open_orders_query": 7,
    "reconcile_query": 8,
}
CLIENT_MSG_FIELDS_REV: dict[int, str] = {v: k for k, v in CLIENT_MSG_FIELDS.items()}

SERVER_MSG_FIELDS: dict[str, int] = {
    "logon_result": 1,
    "information_report": 2,
    "order_status": 3,
    "collateral_status": 4,
    "position_status": 5,
    "open_orders_report": 6,
    "reconcile_report": 7,
    "error": 15,
}
SERVER_MSG_FIELDS_REV: dict[int, str] = {v: k for k, v in SERVER_MSG_FIELDS.items()}


def encode_client_msg(msg_type: str, body: dict[str, Any]) -> bytes:
    """Encode a CQG ``ClientMsg`` envelope into standard Protobuf binary wire format."""
    if msg_type not in CLIENT_MSG_FIELDS:
        raise ValueError(f"Unsupported CQG ClientMsg type: {msg_type!r}")
    field_num = CLIENT_MSG_FIELDS[msg_type]
    sub = _encode_kv_map(body)
    return encode_field_bytes(field_num, sub)


def decode_client_msg(raw: bytes) -> tuple[str, dict[str, Any]]:
    """Decode a Protobuf-encoded CQG ``ClientMsg`` into ``(msg_type, body_dict)``."""
    fields = decode_wire_fields(raw)
    for field_num, wire_type, payload in fields:
        if field_num in CLIENT_MSG_FIELDS_REV and wire_type == WIRE_LENGTH_DELIMITED:
            return CLIENT_MSG_FIELDS_REV[field_num], _decode_kv_map(payload)
    raise ValueError("Invalid or empty CQG ClientMsg protobuf frame.")


def encode_server_msg(msg_type: str, body: dict[str, Any]) -> bytes:
    """Encode a CQG ``ServerMsg`` envelope into standard Protobuf binary wire format."""
    if msg_type not in SERVER_MSG_FIELDS:
        raise ValueError(f"Unsupported CQG ServerMsg type: {msg_type!r}")
    field_num = SERVER_MSG_FIELDS[msg_type]
    sub = _encode_kv_map(body)
    return encode_field_bytes(field_num, sub)


def decode_server_msg(raw: bytes) -> tuple[str, dict[str, Any]]:
    """Decode a Protobuf-encoded CQG ``ServerMsg`` into ``(msg_type, body_dict)``."""
    fields = decode_wire_fields(raw)
    for field_num, wire_type, payload in fields:
        if field_num in SERVER_MSG_FIELDS_REV and wire_type == WIRE_LENGTH_DELIMITED:
            return SERVER_MSG_FIELDS_REV[field_num], _decode_kv_map(payload)
    raise ValueError("Invalid or empty CQG ServerMsg protobuf frame.")


# ---------------------------------------------------------------------------
# Symbol helpers & error mapping
# ---------------------------------------------------------------------------


def strip_cqg_symbol(symbol: str) -> str:
    """Strip optional ``cqg:futures:`` prefix to obtain bare commodity futures symbol."""
    raw = str(symbol or "").strip()
    if not raw:
        raise InvalidQuantityError("Symbol must be non-empty.")
    parts = raw.split(":")
    if len(parts) == 3:
        return parts[2].strip().upper()
    if len(parts) == 2:
        return parts[1].strip().upper()
    return raw.upper()


def canonical_cqg_instrument_id(symbol: str) -> str:
    """Return canonical ``cqg:futures:{SYMBOL}`` identifier."""
    return f"cqg:futures:{strip_cqg_symbol(symbol)}"


_STATUS_MAP: dict[str, OrderStatus] = {
    "PENDING": "PENDING",
    "IN_TRANSIT": "PENDING",
    "WORKING": "OPEN",
    "OPEN": "OPEN",
    "PARTIAL": "PARTIAL",
    "PARTIALLY_FILLED": "PARTIAL",
    "FILLED": "FILLED",
    "CANCELLED": "CANCELLED",
    "CANCELED": "CANCELLED",
    "REJECTED": "REJECTED",
    "EXPIRED": "REJECTED",
}


def _map_status(raw: Any) -> OrderStatus:
    return _STATUS_MAP.get(str(raw or "").strip().upper(), "OPEN")


def _map_order_type(raw: Any) -> OrderType:
    upper = str(raw or "MARKET").strip().upper()
    if "LIMIT" in upper or upper == "LMT":
        return "LIMIT"
    if "STOP" in upper or upper == "STP":
        return "STOP"
    return "MARKET"


def map_cqg_error(
    code: int,
    message: str,
    *,
    retry_after: float | None = None,
    redact: Callable[[str], str] | None = None,
) -> CanonicalBrokerError:
    """Map CQG WebAPI error codes/messages into canonical SDK errors."""
    text = str(message or f"CQG WebAPI error (code={code})")
    if redact is not None:
        text = redact(text)
    lower = text.lower()
    extra: dict[str, Any] = {"cqgCode": int(code)}

    if code in (429, 1004) or "rate limit" in lower or "too many" in lower:
        return RateLimitedError(text, retry_after=retry_after or 1.0, extra=extra)
    if code in (401, 403, 101, 102, 104) or any(tok in lower for tok in ("auth", "logon", "password", "session expired")):
        return AuthExpiredError(text, extra=extra)
    if code in (404, 204) or "not found" in lower:
        return OrderNotFoundError(text, extra=extra)
    if code in (1002, 2001) or any(tok in lower for tok in ("margin", "insufficient", "collateral", "buying power")):
        return InsufficientMarginError(text, extra=extra)
    if any(tok in lower for tok in ("market closed", "outside trading", "session closed")):
        return MarketClosedError(text, extra=extra)
    if any(tok in lower for tok in ("stop", "too close", "sl")):
        return StopsTooCloseError(text, extra=extra)
    if code in (400, 422, 1003) or any(tok in lower for tok in ("quantity", "lot", "tick", "price")):
        return InvalidQuantityError(text, extra=extra)
    if code >= 500 or code in (503, 504):
        return BrokerUnavailableError(text, extra=extra)
    return CanonicalBrokerError(text, code="CQG_ERROR", status_code=400, extra=extra)


@runtime_checkable
class CqgWsTransport(Protocol):
    """Injectable binary WebSocket transport for CQG WebAPI Protobuf frames."""

    def send_recv(self, frame: bytes) -> bytes: ...

    def close(self) -> None: ...


class CqgConnector:
    """BrokerConnector for MXV Vietnam & Global Commodities via CQG WebAPI Protobuf WS."""

    def __init__(
        self,
        *,
        username: str,
        password: str,
        account_id: str = "default",
        client_app_id: str = "ZoneTrading",
        client_version: str = "1.0",
        label: str | None = None,
        demo: bool = True,
        ws_url: str | None = None,
        trade_mode: TradeMode | None = None,
        transport: CqgWsTransport | None = None,
        clock: Callable[[], float] | None = None,
        contract_master: ContractMaster | None = None,
        rate_limiter: WeightAwareRateLimiter | None = None,
        circuit_breaker: ProviderCircuitBreaker | None = None,
    ) -> None:
        self.provider_id = "cqg"
        self.account_id = str(account_id or "default")
        self._username = str(username or "")
        self._password = str(password or "")
        self._client_app_id = str(client_app_id or "ZoneTrading")
        self._client_version = str(client_version or "1.0")
        self._demo = bool(demo)
        self._ws_url = str(ws_url) if ws_url else (CQG_DEMO_WS_URL if self._demo else CQG_LIVE_WS_URL)
        self.trade_mode: TradeMode = (
            trade_mode if trade_mode in ("REAL", "DEMO", "PAPER") else ("DEMO" if self._demo else "REAL")
        )
        self.label = label or ("CQG Commodities Demo" if self._demo else "CQG Commodities Live")
        self._transport = transport
        self._clock: Callable[[], float] = clock or time.time
        self.contract_master = contract_master or ContractMaster()
        self.rate_limiter = rate_limiter or WeightAwareRateLimiter(
            self.provider_id, weight_limit_per_min=600
        )
        self.circuit_breaker = circuit_breaker or ProviderCircuitBreaker(self.provider_id)

        self._lock = threading.RLock()
        self._connected = False
        self._session_token = ""
        self._spec_cache: dict[str, SymbolSpec] = {}
        self._order_symbols: dict[str, str] = {}

    def __repr__(self) -> str:
        return (
            f"CqgConnector(provider_id={self.provider_id!r}, "
            f"account_id={self.account_id!r}, demo={self._demo!r}, "
            f"trade_mode={self.trade_mode!r}, ws_url={self._ws_url!r})"
        )

    def capabilities(self) -> ExecutionCapabilities:
        return CQG_CAPABILITIES

    def _redact(self, text: str) -> str:
        out = str(text)
        for secret in (self._password, self._session_token):
            if secret:
                out = out.replace(secret, "[REDACTED]")
        return out

    def resolve_symbol(self, symbol: str) -> str:
        bare = strip_cqg_symbol(symbol)
        now_dt = datetime.fromtimestamp(self._clock(), tz=timezone.utc)
        try:
            return self.contract_master.resolve(bare, as_of=now_dt).symbol
        except (ValueError, KeyError):
            return bare

    def _exchange_rpc(
        self,
        msg_type: str,
        body: dict[str, Any],
        *,
        is_order_submission: bool = False,
    ) -> tuple[str, dict[str, Any]]:
        self.circuit_breaker.before_call()
        self.rate_limiter.acquire(1)

        if self._transport is None:
            raise BrokerUnavailableError(
                "CQG WebSocket transport is not configured (inject CqgWsTransport or live WS client)."
            )

        frame = encode_client_msg(msg_type, body)
        try:
            raw_reply = self._transport.send_recv(frame)
        except (TimeoutError, ConnectionError, OSError) as exc:
            self.circuit_breaker.record_failure()
            msg = self._redact(f"CQG WS transport failure on {msg_type}: {type(exc).__name__}")
            if is_order_submission:
                raise OrderUnknownError(msg) from exc
            raise BrokerUnavailableError(msg) from exc

        try:
            reply_type, reply_body = decode_server_msg(raw_reply)
        except ValueError as exc:
            self.circuit_breaker.record_failure()
            msg = self._redact(f"Malformed CQG Protobuf ServerMsg on {msg_type}: {exc}")
            if is_order_submission:
                raise OrderUnknownError(msg) from exc
            raise BrokerUnavailableError(msg) from exc

        if reply_type == "error":
            code = int(reply_body.get("error_code", 500))
            err_msg = str(reply_body.get("text_message", "CQG error"))
            retry_after = float(reply_body["retry_after"]) if "retry_after" in reply_body else None
            err = map_cqg_error(code, err_msg, retry_after=retry_after, redact=self._redact)
            if isinstance(err, RateLimitedError):
                self.rate_limiter.observe_headers(
                    {"Retry-After": str(err.retry_after or 1.0)}, status_code=429
                )
            if isinstance(err, BrokerUnavailableError):
                self.circuit_breaker.record_failure()
            raise err

        self.circuit_breaker.record_success()
        return reply_type, reply_body

    def connect(self) -> None:
        if not self._username or not self._password:
            raise AuthExpiredError("CQG username and password are required.")
        _, reply = self._exchange_rpc(
            "logon",
            {
                "user_name": self._username,
                "password": self._password,
                "client_app_id": self._client_app_id,
                "client_version": self._client_version,
                "protocol_version_major": 2,
                "protocol_version_minor": 100,
            },
        )
        result_code = int(reply.get("result_code", 0))
        if result_code != 0:
            raise map_cqg_error(
                result_code,
                str(reply.get("text_message") or "CQG logon rejected"),
                redact=self._redact,
            )
        with self._lock:
            self._session_token = str(reply.get("session_token") or "")
            self._connected = True

    def disconnect(self) -> None:
        with self._lock:
            self._connected = False
            self._session_token = ""
        if self._transport is not None:
            try:
                self._transport.close()
            except Exception:
                pass

    def health(self) -> dict[str, Any]:
        return {
            "ok": self._connected,
            "status": "connected" if self._connected else "disconnected",
            "providerId": self.provider_id,
            "accountId": self.account_id,
            "demo": self._demo,
            "tradeMode": self.trade_mode,
            "protobufRuntime": "google.protobuf" if has_protobuf_runtime() else "stdlib_wire",
            "circuitBreaker": self.circuit_breaker.snapshot(),
            "rateLimiter": self.rate_limiter.snapshot(),
        }

    def get_account_snapshot(self) -> AccountSnapshot:
        _, reply = self._exchange_rpc("account_query", {"account_id": self.account_id})
        now_ms = int(self._clock() * 1000)
        balance = float(reply.get("balance", 0.0))
        equity = float(reply.get("equity", balance))
        margin = float(reply.get("margin", 0.0))
        free_margin = float(reply.get("free_margin", max(0.0, equity - margin)))
        unrealized = float(reply.get("unrealized_pnl", equity - balance))
        return AccountSnapshot(
            provider_id=self.provider_id,
            account_id=self.account_id,
            trade_mode=self.trade_mode,
            currency=str(reply.get("currency") or "USD").upper(),
            balance=balance,
            equity=equity,
            margin=margin,
            free_margin=free_margin,
            unrealized_pnl=unrealized,
            leverage=max(1, int(reply.get("leverage", 10))),
            trading_allowed=bool(reply.get("trading_allowed", True)),
            as_of_ms=now_ms,
        )

    def get_positions(self) -> list[CanonicalPosition]:
        _, reply = self._exchange_rpc("position_query", {"account_id": self.account_id})
        rows = reply.get("positions")
        if not isinstance(rows, list):
            return []
        positions: list[CanonicalPosition] = []
        for row in rows:
            if not isinstance(row, dict):
                continue
            raw_qty = float(row.get("qty", 0.0))
            if abs(raw_qty) <= 1e-12:
                continue
            sym = self.resolve_symbol(str(row.get("symbol") or ""))
            side_raw = str(row.get("side") or ("SHORT" if raw_qty < 0 else "LONG")).upper()
            side: PositionSide = "SHORT" if (side_raw == "SHORT" or raw_qty < 0) else "LONG"
            canonical_id = canonical_cqg_instrument_id(sym)
            positions.append(
                CanonicalPosition(
                    position_id=str(row.get("position_id") or canonical_id),
                    symbol=sym,
                    side=side,
                    quantity=abs(raw_qty),
                    entry_price=float(row.get("entry_price", 0.0)),
                    current_price=float(row.get("current_price", row.get("entry_price", 0.0))),
                    stop_loss=float(row["stop_loss"]) if "stop_loss" in row else None,
                    take_profit=float(row["take_profit"]) if "take_profit" in row else None,
                    unrealized_pnl=float(row.get("unrealized_pnl", 0.0)),
                    extra={
                        "asset_class": "commodity_futures",
                        "assetClass": "commodity_futures",
                        "canonicalId": canonical_id,
                        "exchange": str(row.get("exchange") or "CME").upper(),
                        "currency": str(row.get("currency") or "USD").upper(),
                    },
                )
            )
        return positions

    def get_open_orders(self) -> list[CanonicalOrder]:
        _, reply = self._exchange_rpc("open_orders_query", {"account_id": self.account_id})
        rows = reply.get("orders")
        if not isinstance(rows, list):
            return []
        now_ms = int(self._clock() * 1000)
        out: list[CanonicalOrder] = []
        for row in rows:
            if not isinstance(row, dict):
                continue
            oid = str(row.get("order_id") or "")
            cid = row.get("cl_order_id")
            sym = self.resolve_symbol(str(row.get("symbol") or ""))
            if oid and sym:
                self._order_symbols[oid] = sym
            status = _map_status(row.get("status"))
            if status not in ("PENDING", "OPEN", "PARTIAL"):
                continue
            out.append(
                CanonicalOrder(
                    order_id=oid,
                    client_order_id=str(cid) if cid else None,
                    symbol=sym,
                    side="SELL" if str(row.get("side", "BUY")).upper() == "SELL" else "BUY",
                    order_type=_map_order_type(row.get("order_type")),
                    quantity=float(row.get("qty", 0.0)),
                    filled_quantity=float(row.get("filled_qty", 0.0)),
                    price=float(row["price"]) if "price" in row else None,
                    stop_loss=float(row["stop_loss"]) if "stop_loss" in row else None,
                    take_profit=float(row["take_profit"]) if "take_profit" in row else None,
                    status=status,
                    created_at_ms=int(row.get("created_at_ms", now_ms)),
                    updated_at_ms=int(row.get("updated_at_ms", now_ms)),
                )
            )
        return out

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        sym = self.resolve_symbol(symbol)
        with self._lock:
            cached = self._spec_cache.get(sym)
        if cached is not None:
            return cached

        # Try ContractMaster first for deterministic commodity specs, then optional CQG metadata query
        now_dt = datetime.fromtimestamp(self._clock(), tz=timezone.utc)
        spec: SymbolSpec | None = None
        try:
            rc = self.contract_master.resolve(sym, as_of=now_dt)
            spec = SymbolSpec(
                symbol=rc.symbol,
                min_qty=rc.spec.min_lot,
                qty_step=rc.spec.lot_step,
                max_qty=1000.0,
                tick_size=rc.spec.tick_size,
                contract_size=rc.spec.contract_multiplier,
                stops_level=rc.spec.tick_size * 5.0,
                quote_currency=rc.spec.quote_currency,
            )
        except (ValueError, KeyError):
            if self._transport is not None:
                _, reply = self._exchange_rpc("information_request", {"symbol": sym})
                spec = SymbolSpec(
                    symbol=sym,
                    min_qty=float(reply.get("min_qty", 1.0)),
                    qty_step=float(reply.get("qty_step", 1.0)),
                    max_qty=float(reply.get("max_qty", 1000.0)),
                    tick_size=float(reply.get("tick_size", 0.01)),
                    contract_size=float(reply.get("contract_size", 100.0)),
                    stops_level=float(reply.get("stops_level", 0.1)),
                    quote_currency=str(reply.get("currency", "USD")).upper(),
                )
            else:
                spec = SymbolSpec(
                    symbol=sym,
                    min_qty=1.0,
                    qty_step=1.0,
                    max_qty=1000.0,
                    tick_size=0.01,
                    contract_size=100.0,
                    stops_level=0.1,
                    quote_currency="USD",
                )
        with self._lock:
            self._spec_cache[sym] = spec
        return spec

    def to_instrument_spec(self, symbol: str) -> InstrumentSpec:
        sym = self.resolve_symbol(symbol)
        now_dt = datetime.fromtimestamp(self._clock(), tz=timezone.utc)
        try:
            rc = self.contract_master.resolve(sym, as_of=now_dt)
            base = rc.spec
            return InstrumentSpec(
                instrument_id=InstrumentId("cqg", "futures", rc.symbol),
                raw_symbol=rc.symbol,
                underlying=base.underlying,
                tick_size=base.tick_size,
                min_lot=base.min_lot,
                lot_step=base.lot_step,
                contract_size=base.contract_multiplier,
                quote_currency=base.quote_currency,
                market_hours=base.market_hours,
                asset_class=base.asset_class,
                contract_multiplier=base.contract_multiplier,
                tick_value=base.tick_value,
                quote_unit=base.quote_unit,
                expiry_date=base.expiry_date,
                first_notice_date=base.first_notice_date,
                settlement_type=base.settlement_type,
                initial_margin=base.initial_margin,
                maintenance_margin=base.maintenance_margin,
                price_limit_pct=base.price_limit_pct,
            )
        except (ValueError, KeyError):
            spec = self.get_symbol_spec(sym)
            return InstrumentSpec(
                instrument_id=InstrumentId("cqg", "futures", sym),
                raw_symbol=sym,
                underlying=sym,
                tick_size=spec.tick_size,
                min_lot=spec.min_qty,
                lot_step=spec.qty_step,
                contract_size=spec.contract_size,
                quote_currency=spec.quote_currency,
                market_hours="CME_GLOBEX",
                asset_class="commodity_futures",
                contract_multiplier=spec.contract_size,
            )

    def _receipt_from_reply(
        self,
        reply: dict[str, Any],
        *,
        fallback_client_order_id: str = "",
        fallback_broker_order_id: str = "",
        latency_ms: int = 0,
    ) -> ExecutionReceipt:
        oid = str(reply.get("order_id") or fallback_broker_order_id)
        cid = str(reply.get("cl_order_id") or fallback_client_order_id)
        sym = str(reply.get("symbol") or "")
        if oid and sym:
            self._order_symbols[oid] = self.resolve_symbol(sym)
        return ExecutionReceipt(
            client_order_id=cid,
            broker_order_id=oid,
            status=_map_status(reply.get("status")),
            filled_qty=float(reply.get("filled_qty", 0.0)),
            avg_fill_price=float(reply.get("avg_fill_price", 0.0)),
            commission=float(reply.get("commission", 0.0)),
            retcode=int(reply.get("error_code", 0)),
            message=str(reply.get("text_message") or reply.get("status") or ""),
            latency_ms=latency_ms,
            raw=reply,
        )

    def place_order(self, req: OrderRequest) -> ExecutionReceipt:
        if not math.isfinite(req.quantity) or req.quantity <= 0.0:
            raise InvalidQuantityError("Order quantity must be positive.")
        sym = self.resolve_symbol(req.symbol)
        if req.order_type in ("LIMIT", "STOP") and req.price is None:
            raise InvalidQuantityError(f"{req.order_type} order requires a price.")

        body: dict[str, Any] = {
            "action": "NEW",
            "account_id": self.account_id,
            "cl_order_id": req.client_order_id,
            "symbol": sym,
            "side": req.side,
            "order_type": req.order_type,
            "qty": float(req.quantity),
            "reduce_only": bool(req.reduce_only),
        }
        if req.price is not None:
            body["price"] = float(req.price)
        if req.stop_loss is not None:
            body["stop_loss"] = float(req.stop_loss)
        if req.take_profit is not None:
            body["take_profit"] = float(req.take_profit)

        self._order_symbols[req.client_order_id] = sym
        started = self._clock()
        _, reply = self._exchange_rpc("order_request", body, is_order_submission=True)
        latency_ms = max(0, int((self._clock() - started) * 1000))
        return self._receipt_from_reply(
            reply, fallback_client_order_id=req.client_order_id, latency_ms=latency_ms
        )

    def modify_order(self, order_id: str, mod: OrderModifyRequest) -> ExecutionReceipt:
        body: dict[str, Any] = {
            "action": "MODIFY",
            "account_id": self.account_id,
            "order_id": str(order_id),
        }
        if mod.has_field("price") and mod.price is not None:
            body["price"] = float(mod.price)
        if mod.has_field("stop_loss") and mod.stop_loss is not None:
            body["stop_loss"] = float(mod.stop_loss)
        if mod.has_field("take_profit") and mod.take_profit is not None:
            body["take_profit"] = float(mod.take_profit)

        started = self._clock()
        _, reply = self._exchange_rpc("order_request", body)
        latency_ms = max(0, int((self._clock() - started) * 1000))
        return self._receipt_from_reply(
            reply, fallback_broker_order_id=str(order_id), latency_ms=latency_ms
        )

    def cancel_order(self, order_id: str) -> ExecutionReceipt:
        started = self._clock()
        _, reply = self._exchange_rpc(
            "order_request",
            {
                "action": "CANCEL",
                "account_id": self.account_id,
                "order_id": str(order_id),
            },
        )
        latency_ms = max(0, int((self._clock() - started) * 1000))
        rec = self._receipt_from_reply(
            reply, fallback_broker_order_id=str(order_id), latency_ms=latency_ms
        )
        return ExecutionReceipt(
            client_order_id=rec.client_order_id,
            broker_order_id=rec.broker_order_id or str(order_id),
            status="CANCELLED",
            filled_qty=rec.filled_qty,
            avg_fill_price=rec.avg_fill_price,
            commission=rec.commission,
            retcode=0,
            message="cancelled",
            latency_ms=latency_ms,
            raw=rec.raw,
        )

    def close_position(
        self, position_id: str, quantity: float | None = None
    ) -> ExecutionReceipt:
        positions = self.get_positions()
        target = next(
            (
                p
                for p in positions
                if p.position_id == position_id
                or p.symbol == strip_cqg_symbol(position_id)
                or p.symbol == self.resolve_symbol(position_id)
            ),
            None,
        )
        if target is None:
            raise OrderNotFoundError(f"CQG position '{position_id}' not found.")

        close_qty = target.quantity if quantity is None else float(quantity)
        if not math.isfinite(close_qty) or close_qty <= 0.0:
            raise InvalidQuantityError("Close quantity must be positive.")
        close_qty = min(close_qty, target.quantity)
        close_side = "SELL" if target.side == "LONG" else "BUY"
        cid = f"cqg-close-{target.symbol}-{int(self._clock() * 1000)}"
        return self.place_order(
            OrderRequest(
                client_order_id=cid,
                symbol=target.symbol,
                side=close_side,  # type: ignore[arg-type]
                order_type="MARKET",
                quantity=close_qty,
                expected_trade_mode=self.trade_mode,
                reduce_only=True,
            )
        )

    def reconcile_order(
        self, client_order_id: str, symbol: str | None = None
    ) -> ExecutionReceipt | None:
        cid = str(client_order_id or "").strip()
        if not cid:
            return None
        try:
            _, reply = self._exchange_rpc(
                "reconcile_query",
                {"account_id": self.account_id, "cl_order_id": cid},
            )
        except OrderNotFoundError:
            return None
        if not reply or not reply.get("found", True) or not reply.get("order_id"):
            return None
        return self._receipt_from_reply(reply, fallback_client_order_id=cid)


__all__ = [
    "CQG_CAPABILITIES",
    "CQG_DEMO_WS_URL",
    "CQG_LIVE_WS_URL",
    "CqgConnector",
    "CqgWsTransport",
    "canonical_cqg_instrument_id",
    "decode_client_msg",
    "decode_server_msg",
    "decode_varint",
    "decode_wire_fields",
    "encode_client_msg",
    "encode_field_bytes",
    "encode_field_double",
    "encode_field_string",
    "encode_field_varint",
    "encode_server_msg",
    "encode_varint",
    "has_protobuf_runtime",
    "map_cqg_error",
    "strip_cqg_symbol",
]
