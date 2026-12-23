"""Vietnam Stock & Derivatives connector (DNSE / SSI) with strict HOSE/HNX/VN30F rules."""

from __future__ import annotations

import base64
import email.utils
import hashlib
import hmac
import json
import math
import socket
import time as _time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from collections.abc import Callable
from datetime import datetime, time, timedelta, timezone, tzinfo
from typing import Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from zonetrading_sdk.capabilities import VN_STOCK_CAPABILITIES, ExecutionCapabilities
from zonetrading_sdk.errors import (
    AuthExpiredError,
    BrokerUnavailableError,
    CanonicalBrokerError,
    CapabilityUnsupportedError,
    InsufficientMarginError,
    InvalidQuantityError,
    MarketClosedError,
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
    [str, str, dict[str, str], str | None, float], tuple[int, dict[str, str], str]
]

VN_DNSE_BASE_URL = "https://services.entrade.com.vn"
VN_DNSE_LIGHTSPEED_URL = "https://openapi.dnse.com.vn"
VN_SSI_BASE_URL = "https://fc-tradeapi.ssi.com.vn"

_MORNING_START = time(9, 0)
_MORNING_END = time(11, 30)
_AFTERNOON_START = time(13, 0)
_AFTERNOON_END = time(14, 45)


def _get_vn_tz() -> tzinfo:
    try:
        return ZoneInfo("Asia/Ho_Chi_Minh")
    except ZoneInfoNotFoundError:
        return timezone(timedelta(hours=7))


VN_TZ: tzinfo = _get_vn_tz()


def is_vn_derivative(symbol: str) -> bool:
    """Return True if ``symbol`` is a Vietnam index futures contract (e.g. VN30F1M)."""

    return str(symbol or "").strip().upper().startswith("VN30F")


def is_vn_trading_session(moment: datetime) -> bool:
    """Check whether ``moment`` falls inside VN market hours (Mon-Fri 09:00-11:30, 13:00-14:45 ICT)."""

    local = (
        moment.replace(tzinfo=VN_TZ)
        if moment.tzinfo is None
        else moment.astimezone(VN_TZ)
    )
    if local.weekday() >= 5:
        return False
    t = local.time()
    in_morning = _MORNING_START <= t <= _MORNING_END
    in_afternoon = _AFTERNOON_START <= t <= _AFTERNOON_END
    return in_morning or in_afternoon


def build_dnse_lightspeed_headers(
    method: str,
    path: str,
    api_key: str,
    api_secret: str,
    *,
    timestamp: float | None = None,
    include_authorization: bool = True,
    include_x_signature: bool = True,
    use_nonce: bool = False,
    nonce: str | None = None,
) -> dict[str, str]:
    """Build DNSE LightSpeed OpenAPI HTTP Signature headers (pure stdlib).

    When ``use_nonce=True`` (official ``dnse-tech/dnse-py`` format for
    ``https://openapi.dnse.com.vn``), uses RFC 2822 ``+0000`` date, appends
    ``nonce: <hex>`` to the signing string, URL-encodes the Base64 signature,
    and sends ``x-api-key``, ``date``, and ``X-Signature`` (without
    ``Authorization`` so DNSE's gateway does not reject with OA-400).
    """

    if use_nonce:
        dt = (
            datetime.fromtimestamp(float(timestamp), tz=timezone.utc)
            if timestamp is not None
            else datetime.now(timezone.utc)
        )
        date_hdr = dt.strftime("%a, %d %b %Y %H:%M:%S %z")
        nonce_val = nonce or uuid.uuid4().hex
        signing_string = (
            f"(request-target): {method.lower()} {path}\n"
            f"date: {date_hdr}\n"
            f"nonce: {nonce_val}"
        )
        digest = hmac.new(
            api_secret.encode("utf-8"),
            signing_string.encode("utf-8"),
            hashlib.sha256,
        ).digest()
        sig_encoded = urllib.parse.quote(
            base64.b64encode(digest).decode("ascii"), safe=""
        )
        signature_header = (
            f'Signature keyId="{api_key}",'
            f'algorithm="hmac-sha256",'
            f'headers="(request-target) date",'
            f'signature="{sig_encoded}",'
            f'nonce="{nonce_val}"'
        )
        return {
            "x-api-key": api_key,
            "date": date_hdr,
            "X-Signature": signature_header,
            "Accept": "application/json",
            "User-Agent": "ZoneTrading",
        }

    date_hdr = email.utils.formatdate(
        timeval=float(timestamp) if timestamp is not None else None,
        usegmt=True,
    )
    signing_string = f"(request-target): {method.lower()} {path}\ndate: {date_hdr}"
    digest = hmac.new(
        api_secret.encode("utf-8"),
        signing_string.encode("utf-8"),
        hashlib.sha256,
    ).digest()
    sig_b64 = base64.b64encode(digest).decode("ascii")
    signature_header = (
        f'Signature keyId="{api_key}",'
        f'algorithm="hmac-sha256",'
        f'headers="(request-target) date",'
        f'signature="{sig_b64}"'
    )
    headers: dict[str, str] = {
        "X-API-Key": api_key,
        "Date": date_hdr,
        "Accept": "application/json",
        "User-Agent": "ZoneTrading",
    }
    if include_authorization:
        headers["Authorization"] = signature_header
    if include_x_signature:
        headers["X-Signature"] = signature_header
    return headers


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


def _is_step_multiple(value: float, step: float, tol: float = 1e-9) -> bool:
    if step <= 0:
        return True
    ratio = value / step
    return math.isclose(ratio, round(ratio), rel_tol=0.0, abs_tol=tol)


def _first_float(
    mapping: dict[str, Any], keys: tuple[str, ...], default: float = 0.0
) -> float:
    for key in keys:
        if key in mapping and mapping[key] is not None and mapping[key] != "":
            try:
                return float(mapping[key])
            except (TypeError, ValueError):
                continue
    return float(default)


def _extract_account_entries(data: Any) -> list[dict[str, Any]]:
    if isinstance(data, list):
        return [item for item in data if isinstance(item, dict)]
    if not isinstance(data, dict):
        return []
    inner = data.get("data")
    for container in (data, inner if isinstance(inner, dict) else {}):
        for key in ("accounts", "subAccounts", "items"):
            val = container.get(key)
            if isinstance(val, list):
                return [item for item in val if isinstance(item, dict)]
    if isinstance(inner, list):
        return [item for item in inner if isinstance(item, dict)]
    return []


def _select_account_dict(data: Any, account_id: str) -> dict[str, Any]:
    if not isinstance(data, dict):
        entries = _extract_account_entries(data)
        if not entries:
            return {}
        for item in entries:
            item_id = str(
                item.get("accountNo")
                or item.get("id")
                or item.get("accountId")
                or item.get("subAccountNo")
                or ""
            )
            if item_id and item_id == account_id:
                return item
        return entries[0]

    src = data.get("data") if isinstance(data.get("data"), dict) else data
    entries = _extract_account_entries(data)
    if entries:
        matched: dict[str, Any] | None = None
        for item in entries:
            item_id = str(
                item.get("accountNo")
                or item.get("id")
                or item.get("accountId")
                or item.get("subAccountNo")
                or ""
            )
            if item_id and item_id == account_id:
                matched = item
                break
        chosen = matched if matched is not None else entries[0]
        merged = dict(src)
        merged.update(chosen)
        return merged
    return src


def _map_status(raw_status: Any) -> OrderStatus:
    upper = str(raw_status or "").upper()
    mapping: dict[str, OrderStatus] = {
        "PENDING": "PENDING",
        "NEW": "OPEN",
        "OPEN": "OPEN",
        "SENDING": "PENDING",
        "PARTIAL": "PARTIAL",
        "PARTIALLY_FILLED": "PARTIAL",
        "FILLED": "FILLED",
        "MATCHED": "FILLED",
        "CANCELLED": "CANCELLED",
        "CANCELED": "CANCELLED",
        "REJECTED": "REJECTED",
        "EXPIRED": "REJECTED",
    }
    return mapping.get(upper, "OPEN")


class VnStockConnector:
    """BrokerConnector for Vietnam equities & VN30F derivatives (DNSE / SSI)."""

    def __init__(
        self,
        *,
        provider_id: Literal["vn-dnse", "vn-ssi"] = "vn-dnse",
        account_id: str = "default",
        label: str | None = None,
        access_token: str = "",
        trading_token: str = "",
        api_key: str = "",
        api_secret: str = "",
        auth_mode: Literal["bearer", "dnse_lightspeed"] = "dnse_lightspeed",
        base_url: str | None = None,
        trade_mode: TradeMode = "REAL",
        enforce_session_hours: bool = True,
        symbol_specs: dict[str, SymbolSpec] | None = None,
        transport: HttpTransport | None = None,
        clock: Callable[[], datetime | float] | None = None,
        timeout: float = 10.0,
    ) -> None:
        if provider_id not in ("vn-dnse", "vn-ssi"):
            raise ValueError(f"Unsupported Vietnam broker provider: {provider_id!r}")
        if auth_mode not in ("bearer", "dnse_lightspeed"):
            raise ValueError(f"Unsupported Vietnam broker auth_mode: {auth_mode!r}")
        self.provider_id: str = provider_id
        self.account_id: str = account_id
        self.label: str = label or (
            "DNSE Vietnam" if provider_id == "vn-dnse" else "SSI Vietnam"
        )
        self.trade_mode: TradeMode = trade_mode
        self._access_token = str(access_token or "")
        self._trading_token = str(trading_token or "")
        self._api_key = str(api_key or "")
        self._api_secret = str(api_secret or "")
        if auth_mode == "dnse_lightspeed" and not self._api_secret and self._access_token:
            self._auth_mode: Literal["bearer", "dnse_lightspeed"] = "bearer"
        else:
            self._auth_mode = auth_mode
        self._base_url = (
            base_url
            or (VN_DNSE_BASE_URL if provider_id == "vn-dnse" else VN_SSI_BASE_URL)
        ).rstrip("/")
        self._enforce_session_hours = bool(enforce_session_hours)
        self._symbol_specs: dict[str, SymbolSpec] = {
            k.upper(): v for k, v in (symbol_specs or {}).items()
        }
        self._transport: HttpTransport = transport or _default_transport
        self._clock: Callable[[], datetime | float] = clock or (
            lambda: datetime.now(VN_TZ)
        )
        self._timeout = float(timeout)
        self._connected: bool = False

    def __repr__(self) -> str:
        return (
            f"VnStockConnector(provider_id={self.provider_id!r}, "
            f"account_id={self.account_id!r}, trade_mode={self.trade_mode!r})"
        )

    @property
    def base_url(self) -> str:
        return self._base_url

    @property
    def auth_mode(self) -> Literal["bearer", "dnse_lightspeed"]:
        return self._auth_mode

    def capabilities(self) -> ExecutionCapabilities:
        return VN_STOCK_CAPABILITIES

    def _now_vn(self) -> datetime:
        raw = self._clock()
        if isinstance(raw, datetime):
            return raw.replace(tzinfo=VN_TZ) if raw.tzinfo is None else raw.astimezone(VN_TZ)
        return datetime.fromtimestamp(float(raw), tz=VN_TZ)

    def _redact(self, text: str) -> str:
        redacted = text
        if self._api_secret:
            redacted = redacted.replace(self._api_secret, "[REDACTED]")
        if self._api_key:
            redacted = redacted.replace(self._api_key, "[REDACTED]")
        if self._access_token:
            redacted = redacted.replace(self._access_token, "[REDACTED]")
        if self._trading_token:
            redacted = redacted.replace(self._trading_token, "[REDACTED]")
        return redacted

    def _headers(
        self,
        *,
        method: str = "GET",
        url: str = "",
        require_trading_token: bool = False,
    ) -> dict[str, str]:
        if self._auth_mode == "dnse_lightspeed":
            if not self._api_key or not self._api_secret:
                raise AuthExpiredError(
                    "DNSE LightSpeed API key and secret are required."
                )
            parsed = urllib.parse.urlparse(url)
            is_official_openapi = "openapi.dnse.com.vn" in self._base_url.lower()
            req_path = parsed.path or "/"
            if parsed.query and not is_official_openapi:
                req_path = f"{req_path}?{parsed.query}"
            headers = build_dnse_lightspeed_headers(
                method,
                req_path,
                self._api_key,
                self._api_secret,
                timestamp=self._now_vn().timestamp(),
                include_authorization=(
                    not is_official_openapi and self._base_url != VN_DNSE_BASE_URL
                ),
                use_nonce=is_official_openapi,
            )
            headers["Content-Type"] = "application/json"
            if require_trading_token and self._trading_token:
                headers["trading-token"] = self._trading_token
            return headers

        headers = {
            "Accept": "application/json",
            "Content-Type": "application/json",
        }
        if self._access_token:
            headers["Authorization"] = f"Bearer {self._access_token}"
        if require_trading_token and self._trading_token:
            headers["trading-token"] = self._trading_token
        return headers

    def _endpoint(self, kind: str, order_id: str | None = None) -> str:
        if self.provider_id == "vn-dnse":
            routes = {
                "accounts": "/accounts",
                "account": f"/order-service/account-balances/{self.account_id}",
                "positions": f"/order-service/deals?accountNo={self.account_id}",
                "orders": f"/order-service/v2/orders?accountNo={self.account_id}",
                "place": "/order-service/v2/orders",
                "cancel": f"/order-service/v2/orders/{order_id}?accountNo={self.account_id}",
                "reconcile": f"/order-service/v2/orders?accountNo={self.account_id}&clientOrderId={order_id}",
            }
        else:
            routes = {
                "accounts": "/api/v2/Trading/accounts",
                "account": f"/api/v2/Trading/stockAccountBalance?account={self.account_id}",
                "positions": f"/api/v2/Trading/stockPosition?account={self.account_id}",
                "orders": f"/api/v2/Trading/orderBook?account={self.account_id}",
                "place": "/api/v2/Trading/newOrder",
                "cancel": f"/api/v2/Trading/cancelOrder/{order_id}",
                "reconcile": f"/api/v2/Trading/orderBook?account={self.account_id}&requestID={order_id}",
            }
        return f"{self._base_url}{routes[kind]}"

    def _request(
        self,
        method: str,
        url: str,
        *,
        payload: dict[str, Any] | None = None,
        require_trading_token: bool = False,
        is_order_submission: bool = False,
    ) -> Any:
        body_str = json.dumps(payload) if payload is not None else None
        headers = self._headers(
            method=method,
            url=url,
            require_trading_token=require_trading_token,
        )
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
            msg = self._redact(
                f"{self.provider_id} transport error during {method.upper()}: {type(exc).__name__}"
            )
            if is_order_submission:
                raise OrderUnknownError(msg) from exc
            raise BrokerUnavailableError(msg) from exc

        if not (200 <= status_code < 300):
            raise self._map_http_error(status_code, resp_body, resp_headers)

        if not resp_body or not resp_body.strip():
            return {}
        try:
            return json.loads(resp_body)
        except ValueError as exc:
            msg = self._redact(f"Invalid JSON response from {self.provider_id}")
            if is_order_submission:
                raise OrderUnknownError(msg) from exc
            raise BrokerUnavailableError(msg) from exc

    def _map_http_error(
        self,
        status_code: int,
        body: str,
        headers: dict[str, str],
    ) -> CanonicalBrokerError:
        message = body.strip()
        try:
            parsed = json.loads(body) if body else {}
            if isinstance(parsed, dict):
                message = str(
                    parsed.get("message")
                    or parsed.get("error")
                    or parsed.get("msg")
                    or message
                )
        except ValueError:
            pass
        message = self._redact(message or f"{self.provider_id} HTTP {status_code}")
        lower = message.lower()

        if status_code in (401, 403):
            return AuthExpiredError(message, extra={"httpStatus": status_code})
        if status_code == 429:
            retry_after = 1.0
            for k, v in headers.items():
                if k.lower() == "retry-after":
                    try:
                        retry_after = max(0.1, float(v))
                    except ValueError:
                        pass
            return RateLimitedError(
                message, retry_after=retry_after, extra={"httpStatus": status_code}
            )
        if status_code == 404:
            return OrderNotFoundError(message, extra={"httpStatus": status_code})
        if "margin" in lower or "buying power" in lower or "insufficient" in lower:
            return InsufficientMarginError(message, extra={"httpStatus": status_code})
        if status_code == 422:
            return InvalidQuantityError(message, extra={"httpStatus": status_code})
        return CanonicalBrokerError(
            message,
            code="VN_BROKER_ERROR",
            status_code=status_code if 400 <= status_code < 600 else 502,
            extra={"httpStatus": status_code},
        )

    def connect(self) -> None:
        self.get_account_snapshot()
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
            "marketHours": "VN_HOSE",
            "inSession": is_vn_trading_session(self._now_vn()),
        }

    def list_accounts(self) -> list[dict[str, Any]]:
        """List DNSE / VN broker trading accounts (GET /accounts)."""

        data = self._request("GET", self._endpoint("accounts"))
        raw_entries = _extract_account_entries(data)
        if not raw_entries and isinstance(data, dict):
            single = data.get("data") if isinstance(data.get("data"), dict) else data
            if any(
                single.get(k) is not None
                for k in ("accountNo", "id", "accountId", "subAccountNo")
            ):
                raw_entries = [single]

        normalized: list[dict[str, Any]] = []
        for row in raw_entries:
            account_no = str(
                row.get("accountNo")
                or row.get("id")
                or row.get("accountId")
                or row.get("subAccountNo")
                or ""
            ).strip()
            acct_id = str(row.get("id") or account_no).strip()
            if not account_no and not acct_id:
                continue
            normalized.append(
                {
                    "accountNo": account_no or acct_id,
                    "id": acct_id or account_no,
                    "accountType": str(
                        row.get("accountType")
                        or row.get("accountTypeName")
                        or row.get("type")
                        or ""
                    ),
                    "investorName": str(
                        row.get("investorName")
                        or row.get("accountName")
                        or row.get("name")
                        or ""
                    ),
                    "currency": str(row.get("currency") or "VND").upper(),
                    "custodyCode": str(
                        row.get("custodyCode") or row.get("custodyId") or ""
                    ),
                }
            )
        return normalized

    def _resolve_dnse_sub_account(self) -> str:
        """Resolve real DNSE sub-account number via GET /accounts if account_id is a label."""

        if self.account_id.isdigit():
            return self.account_id
        accounts = self.list_accounts()
        if accounts and accounts[0].get("accountNo"):
            return str(accounts[0]["accountNo"])
        return self.account_id

    def get_account_snapshot(self) -> AccountSnapshot:
        if (
            self.provider_id == "vn-dnse"
            and "openapi.dnse.com.vn" in self._base_url.lower()
        ):
            sub_id = self._resolve_dnse_sub_account()
            raw = self._request("GET", f"{self._base_url}/accounts/{sub_id}/balances")
            stock = raw.get("stock") if isinstance(raw, dict) and isinstance(raw.get("stock"), dict) else {}
            deriv = raw.get("derivative") if isinstance(raw, dict) and isinstance(raw.get("derivative"), dict) else {}
            bond = raw.get("bond") if isinstance(raw, dict) and isinstance(raw.get("bond"), dict) else {}
            egg = raw.get("egg") if isinstance(raw, dict) and isinstance(raw.get("egg"), dict) else {}
            if stock or deriv or bond or egg:
                stock_cash = _first_float(stock, ("totalCash", "availableCash"), default=0.0)
                stock_avail = _first_float(stock, ("availableCash", "totalCash"), default=stock_cash)
                stock_debt = _first_float(stock, ("totalDebt",), default=0.0)
                stock_sec = _first_float(stock, ("secureAmount", "orderSecured"), default=0.0)
                deriv_remain = _first_float(deriv, ("remainSecure",), default=0.0)
                deriv_used = _first_float(deriv, ("usedSecure",), default=0.0)
                bond_val = _first_float(bond, ("totalValue",), default=0.0)
                egg_val = _first_float(egg, ("totalValue",), default=0.0)
                balance = stock_cash + deriv_remain + deriv_used
                equity = max(0.0, balance + bond_val + egg_val - stock_debt)
                margin = stock_sec + deriv_used
                free_margin = max(0.0, stock_avail + deriv_remain)
                return AccountSnapshot(
                    provider_id=self.provider_id,
                    account_id=self.account_id,
                    trade_mode=self.trade_mode,
                    currency="VND",
                    balance=balance,
                    equity=equity,
                    margin=margin,
                    free_margin=free_margin,
                    unrealized_pnl=0.0,
                    leverage=1,
                    trading_allowed=True,
                    as_of_ms=int(self._now_vn().timestamp() * 1000),
                )
        else:
            raw = self._request("GET", self._endpoint("account"))
        data = _select_account_dict(raw, self.account_id)
        balance = _first_float(
            data,
            ("totalCash", "cashBalance", "availableCash", "balance", "cash"),
            default=0.0,
        )
        equity = _first_float(
            data,
            ("netAssetValue", "totalAsset", "totalEquity", "equity"),
            default=balance,
        )
        margin = _first_float(
            data,
            ("marginUsed", "usedMargin", "marginDebt", "margin"),
            default=0.0,
        )
        free_margin = _first_float(
            data,
            ("purchasingPower", "availableCash", "buyingPower", "freeMargin"),
            default=max(0.0, equity - margin),
        )
        unrealized = _first_float(
            data,
            ("unrealizedPnl", "unrealizedProfit", "openPnl"),
            default=0.0,
        )
        return AccountSnapshot(
            provider_id=self.provider_id,
            account_id=self.account_id,
            trade_mode=self.trade_mode,
            currency=str(data.get("currency") or "VND").upper(),
            balance=balance,
            equity=equity,
            margin=margin,
            free_margin=free_margin,
            unrealized_pnl=unrealized,
            leverage=int(data.get("leverage", 1) or 1),
            trading_allowed=bool(data.get("tradingAllowed", data.get("canTrade", True))),
            as_of_ms=int(self._now_vn().timestamp() * 1000),
        )

    def get_positions(self) -> list[CanonicalPosition]:
        if (
            self.provider_id == "vn-dnse"
            and "openapi.dnse.com.vn" in self._base_url.lower()
        ):
            sub_id = self._resolve_dnse_sub_account()
            data = self._request(
                "GET", f"{self._base_url}/accounts/{sub_id}/positions?marketType=STOCK"
            )
        else:
            data = self._request("GET", self._endpoint("positions"))
        rows: Any = data
        if isinstance(data, dict):
            inner = data.get("data") if isinstance(data.get("data"), dict) else data
            rows = None
            for key in ("securities", "deals", "positions", "data", "items"):
                candidate = inner.get(key)
                if isinstance(candidate, list):
                    rows = candidate
                    break
            if rows is None:
                acct = _select_account_dict(data, self.account_id)
                for key in ("securities", "deals", "positions"):
                    candidate = acct.get(key)
                    if isinstance(candidate, list):
                        rows = candidate
                        break
            if rows is None:
                rows = []
        positions: list[CanonicalPosition] = []
        for row in rows if isinstance(rows, list) else []:
            if not isinstance(row, dict):
                continue
            qty = _first_float(
                row,
                (
                    "openQuantity",
                    "quantity",
                    "sellableQuantity",
                    "totalQuantity",
                    "availQuantity",
                    "volume",
                ),
                default=0.0,
            )
            if abs(qty) <= 1e-12:
                continue
            symbol = str(
                row.get("symbol") or row.get("ticker") or row.get("instrument") or ""
            ).upper()
            raw_side = str(
                row.get("side") or row.get("positionSide") or "LONG"
            ).upper()
            side: PositionSide = (
                "SHORT" if raw_side in ("SHORT", "S", "SELL", "NS") or qty < 0 else "LONG"
            )
            positions.append(
                CanonicalPosition(
                    position_id=str(
                        row.get("id") or row.get("dealId") or f"{symbol}:{side}"
                    ),
                    symbol=symbol,
                    side=side,
                    quantity=abs(qty),
                    entry_price=_first_float(
                        row,
                        ("avgPrice", "costPrice", "averagePrice", "entryPrice", "buyAvgPrice"),
                        default=0.0,
                    ),
                    current_price=_first_float(
                        row,
                        ("marketPrice", "currentPrice", "lastPrice", "matchPrice"),
                        default=0.0,
                    ),
                    stop_loss=None,
                    take_profit=None,
                    unrealized_pnl=_first_float(
                        row,
                        ("unrealizedPnl", "unrealizedProfit", "profitLoss", "pnl"),
                        default=0.0,
                    ),
                    opened_at_ms=int(row.get("openedAtMs") or row.get("createdAtMs") or 0),
                )
            )
        return positions

    def get_open_orders(self) -> list[CanonicalOrder]:
        data = self._request("GET", self._endpoint("orders"))
        rows = data
        if isinstance(data, dict):
            rows = data.get("orders") or data.get("data") or []
        orders: list[CanonicalOrder] = []
        for row in rows if isinstance(rows, list) else []:
            raw_side = str(row.get("side", "BUY")).upper()
            side: OrderSide = "SELL" if raw_side in ("SELL", "NS", "S") else "BUY"
            raw_type = str(row.get("orderType", "LIMIT")).upper()
            otype: OrderType = "MARKET" if raw_type in ("MP", "MTL", "MARKET", "ATO", "ATC") else "LIMIT"
            orders.append(
                CanonicalOrder(
                    order_id=str(row.get("id", row.get("orderId", ""))),
                    client_order_id=row.get("clientOrderId"),
                    symbol=str(row.get("symbol", "")).upper(),
                    side=side,
                    order_type=otype,
                    quantity=float(row.get("quantity", 0.0) or 0.0),
                    filled_quantity=float(row.get("filledQuantity", 0.0) or 0.0),
                    price=float(row["price"]) if row.get("price") is not None else None,
                    stop_loss=None,
                    take_profit=None,
                    status=_map_status(row.get("orderStatus", row.get("status"))),
                    created_at_ms=int(row.get("createdAtMs", 0) or 0),
                    updated_at_ms=int(row.get("updatedAtMs", 0) or 0),
                )
            )
        return orders

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        sym = symbol.upper()
        if sym in self._symbol_specs:
            return self._symbol_specs[sym]
        if is_vn_derivative(sym):
            return SymbolSpec(
                symbol=sym,
                min_qty=1.0,
                qty_step=1.0,
                max_qty=500.0,
                tick_size=0.1,
                contract_size=100_000.0,
                quote_currency="VND",
            )
        return SymbolSpec(
            symbol=sym,
            min_qty=100.0,
            qty_step=100.0,
            max_qty=500_000.0,
            tick_size=10.0,
            contract_size=1.0,
            quote_currency="VND",
        )

    def _validate_order(self, req: OrderRequest) -> SymbolSpec:
        now_vn = self._now_vn()
        if self._enforce_session_hours and not is_vn_trading_session(now_vn):
            raise MarketClosedError(
                f"Vietnam market is closed at {now_vn.strftime('%a %H:%M %Z')}; "
                "trading hours are Mon-Fri 09:00-11:30 and 13:00-14:45 Asia/Ho_Chi_Minh."
            )

        symbol = req.symbol.upper()
        spec = self.get_symbol_spec(symbol)
        derivative = is_vn_derivative(symbol)

        # Enforce lot step and quantity bounds.
        if (
            req.quantity <= 0
            or req.quantity < spec.min_qty
            or req.quantity > spec.max_qty
            or not _is_step_multiple(req.quantity, spec.qty_step)
        ):
            raise InvalidQuantityError(
                f"Invalid quantity {req.quantity} for {symbol}: must be between "
                f"{spec.min_qty} and {spec.max_qty} in multiples of {spec.qty_step}."
            )

        # Enforce ceiling/floor price band when defined on SymbolSpec.
        if req.price is not None:
            if spec.price_band_low is not None and req.price < spec.price_band_low:
                raise InvalidQuantityError(
                    f"Order price {req.price} for {symbol} is below floor price {spec.price_band_low}.",
                    code="PRICE_OUT_OF_BAND",
                )
            if spec.price_band_high is not None and req.price > spec.price_band_high:
                raise InvalidQuantityError(
                    f"Order price {req.price} for {symbol} exceeds ceiling price {spec.price_band_high}.",
                    code="PRICE_OUT_OF_BAND",
                )

        # Enforce short-selling prohibition on cash stocks (derivatives VN30F* allow short).
        if not derivative and req.side == "SELL":
            existing_long = sum(
                pos.quantity
                for pos in self.get_positions()
                if pos.symbol.upper() == symbol and pos.side == "LONG"
            )
            if existing_long <= 0 or req.quantity > existing_long + 1e-9:
                raise CapabilityUnsupportedError(
                    f"Short selling is not supported for Vietnam stock {symbol}: "
                    f"requested SELL {req.quantity}, available LONG position is {existing_long}."
                )

        return spec

    def place_order(self, req: OrderRequest) -> ExecutionReceipt:
        self._validate_order(req)
        symbol = req.symbol.upper()
        derivative = is_vn_derivative(symbol)
        vn_side = "NB" if req.side == "BUY" else "NS"
        vn_order_type = "LO" if req.order_type == "LIMIT" else "MTL"
        payload: dict[str, Any] = {
            "accountNo": self.account_id,
            "symbol": symbol,
            "side": vn_side,
            "orderType": vn_order_type,
            "quantity": int(req.quantity) if req.quantity == int(req.quantity) else req.quantity,
            "clientOrderId": req.client_order_id,
            "market": "DERIVATIVES" if derivative else "EQUITY",
        }
        if req.price is not None:
            payload["price"] = req.price

        started = _time.monotonic()
        data = self._request(
            "POST",
            self._endpoint("place"),
            payload=payload,
            require_trading_token=True,
            is_order_submission=True,
        )
        latency_ms = max(0, int((_time.monotonic() - started) * 1000))
        if isinstance(data, dict) and isinstance(data.get("data"), dict):
            data = data["data"]
        return ExecutionReceipt(
            client_order_id=str(data.get("clientOrderId") or req.client_order_id),
            broker_order_id=str(data.get("id", data.get("orderId", ""))),
            status=_map_status(data.get("orderStatus", data.get("status", "OPEN"))),
            filled_qty=float(data.get("filledQuantity", 0.0) or 0.0),
            avg_fill_price=float(
                data.get("averagePrice", data.get("price", req.price or 0.0)) or 0.0
            ),
            commission=float(data.get("fee", 0.0) or 0.0),
            retcode=0,
            message=str(data.get("orderStatus", data.get("status", "OK"))),
            latency_ms=latency_ms,
            raw=data if isinstance(data, dict) else None,
        )

    def modify_order(
        self, order_id: str, mod: OrderModifyRequest
    ) -> ExecutionReceipt:
        raise CapabilityUnsupportedError(
            f"{self.provider_id} does not support in-place SL/TP order modification."
        )

    def cancel_order(self, order_id: str) -> ExecutionReceipt:
        started = _time.monotonic()
        data = self._request(
            "DELETE",
            self._endpoint("cancel", order_id=order_id),
            require_trading_token=True,
        )
        latency_ms = max(0, int((_time.monotonic() - started) * 1000))
        if isinstance(data, dict) and isinstance(data.get("data"), dict):
            data = data["data"]
        return ExecutionReceipt(
            client_order_id=str(data.get("clientOrderId", "")),
            broker_order_id=str(data.get("id", data.get("orderId", order_id))),
            status=_map_status(data.get("orderStatus", data.get("status", "CANCELLED"))),
            filled_qty=float(data.get("filledQuantity", 0.0) or 0.0),
            avg_fill_price=float(data.get("averagePrice", 0.0) or 0.0),
            retcode=0,
            message="CANCELLED",
            latency_ms=latency_ms,
            raw=data if isinstance(data, dict) else None,
        )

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
            client_order_id=f"vn-close-{target.symbol}-{int(self._now_vn().timestamp() * 1000)}",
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
        try:
            data = self._request(
                "GET", self._endpoint("reconcile", order_id=client_order_id)
            )
        except OrderNotFoundError:
            return None
        rows = data
        if isinstance(data, dict):
            rows = data.get("orders") or data.get("data") or ([data] if data.get("id") or data.get("orderId") else [])
        if not isinstance(rows, list):
            return None
        for row in rows:
            if str(row.get("clientOrderId", "")) == client_order_id:
                return ExecutionReceipt(
                    client_order_id=client_order_id,
                    broker_order_id=str(row.get("id", row.get("orderId", ""))),
                    status=_map_status(row.get("orderStatus", row.get("status"))),
                    filled_qty=float(row.get("filledQuantity", 0.0) or 0.0),
                    avg_fill_price=float(row.get("averagePrice", row.get("price", 0.0)) or 0.0),
                    retcode=0,
                    message=str(row.get("orderStatus", row.get("status", ""))),
                    raw=row,
                )
        return None
