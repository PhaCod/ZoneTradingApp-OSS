"""Local Market Data Cache (OHLCV Storage) & Background Auto-Sync Engine (Issue #36).

Uses ``zonetrading_sdk.storage.HistoricalBarCache`` (gzip-JSONL default, Parquet when
``pyarrow`` is installed) and ``OhlcMerger.merge_bars()`` for 0-gap deduplication,
indexed in SQLite ``market_cache_index`` with canonical ``instrument_id = "{source}:{symbol}"``
keys (Issue #56 cross-provider collision safe).
"""

from __future__ import annotations

from collections import OrderedDict, deque
from contextlib import contextmanager
from datetime import datetime, timezone
import logging
import os
from pathlib import Path
import threading
import time
from typing import Any, Iterator

from BE.market_data.provider import MarketDataProvider, ProviderUnavailable
from BE.workspace_storage import connection as _workspace_connection
from zonetrading_sdk.ohlc.merger import OhlcMerger
from zonetrading_sdk.ohlc.models import CanonicalBar, timeframe_to_seconds
from zonetrading_sdk.storage.parquet_cache import HistoricalBarCache

logger = logging.getLogger("MT5_Bridge")

LOCAL_CACHE_ENABLED_ENV = "ZONETRADING_LOCAL_CACHE_ENABLED"
MARKET_CACHE_DIR_ENV = "ZONETRADING_MARKET_CACHE_DIR"
MAX_MEMORY_SERIES = 64


def local_cache_enabled() -> bool:
    return os.getenv(LOCAL_CACHE_ENABLED_ENV, "1").strip().lower() not in {
        "0",
        "false",
        "off",
        "no",
    }


def canonical_instrument_id(source: str, symbol: str) -> str:
    """Canonical ``{provider}:{symbol}`` key preventing cross-provider cache collisions."""
    clean_source = str(source or "").strip().lower()
    clean_symbol = str(symbol or "").strip()
    if not clean_source or not clean_symbol:
        raise ValueError("Both source and symbol are required for canonical instrument_id.")
    return f"{clean_source}:{clean_symbol}"


def default_cache_dir() -> Path:
    configured = os.getenv(MARKET_CACHE_DIR_ENV)
    if configured:
        return Path(configured)
    users_db = os.getenv("OPENCHARTS_USERS_DB")
    base = Path(users_db).parent if users_db else Path(__file__).resolve().parent.parent
    return base / "market_cache"


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _safe_tf_seconds(timeframe: str) -> int:
    try:
        return max(1, int(timeframe_to_seconds(timeframe)))
    except Exception:
        return 60


def _bar_to_dict(bar: CanonicalBar) -> dict[str, Any]:
    ts = int(bar.time_sec)
    return {
        "time": ts,
        "timestamp": datetime.fromtimestamp(ts, tz=timezone.utc).isoformat(),
        "open": float(bar.open),
        "high": float(bar.high),
        "low": float(bar.low),
        "close": float(bar.close),
        "volume": float(bar.volume),
    }


def _dict_to_bar(item: dict[str, Any], *, source: str, timeframe: str) -> CanonicalBar | None:
    raw_t = item.get("time")
    if raw_t is None:
        return None
    ts = int(raw_t)
    if ts > 10_000_000_000:
        ts //= 1000
    try:
        return CanonicalBar(
            time_sec=ts,
            open=float(item["open"]),
            high=float(item["high"]),
            low=float(item["low"]),
            close=float(item["close"]),
            volume=float(item.get("volume", 0.0) or 0.0),
            source=source,
            timeframe=timeframe,
            closed=bool(item.get("closed", True)),
        )
    except (KeyError, TypeError, ValueError):
        return None


@contextmanager
def _index_connection() -> Iterator[Any]:
    with _workspace_connection() as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS market_cache_index (
                instrument_id TEXT NOT NULL,
                timeframe TEXT NOT NULL,
                source TEXT NOT NULL,
                symbol TEXT NOT NULL,
                first_bar_sec INTEGER,
                last_bar_sec INTEGER,
                bar_count INTEGER NOT NULL DEFAULT 0,
                last_synced_at TEXT,
                size_bytes INTEGER NOT NULL DEFAULT 0,
                auto_sync_enabled INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'idle',
                updated_at TEXT NOT NULL,
                PRIMARY KEY (instrument_id, timeframe)
            );
            CREATE INDEX IF NOT EXISTS idx_market_cache_autosync
                ON market_cache_index(auto_sync_enabled, source);
            """
        )
        yield db


class LocalMarketDataCache:
    """Read-through OHLCV cache backed by ``HistoricalBarCache`` + SQLite index."""

    def __init__(
        self,
        root_dir: str | Path | None = None,
        *,
        backend: str = "auto",
    ) -> None:
        self._explicit_root = Path(root_dir) if root_dir is not None else None
        self._backend = backend
        self._lock = threading.RLock()
        self._mem: OrderedDict[tuple[str, str, str], list[CanonicalBar]] = OrderedDict()

    def _bar_cache(self) -> HistoricalBarCache:
        root = self._explicit_root if self._explicit_root is not None else default_cache_dir()
        return HistoricalBarCache(root, backend=self._backend)  # type: ignore[arg-type]

    def _mem_get(self, key: tuple[str, str, str]) -> list[CanonicalBar] | None:
        with self._lock:
            bars = self._mem.get(key)
            if bars is not None:
                self._mem.move_to_end(key)
                return list(bars)
        return None

    def _mem_put(self, key: tuple[str, str, str], bars: list[CanonicalBar]) -> None:
        with self._lock:
            self._mem[key] = list(bars)
            self._mem.move_to_end(key)
            while len(self._mem) > MAX_MEMORY_SERIES:
                self._mem.popitem(last=False)

    def _mem_evict(self, source: str, symbol: str, timeframe: str | None = None) -> None:
        with self._lock:
            for k in list(self._mem.keys()):
                if k[0] == source and k[1] == symbol and (timeframe is None or k[2] == timeframe):
                    self._mem.pop(k, None)

    def load_series(self, source: str, symbol: str, timeframe: str) -> list[CanonicalBar]:
        key = (source.strip().lower(), symbol.strip(), timeframe.strip())
        cached = self._mem_get(key)
        if cached is not None:
            return cached
        bars = self._bar_cache().load_bars(key[0], key[1], key[2])
        if bars:
            self._mem_put(key, bars)
        return bars

    def save_series(
        self,
        source: str,
        symbol: str,
        timeframe: str,
        bars: list[CanonicalBar],
        *,
        status: str = "synced",
    ) -> Path | None:
        clean_source = source.strip().lower()
        clean_symbol = symbol.strip()
        clean_tf = timeframe.strip()
        if not bars:
            return None
        merged = OhlcMerger.merge_bars([], bars)
        target = self._bar_cache().save_bars(clean_source, clean_symbol, clean_tf, merged)
        self._mem_put((clean_source, clean_symbol, clean_tf), merged)
        size_bytes = int(target.stat().st_size) if target.exists() else 0
        self._upsert_index(
            source=clean_source,
            symbol=clean_symbol,
            timeframe=clean_tf,
            first_bar_sec=int(merged[0].time_sec),
            last_bar_sec=int(merged[-1].time_sec),
            bar_count=len(merged),
            size_bytes=size_bytes,
            status=status,
        )
        return target

    def _upsert_index(
        self,
        *,
        source: str,
        symbol: str,
        timeframe: str,
        first_bar_sec: int | None,
        last_bar_sec: int | None,
        bar_count: int,
        size_bytes: int,
        status: str,
    ) -> None:
        inst_id = canonical_instrument_id(source, symbol)
        now = _now_iso()
        with _index_connection() as db:
            db.execute(
                """INSERT INTO market_cache_index(
                    instrument_id, timeframe, source, symbol,
                    first_bar_sec, last_bar_sec, bar_count,
                    last_synced_at, size_bytes, auto_sync_enabled, status, updated_at
                ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
                ON CONFLICT(instrument_id, timeframe) DO UPDATE SET
                    first_bar_sec=excluded.first_bar_sec,
                    last_bar_sec=excluded.last_bar_sec,
                    bar_count=excluded.bar_count,
                    last_synced_at=excluded.last_synced_at,
                    size_bytes=excluded.size_bytes,
                    status=excluded.status,
                    updated_at=excluded.updated_at""",
                (
                    inst_id,
                    timeframe,
                    source,
                    symbol,
                    first_bar_sec,
                    last_bar_sec,
                    bar_count,
                    now,
                    size_bytes,
                    status,
                    now,
                ),
            )

    def set_auto_sync(
        self, source: str, symbol: str, timeframe: str, enabled: bool
    ) -> dict[str, Any]:
        clean_source = source.strip().lower()
        clean_symbol = symbol.strip()
        clean_tf = timeframe.strip()
        inst_id = canonical_instrument_id(clean_source, clean_symbol)
        now = _now_iso()
        flag = 1 if enabled else 0
        with _index_connection() as db:
            db.execute(
                """INSERT INTO market_cache_index(
                    instrument_id, timeframe, source, symbol,
                    bar_count, size_bytes, auto_sync_enabled, status, updated_at
                ) VALUES(?, ?, ?, ?, 0, 0, ?, 'idle', ?)
                ON CONFLICT(instrument_id, timeframe) DO UPDATE SET
                    auto_sync_enabled=excluded.auto_sync_enabled,
                    updated_at=excluded.updated_at""",
                (inst_id, clean_tf, clean_source, clean_symbol, flag, now),
            )
        return {
            "instrumentId": inst_id,
            "source": clean_source,
            "symbol": clean_symbol,
            "timeframe": clean_tf,
            "autoSyncEnabled": bool(enabled),
        }

    def list_index(self, *, source: str | None = None, auto_sync_only: bool = False) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        if source:
            clauses.append("source = ?")
            params.append(source.strip().lower())
        if auto_sync_only:
            clauses.append("auto_sync_enabled = 1")
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with _index_connection() as db:
            rows = db.execute(
                f"""SELECT instrument_id, timeframe, source, symbol,
                           first_bar_sec, last_bar_sec, bar_count,
                           last_synced_at, size_bytes, auto_sync_enabled, status, updated_at
                    FROM market_cache_index
                    {where}
                    ORDER BY updated_at DESC""",
                tuple(params),
            ).fetchall()
        return [
            {
                "instrumentId": row["instrument_id"],
                "timeframe": row["timeframe"],
                "source": row["source"],
                "symbol": row["symbol"],
                "firstBarSec": row["first_bar_sec"],
                "lastBarSec": row["last_bar_sec"],
                "barCount": int(row["bar_count"]),
                "lastSyncedAt": row["last_synced_at"],
                "sizeBytes": int(row["size_bytes"]),
                "autoSyncEnabled": bool(row["auto_sync_enabled"]),
                "status": row["status"],
                "updatedAt": row["updated_at"],
            }
            for row in rows
        ]

    def delete_cache(self, source: str, symbol: str, timeframe: str | None = None) -> int:
        clean_source = source.strip().lower()
        clean_symbol = symbol.strip()
        inst_id = canonical_instrument_id(clean_source, clean_symbol)
        self._mem_evict(clean_source, clean_symbol, timeframe)
        bar_cache = self._bar_cache()
        removed_files = 0
        for entry in bar_cache.list_cached():
            if (
                entry["source"] == clean_source
                and entry["symbol"] == clean_symbol
                and (timeframe is None or entry["timeframe"] == timeframe)
            ):
                p = Path(entry["path"])
                if p.exists():
                    p.unlink()
                    removed_files += 1
        with _index_connection() as db:
            if timeframe is None:
                cur = db.execute(
                    "DELETE FROM market_cache_index WHERE instrument_id = ?",
                    (inst_id,),
                )
            else:
                cur = db.execute(
                    "DELETE FROM market_cache_index WHERE instrument_id = ? AND timeframe = ?",
                    (inst_id, timeframe),
                )
            return max(removed_files, int(cur.rowcount or 0))

    def get_candles_cached(
        self,
        provider: MarketDataProvider,
        source: str,
        code: str,
        timeframe: str,
        *,
        limit: int = 100,
        from_ms: int | None = None,
        to_ms: int | None = None,
        strict: bool = False,
        now_sec: int | None = None,
    ) -> dict[str, Any]:
        """Read-through + gap-fill candle loader with 0 redundant REST calls on cache hit."""
        clean_source = source.strip().lower()
        clean_code = code.strip()
        clean_tf = timeframe.strip()
        tf_sec = _safe_tf_seconds(clean_tf)
        now = int(time.time()) if now_sec is None else int(now_sec)

        cached = self.load_series(clean_source, clean_code, clean_tf)
        merged = cached

        def _fetch(
            *,
            req_limit: int,
            req_from_ms: int | None,
            req_to_ms: int | None,
            req_strict: bool,
        ) -> tuple[str, list[CanonicalBar]]:
            payload = provider.get_candles(
                clean_code,
                clean_tf,
                limit=req_limit,
                from_ms=req_from_ms,
                to_ms=req_to_ms,
                strict=req_strict,
            )
            sym = str(payload.get("symbol") or clean_code)
            raw_candles = payload.get("candles") or []
            parsed = [
                bar
                for item in raw_candles
                if isinstance(item, dict)
                and (bar := _dict_to_bar(item, source=clean_source, timeframe=clean_tf))
                is not None
            ]
            return sym, parsed

        resolved_symbol = clean_code
        offline = False
        fetched_any = False

        try:
            if from_ms is not None and to_ms is not None:
                from_sec = int(from_ms // 1000)
                to_sec = int(to_ms // 1000)
                if not cached:
                    resolved_symbol, incoming = _fetch(
                        req_limit=limit,
                        req_from_ms=from_ms,
                        req_to_ms=to_ms,
                        req_strict=strict,
                    )
                    if incoming:
                        merged = OhlcMerger.merge_bars([], incoming)
                        fetched_any = True
                else:
                    first_sec = int(cached[0].time_sec)
                    last_sec = int(cached[-1].time_sec)
                    incoming_all: list[CanonicalBar] = []
                    if from_sec < first_sec:
                        resolved_symbol, head_bars = _fetch(
                            req_limit=limit,
                            req_from_ms=from_ms,
                            req_to_ms=first_sec * 1000,
                            req_strict=strict,
                        )
                        incoming_all.extend(head_bars)
                    if to_sec > last_sec + tf_sec:
                        resolved_symbol, tail_bars = _fetch(
                            req_limit=limit,
                            req_from_ms=last_sec * 1000,
                            req_to_ms=to_ms,
                            req_strict=strict,
                        )
                        incoming_all.extend(tail_bars)
                    if incoming_all:
                        merged = OhlcMerger.merge_bars(cached, incoming_all)
                        fetched_any = True
            else:
                # Latest `limit` bars request
                is_fresh = (
                    len(cached) >= limit
                    and int(cached[-1].time_sec) >= now - tf_sec
                )
                if not is_fresh:
                    if cached and len(cached) >= limit:
                        # Delta tail sync only; fall back to latest-limit if provider rejects ranged delta.
                        last_sec = int(cached[-1].time_sec)
                        delta_bars_needed = max(2, int((now - last_sec) // tf_sec) + 2)
                        try:
                            resolved_symbol, tail_bars = _fetch(
                                req_limit=min(limit, delta_bars_needed),
                                req_from_ms=last_sec * 1000,
                                req_to_ms=now * 1000,
                                req_strict=False,
                            )
                        except ProviderUnavailable:
                            raise
                        except Exception:
                            resolved_symbol, tail_bars = _fetch(
                                req_limit=limit,
                                req_from_ms=None,
                                req_to_ms=None,
                                req_strict=strict,
                            )
                        if tail_bars:
                            merged = OhlcMerger.merge_bars(cached, tail_bars)
                            fetched_any = True
                    else:
                        resolved_symbol, incoming = _fetch(
                            req_limit=limit,
                            req_from_ms=None,
                            req_to_ms=None,
                            req_strict=strict,
                        )
                        if incoming:
                            merged = OhlcMerger.merge_bars(cached, incoming)
                            fetched_any = True
        except ProviderUnavailable:
            if not cached:
                raise
            offline = True

        if fetched_any and merged:
            self.save_series(clean_source, clean_code, clean_tf, merged)

        if from_ms is not None and to_ms is not None:
            from_sec = int(from_ms // 1000)
            to_sec = int(to_ms // 1000)
            selected = [b for b in merged if from_sec <= int(b.time_sec) <= to_sec]
            if strict:
                selected = [b for b in selected if from_ms <= int(b.time_sec) * 1000 < to_ms]
        else:
            selected = merged[-limit:]

        result: dict[str, Any] = {
            "symbol": resolved_symbol,
            "timeframe": clean_tf,
            "candles": [_bar_to_dict(b) for b in selected],
        }
        if offline:
            result["cached"] = True
            result["offline"] = True
        return result


class ForwardAutoSync:
    """Delta auto-sync engine for watchlisted/auto-sync-enabled (instrument_id, timeframe) entries."""

    def __init__(self, cache: LocalMarketDataCache) -> None:
        self.cache = cache

    def sync_once(
        self,
        registry: Any,
        *,
        now_sec: int | None = None,
    ) -> list[dict[str, Any]]:
        now = int(time.time()) if now_sec is None else int(now_sec)
        entries = self.cache.list_index(auto_sync_only=True)
        results: list[dict[str, Any]] = []
        for entry in entries:
            source = entry["source"]
            symbol = entry["symbol"]
            timeframe = entry["timeframe"]
            provider = registry.get(source)
            if provider is None:
                results.append(
                    {"instrumentId": entry["instrumentId"], "timeframe": timeframe, "ok": False, "error": "unknown_source"}
                )
                continue
            last_sec = entry.get("lastBarSec")
            from_ms = int(last_sec) * 1000 if last_sec is not None else None
            to_ms = now * 1000 if from_ms is not None else None
            try:
                res = self.cache.get_candles_cached(
                    provider,
                    source,
                    symbol,
                    timeframe,
                    limit=200,
                    from_ms=from_ms,
                    to_ms=to_ms,
                    now_sec=now,
                )
                results.append(
                    {
                        "instrumentId": entry["instrumentId"],
                        "timeframe": timeframe,
                        "ok": True,
                        "bars": len(res.get("candles") or []),
                    }
                )
            except Exception as exc:
                results.append(
                    {
                        "instrumentId": entry["instrumentId"],
                        "timeframe": timeframe,
                        "ok": False,
                        "error": str(exc),
                    }
                )
        return results


class BackfillQueue:
    """Bounded FIFO background backfill queue to avoid exchange HTTP 429 storms."""

    def __init__(self, cache: LocalMarketDataCache, *, max_size: int = 256) -> None:
        self.cache = cache
        self._max_size = max_size
        self._lock = threading.Lock()
        self._queue: deque[dict[str, Any]] = deque()

    def enqueue(
        self,
        source: str,
        symbol: str,
        timeframe: str,
        *,
        from_ms: int,
        to_ms: int,
        limit: int = 1000,
    ) -> dict[str, Any]:
        job = {
            "instrumentId": canonical_instrument_id(source, symbol),
            "source": source.strip().lower(),
            "symbol": symbol.strip(),
            "timeframe": timeframe.strip(),
            "fromMs": int(from_ms),
            "toMs": int(to_ms),
            "limit": int(limit),
            "queuedAt": _now_iso(),
        }
        with self._lock:
            if len(self._queue) >= self._max_size:
                self._queue.popleft()
            self._queue.append(job)
        return job

    def pending_count(self) -> int:
        with self._lock:
            return len(self._queue)

    def process_one(self, registry: Any) -> dict[str, Any] | None:
        with self._lock:
            if not self._queue:
                return None
            job = self._queue.popleft()
        provider = registry.get(job["source"])
        if provider is None:
            return {**job, "ok": False, "error": "unknown_source"}
        try:
            res = self.cache.get_candles_cached(
                provider,
                job["source"],
                job["symbol"],
                job["timeframe"],
                limit=job["limit"],
                from_ms=job["fromMs"],
                to_ms=job["toMs"],
            )
            return {**job, "ok": True, "bars": len(res.get("candles") or [])}
        except Exception as exc:
            return {**job, "ok": False, "error": str(exc)}

    def process_all(self, registry: Any) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        while True:
            res = self.process_one(registry)
            if res is None:
                break
            out.append(res)
        return out
