"""Read-only Vietnamese market data: HOSE/HNX/UPCoM stocks, indices, VN30 futures.

Two keyless public endpoints on fixed official hosts, called through the
provider-local HTTPS opener (IPv4 preferred, bounded connects, hostname/SNI and
certificate verification preserved):

* bars: DNSE/Entrade chart API (``services.entrade.com.vn``), the history that
  DNSE's own web chart reads;
* listed stock codes: VNDirect's finfo API (``api-finfo.vndirect.com.vn``).

The provider never trades and never fabricates data. Stock prices arrive in
thousands of VND and are published in VND, the unit the exchanges quote; index
and futures points are unchanged. There is no order book, no bid/ask and no
trade tape, so depth/footprint stay unavailable; the latest quote is the close
of the newest one-minute bar. Any upstream failure raises ``ProviderUnavailable``.
"""

from __future__ import annotations

import json
import re
import threading
import time
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request

from BE.market_data.ohlc_bridge import normalize_candles
from BE.market_data.provider import (
    Capabilities,
    ProviderUnavailable,
    SymbolNotFound,
    UnsupportedTimeframe,
)

TIMEOUT_SECONDS = 10
TICK_CACHE_SECONDS = 5.0
SYMBOL_CACHE_SECONDS = 6 * 3600.0
MAX_PAGES = 4
CHART_HOST = "services.entrade.com.vn"
CHART_PATH = "/chart-api/v2/ohlcs"
LIST_HOST = "api-finfo.vndirect.com.vn"
LIST_PATH = "/v4/stocks"
LOGO_URL = "https://www.google.com/s2/favicons?domain=dnse.com.vn&sz=64"
SESSION_TIMEZONE = "Asia/Ho_Chi_Minh"
_CODE = re.compile(r"^[A-Z0-9]{2,12}$")
_MINUTE = 60
_DAY = 86_400
_WEEK = 7 * _DAY
# 1970-01-05 was a Monday: weekly buckets start on Monday 00:00 UTC.
_MONDAY = 4 * _DAY
# Chart timeframe -> (DNSE resolution, its seconds, bars combined).
_TIMEFRAMES: dict[str, tuple[str, int, int]] = {
    "1m": ("1", _MINUTE, 1),
    "2m": ("1", _MINUTE, 2),
    "3m": ("1", _MINUTE, 3),
    "5m": ("5", 5 * _MINUTE, 1),
    "10m": ("5", 5 * _MINUTE, 2),
    "15m": ("15", 15 * _MINUTE, 1),
    "30m": ("30", 30 * _MINUTE, 1),
    "1h": ("1H", 3600, 1),
    "2h": ("1H", 3600, 2),
    "4h": ("1H", 3600, 4),
    "1d": ("1D", _DAY, 1),
    "1w": ("1D", _DAY, 7),
}
# The market trades about 4.5 h on 5 of 7 days: calendar spans per wanted bar.
_INTRADAY_SPAN = 8
_DAILY_SPAN = 2

INDICES = (
    ("VNINDEX", "VN-Index", "HOSE"),
    ("VN30", "VN30 Index", "HOSE"),
    ("VN100", "VN100 Index", "HOSE"),
    ("HNX", "HNX-Index", "HNX"),
    ("HNX30", "HNX30 Index", "HNX"),
    ("UPCOM", "UPCoM-Index", "UPCOM"),
)
FUTURES = (
    ("VN30F1M", "VN30 futures, front month"),
    ("VN30F2M", "VN30 futures, next month"),
    ("VN30F1Q", "VN30 futures, front quarter"),
    ("VN30F2Q", "VN30 futures, next quarter"),
)


def _default_urlopen(request: Request, timeout: float) -> Any:
    from BE.chart_assistant_transport import provider_urlopen

    return provider_urlopen(request, timeout)


def _iso(seconds: int) -> str:
    return datetime.fromtimestamp(seconds, tz=timezone.utc).isoformat()


_ICT_OFFSET = 7 * 3600


def _bucket(seconds: int, size: int) -> int:
    if size == _WEEK:
        # Group by Monday 00:00 ICT (UTC+7), anchored to Monday 00:00 UTC bar date.
        return (seconds + _ICT_OFFSET - _MONDAY) // _WEEK * _WEEK + _MONDAY
    if size in (2 * 3600, 4 * 3600):
        return (seconds + _ICT_OFFSET) // size * size - _ICT_OFFSET
    return seconds // size * size


class VnStockProvider:
    id = "vn-stock"
    label = "VN Stocks"

    def __init__(
        self,
        *,
        enabled: bool = True,
        urlopen: Callable[[Request, float], Any] | None = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._enabled = enabled
        self._urlopen = urlopen or _default_urlopen
        self._clock = clock
        self._lock = threading.Lock()
        self._symbols: tuple[float, list[dict[str, Any]]] | None = None
        self._kinds: dict[str, str] = {}
        self._ticks: dict[str, tuple[float, dict[str, Any]]] = {}
        self._last_error: str | None = None
        self._blocked_until: float = 0.0

    # -- contract ----------------------------------------------------------------

    def timeframes(self) -> frozenset[str]:
        return frozenset(_TIMEFRAMES)

    def capabilities(self) -> Capabilities:
        return Capabilities(
            has_volume=True,
            volume_kind="real",
            has_bid_ask=False,
            has_ticks=False,
            has_depth=False,
            has_footprint=False,
            trading_supported=False,
            paper_supported=False,
            timeframes=self.timeframes(),
        )

    def available(self) -> bool:
        return self._enabled

    # -- transport -----------------------------------------------------------------

    def _get(self, host: str, path: str, params: dict[str, Any]) -> Any:
        if not self._enabled:
            raise ProviderUnavailable(f"{self.label} is disabled.")
        now = self._clock()
        if now < self._blocked_until:
            raise ProviderUnavailable(
                f"{self.label} rate limit reached.", code="rate_limited"
            )
        request = Request(
            f"https://{host}{path}?{urlencode(params)}",
            headers={"Accept": "application/json", "User-Agent": "ZoneTrading"},
        )
        try:
            with self._urlopen(request, TIMEOUT_SECONDS) as response:
                value = json.loads(response.read().decode("utf-8"))
        except HTTPError as error:
            self._last_error = f"HTTP{error.code}"
            if error.code == 400:
                raise SymbolNotFound(f"Unknown {self.label} symbol.") from error
            if error.code == 429:
                retry_after = 30.0
                headers = getattr(error, "headers", None)
                raw_retry = headers.get("Retry-After") if headers else None
                if raw_retry is not None:
                    try:
                        retry_after = max(1.0, min(300.0, float(raw_retry)))
                    except (TypeError, ValueError):
                        retry_after = 30.0
                self._blocked_until = self._clock() + retry_after
                raise ProviderUnavailable(
                    f"{self.label} rate limit reached.", code="rate_limited"
                ) from error
            raise ProviderUnavailable(f"{self.label} is unavailable.") from error
        except Exception as error:
            # Never echo upstream bodies; keep a machine-readable class only.
            self._last_error = type(error).__name__
            raise ProviderUnavailable(f"{self.label} is unavailable.") from error
        self._last_error = None
        return value

    def _code(self, code: str) -> str:
        normalized = code.strip().upper()
        if not _CODE.match(normalized):
            raise SymbolNotFound(f"Unknown {self.label} symbol.")
        return normalized

    # -- symbols ---------------------------------------------------------------------

    def _row(
        self,
        code: str,
        kind: str,
        *,
        display: str,
        category: str,
        floor: str,
        tick: float,
        digits: int,
    ) -> dict[str, Any]:
        return {
            "id": f"{self.id}:{code}",
            "name": code,
            "tickSize": tick,
            "isActive": True,
            "source": self.id,
            "code": code,
            "digits": digits,
            "volumeKind": "real",
            "tradable": False,
            "sessionTimezone": SESSION_TIMEZONE,
            "tradingHoursStart": "09:00",
            "tradingHoursEnd": "15:00",
            "market": kind,
            "sourceLabel": self.label,
            "logoUrl": LOGO_URL,
            "displayName": display,
            "category": category,
            "tags": [floor] if floor else [],
        }

    def _stock_rows(self) -> list[dict[str, Any]]:
        value = self._get(
            LIST_HOST,
            LIST_PATH,
            {"q": "type:STOCK~status:LISTED", "size": 3000},
        )
        rows = value.get("data") if isinstance(value, dict) else None
        if not isinstance(rows, list):
            raise ProviderUnavailable(f"{self.label} returned an invalid symbol list.")
        return rows

    def list_symbols(self) -> list[dict[str, Any]]:
        with self._lock:
            cached = self._symbols
        if cached and time.monotonic() - cached[0] < SYMBOL_CACHE_SECONDS:
            return cached[1]
        result = [
            self._row(
                code,
                "index",
                display=name,
                category="Indices",
                floor=floor,
                tick=0.01,
                digits=2,
            )
            for code, name, floor in INDICES
        ]
        result += [
            self._row(
                code,
                "derivative",
                display=name,
                category="Indices",
                floor="HNX",
                tick=0.1,
                digits=1,
            )
            for code, name in FUTURES
        ]
        reserved = {row["code"] for row in result}
        stocks = []
        try:
            listed = self._stock_rows()
        except ProviderUnavailable:
            # Indices and futures stay usable while the stock list is unreachable;
            # do not cache the partial list so the next request retries.
            listed = None
        for item in listed or ():
            if not isinstance(item, dict):
                continue
            code = str(item.get("code", "")).upper()
            if not _CODE.match(code) or code in reserved:
                continue
            name = item.get("shortName") or item.get("companyName") or code
            stocks.append(
                self._row(
                    code,
                    "stock",
                    display=f"{code} · {name}",
                    category="Stocks",
                    floor=str(item.get("floor") or "").upper(),
                    tick=10.0,
                    digits=0,
                )
            )
        stocks.sort(key=lambda row: row["code"])
        result += stocks
        kinds = {row["code"]: row["market"] for row in result}
        with self._lock:
            self._kinds = kinds
            if listed is not None:
                self._symbols = (time.monotonic(), result)
        return result

    def _kind(self, code: str) -> str:
        with self._lock:
            kind = self._kinds.get(code)
        if kind is None:
            try:
                self.list_symbols()
            except ProviderUnavailable:
                pass
            with self._lock:
                kind = self._kinds.get(code)
        if kind is None:
            if code in {item[0] for item in INDICES}:
                return "index"
            if code in {item[0] for item in FUTURES}:
                return "derivative"
            return "stock"
        return kind

    # -- candles ---------------------------------------------------------------------

    def _bars(self, kind: str, code: str, resolution: str, start: int, end: int):
        value = self._get(
            CHART_HOST,
            f"{CHART_PATH}/{kind}",
            {"from": start, "to": end, "symbol": code, "resolution": resolution},
        )
        if not isinstance(value, dict):
            raise ProviderUnavailable(f"{self.label} returned invalid candles.")
        columns = [value.get(key) for key in ("t", "o", "h", "l", "c", "v")]
        # DNSE answers null columns outside its retention (about 90 days of
        # intraday stock bars): that range simply has no history.
        if all(column is None for column in columns):
            return []
        if not all(isinstance(column, list) for column in columns):
            raise ProviderUnavailable(f"{self.label} returned invalid candles.")
        scale = 1000.0 if kind == "stock" else 1.0
        bars = []
        for t, o, h, l, c, v in zip(*columns):
            try:
                seconds = int(t)
                prices = [float(x) * scale for x in (o, h, l, c)]
                volume = float(v or 0)
            except (TypeError, ValueError):
                continue
            if scale != 1.0:
                prices = [round(x, 2) for x in prices]
            if min(prices) <= 0:
                continue
            bars.append((seconds, *prices, volume))
        return bars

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
        spec = _TIMEFRAMES.get(name)
        if spec is None:
            raise UnsupportedTimeframe(f"Unsupported timeframe: {timeframe}")
        resolution, unit, factor = spec
        normalized = self._code(code)
        kind = self._kind(normalized)
        limit = max(1, int(limit))
        size = unit * factor if name != "1w" else _WEEK
        end = int(to_ms) // 1000 if to_ms is not None else int(self._clock()) + 60
        rows: dict[int, tuple] = {}
        if from_ms is not None:
            start = _bucket(int(from_ms) // 1000, size)
            for bar in self._bars(kind, normalized, resolution, start, end):
                rows[bar[0]] = bar
        else:
            # A trading week has five daily bars.
            want = limit * (5 if name == "1w" else factor)
            span = unit * want * (_DAILY_SPAN if unit >= _DAY else _INTRADAY_SPAN)
            # Cover at least a long holiday so a short request still reaches a session.
            span = max(span, 10 * _DAY)
            upper = end
            for _ in range(MAX_PAGES):
                lower = max(0, upper - span)
                page = self._bars(kind, normalized, resolution, lower, upper)
                for bar in page:
                    rows[bar[0]] = bar
                # An empty page after data means the listing's history has ended.
                if len(rows) >= want + factor or (rows and not page) or lower == 0:
                    break
                upper = lower
                span *= 2
        candles: dict[int, dict[str, Any]] = {}
        for seconds, o, h, l, c, v in (rows[key] for key in sorted(rows)):
            if seconds >= end:
                continue
            start_s = _bucket(seconds, size) if factor > 1 else seconds
            bar = candles.get(start_s)
            if bar is None:
                candles[start_s] = {
                    "time": start_s,
                    "timestamp": _iso(start_s),
                    "open": o,
                    "high": h,
                    "low": l,
                    "close": c,
                    "volume": v,
                }
            else:
                bar["high"] = max(bar["high"], h)
                bar["low"] = min(bar["low"], l)
                bar["close"] = c
                bar["volume"] += v
        result = [candles[key] for key in sorted(candles)]
        result = normalize_candles(result, source=self.id, timeframe=name)
        if from_ms is None:
            result = result[-limit:]
        if strict and from_ms is not None and to_ms is not None:
            result = [bar for bar in result if from_ms <= bar["time"] * 1000 < to_ms]
        return {"symbol": normalized, "timeframe": name, "candles": result}

    # -- quotes ------------------------------------------------------------------------

    def _cached_tick(self, code: str) -> dict[str, Any]:
        now = time.monotonic()
        with self._lock:
            cached = self._ticks.get(code)
        if cached and now - cached[0] < TICK_CACHE_SECONDS:
            return cached[1]
        end = int(self._clock()) + 60
        kind = self._kind(code)
        bars = self._bars(kind, code, "1", end - _DAY, end)
        if not bars:
            # Weekend or holiday: the last session is a few days back.
            bars = self._bars(kind, code, "1", end - 6 * _DAY, end - _DAY)
        if not bars:
            raise ProviderUnavailable(f"{self.label} has no recent trade for {code}.")
        seconds, *_rest, close, _volume = bars[-1]
        value = {"last": close, "occurredAt": seconds * 1000}
        with self._lock:
            self._ticks[code] = (now, value)
            while len(self._ticks) > 256:
                self._ticks.pop(next(iter(self._ticks)))
        return value

    def get_tick(self, code: str) -> dict[str, Any]:
        normalized = self._code(code)
        value = self._cached_tick(normalized)
        seconds = value["occurredAt"] // 1000
        # No order book is published: bid/ask mirror the last traded price.
        return {
            "symbol": normalized,
            "bid": value["last"],
            "ask": value["last"],
            "last": value["last"],
            "time": seconds,
            "timeMsc": value["occurredAt"],
            "timestamp": _iso(seconds),
            "timeSchemaVersion": 2,
        }

    def snapshot_ticks(self, codes: set[str]) -> dict[str, dict[str, Any]]:
        result = {}
        last_unavailable: ProviderUnavailable | None = None
        for code in codes:
            try:
                value = self._cached_tick(self._code(code))
            except ProviderUnavailable as error:
                last_unavailable = error
                continue
            except SymbolNotFound:
                continue
            result[code] = {
                "bid": value["last"],
                "ask": value["last"],
                "occurredAt": value["occurredAt"],
            }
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
        }
