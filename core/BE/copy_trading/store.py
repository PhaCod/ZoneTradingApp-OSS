"""Persistence for direct multi-account order results."""

from contextlib import contextmanager
import sqlite3
from typing import Iterator

from .. import user_sync

_RETIREMENT_MIGRATION = "retire-copy-groups-v1"
_LEGACY_TABLES = (
    "copy_events",
    "copy_follower_state",
    "copy_links",
    "copy_groups",
    "copy_orders",
)
_DIRECT_ORDER_COLUMNS = {
    "group_id",
    "request_id",
    "owner_id",
    "fingerprint",
    "payload",
    "created_at",
}


def _table_exists(connection: sqlite3.Connection, name: str) -> bool:
    return (
        connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
            (name,),
        ).fetchone()
        is not None
    )


def _initialize(connection: sqlite3.Connection) -> None:
    connection.execute("PRAGMA foreign_keys=OFF")
    connection.execute("BEGIN IMMEDIATE")
    try:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS direct_orders (
                owner_id TEXT NOT NULL,
                request_id TEXT NOT NULL,
                fingerprint TEXT NOT NULL,
                payload TEXT NOT NULL,
                created_at TEXT NOT NULL,
                PRIMARY KEY (owner_id, request_id)
            )
            """)
        connection.execute("""
            CREATE TABLE IF NOT EXISTS copy_trading_migrations (
                name TEXT PRIMARY KEY,
                applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
            """)
        migrated = connection.execute(
            "SELECT 1 FROM copy_trading_migrations WHERE name=?",
            (_RETIREMENT_MIGRATION,),
        ).fetchone()
        if migrated is None:
            if _table_exists(connection, "copy_orders"):
                columns = {
                    row["name"]
                    for row in connection.execute("PRAGMA table_info(copy_orders)")
                }
                if not _DIRECT_ORDER_COLUMNS.issubset(columns):
                    raise RuntimeError(
                        "Cannot retire legacy copy_orders: its schema is not recognized."
                    )
                connection.execute("""
                    INSERT OR IGNORE INTO direct_orders
                        (owner_id, request_id, fingerprint, payload, created_at)
                    SELECT owner_id, request_id, fingerprint, payload, created_at
                    FROM copy_orders
                    WHERE group_id LIKE 'direct-%'
                    """)
            for table in _LEGACY_TABLES:
                if _table_exists(connection, table):
                    connection.execute(f'DROP TABLE "{table}"')
            connection.execute(
                "INSERT INTO copy_trading_migrations(name) VALUES(?)",
                (_RETIREMENT_MIGRATION,),
            )
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.execute("PRAGMA foreign_keys=ON")


@contextmanager
def connection() -> Iterator[sqlite3.Connection]:
    db = user_sync._connect()
    try:
        _initialize(db)
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def initialize() -> None:
    with connection():
        pass


def reserve_direct_order(
    request_id: str,
    owner_id: str,
    fingerprint: str,
    record: dict,
) -> tuple[dict, bool]:
    with connection() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            """
            SELECT fingerprint, payload FROM direct_orders
            WHERE owner_id=? AND request_id=?
            """,
            (owner_id, request_id),
        ).fetchone()
        if row is not None:
            return dict(row), False
        db.execute(
            """
            INSERT INTO direct_orders
                (owner_id, request_id, fingerprint, payload, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (
                owner_id,
                request_id,
                fingerprint,
                record["payload"],
                record["createdAt"],
            ),
        )
        return {"fingerprint": fingerprint, "payload": record["payload"]}, True


def save_direct_order(owner_id: str, request_id: str, payload: str) -> None:
    with connection() as db:
        db.execute(
            "UPDATE direct_orders SET payload=? WHERE owner_id=? AND request_id=?",
            (payload, owner_id, request_id),
        )


def get_direct_order(owner_id: str, request_id: str) -> dict | None:
    with connection() as db:
        row = db.execute(
            """
            SELECT fingerprint, payload FROM direct_orders
            WHERE owner_id=? AND request_id=?
            """,
            (owner_id, request_id),
        ).fetchone()
        return dict(row) if row is not None else None
