"""SQLite WAL-backed EventFeedStore & offline-safe EventFeedAdapter implementations."""

from __future__ import annotations

import hashlib
import re
import sqlite3
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Mapping, Protocol, Sequence, runtime_checkable

from zonetrading_sdk.events_feed.models import (
    IMPACT_RANK,
    EventImpact,
    EventKind,
    MarketEvent,
    normalize_event_impact,
    normalize_event_kind,
)


@runtime_checkable
class EventFeedAdapter(Protocol):
    """Protocol for pluggable macro, corporate, and news event feed adapters."""

    source_id: str

    def fetch_events(
        self,
        *,
        from_sec: int | None = None,
        to_sec: int | None = None,
    ) -> list[MarketEvent]:
        """Fetch normalized ``MarketEvent`` items optionally bounded to ``[from_sec, to_sec]``."""
        ...


def _parse_ff_timestamp_sec(raw_date: Any, raw_ts: Any = None) -> int | None:
    if raw_ts is not None and not isinstance(raw_ts, bool):
        try:
            ts_int = int(raw_ts)
            if ts_int > 10_000_000_000:
                ts_int //= 1000
            return ts_int
        except (TypeError, ValueError):
            pass

    if isinstance(raw_date, (int, float)) and not isinstance(raw_date, bool):
        ts_int = int(raw_date)
        if ts_int > 10_000_000_000:
            ts_int //= 1000
        return ts_int

    text = str(raw_date or "").strip()
    if not text:
        return None
    if text.isdigit():
        ts_int = int(text)
        if ts_int > 10_000_000_000:
            ts_int //= 1000
        return ts_int

    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return int(parsed.timestamp())
    except ValueError:
        pass

    cleaned = re.sub(r"\s+(All Day|Tentative)$", "", text, flags=re.IGNORECASE).strip()
    for fmt in ("%m-%d-%Y %I:%M%p", "%m-%d-%Y %H:%M", "%m-%d-%Y", "%Y-%m-%d %H:%M:%S"):
        try:
            parsed = datetime.strptime(cleaned, fmt).replace(tzinfo=timezone.utc)
            return int(parsed.timestamp())
        except ValueError:
            continue
    return None


def _map_ff_impact(raw_impact: Any) -> EventImpact:
    text = str(raw_impact or "").strip().lower()
    if "high" in text:
        return "HIGH"
    if "med" in text:
        return "MEDIUM"
    if "low" in text or "holiday" in text or "non-economic" in text or not text:
        return "LOW"
    return normalize_event_impact(text)


class ForexFactoryEventAdapter:
    """Offline/mock-safe adapter normalizing ForexFactory-shaped calendar records.

    By default (when neither ``events`` nor ``fetcher`` is supplied), ``fetch_events``
    performs zero network I/O and returns ``[]``.
    """

    source_id: str = "forex_factory"

    def __init__(
        self,
        *,
        events: Sequence[Mapping[str, Any]] | None = None,
        fetcher: Callable[[], Sequence[Mapping[str, Any]]] | None = None,
    ) -> None:
        self._static_events = list(events) if events is not None else None
        self._fetcher = fetcher

    @classmethod
    def parse_raw_event(cls, raw: Mapping[str, Any]) -> MarketEvent | None:
        title = str(raw.get("title") or raw.get("event") or "").strip()
        ccy = str(
            raw.get("currency_or_symbol")
            or raw.get("currencyOrSymbol")
            or raw.get("country")
            or raw.get("currency")
            or ""
        ).strip().upper()
        if not title or not ccy:
            return None

        scheduled_at_sec = _parse_ff_timestamp_sec(
            raw.get("scheduled_at_sec")
            if raw.get("scheduled_at_sec") is not None
            else raw.get("scheduledAtSec", raw.get("date")),
            raw.get("timestamp"),
        )
        if scheduled_at_sec is None:
            return None

        impact = _map_ff_impact(raw.get("impact"))
        raw_id = str(raw.get("event_id") or raw.get("eventId") or raw.get("id") or "").strip()
        if not raw_id:
            digest = hashlib.sha256(
                f"{cls.source_id}|{ccy}|{title}|{scheduled_at_sec}".encode("utf-8")
            ).hexdigest()[:20]
            raw_id = f"ff_{digest}"

        return MarketEvent(
            event_id=raw_id,
            kind="macro",
            title=title,
            impact=impact,
            currency_or_symbol=ccy,
            scheduled_at_sec=scheduled_at_sec,
            actual=raw.get("actual"),
            forecast=raw.get("forecast"),
            previous=raw.get("previous"),
            source=str(raw.get("source") or cls.source_id),
        )

    def fetch_events(
        self,
        *,
        from_sec: int | None = None,
        to_sec: int | None = None,
    ) -> list[MarketEvent]:
        if self._static_events is not None:
            raw_rows: Sequence[Mapping[str, Any]] = self._static_events
        elif self._fetcher is not None:
            raw_rows = self._fetcher()
        else:
            return []

        out: list[MarketEvent] = []
        for row in raw_rows:
            if not isinstance(row, Mapping):
                continue
            ev = self.parse_raw_event(row)
            if ev is None:
                continue
            if from_sec is not None and ev.scheduled_at_sec < int(from_sec):
                continue
            if to_sec is not None and ev.scheduled_at_sec > int(to_sec):
                continue
            out.append(ev)
        out.sort(key=lambda item: (item.scheduled_at_sec, item.event_id))
        return out


class EventFeedStore:
    """Thread-safe SQLite (WAL mode) persistence and query store for ``MarketEvent``."""

    def __init__(self, db_path: str | Path = ":memory:") -> None:
        self._raw_path = str(db_path)
        self._is_memory = self._raw_path == ":memory:" or self._raw_path.startswith("file::memory:")
        self._lock = threading.RLock()
        if not self._is_memory:
            Path(self._raw_path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(self._raw_path, timeout=10.0, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            self._conn.execute("PRAGMA busy_timeout=10000")
            if not self._is_memory:
                self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS market_events (
                    event_id TEXT PRIMARY KEY,
                    kind TEXT NOT NULL,
                    title TEXT NOT NULL,
                    impact TEXT NOT NULL,
                    currency_or_symbol TEXT NOT NULL,
                    scheduled_at_sec INTEGER NOT NULL,
                    actual TEXT,
                    forecast TEXT,
                    previous TEXT,
                    source TEXT NOT NULL DEFAULT '',
                    updated_at_sec INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_market_events_sched
                    ON market_events(scheduled_at_sec);
                CREATE INDEX IF NOT EXISTS idx_market_events_ccy_sched
                    ON market_events(currency_or_symbol, scheduled_at_sec);
                CREATE INDEX IF NOT EXISTS idx_market_events_kind_impact
                    ON market_events(kind, impact, scheduled_at_sec);
                """
            )
            self._conn.commit()

    def journal_mode(self) -> str:
        with self._lock:
            row = self._conn.execute("PRAGMA journal_mode").fetchone()
            return str(row[0]).lower() if row else ""

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def __enter__(self) -> EventFeedStore:
        return self

    def __exit__(self, *_args: Any) -> None:
        self.close()

    @staticmethod
    def _row_to_event(row: sqlite3.Row) -> MarketEvent:
        return MarketEvent(
            event_id=row["event_id"],
            kind=row["kind"],
            title=row["title"],
            impact=row["impact"],
            currency_or_symbol=row["currency_or_symbol"],
            scheduled_at_sec=int(row["scheduled_at_sec"]),
            actual=row["actual"],
            forecast=row["forecast"],
            previous=row["previous"],
            source=row["source"],
        )

    def upsert(self, event: MarketEvent) -> None:
        self.upsert_many((event,))

    def upsert_many(self, events: Sequence[MarketEvent]) -> int:
        if not events:
            return 0
        now_sec = int(time.time())
        rows = [
            (
                ev.event_id,
                ev.kind,
                ev.title,
                ev.impact,
                ev.currency_or_symbol,
                int(ev.scheduled_at_sec),
                ev.actual,
                ev.forecast,
                ev.previous,
                ev.source,
                now_sec,
            )
            for ev in events
        ]
        with self._lock:
            self._conn.executemany(
                """
                INSERT INTO market_events (
                    event_id, kind, title, impact, currency_or_symbol,
                    scheduled_at_sec, actual, forecast, previous, source, updated_at_sec
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(event_id) DO UPDATE SET
                    kind = excluded.kind,
                    title = excluded.title,
                    impact = excluded.impact,
                    currency_or_symbol = excluded.currency_or_symbol,
                    scheduled_at_sec = excluded.scheduled_at_sec,
                    actual = excluded.actual,
                    forecast = excluded.forecast,
                    previous = excluded.previous,
                    source = excluded.source,
                    updated_at_sec = excluded.updated_at_sec
                """,
                rows,
            )
            self._conn.commit()
        return len(rows)

    def get(self, event_id: str) -> MarketEvent | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM market_events WHERE event_id = ?",
                (str(event_id),),
            ).fetchone()
            return self._row_to_event(row) if row is not None else None

    def delete(self, event_id: str) -> bool:
        with self._lock:
            cursor = self._conn.execute(
                "DELETE FROM market_events WHERE event_id = ?",
                (str(event_id),),
            )
            self._conn.commit()
            return bool(cursor.rowcount)

    def count(self) -> int:
        with self._lock:
            row = self._conn.execute("SELECT COUNT(*) FROM market_events").fetchone()
            return int(row[0]) if row else 0

    def sync_from_adapter(
        self,
        adapter: EventFeedAdapter,
        *,
        from_sec: int | None = None,
        to_sec: int | None = None,
    ) -> int:
        fetched = adapter.fetch_events(from_sec=from_sec, to_sec=to_sec)
        return self.upsert_many(fetched)

    def query(
        self,
        *,
        from_sec: int | None = None,
        to_sec: int | None = None,
        impact: EventImpact | str | Sequence[str] | None = None,
        min_impact: EventImpact | str | None = None,
        kind: EventKind | str | Sequence[str] | None = None,
        currency_or_symbol: str | Sequence[str] | None = None,
        source: str | None = None,
        limit: int | None = 500,
    ) -> list[MarketEvent]:
        clauses: list[str] = []
        params: list[Any] = []

        if from_sec is not None:
            clauses.append("scheduled_at_sec >= ?")
            params.append(int(from_sec))
        if to_sec is not None:
            clauses.append("scheduled_at_sec <= ?")
            params.append(int(to_sec))

        if impact is not None:
            if isinstance(impact, str):
                if impact.strip().lower() not in {"", "all"}:
                    clauses.append("impact = ?")
                    params.append(normalize_event_impact(impact))
            else:
                impacts = [normalize_event_impact(item) for item in impact]
                if not impacts:
                    return []
                placeholders = ", ".join("?" for _ in impacts)
                clauses.append(f"impact IN ({placeholders})")
                params.extend(impacts)

        if min_impact is not None:
            min_norm = normalize_event_impact(min_impact)
            min_rank = IMPACT_RANK[min_norm]
            allowed_impacts = [k for k, rank in IMPACT_RANK.items() if rank >= min_rank]
            placeholders = ", ".join("?" for _ in allowed_impacts)
            clauses.append(f"impact IN ({placeholders})")
            params.extend(allowed_impacts)

        if kind is not None:
            if isinstance(kind, str):
                if kind.strip().lower() not in {"", "all"}:
                    clauses.append("kind = ?")
                    params.append(normalize_event_kind(kind))
            else:
                kinds = [normalize_event_kind(item) for item in kind]
                if not kinds:
                    return []
                placeholders = ", ".join("?" for _ in kinds)
                clauses.append(f"kind IN ({placeholders})")
                params.extend(kinds)

        if currency_or_symbol is not None:
            if isinstance(currency_or_symbol, str):
                clean = currency_or_symbol.strip().upper()
                if clean:
                    clauses.append("currency_or_symbol = ?")
                    params.append(clean)
            else:
                tokens = sorted(
                    {str(item).strip().upper() for item in currency_or_symbol if str(item).strip()}
                )
                if not tokens:
                    return []
                placeholders = ", ".join("?" for _ in tokens)
                clauses.append(f"currency_or_symbol IN ({placeholders})")
                params.extend(tokens)

        if source is not None and source.strip():
            clauses.append("source = ?")
            params.append(source.strip())

        sql = "SELECT * FROM market_events"
        if clauses:
            sql += " WHERE " + " AND ".join(clauses)
        sql += " ORDER BY scheduled_at_sec ASC, event_id ASC"
        if limit is not None:
            sql += " LIMIT ?"
            params.append(max(0, int(limit)))

        with self._lock:
            rows = self._conn.execute(sql, params).fetchall()
        return [self._row_to_event(row) for row in rows]
