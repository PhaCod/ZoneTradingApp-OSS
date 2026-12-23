"""VN30F Index Futures Derivatives Connector (DNSE LightSpeed & SSI FastConnect).

Pure Python stdlib implementation with injectable HTTP transport, integrating:
- ``ContractMaster`` (``VN30F1!`` -> dated HNX contract e.g. ``VN30F2612``)
- ``ExchangeCalendar`` (HNX ATO / continuous / lunch break / ATC / closed session guards)
- ``±7%`` daily ceiling/floor price-limit guard (``validate_price_limit``)
- Derivatives margin & position parsing (``contract_multiplier=100_000`` VND/point)
- Shared Provider Resilience Layer (``WeightAwareRateLimiter`` & ``ProviderCircuitBreaker``)
- Strict credential redaction across ``__repr__`` and all canonical errors.
"""

from __future__ import annotations

import json
import math
import socket
import threading
import time as _time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any, Literal

from zonetrading_sdk.capabilities import ExecutionCapabilities
from zonetrading_sdk.connectors.resilience import (
    ProviderCircuitBreaker,
    WeightAwareRateLimiter,
)
from zonetrading_sdk.connectors.vn_stock import (
    VN_DNSE_LIGHTSPEED_URL,
    VN_SSI_BASE_URL,
    build_dnse_lightspeed_headers,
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
from zonetrading_sdk.symbology import (
    ContractMaster,
    ExchangeCalendar,
    SessionStatus,
    compute_price_limits,
    validate_price_limit,
)

HttpTransport = Callable[
    [str, str, dict[str, str], str | None, float], tuple[int, dict[str, str], str]
]

Vn30fAuthMode = Literal["dnse_lightspeed", "ssi_fastconnect", "bearer"]

VN30F_CONTRACT_MULTIPLIER = 100_000.0
VN30F_TICK_SIZE = 0.1
VN30F_TICK_VALUE = 10_000.0
VN30F_PRICE_LIMIT_PCT = 7.0

VN30F_CAPABILITIES = ExecutionCapabilities(
    supports_short=True,
    supports_hedging=False,
    supports_margin=True,
    supports_modify_sl_tp=True,
    supports_partial_close=True,
    supports_limit_orders=True,
    supports_stop_orders=True,
    supports_user_stream_ws=True,
    supports_paper_testnet=True,
    market_hours="HNX_VN30F",
)

_STATUS_MAP: dict[str, OrderStatus] = {
    "PENDING": "PENDING",
    "SENDING": "PENDING",
    "NEW": "OPEN",
    "OPEN": "OPEN",
    "ACCEPTED": "OPEN",
    "PARTIAL": "PARTIAL",
    "PARTIALLY_FILLED": "PARTIAL",
    "FILLED": "FILLED",
    "MATCHED": "FILLED",
    "CANCELLED": "CANCELLED",
    "CANCELED": "CANCELLED",
    "REJECTED": "REJECTED",
    "EXPIRED": "REJECTED",
}


def strip_vn30f_symbol(symbol: str) -> str:
    """Strip optional canonical ``provider:market:`` prefix to obtain bare VN30F symbol/alias."""
    raw = str(symbol or "").strip()
    if not raw:
        raise InvalidQuantityError("Symbol must be non-empty.")
    parts = raw.split(":")
    if len(parts) == 3:
        return parts[2].strip().upper()
    if len(parts) == 2:
        return parts[1].strip().upper()
    return raw.upper()


def canonical_vn30f_instrument_id(symbol: str, *, provider: str = "dnse") -> str:
    """Return canonical ``{provider}:vn_derivatives:{SYMBOL}`` identifier."""
    bare = strip_vn30f_symbol(symbol)
    prov = str(provider or "dnse").strip().lower()
    return f"{prov}:vn_derivatives:{bare}"


def _default_transport(
    method: str,
    url: str,
    headers: dict[str, str],
    body: str | None,
    timeout: float,
) -> tuple[int, dict[str, str], str]:
    data = body.encode("utf-8") if body is not None else None
    request = urllib.request.Request(
        url, data=data, method=method.upper(), headers=headers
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
    for k, v in headers.items():
        if k.lower() == target:
            return v
    return None


def _parse_retry_after(headers: dict[str, str], default: float = 1.0) -> float:
    raw = _header_get(headers, "Retry-After")
    if raw is not None:
        try:
            return max(0.1, float(raw))
        except ValueError:
            pass
    return default


def _first_float(mapping: dict[str, Any], keys: tuple[str, ...], default: float = 0.0) -> float:
    for key in keys:
        val = mapping.get(key)
        if val is not None and val != "":
            try:
                return float(val)
            except (TypeError, ValueError):
                continue
    return float(default)


def _map_status(raw_status: Any) -> OrderStatus:
    return _STATUS_MAP.get(str(raw_status or "").strip().upper(), "OPEN")


def _map_order_type(raw_type: Any) -> OrderType:
    upper = str(raw_type or "LO").strip().upper()
    if upper in ("LIMIT", "LO"):
        return "LIMIT"
    if upper in ("STOP", "STOP_LIMIT", "SL", "STL"):
        return "STOP"
    return "MARKET"


def map_vn30f_error(
    status_code: int,
    body: str,
    headers: dict[str, str] | None = None,
    *,
    redact: Callable[[str], str] | None = None,
) -> CanonicalBrokerError:
    """Translate DNSE/SSI derivatives HTTP error payload into a canonical SDK error."""
    headers = headers or {}
    message = ""
    raw_code: Any = None
    try:
        parsed = json.loads(body) if body else {}
        if isinstance(parsed, dict):
            raw_code = parsed.get("code") or parsed.get("errorCode") or parsed.get("status")
            message = str(
                parsed.get("message")
                or parsed.get("msg")
                or parsed.get("error")
                or parsed.get("detail")
                or ""
            )
    except (ValueError, TypeError):
        message = str(body or "").strip()

    if not message:
        message = f"VN30F derivatives request failed with HTTP {status_code}"
    if redact is not None:
        message = redact(message)

    extra: dict[str, Any] = {"httpStatus": status_code}
    if raw_code is not None:
        extra["brokerCode"] = raw_code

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
        if any(tok in lower for tok in ("margin", "buying power", "insufficient", "collateral")):
            return InsufficientMarginError(message, extra=extra)
        return AuthExpiredError(message, extra=extra)
    if status_code == 404:
        return OrderNotFoundError(message, extra=extra)
    if status_code in (400, 422):
        if any(tok in lower for tok in ("market closed", "outside trading", "session", "lunch", "ato", "atc")):
            return MarketClosedError(message, extra=extra)
        if any(tok in lower for tok in ("margin", "buying power", "insufficient", "collateral", "no money")):
            return InsufficientMarginError(message, extra=extra)
        if any(tok in lower for tok in ("stop", "too close", "sl")):
            return StopsTooCloseError(message, extra=extra)
        if any(tok in lower for tok in ("ceiling", "floor", "price limit", "lot", "tick", "quantity", "volume")):
            return InvalidQuantityError(message, extra=extra)
        return InvalidQuantityError(message, extra=extra)
    if status_code >= 500:
        return BrokerUnavailableError(message, extra=extra)

    return CanonicalBrokerError(
        message,
        code="VN30F_BROKER_ERROR",
        status_code=status_code if 400 <= status_code < 600 else 502,
        extra=extra,
    )


class Vn30fDerivativesConnector:
    """BrokerConnector for HNX VN30F Index Futures via DNSE LightSpeed or SSI FastConnect."""

    def __init__(
        self,
        *,
        provider_id: str = "vn30f-dnse",
        account_id: str = "default",
        label: str | None = None,
        auth_mode: Vn30fAuthMode = "dnse_lightspeed",
        api_key: str = "",
        api_secret: str = "",
        access_token: str = "",
        trading_token: str = "",
        base_url: str | None = None,
        trade_mode: TradeMode = "REAL",
        timeout: float = 10.0,
        transport: HttpTransport | None = None,
        clock: Callable[[], float] | None = None,
        now_fn: Callable[[], datetime] | None = None,
        contract_master: ContractMaster | None = None,
        exchange_calendar: ExchangeCalendar | None = None,
        enforce_session_hours: bool = True,
        block_auction_sessions: bool = False,
        reference_prices: dict[str, float] | None = None,
        rate_limiter: WeightAwareRateLimiter | None = None,
        circuit_breaker: ProviderCircuitBreaker | None = None,
    ) -> None:
        self.provider_id = str(provider_id or "vn30f-dnse")
        self.account_id = str(account_id or "default")
        self._auth_mode: Vn30fAuthMode = auth_mode
        self._api_key = str(api_key or "")
        self._api_secret = str(api_secret or "")
        self._access_token = str(access_token or "")
        self._trading_token = str(trading_token or "")
        self._is_ssi = auth_mode in ("ssi_fastconnect", "bearer")
        self._base_url = (
            str(base_url).rstrip("/")
            if base_url
            else (VN_SSI_BASE_URL if self._is_ssi else VN_DNSE_LIGHTSPEED_URL)
        )
        self.trade_mode: TradeMode = trade_mode
        self.label = label or (
            "SSI FastConnect VN30F" if self._is_ssi else "DNSE LightSpeed VN30F"
        )
        self._timeout = max(1.0, float(timeout))
        self._transport: HttpTransport = transport or _default_transport
        self._clock: Callable[[], float] = clock or _time.time
        self._now_fn: Callable[[], datetime] = now_fn or (
            lambda: datetime.fromtimestamp(self._clock(), tz=timezone.utc)
        )
        self.contract_master = contract_master or ContractMaster()
        self.exchange_calendar = exchange_calendar or ExchangeCalendar()
        self.enforce_session_hours = bool(enforce_session_hours)
        self.block_auction_sessions = bool(block_auction_sessions)

        self._lock = threading.RLock()
        self._connected = False
        self._reference_prices: dict[str, float] = {}
        for k, v in (reference_prices or {}).items():
            if float(v) > 0.0:
                bare = strip_vn30f_symbol(k)
                resolved = bare if bare == "VN30F" else self.resolve_symbol(bare)
                self._reference_prices[resolved] = float(v)
        self._order_symbols: dict[str, str] = {}
        self.rate_limiter = rate_limiter or WeightAwareRateLimiter(
            self.provider_id, weight_limit_per_min=600
        )
        self.circuit_breaker = circuit_breaker or ProviderCircuitBreaker(self.provider_id)

    def __repr__(self) -> str:
        return (
            f"Vn30fDerivativesConnector(provider_id={self.provider_id!r}, "
            f"account_id={self.account_id!r}, auth_mode={self._auth_mode!r}, "
            f"trade_mode={self.trade_mode!r}, base_url={self._base_url!r})"
        )

    def capabilities(self) -> ExecutionCapabilities:
        return VN30F_CAPABILITIES

    def set_reference_price(self, symbol: str, ref_price: float) -> None:
        """Register daily settlement reference price used by the ±7% price-limit guard."""
        if not math.isfinite(ref_price) or ref_price <= 0.0:
            raise ValueError(f"Reference price must be finite and positive, got {ref_price!r}")
        resolved = self.resolve_symbol(symbol)
        with self._lock:
            self._reference_prices[resolved] = float(ref_price)

    def get_reference_price(self, symbol: str) -> float | None:
        resolved = self.resolve_symbol(symbol)
        with self._lock:
            if resolved in self._reference_prices:
                return self._reference_prices[resolved]
            return self._reference_prices.get("VN30F")

    def resolve_symbol(self, symbol: str) -> str:
        """Resolve canonical IDs or dynamic aliases (e.g. ``VN30F1!``) to dated HNX contract."""
        bare = strip_vn30f_symbol(symbol)
        if bare == "VN30F":
            bare = "VN30F1!"
        try:
            resolved = self.contract_master.resolve(bare, as_of=self._now_fn())
            return resolved.symbol
        except (ValueError, KeyError):
            return bare

    def check_session(self, dt: datetime | None = None) -> SessionStatus:
        """Return current HNX VN30F session status (ATO, continuous, lunch, ATC, closed)."""
        moment = dt if dt is not None else self._now_fn()
        return self.exchange_calendar.session_status("HNX", moment)

    def _validate_session_for_order(self, order_type: OrderType) -> SessionStatus:
        status = self.check_session()
        if not self.enforce_session_hours:
            return status
        if not status.is_open:
            raise MarketClosedError(
                f"HNX VN30F market is not open for orders (session={status.state}, local={status.local_time}).",
                extra={"exchange": "HNX", "sessionState": status.state},
            )
        if status.state in ("ATO", "ATC"):
            if self.block_auction_sessions:
                raise MarketClosedError(
                    f"HNX VN30F {status.state} auction session blocked by connector policy.",
                    extra={"exchange": "HNX", "sessionState": status.state},
                )
            if order_type == "STOP":
                raise MarketClosedError(
                    f"HNX VN30F does not accept STOP orders during {status.state} auction session.",
                    extra={"exchange": "HNX", "sessionState": status.state},
                )
        return status

    def _validate_price_band(self, symbol: str, price: float | None) -> None:
        if price is None:
            return
        ref_price = self.get_reference_price(symbol)
        if ref_price is None:
            return
        res = validate_price_limit(
            ref_price,
            float(price),
            limit_pct=VN30F_PRICE_LIMIT_PCT,
            tick_size=VN30F_TICK_SIZE,
        )
        if not res.is_valid:
            raise InvalidQuantityError(
                f"VN30F ±7% price-limit guard rejected {symbol}: {res.reason}",
                code="PRICE_LIMIT_EXCEEDED",
                status_code=422,
                extra={
                    "symbol": symbol,
                    "refPrice": res.ref_price,
                    "price": res.price,
                    "floor": res.floor,
                    "ceiling": res.ceiling,
                    "limitPct": res.limit_pct,
                },
            )

    def _redact(self, text: str) -> str:
        out = str(text)
        for secret in (
            self._api_secret,
            self._api_key,
            self._access_token,
            self._trading_token,
        ):
            if secret:
                out = out.replace(secret, "[REDACTED]")
        return out

    def _auth_headers(self, method: str, path: str, *, has_body: bool = False) -> dict[str, str]:
        if self._is_ssi:
            if not self._access_token:
                raise AuthExpiredError("SSI FastConnect access_token is not configured.")
            headers = {
                "Authorization": f"Bearer {self._access_token}",
                "Accept": "application/json",
            }
            if self._trading_token:
                headers["X-Trading-Token"] = self._trading_token
            if has_body:
                headers["Content-Type"] = "application/json"
            return headers

        if not self._api_key or not self._api_secret:
            raise AuthExpiredError("DNSE LightSpeed API credentials are not configured.")
        headers = build_dnse_lightspeed_headers(
            method,
            path,
            self._api_key,
            self._api_secret,
            timestamp=self._clock(),
            use_nonce=True,
        )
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
    ) -> Any:
        self.circuit_breaker.before_call()
        self.rate_limiter.acquire(1)

        query_path = path
        if params:
            clean = [(str(k), str(v)) for k, v in params.items() if v is not None]
            if clean:
                query_path = f"{path}?{urllib.parse.urlencode(clean)}"

        headers = self._auth_headers(method, query_path, has_body=json_body is not None)
        url = f"{self._base_url}{query_path}"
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
                f"VN30F transport error during {method.upper()} {path}: {type(exc).__name__}"
            )
            if is_order_submission:
                raise OrderUnknownError(msg) from exc
            raise BrokerUnavailableError(msg) from exc

        if not (200 <= status_code < 300):
            err = map_vn30f_error(status_code, resp_body, resp_headers, redact=self._redact)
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
            msg = self._redact(f"Invalid JSON response from VN30F {path}")
            if is_order_submission:
                raise OrderUnknownError(msg) from exc
            raise BrokerUnavailableError(msg) from exc

    def _balance_path(self) -> tuple[str, dict[str, Any] | None]:
        if self._is_ssi:
            return "/api/v2/Trading/derivAccountBalance", {"account": self.account_id}
        return f"/derivatives-service/v2/accounts/{urllib.parse.quote(self.account_id)}/balance", None

    def _positions_path(self) -> tuple[str, dict[str, Any] | None]:
        if self._is_ssi:
            return "/api/v2/Trading/derivPosition", {"account": self.account_id}
        return "/derivatives-service/v2/positions", {"accountNo": self.account_id}

    def _orders_path(self) -> tuple[str, dict[str, Any] | None]:
        if self._is_ssi:
            return "/api/v2/Trading/orderBook", {"account": self.account_id}
        return "/derivatives-service/v2/orders", {"accountNo": self.account_id}

    def connect(self) -> None:
        path, params = self._balance_path()
        self._request("GET", path, params=params)
        with self._lock:
            self._connected = True

    def disconnect(self) -> None:
        with self._lock:
            self._connected = False

    def health(self) -> dict[str, Any]:
        sess = self.check_session()
        return {
            "ok": self._connected,
            "status": "connected" if self._connected else "disconnected",
            "providerId": self.provider_id,
            "accountId": self.account_id,
            "authMode": self._auth_mode,
            "tradeMode": self.trade_mode,
            "sessionState": sess.state,
            "circuitBreaker": self.circuit_breaker.snapshot(),
            "rateLimiter": self.rate_limiter.snapshot(),
        }

    def get_account_snapshot(self) -> AccountSnapshot:
        path, params = self._balance_path()
        raw = self._request("GET", path, params=params)
        data = raw.get("data") if isinstance(raw, dict) and isinstance(raw.get("data"), dict) else (raw if isinstance(raw, dict) else {})
        now_ms = int(self._clock() * 1000)

        balance = _first_float(data, ("cashBalance", "accountBalance", "balance", "cash", "totalCash"), 0.0)
        equity = _first_float(data, ("netAssetValue", "nav", "equity", "accountEquity"), balance)
        margin = _first_float(data, ("initialMargin", "marginUsed", "usedMargin", "margin"), 0.0)
        free_margin = _first_float(
            data,
            ("availableCash", "buyingPower", "purchasingPower", "freeMargin", "withdrawable"),
            max(0.0, equity - margin),
        )
        unrealized = _first_float(data, ("unrealizedPnl", "floatingPl", "openPnl", "vm"), equity - balance)
        leverage = int(max(1.0, _first_float(data, ("leverage",), 5.0)))
        return AccountSnapshot(
            provider_id=self.provider_id,
            account_id=self.account_id,
            trade_mode=self.trade_mode,
            currency="VND",
            balance=balance,
            equity=equity,
            margin=margin,
            free_margin=free_margin,
            unrealized_pnl=unrealized,
            leverage=leverage,
            trading_allowed=not bool(data.get("tradingBlocked", False)),
            as_of_ms=now_ms,
        )

    def get_positions(self) -> list[CanonicalPosition]:
        path, params = self._positions_path()
        raw = self._request("GET", path, params=params)
        rows: list[Any]
        if isinstance(raw, list):
            rows = raw
        elif isinstance(raw, dict):
            inner = raw.get("data")
            if isinstance(inner, list):
                rows = inner
            elif isinstance(inner, dict):
                rows = inner.get("positions") or inner.get("openPosition") or inner.get("items") or []
            else:
                rows = raw.get("positions") or raw.get("openPosition") or raw.get("items") or []
        else:
            rows = []

        out: list[CanonicalPosition] = []
        for row in rows:
            if not isinstance(row, dict):
                continue
            long_qty = _first_float(row, ("longQty", "longQuantity"), 0.0)
            short_qty = _first_float(row, ("shortQty", "shortQuantity"), 0.0)
            net_qty = _first_float(row, ("netQty", "net", "quantity", "qty"), long_qty - short_qty)
            if abs(net_qty) <= 1e-12:
                continue
            sym = self.resolve_symbol(str(row.get("symbol") or row.get("instrumentID") or "VN30F1!"))
            side_raw = str(row.get("side") or "").strip().upper()
            side: PositionSide = "SHORT" if (side_raw == "SHORT" or net_qty < 0) else "LONG"
            qty = abs(net_qty)
            entry_px = _first_float(row, ("avgPrice", "entryPrice", "openPrice", "averagePrice"), 0.0)
            cur_px = _first_float(row, ("marketPrice", "currentPrice", "lastPrice"), entry_px)
            multiplier = _first_float(row, ("contractMultiplier", "multiplier"), VN30F_CONTRACT_MULTIPLIER)
            direction = 1.0 if side == "LONG" else -1.0
            calc_pnl = (cur_px - entry_px) * qty * multiplier * direction
            unrealized = (
                float(row["unrealizedPnl"])
                if row.get("unrealizedPnl") is not None
                else (
                    float(row["floatingPl"])
                    if row.get("floatingPl") is not None
                    else calc_pnl
                )
            )
            canonical_id = canonical_vn30f_instrument_id(sym, provider=self.provider_id)
            out.append(
                CanonicalPosition(
                    position_id=str(row.get("positionId") or canonical_id),
                    symbol=sym,
                    side=side,
                    quantity=qty,
                    entry_price=entry_px,
                    current_price=cur_px,
                    stop_loss=float(row["stopLoss"]) if row.get("stopLoss") is not None else None,
                    take_profit=float(row["takeProfit"]) if row.get("takeProfit") is not None else None,
                    unrealized_pnl=unrealized,
                    extra={
                        "asset_class": "index_futures",
                        "assetClass": "index_futures",
                        "canonicalId": canonical_id,
                        "exchange": "HNX",
                        "currency": "VND",
                        "contractMultiplier": multiplier,
                    },
                )
            )
        return out

    def _to_canonical_order(self, row: dict[str, Any]) -> CanonicalOrder:
        oid = str(row.get("id") or row.get("orderId") or row.get("orderID") or "")
        cid = row.get("clientOrderId") or row.get("requestID") or row.get("client_order_id")
        sym = self.resolve_symbol(str(row.get("symbol") or row.get("instrumentID") or "VN30F1!"))
        if oid:
            self._order_symbols[oid] = sym
        if cid:
            self._order_symbols[str(cid)] = sym
        raw_side = str(row.get("side") or row.get("buySell") or "BUY").strip().upper()
        side = "SELL" if raw_side in ("S", "SELL", "NS", "SHORT") else "BUY"
        qty = _first_float(row, ("quantity", "qty", "orderQty"), 0.0)
        filled = _first_float(row, ("filledQuantity", "matchedQty", "filledQty"), 0.0)
        px = row.get("price") or row.get("limitPrice")
        sl = row.get("stopLoss") or row.get("stopPrice")
        tp = row.get("takeProfit")
        now_ms = int(self._clock() * 1000)
        return CanonicalOrder(
            order_id=oid,
            client_order_id=str(cid) if cid else None,
            symbol=sym,
            side=side,  # type: ignore[arg-type]
            order_type=_map_order_type(row.get("orderType") or row.get("type")),
            quantity=qty,
            filled_quantity=filled,
            price=float(px) if px is not None else None,
            stop_loss=float(sl) if sl is not None else None,
            take_profit=float(tp) if tp is not None else None,
            status=_map_status(row.get("status") or row.get("orderStatus")),
            created_at_ms=int(row.get("createdAtMs") or now_ms),
            updated_at_ms=int(row.get("updatedAtMs") or now_ms),
        )

    def get_open_orders(self) -> list[CanonicalOrder]:
        path, params = self._orders_path()
        raw = self._request("GET", path, params=params)
        if isinstance(raw, list):
            rows = raw
        elif isinstance(raw, dict):
            inner = raw.get("data")
            if isinstance(inner, list):
                rows = inner
            elif isinstance(inner, dict):
                rows = inner.get("orders") or inner.get("items") or []
            else:
                rows = raw.get("orders") or raw.get("items") or []
        else:
            rows = []
        orders = [self._to_canonical_order(r) for r in rows if isinstance(r, dict)]
        return [o for o in orders if o.status in ("PENDING", "OPEN", "PARTIAL")]

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        resolved = self.resolve_symbol(symbol)
        ref = self.get_reference_price(resolved)
        low: float | None = None
        high: float | None = None
        if ref is not None:
            low, high = compute_price_limits(
                ref, limit_pct=VN30F_PRICE_LIMIT_PCT, tick_size=VN30F_TICK_SIZE
            )
        return SymbolSpec(
            symbol=resolved,
            min_qty=1.0,
            qty_step=1.0,
            max_qty=500.0,
            tick_size=VN30F_TICK_SIZE,
            contract_size=VN30F_CONTRACT_MULTIPLIER,
            stops_level=0.5,
            quote_currency="VND",
            price_band_low=low,
            price_band_high=high,
        )

    def to_instrument_spec(self, symbol: str) -> InstrumentSpec:
        resolved = self.resolve_symbol(symbol)
        rc = self.contract_master.resolve(resolved, as_of=self._now_fn())
        base = rc.spec
        return InstrumentSpec(
            instrument_id=InstrumentId(self.provider_id, "vn_derivatives", resolved),
            raw_symbol=resolved,
            underlying="VN30",
            tick_size=base.tick_size,
            min_lot=base.min_lot,
            lot_step=base.lot_step,
            contract_size=VN30F_CONTRACT_MULTIPLIER,
            quote_currency="VND",
            market_hours="HNX_VN30F",
            asset_class="index_futures",
            contract_multiplier=VN30F_CONTRACT_MULTIPLIER,
            tick_value=VN30F_TICK_VALUE,
            quote_unit="VND/pt",
            expiry_date=base.expiry_date,
            first_notice_date=base.first_notice_date,
            settlement_type="cash",
            initial_margin=base.initial_margin,
            maintenance_margin=base.maintenance_margin,
            price_limit_pct=VN30F_PRICE_LIMIT_PCT,
        )

    def _receipt_from_payload(
        self,
        raw: Any,
        *,
        fallback_client_order_id: str = "",
        fallback_broker_order_id: str = "",
        latency_ms: int = 0,
    ) -> ExecutionReceipt:
        data = (
            raw.get("data")
            if isinstance(raw, dict) and isinstance(raw.get("data"), dict)
            else (raw if isinstance(raw, dict) else {})
        )
        oid = str(data.get("id") or data.get("orderId") or data.get("orderID") or fallback_broker_order_id)
        cid = str(
            data.get("clientOrderId")
            or data.get("requestID")
            or data.get("client_order_id")
            or fallback_client_order_id
        )
        sym = str(data.get("symbol") or data.get("instrumentID") or "")
        if oid and sym:
            self._order_symbols[oid] = self.resolve_symbol(sym)
        if cid and sym:
            self._order_symbols[cid] = self.resolve_symbol(sym)

        filled = _first_float(data, ("filledQuantity", "matchedQty", "filledQty"), 0.0)
        avg_px = _first_float(
            data, ("avgFillPrice", "matchedPrice", "avgPrice", "price", "limitPrice"), 0.0
        )
        return ExecutionReceipt(
            client_order_id=cid,
            broker_order_id=oid,
            status=_map_status(data.get("status") or data.get("orderStatus")),
            filled_qty=filled,
            avg_fill_price=avg_px,
            commission=_first_float(data, ("commission", "fee"), 0.0),
            retcode=0,
            message=str(data.get("message") or data.get("status") or ""),
            latency_ms=latency_ms,
            raw=data if isinstance(data, dict) else None,
        )

    def place_order(self, req: OrderRequest) -> ExecutionReceipt:
        if not math.isfinite(req.quantity) or req.quantity <= 0.0:
            raise InvalidQuantityError("Order quantity must be positive.")
        if abs(req.quantity - round(req.quantity)) > 1e-9:
            raise InvalidQuantityError("VN30F contract quantity must be an integer lot.")

        sym = self.resolve_symbol(req.symbol)
        session = self._validate_session_for_order(req.order_type)
        self._validate_price_band(sym, req.price)

        if req.order_type == "LIMIT" and req.price is None:
            raise InvalidQuantityError("LIMIT order requires a price.")
        if req.order_type == "STOP" and req.price is None:
            raise InvalidQuantityError("STOP order requires a trigger price.")

        if req.order_type == "MARKET":
            vn_order_type = session.state if session.state in ("ATO", "ATC") else "MTL"
        elif req.order_type == "LIMIT":
            vn_order_type = "LO"
        else:
            vn_order_type = "STOP"

        if self._is_ssi:
            path = "/api/v2/Trading/derNewOrder"
            payload: dict[str, Any] = {
                "account": self.account_id,
                "requestID": req.client_order_id,
                "instrumentID": sym,
                "buySell": "B" if req.side == "BUY" else "S",
                "orderType": vn_order_type,
                "quantity": int(round(req.quantity)),
                "price": float(req.price or 0.0),
                "reduceOnly": bool(req.reduce_only),
            }
        else:
            path = "/derivatives-service/v2/orders"
            payload = {
                "accountNo": self.account_id,
                "clientOrderId": req.client_order_id,
                "symbol": sym,
                "side": "NB" if req.side == "BUY" else "NS",
                "orderType": vn_order_type,
                "quantity": int(round(req.quantity)),
                "price": float(req.price) if req.price is not None else None,
                "reduceOnly": bool(req.reduce_only),
            }
        if req.stop_loss is not None:
            payload["stopLoss"] = float(req.stop_loss)
        if req.take_profit is not None:
            payload["takeProfit"] = float(req.take_profit)

        self._order_symbols[req.client_order_id] = sym
        started = self._clock()
        data = self._request("POST", path, json_body=payload, is_order_submission=True)
        latency_ms = max(0, int((self._clock() - started) * 1000))
        return self._receipt_from_payload(
            data,
            fallback_client_order_id=req.client_order_id,
            latency_ms=latency_ms,
        )

    def modify_order(self, order_id: str, mod: OrderModifyRequest) -> ExecutionReceipt:
        sym = self._order_symbols.get(str(order_id), "VN30F1!")
        if mod.has_field("price") and mod.price is not None:
            self._validate_price_band(sym, mod.price)

        payload: dict[str, Any] = {"accountNo": self.account_id, "orderId": str(order_id)}
        if mod.has_field("price") and mod.price is not None:
            payload["price"] = float(mod.price)
        if mod.has_field("stop_loss") and mod.stop_loss is not None:
            payload["stopLoss"] = float(mod.stop_loss)
        if mod.has_field("take_profit") and mod.take_profit is not None:
            payload["takeProfit"] = float(mod.take_profit)

        started = self._clock()
        if self._is_ssi:
            data = self._request("PUT", "/api/v2/Trading/derModifyOrder", json_body=payload)
        else:
            data = self._request(
                "PUT",
                f"/derivatives-service/v2/orders/{urllib.parse.quote(str(order_id))}",
                json_body=payload,
            )
        latency_ms = max(0, int((self._clock() - started) * 1000))
        return self._receipt_from_payload(
            data, fallback_broker_order_id=str(order_id), latency_ms=latency_ms
        )

    def cancel_order(self, order_id: str) -> ExecutionReceipt:
        started = self._clock()
        if self._is_ssi:
            data = self._request(
                "POST",
                "/api/v2/Trading/derCancelOrder",
                json_body={"account": self.account_id, "orderID": str(order_id)},
            )
        else:
            data = self._request(
                "DELETE",
                f"/derivatives-service/v2/orders/{urllib.parse.quote(str(order_id))}",
                params={"accountNo": self.account_id},
            )
        latency_ms = max(0, int((self._clock() - started) * 1000))
        receipt = self._receipt_from_payload(
            data, fallback_broker_order_id=str(order_id), latency_ms=latency_ms
        )
        return ExecutionReceipt(
            client_order_id=receipt.client_order_id,
            broker_order_id=receipt.broker_order_id or str(order_id),
            status="CANCELLED",
            filled_qty=receipt.filled_qty,
            avg_fill_price=receipt.avg_fill_price,
            commission=receipt.commission,
            retcode=0,
            message="cancelled",
            latency_ms=latency_ms,
            raw=receipt.raw,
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
                or p.symbol == strip_vn30f_symbol(position_id)
                or p.symbol == self.resolve_symbol(position_id)
            ),
            None,
        )
        if target is None:
            raise OrderNotFoundError(f"VN30F position '{position_id}' not found.")

        close_qty = target.quantity if quantity is None else float(quantity)
        if not math.isfinite(close_qty) or close_qty <= 0.0:
            raise InvalidQuantityError("Close quantity must be positive.")
        close_qty = min(close_qty, target.quantity)
        close_side = "SELL" if target.side == "LONG" else "BUY"
        cid = f"close-{target.symbol}-{int(self._clock() * 1000)}"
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
            if self._is_ssi:
                raw = self._request(
                    "GET",
                    "/api/v2/Trading/orderHistory",
                    params={"account": self.account_id, "requestID": cid},
                )
            else:
                raw = self._request(
                    "GET",
                    "/derivatives-service/v2/orders",
                    params={"accountNo": self.account_id, "clientOrderId": cid},
                )
        except OrderNotFoundError:
            return None

        if isinstance(raw, list):
            rows = raw
        elif isinstance(raw, dict):
            inner = raw.get("data")
            if isinstance(inner, list):
                rows = inner
            elif isinstance(inner, dict) and (inner.get("id") or inner.get("orderId") or inner.get("orderID")):
                rows = [inner]
            elif raw.get("id") or raw.get("orderId") or raw.get("orderID"):
                rows = [raw]
            else:
                rows = raw.get("orders") or raw.get("items") or []
        else:
            rows = []

        for row in rows:
            if not isinstance(row, dict):
                continue
            row_cid = str(
                row.get("clientOrderId") or row.get("requestID") or row.get("client_order_id") or ""
            )
            if row_cid == cid:
                return self._receipt_from_payload(row, fallback_client_order_id=cid)
        return None


__all__ = [
    "VN30F_CAPABILITIES",
    "VN30F_CONTRACT_MULTIPLIER",
    "VN30F_PRICE_LIMIT_PCT",
    "VN30F_TICK_SIZE",
    "VN30F_TICK_VALUE",
    "Vn30fDerivativesConnector",
    "canonical_vn30f_instrument_id",
    "map_vn30f_error",
    "strip_vn30f_symbol",
]
