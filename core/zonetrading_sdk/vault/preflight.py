"""Broker API key permission preflight verification (zero-withdraw enforcement)."""

from __future__ import annotations

import hashlib
import hmac
import json
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Callable, Literal

from zonetrading_sdk.errors import (
    AuthExpiredError,
    BrokerUnavailableError,
    CanonicalBrokerError,
    RateLimitedError,
)

KeyClassification = Literal["read_only", "trade_enabled"]

_BINANCE_PROD_BASE_URL = "https://api.binance.com"
_BINANCE_TESTNET_BASE_URL = "https://testnet.binance.vision"
_BINANCE_FUTURES_PROD_BASE_URL = "https://fapi.binance.com"
_BINANCE_FUTURES_TESTNET_BASE_URL = "https://testnet.binancefuture.com"

_TIME_OFFSET_LOCK = threading.Lock()
_TIME_OFFSET_CACHE: dict[str, int] = {}


class WithdrawPermissionForbiddenError(CanonicalBrokerError):
    """Hard rejection when an API key has withdrawal permissions enabled."""

    status_code = 403
    code = "WITHDRAW_PERMISSION_FORBIDDEN"


@dataclass(frozen=True)
class KeyPermissionReport:
    """Normalized preflight permission report for a broker API key."""

    provider_id: str
    can_read: bool
    can_trade: bool
    can_withdraw: bool
    ip_restricted: bool
    classification: KeyClassification
    raw_permissions: dict[str, Any] = field(default_factory=dict)

    def payload(self) -> dict[str, Any]:
        return {
            "providerId": self.provider_id,
            "canRead": self.can_read,
            "canTrade": self.can_trade,
            "canWithdraw": self.can_withdraw,
            "ipRestricted": self.ip_restricted,
            "classification": self.classification,
            "rawPermissions": dict(self.raw_permissions),
        }


def _to_bool(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on"}
    return False


def validate_key_permissions_payload(
    provider_id: str, payload: dict[str, Any]
) -> KeyPermissionReport:
    """Validate a provider's key-restrictions payload and hard-reject withdraw-enabled keys."""

    if not isinstance(payload, dict):
        raise BrokerUnavailableError(
            f"Unexpected key permission response from {provider_id}."
        )

    can_withdraw = any(
        _to_bool(payload.get(k))
        for k in (
            "enableWithdrawals",
            "canWithdraw",
            "withdraw",
            "allowWithdraw",
        )
    )
    if can_withdraw:
        raise WithdrawPermissionForbiddenError(
            f"API key for '{provider_id}' has withdrawal permission enabled. "
            "Disable withdrawals on the exchange before connecting."
        )

    if "enableReading" in payload:
        can_read = _to_bool(payload.get("enableReading"))
    elif "canRead" in payload:
        can_read = _to_bool(payload.get("canRead"))
    elif "read" in payload:
        can_read = _to_bool(payload.get("read"))
    else:
        can_read = True

    can_trade = any(
        _to_bool(payload.get(k))
        for k in (
            "enableSpotAndMarginTrading",
            "enableFutures",
            "enableMargin",
            "enableVanillaOptions",
            "canTrade",
            "trade",
            "enableTrading",
        )
    )

    ip_restricted = any(
        _to_bool(payload.get(k))
        for k in ("ipRestrict", "ipRestricted", "hasIpWhitelist")
    )

    classification: KeyClassification = "trade_enabled" if can_trade else "read_only"

    return KeyPermissionReport(
        provider_id=provider_id,
        can_read=can_read,
        can_trade=can_trade,
        can_withdraw=False,
        ip_restricted=ip_restricted,
        classification=classification,
        raw_permissions=dict(payload),
    )


def _redact_secrets(text: str, api_key: str, api_secret: str) -> str:
    redacted = text
    if api_secret:
        redacted = redacted.replace(api_secret, "[REDACTED]")
    if api_key:
        redacted = redacted.replace(api_key, "[REDACTED]")
    return redacted


def _parse_binance_error_body(raw_body: str) -> tuple[int | None, str]:
    bcode: int | None = None
    bmsg = ""
    if raw_body:
        try:
            parsed = json.loads(raw_body)
            if isinstance(parsed, dict):
                if parsed.get("code") is not None:
                    bcode = int(parsed["code"])
                bmsg = str(parsed.get("msg") or parsed.get("message") or "")
        except (ValueError, TypeError):
            bmsg = raw_body.strip()[:200]
    return bcode, bmsg


def _map_binance_preflight_error(
    status_code: int,
    bcode: int | None,
    bmsg: str,
    *,
    api_key: str = "",
    api_secret: str = "",
) -> CanonicalBrokerError:
    safe_msg = _redact_secrets(bmsg, api_key, api_secret).strip()
    extra: dict[str, Any] = {"httpStatus": status_code}
    if bcode is not None:
        extra["binanceCode"] = bcode

    if bcode in (-2015, -2014) or status_code in (401, 403):
        detail = (
            f"Binance API key authentication failed (code {bcode}): {safe_msg}"
            if bcode is not None and safe_msg
            else (
                f"Binance API key authentication failed (code {bcode})."
                if bcode is not None
                else (safe_msg or "Binance API key authentication failed during preflight.")
            )
        )
        return AuthExpiredError(detail, extra=extra)

    if status_code == 429 or bcode == -1003:
        detail = safe_msg or "Binance rate limit exceeded during preflight."
        return RateLimitedError(detail, retry_after=1.0, extra=extra)

    if bcode == -1021:
        detail = (
            f"Binance timestamp out of sync (code -1021): "
            f"{safe_msg or 'Timestamp for this request is outside of the recvWindow.'}"
        )
        return BrokerUnavailableError(detail, extra=extra)

    if bcode is not None and safe_msg:
        detail = f"Binance preflight error (HTTP {status_code}, code {bcode}): {safe_msg}"
    elif bcode is not None:
        detail = f"Binance preflight error (HTTP {status_code}, code {bcode})."
    elif safe_msg:
        detail = f"Binance preflight HTTP {status_code}: {safe_msg}"
    else:
        detail = f"Binance preflight HTTP error (status {status_code})."
    return BrokerUnavailableError(detail, extra=extra)


def _default_http_transport(
    url: str,
    headers: dict[str, str],
    timeout: float = 10.0,
    *,
    api_key: str = "",
    api_secret: str = "",
) -> dict[str, Any]:
    req = urllib.request.Request(url, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8")
            parsed = json.loads(body)
            if not isinstance(parsed, dict):
                raise BrokerUnavailableError("Binance apiRestrictions returned non-object JSON.")
            return parsed
    except urllib.error.HTTPError as exc:
        raw_body = exc.read().decode("utf-8", errors="replace") if exc.fp else ""
        bcode, bmsg = _parse_binance_error_body(raw_body)
        raise _map_binance_preflight_error(
            int(exc.code),
            bcode,
            bmsg,
            api_key=api_key,
            api_secret=api_secret,
        ) from exc
    except urllib.error.URLError as exc:
        raise BrokerUnavailableError("Unable to reach Binance for key preflight check.") from exc


def _call_preflight_transport(
    url: str,
    headers: dict[str, str],
    *,
    transport: Callable[[str, dict[str, str]], Any] | None,
    timeout: float,
    api_key: str,
    api_secret: str,
) -> dict[str, Any]:
    if transport is not None:
        try:
            raw = transport(url, headers)
        except urllib.error.HTTPError as exc:
            raw_body = exc.read().decode("utf-8", errors="replace") if exc.fp else ""
            bcode, bmsg = _parse_binance_error_body(raw_body)
            raise _map_binance_preflight_error(
                int(exc.code),
                bcode,
                bmsg,
                api_key=api_key,
                api_secret=api_secret,
            ) from exc
        if isinstance(raw, (bytes, bytearray)):
            payload = json.loads(raw.decode("utf-8"))
        elif isinstance(raw, str):
            payload = json.loads(raw)
        else:
            payload = raw
    else:
        payload = _default_http_transport(
            url,
            headers,
            timeout=timeout,
            api_key=api_key,
            api_secret=api_secret,
        )

    if isinstance(payload, dict) and isinstance(payload.get("code"), int) and payload["code"] < 0:
        bcode = int(payload["code"])
        bmsg = str(payload.get("msg") or payload.get("message") or "")
        raise _map_binance_preflight_error(
            400,
            bcode,
            bmsg,
            api_key=api_key,
            api_secret=api_secret,
        )

    return payload


def _is_binance_timestamp_error(exc: CanonicalBrokerError) -> bool:
    if exc.extra.get("binanceCode") == -1021:
        return True
    return "-1021" in str(exc)


def _normalize_base_url(base_url: str) -> str:
    return str(base_url or "").strip().rstrip("/")


def _resolve_binance_time_path(
    base_url: str,
    market: Literal["spot", "futures"] = "spot",
) -> str:
    if market == "futures":
        return "/fapi/v1/time"
    lower = base_url.lower()
    if "fapi.binance.com" in lower or "testnet.binancefuture.com" in lower:
        return "/fapi/v1/time"
    return "/api/v3/time"


def clear_time_offset_cache(base_url: str | None = None) -> None:
    """Clear cached Binance server time offsets (all or a specific base URL)."""

    with _TIME_OFFSET_LOCK:
        if base_url is None:
            _TIME_OFFSET_CACHE.clear()
        else:
            _TIME_OFFSET_CACHE.pop(_normalize_base_url(base_url), None)


def get_cached_time_offset_ms(base_url: str) -> int | None:
    """Return the cached server-minus-local offset in milliseconds for ``base_url``."""

    key = _normalize_base_url(base_url)
    with _TIME_OFFSET_LOCK:
        return _TIME_OFFSET_CACHE.get(key)


def sync_binance_server_time(
    base_url: str,
    *,
    market: Literal["spot", "futures"] = "spot",
    transport: Callable[[str, dict[str, str]], Any] | None = None,
    timeout: float = 10.0,
    clock: Callable[[], float] | None = None,
    timestamp_ms: int | None = None,
    api_key: str = "",
    api_secret: str = "",
) -> int:
    """Fetch Binance server time (Spot /api/v3/time or Futures /fapi/v1/time) and cache offset."""

    if market not in ("spot", "futures"):
        raise ValueError(f"Unsupported Binance market: {market!r}")
    normalized_base = _normalize_base_url(base_url)
    time_path = _resolve_binance_time_path(normalized_base, market=market)
    time_payload = _call_preflight_transport(
        f"{normalized_base}{time_path}",
        {"Accept": "application/json"},
        transport=transport,
        timeout=timeout,
        api_key=api_key,
        api_secret=api_secret,
    )
    if not isinstance(time_payload, dict) or "serverTime" not in time_payload:
        raise BrokerUnavailableError(
            f"Binance {time_path} response missing serverTime during time-sync."
        )
    server_time_ms = int(time_payload["serverTime"])
    clock_fn = clock or time.time
    local_ms = int(clock_fn() * 1000) if timestamp_ms is None else int(timestamp_ms)
    offset_ms = server_time_ms - local_ms
    with _TIME_OFFSET_LOCK:
        _TIME_OFFSET_CACHE[normalized_base] = offset_ms
    return offset_ms


def verify_binance_key_permissions(
    api_key: str,
    api_secret: str,
    *,
    testnet: bool = False,
    transport: Callable[[str, dict[str, str]], Any] | None = None,
    timeout: float = 10.0,
    timestamp_ms: int | None = None,
    clock: Callable[[], float] | None = None,
    pre_sync: bool = False,
    market: Literal["spot", "futures"] = "spot",
) -> KeyPermissionReport:
    """Verify Binance API key permissions via /sapi/v1/account/apiRestrictions.

    Supports proactive pre-sync (`pre_sync=True`) and thread-safe per-base-URL
    server time offset caching. Automatically syncs server time via
    `/api/v3/time` (Spot) or `/fapi/v1/time` (Futures) and retries at most once
    when Binance returns error code -1021 (timestamp outside recvWindow).

    Hard-rejects any key with `enableWithdrawals=True` by raising
    `WithdrawPermissionForbiddenError`.
    """

    if not api_key or not api_secret:
        raise AuthExpiredError("Binance API key and secret are required for preflight.")
    if market not in ("spot", "futures"):
        raise ValueError(f"Unsupported Binance market: {market!r}")

    base_url = _BINANCE_TESTNET_BASE_URL if testnet else _BINANCE_PROD_BASE_URL
    time_base_url = (
        (_BINANCE_FUTURES_TESTNET_BASE_URL if testnet else _BINANCE_FUTURES_PROD_BASE_URL)
        if market == "futures"
        else base_url
    )
    clock_fn = clock or time.time
    headers = {
        "X-MBX-APIKEY": api_key,
        "Accept": "application/json",
    }

    def _current_local_ms() -> int:
        return int(clock_fn() * 1000) if timestamp_ms is None else int(timestamp_ms)

    def _fetch_restrictions(ts_ms: int) -> dict[str, Any]:
        query = f"timestamp={ts_ms}&recvWindow=5000"
        signature = hmac.new(
            api_secret.encode("utf-8"),
            query.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        url = f"{base_url}/sapi/v1/account/apiRestrictions?{query}&signature={signature}"
        return _call_preflight_transport(
            url,
            headers,
            transport=transport,
            timeout=timeout,
            api_key=api_key,
            api_secret=api_secret,
        )

    if pre_sync:
        offset_ms = sync_binance_server_time(
            time_base_url,
            market=market,
            transport=transport,
            timeout=timeout,
            clock=clock_fn,
            timestamp_ms=timestamp_ms,
            api_key=api_key,
            api_secret=api_secret,
        )
    elif timestamp_ms is None:
        cached = get_cached_time_offset_ms(time_base_url)
        offset_ms = cached if cached is not None else 0
    else:
        offset_ms = 0

    try:
        payload = _fetch_restrictions(_current_local_ms() + offset_ms)
    except CanonicalBrokerError as exc:
        if not _is_binance_timestamp_error(exc):
            raise
        synced_offset_ms = sync_binance_server_time(
            time_base_url,
            market=market,
            transport=transport,
            timeout=timeout,
            clock=clock_fn,
            timestamp_ms=timestamp_ms,
            api_key=api_key,
            api_secret=api_secret,
        )
        payload = _fetch_restrictions(_current_local_ms() + synced_offset_ms)

    return validate_key_permissions_payload("binance", payload)


__all__ = [
    "KeyClassification",
    "WithdrawPermissionForbiddenError",
    "KeyPermissionReport",
    "validate_key_permissions_payload",
    "verify_binance_key_permissions",
    "sync_binance_server_time",
    "clear_time_offset_cache",
    "get_cached_time_offset_ms",
]
