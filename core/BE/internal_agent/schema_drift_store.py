"""SQLite WAL store for redacted, deduplicated API schema-drift events.

Stores only structural schema shapes and diffs (never raw payload values or
secrets). Deduplicates repeated events by ``(provider, endpoint, schema_hash)``.
"""

from __future__ import annotations

import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _default_db_path() -> Path:
    explicit = os.environ.get("OPENCHARTS_SCHEMA_DRIFT_DB", "").strip()
    if explicit:
        return Path(explicit)
    users_db = os.environ.get("OPENCHARTS_USERS_DB", "").strip()
    if users_db:
        return Path(users_db).with_name("schema_drift.sqlite3")
    return Path.home() / ".zonetrading" / "schema_drift.sqlite3"


def _serialize_row(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "provider": str(row["provider"]),
        "endpoint": str(row["endpoint"]),
        "schema_hash": str(row["schema_hash"]),
        "expected_shape": json.loads(row["expected_shape_json"]),
        "actual_shape": json.loads(row["actual_shape_json"]),
        "diff": json.loads(row["diff_json"]),
        "occurrences": int(row["occurrences"]),
        "first_seen_at": str(row["first_seen_at"]),
        "last_seen_at": str(row["last_seen_at"]),
        "status": str(row["status"]),
    }


class SchemaDriftStore:
    """Thread-safe SQLite WAL persistence for redacted schema-drift events."""

    def __init__(self, db_path: str | Path | None = None) -> None:
        self._explicit_db_path = Path(db_path) if db_path is not None else None
        # Ensure schema exists eagerly when an explicit path is supplied.
        if self._explicit_db_path is not None:
            with self._connect():
                pass

    @property
    def db_path(self) -> Path:
        return self._explicit_db_path if self._explicit_db_path is not None else _default_db_path()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        path = self.db_path
        path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(path), timeout=30.0)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("PRAGMA synchronous=NORMAL;")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS schema_drift_events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    provider TEXT NOT NULL,
                    endpoint TEXT NOT NULL,
                    schema_hash TEXT NOT NULL,
                    expected_shape_json TEXT NOT NULL,
                    actual_shape_json TEXT NOT NULL,
                    diff_json TEXT NOT NULL,
                    occurrences INTEGER NOT NULL DEFAULT 1,
                    first_seen_at TEXT NOT NULL,
                    last_seen_at TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'open',
                    UNIQUE(provider, endpoint, schema_hash)
                );
                """
            )
            conn.execute(
                """
                CREATE INDEX IF NOT EXISTS idx_schema_drift_provider_last_seen
                    ON schema_drift_events(provider, last_seen_at DESC);
                """
            )
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def record_drift(
        self,
        *,
        provider: str,
        endpoint: str,
        schema_hash: str,
        expected_shape: Any,
        actual_shape: Any,
        diff: dict[str, Any],
        status: str = "open",
    ) -> dict[str, Any]:
        """Insert a drift event or increment occurrences on duplicate hash."""
        now = _now_iso()
        expected_json = json.dumps(expected_shape, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
        actual_json = json.dumps(actual_shape, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
        diff_json = json.dumps(diff, sort_keys=True, separators=(",", ":"), ensure_ascii=True)

        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO schema_drift_events (
                    provider,
                    endpoint,
                    schema_hash,
                    expected_shape_json,
                    actual_shape_json,
                    diff_json,
                    occurrences,
                    first_seen_at,
                    last_seen_at,
                    status
                ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
                ON CONFLICT(provider, endpoint, schema_hash) DO UPDATE SET
                    occurrences = occurrences + 1,
                    last_seen_at = excluded.last_seen_at,
                    expected_shape_json = excluded.expected_shape_json,
                    actual_shape_json = excluded.actual_shape_json,
                    diff_json = excluded.diff_json
                """,
                (
                    str(provider),
                    str(endpoint),
                    str(schema_hash),
                    expected_json,
                    actual_json,
                    diff_json,
                    now,
                    now,
                    str(status),
                ),
            )
            row = conn.execute(
                """
                SELECT * FROM schema_drift_events
                WHERE provider = ? AND endpoint = ? AND schema_hash = ?
                """,
                (str(provider), str(endpoint), str(schema_hash)),
            ).fetchone()
            assert row is not None
            return _serialize_row(row)

    def list_drifts(
        self,
        *,
        limit: int = 50,
        provider: str | None = None,
    ) -> list[dict[str, Any]]:
        """List recent schema-drift events ordered by most recently seen."""
        bounded_limit = max(1, min(int(limit), 500))
        with self._connect() as conn:
            if provider is not None and str(provider).strip():
                rows = conn.execute(
                    """
                    SELECT * FROM schema_drift_events
                    WHERE provider = ?
                    ORDER BY last_seen_at DESC, id DESC
                    LIMIT ?
                    """,
                    (str(provider).strip(), bounded_limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT * FROM schema_drift_events
                    ORDER BY last_seen_at DESC, id DESC
                    LIMIT ?
                    """,
                    (bounded_limit,),
                ).fetchall()
            return [_serialize_row(row) for row in rows]

    def get_drift(self, drift_id: int) -> dict[str, Any] | None:
        """Fetch a single schema-drift event by integer ID."""
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM schema_drift_events WHERE id = ?",
                (int(drift_id),),
            ).fetchone()
            return _serialize_row(row) if row is not None else None
