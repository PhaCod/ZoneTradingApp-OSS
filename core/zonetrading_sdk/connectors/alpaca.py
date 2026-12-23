"""Self-built Alpaca US Equities & ETFs connector (pure stdlib, zero heavy SDK).

Supports:
- Free Paper Trading (``https://paper-api.alpaca.markets``) and Live Trading
  (``https://api.alpaca.markets``) via ``APCA-API-KEY-ID`` / ``APCA-API-SECRET-KEY``.
- Fractional share quantities (float, e.g. ``0.25`` shares).
- Canonical instrument IDs ``alpaca:stock:{SYMBOL}`` (zero collision with VN stocks
  such as ``dnse:stock:VNM`` vs ``alpaca:stock:VNM``).
- USD holdings with ``asset_class="us_stock"`` and closed-market ``last_close`` fallback.
- Strict secret redaction: API key and secret are never logged or leaked in errors.
"""

from __future__ import annotations

import json
import math
import socket
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any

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
    OrderSide,
    OrderStatus,
    OrderType,
    PositionSide,
    SymbolSpec,
    TradeMode,
)

HttpTransport = Callable[
    [str, str, dict[str, str], str | None, float], tuple[int, dict[str, str], str]
]

ALPACA_PAPER_URL = "https://paper-api.alpaca.markets"
ALPACA_LIVE_URL = "https://api.alpaca.markets"
ALPACA_DATA_URL = "https://data.alpaca.markets"

ALPACA_CAPABILITIES = ExecutionCapabilities(
    supports_short=True,
    supports_hedging=False,
    supports_margin=True,
    supports_modify_sl_tp=True,
    supports_partial_close=True,
    supports_limit_orders=True,
    supports_stop_orders=True,
    supports_user_stream_ws=True,
    supports_paper_testnet=True,
    market_hours="US_NYSE_NASDAQ",
)

_STATUS_MAP: dict[str, OrderStatus] = {
    "new": "OPEN",
    "accepted": "OPEN",
    "pending_new": "PENDING",
    "accepted_for_bidding": "OPEN",
    "calculated": "OPEN",
    "held": "OPEN",
    "partially_filled": "PARTIAL",
    "filled": "FILLED",
    "done_for_day": "FILLED",
    "canceled": "CANCELLED",
    "cancelled": "CANCELLED",
    "expired": "CANCELLED",
    "replaced": "CANCELLED",
    "pending_cancel": "OPEN",
    "pending_replace": "OPEN",
    "rejected": "REJECTED",
    "stopped": "REJECTED",
    "suspended": "REJECTED",
}


def strip_alpaca_symbol(symbol: str) -> str:
    """Strip optional ``alpaca:stock:`` or ``stock:`` prefixes to obtain bare US ticker."""
    raw = str(symbol or "").strip()
    if not raw:
        raise InvalidQuantityError("Symbol must be non-empty.")
    parts = raw.split(":")
    if len(parts) == 3 and parts[0].lower() == "alpaca" and parts[1].lower() == "stock":
        return parts[2].strip().upper()
    if len(parts) == 2 and parts[0].lower() in ("alpaca", "stock"):
        return parts[1].strip().upper()
    return raw.upper()


def canonical_alpaca_instrument_id(symbol: str) -> str:
    """Return canonical ``alpaca:stock:{SYMBOL}`` identifier."""
    return f"alpaca:stock:{strip_alpaca_symbol(symbol)}"


def _default_transport(
    method: str,
    url: str,
    headers: dict[str, str],
    body: str | None,
    timeout: float,
) -> tuple[int, dict[str, str], str]:
    data_bytes = body.encode("utf-8") if body is not None else None
    request = urllib.request.Request(
        url, data=data_bytes, method=method.upper(), headers=headers
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            status = int(response.getcode() or 200)
            resp_headers = {k: v for k, v in response.headers.items()}
            resp_body = response.read().decode("utf-8", errors="replace")
            return status, resp_headers, resp_body
    except urllib.error.HTTPError as exc:
        resp_headers = {k: v for k, v in exc.headers.items()} if exc.headers else {}
        resp_body = exc.read().decode("utf-8", errors="replace") if exc.fp else str(exc)
        return int(exc.code), resp_headers, resp_body


def _header_get(headers: dict[str, str], name: str) -> str | None:
    target = name.lower()
    for key, value in headers.items():
        if key.lower() == target:
            return value
    return None


def _parse_retry_after(headers: dict[str, str], default: float = 1.0) -> float:
    raw = _header_get(headers, "Retry-After")
    if raw is not None:
        try:
            return max(0.1, float(raw))
        except ValueError:
            pass
    reset = _header_get(headers, "X-RateLimit-Reset")
    if reset is not None:
        try:
            delta = float(reset) - time.time()
            if delta > 0:
                return max(0.1, min(delta, 60.0))
        except ValueError:
            pass
    return default


def _format_number(value: float) -> str:
    formatted = f"{value:.9f}".rstrip("0").rstrip(".")
    return formatted if formatted else "0"


def _parse_iso_ms(value: Any) -> int:
    if value is None:
        return 0
    if isinstance(value, (int, float)):
        num = int(value)
        return num if num > 10_000_000_000 else num * 1000
    text = str(value).strip()
    if not text:
        return 0
    try:
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        dt = datetime.fromisoformat(text)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp() * 1000)
    except ValueError:
        return 0


def _map_status(raw_status: Any) -> OrderStatus:
    return _STATUS_MAP.get(str(raw_status or "").strip().lower(), "PENDING")


def _map_order_type(raw_type: Any) -> OrderType:
    lower = str(raw_type or "market").strip().lower()
    if lower == "limit":
        return "LIMIT"
    if "stop" in lower:
        return "STOP"
    return "MARKET"


def map_alpaca_error(
    status_code: int,
    body: str,
    headers: dict[str, str] | None = None,
    *,
    redact: Callable[[str], str] | None = None,
) -> CanonicalBrokerError:
    """Translate an Alpaca HTTP/JSON error response into a canonical SDK error."""
    headers = headers or {}
    alpaca_code: int | None = None
    message = ""
    try:
        parsed = json.loads(body) if body else {}
        if isinstance(parsed, dict):
            if parsed.get("code") is not None:
                try:
                    alpaca_code = int(parsed["code"])
                except (TypeError, ValueError):
                    alpaca_code = None
            message = str(parsed.get("message") or parsed.get("msg") or "")
    except (ValueError, TypeError):
        message = body.strip()

    if not message:
        message = f"Alpaca request failed with HTTP {status_code}"
    if redact is not None:
        message = redact(message)

    extra: dict[str, Any] = {"httpStatus": status_code}
    if alpaca_code is not None:
        extra["alpacaCode"] = alpaca_code

    lower = message.lower()
    if status_code == 429:
        return RateLimitedError(
            message,
            retry_after=_parse_retry_after(headers, default=1.0),
            extra=extra,
        )
    if status_code == 401:
        return AuthExpiredError(message, extra=extra)
    if status_code == 403:
        if any(
            tok in lower
            for tok in (
                "insufficient",
                "buying power",
                "margin",
                "day trading",
                "shorting",
            )
        ):
            return InsufficientMarginError(message, extra=extra)
        return AuthExpiredError(message, extra=extra)
    if status_code == 404:
        return OrderNotFoundError(message, extra=extra)
    if status_code == 422:
        if "market" in lower and "closed" in lower:
            return MarketClosedError(message, extra=extra)
        if any(tok in lower for tok in ("insufficient", "buying power", "margin")):
            return InsufficientMarginError(message, extra=extra)
        if any(tok in lower for tok in ("stop", "too close", "stop_price", "sl")):
            return StopsTooCloseError(message, extra=extra)
        return InvalidQuantityError(message, extra=extra)
    if status_code >= 500:
        return BrokerUnavailableError(message, extra=extra)

    return CanonicalBrokerError(
        message,
        code="ALPACA_ERROR",
        status_code=status_code if 400 <= status_code < 600 else 502,
        extra=extra,
    )


class AlpacaConnector:
    """Self-built Alpaca US Equities & ETFs execution connector (Paper & Live)."""

    def __init__(
        self,
        *,
        api_key: str,
        api_secret: str,
        account_id: str = "default",
        label: str | None = None,
        paper: bool = True,
        base_url: str | None = None,
        data_url: str | None = None,
        trade_mode: TradeMode | None = None,
        timeout: float = 10.0,
        transport: HttpTransport | None = None,
        clock: Callable[[], float] | None = None,
        rate_limiter: WeightAwareRateLimiter | None = None,
        circuit_breaker: ProviderCircuitBreaker | None = None,
    ) -> None:
        self._api_key = str(api_key or "")
        self._api_secret = str(api_secret or "")
        self._paper = bool(paper)
        self._base_url = (
            str(base_url).rstrip("/")
            if base_url
            else (ALPACA_PAPER_URL if self._paper else ALPACA_LIVE_URL)
        )
        self._data_url = (
            str(data_url).rstrip("/") if data_url else ALPACA_DATA_URL
        )
        self._timeout = max(1.0, float(timeout))
        self._transport: HttpTransport = transport or _default_transport
        self._clock: Callable[[], float] = clock or time.time

        self.provider_id: str = "alpaca"
        self.account_id: str = str(account_id or "default")
        self.label: str = label or (
            "Alpaca US Equities Paper" if self._paper else "Alpaca US Equities"
        )
        self.trade_mode: TradeMode = (
            trade_mode if trade_mode in ("REAL", "DEMO", "PAPER") else ("DEMO" if self._paper else "REAL")
        )
        self._connected = False
        self._lock = threading.RLock()
        self._symbol_specs: dict[str, SymbolSpec] = {}
        self._order_symbols: dict[str, str] = {}
        self.rate_limiter = rate_limiter or WeightAwareRateLimiter(
            self.provider_id, weight_limit_per_min=200
        )
        self.circuit_breaker = circuit_breaker or ProviderCircuitBreaker(self.provider_id)

    def __repr__(self) -> str:
        return (
            f"AlpacaConnector(provider_id={self.provider_id!r}, "
            f"account_id={self.account_id!r}, paper={self._paper!r}, "
            f"trade_mode={self.trade_mode!r}, base_url={self._base_url!r})"
        )

    @property
    def base_url(self) -> str:
        return self._base_url

    @property
    def data_url(self) -> str:
        return self._data_url

    @property
    def paper(self) -> bool:
        return self._paper

    def capabilities(self) -> ExecutionCapabilities:
        return ALPACA_CAPABILITIES

    def _redact(self, text: str) -> str:
        redacted = str(text)
        if self._api_secret:
            redacted = redacted.replace(self._api_secret, "[REDACTED]")
        if self._api_key:
            redacted = redacted.replace(self._api_key, "[REDACTED]")
        return redacted

    def _auth_headers(self, *, has_body: bool = False) -> dict[str, str]:
        if not self._api_key or not self._api_secret:
            raise AuthExpiredError("Alpaca API credentials are not configured.")
        headers = {
            "APCA-API-KEY-ID": self._api_key,
            "APCA-API-SECRET-KEY": self._api_secret,
            "Accept": "application/json",
        }
        if has_body:
            headers["Content-Type"] = "application/json"
        return headers

    def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
        is_order_submission: bool = False,
        base_override: str | None = None,
    ) -> Any:
        self.circuit_breaker.before_call()
        self.rate_limiter.acquire(1)

        headers = self._auth_headers(has_body=json_body is not None)
        base = (base_override or self._base_url).rstrip("/")
        url = f"{base}{path}"
        if params:
            clean_params = [
                (str(k), str(v)) for k, v in params.items() if v is not None
            ]
            if clean_params:
                url = f"{url}?{urllib.parse.urlencode(clean_params)}"
        body_str = json.dumps(json_body) if json_body is not None else None

        try:
            status_code, resp_headers, resp_body = self._transport(
                method.upper(), url, headers, body_str, self._timeout
            )
        except (
            TimeoutError,
            socket.timeout,
            urllib.error.URLError,
            ConnectionError,
            OSError,
        ) as exc:
            self.circuit_breaker.record_failure()
            msg = self._redact(
                f"Alpaca transport error during {method.upper()} {path}: {type(exc).__name__}"
            )
            if is_order_submission:
                raise OrderUnknownError(msg) from exc
            raise BrokerUnavailableError(msg) from exc

        if not (200 <= status_code < 300):
            err = map_alpaca_error(
                status_code, resp_body, resp_headers, redact=self._redact
            )
            if isinstance(err, RateLimitedError):
                self.rate_limiter.observe_headers(resp_headers, status_code=429)
            if isinstance(err, BrokerUnavailableError):
                self.circuit_breaker.record_failure()
            raise err

        self.circuit_breaker.record_success()
        if status_code == 204 or not resp_body or not resp_body.strip():
            return {}
        try:
            return json.loads(resp_body)
        except ValueError as exc:
            msg = self._redact(f"Invalid JSON response from Alpaca {path}")
            if is_order_submission:
                raise OrderUnknownError(msg) from exc
            raise BrokerUnavailableError(msg) from exc

    def connect(self) -> None:
        self._request("GET", "/v2/account")
        with self._lock:
            self._connected = True

    def disconnect(self) -> None:
        with self._lock:
            self._connected = False

    def health(self) -> dict[str, Any]:
        return {
            "ok": self._connected,
            "status": "connected" if self._connected else "disconnected",
            "providerId": self.provider_id,
            "accountId": self.account_id,
            "tradeMode": self.trade_mode,
            "paper": self._paper,
            "baseUrl": self._base_url,
            "circuitBreaker": self.circuit_breaker.snapshot(),
            "rateLimiter": self.rate_limiter.snapshot(),
        }

    def get_account_snapshot(self) -> AccountSnapshot:
        data = self._request("GET", "/v2/account")
        if not isinstance(data, dict):
            raise BrokerUnavailableError("Alpaca /v2/account returned invalid payload.")
        now_ms = int(self._clock() * 1000)
        cash = float(data.get("cash") or 0.0)
        equity = float(data.get("equity") or cash)
        initial_margin = float(data.get("initial_margin") or 0.0)
        buying_power = float(
            data.get("buying_power")
            or data.get("non_marginable_buying_power")
            or max(0.0, equity - initial_margin)
        )
        last_equity = float(data.get("last_equity") or equity)
        unrealized = (
            float(data["unrealized_pl"])
            if data.get("unrealized_pl") is not None
            else (equity - last_equity)
        )
        multiplier = int(float(data.get("multiplier") or 1))
        currency = str(data.get("currency") or "USD").upper()
        trading_allowed = not bool(data.get("trading_blocked", False)) and not bool(
            data.get("account_blocked", False)
        )
        return AccountSnapshot(
            provider_id=self.provider_id,
            account_id=self.account_id,
            trade_mode=self.trade_mode,
            currency=currency,
            balance=cash,
            equity=equity,
            margin=initial_margin,
            free_margin=buying_power,
            unrealized_pnl=unrealized,
            leverage=max(1, multiplier),
            trading_allowed=trading_allowed,
            as_of_ms=now_ms,
        )

    def get_positions(self) -> list[CanonicalPosition]:
        rows = self._request("GET", "/v2/positions")
        positions: list[CanonicalPosition] = []
        for row in rows if isinstance(rows, list) else []:
            if not isinstance(row, dict):
                continue
            raw_qty = float(row.get("qty") or 0.0)
            if abs(raw_qty) <= 1e-12:
                continue
            sym = strip_alpaca_symbol(str(row.get("symbol") or ""))
            canonical_id = canonical_alpaca_instrument_id(sym)
            side_raw = str(row.get("side") or ("short" if raw_qty < 0 else "long")).lower()
            side: PositionSide = "SHORT" if side_raw == "short" or raw_qty < 0 else "LONG"
            qty = abs(raw_qty)
            entry_price = float(row.get("avg_entry_price") or 0.0)
            current_price = float(row.get("current_price") or 0.0)
            last_close = float(row.get("lastday_price") or entry_price or 0.0)
            if current_price <= 0.0 and last_close > 0.0:
                current_price = last_close
            qty_avail = float(row.get("qty_available") or qty)
            locked_qty = max(0.0, qty - qty_avail)
            unrealized = float(row.get("unrealized_pl") or 0.0)
            exchange = str(row.get("exchange") or "NYSE").upper()
            positions.append(
                CanonicalPosition(
                    position_id=canonical_id,
                    symbol=sym,
                    side=side,
                    quantity=qty,
                    entry_price=entry_price,
                    current_price=current_price,
                    stop_loss=None,
                    take_profit=None,
                    unrealized_pnl=unrealized,
                    extra={
                        "asset_class": "us_stock",
                        "assetClass": "us_stock",
                        "canonicalId": canonical_id,
                        "exchange": exchange,
                        "currency": "USD",
                        "lastClose": last_close,
                        "fractional": True,
                        "freeQty": qty_avail,
                        "lockedQty": locked_qty,
                        "marketValue": float(
                            row.get("market_value") or (qty * current_price)
                        ),
                    },
                )
            )
        return positions

    def _to_canonical_order(self, row: dict[str, Any]) -> CanonicalOrder:
        oid = str(row.get("id") or "")
        cid = row.get("client_order_id")
        sym = strip_alpaca_symbol(str(row.get("symbol") or "UNKNOWN"))
        if oid and sym:
            self._order_symbols[oid] = sym
        if cid and sym:
            self._order_symbols[str(cid)] = sym
        qty = float(row.get("qty") or 0.0)
        filled = float(row.get("filled_qty") or 0.0)
        limit_px = row.get("limit_price")
        stop_px = row.get("stop_price")
        price_val = (
            float(limit_px)
            if limit_px is not None
            else (float(stop_px) if stop_px is not None else None)
        )
        return CanonicalOrder(
            order_id=oid,
            client_order_id=str(cid) if cid else None,
            symbol=sym,
            side=str(row.get("side") or "buy").upper(),  # type: ignore[arg-type]
            order_type=_map_order_type(row.get("type")),
            quantity=qty,
            filled_quantity=filled,
            price=price_val,
            stop_loss=float(stop_px) if stop_px is not None else None,
            take_profit=None,
            status=_map_status(row.get("status")),
            created_at_ms=_parse_iso_ms(row.get("created_at")),
            updated_at_ms=_parse_iso_ms(row.get("updated_at") or row.get("created_at")),
        )

    def get_open_orders(self) -> list[CanonicalOrder]:
        rows = self._request("GET", "/v2/orders", params={"status": "open"})
        return [
            self._to_canonical_order(row)
            for row in (rows if isinstance(rows, list) else [])
            if isinstance(row, dict)
        ]

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        sym = strip_alpaca_symbol(symbol)
        with self._lock:
            cached = self._symbol_specs.get(sym)
        if cached is not None:
            return cached

        fractionable = True
        try:
            asset = self._request("GET", f"/v2/assets/{urllib.parse.quote(sym)}")
            if isinstance(asset, dict):
                fractionable = bool(asset.get("fractionable", True))
        except OrderNotFoundError:
            raise
        except CanonicalBrokerError:
            # Fall back to standard US equity fractional spec if asset metadata endpoint is degraded
            fractionable = True

        min_qty = 0.0001 if fractionable else 1.0
        qty_step = 0.0001 if fractionable else 1.0
        spec = SymbolSpec(
            symbol=sym,
            min_qty=min_qty,
            qty_step=qty_step,
            max_qty=1_000_000.0,
            tick_size=0.01,
            contract_size=1.0,
            stops_level=0.01,
            quote_currency="USD",
        )
        with self._lock:
            self._symbol_specs[sym] = spec
        return spec

    def to_instrument_spec(self, symbol: str) -> InstrumentSpec:
        """Build 3-layer ``InstrumentSpec`` keyed by canonical ``alpaca:stock:{SYMBOL}``."""
        sym = strip_alpaca_symbol(symbol)
        spec = self.get_symbol_spec(sym)
        return InstrumentSpec(
            instrument_id=InstrumentId("alpaca", "stock", sym),
            raw_symbol=sym,
            underlying=sym,
            tick_size=spec.tick_size,
            min_lot=spec.min_qty,
            lot_step=spec.qty_step,
            contract_size=spec.contract_size,
            quote_currency="USD",
            market_hours="US_NYSE_NASDAQ",
        )

    def _receipt_from_order(
        self,
        data: dict[str, Any],
        *,
        fallback_client_order_id: str = "",
        latency_ms: int = 0,
    ) -> ExecutionReceipt:
        broker_order_id = str(data.get("id") or "")
        client_order_id = str(data.get("client_order_id") or fallback_client_order_id)
        sym = str(data.get("symbol") or "").upper()
        if broker_order_id and sym:
            self._order_symbols[broker_order_id] = sym
        if client_order_id and sym:
            self._order_symbols[client_order_id] = sym

        filled_qty = float(data.get("filled_qty") or 0.0)
        avg_price = float(
            data.get("filled_avg_price")
            or data.get("limit_price")
            or data.get("stop_price")
            or 0.0
        )
        return ExecutionReceipt(
            client_order_id=client_order_id,
            broker_order_id=broker_order_id,
            status=_map_status(data.get("status")),
            filled_qty=filled_qty,
            avg_fill_price=avg_price,
            commission=0.0,
            retcode=0,
            message=str(data.get("status") or ""),
            latency_ms=latency_ms,
            raw=data if isinstance(data, dict) else None,
        )

    def place_order(self, req: OrderRequest) -> ExecutionReceipt:
        sym = strip_alpaca_symbol(req.symbol)
        if not math.isfinite(req.quantity) or req.quantity <= 0.0:
            raise InvalidQuantityError("Order quantity must be positive.")

        is_fractional = abs(req.quantity - round(req.quantity)) > 1e-9
        side: OrderSide = req.side
        payload: dict[str, Any] = {
            "symbol": sym,
            "qty": _format_number(req.quantity),
            "side": side.lower(),
            "client_order_id": req.client_order_id,
        }

        if req.order_type == "MARKET":
            payload["type"] = "market"
            payload["time_in_force"] = "day"
        elif req.order_type == "LIMIT":
            if req.price is None:
                raise InvalidQuantityError("LIMIT order requires a price.")
            payload["type"] = "limit"
            payload["limit_price"] = _format_number(req.price)
            payload["time_in_force"] = "day" if is_fractional else "gtc"
        elif req.order_type == "STOP":
            if req.price is None:
                raise InvalidQuantityError("STOP order requires a stop price.")
            payload["type"] = "stop"
            payload["stop_price"] = _format_number(req.price)
            payload["time_in_force"] = "day" if is_fractional else "gtc"
        else:
            raise InvalidQuantityError(f"Unsupported order type: {req.order_type}")

        if req.stop_loss is not None and req.take_profit is not None and not is_fractional:
            payload["order_class"] = "bracket"
            payload["stop_loss"] = {"stop_price": _format_number(req.stop_loss)}
            payload["take_profit"] = {"limit_price": _format_number(req.take_profit)}

        self._order_symbols[req.client_order_id] = sym
        started = self._clock()
        data = self._request(
            "POST",
            "/v2/orders",
            json_body=payload,
            is_order_submission=True,
        )
        latency_ms = max(0, int((self._clock() - started) * 1000))
        return self._receipt_from_order(
            data,
            fallback_client_order_id=req.client_order_id,
            latency_ms=latency_ms,
        )

    def modify_order(
        self, order_id: str, mod: OrderModifyRequest
    ) -> ExecutionReceipt:
        payload: dict[str, Any] = {}
        if mod.has_field("price") and mod.price is not None:
            payload["limit_price"] = _format_number(mod.price)
        if mod.has_field("stop_loss") and mod.stop_loss is not None:
            payload["stop_price"] = _format_number(mod.stop_loss)
        started = self._clock()
        data = self._request(
            "PATCH",
            f"/v2/orders/{urllib.parse.quote(str(order_id))}",
            json_body=payload,
        )
        latency_ms = max(0, int((self._clock() - started) * 1000))
        return self._receipt_from_order(data, latency_ms=latency_ms)

    def cancel_order(self, order_id: str) -> ExecutionReceipt:
        started = self._clock()
        data = self._request(
            "DELETE", f"/v2/orders/{urllib.parse.quote(str(order_id))}"
        )
        latency_ms = max(0, int((self._clock() - started) * 1000))
        if isinstance(data, dict) and data.get("id"):
            receipt = self._receipt_from_order(data, latency_ms=latency_ms)
            return ExecutionReceipt(
                client_order_id=receipt.client_order_id,
                broker_order_id=receipt.broker_order_id,
                status="CANCELLED",
                filled_qty=receipt.filled_qty,
                avg_fill_price=receipt.avg_fill_price,
                commission=receipt.commission,
                retcode=0,
                message="canceled",
                latency_ms=latency_ms,
                raw=receipt.raw,
            )
        return ExecutionReceipt(
            client_order_id="",
            broker_order_id=str(order_id),
            status="CANCELLED",
            filled_qty=0.0,
            avg_fill_price=0.0,
            commission=0.0,
            retcode=0,
            message="canceled",
            latency_ms=latency_ms,
        )

    def close_position(
        self, position_id: str, quantity: float | None = None
    ) -> ExecutionReceipt:
        sym = strip_alpaca_symbol(position_id)
        params: dict[str, Any] = {}
        if quantity is not None:
            if not math.isfinite(quantity) or quantity <= 0.0:
                raise InvalidQuantityError("Close quantity must be positive.")
            params["qty"] = _format_number(quantity)
        started = self._clock()
        data = self._request(
            "DELETE",
            f"/v2/positions/{urllib.parse.quote(sym)}",
            params=params or None,
        )
        latency_ms = max(0, int((self._clock() - started) * 1000))
        return self._receipt_from_order(
            data if isinstance(data, dict) else {},
            latency_ms=latency_ms,
        )

    def reconcile_order(
        self, client_order_id: str, symbol: str | None = None
    ) -> ExecutionReceipt | None:
        started = self._clock()
        try:
            data = self._request(
                "GET",
                "/v2/orders:by_client_order_id",
                params={"client_order_id": client_order_id},
            )
        except OrderNotFoundError:
            return None
        latency_ms = max(0, int((self._clock() - started) * 1000))
        if not isinstance(data, dict) or not data.get("id"):
            return None
        return self._receipt_from_order(
            data,
            fallback_client_order_id=client_order_id,
            latency_ms=latency_ms,
        )


__all__ = [
    "ALPACA_CAPABILITIES",
    "ALPACA_DATA_URL",
    "ALPACA_LIVE_URL",
    "ALPACA_PAPER_URL",
    "AlpacaConnector",
    "HttpTransport",
    "canonical_alpaca_instrument_id",
    "map_alpaca_error",
    "strip_alpaca_symbol",
]
