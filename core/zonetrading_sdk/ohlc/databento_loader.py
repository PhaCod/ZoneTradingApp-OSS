"""Optional Databento Historical Futures OHLCV Loader (Apache-2.0 lazy hook).

Feeds normalized ``CanonicalBar`` series directly into ``LocalMarketDataCache`` (#36)
under canonical ``databento:futures:{SYMBOL}`` keys.

Works 100% offline via injectable fixture/CSV/record readers; degrades gracefully with
a clear ``ImportError`` when live Databento API fetching is requested without the
optional ``databento`` package installed.
"""

from __future__ import annotations

import csv
import importlib.util
import io
from collections.abc import Callable, Iterable, Mapping
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from zonetrading_sdk.ohlc.models import CanonicalBar, normalize_timeframe

DATABENTO_FUTURES_SOURCE = "databento:futures"
DATABENTO_FIXED_PRICE_SCALE = 1_000_000_000.0  # DBN fixed-point 1e-9 scale

_SCHEMA_BY_TIMEFRAME: dict[str, str] = {
    "1m": "ohlcv-1m",
    "1h": "ohlcv-1h",
    "1d": "ohlcv-1d",
}


def has_databento_runtime() -> bool:
    """Return True if optional ``databento`` (Apache-2.0) package is installed."""
    return importlib.util.find_spec("databento") is not None


def strip_databento_symbol(symbol: str) -> str:
    """Strip optional ``databento:futures:`` prefix to obtain bare futures symbol."""
    raw = str(symbol or "").strip()
    if not raw:
        raise ValueError("Databento symbol must be non-empty.")
    parts = raw.split(":")
    if len(parts) == 3 and parts[0].lower() == "databento":
        return parts[2].strip().upper()
    if len(parts) == 2 and parts[0].lower() in ("databento", "futures"):
        return parts[1].strip().upper()
    return raw.upper()


def canonical_databento_instrument_id(symbol: str) -> str:
    """Return canonical ``databento:futures:{SYMBOL}`` identifier."""
    return f"{DATABENTO_FUTURES_SOURCE}:{strip_databento_symbol(symbol)}"


def _parse_timestamp_sec(raw: Any) -> int:
    if isinstance(raw, datetime):
        dt = raw if raw.tzinfo is not None else raw.replace(tzinfo=timezone.utc)
        return int(dt.timestamp())
    if isinstance(raw, (int, float)):
        num = int(raw)
        if num > 10_000_000_000_000_000:  # nanoseconds (DBN ts_event)
            return num // 1_000_000_000
        if num > 10_000_000_000_000:  # microseconds
            return num // 1_000_000
        if num > 10_000_000_000:  # milliseconds
            return num // 1_000
        return num
    text = str(raw or "").strip()
    if not text:
        raise ValueError("Missing bar timestamp.")
    if text.isdigit():
        return _parse_timestamp_sec(int(text))
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    dt = datetime.fromisoformat(text)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp())


def _scale_price(raw: Any, *, fixed_point: bool = False) -> float:
    val = float(raw)
    if fixed_point:
        return val / DATABENTO_FIXED_PRICE_SCALE
    return val


def _record_to_canonical_bar(
    rec: Mapping[str, Any],
    *,
    timeframe: str,
    source: str = DATABENTO_FUTURES_SOURCE,
    fixed_point_prices: bool = False,
) -> CanonicalBar:
    ts_raw = (
        rec.get("ts_event")
        if rec.get("ts_event") is not None
        else (
            rec.get("time_sec")
            if rec.get("time_sec") is not None
            else (rec.get("time") if rec.get("time") is not None else rec.get("timestamp"))
        )
    )
    time_sec = _parse_timestamp_sec(ts_raw)
    return CanonicalBar(
        time_sec=time_sec,
        open=_scale_price(rec["open"], fixed_point=fixed_point_prices),
        high=_scale_price(rec["high"], fixed_point=fixed_point_prices),
        low=_scale_price(rec["low"], fixed_point=fixed_point_prices),
        close=_scale_price(rec["close"], fixed_point=fixed_point_prices),
        volume=float(rec.get("volume", 0.0) or 0.0),
        source=source,
        timeframe=timeframe,
        closed=bool(rec.get("closed", True)),
    )


class DatabentoFuturesLoader:
    """Optional Databento historical futures OHLCV loader feeding ``LocalMarketDataCache``."""

    def __init__(
        self,
        *,
        api_key: str = "",
        dataset: str = "GLBX.MDP3",
        client_factory: Callable[[str], Any] | None = None,
    ) -> None:
        self._api_key = str(api_key or "")
        self.dataset = str(dataset or "GLBX.MDP3")
        self._client_factory = client_factory

    def __repr__(self) -> str:
        return (
            f"DatabentoFuturesLoader(dataset={self.dataset!r}, "
            f"has_api_key={bool(self._api_key)!r}, "
            f"databento_installed={has_databento_runtime()!r})"
        )

    def _redact(self, text: str) -> str:
        out = str(text)
        if self._api_key:
            out = out.replace(self._api_key, "[REDACTED]")
        return out

    def load_from_records(
        self,
        symbol: str,
        timeframe: str,
        records: Iterable[Mapping[str, Any]],
        *,
        fixed_point_prices: bool = False,
    ) -> list[CanonicalBar]:
        """Parse an iterable of dict/DBN-like OHLCV records into sorted ``CanonicalBar``s."""
        _ = strip_databento_symbol(symbol)
        tf = normalize_timeframe(timeframe)
        bars = [
            _record_to_canonical_bar(
                rec,
                timeframe=tf,
                source=DATABENTO_FUTURES_SOURCE,
                fixed_point_prices=fixed_point_prices,
            )
            for rec in records
        ]
        by_ts: dict[int, CanonicalBar] = {b.time_sec: b for b in bars}
        return [by_ts[ts] for ts in sorted(by_ts.keys())]

    def load_from_csv(
        self,
        symbol: str,
        timeframe: str,
        csv_source: str | Path,
        *,
        fixed_point_prices: bool = False,
    ) -> list[CanonicalBar]:
        """Load historical OHLCV bars from a Databento CSV file path or raw CSV text."""
        if isinstance(csv_source, Path) or (
            isinstance(csv_source, str) and "\n" not in csv_source and Path(csv_source).exists()
        ):
            text = Path(csv_source).read_text(encoding="utf-8")
        else:
            text = str(csv_source)
        reader = csv.DictReader(io.StringIO(text.strip()))
        return self.load_from_records(
            symbol, timeframe, reader, fixed_point_prices=fixed_point_prices
        )

    def load_from_databento(
        self,
        symbol: str,
        timeframe: str,
        *,
        start: str,
        end: str,
        dataset: str | None = None,
        schema: str | None = None,
    ) -> list[CanonicalBar]:
        """Fetch historical futures OHLCV bars via optional ``databento`` Historical client.

        Raises a clear ``ImportError`` when ``databento`` is not installed and no
        ``client_factory`` was injected.
        """
        bare = strip_databento_symbol(symbol)
        tf = normalize_timeframe(timeframe)
        resolved_schema = schema or _SCHEMA_BY_TIMEFRAME.get(tf, "ohlcv-1m")
        resolved_dataset = dataset or self.dataset

        if self._client_factory is not None:
            client = self._client_factory(self._api_key)
        else:
            if not has_databento_runtime():
                raise ImportError(
                    "Optional dependency 'databento' (Apache-2.0) is not installed. "
                    "Install 'databento' for live historical downloads or use "
                    "load_from_records() / load_from_csv() offline."
                )
            if not self._api_key:
                raise RuntimeError("Databento API key is required for live historical downloads.")
            import databento  # type: ignore[import-not-found]

            client = databento.Historical(self._api_key)

        try:
            store = client.timeseries.get_range(
                dataset=resolved_dataset,
                symbols=[bare],
                schema=resolved_schema,
                start=start,
                end=end,
            )
        except Exception as exc:
            raise RuntimeError(
                self._redact(f"Databento fetch failed for {bare} ({resolved_schema}): {exc}")
            ) from exc

        if hasattr(store, "to_df"):
            df = store.to_df()
            records = df.reset_index().to_dict(orient="records")
            return self.load_from_records(bare, tf, records, fixed_point_prices=False)
        if isinstance(store, Iterable):
            return self.load_from_records(bare, tf, store, fixed_point_prices=False)
        raise RuntimeError(f"Unsupported Databento response object: {type(store).__name__}")

    def sync_to_cache(
        self,
        cache: Any,
        symbol: str,
        timeframe: str,
        bars: list[CanonicalBar],
        *,
        status: str = "synced",
    ) -> dict[str, Any]:
        """Persist normalized ``CanonicalBar``s into ``LocalMarketDataCache`` (#36).

        Stores under ``source="databento:futures"`` so ``market_cache_index.instrument_id``
        equals ``databento:futures:{SYMBOL}``.
        """
        bare = strip_databento_symbol(symbol)
        tf = normalize_timeframe(timeframe)
        normalized = [
            CanonicalBar(
                time_sec=int(b.time_sec),
                open=float(b.open),
                high=float(b.high),
                low=float(b.low),
                close=float(b.close),
                volume=float(b.volume),
                source=DATABENTO_FUTURES_SOURCE,
                timeframe=tf,
                closed=bool(b.closed),
            )
            for b in bars
        ]
        target = cache.save_series(
            DATABENTO_FUTURES_SOURCE,
            bare,
            tf,
            normalized,
            status=status,
        )
        return {
            "instrumentId": canonical_databento_instrument_id(bare),
            "source": DATABENTO_FUTURES_SOURCE,
            "symbol": bare,
            "timeframe": tf,
            "barCount": len(normalized),
            "path": str(target) if target is not None else None,
        }


__all__ = [
    "DATABENTO_FIXED_PRICE_SCALE",
    "DATABENTO_FUTURES_SOURCE",
    "DatabentoFuturesLoader",
    "canonical_databento_instrument_id",
    "has_databento_runtime",
    "strip_databento_symbol",
]
