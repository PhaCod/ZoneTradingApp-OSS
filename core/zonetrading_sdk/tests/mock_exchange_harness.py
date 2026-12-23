"""Local Mock Exchange Harness for Issue #74 (pure Python stdlib).

Provides:
- ``MockExchangeHarness``: thread-safe ``http.server.ThreadingHTTPServer`` bound to
  ``127.0.0.1:0`` (ephemeral free port) simulating Binance Spot (``/api/v3/*``),
  Binance Futures (``/fapi/v1/*``, ``/fapi/v2/*``), DNSE (``/accounts``,
  ``/accounts/{id}/balances``, ``/order-service/v2/orders``, ``/order-service/v2/deals``,
  ``/order-service/deals``), and SSI (``/api/v2/Trading/*``).
- Cryptographic signature verification for Binance HMAC-SHA256
  (``X-MBX-APIKEY`` + ``signature`` query param + ``timestamp``/``recvWindow``)
  and DNSE LightSpeed HTTP Signatures (``X-API-Key`` / ``x-api-key``, ``Date``,
  ``X-Signature`` / ``Authorization`` with optional ``nonce``) as well as Bearer auth.
- Injectable faults: HTTP 429 (``Retry-After`` + ``x-mbx-used-weight-1m``),
  Binance ``-1021`` timestamp drift, HTTP 503 circuit-breaker storms, socket drops /
  timeouts during order submission (with optional pre-drop order persistence for
  ``reconcile_order()`` recovery), and normalized error payloads
  (``INSUFFICIENT_MARGIN``, ``STOPS_TOO_CLOSE``, ``AUTH_EXPIRED``, etc.).
- ``MockWebSocketStream`` + RFC 6455 stdlib frame helpers (``encode_ws_frame``,
  ``decode_ws_frame``) for local WebSocket stream testing.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import http.server
import json
import os
import queue
import re
import socket
import struct
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Callable


def encode_ws_frame(
    payload: str | bytes,
    *,
    opcode: int = 0x1,
    masked: bool = False,
    mask_key: bytes | None = None,
) -> bytes:
    """Encode a single unfragmented RFC 6455 WebSocket frame (pure stdlib)."""
    data = payload.encode("utf-8") if isinstance(payload, str) else bytes(payload)
    fin_opcode = 0x80 | (opcode & 0x0F)
    length = len(data)
    mask_bit = 0x80 if masked else 0x00

    header = bytearray([fin_opcode])
    if length < 126:
        header.append(mask_bit | length)
    elif length < 65536:
        header.append(mask_bit | 126)
        header.extend(struct.pack("!H", length))
    else:
        header.append(mask_bit | 127)
        header.extend(struct.pack("!Q", length))

    if not masked:
        return bytes(header) + data

    key = mask_key if mask_key and len(mask_key) == 4 else os.urandom(4)
    header.extend(key)
    masked_data = bytes(b ^ key[i % 4] for i, b in enumerate(data))
    return bytes(header) + masked_data


def decode_ws_frame(raw: bytes) -> tuple[int, bytes, int]:
    """Decode one RFC 6455 WebSocket frame -> ``(opcode, payload_bytes, consumed_bytes)``."""
    if len(raw) < 2:
        raise ValueError("Incomplete WebSocket frame header")
    b0, b1 = raw[0], raw[1]
    opcode = b0 & 0x0F
    masked = bool(b1 & 0x80)
    length = b1 & 0x7F
    offset = 2

    if length == 126:
        if len(raw) < offset + 2:
            raise ValueError("Incomplete 16-bit WebSocket length")
        (length,) = struct.unpack("!H", raw[offset : offset + 2])
        offset += 2
    elif length == 127:
        if len(raw) < offset + 8:
            raise ValueError("Incomplete 64-bit WebSocket length")
        (length,) = struct.unpack("!Q", raw[offset : offset + 8])
        offset += 8

    mask_key = b""
    if masked:
        if len(raw) < offset + 4:
            raise ValueError("Incomplete WebSocket mask key")
        mask_key = raw[offset : offset + 4]
        offset += 4

    if len(raw) < offset + length:
        raise ValueError("Incomplete WebSocket frame payload")
    payload = raw[offset : offset + length]
    if masked:
        payload = bytes(b ^ mask_key[i % 4] for i, b in enumerate(payload))
    return opcode, payload, offset + length


class MockWebSocketStream:
    """Lightweight in-memory WebSocket session mock compatible with SDK/BE subscribers."""

    def __init__(self) -> None:
        self._frames: queue.Queue[str | Exception] = queue.Queue()
        self.sent_messages: list[str | bytes] = []
        self.closed = False

    def __enter__(self) -> MockWebSocketStream:
        return self

    def __exit__(self, *_args: Any) -> None:
        self.close()

    def push_text(self, text: str) -> None:
        self._frames.put(text)

    def push_json(self, payload: Any) -> None:
        self._frames.put(json.dumps(payload))

    def inject_drop(self, exc: Exception | None = None) -> None:
        self._frames.put(exc or ConnectionResetError("Simulated WebSocket drop"))

    def send(self, data: str | bytes) -> None:
        if self.closed:
            raise ConnectionResetError("WebSocket is closed")
        self.sent_messages.append(data)

    def recv(self, timeout: float = 0.25) -> str:
        if self.closed:
            raise ConnectionResetError("WebSocket is closed")
        try:
            item = self._frames.get(timeout=timeout)
        except queue.Empty:
            raise TimeoutError("Timed out waiting for mock WebSocket frame") from None
        if isinstance(item, Exception):
            raise item
        return item

    def close(self) -> None:
        self.closed = True


@dataclass
class FaultInjection:
    """Injectable fault rule matched by HTTP method and/or path pattern."""

    kind: str  # "http_error", "rate_limit", "clock_drift", "service_unavailable", "drop_connection", "timeout"
    path_pattern: str = ".*"
    method: str | None = None
    remaining: int = 1
    status_code: int = 500
    headers: dict[str, str] = field(default_factory=dict)
    body: dict[str, Any] | str | None = None
    record_before_drop: bool = False
    delay_sec: float = 0.0

    def matches(self, req_method: str, req_path: str) -> bool:
        if self.remaining == 0:
            return False
        if self.method and req_method.upper() != self.method.upper():
            return False
        return bool(re.search(self.path_pattern, req_path))


class _MockExchangeHTTPServer(http.server.ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True
    request_queue_size = 128

    def __init__(self, harness: MockExchangeHarness) -> None:
        self.harness = harness
        super().__init__(("127.0.0.1", 0), _MockExchangeRequestHandler)


class _MockExchangeRequestHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        # Suppress stderr access logs during unit tests for clean/fast output.
        return

    def _read_body(self) -> str:
        raw_len = self.headers.get("Content-Length")
        if not raw_len:
            return ""
        try:
            length = int(raw_len)
        except ValueError:
            return ""
        if length <= 0:
            return ""
        return self.rfile.read(length).decode("utf-8", errors="replace")

    def _send_json(
        self,
        status: int,
        payload: Any,
        *,
        headers: dict[str, str] | None = None,
    ) -> None:
        body_bytes = (
            payload.encode("utf-8")
            if isinstance(payload, str)
            else json.dumps(payload).encode("utf-8")
        )
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body_bytes)))
        if headers:
            for k, v in headers.items():
                self.send_header(k, str(v))
        self.end_headers()
        self.wfile.write(body_bytes)

    def _handle(self, method: str) -> None:
        raw_body = self._read_body()
        req_headers = {k: v for k, v in self.headers.items()}
        harness: MockExchangeHarness = self.server.harness  # type: ignore[attr-defined]
        outcome = harness._dispatch(method, self.path, req_headers, raw_body)
        action = outcome.get("action", "respond")
        if action == "drop":
            try:
                self.connection.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            try:
                self.connection.close()
            except OSError:
                pass
            return
        if action == "sleep_and_respond":
            time.sleep(float(outcome.get("delay_sec", 0.2)))
        self._send_json(
            int(outcome["status"]),
            outcome["body"],
            headers=outcome.get("headers"),
        )

    def do_GET(self) -> None:  # noqa: N802
        self._handle("GET")

    def do_POST(self) -> None:  # noqa: N802
        self._handle("POST")

    def do_PUT(self) -> None:  # noqa: N802
        self._handle("PUT")

    def do_DELETE(self) -> None:  # noqa: N802
        self._handle("DELETE")


class MockExchangeHarness:
    """Thread-safe local mock exchange server simulating Binance Spot/Futures & DNSE/SSI."""

    def __init__(
        self,
        *,
        binance_api_key: str = "test-binance-key",
        binance_api_secret: str = "test-binance-secret",
        dnse_api_key: str = "test-dnse-key",
        dnse_api_secret: str = "test-dnse-secret",
        vn_access_token: str = "test-vn-access-token",
        vn_trading_token: str = "test-vn-trading-token",
        dnse_account_id: str = "000123456",
        ssi_account_id: str = "SSI0001",
    ) -> None:
        self.binance_api_key = binance_api_key
        self.binance_api_secret = binance_api_secret
        self.dnse_api_key = dnse_api_key
        self.dnse_api_secret = dnse_api_secret
        self.vn_access_token = vn_access_token
        self.vn_trading_token = vn_trading_token
        self.dnse_account_id = dnse_account_id
        self.ssi_account_id = ssi_account_id

        self._lock = threading.RLock()
        self._server: _MockExchangeHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self.reset()

    def reset(self) -> None:
        with self._lock:
            self.server_time_offset_ms: int = 0
            self.enforce_binance_timestamp: bool = True
            self.request_log: list[dict[str, Any]] = []
            self._faults: list[FaultInjection] = []
            self._next_order_seq: int = 1000

            # Binance Spot state
            self.spot_balances: dict[str, dict[str, float]] = {
                "USDT": {"free": 25000.0, "locked": 0.0},
                "BTC": {"free": 0.5, "locked": 0.0},
            }
            self.spot_prices: dict[str, float] = {
                "BTCUSDT": 68000.0,
                "ETHUSDT": 3500.0,
            }
            self.spot_orders: dict[str, dict[str, Any]] = {}

            # Binance Futures state
            self.futures_wallet_balance: float = 50000.0
            self.futures_positions: dict[str, dict[str, Any]] = {}
            self.futures_orders: dict[str, dict[str, Any]] = {}

            # DNSE / SSI state
            self.vn_cash_vnd: float = 500_000_000.0
            self.vn_positions: dict[str, dict[str, Any]] = {}
            self.vn_orders: dict[str, dict[str, Any]] = {}

    def start(self) -> MockExchangeHarness:
        with self._lock:
            if self._server is not None:
                return self
            self._server = _MockExchangeHTTPServer(self)
            self._thread = threading.Thread(
                target=self._server.serve_forever,
                kwargs={"poll_interval": 0.05},
                daemon=True,
                name="mock-exchange-harness",
            )
            self._thread.start()
            return self

    def stop(self) -> None:
        with self._lock:
            srv = self._server
            th = self._thread
            self._server = None
            self._thread = None
        if srv is not None:
            srv.shutdown()
            srv.server_close()
        if th is not None:
            th.join(timeout=2.0)

    def __enter__(self) -> MockExchangeHarness:
        return self.start()

    def __exit__(self, *_args: Any) -> None:
        self.stop()

    @property
    def port(self) -> int:
        if self._server is None:
            raise RuntimeError("MockExchangeHarness is not started")
        return int(self._server.server_address[1])

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def server_time_ms(self) -> int:
        return int(time.time() * 1000) + int(self.server_time_offset_ms)

    def inject_fault(self, fault: FaultInjection) -> None:
        with self._lock:
            self._faults.append(fault)

    def clear_faults(self) -> None:
        with self._lock:
            self._faults.clear()

    def inject_rate_limit(
        self,
        path_pattern: str = ".*",
        *,
        retry_after: int = 2,
        used_weight: int = 1195,
        binance_code: int = -1003,
        count: int = 1,
    ) -> None:
        self.inject_fault(
            FaultInjection(
                kind="rate_limit",
                path_pattern=path_pattern,
                remaining=count,
                status_code=429,
                headers={
                    "Retry-After": str(retry_after),
                    "x-mbx-used-weight-1m": str(used_weight),
                },
                body={"code": binance_code, "msg": "Too many requests", "message": "Rate limit exceeded"},
            )
        )

    def inject_503_storm(self, path_pattern: str = ".*", *, count: int = 3) -> None:
        self.inject_fault(
            FaultInjection(
                kind="service_unavailable",
                path_pattern=path_pattern,
                remaining=count,
                status_code=503,
                body={"code": -1001, "msg": "Service Unavailable", "message": "Service Unavailable"},
            )
        )

    def inject_order_drop(
        self,
        path_pattern: str = r"(/api/v3/order|/fapi/v1/order|/order-service/v2/orders|/api/v2/Trading/newOrder)$",
        *,
        record_before_drop: bool = True,
        count: int = 1,
    ) -> None:
        self.inject_fault(
            FaultInjection(
                kind="drop_connection",
                path_pattern=path_pattern,
                method="POST",
                remaining=count,
                record_before_drop=record_before_drop,
            )
        )

    def seed_vn_position(self, symbol: str, quantity: float, *, side: str = "LONG", avg_price: float = 28_000.0) -> None:
        with self._lock:
            sym = symbol.upper()
            self.vn_positions[sym] = {
                "id": f"deal-{sym.lower()}-seed",
                "symbol": sym,
                "side": side.upper(),
                "openQuantity": float(quantity),
                "avgPrice": float(avg_price),
                "marketPrice": float(avg_price),
                "unrealizedPnl": 0.0,
            }

    def make_binance_transport(self) -> Callable[[str, str, dict[str, str], float], tuple[int, dict[str, str], str]]:
        """Return a ``BinanceConnector`` ``HttpTransport`` routed to ``http://127.0.0.1:<port>``."""

        def transport(
            method: str,
            url: str,
            headers: dict[str, str],
            timeout: float,
        ) -> tuple[int, dict[str, str], str]:
            parsed = urllib.parse.urlparse(url)
            target = f"{self.base_url}{parsed.path}"
            if parsed.query:
                target = f"{target}?{parsed.query}"
            req = urllib.request.Request(target, method=method.upper(), headers=headers)
            try:
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    status = int(resp.getcode() or 200)
                    resp_headers = {k: v for k, v in resp.headers.items()}
                    body = resp.read().decode("utf-8", errors="replace")
                    return status, resp_headers, body
            except urllib.error.HTTPError as exc:
                resp_headers = {k: v for k, v in exc.headers.items()} if exc.headers else {}
                body = exc.read().decode("utf-8", errors="replace") if exc.fp else str(exc)
                return int(exc.code), resp_headers, body

        return transport

    def make_vn_transport(self) -> Callable[[str, str, dict[str, str], str | None, float], tuple[int, dict[str, str], str]]:
        """Return a ``VnStockConnector`` ``HttpTransport`` routed to ``http://127.0.0.1:<port>``."""

        def transport(
            method: str,
            url: str,
            headers: dict[str, str],
            body: str | None,
            timeout: float,
        ) -> tuple[int, dict[str, str], str]:
            parsed = urllib.parse.urlparse(url)
            target = f"{self.base_url}{parsed.path}"
            if parsed.query:
                target = f"{target}?{parsed.query}"
            data = body.encode("utf-8") if body is not None else None
            req = urllib.request.Request(target, data=data, method=method.upper(), headers=headers)
            try:
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    status = int(resp.getcode() or 200)
                    resp_headers = {k: v for k, v in resp.headers.items()}
                    resp_body = resp.read().decode("utf-8", errors="replace")
                    return status, resp_headers, resp_body
            except urllib.error.HTTPError as exc:
                resp_headers = {k: v for k, v in exc.headers.items()} if exc.headers else {}
                resp_body = exc.read().decode("utf-8", errors="replace") if exc.fp else str(exc)
                return int(exc.code), resp_headers, resp_body

        return transport

    @staticmethod
    def _header(headers: dict[str, str], name: str) -> str | None:
        target = name.lower()
        for k, v in headers.items():
            if k.lower() == target:
                return v
        return None

    def _consume_fault_locked(self, method: str, path: str) -> FaultInjection | None:
        for fault in self._faults:
            if fault.matches(method, path):
                if fault.remaining > 0:
                    fault.remaining -= 1
                return fault
        return None

    def _verify_binance_signed(self, query: str, headers: dict[str, str]) -> dict[str, Any] | None:
        api_key = self._header(headers, "X-MBX-APIKEY")
        if api_key != self.binance_api_key:
            return {
                "status": 401,
                "body": {"code": -2015, "msg": "Invalid API-key, IP, or permissions for action."},
            }
        if "signature=" not in query:
            return {
                "status": 401,
                "body": {"code": -1022, "msg": "Signature for this request is not valid."},
            }
        query_without_sig, sig_part = query.rsplit("&signature=", 1)
        expected_sig = hmac.new(
            self.binance_api_secret.encode("utf-8"),
            query_without_sig.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        if not hmac.compare_digest(sig_part, expected_sig):
            return {
                "status": 401,
                "body": {"code": -1022, "msg": "Signature for this request is not valid."},
            }
        if self.enforce_binance_timestamp:
            qs = urllib.parse.parse_qs(query_without_sig)
            ts_raw = qs.get("timestamp", [None])[0]
            rw_raw = qs.get("recvWindow", ["5000"])[0]
            if ts_raw is None:
                return {
                    "status": 400,
                    "body": {"code": -1102, "msg": "Mandatory parameter 'timestamp' was not sent."},
                }
            ts_ms = int(ts_raw)
            recv_window = int(rw_raw)
            server_ms = self.server_time_ms()
            if abs(server_ms - ts_ms) > recv_window:
                return {
                    "status": 400,
                    "body": {
                        "code": -1021,
                        "msg": "Timestamp for this request is outside of the recvWindow.",
                    },
                }
        return None

    def _verify_vn_auth(
        self, method: str, path: str, query: str, headers: dict[str, str]
    ) -> dict[str, Any] | None:
        x_sig = self._header(headers, "X-Signature")
        auth_hdr = self._header(headers, "Authorization")
        if x_sig or (auth_hdr and auth_hdr.startswith("Signature ")):
            sig_header = x_sig or auth_hdr or ""
            api_key = self._header(headers, "X-API-Key")
            date_hdr = self._header(headers, "Date")
            if api_key != self.dnse_api_key or not date_hdr:
                return {"status": 401, "body": {"message": "Invalid DNSE API key or Date header."}}
            sig_match = re.search(r'signature="([^"]+)"', sig_header)
            if not sig_match:
                return {"status": 401, "body": {"message": "Missing signature parameter."}}
            provided_sig = sig_match.group(1)
            nonce_match = re.search(r'nonce="([^"]+)"', sig_header)
            if nonce_match:
                nonce = nonce_match.group(1)
                signing_string = (
                    f"(request-target): {method.lower()} {path}\n"
                    f"date: {date_hdr}\n"
                    f"nonce: {nonce}"
                )
                digest = hmac.new(
                    self.dnse_api_secret.encode("utf-8"),
                    signing_string.encode("utf-8"),
                    hashlib.sha256,
                ).digest()
                expected_sig = urllib.parse.quote(base64.b64encode(digest).decode("ascii"), safe="")
            else:
                req_target = f"{path}?{query}" if query else path
                signing_string = f"(request-target): {method.lower()} {req_target}\ndate: {date_hdr}"
                digest = hmac.new(
                    self.dnse_api_secret.encode("utf-8"),
                    signing_string.encode("utf-8"),
                    hashlib.sha256,
                ).digest()
                expected_sig = base64.b64encode(digest).decode("ascii")
            if not hmac.compare_digest(provided_sig, expected_sig):
                return {"status": 401, "body": {"message": "Invalid DNSE LightSpeed HMAC signature."}}
            return None

        if auth_hdr != f"Bearer {self.vn_access_token}":
            return {"status": 401, "body": {"message": "Unauthorized or expired VN token."}}
        return None

    def _next_id(self) -> int:
        self._next_order_seq += 1
        return self._next_order_seq

    def _dispatch(
        self,
        method: str,
        raw_path: str,
        headers: dict[str, str],
        raw_body: str,
    ) -> dict[str, Any]:
        parsed = urllib.parse.urlparse(raw_path)
        path = parsed.path or "/"
        query = parsed.query or ""
        params = {k: v[-1] for k, v in urllib.parse.parse_qs(query).items()}

        with self._lock:
            self.request_log.append(
                {"method": method, "path": path, "query": query, "headers": dict(headers), "body": raw_body}
            )
            fault = self._consume_fault_locked(method, path)
            if fault is not None:
                if fault.kind == "drop_connection":
                    if fault.record_before_drop:
                        self._execute_endpoint_locked(method, path, query, params, headers, raw_body)
                    return {"action": "drop"}
                if fault.kind == "timeout":
                    time.sleep(max(0.05, fault.delay_sec))
                    return {"action": "drop"}
                if fault.kind in ("rate_limit", "service_unavailable", "http_error"):
                    return {
                        "action": "respond",
                        "status": fault.status_code,
                        "headers": dict(fault.headers),
                        "body": fault.body if fault.body is not None else {"message": fault.kind},
                    }

            return self._execute_endpoint_locked(method, path, query, params, headers, raw_body)

    def _execute_endpoint_locked(
        self,
        method: str,
        path: str,
        query: str,
        params: dict[str, str],
        headers: dict[str, str],
        raw_body: str,
    ) -> dict[str, Any]:
        # ------------------------------------------------------------------
        # Binance Spot (/api/v3/*) & Binance Futures (/fapi/v1/*, /fapi/v2/*)
        # ------------------------------------------------------------------
        if path in ("/api/v3/ping", "/fapi/v1/ping"):
            return {"status": 200, "body": {}}

        if path in ("/api/v3/time", "/fapi/v1/time"):
            return {"status": 200, "body": {"serverTime": self.server_time_ms()}}

        if path in ("/api/v3/exchangeInfo", "/fapi/v1/exchangeInfo"):
            sym = str(params.get("symbol") or "BTCUSDT").upper()
            return {
                "status": 200,
                "body": {
                    "symbols": [
                        {
                            "symbol": sym,
                            "quoteAsset": "USDT",
                            "filters": [
                                {
                                    "filterType": "LOT_SIZE",
                                    "minQty": "0.001",
                                    "stepSize": "0.001",
                                    "maxQty": "1000.0",
                                },
                                {
                                    "filterType": "PRICE_FILTER",
                                    "tickSize": "0.01",
                                },
                            ],
                        }
                    ]
                },
            }

        if path == "/api/v3/ticker/price":
            rows = [{"symbol": sym, "price": str(px)} for sym, px in self.spot_prices.items()]
            return {"status": 200, "body": rows}

        if path == "/api/v3/ticker/24hr":
            rows = [
                {"symbol": sym, "lastPrice": str(px), "priceChangePercent": "0.5"}
                for sym, px in self.spot_prices.items()
            ]
            return {"status": 200, "body": rows}

        if path.startswith("/api/v3/") or path.startswith("/fapi/"):
            auth_err = self._verify_binance_signed(query, headers)
            if auth_err is not None:
                return auth_err

            is_futures = path.startswith("/fapi/")
            if path == "/api/v3/account":
                balances = [
                    {"asset": asset, "free": f"{vals['free']:.8f}", "locked": f"{vals['locked']:.8f}"}
                    for asset, vals in self.spot_balances.items()
                ]
                return {
                    "status": 200,
                    "body": {"canTrade": True, "updateTime": self.server_time_ms(), "balances": balances},
                }

            if path == "/fapi/v2/account":
                return {
                    "status": 200,
                    "body": {
                        "totalWalletBalance": str(self.futures_wallet_balance),
                        "totalMarginBalance": str(self.futures_wallet_balance),
                        "totalInitialMargin": "0.0",
                        "availableBalance": str(self.futures_wallet_balance),
                        "totalUnrealizedProfit": "0.0",
                        "currency": "USDT",
                        "canTrade": True,
                        "leverage": 10,
                        "updateTime": self.server_time_ms(),
                    },
                }

            if path == "/fapi/v2/positionRisk":
                return {"status": 200, "body": list(self.futures_positions.values())}

            if path in ("/api/v3/openOrders", "/fapi/v1/openOrders"):
                store = self.futures_orders if is_futures else self.spot_orders
                open_rows = [
                    row for row in store.values() if row["status"] in ("NEW", "PARTIALLY_FILLED")
                ]
                return {"status": 200, "body": open_rows}

            if path in ("/api/v3/order", "/fapi/v1/order"):
                store = self.futures_orders if is_futures else self.spot_orders
                if method == "GET":
                    cid = params.get("origClientOrderId")
                    oid = params.get("orderId")
                    match = None
                    for row in store.values():
                        if (cid and row.get("clientOrderId") == cid) or (
                            oid and str(row.get("orderId")) == str(oid)
                        ):
                            match = row
                            break
                    if match is None:
                        return {"status": 400, "body": {"code": -2013, "msg": "Order does not exist."}}
                    return {"status": 200, "body": match}

                if method == "POST":
                    sym = str(params.get("symbol", "BTCUSDT")).upper()
                    side = str(params.get("side", "BUY")).upper()
                    otype = str(params.get("type", "MARKET")).upper()
                    qty = float(params.get("quantity", 0.0))
                    cid = str(params.get("newClientOrderId") or f"cid-{self._next_id()}")
                    reduce_only = str(params.get("reduceOnly", "")).lower() == "true"
                    px = float(params.get("price") or params.get("stopPrice") or self.spot_prices.get(sym, 68000.0))
                    order_id = self._next_id()
                    now_ms = self.server_time_ms()

                    if otype == "MARKET":
                        row = {
                            "orderId": order_id,
                            "clientOrderId": cid,
                            "symbol": sym,
                            "side": side,
                            "type": otype,
                            "origQty": str(qty),
                            "executedQty": str(qty),
                            "price": str(px),
                            "avgPrice": str(px),
                            "status": "FILLED",
                            "time": now_ms,
                            "updateTime": now_ms,
                        }
                        if is_futures:
                            pos = self.futures_positions.get(sym)
                            delta = qty if side == "BUY" else -qty
                            cur_amt = float(pos["positionAmt"]) if pos else 0.0
                            new_amt = cur_amt + delta
                            if reduce_only and cur_amt != 0.0 and ((cur_amt > 0 and new_amt < 0) or (cur_amt < 0 and new_amt > 0)):
                                new_amt = 0.0
                            if abs(new_amt) <= 1e-12:
                                self.futures_positions.pop(sym, None)
                            else:
                                self.futures_positions[sym] = {
                                    "symbol": sym,
                                    "positionAmt": str(new_amt),
                                    "positionSide": str(params.get("positionSide", "BOTH")),
                                    "entryPrice": str(px),
                                    "markPrice": str(px),
                                    "unRealizedProfit": "0.0",
                                    "leverage": "10",
                                    "marginType": "cross",
                                    "liquidationPrice": "0.0",
                                    "cumFunding": "0.0",
                                    "updateTime": now_ms,
                                }
                        else:
                            base_asset = sym[:-4] if sym.endswith("USDT") else sym
                            entry = self.spot_balances.setdefault(base_asset, {"free": 0.0, "locked": 0.0})
                            if side == "BUY":
                                entry["free"] += qty
                            else:
                                entry["free"] = max(0.0, entry["free"] - qty)
                    else:
                        row = {
                            "orderId": order_id,
                            "clientOrderId": cid,
                            "symbol": sym,
                            "side": side,
                            "type": otype,
                            "origQty": str(qty),
                            "executedQty": "0",
                            "price": str(px),
                            "avgPrice": "0",
                            "status": "NEW",
                            "time": now_ms,
                            "updateTime": now_ms,
                        }
                    store[str(order_id)] = row
                    return {"status": 200, "body": row}

                if method == "PUT" and is_futures:
                    oid = str(params.get("orderId", ""))
                    row = store.get(oid)
                    if row is None:
                        return {"status": 400, "body": {"code": -2013, "msg": "Order does not exist."}}
                    if "price" in params:
                        row["price"] = str(params["price"])
                    row["updateTime"] = self.server_time_ms()
                    return {"status": 200, "body": row}

                if method == "DELETE":
                    oid = params.get("orderId")
                    cid = params.get("origClientOrderId")
                    target_key = None
                    for key, row in store.items():
                        if (oid and key == str(oid)) or (cid and row.get("clientOrderId") == cid):
                            target_key = key
                            break
                    if target_key is None:
                        return {"status": 400, "body": {"code": -2011, "msg": "Unknown order sent."}}
                    row = store[target_key]
                    row["status"] = "CANCELED"
                    row["updateTime"] = self.server_time_ms()
                    return {"status": 200, "body": row}

        # ------------------------------------------------------------------
        # DNSE & SSI Vietnam Broker Endpoints
        # ------------------------------------------------------------------
        if (
            path == "/accounts"
            or path.startswith("/accounts/")
            or path.startswith("/order-service/")
            or path.startswith("/api/v2/Trading/")
        ):
            auth_err = self._verify_vn_auth(method, path, query, headers)
            if auth_err is not None:
                return auth_err

            if path in ("/accounts", "/api/v2/Trading/accounts"):
                acct_id = self.ssi_account_id if path.startswith("/api/v2/Trading") else self.dnse_account_id
                return {
                    "status": 200,
                    "body": {
                        "accounts": [
                            {
                                "id": acct_id,
                                "accountNo": acct_id,
                                "accountType": "NORMAL",
                                "investorName": "ZoneTrading Contract",
                                "currency": "VND",
                                "custodyCode": "064C000001",
                            }
                        ]
                    },
                }

            if (
                path.startswith("/order-service/account-balances/")
                or re.match(r"^/accounts/[^/]+/balances$", path)
                or path == "/api/v2/Trading/stockAccountBalance"
            ):
                return {
                    "status": 200,
                    "body": {
                        "totalCash": self.vn_cash_vnd,
                        "availableCash": self.vn_cash_vnd,
                        "netAssetValue": self.vn_cash_vnd,
                        "purchasingPower": self.vn_cash_vnd,
                        "marginUsed": 0.0,
                        "currency": "VND",
                    },
                }

            if (
                path in ("/order-service/deals", "/order-service/v2/deals", "/api/v2/Trading/stockPosition")
                or re.match(r"^/accounts/[^/]+/positions$", path)
            ):
                return {"status": 200, "body": {"deals": list(self.vn_positions.values())}}

            if path in ("/order-service/v2/orders", "/api/v2/Trading/orderBook") and method == "GET":
                cid = params.get("clientOrderId") or params.get("requestID")
                if cid:
                    matched = [row for row in self.vn_orders.values() if row.get("clientOrderId") == cid]
                    return {"status": 200, "body": {"orders": matched}}
                open_rows = [
                    row for row in self.vn_orders.values() if row.get("orderStatus") in ("OPEN", "PENDING", "PARTIAL")
                ]
                return {"status": 200, "body": {"orders": open_rows}}

            if path in ("/order-service/v2/orders", "/api/v2/Trading/newOrder") and method == "POST":
                body = json.loads(raw_body or "{}")
                sym = str(body.get("symbol", "HPG")).upper()
                side_raw = str(body.get("side", "NB")).upper()
                is_buy = side_raw in ("NB", "BUY", "B")
                otype = str(body.get("orderType", "MTL")).upper()
                qty = float(body.get("quantity", 0.0))
                px = float(body.get("price") or 28_500.0)
                cid = str(body.get("clientOrderId") or f"vn-{self._next_id()}")
                oid = f"vn-{self._next_id()}"
                is_market = otype in ("MTL", "MP", "MARKET", "ATO", "ATC")
                status = "FILLED" if is_market else "OPEN"
                row = {
                    "id": oid,
                    "orderId": oid,
                    "clientOrderId": cid,
                    "symbol": sym,
                    "side": side_raw,
                    "orderType": otype,
                    "quantity": qty,
                    "filledQuantity": qty if is_market else 0.0,
                    "price": px,
                    "averagePrice": px if is_market else 0.0,
                    "orderStatus": status,
                    "createdAtMs": self.server_time_ms(),
                    "updatedAtMs": self.server_time_ms(),
                }
                self.vn_orders[oid] = row
                if is_market:
                    pos = self.vn_positions.get(sym)
                    cur_qty = float(pos["openQuantity"]) if pos else 0.0
                    cur_side = str(pos.get("side", "LONG")).upper() if pos else "LONG"
                    signed = cur_qty if cur_side == "LONG" else -cur_qty
                    new_signed = signed + (qty if is_buy else -qty)
                    if abs(new_signed) <= 1e-9:
                        self.vn_positions.pop(sym, None)
                    else:
                        self.vn_positions[sym] = {
                            "id": f"deal-{sym.lower()}",
                            "symbol": sym,
                            "side": "LONG" if new_signed > 0 else "SHORT",
                            "openQuantity": abs(new_signed),
                            "avgPrice": px,
                            "marketPrice": px,
                            "unrealizedPnl": 0.0,
                        }
                return {"status": 200, "body": row}

            cancel_match = re.match(
                r"^/(?:order-service/v2/orders|api/v2/Trading/cancelOrder)/([^/]+)$", path
            )
            if cancel_match and method == "DELETE":
                oid = cancel_match.group(1)
                row = self.vn_orders.get(oid)
                if row is None:
                    return {"status": 404, "body": {"message": f"Order {oid} not found"}}
                row["orderStatus"] = "CANCELLED"
                row["updatedAtMs"] = self.server_time_ms()
                return {"status": 200, "body": row}

        return {"status": 404, "body": {"message": f"Unmocked endpoint: {method} {path}"}}
