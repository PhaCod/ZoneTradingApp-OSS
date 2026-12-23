"""Paired connectors and the short-lived codes that pair them."""

from __future__ import annotations

import hashlib
import secrets
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4

from BE import user_sync
from BE.user_connector.rules import TOKEN_PREFIX

CODE_SECONDS = 600
# No characters that look alike.
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
MAX_PER_USER = 10
MAX_COMPUTERS = 5
CLAIMS_PER_MINUTE = 30


@contextmanager
def _connection() -> Iterator[Any]:
    db = user_sync._connect()
    db.execute("""CREATE TABLE IF NOT EXISTS user_connectors (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL
    )""")
    columns = {row["name"] for row in db.execute("PRAGMA table_info(user_connectors)")}
    if "kind" not in columns:
        # "pc" is a computer that signed in; its MT5 accounts name it as their parent.
        db.execute(
            "ALTER TABLE user_connectors ADD COLUMN kind TEXT NOT NULL DEFAULT 'mt5'"
        )
        db.execute("ALTER TABLE user_connectors ADD COLUMN parent TEXT")
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class TooManyClaims(Exception):
    pass


class PairingCodes:
    """One live code per account, good for one use, lost on restart."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._codes: dict[str, tuple[str, float]] = {}
        self._claims: list[float] = []

    def create(self, user_id: str) -> str:
        code = "".join(secrets.choice(ALPHABET) for _ in range(10))
        now = time.monotonic()
        with self._lock:
            self._codes = {
                key: entry
                for key, entry in self._codes.items()
                if entry[0] != user_id and entry[1] > now
            }
            self._codes[code] = (user_id, now + CODE_SECONDS)
        return f"{code[:5]}-{code[5:]}"

    def claim(self, code: str) -> str | None:
        now = time.monotonic()
        with self._lock:
            self._claims = [at for at in self._claims if now - at < 60]
            if len(self._claims) >= CLAIMS_PER_MINUTE:
                raise TooManyClaims
            self._claims.append(now)
            entry = self._codes.pop(code.replace("-", "").strip().upper(), None)
        return entry[0] if entry and entry[1] > now else None


codes = PairingCodes()


def add(
    user_id: str, name: str, kind: str = "mt5", parent: str | None = None
) -> tuple[str, str] | None:
    """A new connector's ``(id, token)``; None when the account has too many."""

    connector_id = uuid4().hex[:12]
    token = TOKEN_PREFIX + secrets.token_urlsafe(32)
    created = datetime.now(timezone.utc).isoformat()
    with _connection() as db:
        db.execute("BEGIN IMMEDIATE")
        count = db.execute(
            "SELECT COUNT(*) FROM user_connectors WHERE user_id=? AND kind=?",
            (user_id, kind),
        ).fetchone()[0]
        if count >= (MAX_COMPUTERS if kind == "pc" else MAX_PER_USER):
            return None
        db.execute(
            "INSERT INTO user_connectors"
            "(id, user_id, name, token_hash, created_at, kind, parent)"
            " VALUES(?,?,?,?,?,?,?)",
            (connector_id, user_id, name, _hash(token), created, kind, parent),
        )
    return connector_id, token


def owned(user_id: str) -> list[dict[str, Any]]:
    with _connection() as db:
        rows = db.execute(
            "SELECT id, name, created_at FROM user_connectors"
            " WHERE user_id=? AND kind='mt5' ORDER BY created_at",
            (user_id,),
        ).fetchall()
    return [
        {"id": row["id"], "name": row["name"], "createdAt": row["created_at"]}
        for row in rows
    ]


def by_token(token: str, kind: str = "mt5") -> tuple[str, str] | None:
    """``(connector id, user id)`` of a token."""

    if not token.startswith(TOKEN_PREFIX):
        return None
    with _connection() as db:
        row = db.execute(
            "SELECT id, user_id FROM user_connectors WHERE token_hash=? AND kind=?",
            (_hash(token), kind),
        ).fetchone()
    return (row["id"], row["user_id"]) if row else None


def remove(user_id: str, connector_id: str) -> bool:
    with _connection() as db:
        cursor = db.execute(
            "DELETE FROM user_connectors WHERE id=? AND user_id=?",
            (connector_id, user_id),
        )
    return cursor.rowcount > 0


def children(computer_id: str) -> list[str]:
    with _connection() as db:
        rows = db.execute(
            "SELECT id FROM user_connectors WHERE parent=?", (computer_id,)
        ).fetchall()
    return [row["id"] for row in rows]
