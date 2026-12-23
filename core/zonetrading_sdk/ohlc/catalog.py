"""Partitioned Streaming Data Catalog with Hive-style UTC date partitions (Issue #45).

Layout::

    {root_dir}/{dataset}/{provider}/{market}/{symbol}/{timeframe}/date=YYYY-MM-DD/part.jsonl.gz

When optional ``pyarrow`` is installed and selected (``backend="parquet"`` or
``backend="auto"``), partitions use ``part.parquet`` instead. When ``pyarrow`` or
``duckdb`` are unavailable, all core APIs operate 100% offline using Python stdlib
``gzip`` + ``json``.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Iterator, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
import gzip
import importlib.util
import json
import os
from pathlib import Path
import tempfile
from typing import Any, Literal

from zonetrading_sdk.ohlc.models import CanonicalBar
from zonetrading_sdk.storage.parquet_cache import (
    bar_to_record,
    has_pyarrow,
    record_to_bar,
    write_jsonl_gz_records_atomic,
)

CatalogBackend = Literal["auto", "jsonl_gz", "parquet"]
DatasetName = Literal["bars", "ticks", "orderbooks"]

_VALID_BACKENDS: tuple[str, ...] = ("auto", "jsonl_gz", "parquet")
_VALID_DATASETS: tuple[str, ...] = ("bars", "ticks", "orderbooks")
_DATE_PREFIX = "date="
_MS_THRESHOLD = 10_000_000_000
_NS_THRESHOLD = 10_000_000_000_000_000


def has_duckdb() -> bool:
    """Return True if optional dependency ``duckdb`` is importable."""
    return importlib.util.find_spec("duckdb") is not None


def _import_pyarrow() -> tuple[Any, Any]:
    try:
        import pyarrow as pa  # type: ignore[import-not-found]
        import pyarrow.parquet as pq  # type: ignore[import-not-found]
    except ImportError as exc:
        raise ImportError(
            "Optional dependency 'pyarrow' is required for Parquet operations. "
            "Install it with `pip install pyarrow` or use backend='jsonl_gz'."
        ) from exc
    return pa, pq


def _import_duckdb() -> Any:
    try:
        import duckdb  # type: ignore[import-not-found]
    except ImportError as exc:
        raise ImportError(
            "Optional dependency 'duckdb' is required for query_duckdb(). "
            "Install it with `pip install duckdb` or use iter_bars/iter_ticks/iter_orderbooks."
        ) from exc
    return duckdb


def sanitize_segment(value: str, *, field_name: str = "segment") -> str:
    """Validate and sanitize a single Hive path segment against path traversal."""
    if not isinstance(value, str):
        raise ValueError(f"Catalog {field_name} must be a non-empty string.")
    cleaned = value.strip()
    if not cleaned:
        raise ValueError(f"Catalog {field_name} must be non-empty.")
    if "\x00" in cleaned:
        raise ValueError(f"Catalog {field_name} contains a null byte: {value!r}")
    if "/" in cleaned or "\\" in cleaned:
        raise ValueError(f"Catalog {field_name} contains path separators: {value!r}")
    if cleaned in {".", ".."} or ".." in cleaned:
        raise ValueError(f"Catalog {field_name} contains traversal sequence: {value!r}")
    if any(ord(ch) < 32 for ch in cleaned):
        raise ValueError(f"Catalog {field_name} contains control characters: {value!r}")
    return cleaned


def _normalize_timestamp_sec(raw_ts: Any) -> float:
    """Normalize seconds, milliseconds, or nanoseconds epoch timestamp to float seconds."""
    ts = float(raw_ts)
    if ts >= _NS_THRESHOLD:
        return ts / 1_000_000_000.0
    if ts >= _MS_THRESHOLD:
        return ts / 1_000.0
    return ts


def _ts_to_utc_date_str(ts_sec: float | int) -> str:
    return datetime.fromtimestamp(float(ts_sec), tz=timezone.utc).strftime("%Y-%m-%d")


def _parse_date_partition(dir_name: str) -> date | None:
    if not dir_name.startswith(_DATE_PREFIX):
        return None
    raw = dir_name[len(_DATE_PREFIX) :]
    try:
        return date.fromisoformat(raw)
    except ValueError:
        return None


def _extract_record_ts_sec(record: dict[str, Any]) -> float:
    for key in ("time_sec", "ts_sec", "timestamp", "time", "ts"):
        if key in record and record[key] is not None:
            return _normalize_timestamp_sec(record[key])
    raise ValueError(
        "Record is missing a timestamp field (expected one of: "
        "'time_sec', 'ts_sec', 'timestamp', 'time', 'ts')."
    )


_bar_to_dict = bar_to_record
_dict_to_bar = record_to_bar


@dataclass(frozen=True)
class TradeTick:
    """Lightweight canonical trade tick record."""

    time_sec: float
    price: float
    qty: float
    side: str = ""
    trade_id: str = ""
    symbol: str = ""
    source: str = ""
    extra: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "time_sec": float(self.time_sec),
            "price": float(self.price),
            "qty": float(self.qty),
            "side": str(self.side),
            "trade_id": str(self.trade_id),
            "symbol": str(self.symbol),
            "source": str(self.source),
        }
        if self.extra:
            payload.update(self.extra)
        return payload

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> TradeTick:
        ts = _extract_record_ts_sec(data)
        known = {"time_sec", "ts_sec", "timestamp", "time", "ts", "price", "qty", "size", "quantity", "side", "trade_id", "symbol", "source"}
        qty_raw = data.get("qty", data.get("size", data.get("quantity", 0.0)))
        extra = {k: v for k, v in data.items() if k not in known}
        return cls(
            time_sec=ts,
            price=float(data["price"]),
            qty=float(qty_raw),
            side=str(data.get("side", "")),
            trade_id=str(data.get("trade_id", "")),
            symbol=str(data.get("symbol", "")),
            source=str(data.get("source", "")),
            extra=extra,
        )


@dataclass
class CatalogStats:
    """Execution telemetry for catalog read/write calls."""

    partitions_scanned: int = 0
    partitions_pruned: int = 0
    records_read: int = 0
    records_written: int = 0
    bytes_read: int = 0

    def reset(self) -> None:
        self.partitions_scanned = 0
        self.partitions_pruned = 0
        self.records_read = 0
        self.records_written = 0
        self.bytes_read = 0


def _tick_to_dict(item: TradeTick | dict[str, Any]) -> dict[str, Any]:
    if isinstance(item, TradeTick):
        return item.to_dict()
    if not isinstance(item, dict):
        raise TypeError(f"Expected TradeTick or dict, got {type(item).__name__}")
    out = dict(item)
    out["time_sec"] = _extract_record_ts_sec(out)
    return out


def _orderbook_to_dict(item: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(item, dict):
        raise TypeError(f"Expected dict for orderbook snapshot, got {type(item).__name__}")
    out = dict(item)
    out["time_sec"] = _extract_record_ts_sec(out)
    return out


class StreamingDataCatalog:
    """Partitioned streaming data catalog for bars, ticks, and L2 orderbooks.

    Hive layout:
        ``{root_dir}/{dataset}/{provider}/{market}/{symbol}/{timeframe}/date=YYYY-MM-DD/part.{ext}``
    """

    def __init__(
        self,
        root_dir: str | Path,
        backend: CatalogBackend = "auto",
    ) -> None:
        if backend not in _VALID_BACKENDS:
            raise ValueError(
                f"Unsupported backend {backend!r}. Expected one of {_VALID_BACKENDS}."
            )
        self.root_dir = Path(root_dir)
        self.backend: CatalogBackend = backend
        self.last_stats = CatalogStats()

    @property
    def resolved_backend(self) -> Literal["jsonl_gz", "parquet"]:
        """Return concrete storage backend based on availability."""
        if self.backend == "auto":
            return "parquet" if has_pyarrow() else "jsonl_gz"
        return self.backend

    def _dataset_series_dir(
        self,
        dataset: DatasetName,
        provider: str,
        market: str,
        symbol: str,
        timeframe: str,
    ) -> Path:
        if dataset not in _VALID_DATASETS:
            raise ValueError(
                f"Unsupported dataset {dataset!r}. Expected one of {_VALID_DATASETS}."
            )
        clean_provider = sanitize_segment(provider, field_name="provider")
        clean_market = sanitize_segment(market, field_name="market")
        clean_symbol = sanitize_segment(symbol, field_name="symbol")
        clean_timeframe = sanitize_segment(timeframe, field_name="timeframe")

        target = (
            self.root_dir
            / dataset
            / clean_provider
            / clean_market
            / clean_symbol
            / clean_timeframe
        )
        root_resolved = self.root_dir.resolve()
        target_resolved = target.resolve()
        try:
            target_resolved.relative_to(root_resolved)
        except ValueError as exc:
            raise ValueError(
                f"Resolved catalog path escapes root_dir: {target}"
            ) from exc
        return target

    def partition_dir(
        self,
        dataset: DatasetName,
        provider: str,
        market: str,
        symbol: str,
        timeframe: str,
        utc_date: str,
    ) -> Path:
        """Return the Hive partition directory path for a specific UTC date."""
        clean_date = sanitize_segment(utc_date, field_name="utc_date")
        # Ensure strict YYYY-MM-DD format
        date.fromisoformat(clean_date)
        return (
            self._dataset_series_dir(dataset, provider, market, symbol, timeframe)
            / f"{_DATE_PREFIX}{clean_date}"
        )

    def _flush_partition_batch(
        self,
        part_dir: Path,
        records: list[dict[str, Any]],
        *,
        active_backend: Literal["jsonl_gz", "parquet"],
        dedupe_key: str | None = None,
    ) -> None:
        if not records:
            return
        part_dir.mkdir(parents=True, exist_ok=True)
        if active_backend == "jsonl_gz":
            target = part_dir / "part.jsonl.gz"
            if dedupe_key is not None and target.exists():
                existing = self._read_jsonl_gz_file(target)
                by_key: dict[Any, dict[str, Any]] = {}
                for rec in existing:
                    by_key[rec.get(dedupe_key)] = rec
                for rec in records:
                    by_key[rec.get(dedupe_key)] = rec
                merged = [by_key[k] for k in sorted(by_key.keys(), key=lambda x: (x is None, x))]
                self._write_jsonl_gz_atomic(target, merged)
            else:
                self._append_jsonl_gz(target, records)
            return

        # parquet backend (requires pyarrow)
        target = part_dir / "part.parquet"
        existing = self._read_parquet_file(target) if target.exists() else []
        if dedupe_key is not None and existing:
            by_key = {}
            for rec in existing:
                by_key[rec.get(dedupe_key)] = rec
            for rec in records:
                by_key[rec.get(dedupe_key)] = rec
            merged = [by_key[k] for k in sorted(by_key.keys(), key=lambda x: (x is None, x))]
        else:
            merged = existing + records
        self._write_parquet_atomic(target, merged)

    def _write_records(
        self,
        dataset: DatasetName,
        provider: str,
        market: str,
        symbol: str,
        timeframe: str,
        records: Iterable[dict[str, Any]],
        *,
        flush_every: int = 4096,
        dedupe: bool = False,
        dedupe_key: str | None = "time_sec",
        stats: CatalogStats | None = None,
    ) -> int:
        if flush_every <= 0:
            raise ValueError("flush_every must be a positive integer.")
        active_backend = self.resolved_backend
        if active_backend == "parquet":
            _import_pyarrow()

        series_dir = self._dataset_series_dir(dataset, provider, market, symbol, timeframe)
        active_stats = stats if stats is not None else CatalogStats()
        buckets: dict[str, list[dict[str, Any]]] = {}
        buffered = 0
        written = 0

        def _flush_all() -> None:
            nonlocal buffered
            for day_str, batch in list(buckets.items()):
                part_dir = series_dir / f"{_DATE_PREFIX}{day_str}"
                self._flush_partition_batch(
                    part_dir,
                    batch,
                    active_backend=active_backend,
                    dedupe_key=dedupe_key if dedupe else None,
                )
            buckets.clear()
            buffered = 0

        for rec in records:
            ts_sec = _extract_record_ts_sec(rec)
            day_str = _ts_to_utc_date_str(ts_sec)
            bucket = buckets.get(day_str)
            if bucket is None:
                bucket = []
                buckets[day_str] = bucket
            bucket.append(rec)
            buffered += 1
            written += 1
            if buffered >= flush_every:
                _flush_all()

        if buckets:
            _flush_all()

        active_stats.records_written += written
        self.last_stats = active_stats
        return written

    def write_bars(
        self,
        provider: str,
        market: str,
        symbol: str,
        timeframe: str,
        bars: Iterable[CanonicalBar],
        *,
        flush_every: int = 4096,
        dedupe: bool = False,
        stats: CatalogStats | None = None,
    ) -> int:
        """Stream-append ``CanonicalBar`` records into UTC date partitions."""
        return self._write_records(
            "bars",
            provider,
            market,
            symbol,
            timeframe,
            (_bar_to_dict(b) for b in bars),
            flush_every=flush_every,
            dedupe=dedupe,
            dedupe_key="time_sec",
            stats=stats,
        )

    def write_ticks(
        self,
        provider: str,
        market: str,
        symbol: str,
        ticks: Iterable[TradeTick | dict[str, Any]],
        *,
        timeframe: str = "tick",
        flush_every: int = 4096,
        dedupe: bool = False,
        stats: CatalogStats | None = None,
    ) -> int:
        """Stream-append trade ticks (``TradeTick`` or dict) into UTC date partitions."""
        return self._write_records(
            "ticks",
            provider,
            market,
            symbol,
            timeframe,
            (_tick_to_dict(t) for t in ticks),
            flush_every=flush_every,
            dedupe=dedupe,
            dedupe_key="trade_id" if dedupe else None,
            stats=stats,
        )

    def write_orderbooks(
        self,
        provider: str,
        market: str,
        symbol: str,
        snapshots: Iterable[dict[str, Any]],
        *,
        timeframe: str = "l2",
        flush_every: int = 4096,
        dedupe: bool = False,
        stats: CatalogStats | None = None,
    ) -> int:
        """Stream-append L2 orderbook snapshot dicts into UTC date partitions."""
        return self._write_records(
            "orderbooks",
            provider,
            market,
            symbol,
            timeframe,
            (_orderbook_to_dict(s) for s in snapshots),
            flush_every=flush_every,
            dedupe=dedupe,
            dedupe_key="time_sec",
            stats=stats,
        )

    def list_partitions(
        self,
        dataset: DatasetName,
        provider: str,
        market: str,
        symbol: str,
        timeframe: str,
    ) -> list[dict[str, Any]]:
        """List existing date partitions for a series without reading file contents."""
        series_dir = self._dataset_series_dir(dataset, provider, market, symbol, timeframe)
        if not series_dir.exists():
            return []
        entries: list[dict[str, Any]] = []
        for child in sorted(series_dir.iterdir()):
            if not child.is_dir():
                continue
            part_date = _parse_date_partition(child.name)
            if part_date is None:
                continue
            part_file = self._resolve_partition_file(child)
            if part_file is None:
                continue
            backend_kind = "parquet" if part_file.suffix == ".parquet" else "jsonl_gz"
            entries.append(
                {
                    "date": part_date.isoformat(),
                    "path": str(part_file),
                    "backend": backend_kind,
                    "sizeBytes": int(part_file.stat().st_size),
                }
            )
        return entries

    def _resolve_partition_file(self, part_dir: Path) -> Path | None:
        parquet_file = part_dir / "part.parquet"
        jsonl_file = part_dir / "part.jsonl.gz"
        if self.backend == "parquet":
            return parquet_file if parquet_file.exists() else None
        if self.backend == "jsonl_gz":
            return jsonl_file if jsonl_file.exists() else None
        # auto: prefer parquet if available and present, else jsonl.gz
        if parquet_file.exists() and has_pyarrow():
            return parquet_file
        if jsonl_file.exists():
            return jsonl_file
        if parquet_file.exists():
            return parquet_file
        return None

    def _iter_partition_files(
        self,
        dataset: DatasetName,
        provider: str,
        market: str,
        symbol: str,
        timeframe: str,
        *,
        start_ts_sec: float | int | None,
        end_ts_sec: float | int | None,
        stats: CatalogStats,
    ) -> Iterator[Path]:
        series_dir = self._dataset_series_dir(dataset, provider, market, symbol, timeframe)
        if not series_dir.exists():
            return

        start_date = (
            datetime.fromtimestamp(float(start_ts_sec), tz=timezone.utc).date()
            if start_ts_sec is not None
            else None
        )
        end_date = (
            datetime.fromtimestamp(float(end_ts_sec), tz=timezone.utc).date()
            if end_ts_sec is not None
            else None
        )

        for child in sorted(series_dir.iterdir()):
            if not child.is_dir():
                continue
            part_date = _parse_date_partition(child.name)
            if part_date is None:
                continue
            if start_date is not None and part_date < start_date:
                stats.partitions_pruned += 1
                continue
            if end_date is not None and part_date > end_date:
                stats.partitions_pruned += 1
                continue
            part_file = self._resolve_partition_file(child)
            if part_file is None:
                continue
            yield part_file

    def _iter_records(
        self,
        dataset: DatasetName,
        provider: str,
        market: str,
        symbol: str,
        timeframe: str,
        *,
        start_ts_sec: float | int | None = None,
        end_ts_sec: float | int | None = None,
        chunk_size: int = 1024,
        stats: CatalogStats | None = None,
        on_partition_read: Callable[[Path], None] | None = None,
    ) -> Iterator[list[dict[str, Any]]]:
        if chunk_size <= 0:
            raise ValueError("chunk_size must be a positive integer.")
        active_stats = stats if stats is not None else CatalogStats()
        self.last_stats = active_stats
        chunk: list[dict[str, Any]] = []

        start_f = float(start_ts_sec) if start_ts_sec is not None else None
        end_f = float(end_ts_sec) if end_ts_sec is not None else None

        for part_file in self._iter_partition_files(
            dataset,
            provider,
            market,
            symbol,
            timeframe,
            start_ts_sec=start_f,
            end_ts_sec=end_f,
            stats=active_stats,
        ):
            active_stats.partitions_scanned += 1
            try:
                active_stats.bytes_read += int(part_file.stat().st_size)
            except OSError:
                pass
            if on_partition_read is not None:
                on_partition_read(part_file)

            if part_file.suffix == ".parquet":
                row_iter: Iterable[dict[str, Any]] = self._read_parquet_file(part_file)
            else:
                row_iter = self._iter_jsonl_gz_file(part_file)

            for rec in row_iter:
                ts = _extract_record_ts_sec(rec)
                if start_f is not None and ts < start_f:
                    continue
                if end_f is not None and ts > end_f:
                    continue
                chunk.append(rec)
                active_stats.records_read += 1
                if len(chunk) >= chunk_size:
                    yield chunk
                    chunk = []

        if chunk:
            yield chunk

    def iter_bars(
        self,
        provider: str,
        market: str,
        symbol: str,
        timeframe: str,
        *,
        start_ts_sec: float | int | None = None,
        end_ts_sec: float | int | None = None,
        chunk_size: int = 1024,
        stats: CatalogStats | None = None,
        on_partition_read: Callable[[Path], None] | None = None,
    ) -> Iterator[list[CanonicalBar]]:
        """Yield ``CanonicalBar`` chunks with UTC date partition pruning."""
        for raw_chunk in self._iter_records(
            "bars",
            provider,
            market,
            symbol,
            timeframe,
            start_ts_sec=start_ts_sec,
            end_ts_sec=end_ts_sec,
            chunk_size=chunk_size,
            stats=stats,
            on_partition_read=on_partition_read,
        ):
            yield [
                _dict_to_bar(
                    rec,
                    default_source=provider,
                    default_timeframe=timeframe,
                )
                for rec in raw_chunk
            ]

    def query_bars(
        self,
        provider: str,
        market: str,
        symbol: str,
        timeframe: str,
        *,
        start_ts_sec: float | int | None = None,
        end_ts_sec: float | int | None = None,
        chunk_size: int = 1024,
        stats: CatalogStats | None = None,
        on_partition_read: Callable[[Path], None] | None = None,
    ) -> list[CanonicalBar]:
        """Collect all matching ``CanonicalBar`` records into a timestamp-sorted list."""
        out: list[CanonicalBar] = []
        for chunk in self.iter_bars(
            provider,
            market,
            symbol,
            timeframe,
            start_ts_sec=start_ts_sec,
            end_ts_sec=end_ts_sec,
            chunk_size=chunk_size,
            stats=stats,
            on_partition_read=on_partition_read,
        ):
            out.extend(chunk)
        out.sort(key=lambda b: b.time_sec)
        return out

    def iter_ticks(
        self,
        provider: str,
        market: str,
        symbol: str,
        *,
        timeframe: str = "tick",
        start_ts_sec: float | int | None = None,
        end_ts_sec: float | int | None = None,
        chunk_size: int = 1024,
        stats: CatalogStats | None = None,
        on_partition_read: Callable[[Path], None] | None = None,
    ) -> Iterator[list[dict[str, Any]]]:
        """Yield trade tick dict chunks with UTC date partition pruning."""
        yield from self._iter_records(
            "ticks",
            provider,
            market,
            symbol,
            timeframe,
            start_ts_sec=start_ts_sec,
            end_ts_sec=end_ts_sec,
            chunk_size=chunk_size,
            stats=stats,
            on_partition_read=on_partition_read,
        )

    def iter_orderbooks(
        self,
        provider: str,
        market: str,
        symbol: str,
        *,
        timeframe: str = "l2",
        start_ts_sec: float | int | None = None,
        end_ts_sec: float | int | None = None,
        chunk_size: int = 1024,
        stats: CatalogStats | None = None,
        on_partition_read: Callable[[Path], None] | None = None,
    ) -> Iterator[list[dict[str, Any]]]:
        """Yield L2 orderbook snapshot dict chunks with UTC date partition pruning."""
        yield from self._iter_records(
            "orderbooks",
            provider,
            market,
            symbol,
            timeframe,
            start_ts_sec=start_ts_sec,
            end_ts_sec=end_ts_sec,
            chunk_size=chunk_size,
            stats=stats,
            on_partition_read=on_partition_read,
        )

    def query_duckdb(
        self,
        sql: str,
        params: Sequence[Any] | None = None,
    ) -> list[tuple[Any, ...]]:
        """Run an arbitrary SQL query using optional DuckDB in-memory engine.

        Raises ``ImportError`` with clear guidance if ``duckdb`` is not installed.
        """
        duckdb = _import_duckdb()
        con = duckdb.connect(":memory:")
        try:
            if params is not None:
                return con.execute(sql, list(params)).fetchall()
            return con.execute(sql).fetchall()
        finally:
            con.close()

    def export_from_local_cache(
        self,
        local_cache: Any,
        provider: str,
        symbol: str,
        timeframe: str,
        *,
        market: str = "spot",
        start_ts_sec: float | int | None = None,
        end_ts_sec: float | int | None = None,
        dedupe: bool = True,
    ) -> int:
        """Export OHLCV bars from a ``LocalMarketDataCache`` (#36) into this catalog."""
        bars: list[CanonicalBar] = local_cache.load_series(provider, symbol, timeframe)
        if not bars:
            return 0
        start_f = float(start_ts_sec) if start_ts_sec is not None else None
        end_f = float(end_ts_sec) if end_ts_sec is not None else None

        def _filtered() -> Iterator[CanonicalBar]:
            for bar in bars:
                ts = float(bar.time_sec)
                if start_f is not None and ts < start_f:
                    continue
                if end_f is not None and ts > end_f:
                    continue
                yield bar

        return self.write_bars(
            provider,
            market,
            symbol,
            timeframe,
            _filtered(),
            dedupe=dedupe,
        )

    def import_to_local_cache(
        self,
        local_cache: Any,
        provider: str,
        market: str,
        symbol: str,
        timeframe: str,
        *,
        start_ts_sec: float | int | None = None,
        end_ts_sec: float | int | None = None,
        status: str = "synced",
    ) -> int:
        """Import partition-pruned OHLCV bars from this catalog into ``LocalMarketDataCache`` (#36)."""
        bars = self.query_bars(
            provider,
            market,
            symbol,
            timeframe,
            start_ts_sec=start_ts_sec,
            end_ts_sec=end_ts_sec,
        )
        if not bars:
            return 0
        local_cache.save_series(provider, symbol, timeframe, bars, status=status)
        return len(bars)

    @staticmethod
    def _append_jsonl_gz(target: Path, records: Sequence[dict[str, Any]]) -> None:
        with gzip.open(target, mode="at", encoding="utf-8", compresslevel=6) as gz:
            for rec in records:
                gz.write(json.dumps(rec, allow_nan=False, separators=(",", ":")))
                gz.write("\n")

    @staticmethod
    def _write_jsonl_gz_atomic(target: Path, records: Sequence[dict[str, Any]]) -> None:
        write_jsonl_gz_records_atomic(target, records, tmp_prefix=".tmp_cat_")

    @staticmethod
    def _iter_jsonl_gz_file(target: Path) -> Iterator[dict[str, Any]]:
        with gzip.open(target, mode="rt", encoding="utf-8") as gz:
            for raw_line in gz:
                line = raw_line.strip()
                if not line:
                    continue
                yield json.loads(line)

    @classmethod
    def _read_jsonl_gz_file(cls, target: Path) -> list[dict[str, Any]]:
        return list(cls._iter_jsonl_gz_file(target))

    @staticmethod
    def _write_parquet_atomic(target: Path, records: Sequence[dict[str, Any]]) -> None:
        pa, pq = _import_pyarrow()
        table = pa.Table.from_pylist(list(records))
        tmp_path: str | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="wb",
                prefix=".tmp_cat_",
                suffix=".parquet",
                dir=str(target.parent),
                delete=False,
            ) as tmp_file:
                tmp_path = tmp_file.name
            pq.write_table(table, tmp_path)
            os.replace(tmp_path, target)
            tmp_path = None
        finally:
            if tmp_path is not None and os.path.exists(tmp_path):
                try:
                    os.remove(tmp_path)
                except OSError:
                    pass

    @staticmethod
    def _read_parquet_file(target: Path) -> list[dict[str, Any]]:
        _, pq = _import_pyarrow()
        table = pq.read_table(str(target))
        return table.to_pylist()


__all__ = [
    "CatalogBackend",
    "CatalogStats",
    "DatasetName",
    "StreamingDataCatalog",
    "TradeTick",
    "has_duckdb",
    "has_pyarrow",
    "sanitize_segment",
]
