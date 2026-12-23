"""Read-only keyless public CCXT market data provider (OKX, Bybit, Bitget, Gate)."""

from __future__ import annotations

import math
import re
import threading
import time
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any

from BE.market_data.ohlc_bridge import normalize_candles
from BE.market_data.provider import (
    Capabilities,
    ProviderUnavailable,
    SymbolNotFound,
    UnsupportedTimeframe,
)
from zonetrading_sdk.connectors.ccxt_connector import (
    CCXT_EXCHANGE_LABELS,
    SUPPORTED_CCXT_EXCHANGES,
    canonical_ccxt_symbol_segment,
    resolve_ccxt_raw_symbol,
)
from zonetrading_sdk.connectors.resilience import (
    ProviderCircuitBreaker,
    WeightAwareRateLimiter,
)
from zonetrading_sdk.errors import BrokerUnavailableError, RateLimitedError

TIMEOUT_MS = 10_000
TICK_CACHE_SECONDS = 1.0
SYMBOL_CACHE_SECONDS = 3600.0
MAX_KLINE_PAGES = 20
DEFAULT_OHLCV_BATCH_LIMIT = 300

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
    "12h",
    "1d",
    "1w",
)
_DERIVED = {
    "2m": ("1m", 2),
    "4m": ("1m", 4),
    "6m": ("3m", 2),
    "10m": ("5m", 2),
    "12m": ("3m", 4),
    "20m": ("5m", 4),
    "3h": ("1h", 3),
}
_UNIT_MS = {
    "m": 60_000,
    "h": 3_600_000,
    "d": 86_400_000,
    "w": 604_800_000,
}

_LOGO_URLS = {
    "okx": "https://www.google.com/s2/favicons?domain=okx.com&sz=64",
    "bybit": "https://www.google.com/s2/favicons?domain=bybit.com&sz=64",
    "bitget": "https://www.google.com/s2/favicons?domain=bitget.com&sz=64",
    "gate": "https://www.google.com/s2/favicons?domain=gate.io&sz=64",
}
_CODE_VALID_RE = re.compile(r"^[A-Za-z0-9._:/-]{2,64}$")


def _interval_ms(interval: str) -> int:
    return int(interval[:-1]) * _UNIT_MS[interval[-1]]


def _iso(seconds: int) -> str:
    return datetime.fromtimestamp(seconds, tz=timezone.utc).isoformat()


def _decimals(step: float | None) -> int | None:
    if step is None or not math.isfinite(step) or step <= 0:
        return None
    text = f"{step:.12f}".rstrip("0")
    return len(text.split(".", 1)[1]) if "." in text else 0


def _precision_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(num) or num <= 0:
        return None
    if isinstance(value, int) and value >= 1:
        return 10.0 ** (-value)
    return num


def _candle(row: list[Any]) -> dict[str, Any]:
    seconds = int(row[0]) // 1000
    return {
        "time": seconds,
        "timestamp": _iso(seconds),
        "open": float(row[1]),
        "high": float(row[2]),
        "low": float(row[3]),
        "close": float(row[4]),
        "volume": float(row[5] or 0.0),
    }


def _combine(rows: list[list[Any]], bucket_ms: int) -> list[dict[str, Any]]:
    buckets: dict[int, dict[str, Any]] = {}
    for row in rows:
        start = int(row[0]) // bucket_ms * bucket_ms
        bar = buckets.get(start)
        high, low, close, volume = (
            float(row[2]),
            float(row[3]),
            float(row[4]),
            float(row[5] or 0.0),
        )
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


def _import_ccxt() -> Any:
    try:
        import ccxt  # type: ignore[import-untyped]
    except ImportError as exc:
        raise ProviderUnavailable("ccxt library is not installed.") from exc
    return ccxt


class CcxtMarketDataProvider:
    """Keyless public CCXT market data adapter preserving exact provider-native ``code``."""

    def __init__(
        self,
        exchange_id: str = "okx",
        *,
        label: str | None = None,
        enabled: bool = True,
        sandbox: bool = False,
        client: Any | None = None,
        client_factory: Callable[[dict[str, Any]], Any] | None = None,
        timeout_ms: int = TIMEOUT_MS,
        rate_limiter: WeightAwareRateLimiter | None = None,
        circuit_breaker: ProviderCircuitBreaker | None = None,
    ) -> None:
        eid = str(exchange_id or "").strip().lower()
        if eid not in SUPPORTED_CCXT_EXCHANGES:
            raise ValueError(
                f"Unsupported CCXT market data exchange '{exchange_id}'. "
                f"Supported: {sorted(SUPPORTED_CCXT_EXCHANGES)}"
            )
        self.id = eid
        self.label = label or CCXT_EXCHANGE_LABELS.get(eid, eid.upper())
        self._enabled = bool(enabled)
        self._sandbox = bool(sandbox)
        self._timeout_ms = max(1000, int(timeout_ms))
        self._client = client
        self._client_factory = client_factory
        self._lock = threading.RLock()
        self._markets: tuple[float, dict[str, Any]] | None = None
        self._symbols: tuple[float, list[dict[str, Any]]] | None = None
        self._ticks: dict[str, tuple[float, dict[str, Any]]] = {}
        self._last_error: str | None = None
        self.rate_limiter = rate_limiter or WeightAwareRateLimiter(
            self.id, weight_limit_per_min=1200
        )
        self.circuit_breaker = circuit_breaker or ProviderCircuitBreaker(self.id)

    def timeframes(self) -> frozenset[str]:
        return frozenset(set(_NATIVE) | set(_DERIVED))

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

    def _get_client(self) -> Any:
        with self._lock:
            if self._client is not None:
                return self._client
            config: dict[str, Any] = {
                "enableRateLimit": True,
                "timeout": self._timeout_ms,
            }
            if self._client_factory is not None:
                client = self._client_factory(config)
            else:
                ccxt = _import_ccxt()
                cls = getattr(ccxt, self.id)
                client = cls(config)
            if self._sandbox and hasattr(client, "set_sandbox_mode"):
                try:
                    client.set_sandbox_mode(True)
                except Exception:
                    pass
            self._client = client
            return client

    def _call(self, fn: Callable[[], Any], *, weight: int = 1) -> Any:
        if not self._enabled:
            raise ProviderUnavailable(f"{self.label} is disabled.")
        try:
            self.circuit_breaker.before_call()
            self.rate_limiter.acquire(weight)
        except RateLimitedError as exc:
            self._last_error = "rate_limited"
            raise ProviderUnavailable(
                f"{self.label} rate limit reached.", code="rate_limited"
            ) from exc
        except BrokerUnavailableError as exc:
            self._last_error = "circuit_open"
            raise ProviderUnavailable(f"{self.label} is unavailable.") from exc

        try:
            result = fn()
        except Exception as exc:
            self._handle_upstream_error(exc)
            raise  # pragma: no cover
        self.circuit_breaker.record_success()
        self._last_error = None
        return result

    def _handle_upstream_error(self, exc: Exception) -> None:
        if isinstance(exc, (ProviderUnavailable, SymbolNotFound, UnsupportedTimeframe)):
            raise exc
        try:
            ccxt = _import_ccxt()
            rate_limit_types = tuple(
                t
                for t in (
                    getattr(ccxt, "RateLimitExceeded", None),
                    getattr(ccxt, "DDoSProtection", None),
                )
                if t
            )
            bad_symbol_type = getattr(ccxt, "BadSymbol", None)
        except Exception:
            rate_limit_types = ()
            bad_symbol_type = None

        if bad_symbol_type and isinstance(exc, bad_symbol_type):
            raise SymbolNotFound(f"Unknown {self.label} symbol.") from exc
        if rate_limit_types and isinstance(exc, rate_limit_types):
            self._last_error = "rate_limited"
            self.rate_limiter.observe_headers({"Retry-After": "5"}, status_code=429)
            raise ProviderUnavailable(
                f"{self.label} rate limit reached.", code="rate_limited"
            ) from exc
        self._last_error = type(exc).__name__
        self.circuit_breaker.record_failure()
        raise ProviderUnavailable(f"{self.label} is unavailable.") from exc

    def _ensure_markets(self) -> dict[str, Any]:
        with self._lock:
            cached = self._markets
        if cached and time.monotonic() - cached[0] < SYMBOL_CACHE_SECONDS:
            return cached[1]
        client = self._get_client()
        loaded: dict[str, Any] = {}
        existing = getattr(client, "markets", None)
        if isinstance(existing, dict) and existing:
            loaded = dict(existing)
        elif hasattr(client, "load_markets"):
            raw = self._call(lambda: client.load_markets())
            if isinstance(raw, dict):
                loaded = dict(raw)
        if loaded:
            with self._lock:
                self._markets = (time.monotonic(), loaded)
        return loaded

    def _resolve_ccxt_symbol(self, code: str) -> str:
        raw_code = str(code or "").strip()
        if not raw_code or not _CODE_VALID_RE.match(raw_code):
            raise SymbolNotFound(f"Unknown {self.label} symbol.")

        markets: dict[str, Any] = {}
        try:
            markets = self._ensure_markets()
        except ProviderUnavailable:
            # Allow direct fetch if load_markets wasn't mocked or transiently skipped;
            # fetch_ohlcv/fetch_ticker will still enforce availability.
            if not self._enabled:
                raise
            markets = {}

        lowered = raw_code.lower()
        default_market: Any = "futures" if lowered.startswith(("futures:", "swap:", "perp:")) else "spot"
        resolved = resolve_ccxt_raw_symbol(raw_code, market=default_market, markets=markets)
        if "/" not in resolved:
            raise SymbolNotFound(f"Unknown {self.label} symbol.")
        return resolved

    def list_symbols(self) -> list[dict[str, Any]]:
        if not self._enabled:
            raise ProviderUnavailable(f"{self.label} is disabled.")
        with self._lock:
            cached = self._symbols
        if cached and time.monotonic() - cached[0] < SYMBOL_CACHE_SECONDS:
            return cached[1]

        markets = self._ensure_markets()
        logo_url = _LOGO_URLS.get(self.id, "")
        result: list[dict[str, Any]] = []
        seen_codes: set[str] = set()

        for row in markets.values():
            if not isinstance(row, dict):
                continue
            if row.get("active") is False:
                continue
            ccxt_sym = str(row.get("symbol") or "").strip()
            if not ccxt_sym or "/" not in ccxt_sym:
                continue

            is_spot = bool(row.get("spot")) or str(row.get("type") or "").lower() == "spot"
            is_swap = (
                bool(row.get("swap"))
                or str(row.get("type") or "").lower() == "swap"
                or (":" in ccxt_sym and not bool(row.get("future")))
            )
            if not is_spot and not is_swap:
                continue

            base = str(row.get("base") or ccxt_sym.split("/", 1)[0]).upper()
            quote_part = ccxt_sym.split("/", 1)[1]
            quote = str(row.get("quote") or quote_part.split(":", 1)[0]).upper()

            if is_spot:
                code = f"spot:{base}/{quote}"
                market_kind = "spot"
                display_name = f"{base} / {quote}"
                tags = ["spot"]
            else:
                seg = canonical_ccxt_symbol_segment(ccxt_sym, "futures")
                code = f"futures:{seg}"
                market_kind = "perpetual"
                display_name = f"{base} / {quote} Perpetual"
                tags = ["perpetual"]

            if code in seen_codes:
                continue
            seen_codes.add(code)

            precision = row.get("precision") or {}
            tick_size = _precision_float(precision.get("price"))
            result.append(
                {
                    "id": f"{self.id}:{code}",
                    "name": code,
                    "tickSize": tick_size,
                    "isActive": True,
                    "source": self.id,
                    "code": code,
                    "digits": _decimals(tick_size),
                    "volumeKind": "real",
                    "tradable": False,
                    "sessionTimezone": "UTC",
                    "tradingHoursStart": None,
                    "tradingHoursEnd": None,
                    "market": market_kind,
                    "sourceLabel": self.label,
                    "logoUrl": logo_url,
                    "displayName": display_name,
                    "category": "CRYPTO",
                    "tags": tags,
                }
            )

        with self._lock:
            self._symbols = (time.monotonic(), result)
        return result

    def _fetch_ohlcv_rows(
        self,
        ccxt_symbol: str,
        interval: str,
        *,
        count: int,
        from_ms: int | None,
        to_ms: int | None,
    ) -> list[list[Any]]:
        client = self._get_client()
        step_ms = _interval_ms(interval)
        rows: list[list[Any]] = []
        pages = 0

        if from_ms is not None:
            since = int(from_ms)
            while pages < MAX_KLINE_PAGES:
                want = (
                    DEFAULT_OHLCV_BATCH_LIMIT
                    if to_ms is not None
                    else max(1, min(DEFAULT_OHLCV_BATCH_LIMIT, count - len(rows)))
                )
                batch = self._call(
                    lambda s=since, w=want: client.fetch_ohlcv(
                        ccxt_symbol, interval, since=s, limit=w
                    )
                )
                pages += 1
                if not isinstance(batch, list) or not batch:
                    break
                clean_batch = [
                    r for r in batch if isinstance(r, (list, tuple)) and len(r) >= 6
                ]
                if not clean_batch:
                    break
                if to_ms is not None:
                    rows.extend(r for r in clean_batch if int(r[0]) < int(to_ms))
                else:
                    rows.extend(clean_batch)
                last_ts = int(clean_batch[-1][0])
                next_since = last_ts + step_ms
                if next_since <= since:
                    break
                if to_ms is not None and next_since >= int(to_ms):
                    break
                if to_ms is None and len(rows) >= count:
                    break
                if len(clean_batch) < want:
                    break
                since = next_since
            return rows

        want = max(1, min(DEFAULT_OHLCV_BATCH_LIMIT, count))
        since_arg = (
            max(0, int(to_ms) - want * step_ms) if to_ms is not None else None
        )
        batch = self._call(
            lambda: client.fetch_ohlcv(ccxt_symbol, interval, since=since_arg, limit=want)
        )
        if not isinstance(batch, list):
            raise ProviderUnavailable(f"{self.label} returned invalid candles.")
        clean = [list(r) for r in batch if isinstance(r, (list, tuple)) and len(r) >= 6]
        if to_ms is not None:
            clean = [r for r in clean if int(r[0]) < int(to_ms)]
        return clean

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
        base_tf, factor = _DERIVED.get(name) or (name, 1)
        ccxt_symbol = self._resolve_ccxt_symbol(code)
        limit = max(1, int(limit))
        bucket = _interval_ms(base_tf) * factor
        start = None if from_ms is None else int(from_ms) // bucket * bucket

        rows = self._fetch_ohlcv_rows(
            ccxt_symbol,
            base_tf,
            count=min(limit * factor + factor, MAX_KLINE_PAGES * DEFAULT_OHLCV_BATCH_LIMIT),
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
        # Exact code preservation contract: payload["symbol"] MUST equal input code
        return {"symbol": code, "timeframe": name, "candles": candles}

    def _fetch_ticker_quote(self, ccxt_symbol: str) -> dict[str, Any]:
        client = self._get_client()
        ticker = self._call(lambda: client.fetch_ticker(ccxt_symbol))
        if not isinstance(ticker, dict):
            raise ProviderUnavailable(f"{self.label} returned an invalid quote.")
        last = float(ticker.get("last") or ticker.get("close") or 0.0)
        bid = float(ticker.get("bid") or last or 0.0)
        ask = float(ticker.get("ask") or last or bid or 0.0)
        if bid <= 0 or ask <= 0:
            raise ProviderUnavailable(f"{self.label} has no quote for {ccxt_symbol}.")
        ts_raw = ticker.get("timestamp")
        occurred = (
            int(ts_raw)
            if isinstance(ts_raw, (int, float)) and ts_raw > 0
            else int(time.time() * 1000)
        )
        return {
            "bid": bid,
            "ask": ask,
            "last": last if last > 0 else bid,
            "occurredAt": occurred,
        }

    def _cached_tick(self, ccxt_symbol: str) -> dict[str, Any]:
        now = time.monotonic()
        with self._lock:
            cached = self._ticks.get(ccxt_symbol)
        if cached and now - cached[0] < TICK_CACHE_SECONDS:
            return cached[1]
        value = self._fetch_ticker_quote(ccxt_symbol)
        with self._lock:
            self._ticks[ccxt_symbol] = (now, value)
            while len(self._ticks) > 256:
                self._ticks.pop(next(iter(self._ticks)))
        return value

    def get_tick(self, code: str) -> dict[str, Any]:
        ccxt_symbol = self._resolve_ccxt_symbol(code)
        value = self._cached_tick(ccxt_symbol)
        seconds = value["occurredAt"] // 1000
        return {
            "symbol": code,
            "bid": value["bid"],
            "ask": value["ask"],
            "last": value["last"],
            "time": seconds,
            "timeMsc": value["occurredAt"],
            "timestamp": _iso(seconds),
            "timeSchemaVersion": 2,
        }

    def snapshot_ticks(self, codes: set[str]) -> dict[str, dict[str, Any]]:
        if not self._enabled:
            return {}
        result: dict[str, dict[str, Any]] = {}
        last_unavailable: ProviderUnavailable | None = None
        for code in codes:
            try:
                ccxt_symbol = self._resolve_ccxt_symbol(code)
                quote = self._cached_tick(ccxt_symbol)
                result[code] = {
                    "bid": quote["bid"],
                    "ask": quote["ask"],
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
            "circuitBreaker": self.circuit_breaker.snapshot(),
            "rateLimiter": self.rate_limiter.snapshot(),
        }


class OkxMarketDataProvider(CcxtMarketDataProvider):
    id = "okx"
    label = "OKX"

    def __init__(self, **kwargs: Any) -> None:
        super().__init__("okx", **kwargs)


class BybitMarketDataProvider(CcxtMarketDataProvider):
    id = "bybit"
    label = "Bybit"

    def __init__(self, **kwargs: Any) -> None:
        super().__init__("bybit", **kwargs)


__all__ = [
    "BybitMarketDataProvider",
    "CcxtMarketDataProvider",
    "OkxMarketDataProvider",
]
