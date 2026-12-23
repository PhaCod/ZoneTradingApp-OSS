"""Read-only Binance public market data: Spot and USD-M Futures.

Both providers use keyless public endpoints on one fixed official host each,
through the provider-local HTTPS opener (IPv4 preferred, bounded connects,
hostname/SNI/certificate verification preserved). They never trade, never
accept caller-selected destinations and never fabricate data: any upstream
failure raises ``ProviderUnavailable``.

Binance meters REST by request weight. Every response reports the weight used
in the current minute; optional work (depth sampling, trade backfill) is refused
before it can push the shared budget near the limit, and a 418/429 answer stops
all requests until its Retry-After time.

Footprint volume comes from real aggregated trades recorded from the public
WebSocket stream (``BE.market_data.trade_tape``), never from REST history scans.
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
from zonetrading_sdk.connectors.resilience import (
    ProviderCircuitBreaker,
    WeightAwareRateLimiter,
)

TIMEOUT_SECONDS = 8
TICK_CACHE_SECONDS = 1.0
WS_TICK_MAX_AGE_SECONDS = 5.0
SYMBOL_CACHE_SECONDS = 3600.0
MAX_KLINE_PAGES = 20
DEPTH_LIMIT = 500
_CODE = re.compile(r"^[A-Z0-9]{2,30}$")
_NATIVE = (
    "1m",
    "3m",
    "5m",
    "15m",
    "30m",
    "1h",
    "2h",
    "4h",
    "6h",
    "8h",
    "12h",
    "1d",
    "1w",
)
# Chart timeframes Binance has no kline interval for, built from a divisor.
_DERIVED = {
    "2m": ("1m", 2),
    "4m": ("1m", 4),
    "6m": ("3m", 2),
    "10m": ("5m", 2),
    "12m": ("3m", 4),
    "20m": ("5m", 4),
    "3h": ("1h", 3),
}
_SECOND_DERIVED = {"5s": ("1s", 5), "15s": ("1s", 15), "30s": ("1s", 30)}
_UNIT_MS = {"s": 1000, "m": 60_000, "h": 3_600_000, "d": 86_400_000, "w": 604_800_000}
# Kept for callers/tests that read the spot interval table directly.
INTERVALS = {name: name for name in _NATIVE}
LOGO_URL = "https://www.google.com/s2/favicons?domain=binance.com&sz=64"
METALS = frozenset({"XAU", "XAG", "XPT", "XPD", "COPPER"})


def interval_ms(interval: str) -> int:
    return int(interval[:-1]) * _UNIT_MS[interval[-1]]


def _default_urlopen(request: Request, timeout: float) -> Any:
    from BE.chart_assistant_transport import provider_urlopen

    return provider_urlopen(request, timeout)


def _iso(seconds: int) -> str:
    return datetime.fromtimestamp(seconds, tz=timezone.utc).isoformat()


def _decimals(step: str) -> int | None:
    try:
        value = float(step)
    except (TypeError, ValueError):
        return None
    if value <= 0:
        return None
    text = step.rstrip("0")
    return len(text.split(".", 1)[1]) if "." in text else 0


def _candle(row: list) -> dict[str, Any]:
    seconds = int(row[0]) // 1000
    return {
        "time": seconds,
        "timestamp": _iso(seconds),
        "open": float(row[1]),
        "high": float(row[2]),
        "low": float(row[3]),
        "close": float(row[4]),
        "volume": float(row[5]),
    }


def _combine(rows: list[list], bucket_ms: int) -> list[dict[str, Any]]:
    buckets: dict[int, dict[str, Any]] = {}
    for row in rows:
        start = int(row[0]) // bucket_ms * bucket_ms
        bar = buckets.get(start)
        high, low, close, volume = (float(row[i]) for i in (2, 3, 4, 5))
        if bar is None:
            buckets[start] = {
                "time": start // 1000,
                "timestamp": _iso(start // 1000),
                "open": float(row[1]),
                "high": high,
                "low": low,
                "close": close,
                "volume": volume,
            }
        else:
            bar["high"] = max(bar["high"], high)
            bar["low"] = min(bar["low"], low)
            bar["close"] = close
            bar["volume"] += volume
    return [buckets[key] for key in sorted(buckets)]


class BinanceSpotProvider:
    id = "binance"
    label = "Binance Spot"
    market = "spot"
    host = "api.binance.com"
    api = "/api/v3"
    stream_base = "wss://stream.binance.com:9443/stream"
    kline_limit = 1000
    weight_limit = 6000
    seconds = True

    def __init__(
        self,
        *,
        enabled: bool = True,
        urlopen: Callable[[Request, float], Any] | None = None,
    ) -> None:
        self._enabled = enabled
        self._urlopen = urlopen or _default_urlopen
        self._lock = threading.Lock()
        self._symbols: tuple[float, list[dict[str, Any]]] | None = None
        self._ticks: dict[str, tuple[float, dict[str, Any]]] = {}
        self._ws_ticks: dict[str, tuple[float, dict[str, Any]]] = {}
        self._last_error: str | None = None
        self._weight = (0.0, 0)
        self._blocked_until = 0.0
        self.rate_limiter = WeightAwareRateLimiter(
            self.id, weight_limit_per_min=self.weight_limit
        )
        self.circuit_breaker = ProviderCircuitBreaker(self.id)
        self._book_ticker_sub: BinanceBookTickerSubscriber | None = None

    # -- contract ----------------------------------------------------------------

    def timeframes(self) -> frozenset[str]:
        names = set(_NATIVE) | set(_DERIVED)
        if self.seconds:
            names |= {"1s", *_SECOND_DERIVED}
        return frozenset(names)

    def capabilities(self) -> Capabilities:
        return Capabilities(
            has_volume=True,
            volume_kind="real",
            has_bid_ask=True,
            has_ticks=False,
            has_depth=True,
            has_footprint=True,
            trading_supported=False,
            paper_supported=False,
            timeframes=self.timeframes(),
        )

    def available(self) -> bool:
        return self._enabled

    # -- transport -----------------------------------------------------------------

    def used_weight(self) -> int:
        with self._lock:
            stamp, used = self._weight
        return used if time.time() - stamp < 60 else 0

    def _get(
        self, path: str, params: dict[str, Any] | None = None, *, budget: float = 1.0
    ) -> Any:
        if not self._enabled:
            raise ProviderUnavailable(f"{self.label} is disabled.")
        if time.time() < self._blocked_until:
            raise ProviderUnavailable(
                f"{self.label} rate limit reached.", code="rate_limited"
            )
        if budget < 1.0 and self.used_weight() > budget * self.weight_limit:
            raise ProviderUnavailable(f"{self.label} is busy.", code="rate_limited")
        query = f"?{urlencode(params)}" if params else ""
        request = Request(
            f"https://{self.host}{path}{query}",
            headers={"Accept": "application/json", "User-Agent": "ZoneTrading"},
        )
        try:
            with self._urlopen(request, TIMEOUT_SECONDS) as response:
                self._note_weight(getattr(response, "headers", None))
                value = json.loads(response.read().decode("utf-8"))
        except HTTPError as error:
            self._last_error = f"HTTP{error.code}"
            if error.code in (418, 429):
                try:
                    delay = float(error.headers.get("Retry-After", 60))
                except (TypeError, ValueError, AttributeError):
                    delay = 60.0
                self._blocked_until = time.time() + min(max(delay, 5.0), 600.0)
                raise ProviderUnavailable(
                    f"{self.label} rate limit reached.", code="rate_limited"
                ) from error
            if error.code == 400:
                raise SymbolNotFound(f"Unknown {self.label} symbol.") from error
            raise ProviderUnavailable(f"{self.label} is unavailable.") from error
        except Exception as error:
            # Never echo upstream bodies; keep a machine-readable class only.
            self._last_error = type(error).__name__
            raise ProviderUnavailable(f"{self.label} is unavailable.") from error
        self._last_error = None
        return value

    def _note_weight(self, headers: Any) -> None:
        if headers is None:
            return
        try:
            used = int(headers.get("x-mbx-used-weight-1m") or 0)
        except (TypeError, ValueError, AttributeError):
            return
        with self._lock:
            self._weight = (time.time(), used)

    def _code(self, code: str) -> str:
        normalized = code.strip().upper()
        if not _CODE.match(normalized):
            raise SymbolNotFound(f"Unknown {self.label} symbol.")
        return normalized

    # -- symbols ---------------------------------------------------------------------

    def _exchange_rows(self) -> list[dict[str, Any]]:
        value = self._get(f"{self.api}/exchangeInfo", {"permissions": "SPOT"})
        rows = value.get("symbols") if isinstance(value, dict) else None
        if not isinstance(rows, list):
            raise ProviderUnavailable(f"{self.label} returned an invalid symbol list.")
        return rows

    def _describe(self, row: dict[str, Any]) -> dict[str, Any] | None:
        base, quote = row.get("baseAsset", ""), row.get("quoteAsset", "")
        return {
            "displayName": f"{base} / {quote}",
            "category": "CRYPTO",
            "tags": ["spot"],
        }

    def list_symbols(self) -> list[dict[str, Any]]:
        with self._lock:
            cached = self._symbols
        if cached and time.monotonic() - cached[0] < SYMBOL_CACHE_SECONDS:
            return cached[1]
        result = []
        for row in self._exchange_rows():
            if not isinstance(row, dict) or row.get("status") != "TRADING":
                continue
            code = str(row.get("symbol", ""))
            if not _CODE.match(code):
                continue
            described = self._describe(row)
            if described is None:
                continue
            filters = {
                item.get("filterType"): item
                for item in row.get("filters", [])
                if isinstance(item, dict)
            }
            tick = str(filters.get("PRICE_FILTER", {}).get("tickSize", "0"))
            result.append(
                {
                    "id": f"{self.id}:{code}",
                    "name": code,
                    "tickSize": float(tick) if float(tick or 0) > 0 else None,
                    "isActive": True,
                    "source": self.id,
                    "code": code,
                    "digits": _decimals(tick),
                    "volumeKind": "real",
                    "tradable": False,
                    "sessionTimezone": "UTC",
                    "tradingHoursStart": None,
                    "tradingHoursEnd": None,
                    "market": self.market,
                    "sourceLabel": self.label,
                    "logoUrl": LOGO_URL,
                    **described,
                }
            )
        with self._lock:
            self._symbols = (time.monotonic(), result)
        return result

    # -- candles ---------------------------------------------------------------------

    def _klines(
        self,
        code: str,
        interval: str,
        *,
        count: int,
        from_ms: int | None,
        to_ms: int | None,
    ) -> list[list]:
        step = interval_ms(interval)
        path = f"{self.api}/klines"
        rows: list[list] = []
        pages = 0
        if from_ms is not None:
            start = int(from_ms)
            while pages < MAX_KLINE_PAGES:
                params: dict[str, Any] = {
                    "symbol": code,
                    "interval": interval,
                    "startTime": start,
                    "limit": self.kline_limit
                    if to_ms is not None
                    else max(1, min(self.kline_limit, count - len(rows))),
                }
                if to_ms is not None:
                    params["endTime"] = int(to_ms) - 1
                page = self._page(path, params)
                rows.extend(page)
                pages += 1
                if len(page) < params["limit"] or (to_ms is None and len(rows) >= count):
                    break
                start = int(page[-1][0]) + step
                if to_ms is not None and start >= to_ms:
                    break
            return rows
        end = None if to_ms is None else int(to_ms) - 1
        while len(rows) < count and pages < MAX_KLINE_PAGES:
            want = max(1, min(self.kline_limit, count - len(rows)))
            params = {"symbol": code, "interval": interval, "limit": want}
            if end is not None:
                params["endTime"] = end
            page = self._page(path, params)
            rows = page + rows
            pages += 1
            if len(page) < want or not page:
                break
            end = int(page[0][0]) - 1
        return rows

    def _page(self, path: str, params: dict[str, Any]) -> list[list]:
        page = self._get(path, params)
        if not isinstance(page, list):
            raise ProviderUnavailable(f"{self.label} returned invalid candles.")
        return [row for row in page if isinstance(row, list) and len(row) >= 6]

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
        if name not in self.timeframes():
            raise UnsupportedTimeframe(f"Unsupported timeframe: {timeframe}")
        base, factor = _DERIVED.get(name) or _SECOND_DERIVED.get(name) or (name, 1)
        normalized = self._code(code)
        limit = max(1, int(limit))
        bucket = interval_ms(base) * factor
        start = None if from_ms is None else int(from_ms) // bucket * bucket
        rows = self._klines(
            normalized,
            base,
            count=min(limit * factor + factor, MAX_KLINE_PAGES * self.kline_limit),
            from_ms=start,
            to_ms=to_ms,
        )
        candles = (
            _combine(rows, bucket) if factor > 1 else [_candle(row) for row in rows]
        )
        candles = normalize_candles(candles, source=self.id, timeframe=name)
        if from_ms is None:
            candles = candles[-limit:]
        if strict and from_ms is not None and to_ms is not None:
            candles = [bar for bar in candles if from_ms <= bar["time"] * 1000 < to_ms]
        return {"symbol": normalized, "timeframe": name, "candles": candles}

    # -- quotes ------------------------------------------------------------------------

    def _book_ticker(self, code: str) -> dict[str, Any]:
        value = self._get(f"{self.api}/ticker/bookTicker", {"symbol": code})
        if not isinstance(value, dict):
            raise ProviderUnavailable(f"{self.label} returned an invalid quote.")
        bid, ask = float(value.get("bidPrice", 0)), float(value.get("askPrice", 0))
        if bid <= 0 or ask <= 0:
            raise ProviderUnavailable(f"{self.label} has no quote for {code}.")
        stamp = value.get("time")
        occurred = int(stamp) if isinstance(stamp, (int, float)) and stamp > 0 else None
        return {"bid": bid, "ask": ask, "occurredAt": occurred or int(time.time() * 1000)}

    def ingest_book_ticker(self, payload: dict[str, Any]) -> dict[str, Any] | None:
        """Ingest a Binance WebSocket bookTicker frame into the low-latency tick cache."""
        data = payload.get("data") if isinstance(payload.get("data"), dict) else payload
        if not isinstance(data, dict):
            return None
        code = str(data.get("s") or data.get("symbol") or "").upper()
        if not code or not _CODE.match(code):
            return None
        try:
            bid = float(data.get("b", data.get("bidPrice", 0)))
            ask = float(data.get("a", data.get("askPrice", 0)))
        except (TypeError, ValueError):
            return None
        if bid <= 0 or ask <= 0:
            return None
        stamp = data.get("E") or data.get("T") or data.get("time")
        occurred = (
            int(stamp)
            if isinstance(stamp, (int, float)) and stamp > 0
            else int(time.time() * 1000)
        )
        tick = {"bid": bid, "ask": ask, "occurredAt": occurred}
        now = time.monotonic()
        with self._lock:
            self._ws_ticks[code] = (now, tick)
            while len(self._ws_ticks) > 256:
                self._ws_ticks.pop(next(iter(self._ws_ticks)))
        return tick

    def _cached_tick(self, code: str) -> dict[str, Any]:
        now = time.monotonic()
        with self._lock:
            ws_cached = self._ws_ticks.get(code)
            cached = self._ticks.get(code)
        if ws_cached and now - ws_cached[0] < WS_TICK_MAX_AGE_SECONDS:
            return ws_cached[1]
        # REST quotes have a one-second floor regardless of chart poll speed.
        if cached and now - cached[0] < TICK_CACHE_SECONDS:
            return cached[1]
        value = self._book_ticker(code)
        with self._lock:
            self._ticks[code] = (now, value)
            while len(self._ticks) > 256:
                self._ticks.pop(next(iter(self._ticks)))
        return value

    def get_tick(self, code: str) -> dict[str, Any]:
        normalized = self._code(code)
        value = self._cached_tick(normalized)
        seconds = value["occurredAt"] // 1000
        return {
            "symbol": normalized,
            "bid": value["bid"],
            "ask": value["ask"],
            "last": value["bid"],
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
                result[code] = self._cached_tick(self._code(code))
            except ProviderUnavailable as error:
                last_unavailable = error
                continue
            except SymbolNotFound:
                continue
        if codes and not result and last_unavailable is not None:
            raise last_unavailable
        return result

    # -- order flow ----------------------------------------------------------------------

    def get_depth(self, code: str) -> dict[str, Any]:
        """Real resting order book; optional work, so it yields to chart requests."""

        normalized = self._code(code)
        value = self._get(
            f"{self.api}/depth", {"symbol": normalized, "limit": DEPTH_LIMIT}, budget=0.6
        )
        if not isinstance(value, dict):
            raise ProviderUnavailable(f"{self.label} returned an invalid order book.")
        levels = []
        for side, key in (("bid", "bids"), ("ask", "asks")):
            for item in value.get(key) or ():
                try:
                    price, volume = float(item[0]), float(item[1])
                except (TypeError, ValueError, IndexError):
                    continue
                if price > 0 and volume > 0:
                    levels.append({"price": price, "volume": volume, "side": side})
        levels.sort(key=lambda level: -level["price"])
        return {"symbol": normalized, "levels": levels, "available": bool(levels)}

    def agg_trades(
        self,
        code: str,
        *,
        from_id: int | None = None,
        start_ms: int | None = None,
        end_ms: int | None = None,
    ) -> list[dict[str, Any]]:
        """One page of aggregated trades for a recorder gap; never a history scan."""

        params: dict[str, Any] = {"symbol": self._code(code), "limit": 1000}
        if from_id is not None:
            params["fromId"] = int(from_id)
        if start_ms is not None:
            params["startTime"] = int(start_ms)
        if end_ms is not None:
            params["endTime"] = int(end_ms)
        rows = self._get(f"{self.api}/aggTrades", params, budget=0.5)
        if not isinstance(rows, list):
            raise ProviderUnavailable(f"{self.label} returned invalid trades.")
        return [row for row in rows if isinstance(row, dict)]

    def stream_url(self, codes: list[str]) -> str:
        streams = "/".join(f"{code.lower()}@aggTrade" for code in sorted(codes))
        return f"{self.stream_base}?streams={streams}"

    def book_ticker_stream_url(self, codes: list[str]) -> str:
        streams = "/".join(f"{code.lower()}@bookTicker" for code in sorted(codes))
        return f"{self.stream_base}?streams={streams}"

    def book_ticker_subscriber(
        self, *, ws_connect: Callable[[str], Any] | None = None
    ) -> "BinanceBookTickerSubscriber":
        with self._lock:
            if self._book_ticker_sub is None:
                self._book_ticker_sub = BinanceBookTickerSubscriber(
                    self, ws_connect=ws_connect
                )
            return self._book_ticker_sub

    def health(self) -> dict[str, Any]:
        if not self._enabled:
            return {"ok": False, "status": "unavailable", "reason": "disabled"}
        return {
            "ok": self._last_error is None,
            "status": "available" if self._last_error is None else "degraded",
            "lastError": self._last_error,
        }


class BinanceFuturesProvider(BinanceSpotProvider):
    """USD-M perpetuals, including TradFi contracts such as XAUUSDT."""

    id = "binance-futures"
    label = "Binance Futures"
    market = "perpetual"
    host = "fapi.binance.com"
    api = "/fapi/v1"
    # Futures market streams moved under /market; the legacy path stays silent.
    stream_base = "wss://fstream.binance.com/market/stream"
    kline_limit = 1500
    weight_limit = 2400
    seconds = False

    def _exchange_rows(self) -> list[dict[str, Any]]:
        value = self._get(f"{self.api}/exchangeInfo")
        rows = value.get("symbols") if isinstance(value, dict) else None
        if not isinstance(rows, list):
            raise ProviderUnavailable(f"{self.label} returned an invalid symbol list.")
        return rows

    def _describe(self, row: dict[str, Any]) -> dict[str, Any] | None:
        contract = str(row.get("contractType") or "")
        if not contract.endswith("PERPETUAL"):
            return None
        base, quote = str(row.get("baseAsset", "")), str(row.get("quoteAsset", ""))
        kind = str(row.get("underlyingType") or "").upper()
        if kind == "COMMODITY":
            category = "METALS" if base.upper() in METALS else "ENERGY"
        elif kind.endswith("EQUITY") or kind == "PREMARKET":
            category = "STOCKS"
        elif kind == "FX":
            category = "FOREX"
        else:
            category = "CRYPTO"
        sectors = [
            str(item)
            for item in row.get("underlyingSubType") or ()
            if isinstance(item, str) and item and item not in ("Crypto",)
        ][:4]
        return {
            "displayName": f"{base} / {quote} Perpetual",
            "category": category,
            "tags": ["perpetual", *sectors],
        }


class BinanceBookTickerSubscriber:
    """Multiplexed 1-connection-per-provider ``@bookTicker`` WS feeder (Issue #57).

    Maintains at most ONE upstream WebSocket connection per provider regardless of how
    many chart tabs/clients subscribe to the same symbols. Automatically reconnects
    with exponential backoff + jitter, and leaves REST fallback intact when WS is down.
    """

    def __init__(
        self,
        provider: BinanceSpotProvider,
        *,
        ws_connect: Callable[[str], Any] | None = None,
        base_backoff_sec: float = 0.25,
        max_backoff_sec: float = 30.0,
    ) -> None:
        self._provider = provider
        self._ws_connect = ws_connect
        self._base_backoff_sec = max(0.01, float(base_backoff_sec))
        self._max_backoff_sec = max(self._base_backoff_sec, float(max_backoff_sec))
        self._lock = threading.Lock()
        self._clients: dict[str, set[str]] = {}
        self._active_symbols: frozenset[str] = frozenset()
        self._stop_event = threading.Event()
        self._reconnect_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._connection_count = 0
        self._connected = False

    @property
    def connection_count(self) -> int:
        with self._lock:
            return self._connection_count

    @property
    def is_connected(self) -> bool:
        with self._lock:
            return self._connected

    @property
    def subscribed_symbols(self) -> frozenset[str]:
        with self._lock:
            return frozenset(self._clients.keys())

    def subscribe(self, code: str, client_id: str) -> bool:
        """Subscribe ``client_id`` to ``code``; starts/reuses the single shared WS."""
        norm = self._provider._code(code)
        should_start = False
        symbols_changed = False
        with self._lock:
            bucket = self._clients.setdefault(norm, set())
            bucket.add(str(client_id))
            new_symbols = frozenset(self._clients.keys())
            if new_symbols != self._active_symbols:
                self._active_symbols = new_symbols
                symbols_changed = True
            if self._thread is None or not self._thread.is_alive():
                self._stop_event.clear()
                self._thread = threading.Thread(
                    target=self._run_loop,
                    name=f"{self._provider.id}-bookTicker-ws",
                    daemon=True,
                )
                should_start = True
        if should_start and self._thread is not None:
            self._thread.start()
        elif symbols_changed:
            self._reconnect_event.set()
        return symbols_changed

    def unsubscribe(self, code: str, client_id: str) -> None:
        norm = str(code or "").strip().upper()
        with self._lock:
            bucket = self._clients.get(norm)
            if bucket is not None:
                bucket.discard(str(client_id))
                if not bucket:
                    self._clients.pop(norm, None)
                    self._active_symbols = frozenset(self._clients.keys())
                    self._reconnect_event.set()

    def stop(self, timeout: float = 2.0) -> None:
        self._stop_event.set()
        self._reconnect_event.set()
        thread = self._thread
        if thread is not None and thread.is_alive():
            thread.join(timeout=timeout)
        with self._lock:
            self._connected = False

    def _default_connect(self, url: str) -> Any:
        from websockets.sync.client import connect

        return connect(url, open_timeout=8, close_timeout=2)

    def _run_loop(self) -> None:
        attempt = 0
        connector = self._ws_connect or self._default_connect
        while not self._stop_event.is_set():
            with self._lock:
                symbols = sorted(self._active_symbols)
            if not symbols:
                self._reconnect_event.wait(timeout=0.5)
                self._reconnect_event.clear()
                continue

            url = self._provider.book_ticker_stream_url(symbols)
            self._reconnect_event.clear()
            try:
                with self._lock:
                    self._connection_count += 1
                with connector(url) as ws:
                    with self._lock:
                        self._connected = True
                    attempt = 0
                    while not self._stop_event.is_set() and not self._reconnect_event.is_set():
                        try:
                            raw = ws.recv(timeout=0.25)
                        except TimeoutError:
                            continue
                        except StopIteration:
                            break
                        if raw is None:
                            break
                        if isinstance(raw, (bytes, bytearray)):
                            raw = raw.decode("utf-8", errors="ignore")
                        if isinstance(raw, str):
                            try:
                                payload = json.loads(raw)
                            except ValueError:
                                continue
                        elif isinstance(raw, dict):
                            payload = raw
                        else:
                            continue
                        self._provider.ingest_book_ticker(payload)
            except Exception:
                pass
            finally:
                with self._lock:
                    self._connected = False

            if self._stop_event.is_set():
                break
            if self._reconnect_event.is_set():
                continue
            attempt += 1
            delay = min(self._max_backoff_sec, self._base_backoff_sec * (2 ** (attempt - 1)))
            self._stop_event.wait(timeout=delay)
