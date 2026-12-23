"""Recorded order-book liquidity heatmap built only from real broker depth.

MT5 has no historical order book, so history exists only for periods this server
recorded. While a chart asks for a symbol's heatmap, a background thread samples
``market_book_get`` about once per second. Each snapshot is added to a base time
bucket per price level in a separate SQLite database with bounded retention. A
query re-aggregates the base buckets into chart-timeframe columns and price bins
and returns the average resting volume per bin. Nothing is estimated: empty DOM
snapshots are counted as unavailable and produce no cells.
"""

from __future__ import annotations

import math
import os
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Callable, Iterable

from fastapi import APIRouter, Depends, HTTPException, Query

Sampler = Callable[[str], tuple[str, dict]]

RETENTION_ENV = "ZONETRADING_LIQUIDITY_RETENTION_DAYS"
DATABASE_ENV = "ZONETRADING_LIQUIDITY_DB"
DEFAULT_RETENTION_DAYS = 7.0
BASE_BUCKET_SECONDS = 5
INTEREST_SECONDS = 120.0
EMPTY_BACKOFF_SECONDS = 30.0
MAX_COLUMNS = 2000
MAX_BINS_PER_COLUMN = 600
MAX_SYMBOLS = 16


def retention_days() -> float:
    try:
        value = float(os.getenv(RETENTION_ENV, DEFAULT_RETENTION_DAYS))
    except ValueError:
        return DEFAULT_RETENTION_DAYS
    return (
        min(90.0, max(0.05, value)) if math.isfinite(value) else DEFAULT_RETENTION_DAYS
    )


def default_database() -> Path:
    configured = os.getenv(DATABASE_ENV)
    if configured:
        return Path(configured)
    users = os.getenv("OPENCHARTS_USERS_DB")
    folder = Path(users).parent if users else Path(__file__).parent
    return folder / "zonetrading-liquidity.sqlite3"


class LiquidityStore:
    """Base-bucket depth totals: sum of resting volume and snapshot counts."""

    def __init__(self, path: Path | str, bucket_seconds: int = BASE_BUCKET_SECONDS):
        self.path = str(path)
        self.bucket_seconds = max(1, int(bucket_seconds))
        self._lock = threading.Lock()
        Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        with self._connect() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS liquidity_levels (
                  source TEXT NOT NULL, symbol TEXT NOT NULL, bucket INTEGER NOT NULL,
                  price REAL NOT NULL, bid REAL NOT NULL, ask REAL NOT NULL,
                  PRIMARY KEY (source, symbol, bucket, price)
                ) WITHOUT ROWID;
                CREATE INDEX IF NOT EXISTS idx_liquidity_levels_bucket
                  ON liquidity_levels (bucket);
                CREATE TABLE IF NOT EXISTS liquidity_samples (
                  source TEXT NOT NULL, symbol TEXT NOT NULL, bucket INTEGER NOT NULL,
                  samples INTEGER NOT NULL, empty INTEGER NOT NULL,
                  PRIMARY KEY (source, symbol, bucket)
                ) WITHOUT ROWID;
                CREATE INDEX IF NOT EXISTS idx_liquidity_samples_bucket
                  ON liquidity_samples (bucket);
                """)

    @contextmanager
    def _connect(self):
        """One committed (or rolled back) transaction; the connection always closes."""
        connection = sqlite3.connect(self.path, timeout=10)
        try:
            connection.execute("PRAGMA busy_timeout=10000")
            connection.execute("PRAGMA synchronous=NORMAL")
            with connection:
                yield connection
        finally:
            connection.close()

    def record(self, source: str, symbol: str, snapshots: Iterable[tuple[float, list]]):
        """Adds ``(unix seconds, levels)`` snapshots; levels are serialize_depth rows."""
        size = self.bucket_seconds
        samples: dict[int, list[int]] = {}
        levels: dict[tuple[int, float], list[float]] = {}
        for at, rows in snapshots:
            bucket = int(at // size) * size
            counts = samples.setdefault(bucket, [0, 0])
            counts[0] += 1
            valid = 0
            for row in rows or ():
                price = float(row.get("price", 0))
                volume = float(row.get("volume", 0))
                if not (math.isfinite(price) and math.isfinite(volume)):
                    continue
                if price <= 0 or volume <= 0 or row.get("side") not in {"bid", "ask"}:
                    continue
                valid += 1
                cell = levels.setdefault((bucket, round(price, 10)), [0.0, 0.0])
                cell[0 if row["side"] == "bid" else 1] += volume
            if not valid:
                counts[1] += 1
        if not samples:
            return
        with self._lock, self._connect() as db:
            db.executemany(
                """
                INSERT INTO liquidity_samples VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (source, symbol, bucket) DO UPDATE SET
                  samples = samples + excluded.samples, empty = empty + excluded.empty
                """,
                [(source, symbol, b, c[0], c[1]) for b, c in samples.items()],
            )
            db.executemany(
                """
                INSERT INTO liquidity_levels VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT (source, symbol, bucket, price) DO UPDATE SET
                  bid = bid + excluded.bid, ask = ask + excluded.ask
                """,
                [(source, symbol, b, p, v[0], v[1]) for (b, p), v in levels.items()],
            )

    def prune(self, now: float, days: float):
        cutoff = int(now - days * 86400)
        with self._lock, self._connect() as db:
            db.execute("DELETE FROM liquidity_levels WHERE bucket < ?", (cutoff,))
            db.execute("DELETE FROM liquidity_samples WHERE bucket < ?", (cutoff,))

    def grid(
        self,
        source: str,
        symbol: str,
        start: int,
        end: int,
        timeframe: int,
        step: float,
        anchor: int = 0,
        until: int | None = None,
    ) -> dict:
        """Columns of ``[price bin, average resting volume]`` per chart bucket.

        ``until`` (unix seconds) keeps only base buckets that ended at or before
        it, so replay never sees depth recorded after its cursor.
        """
        size = self.bucket_seconds
        frame = max(int(timeframe), size)
        stop = end if until is None else min(end, int(until // size) * size)
        last = stop - size
        column = (
            lambda bucket: (bucket - anchor) // frame * frame + anchor
        )  # noqa: E731
        effective_start = (
            max(start, column(last) - (MAX_COLUMNS - 1) * frame)
            if last >= start
            else start
        )
        samples: dict[int, int] = {}
        empty = 0
        total = 0
        bins: dict[int, dict[int, float]] = {}
        with self._connect() as db:
            for bucket, count, blank in db.execute(
                """
                SELECT bucket, samples, empty FROM liquidity_samples
                WHERE source = ? AND symbol = ? AND bucket >= ? AND bucket <= ?
                """,
                (source, symbol, effective_start, last),
            ):
                key = column(bucket)
                samples[key] = samples.get(key, 0) + count
                empty += blank
                total += count
            for bucket, price, volume in db.execute(
                """
                SELECT bucket, price, bid + ask FROM liquidity_levels
                WHERE source = ? AND symbol = ? AND bucket >= ? AND bucket <= ?
                """,
                (source, symbol, effective_start, last),
            ):
                index = math.floor(price / step + 1e-9)
                cells = bins.setdefault(column(bucket), {})
                cells[index] = cells.get(index, 0.0) + volume
        columns = []
        for key in sorted(bins)[-MAX_COLUMNS:]:
            count = max(1, samples.get(key, 1))
            cells = sorted(bins[key].items())
            if len(cells) > MAX_BINS_PER_COLUMN:
                cells = sorted(cells, key=lambda cell: -cell[1])[:MAX_BINS_PER_COLUMN]
                cells.sort()
            columns.append(
                {
                    "time": key,
                    "samples": count,
                    "levels": [
                        [float(f"{index * step:.10g}"), round(volume / count, 6)]
                        for index, volume in cells
                    ],
                }
            )
        return {
            "bucketSeconds": frame,
            "baseSeconds": size,
            "step": step,
            "samples": total,
            "emptySamples": empty,
            "columns": columns,
        }


class LiquidityRecorder:
    """Samples depth for symbols that charts recently requested, ~1 Hz each."""

    def __init__(
        self,
        store: LiquidityStore,
        sampler: Sampler,
        clock: Callable[[], float] = time.time,
        interval: float = 1.0,
        min_interval: Callable[[str], float] = lambda _symbol: 0.0,
    ):
        self.store = store
        self.sampler = sampler
        self.clock = clock
        self.interval = interval
        # Exchange depth is request-weight metered; such sources sample slower.
        self.min_interval = min_interval
        self._interest: dict[str, float] = {}
        self._status: dict[str, dict] = {}
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self._pruned = 0.0

    def touch(self, symbol: str):
        now = self.clock()
        with self._lock:
            self._interest[symbol] = now + INTEREST_SECONDS
            if len(self._interest) > MAX_SYMBOLS:
                oldest = min(self._interest, key=self._interest.get)
                self._interest.pop(oldest, None)
            running = self._thread is not None and self._thread.is_alive()
            if not running and not self._stop.is_set():
                self._thread = threading.Thread(
                    target=self._run, name="liquidity-recorder", daemon=True
                )
                self._thread.start()

    def status(self, symbol: str) -> dict:
        with self._lock:
            return dict(self._status.get(symbol, {}))

    def active(self) -> list[str]:
        now = self.clock()
        with self._lock:
            for symbol in [s for s, until in self._interest.items() if until < now]:
                self._interest.pop(symbol, None)
            return list(self._interest)

    def sample_once(self) -> int:
        """One sampling pass. Returns the number of snapshots stored."""
        now = self.clock()
        stored = 0
        for symbol in self.active():
            state = self.status(symbol)
            if state.get("available") is False and now < state.get("retryAt", 0):
                continue
            spacing = self.min_interval(symbol)
            if spacing and now - state.get("lastSample", 0) < spacing - 0.05:
                continue
            try:
                source, depth = self.sampler(symbol)
            except Exception as error:  # broker offline/denied: report, keep thread
                with self._lock:
                    self._status[symbol] = {
                        "available": False,
                        "error": type(error).__name__,
                        "retryAt": now + EMPTY_BACKOFF_SECONDS,
                    }
                continue
            levels = list(depth.get("levels") or [])
            available = bool(levels) and depth.get("available", True) is not False
            self.store.record(source, symbol, [(now, levels if available else [])])
            stored += 1
            with self._lock:
                self._status[symbol] = {
                    "available": available,
                    "source": source,
                    "lastSample": now,
                    "retryAt": now + EMPTY_BACKOFF_SECONDS if not available else 0,
                }
        if now - self._pruned > 600:
            self._pruned = now
            self.store.prune(now, retention_days())
        return stored

    def _run(self):
        while not self._stop.is_set():
            started = time.monotonic()
            if not self.active():
                return
            try:
                self.sample_once()
            except Exception:  # never let one failed write end recording
                pass
            self._stop.wait(max(0.05, self.interval - (time.monotonic() - started)))

    def stop(self):
        self._stop.set()


def _exchange(symbol: str):
    """``(provider, code)`` for a recorded exchange source (Binance), else None."""
    from BE.market_data.registry import active_registry

    provider, _source, code = active_registry().resolve(symbol)
    if provider is not None and hasattr(provider, "get_depth"):
        return provider, code
    return None


def _native_sampler(symbol: str) -> tuple[str, dict]:
    exchange = _exchange(symbol)
    if exchange is not None:
        provider, code = exchange
        return provider.id, provider.get_depth(code)

    from BE.managed_market import bound_handle, market_read
    from BE.market_depth import read_depth

    @market_read
    def sample(name: str):
        handle = bound_handle()
        return (str(handle.id) if handle is not None else "native"), read_depth(name)

    return sample(symbol)


def _native_source(symbol: str | None = None) -> str:
    exchange = _exchange(symbol) if symbol else None
    if exchange is not None:
        return exchange[0].id

    from BE.managed_market import bound_handle, market_read

    @market_read
    def identify():
        handle = bound_handle()
        return str(handle.id) if handle is not None else "native"

    return identify()


def _sample_spacing(symbol: str) -> float:
    return 2.0 if _exchange(symbol) is not None else 0.0


class LiquidityService:
    def __init__(
        self,
        store: LiquidityStore,
        recorder: LiquidityRecorder,
        source: Callable[..., str],
    ):
        self.store = store
        self.recorder = recorder
        self.source = source


_service: LiquidityService | None = None
_service_lock = threading.Lock()


def liquidity_service() -> LiquidityService:
    global _service
    with _service_lock:
        if _service is None:
            store = LiquidityStore(default_database())
            _service = LiquidityService(
                store,
                LiquidityRecorder(store, _native_sampler, min_interval=_sample_spacing),
                _native_source,
            )
        return _service


router = APIRouter(prefix="/mt5", tags=["market"])


@router.get("/liquidity/{symbol:path}")
def liquidity_heatmap(
    symbol: str,
    from_ms: int = Query(alias="from"),
    to_ms: int = Query(alias="to"),
    timeframe: int = Query(60, ge=1, le=604800),
    step: float = Query(..., gt=0),
    anchor: int = 0,
    until: int | None = None,
    service: LiquidityService = Depends(liquidity_service),
):
    return liquidity_payload(
        service, symbol, from_ms, to_ms, timeframe, step, anchor, until
    )


def liquidity_payload(
    service: LiquidityService,
    symbol: str,
    from_ms: int,
    to_ms: int,
    timeframe: int,
    step: float,
    anchor: int = 0,
    until: int | None = None,
) -> dict:
    if not math.isfinite(step) or to_ms <= from_ms:
        raise HTTPException(status_code=422, detail="Invalid liquidity range")
    start, end = from_ms // 1000, -(-to_ms // 1000)
    frame = max(timeframe, service.store.bucket_seconds)
    if (end - start) / frame > MAX_COLUMNS:
        start = end - MAX_COLUMNS * frame
    try:
        source = service.source(symbol)
    except TypeError:  # injected single-source callables (tests, older hosts)
        source = service.source()
    # Replay reads history only; it never starts or extends live recording.
    if until is None:
        service.recorder.touch(symbol)
    grid = service.store.grid(
        source,
        symbol,
        start,
        end,
        timeframe,
        step,
        anchor,
        None if until is None else until // 1000,
    )
    status = service.recorder.status(symbol)
    available = status.get("available")
    if available is None and grid["samples"]:
        available = grid["samples"] > grid["emptySamples"]
    return {
        "symbol": symbol,
        "source": source,
        "available": available,
        "recording": until is None,
        "retentionDays": retention_days(),
        **grid,
    }
