"""Issue #48: Point-in-Time (PiT) Fundamental Store (Qlib-inspired).

Pure Python stdlib + ``sqlite3`` (WAL mode).
Guarantees 0% future-data leakage via strict ``announced_at_sec <= as_of_sec``
filtering (handling restatements and out-of-order filings by ordering on
``period_end_sec DESC, announced_at_sec DESC``) and anti-survivorship bias via
``delisted_at_sec IS NULL OR delisted_at_sec > as_of_sec``.
"""

from __future__ import annotations

import math
import sqlite3
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

from zonetrading_sdk.equities.fundamentals import FundamentalSnapshot


def _clean_optional_float(value: Any) -> float | None:
    """Return a finite float or None if missing/bool/NaN/Inf."""
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


def _clean_symbol(symbol: str) -> str:
    cleaned = str(symbol).strip()
    if not cleaned:
        raise ValueError("symbol must be a non-empty string")
    return cleaned


def _clean_optional_int(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    return int(value)


@dataclass(frozen=True)
class PitFundamentalRecord:
    """Point-in-time equity fundamental filing with reporting & announcement timestamps."""

    symbol: str
    period_end_sec: int
    announced_at_sec: int
    pe: float | None = None
    pb: float | None = None
    roe: float | None = None
    roa: float | None = None
    eps_growth: float | None = None
    revenue_growth: float | None = None
    debt_to_equity: float | None = None
    free_cash_flow: float | None = None
    market_cap: float | None = None
    avg_daily_value: float | None = None
    sector: str = ""
    currency: str = "VND"
    delisted_at_sec: int | None = None

    def to_fundamental_snapshot(
        self,
        *,
        as_of_sec: int | None = None,
    ) -> FundamentalSnapshot:
        """Convert to a ``FundamentalSnapshot`` compatible with equities scoring/screening."""
        resolved_as_of = (
            int(as_of_sec) if as_of_sec is not None else int(self.announced_at_sec)
        )
        return FundamentalSnapshot(
            symbol=str(self.symbol),
            pe=_clean_optional_float(self.pe),
            pb=_clean_optional_float(self.pb),
            roe=_clean_optional_float(self.roe),
            roa=_clean_optional_float(self.roa),
            eps_growth=_clean_optional_float(self.eps_growth),
            revenue_growth=_clean_optional_float(self.revenue_growth),
            debt_to_equity=_clean_optional_float(self.debt_to_equity),
            free_cash_flow=_clean_optional_float(self.free_cash_flow),
            market_cap=_clean_optional_float(self.market_cap),
            avg_daily_value=_clean_optional_float(self.avg_daily_value),
            sector=str(self.sector),
            currency=str(self.currency),
            as_of_sec=resolved_as_of,
        )

    def payload(self) -> dict[str, Any]:
        """Serialize record to a JSON-safe camelCase dict (0 NaN/Inf)."""
        return {
            "symbol": str(self.symbol),
            "periodEndSec": int(self.period_end_sec),
            "announcedAtSec": int(self.announced_at_sec),
            "delistedAtSec": _clean_optional_int(self.delisted_at_sec),
            "pe": _clean_optional_float(self.pe),
            "pb": _clean_optional_float(self.pb),
            "roe": _clean_optional_float(self.roe),
            "roa": _clean_optional_float(self.roa),
            "epsGrowth": _clean_optional_float(self.eps_growth),
            "revenueGrowth": _clean_optional_float(self.revenue_growth),
            "debtToEquity": _clean_optional_float(self.debt_to_equity),
            "freeCashFlow": _clean_optional_float(self.free_cash_flow),
            "marketCap": _clean_optional_float(self.market_cap),
            "avgDailyValue": _clean_optional_float(self.avg_daily_value),
            "sector": str(self.sector),
            "currency": str(self.currency),
        }


_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS pit_fundamentals (
    symbol TEXT NOT NULL,
    period_end_sec INTEGER NOT NULL,
    announced_at_sec INTEGER NOT NULL,
    pe REAL,
    pb REAL,
    roe REAL,
    roa REAL,
    eps_growth REAL,
    revenue_growth REAL,
    debt_to_equity REAL,
    free_cash_flow REAL,
    market_cap REAL,
    avg_daily_value REAL,
    sector TEXT NOT NULL DEFAULT '',
    currency TEXT NOT NULL DEFAULT 'VND',
    delisted_at_sec INTEGER,
    PRIMARY KEY (symbol, period_end_sec, announced_at_sec)
);

CREATE INDEX IF NOT EXISTS idx_pit_fundamentals_lookup
    ON pit_fundamentals (symbol, announced_at_sec, period_end_sec DESC);

CREATE INDEX IF NOT EXISTS idx_pit_fundamentals_announced
    ON pit_fundamentals (announced_at_sec);

CREATE TABLE IF NOT EXISTS pit_symbols (
    symbol TEXT PRIMARY KEY,
    delisted_at_sec INTEGER
);
"""


def _row_to_record(
    row: sqlite3.Row,
    *,
    delisted_override: int | None = None,
) -> PitFundamentalRecord:
    delisted_raw = (
        delisted_override
        if delisted_override is not None
        else row["delisted_at_sec"]
    )
    return PitFundamentalRecord(
        symbol=str(row["symbol"]),
        period_end_sec=int(row["period_end_sec"]),
        announced_at_sec=int(row["announced_at_sec"]),
        pe=_clean_optional_float(row["pe"]),
        pb=_clean_optional_float(row["pb"]),
        roe=_clean_optional_float(row["roe"]),
        roa=_clean_optional_float(row["roa"]),
        eps_growth=_clean_optional_float(row["eps_growth"]),
        revenue_growth=_clean_optional_float(row["revenue_growth"]),
        debt_to_equity=_clean_optional_float(row["debt_to_equity"]),
        free_cash_flow=_clean_optional_float(row["free_cash_flow"]),
        market_cap=_clean_optional_float(row["market_cap"]),
        avg_daily_value=_clean_optional_float(row["avg_daily_value"]),
        sector=str(row["sector"] or ""),
        currency=str(row["currency"] or "VND"),
        delisted_at_sec=_clean_optional_int(delisted_raw),
    )


class PitFundamentalStore:
    """SQLite-backed Point-in-Time fundamental data store (WAL mode)."""

    def __init__(self, db_path: str | Path = ":memory:") -> None:
        self._db_path = str(db_path)
        if self._db_path != ":memory:":
            Path(self._db_path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(self._db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL;")
            self._conn.execute("PRAGMA synchronous=NORMAL;")
            self._conn.execute("PRAGMA busy_timeout=5000;")
            self._conn.executescript(_SCHEMA_SQL)
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def __enter__(self) -> PitFundamentalStore:
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        self.close()

    def _upsert_unlocked(self, record: PitFundamentalRecord) -> None:
        symbol = _clean_symbol(record.symbol)
        period_end_sec = int(record.period_end_sec)
        announced_at_sec = int(record.announced_at_sec)
        delisted_at_sec = _clean_optional_int(record.delisted_at_sec)

        self._conn.execute(
            """
            INSERT INTO pit_fundamentals (
                symbol, period_end_sec, announced_at_sec,
                pe, pb, roe, roa, eps_growth, revenue_growth,
                debt_to_equity, free_cash_flow, market_cap, avg_daily_value,
                sector, currency, delisted_at_sec
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(symbol, period_end_sec, announced_at_sec) DO UPDATE SET
                pe = excluded.pe,
                pb = excluded.pb,
                roe = excluded.roe,
                roa = excluded.roa,
                eps_growth = excluded.eps_growth,
                revenue_growth = excluded.revenue_growth,
                debt_to_equity = excluded.debt_to_equity,
                free_cash_flow = excluded.free_cash_flow,
                market_cap = excluded.market_cap,
                avg_daily_value = excluded.avg_daily_value,
                sector = excluded.sector,
                currency = excluded.currency,
                delisted_at_sec = COALESCE(excluded.delisted_at_sec, pit_fundamentals.delisted_at_sec)
            """,
            (
                symbol,
                period_end_sec,
                announced_at_sec,
                _clean_optional_float(record.pe),
                _clean_optional_float(record.pb),
                _clean_optional_float(record.roe),
                _clean_optional_float(record.roa),
                _clean_optional_float(record.eps_growth),
                _clean_optional_float(record.revenue_growth),
                _clean_optional_float(record.debt_to_equity),
                _clean_optional_float(record.free_cash_flow),
                _clean_optional_float(record.market_cap),
                _clean_optional_float(record.avg_daily_value),
                str(record.sector or ""),
                str(record.currency or "VND"),
                delisted_at_sec,
            ),
        )
        self._conn.execute(
            """
            INSERT INTO pit_symbols (symbol, delisted_at_sec)
            VALUES (?, ?)
            ON CONFLICT(symbol) DO UPDATE SET
                delisted_at_sec = COALESCE(excluded.delisted_at_sec, pit_symbols.delisted_at_sec)
            """,
            (symbol, delisted_at_sec),
        )

    def upsert(self, record: PitFundamentalRecord) -> None:
        """Insert or update a single Point-in-Time fundamental filing."""
        with self._lock:
            self._upsert_unlocked(record)
            self._conn.commit()

    def insert(self, record: PitFundamentalRecord) -> None:
        """Alias for ``upsert``."""
        self.upsert(record)

    def upsert_many(self, records: Sequence[PitFundamentalRecord]) -> int:
        """Batch-upsert Point-in-Time fundamental filings inside one transaction."""
        if not records:
            return 0
        with self._lock:
            for rec in records:
                self._upsert_unlocked(rec)
            self._conn.commit()
        return len(records)

    def mark_delisted(self, symbol: str, delisted_at_sec: int | None) -> None:
        """Set or clear the delisting timestamp for a symbol."""
        cleaned = _clean_symbol(symbol)
        ts = _clean_optional_int(delisted_at_sec)
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO pit_symbols (symbol, delisted_at_sec)
                VALUES (?, ?)
                ON CONFLICT(symbol) DO UPDATE SET
                    delisted_at_sec = excluded.delisted_at_sec
                """,
                (cleaned, ts),
            )
            self._conn.execute(
                "UPDATE pit_fundamentals SET delisted_at_sec = ? WHERE symbol = ?",
                (ts, cleaned),
            )
            self._conn.commit()

    def get_as_of(self, symbol: str, as_of_sec: int) -> PitFundamentalRecord | None:
        """Return the latest Point-in-Time filing known at ``as_of_sec``.

        Strictly enforces ``announced_at_sec <= as_of_sec`` (0% future-data leakage),
        ordered by ``period_end_sec DESC, announced_at_sec DESC LIMIT 1`` to handle
        both restatements and pre-filed / out-of-order periods accurately.
        """
        cleaned = _clean_symbol(symbol)
        cutoff = int(as_of_sec)
        with self._lock:
            row = self._conn.execute(
                """
                SELECT *
                FROM pit_fundamentals
                WHERE symbol = ?
                  AND announced_at_sec <= ?
                ORDER BY period_end_sec DESC, announced_at_sec DESC
                LIMIT 1
                """,
                (cleaned, cutoff),
            ).fetchone()
        if row is None:
            return None
        return _row_to_record(row)

    def history_as_of(
        self,
        symbol: str,
        as_of_sec: int,
        *,
        limit: int | None = None,
    ) -> list[PitFundamentalRecord]:
        """Return all filings for ``symbol`` announced at or before ``as_of_sec``."""
        cleaned = _clean_symbol(symbol)
        cutoff = int(as_of_sec)
        sql = """
            SELECT *
            FROM pit_fundamentals
            WHERE symbol = ?
              AND announced_at_sec <= ?
            ORDER BY period_end_sec DESC, announced_at_sec DESC
        """
        params: list[Any] = [cleaned, cutoff]
        if limit is not None:
            if limit < 0:
                raise ValueError("limit must be non-negative")
            sql += " LIMIT ?"
            params.append(int(limit))
        with self._lock:
            rows = self._conn.execute(sql, tuple(params)).fetchall()
        return [_row_to_record(row) for row in rows]

    def universe_as_of(
        self,
        as_of_sec: int,
        *,
        include_delisted_flag: bool = False,
    ) -> list[PitFundamentalRecord]:
        """Return latest PiT record per symbol in the historical universe at ``as_of_sec``.

        By default (``include_delisted_flag=False``), includes every symbol that
        has at least one filing with ``announced_at_sec <= as_of_sec`` AND was
        not yet delisted at ``as_of_sec`` (``delisted_at_sec IS NULL OR
        delisted_at_sec > as_of_sec``), preventing survivorship bias on historical
        backtest dates. When ``include_delisted_flag=True``, also includes symbols
        already delisted at or before ``as_of_sec``.
        """
        cutoff = int(as_of_sec)
        include_flag = 1 if include_delisted_flag else 0
        with self._lock:
            rows = self._conn.execute(
                """
                WITH ranked AS (
                    SELECT
                        r.*,
                        COALESCE(s.delisted_at_sec, r.delisted_at_sec) AS effective_delisted_at_sec,
                        ROW_NUMBER() OVER (
                            PARTITION BY r.symbol
                            ORDER BY r.period_end_sec DESC, r.announced_at_sec DESC
                        ) AS rn
                    FROM pit_fundamentals r
                    LEFT JOIN pit_symbols s ON s.symbol = r.symbol
                    WHERE r.announced_at_sec <= ?
                )
                SELECT *
                FROM ranked
                WHERE rn = 1
                  AND (? = 1 OR effective_delisted_at_sec IS NULL OR effective_delisted_at_sec > ?)
                ORDER BY symbol ASC
                """,
                (cutoff, include_flag, cutoff),
            ).fetchall()
        return [
            _row_to_record(
                row,
                delisted_override=_clean_optional_int(row["effective_delisted_at_sec"]),
            )
            for row in rows
        ]

    def snapshots_as_of(
        self,
        as_of_sec: int,
        *,
        include_delisted_flag: bool = False,
    ) -> list[FundamentalSnapshot]:
        """Return ``FundamentalSnapshot`` objects for the PiT universe at ``as_of_sec``."""
        cutoff = int(as_of_sec)
        records = self.universe_as_of(
            cutoff,
            include_delisted_flag=include_delisted_flag,
        )
        return [rec.to_fundamental_snapshot(as_of_sec=cutoff) for rec in records]


__all__ = [
    "PitFundamentalRecord",
    "PitFundamentalStore",
]
