"""SQLite storage shared by account and anonymous workspace owners."""

from contextlib import contextmanager
from datetime import datetime, timezone
import json

from fastapi import HTTPException

from BE.user_sync import _connect, _valid_payload


@contextmanager
def connection():
    db = _connect()
    try:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS guest_workspace_sessions (
                id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS workspace_records (
                owner_id TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
                payload TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(owner_id,id)
            );
            CREATE TABLE IF NOT EXISTS layout_templates (
                owner_id TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
                payload TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(owner_id,id)
            );
            CREATE TABLE IF NOT EXISTS chart_profiles (
                user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                revision INTEGER NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS workspace_migrations (
                owner_id TEXT PRIMARY KEY
            );
        """)
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def serialize(row):
    return {
        "id": row["id"],
        "revision": row["revision"],
        "updatedAt": row["updated_at"],
        "document": json.loads(row["payload"]),
    }


def migrate_account_workspaces(db, owner_id):
    if (
        owner_id.startswith("user:")
        and db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspaces'"
        ).fetchone()
    ):
        # Copy once: repeatedly importing the source table would resurrect deleted layouts.
        inserted = db.execute(
            "INSERT OR IGNORE INTO workspace_migrations(owner_id) VALUES(?)",
            (owner_id,),
        )
        if inserted.rowcount == 0:
            return
        db.execute(
            """INSERT OR IGNORE INTO workspace_records(owner_id,id,revision,payload,updated_at)
                      SELECT ?,id,revision,payload,updated_at FROM workspaces WHERE user_id=?""",
            (owner_id, owner_id[5:]),
        )


def list_records(table, owner_id):
    assert table in {"workspace_records", "layout_templates"}
    with connection() as db:
        if table == "workspace_records":
            migrate_account_workspaces(db, owner_id)
        rows = db.execute(
            f"SELECT * FROM {table} WHERE owner_id=? ORDER BY updated_at DESC",
            (owner_id,),
        ).fetchall()
        return [serialize(row) for row in rows]


def save_record(table, owner_id, record_id, revision, document):
    assert table in {"workspace_records", "layout_templates"}
    if not 1 <= len(record_id) <= 100:
        raise HTTPException(400, "Invalid document ID")
    with connection() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            f"SELECT revision FROM {table} WHERE owner_id=? AND id=?",
            (owner_id, record_id),
        ).fetchone()
        current = row["revision"] if row else 0
        if current != revision:
            raise HTTPException(
                409, "Document changed elsewhere. Reload or save a copy."
            )
        if (
            not row
            and db.execute(
                f"SELECT COUNT(*) FROM {table} WHERE owner_id=?", (owner_id,)
            ).fetchone()[0]
            >= 100
        ):
            raise HTTPException(413, "Document limit reached")
        now = datetime.now(timezone.utc).isoformat()
        payload = _valid_payload(document)
        db.execute(
            f"""INSERT INTO {table}(owner_id,id,revision,payload,updated_at) VALUES(?,?,?,?,?)
            ON CONFLICT(owner_id,id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload,updated_at=excluded.updated_at""",
            (owner_id, record_id, current + 1, payload, now),
        )
        return {
            "id": record_id,
            "revision": current + 1,
            "updatedAt": now,
            "document": document,
        }


def delete_record(table, owner_id, record_id, revision):
    assert table in {"workspace_records", "layout_templates"}
    with connection() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            f"SELECT revision FROM {table} WHERE owner_id=? AND id=?",
            (owner_id, record_id),
        ).fetchone()
        if not row:
            raise HTTPException(404, "Document not found")
        if revision != str(row["revision"]):
            raise HTTPException(
                409, "Document changed elsewhere. Reload before deleting."
            )
        db.execute(
            f"DELETE FROM {table} WHERE owner_id=? AND id=?", (owner_id, record_id)
        )
        return {"deleted": True}
