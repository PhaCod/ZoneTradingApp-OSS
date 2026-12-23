"""Read-only Alpaca US Equities & ETFs market data provider (pure stdlib).

Provides OHLCV bars, latest quotes/trades, fractional metadata, and extended-hours
or ``last_close`` fallback when US markets (NYSE/NASDAQ) are closed (never returns 0
when closed). Uses canonical ``alpaca:stock:{SYMBOL}`` keys so US tickers such as
``VNM`` (VanEck Vietnam ETF on NYSE Arca) never collide with Vietnamese equities
such as ``dnse:stock:VNM`` (Vinamilk on HOSE).
"""

from __future__ import annotations

import json
import os
import re
import socket
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from typing import Any

from BE.market_data.ohlc_bridge import normalize_candles
from BE.market_data.provider import (
    Capabilities,
    ProviderUnavailable,
    SymbolNotFound,
    UnsupportedTimeframe,
)
from zonetrading_sdk.connectors.alpaca import (
    ALPACA_DATA_URL,
    ALPACA_PAPER_URL,
    HttpTransport,
    strip_alpaca_symbol,
)
from zonetrading_sdk.connectors.resilience import (
    ProviderCircuitBreaker,
    WeightAwareRateLimiter,
)
from zonetrading_sdk.errors import BrokerUnavailableError, RateLimitedError

TIMEOUT_SECONDS = 10.0
TICK_CACHE_SECONDS = 2.0
SYMBOL_CACHE_SECONDS = 3600.0
LOGO_URL = "https://www.google.com/s2/favicons?domain=alpaca.markets&sz=64"
SESSION_TIMEZONE = "America/New_York"

_TIMEFRAMES: dict[str, tuple[str, int]] = {
    "1m": ("1Min", 60),
    "5m": ("5Min", 300),
    "15m": ("15Min", 900),
    "30m": ("30Min", 1800),
    "1h": ("1Hour", 3600),
    "4h": ("4Hour", 14400),
    "1d": ("1Day", 86400),
    "1w": ("1Week", 604800),
}
_TICKER_RE = re.compile(r"^[A-Z0-9][A-Z0-9.\-]{0,15}$")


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


def _iso_seconds(seconds: int) -> str:
    return datetime.fromtimestamp(seconds, tz=timezone.utc).isoformat()


def _parse_iso_seconds(value: Any) -> int:
    if isinstance(value, (int, float)):
        num = int(value)
        return num // 1000 if num > 10_000_000_000 else num
    text = str(value or "").strip()
    if not text:
        return 0
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    dt = datetime.fromisoformat(text)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp())


def _parse_iso_ms(value: Any) -> int:
    if isinstance(value, (int, float)):
        num = int(value)
        return num if num > 10_000_000_000 else num * 1000
    text = str(value or "").strip()
    if not text:
        return 0
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    dt = datetime.fromisoformat(text)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1000)


class AlpacaMarketDataProvider:
    """Alpaca US Equities & ETFs market data adapter (OHLCV, quotes, last_close fallback)."""

    id = "alpaca"
    label = "Alpaca US Equities"

    def __init__(
        self,
        *,
        api_key: str | None = None,
        api_secret: str | None = None,
        data_url: str = ALPACA_DATA_URL,
        trading_url: str = ALPACA_PAPER_URL,
        feed: str = "iex",
        enabled: bool = True,
        timeout: float = TIMEOUT_SECONDS,
        transport: HttpTransport | None = None,
        clock: Callable[[], float] | None = None,
        rate_limiter: WeightAwareRateLimiter | None = None,
        circuit_breaker: ProviderCircuitBreaker | None = None,
    ) -> None:
        self._api_key = str(
            api_key if api_key is not None else os.getenv("ALPACA_API_KEY", "")
        )
        self._api_secret = str(
            api_secret if api_secret is not None else os.getenv("ALPACA_API_SECRET", "")
        )
        self._data_url = str(data_url or ALPACA_DATA_URL).rstrip("/")
        self._trading_url = str(trading_url or ALPACA_PAPER_URL).rstrip("/")
        self._feed = str(feed or "iex").strip().lower()
        self._enabled = bool(enabled)
        self._timeout = max(1.0, float(timeout))
        self._transport: HttpTransport = transport or _default_transport
        self._clock: Callable[[], float] = clock or time.time
        self._lock = threading.RLock()
        self._symbols: tuple[float, list[dict[str, Any]]] | None = None
        self._ticks: dict[str, tuple[float, dict[str, Any]]] = {}
        self._last_error: str | None = None
        self.rate_limiter = rate_limiter or WeightAwareRateLimiter(
            self.id, weight_limit_per_min=200
        )
        self.circuit_breaker = circuit_breaker or ProviderCircuitBreaker(self.id)

    def timeframes(self) -> frozenset[str]:
        return frozenset(_TIMEFRAMES)

    def capabilities(self) -> Capabilities:
        return Capabilities(
            has_volume=True,
            volume_kind="real",
            has_bid_ask=True,
            has_ticks=False,
            has_depth=False,
            has_footprint=False,
            trading_supported=False,
            paper_supported=False,
            timeframes=self.timeframes(),
        )

    def available(self) -> bool:
        return self._enabled

    def _headers(self) -> dict[str, str]:
        headers = {"Accept": "application/json"}
        if self._api_key and self._api_secret:
            headers["APCA-API-KEY-ID"] = self._api_key
            headers["APCA-API-SECRET-KEY"] = self._api_secret
        return headers

    def _get_json(
        self,
        base_url: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
    ) -> Any:
        if not self._enabled:
            raise ProviderUnavailable(f"{self.label} is disabled.")
        try:
            self.circuit_breaker.before_call()
            self.rate_limiter.acquire(1)
        except RateLimitedError as exc:
            self._last_error = "rate_limited"
            raise ProviderUnavailable(
                f"{self.label} rate limit reached.", code="rate_limited"
            ) from exc
        except BrokerUnavailableError as exc:
            self._last_error = "circuit_open"
            raise ProviderUnavailable(f"{self.label} is unavailable.") from exc

        url = f"{base_url.rstrip('/')}{path}"
        if params:
            clean = [(str(k), str(v)) for k, v in params.items() if v is not None]
            if clean:
                url = f"{url}?{urllib.parse.urlencode(clean)}"

        try:
            status_code, resp_headers, body = self._transport(
                "GET", url, self._headers(), None, self._timeout
            )
        except (
            TimeoutError,
            socket.timeout,
            urllib.error.URLError,
            ConnectionError,
            OSError,
        ) as exc:
            self._last_error = type(exc).__name__
            self.circuit_breaker.record_failure()
            raise ProviderUnavailable(f"{self.label} is unavailable.") from exc

        if status_code == 404:
            raise SymbolNotFound(f"Unknown {self.label} symbol.")
        if status_code == 429:
            self._last_error = "rate_limited"
            self.rate_limiter.observe_headers(resp_headers, status_code=429)
            raise ProviderUnavailable(
                f"{self.label} rate limit reached.", code="rate_limited"
            )
        if not (200 <= status_code < 300):
            self._last_error = f"http_{status_code}"
            if status_code >= 500:
                self.circuit_breaker.record_failure()
            raise ProviderUnavailable(f"{self.label} request failed ({status_code}).")

        self.circuit_breaker.record_success()
        self._last_error = None
        if not body or not body.strip():
            return {}
        try:
            return json.loads(body)
        except ValueError as exc:
            self._last_error = "invalid_json"
            raise ProviderUnavailable(f"{self.label} returned invalid JSON.") from exc

    def _resolve_ticker(self, code: str) -> str:
        raw = str(code or "").strip()
        if not raw:
            raise SymbolNotFound(f"Unknown {self.label} symbol.")
        try:
            ticker = strip_alpaca_symbol(raw)
        except Exception as exc:
            raise SymbolNotFound(f"Unknown {self.label} symbol.") from exc
        if not _TICKER_RE.match(ticker):
            raise SymbolNotFound(f"Unknown {self.label} symbol.")
        return ticker

    def list_symbols(self) -> list[dict[str, Any]]:
        if not self._enabled:
            raise ProviderUnavailable(f"{self.label} is disabled.")
        with self._lock:
            cached = self._symbols
        if cached and time.monotonic() - cached[0] < SYMBOL_CACHE_SECONDS:
            return cached[1]

        rows = self._get_json(
            self._trading_url,
            "/v2/assets",
            params={"status": "active", "asset_class": "us_equity"},
        )
        if not isinstance(rows, list):
            raise ProviderUnavailable(f"{self.label} returned invalid asset list.")

        result: list[dict[str, Any]] = []
        seen: set[str] = set()
        for row in rows:
            if not isinstance(row, dict):
                continue
            if row.get("tradable") is False:
                continue
            sym = str(row.get("symbol") or "").strip().upper()
            if not sym or not _TICKER_RE.match(sym) or sym in seen:
                continue
            seen.add(sym)
            fractionable = bool(row.get("fractionable", True))
            exchange = str(row.get("exchange") or "NYSE").upper()
            code = f"stock:{sym}"
            result.append(
                {
                    "id": f"alpaca:{code}",
                    "name": code,
                    "code": code,
                    "source": self.id,
                    "sourceLabel": self.label,
                    "displayName": str(row.get("name") or sym),
                    "category": "US_STOCK",
                    "assetClass": "us_stock",
                    "exchange": exchange,
                    "currency": "USD",
                    "tickSize": 0.01,
                    "digits": 2,
                    "minLot": 0.0001 if fractionable else 1.0,
                    "lotStep": 0.0001 if fractionable else 1.0,
                    "fractional": fractionable,
                    "isActive": True,
                    "volumeKind": "real",
                    "tradable": False,
                    "sessionTimezone": SESSION_TIMEZONE,
                    "tradingHoursStart": "09:30",
                    "tradingHoursEnd": "16:00",
                    "extendedHours": True,
                    "logoUrl": LOGO_URL,
                    "tags": ["us_stock", exchange.lower()],
                }
            )

        with self._lock:
            self._symbols = (time.monotonic(), result)
        return result

    def get_candles(
        self,
        code: str,
        timeframe: str,
        *,
        limit: int,
        from_ms: int | None,
        to_ms: int | None,
        strict: bool,
    ) -> dict[str, Any]:
        name = timeframe.lower()
        tf_entry = _TIMEFRAMES.get(name)
        if tf_entry is None:
            raise UnsupportedTimeframe(f"Unsupported timeframe: {timeframe}")
        alpaca_tf, tf_sec = tf_entry
        ticker = self._resolve_ticker(code)
        limit = max(1, min(int(limit), 10_000))

        params: dict[str, Any] = {
            "timeframe": alpaca_tf,
            "limit": limit,
            "feed": self._feed,
            "adjustment": "raw",
        }
        if from_ms is not None:
            params["start"] = _iso_seconds(int(from_ms) // 1000)
        if to_ms is not None:
            params["end"] = _iso_seconds(int(to_ms) // 1000)

        data = self._get_json(
            self._data_url,
            f"/v2/stocks/{urllib.parse.quote(ticker)}/bars",
            params=params,
        )
        raw_bars = data.get("bars") if isinstance(data, dict) else None
        if raw_bars is None:
            raw_bars = []
        if not isinstance(raw_bars, list):
            raise ProviderUnavailable(f"{self.label} returned invalid bars.")

        candles: list[dict[str, Any]] = []
        for bar in raw_bars:
            if not isinstance(bar, dict):
                continue
            ts_sec = _parse_iso_seconds(bar.get("t"))
            if ts_sec <= 0:
                continue
            candles.append(
                {
                    "time": ts_sec,
                    "timestamp": _iso_seconds(ts_sec),
                    "open": float(bar.get("o", 0.0)),
                    "high": float(bar.get("h", 0.0)),
                    "low": float(bar.get("l", 0.0)),
                    "close": float(bar.get("c", 0.0)),
                    "volume": float(bar.get("v", 0.0) or 0.0),
                }
            )

        candles = normalize_candles(candles, source=self.id, timeframe=name)
        if from_ms is None:
            candles = candles[-limit:]
        if strict and from_ms is not None and to_ms is not None:
            candles = [b for b in candles if from_ms <= b["time"] * 1000 < to_ms]
        # Exact code preservation contract
        return {"symbol": code, "timeframe": name, "candles": candles}

    def _fetch_snapshot_quote(self, ticker: str) -> dict[str, Any]:
        snap = self._get_json(
            self._data_url,
            f"/v2/stocks/{urllib.parse.quote(ticker)}/snapshot",
            params={"feed": self._feed},
        )
        if not isinstance(snap, dict):
            raise ProviderUnavailable(f"{self.label} returned invalid snapshot.")

        latest_quote = snap.get("latestQuote") if isinstance(snap.get("latestQuote"), dict) else {}
        latest_trade = snap.get("latestTrade") if isinstance(snap.get("latestTrade"), dict) else {}
        daily_bar = snap.get("dailyBar") if isinstance(snap.get("dailyBar"), dict) else {}
        prev_bar = snap.get("prevDailyBar") if isinstance(snap.get("prevDailyBar"), dict) else {}

        bid = float(latest_quote.get("bp") or 0.0)
        ask = float(latest_quote.get("ap") or 0.0)
        last_trade = float(latest_trade.get("p") or 0.0)
        daily_close = float(daily_bar.get("c") or 0.0)
        prev_close = float(prev_bar.get("c") or 0.0)

        market_closed = False
        price_source = "live_quote"

        if bid > 0.0 and ask > 0.0:
            last = last_trade if last_trade > 0.0 else (bid + ask) / 2.0
            ts_ms = _parse_iso_ms(latest_quote.get("t") or latest_trade.get("t"))
        else:
            # Closed-market / extended-hours fallback: NEVER return 0 when closed!
            market_closed = True
            fallback_price = (
                last_trade
                if last_trade > 0.0
                else (daily_close if daily_close > 0.0 else prev_close)
            )
            if fallback_price <= 0.0:
                # Final fallback: fetch latest 1d bar
                bars_payload = self.get_candles(
                    f"stock:{ticker}",
                    "1d",
                    limit=1,
                    from_ms=None,
                    to_ms=None,
                    strict=False,
                )
                bars = bars_payload.get("candles") or []
                if bars:
                    fallback_price = float(bars[-1]["close"])
            if fallback_price <= 0.0:
                raise ProviderUnavailable(f"{self.label} has no price for {ticker}.")
            price_source = "extended_hours" if last_trade > 0.0 else "last_close"
            bid = fallback_price
            ask = fallback_price
            last = fallback_price
            ts_ms = _parse_iso_ms(
                latest_trade.get("t") or daily_bar.get("t") or prev_bar.get("t")
            )

        if ts_ms <= 0:
            ts_ms = int(self._clock() * 1000)

        return {
            "bid": bid,
            "ask": ask,
            "last": last,
            "lastClose": prev_close if prev_close > 0.0 else (daily_close if daily_close > 0.0 else last),
            "marketClosed": market_closed,
            "priceSource": price_source,
            "occurredAt": ts_ms,
        }

    def _cached_tick(self, ticker: str) -> dict[str, Any]:
        now = time.monotonic()
        with self._lock:
            cached = self._ticks.get(ticker)
        if cached and now - cached[0] < TICK_CACHE_SECONDS:
            return cached[1]
        value = self._fetch_snapshot_quote(ticker)
        with self._lock:
            self._ticks[ticker] = (now, value)
            while len(self._ticks) > 256:
                self._ticks.pop(next(iter(self._ticks)))
        return value

    def get_tick(self, code: str) -> dict[str, Any]:
        ticker = self._resolve_ticker(code)
        value = self._cached_tick(ticker)
        seconds = value["occurredAt"] // 1000
        return {
            "symbol": code,
            "bid": value["bid"],
            "ask": value["ask"],
            "last": value["last"],
            "lastClose": value["lastClose"],
            "marketClosed": value["marketClosed"],
            "priceSource": value["priceSource"],
            "time": seconds,
            "timeMsc": value["occurredAt"],
            "timestamp": _iso_seconds(seconds),
            "timeSchemaVersion": 2,
        }

    def snapshot_ticks(self, codes: set[str]) -> dict[str, dict[str, Any]]:
        if not self._enabled:
            return {}
        result: dict[str, dict[str, Any]] = {}
        last_unavailable: ProviderUnavailable | None = None
        for code in codes:
            try:
                ticker = self._resolve_ticker(code)
                quote = self._cached_tick(ticker)
                result[code] = {
                    "bid": quote["bid"],
                    "ask": quote["ask"],
                    "last": quote["last"],
                    "lastClose": quote["lastClose"],
                    "marketClosed": quote["marketClosed"],
                    "priceSource": quote["priceSource"],
                    "occurredAt": quote["occurredAt"],
                }
            except ProviderUnavailable as error:
                last_unavailable = error
                continue
            except SymbolNotFound:
                continue
        if codes and not result and last_unavailable is not None:
            raise last_unavailable
        return result

    def health(self) -> dict[str, Any]:
        if not self._enabled:
            return {"ok": False, "status": "unavailable", "reason": "disabled"}
        return {
            "ok": self._last_error is None,
            "status": "available" if self._last_error is None else "degraded",
            "lastError": self._last_error,
            "feed": self._feed,
            "circuitBreaker": self.circuit_breaker.snapshot(),
            "rateLimiter": self.rate_limiter.snapshot(),
        }


__all__ = ["AlpacaMarketDataProvider"]
