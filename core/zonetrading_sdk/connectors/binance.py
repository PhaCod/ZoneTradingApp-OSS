"""Self-built Binance Spot & Futures connector (zero third-party SDK/ccxt)."""

from __future__ import annotations

import hashlib
import hmac
import json
import socket
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from typing import Any, Literal

from zonetrading_sdk.capabilities import (
    BINANCE_FUTURES_CAPABILITIES,
    ExecutionCapabilities,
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
)
from zonetrading_sdk.models import (
    AccountSnapshot,
    CanonicalOrder,
    CanonicalPosition,
    ExecutionReceipt,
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
    [str, str, dict[str, str], float], tuple[int, dict[str, str], str]
]

BINANCE_FUTURES_LIVE_URL = "https://fapi.binance.com"
BINANCE_FUTURES_TESTNET_URL = "https://testnet.binancefuture.com"
BINANCE_SPOT_LIVE_URL = "https://api.binance.com"
BINANCE_SPOT_TESTNET_URL = "https://testnet.binance.vision"

BINANCE_SPOT_CAPABILITIES = ExecutionCapabilities(
    supports_short=False,
    supports_hedging=False,
    supports_margin=False,
    supports_modify_sl_tp=False,
    supports_partial_close=True,
    supports_limit_orders=True,
    supports_stop_orders=True,
    supports_user_stream_ws=True,
    supports_paper_testnet=True,
    market_hours="24/7",
)

_STATUS_MAP: dict[str, OrderStatus] = {
    "NEW": "OPEN",
    "PARTIALLY_FILLED": "PARTIAL",
    "FILLED": "FILLED",
    "CANCELED": "CANCELLED",
    "CANCELLED": "CANCELLED",
    "PENDING_CANCEL": "OPEN",
    "REJECTED": "REJECTED",
    "EXPIRED": "REJECTED",
    "EXPIRED_IN_MATCH": "REJECTED",
}


def sign_binance_query(query: str, api_secret: str) -> str:
    """Compute Binance HMAC-SHA256 hex signature for a query string."""

    return hmac.new(
        api_secret.encode("utf-8"),
        query.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def _default_transport(
    method: str,
    url: str,
    headers: dict[str, str],
    timeout: float,
) -> tuple[int, dict[str, str], str]:
    request = urllib.request.Request(url, method=method.upper(), headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            status = int(response.getcode() or 200)
            resp_headers = {k: v for k, v in response.headers.items()}
            body = response.read().decode("utf-8", errors="replace")
            return status, resp_headers, body
    except urllib.error.HTTPError as exc:
        resp_headers = {k: v for k, v in exc.headers.items()} if exc.headers else {}
        body = exc.read().decode("utf-8", errors="replace") if exc.fp else str(exc)
        return int(exc.code), resp_headers, body


def _header_get(headers: dict[str, str], name: str) -> str | None:
    target = name.lower()
    for key, value in headers.items():
        if key.lower() == target:
            return value
    return None


def _parse_retry_after(headers: dict[str, str], default: float = 1.0) -> float:
    raw = _header_get(headers, "Retry-After")
    if raw is None:
        return default
    try:
        return max(0.1, float(raw))
    except ValueError:
        return default


def _map_status(raw_status: Any) -> OrderStatus:
    return _STATUS_MAP.get(str(raw_status or "").upper(), "PENDING")


def _map_order_type(raw_type: Any) -> OrderType:
    upper = str(raw_type or "MARKET").upper()
    if upper == "LIMIT":
        return "LIMIT"
    if "STOP" in upper:
        return "STOP"
    return "MARKET"


def _format_number(value: float) -> str:
    formatted = f"{value:.10f}".rstrip("0").rstrip(".")
    return formatted if formatted else "0"


def map_binance_error(
    status_code: int,
    body: str,
    headers: dict[str, str] | None = None,
    *,
    redact: Callable[[str], str] | None = None,
) -> CanonicalBrokerError:
    """Translate a Binance HTTP/JSON error response into a canonical SDK error."""

    headers = headers or {}
    bcode: int | None = None
    message = ""
    try:
        parsed = json.loads(body) if body else {}
        if isinstance(parsed, dict):
            if parsed.get("code") is not None:
                bcode = int(parsed["code"])
            message = str(parsed.get("msg") or parsed.get("message") or "")
    except (ValueError, TypeError):
        message = body.strip()

    if not message:
        message = f"Binance request failed with HTTP {status_code}"
    if redact is not None:
        message = redact(message)

    extra: dict[str, Any] = {"httpStatus": status_code}
    if bcode is not None:
        extra["binanceCode"] = bcode

    if bcode == -2019:
        return InsufficientMarginError(message, extra=extra)
    if bcode in (-1013, -1111, -4003):
        return InvalidQuantityError(message, extra=extra)
    if bcode == -1003 or status_code == 429:
        return RateLimitedError(
            message,
            retry_after=_parse_retry_after(headers, default=1.0),
            extra=extra,
        )
    if bcode in (-2015, -2014) or status_code in (401, 403):
        return AuthExpiredError(message, extra=extra)
    if bcode in (-2011, -2013):
        return OrderNotFoundError(message, extra=extra)

    return CanonicalBrokerError(
        message,
        code="BINANCE_ERROR",
        status_code=status_code if 400 <= status_code < 600 else 502,
        extra=extra,
    )


class BinanceConnector:
    """Self-built Binance Futures & Spot connector using stdlib HMAC-SHA256."""

    def __init__(
        self,
        *,
        api_key: str,
        api_secret: str,
        account_id: str = "default",
        label: str | None = None,
        market: Literal["futures", "spot"] = "futures",
        testnet: bool = True,
        hedge_mode: bool = False,
        recv_window: int = 5000,
        timeout: float = 10.0,
        transport: HttpTransport | None = None,
        clock: Callable[[], float] | None = None,
    ) -> None:
        if market not in ("futures", "spot"):
            raise ValueError(f"Unsupported Binance market: {market!r}")
        self._api_key = str(api_key or "")
        self._api_secret = str(api_secret or "")
        self._market: Literal["futures", "spot"] = market
        self._testnet = bool(testnet)
        self._hedge_mode = bool(hedge_mode)
        self._recv_window = int(recv_window)
        self._timeout = float(timeout)
        self._transport: HttpTransport = transport or _default_transport
        self._clock: Callable[[], float] = clock or time.time

        self.provider_id: str = (
            "binance-futures" if market == "futures" else "binance"
        )
        self.account_id: str = account_id
        self.label: str = label or (
            f"Binance {'Futures' if market == 'futures' else 'Spot'}"
            f"{' Testnet' if testnet else ''}"
        )
        self.trade_mode: TradeMode = "DEMO" if self._testnet else "REAL"
        self._connected: bool = False
        self._time_lock = threading.Lock()
        self._time_offset_ms: int = 0
        self._symbol_specs: dict[str, SymbolSpec] = {}
        self._order_symbols: dict[str, str] = {}

    def __repr__(self) -> str:
        return (
            f"BinanceConnector(provider_id={self.provider_id!r}, "
            f"account_id={self.account_id!r}, market={self._market!r}, "
            f"testnet={self._testnet!r}, trade_mode={self.trade_mode!r})"
        )

    @property
    def base_url(self) -> str:
        if self._market == "futures":
            return (
                BINANCE_FUTURES_TESTNET_URL
                if self._testnet
                else BINANCE_FUTURES_LIVE_URL
            )
        return BINANCE_SPOT_TESTNET_URL if self._testnet else BINANCE_SPOT_LIVE_URL

    @property
    def hedge_mode(self) -> bool:
        return self._hedge_mode

    def capabilities(self) -> ExecutionCapabilities:
        if self._market == "futures":
            return BINANCE_FUTURES_CAPABILITIES
        return BINANCE_SPOT_CAPABILITIES

    def _redact(self, text: str) -> str:
        redacted = text
        if self._api_secret:
            redacted = redacted.replace(self._api_secret, "[REDACTED]")
        if self._api_key:
            redacted = redacted.replace(self._api_key, "[REDACTED]")
        return redacted

    def sync_server_time(self) -> int:
        """Fetch Binance server time and update the local clock offset thread-safely."""

        time_path = "/fapi/v1/time" if self._market == "futures" else "/api/v3/time"
        data = self._execute_request("GET", time_path, signed=False)
        if not isinstance(data, dict) or "serverTime" not in data:
            raise BrokerUnavailableError(
                f"Binance {time_path} response missing serverTime."
            )
        server_time_ms = int(data["serverTime"])
        local_ms = int(self._clock() * 1000)
        offset_ms = server_time_ms - local_ms
        with self._time_lock:
            self._time_offset_ms = offset_ms
        return offset_ms

    def sync_time(self) -> int:
        """Alias for ``sync_server_time`` (Spot /api/v3/time or Futures /fapi/v1/time)."""

        return self.sync_server_time()

    def _signed_request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        is_order_submission: bool = False,
    ) -> Any:
        try:
            return self._execute_request(
                method,
                path,
                params=params,
                signed=True,
                is_order_submission=is_order_submission,
            )
        except CanonicalBrokerError as exc:
            if isinstance(exc, OrderUnknownError) or exc.extra.get("binanceCode") != -1021:
                raise
            self.sync_time()
            return self._execute_request(
                method,
                path,
                params=params,
                signed=True,
                is_order_submission=is_order_submission,
            )

    def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        signed: bool = False,
        is_order_submission: bool = False,
    ) -> Any:
        if signed:
            return self._signed_request(
                method,
                path,
                params=params,
                is_order_submission=is_order_submission,
            )
        return self._execute_request(
            method,
            path,
            params=params,
            signed=False,
            is_order_submission=is_order_submission,
        )

    def _execute_request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        signed: bool = False,
        is_order_submission: bool = False,
    ) -> Any:
        clean_params: list[tuple[str, str]] = []
        if params:
            for key, value in params.items():
                if value is not None:
                    clean_params.append((str(key), str(value)))

        headers: dict[str, str] = {"Accept": "application/json"}
        if signed:
            if not self._api_key or not self._api_secret:
                raise AuthExpiredError("Binance API credentials are not configured.")
            clean_params.append(("recvWindow", str(self._recv_window)))
            with self._time_lock:
                offset_ms = self._time_offset_ms
            ts_ms = int(self._clock() * 1000) + offset_ms
            clean_params.append(("timestamp", str(ts_ms)))
            query = urllib.parse.urlencode(clean_params)
            signature = sign_binance_query(query, self._api_secret)
            full_query = f"{query}&signature={signature}"
            headers["X-MBX-APIKEY"] = self._api_key
        else:
            full_query = urllib.parse.urlencode(clean_params)

        url = f"{self.base_url}{path}"
        if full_query:
            url = f"{url}?{full_query}"

        try:
            status_code, resp_headers, body = self._transport(
                method.upper(), url, headers, self._timeout
            )
        except (
            TimeoutError,
            socket.timeout,
            urllib.error.URLError,
            ConnectionError,
            OSError,
        ) as exc:
            msg = self._redact(
                f"Binance transport error during {method.upper()} {path}: {type(exc).__name__}"
            )
            if is_order_submission:
                raise OrderUnknownError(msg) from exc
            raise BrokerUnavailableError(msg) from exc

        if not (200 <= status_code < 300):
            raise map_binance_error(
                status_code, body, resp_headers, redact=self._redact
            )

        if not body or not body.strip():
            return {}
        try:
            return json.loads(body)
        except ValueError as exc:
            msg = self._redact(f"Invalid JSON response from Binance {path}")
            if is_order_submission:
                raise OrderUnknownError(msg) from exc
            raise BrokerUnavailableError(msg) from exc

    def connect(self) -> None:
        ping_path = "/fapi/v1/ping" if self._market == "futures" else "/api/v3/ping"
        self._request("GET", ping_path, signed=False)
        self._connected = True

    def disconnect(self) -> None:
        self._connected = False

    def health(self) -> dict[str, Any]:
        return {
            "ok": self._connected,
            "status": "connected" if self._connected else "disconnected",
            "providerId": self.provider_id,
            "accountId": self.account_id,
            "tradeMode": self.trade_mode,
            "market": self._market,
            "testnet": self._testnet,
            "baseUrl": self.base_url,
        }

    def get_account_snapshot(self) -> AccountSnapshot:
        now_ms = int(self._clock() * 1000)
        if self._market == "futures":
            data = self._request("GET", "/fapi/v2/account", signed=True)
            balance = float(data.get("totalWalletBalance", 0.0))
            equity = float(data.get("totalMarginBalance", balance))
            margin = float(data.get("totalInitialMargin", 0.0))
            free_margin = float(data.get("availableBalance", equity - margin))
            unrealized = float(data.get("totalUnrealizedProfit", 0.0))
            currency = str(data.get("currency") or "USDT").upper()
            can_trade = bool(data.get("canTrade", True))
            return AccountSnapshot(
                provider_id=self.provider_id,
                account_id=self.account_id,
                trade_mode=self.trade_mode,
                currency=currency,
                balance=balance,
                equity=equity,
                margin=margin,
                free_margin=free_margin,
                unrealized_pnl=unrealized,
                leverage=int(data.get("leverage", 1) or 1),
                trading_allowed=can_trade,
                as_of_ms=int(data.get("updateTime") or now_ms),
            )

        data = self._request("GET", "/api/v3/account", signed=True)
        balances = data.get("balances") or []
        stablecoins = {"USDT", "USDC", "FDUSD", "BUSD", "USD"}
        usdt_free = 0.0
        usdt_locked = 0.0
        non_stable: list[tuple[str, float, float]] = []
        for entry in balances:
            asset = str(entry.get("asset", "")).upper()
            free_qty = float(entry.get("free", 0.0) or 0.0)
            locked_qty = float(entry.get("locked", 0.0) or 0.0)
            if free_qty + locked_qty <= 1e-12:
                continue
            if asset in stablecoins:
                usdt_free += free_qty
                usdt_locked += locked_qty
            else:
                non_stable.append((asset, free_qty, locked_qty))

        prices_usdt, _ = self._fetch_spot_market_prices(
            [asset for asset, _, _ in non_stable]
        )
        coin_equity = 0.0
        for asset, free_qty, locked_qty in non_stable:
            mark = prices_usdt.get(asset, 0.0)
            coin_equity += (free_qty + locked_qty) * mark

        stable_total = usdt_free + usdt_locked
        total_equity = stable_total + coin_equity
        return AccountSnapshot(
            provider_id=self.provider_id,
            account_id=self.account_id,
            trade_mode=self.trade_mode,
            currency="USDT",
            balance=stable_total,
            equity=total_equity,
            margin=usdt_locked,
            free_margin=usdt_free,
            unrealized_pnl=0.0,
            leverage=1,
            trading_allowed=bool(data.get("canTrade", True)),
            as_of_ms=int(data.get("updateTime") or now_ms),
        )

    def _fetch_spot_market_prices(
        self, assets: list[str]
    ) -> tuple[dict[str, float], dict[str, float]]:
        """Fetch Spot mark-to-market prices in USDT and optional 24h pct changes.

        Rules:
        - Stablecoins (USDT/USDC/FDUSD/BUSD/USD) directly resolve to 1.0 (never query USDTUSDT).
        - Unknown/dust/earn/delisted coins safely default to 0.0 without failing the portfolio.
        """
        stablecoins = {"USDT", "USDC", "FDUSD", "BUSD", "USD"}
        prices: dict[str, float] = {}
        change_24h: dict[str, float] = {}
        needed_symbols: dict[str, str] = {}
        for raw in assets:
            asset = str(raw or "").strip().upper()
            if not asset:
                continue
            if asset in stablecoins:
                prices[asset] = 1.0
                change_24h[asset] = 0.0
            else:
                needed_symbols[f"{asset}USDT"] = asset

        if not needed_symbols:
            return prices, change_24h

        # Batch fetch /api/v3/ticker/price (unsigned public endpoint)
        try:
            rows = self._request("GET", "/api/v3/ticker/price", signed=False)
            if isinstance(rows, dict) and "symbol" in rows:
                rows = [rows]
            if isinstance(rows, list):
                for row in rows:
                    sym = str(row.get("symbol", "")).upper()
                    if sym in needed_symbols:
                        try:
                            val = float(row.get("price", 0.0) or 0.0)
                        except (TypeError, ValueError):
                            val = 0.0
                        prices[needed_symbols[sym]] = val if val > 0 else 0.0
        except Exception:
            # Fallback safely: dust/offline pricing never breaks the whole portfolio
            pass

        # Optional 24h change lookup (best-effort)
        try:
            rows_24 = self._request("GET", "/api/v3/ticker/24hr", signed=False)
            if isinstance(rows_24, dict) and "symbol" in rows_24:
                rows_24 = [rows_24]
            if isinstance(rows_24, list):
                for row in rows_24:
                    sym = str(row.get("symbol", "")).upper()
                    if sym in needed_symbols:
                        try:
                            pct = float(row.get("priceChangePercent", 0.0) or 0.0)
                        except (TypeError, ValueError):
                            pct = 0.0
                        change_24h[needed_symbols[sym]] = pct
                        if needed_symbols[sym] not in prices or prices[needed_symbols[sym]] <= 0:
                            try:
                                last_p = float(row.get("lastPrice", 0.0) or 0.0)
                            except (TypeError, ValueError):
                                last_p = 0.0
                            if last_p > 0:
                                prices[needed_symbols[sym]] = last_p
        except Exception:
            pass

        for asset in needed_symbols.values():
            prices.setdefault(asset, 0.0)
        return prices, change_24h

    def get_positions(self) -> list[CanonicalPosition]:
        if self._market == "futures":
            rows = self._request("GET", "/fapi/v2/positionRisk", signed=True)
            positions: list[CanonicalPosition] = []
            for row in rows if isinstance(rows, list) else []:
                amt = float(row.get("positionAmt", 0.0))
                if abs(amt) <= 1e-12:
                    continue
                symbol = str(row.get("symbol", "")).upper()
                pos_side_raw = str(row.get("positionSide", "BOTH")).upper()
                if pos_side_raw in ("LONG", "SHORT"):
                    side: PositionSide = pos_side_raw  # type: ignore[assignment]
                else:
                    side = "LONG" if amt > 0 else "SHORT"
                leverage = float(row.get("leverage", 1.0) or 1.0)
                margin_mode = str(row.get("marginType", "cross")).lower()
                liq_price = float(row.get("liquidationPrice", 0.0) or 0.0)
                funding_acc = float(row.get("cumFunding", 0.0) or 0.0)
                positions.append(
                    CanonicalPosition(
                        position_id=f"{symbol}:{pos_side_raw}",
                        symbol=symbol,
                        side=side,
                        quantity=abs(amt),
                        entry_price=float(row.get("entryPrice", 0.0)),
                        current_price=float(
                            row.get("markPrice", row.get("entryPrice", 0.0))
                        ),
                        stop_loss=None,
                        take_profit=None,
                        unrealized_pnl=float(row.get("unRealizedProfit", 0.0)),
                        opened_at_ms=int(row.get("updateTime", 0) or 0),
                        extra={
                            "leverage": leverage,
                            "marginMode": margin_mode,
                            "liquidationPrice": liq_price,
                            "fundingAccumulated": funding_acc,
                        },
                    )
                )
            return positions

        data = self._request("GET", "/api/v3/account", signed=True)
        stablecoins = {"USDT", "USD", "USDC", "FDUSD", "BUSD"}
        raw_items: list[tuple[str, float, float]] = []
        for entry in data.get("balances") or []:
            asset = str(entry.get("asset", "")).upper()
            if asset in stablecoins:
                continue
            free_qty = float(entry.get("free", 0.0) or 0.0)
            locked_qty = float(entry.get("locked", 0.0) or 0.0)
            qty = free_qty + locked_qty
            if qty <= 1e-12:
                continue
            raw_items.append((asset, free_qty, locked_qty))

        prices_usdt, change_24h = self._fetch_spot_market_prices(
            [asset for asset, _, _ in raw_items]
        )
        positions = []
        for asset, free_qty, locked_qty in raw_items:
            qty = free_qty + locked_qty
            symbol = f"{asset}USDT"
            mark_price = prices_usdt.get(asset, 0.0)
            extra: dict[str, Any] = {
                "asset": asset,
                "freeQty": free_qty,
                "lockedQty": locked_qty,
            }
            if asset in change_24h:
                extra["change24hPct"] = change_24h[asset]
            positions.append(
                CanonicalPosition(
                    position_id=f"{symbol}:SPOT",
                    symbol=symbol,
                    side="LONG",
                    quantity=qty,
                    entry_price=0.0,
                    current_price=mark_price,
                    stop_loss=None,
                    take_profit=None,
                    unrealized_pnl=0.0,
                    extra=extra,
                )
            )
        return positions

    def get_open_orders(self) -> list[CanonicalOrder]:
        path = (
            "/fapi/v1/openOrders" if self._market == "futures" else "/api/v3/openOrders"
        )
        rows = self._request("GET", path, signed=True)
        orders: list[CanonicalOrder] = []
        for row in rows if isinstance(rows, list) else []:
            order_id = str(row.get("orderId", ""))
            symbol = str(row.get("symbol", "")).upper()
            if order_id and symbol:
                self._order_symbols[order_id] = symbol
            price_val = float(row.get("price", 0.0) or 0.0)
            orders.append(
                CanonicalOrder(
                    order_id=order_id,
                    client_order_id=row.get("clientOrderId"),
                    symbol=symbol,
                    side=str(row.get("side", "BUY")).upper(),  # type: ignore[arg-type]
                    order_type=_map_order_type(row.get("type")),
                    quantity=float(row.get("origQty", 0.0)),
                    filled_quantity=float(row.get("executedQty", 0.0)),
                    price=price_val if price_val > 0 else None,
                    stop_loss=None,
                    take_profit=None,
                    status=_map_status(row.get("status")),
                    created_at_ms=int(row.get("time", 0) or 0),
                    updated_at_ms=int(row.get("updateTime", 0) or 0),
                )
            )
        return orders

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        sym = symbol.upper()
        if sym in self._symbol_specs:
            return self._symbol_specs[sym]
        path = (
            "/fapi/v1/exchangeInfo"
            if self._market == "futures"
            else "/api/v3/exchangeInfo"
        )
        data = self._request("GET", path, params={"symbol": sym}, signed=False)
        symbols = data.get("symbols") if isinstance(data, dict) else None
        match = None
        if isinstance(symbols, list):
            for item in symbols:
                if str(item.get("symbol", "")).upper() == sym:
                    match = item
                    break
            if match is None and symbols:
                match = symbols[0]
        min_qty: float | None = None
        qty_step: float | None = None
        max_qty = 100000.0
        tick_size = 0.01
        quote_ccy = "USDT"
        if isinstance(match, dict):
            quote_ccy = str(match.get("quoteAsset") or "USDT").upper()
            for flt in match.get("filters") or []:
                ftype = flt.get("filterType")
                if ftype == "LOT_SIZE":
                    raw_min = flt.get("minQty")
                    raw_step = flt.get("stepSize")
                    if raw_min is not None:
                        min_qty = float(raw_min)
                    if raw_step is not None:
                        qty_step = float(raw_step)
                    max_qty = float(flt.get("maxQty", max_qty))
                elif ftype == "PRICE_FILTER":
                    tick_size = float(flt.get("tickSize", tick_size))
        if qty_step is None or qty_step <= 0.0 or min_qty is None or min_qty <= 0.0:
            if self.trade_mode == "REAL":
                raise InvalidQuantityError(
                    f"Binance exchangeInfo missing valid LOT_SIZE (minQty/stepSize) for live symbol '{sym}'."
                )
            qty_step = 0.001 if (qty_step is None or qty_step <= 0.0) else qty_step
            min_qty = 0.001 if (min_qty is None or min_qty <= 0.0) else min_qty
        spec = SymbolSpec(
            symbol=sym,
            min_qty=min_qty,
            qty_step=qty_step,
            max_qty=max_qty,
            tick_size=tick_size,
            contract_size=1.0,
            quote_currency=quote_ccy,
        )
        self._symbol_specs[sym] = spec
        return spec

    def _receipt_from_order(
        self,
        data: dict[str, Any],
        *,
        fallback_client_order_id: str = "",
        latency_ms: int = 0,
    ) -> ExecutionReceipt:
        broker_order_id = str(data.get("orderId", ""))
        client_order_id = str(data.get("clientOrderId") or fallback_client_order_id)
        symbol = str(data.get("symbol", "")).upper()
        if broker_order_id and symbol:
            self._order_symbols[broker_order_id] = symbol
        if client_order_id and symbol:
            self._order_symbols[client_order_id] = symbol

        filled_qty = float(data.get("executedQty", 0.0) or 0.0)
        avg_price = float(data.get("avgPrice", 0.0) or 0.0)
        if avg_price <= 0.0:
            cum_quote = float(data.get("cummulativeQuoteQty", 0.0) or 0.0)
            if filled_qty > 0.0 and cum_quote > 0.0:
                avg_price = cum_quote / filled_qty
            else:
                avg_price = float(data.get("price", 0.0) or 0.0)

        return ExecutionReceipt(
            client_order_id=client_order_id,
            broker_order_id=broker_order_id,
            status=_map_status(data.get("status")),
            filled_qty=filled_qty,
            avg_fill_price=avg_price,
            commission=float(data.get("commission", 0.0) or 0.0),
            retcode=0,
            message=str(data.get("status", "")),
            latency_ms=latency_ms,
            raw=data if isinstance(data, dict) else None,
        )

    def place_order(self, req: OrderRequest) -> ExecutionReceipt:
        symbol = req.symbol.upper()
        if self.trade_mode == "REAL":
            # Ensure real exchangeInfo LOT_SIZE metadata is loaded before live submission
            self.get_symbol_spec(symbol)
        side: OrderSide = req.side
        params: dict[str, Any] = {
            "symbol": symbol,
            "side": side,
            "quantity": _format_number(req.quantity),
            "newClientOrderId": req.client_order_id,
        }

        if req.order_type == "MARKET":
            params["type"] = "MARKET"
        elif req.order_type == "LIMIT":
            if req.price is None:
                raise InvalidQuantityError("LIMIT order requires a price.")
            params["type"] = "LIMIT"
            params["price"] = _format_number(req.price)
            params["timeInForce"] = "GTC"
        elif req.order_type == "STOP":
            if req.price is None:
                raise InvalidQuantityError("STOP order requires a stop price.")
            params["type"] = (
                "STOP_MARKET" if self._market == "futures" else "STOP_LOSS"
            )
            params["stopPrice"] = _format_number(req.price)
        else:
            raise InvalidQuantityError(f"Unsupported order type: {req.order_type}")

        if self._market == "futures":
            if self._hedge_mode:
                if (side == "BUY" and not req.reduce_only) or (
                    side == "SELL" and req.reduce_only
                ):
                    params["positionSide"] = "LONG"
                else:
                    params["positionSide"] = "SHORT"
            elif req.reduce_only:
                params["reduceOnly"] = "true"

        self._order_symbols[req.client_order_id] = symbol
        path = "/fapi/v1/order" if self._market == "futures" else "/api/v3/order"
        started = self._clock()
        data = self._request(
            "POST",
            path,
            params=params,
            signed=True,
            is_order_submission=True,
        )
        latency_ms = max(0, int((self._clock() - started) * 1000))
        return self._receipt_from_order(
            data,
            fallback_client_order_id=req.client_order_id,
            latency_ms=latency_ms,
        )

    def _split_order_id(
        self, order_id: str, symbol: str | None = None
    ) -> tuple[str | None, str]:
        if ":" in order_id:
            sym_part, oid_part = order_id.split(":", 1)
            return sym_part.upper(), oid_part
        resolved = symbol.upper() if symbol else self._order_symbols.get(order_id)
        return resolved, order_id

    def modify_order(
        self, order_id: str, mod: OrderModifyRequest
    ) -> ExecutionReceipt:
        if self._market != "futures":
            raise CapabilityUnsupportedError(
                "Binance Spot does not support in-place order modification."
            )
        symbol, raw_id = self._split_order_id(order_id)
        if not symbol:
            raise OrderNotFoundError(
                f"Cannot modify order {order_id!r} without a known symbol."
            )
        params: dict[str, Any] = {
            "symbol": symbol,
            "orderId": raw_id,
        }
        if mod.has_field("price") and mod.price is not None:
            params["price"] = _format_number(mod.price)
        started = self._clock()
        data = self._request("PUT", "/fapi/v1/order", params=params, signed=True)
        latency_ms = max(0, int((self._clock() - started) * 1000))
        return self._receipt_from_order(data, latency_ms=latency_ms)

    def cancel_order(
        self, order_id: str, *, symbol: str | None = None
    ) -> ExecutionReceipt:
        resolved_symbol, raw_id = self._split_order_id(order_id, symbol=symbol)
        if not resolved_symbol:
            raise OrderNotFoundError(
                f"Cannot cancel order {order_id!r} without a known symbol."
            )
        params: dict[str, Any] = {"symbol": resolved_symbol}
        if raw_id.isdigit():
            params["orderId"] = raw_id
        else:
            params["origClientOrderId"] = raw_id
        path = "/fapi/v1/order" if self._market == "futures" else "/api/v3/order"
        started = self._clock()
        data = self._request("DELETE", path, params=params, signed=True)
        latency_ms = max(0, int((self._clock() - started) * 1000))
        return self._receipt_from_order(data, latency_ms=latency_ms)

    def close_position(
        self, position_id: str, quantity: float | None = None
    ) -> ExecutionReceipt:
        positions = self.get_positions()
        target = next(
            (
                pos
                for pos in positions
                if pos.position_id == position_id or pos.symbol == position_id.upper()
            ),
            None,
        )
        if target is None:
            raise OrderNotFoundError(f"Position {position_id!r} not found.")
        close_qty = target.quantity if quantity is None else min(quantity, target.quantity)
        close_side: OrderSide = "SELL" if target.side == "LONG" else "BUY"
        req = OrderRequest(
            client_order_id=f"close-{target.symbol}-{int(self._clock() * 1000)}",
            symbol=target.symbol,
            side=close_side,
            order_type="MARKET",
            quantity=close_qty,
            expected_trade_mode=self.trade_mode,
            reduce_only=True,
        )
        return self.place_order(req)

    def reconcile_order(
        self, client_order_id: str, symbol: str | None = None
    ) -> ExecutionReceipt | None:
        resolved_symbol = (
            symbol.upper() if symbol else self._order_symbols.get(client_order_id)
        )
        if not resolved_symbol:
            return None
        path = "/fapi/v1/order" if self._market == "futures" else "/api/v3/order"
        started = self._clock()
        try:
            data = self._request(
                "GET",
                path,
                params={
                    "symbol": resolved_symbol,
                    "origClientOrderId": client_order_id,
                },
                signed=True,
            )
        except OrderNotFoundError:
            return None
        latency_ms = max(0, int((self._clock() - started) * 1000))
        return self._receipt_from_order(
            data,
            fallback_client_order_id=client_order_id,
            latency_ms=latency_ms,
        )
