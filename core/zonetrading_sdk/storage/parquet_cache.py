"""Local historical OHLCV bar cache with stdlib gzip-JSONL default and optional Parquet/DuckDB."""

from __future__ import annotations

import gzip
import importlib.util
import json
import os
import tempfile
from collections.abc import Sequence
from pathlib import Path
from typing import Any, Literal
from urllib.parse import quote, unquote

from zonetrading_sdk.ohlc.models import CanonicalBar

CacheBackend = Literal["auto", "jsonl_gz", "parquet", "duckdb"]
_VALID_BACKENDS = ("auto", "jsonl_gz", "parquet", "duckdb")


def _encode_segment(value: str) -> str:
    """Encode a path segment safely for Windows and POSIX while keeping clean names readable."""

    cleaned = str(value).strip()
    if not cleaned:
        raise ValueError("Cache path segment (source/symbol/timeframe) must be non-empty.")
    # Keep alphanumerics, '-', '_', '.' intact; percent-encode separators/reserved chars.
    return quote(cleaned, safe="-_.")


def _decode_segment(value: str) -> str:
    return unquote(value)


def _dedupe_and_sort_bars(bars: Sequence[CanonicalBar]) -> list[CanonicalBar]:
    by_ts: dict[int, CanonicalBar] = {}
    for bar in bars:
        by_ts[int(bar.time_sec)] = bar
    return [by_ts[ts] for ts in sorted(by_ts.keys())]


def bar_to_record(bar: CanonicalBar) -> dict[str, Any]:
    """Serialize a ``CanonicalBar`` into a plain JSON/Parquet-compatible dict."""
    return {
        "time_sec": int(bar.time_sec),
        "open": float(bar.open),
        "high": float(bar.high),
        "low": float(bar.low),
        "close": float(bar.close),
        "volume": float(bar.volume),
        "source": str(bar.source),
        "timeframe": str(bar.timeframe),
        "closed": bool(bar.closed),
    }


def record_to_bar(
    rec: dict[str, Any],
    *,
    default_source: str,
    default_timeframe: str,
) -> CanonicalBar:
    """Deserialize a stored OHLCV record dict into a ``CanonicalBar``."""
    return CanonicalBar(
        time_sec=int(rec["time_sec"]),
        open=float(rec["open"]),
        high=float(rec["high"]),
        low=float(rec["low"]),
        close=float(rec["close"]),
        volume=float(rec["volume"]),
        source=str(rec.get("source", default_source)),
        timeframe=str(rec.get("timeframe", default_timeframe)),
        closed=bool(rec.get("closed", True)),
    )


def has_pyarrow() -> bool:
    """Return True if optional dependency ``pyarrow`` is importable."""
    return importlib.util.find_spec("pyarrow") is not None


def write_jsonl_gz_records_atomic(
    target: Path,
    records: Sequence[dict[str, Any]],
    *,
    tmp_prefix: str = ".tmp_bars_",
) -> None:
    """Atomically persist serialized record dicts to a gzip-compressed JSONL file."""
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb",
            prefix=tmp_prefix,
            suffix=".jsonl.gz",
            dir=str(target.parent),
            delete=False,
        ) as tmp_file:
            tmp_path = tmp_file.name
        with gzip.open(tmp_path, mode="wt", encoding="utf-8", compresslevel=6) as gz:
            for rec in records:
                gz.write(json.dumps(rec, allow_nan=False, separators=(",", ":")))
                gz.write("\n")
        os.replace(tmp_path, target)
        tmp_path = None
    finally:
        if tmp_path is not None and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass


_bar_to_record = bar_to_record
_record_to_bar = record_to_bar
_has_pyarrow = has_pyarrow


class HistoricalBarCache:
    """Local historical bar cache defaulting to zero-dependency gzip-JSONL.

    Layout: ``<root_dir>/<source>/<symbol>/<timeframe>.jsonl.gz`` (or ``.parquet``).
    """

    def __init__(
        self,
        root_dir: str | Path,
        backend: CacheBackend = "auto",
    ) -> None:
        if backend not in _VALID_BACKENDS:
            raise ValueError(
                f"Unsupported backend {backend!r}. Expected one of {_VALID_BACKENDS}."
            )
        self.root_dir = Path(root_dir)
        self.backend: CacheBackend = backend

    @property
    def resolved_backend(self) -> Literal["jsonl_gz", "parquet", "duckdb"]:
        """Return the concrete backend used for save/load operations."""

        if self.backend == "auto":
            return "parquet" if _has_pyarrow() else "jsonl_gz"
        return self.backend

    def _target_path(
        self,
        source: str,
        symbol: str,
        timeframe: str,
        *,
        ext: str,
    ) -> Path:
        return (
            self.root_dir
            / _encode_segment(source)
            / _encode_segment(symbol)
            / f"{_encode_segment(timeframe)}{ext}"
        )

    def save_bars(
        self,
        source: str,
        symbol: str,
        timeframe: str,
        bars: Sequence[CanonicalBar],
    ) -> Path:
        """Deduplicate, sort by ``time_sec``, and atomically persist bars to cache."""

        ordered = _dedupe_and_sort_bars(bars)
        active = self.resolved_backend

        if active == "jsonl_gz":
            target = self._target_path(source, symbol, timeframe, ext=".jsonl.gz")
            self._write_jsonl_gz_atomic(target, ordered)
            return target

        if active == "parquet":
            target = self._target_path(source, symbol, timeframe, ext=".parquet")
            self._write_parquet_atomic(target, ordered)
            return target

        # duckdb backend writes Parquet via DuckDB
        target = self._target_path(source, symbol, timeframe, ext=".parquet")
        self._write_duckdb_parquet_atomic(target, ordered)
        return target

    def load_bars(
        self,
        source: str,
        symbol: str,
        timeframe: str,
        *,
        start_sec: int | None = None,
        end_sec: int | None = None,
    ) -> list[CanonicalBar]:
        """Load cached bars filtered by optional inclusive ``[start_sec, end_sec]`` bounds."""

        active = self.resolved_backend
        if active == "jsonl_gz":
            target = self._target_path(source, symbol, timeframe, ext=".jsonl.gz")
            if not target.exists():
                return []
            return self._read_jsonl_gz(
                target,
                source=source,
                timeframe=timeframe,
                start_sec=start_sec,
                end_sec=end_sec,
            )

        if active == "parquet":
            target = self._target_path(source, symbol, timeframe, ext=".parquet")
            if target.exists():
                return self._read_parquet(
                    target,
                    source=source,
                    timeframe=timeframe,
                    start_sec=start_sec,
                    end_sec=end_sec,
                )
            if self.backend == "auto":
                fallback = self._target_path(source, symbol, timeframe, ext=".jsonl.gz")
                if fallback.exists():
                    return self._read_jsonl_gz(
                        fallback,
                        source=source,
                        timeframe=timeframe,
                        start_sec=start_sec,
                        end_sec=end_sec,
                    )
            return []

        # duckdb backend
        target = self._target_path(source, symbol, timeframe, ext=".parquet")
        if not target.exists():
            return []
        return self._read_duckdb_parquet(
            target,
            source=source,
            timeframe=timeframe,
            start_sec=start_sec,
            end_sec=end_sec,
        )

    def list_cached(self) -> list[dict[str, Any]]:
        """List all cached bar files under ``root_dir``."""

        if not self.root_dir.exists():
            return []

        entries: list[dict[str, Any]] = []
        for path in sorted(self.root_dir.rglob("*")):
            if not path.is_file():
                continue
            name = path.name
            if name.endswith(".jsonl.gz"):
                backend_kind = "jsonl_gz"
                tf_encoded = name[: -len(".jsonl.gz")]
            elif name.endswith(".parquet"):
                backend_kind = "parquet"
                tf_encoded = name[: -len(".parquet")]
            else:
                continue

            rel_parts = path.relative_to(self.root_dir).parts
            if len(rel_parts) != 3:
                continue
            source_enc, symbol_enc, _ = rel_parts
            entries.append(
                {
                    "source": _decode_segment(source_enc),
                    "symbol": _decode_segment(symbol_enc),
                    "timeframe": _decode_segment(tf_encoded),
                    "backend": backend_kind,
                    "path": str(path),
                    "sizeBytes": int(path.stat().st_size),
                }
            )
        return entries

    @staticmethod
    def _write_jsonl_gz_atomic(target: Path, bars: Sequence[CanonicalBar]) -> None:
        write_jsonl_gz_records_atomic(
            target,
            [bar_to_record(bar) for bar in bars],
            tmp_prefix=".tmp_bars_",
        )

    @staticmethod
    def _read_jsonl_gz(
        target: Path,
        *,
        source: str,
        timeframe: str,
        start_sec: int | None,
        end_sec: int | None,
    ) -> list[CanonicalBar]:
        bars: list[CanonicalBar] = []
        with gzip.open(target, mode="rt", encoding="utf-8") as gz:
            for raw_line in gz:
                line = raw_line.strip()
                if not line:
                    continue
                rec = json.loads(line)
                ts = int(rec["time_sec"])
                if start_sec is not None and ts < start_sec:
                    continue
                if end_sec is not None and ts > end_sec:
                    continue
                bars.append(
                    _record_to_bar(
                        rec,
                        default_source=source,
                        default_timeframe=timeframe,
                    )
                )
        bars.sort(key=lambda b: b.time_sec)
        return bars

    @staticmethod
    def _import_pyarrow() -> tuple[Any, Any]:
        try:
            import pyarrow as pa  # type: ignore[import-not-found]
            import pyarrow.parquet as pq  # type: ignore[import-not-found]
        except ImportError as exc:
            raise ImportError(
                "Optional dependency 'pyarrow' is required for backend='parquet'. "
                "Install it with `pip install pyarrow` or use backend='jsonl_gz'."
            ) from exc
        return pa, pq

    @staticmethod
    def _import_duckdb() -> Any:
        try:
            import duckdb  # type: ignore[import-not-found]
        except ImportError as exc:
            raise ImportError(
                "Optional dependency 'duckdb' is required for backend='duckdb'. "
                "Install it with `pip install duckdb` or use backend='jsonl_gz'."
            ) from exc
        return duckdb

    @classmethod
    def _write_parquet_atomic(cls, target: Path, bars: Sequence[CanonicalBar]) -> None:
        pa, pq = cls._import_pyarrow()
        schema = pa.schema(
            [
                ("time_sec", pa.int64()),
                ("open", pa.float64()),
                ("high", pa.float64()),
                ("low", pa.float64()),
                ("close", pa.float64()),
                ("volume", pa.float64()),
                ("source", pa.string()),
                ("timeframe", pa.string()),
                ("closed", pa.bool_()),
            ]
        )
        columns = {
            "time_sec": [int(b.time_sec) for b in bars],
            "open": [float(b.open) for b in bars],
            "high": [float(b.high) for b in bars],
            "low": [float(b.low) for b in bars],
            "close": [float(b.close) for b in bars],
            "volume": [float(b.volume) for b in bars],
            "source": [str(b.source) for b in bars],
            "timeframe": [str(b.timeframe) for b in bars],
            "closed": [bool(b.closed) for b in bars],
        }
        table = pa.table(columns, schema=schema)

        target.parent.mkdir(parents=True, exist_ok=True)
        tmp_path: str | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="wb",
                prefix=".tmp_bars_",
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

    @classmethod
    def _read_parquet(
        cls,
        target: Path,
        *,
        source: str,
        timeframe: str,
        start_sec: int | None,
        end_sec: int | None,
    ) -> list[CanonicalBar]:
        _, pq = cls._import_pyarrow()
        table = pq.read_table(str(target))
        rows = table.to_pylist()
        bars: list[CanonicalBar] = []
        for rec in rows:
            ts = int(rec["time_sec"])
            if start_sec is not None and ts < start_sec:
                continue
            if end_sec is not None and ts > end_sec:
                continue
            bars.append(
                _record_to_bar(
                    rec,
                    default_source=source,
                    default_timeframe=timeframe,
                )
            )
        bars.sort(key=lambda b: b.time_sec)
        return bars

    @classmethod
    def _write_duckdb_parquet_atomic(
        cls, target: Path, bars: Sequence[CanonicalBar]
    ) -> None:
        duckdb = cls._import_duckdb()
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp_path: str | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="wb",
                prefix=".tmp_bars_",
                suffix=".parquet",
                dir=str(target.parent),
                delete=False,
            ) as tmp_file:
                tmp_path = tmp_file.name

            con = duckdb.connect(":memory:")
            try:
                con.execute(
                    """
                    CREATE TABLE bars (
                        time_sec BIGINT,
                        open DOUBLE,
                        high DOUBLE,
                        low DOUBLE,
                        close DOUBLE,
                        volume DOUBLE,
                        source VARCHAR,
                        timeframe VARCHAR,
                        closed BOOLEAN
                    )
                    """
                )
                if bars:
                    con.executemany(
                        "INSERT INTO bars VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        [
                            (
                                int(b.time_sec),
                                float(b.open),
                                float(b.high),
                                float(b.low),
                                float(b.close),
                                float(b.volume),
                                str(b.source),
                                str(b.timeframe),
                                bool(b.closed),
                            )
                            for b in bars
                        ],
                    )
                escaped = tmp_path.replace("'", "''")
                con.execute(f"COPY bars TO '{escaped}' (FORMAT PARQUET)")
            finally:
                con.close()
            os.replace(tmp_path, target)
            tmp_path = None
        finally:
            if tmp_path is not None and os.path.exists(tmp_path):
                try:
                    os.remove(tmp_path)
                except OSError:
                    pass

    @classmethod
    def _read_duckdb_parquet(
        cls,
        target: Path,
        *,
        source: str,
        timeframe: str,
        start_sec: int | None,
        end_sec: int | None,
    ) -> list[CanonicalBar]:
        duckdb = cls._import_duckdb()
        con = duckdb.connect(":memory:")
        try:
            clauses = ["1=1"]
            params: list[Any] = [str(target)]
            if start_sec is not None:
                clauses.append("time_sec >= ?")
                params.append(int(start_sec))
            if end_sec is not None:
                clauses.append("time_sec <= ?")
                params.append(int(end_sec))
            query = (
                "SELECT time_sec, open, high, low, close, volume, source, timeframe, closed "
                "FROM read_parquet(?) "
                f"WHERE {' AND '.join(clauses)} "
                "ORDER BY time_sec ASC"
            )
            rows = con.execute(query, params).fetchall()
        finally:
            con.close()

        return [
            CanonicalBar(
                time_sec=int(r[0]),
                open=float(r[1]),
                high=float(r[2]),
                low=float(r[3]),
                close=float(r[4]),
                volume=float(r[5]),
                source=str(r[6]) if r[6] is not None else source,
                timeframe=str(r[7]) if r[7] is not None else timeframe,
                closed=bool(r[8]) if r[8] is not None else True,
            )
            for r in rows
        ]


__all__ = [
    "CacheBackend",
    "HistoricalBarCache",
    "bar_to_record",
    "has_pyarrow",
    "record_to_bar",
    "write_jsonl_gz_records_atomic",
]
