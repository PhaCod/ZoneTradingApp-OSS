"""Per-user access policy and the local (in-process) user administration service.

Storage is additive in the existing users database: table ``user_access`` holds
display name, lock state, trade instance grants, data sources (a JSON list in the
additive ``data_sources`` column; the legacy ``data_source`` column keeps the
default source for new charts) and a session revocation watermark. MT5 indicator use (an expensive bridge in a managed terminal) is granted per
email in the additive ``mt5_indicator_access`` table. Live trading stays in ``trading_live_access`` (the exact-email
grant used by ``BE.trading_access`` and its CLI), so both paths always agree.

A user without a ``user_access`` row has the defaults: enabled, data source and
trade target ``default`` (the Core default terminal, ``MT5_PATH``) and no MT5
instances. This keeps development accounts and existing tests unchanged.

The admin functions here are a Python API for the desktop launcher, which runs Core
in-process. No HTTP route exposes them.
"""

from __future__ import annotations

import hashlib
import json
import re
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Iterator
from uuid import uuid4

from BE import user_sync
from BE.trading_access import access_connection as _live_connection
from BE.trading_access import set_live_access

DEFAULT_TERMINAL = "default"
# Guest data source meaning "no MT5 data": guests use free exchange feeds only.
GUEST_NO_MT5 = "none"
INSTANCE_ID = re.compile(r"^[a-z0-9]{1,16}$")
EMAIL = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
PASSWORD_MIN_LENGTH = 10  # Same bounds as the web registration model.
PASSWORD_MAX_LENGTH = 256
DISPLAY_NAME_MAX_LENGTH = 64
MAX_TRADE_INSTANCES = 32
MAX_DATA_SOURCES = 32
CACHE_SECONDS = 2.0


class UserAdminError(ValueError):
    """Validation or state error; ``code`` is stable for UI translation."""

    def __init__(self, code: str, field_name: str | None = None) -> None:
        super().__init__(code)
        self.code = code
        self.field = field_name


@dataclass(frozen=True)
class UserAccess:
    user_id: str
    email: str
    display_name: str | None = None
    locked: bool = False
    live_allowed: bool = False
    trade_instances: tuple[str, ...] = (DEFAULT_TERMINAL,)
    data_source: str = DEFAULT_TERMINAL  # default data source for new charts
    sessions_revoked_after: int = 0
    created_at: str = ""
    managed: bool = False  # True when a user_access row exists.
    data_sources: tuple[str, ...] = ()  # every granted data source (incl. default)
    mt5_indicators: bool = False  # may run uploaded MT5 indicators

    @property
    def sources(self) -> tuple[str, ...]:
        """Granted data sources; the default source is always first."""

        rest = tuple(item for item in self.data_sources if item != self.data_source)
        return (self.data_source, *rest)

    @property
    def instance_grants(self) -> frozenset[str]:
        """MT5 instance ids (never ``default``) this user may read market data from."""

        ids = set(self.trade_instances)
        ids.update(self.sources)
        ids.discard(DEFAULT_TERMINAL)
        return frozenset(ids)

    def may_trade(self, target: str) -> bool:
        return not self.locked and target in self.trade_instances

    def payload(self) -> dict[str, Any]:
        return {
            "id": self.user_id,
            "email": self.email,
            "displayName": self.display_name,
            "enabled": not self.locked,
            "liveTrading": self.live_allowed,
            "mt5Indicators": self.mt5_indicators,
            "tradeInstances": list(self.trade_instances),
            "dataSource": self.data_source,
            "dataSources": list(self.sources),
            "createdAt": self.created_at,
        }


@dataclass
class _Cache:
    lock: threading.Lock = field(default_factory=threading.Lock)
    entries: dict[tuple[str, str], tuple[float, UserAccess | None]] = field(
        default_factory=dict
    )


_cache = _Cache()


def invalidate_cache() -> None:
    with _cache.lock:
        _cache.entries.clear()


@contextmanager
def _connection() -> Iterator[sqlite3.Connection]:
    db = user_sync._connect()
    db.execute("""CREATE TABLE IF NOT EXISTS user_access (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        display_name TEXT,
        locked INTEGER NOT NULL DEFAULT 0,
        trade_instances TEXT NOT NULL DEFAULT '["default"]',
        data_source TEXT NOT NULL DEFAULT 'default',
        sessions_revoked_after INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
    )""")
    columns = {row[1] for row in db.execute("PRAGMA table_info(user_access)")}
    if "data_sources" not in columns:
        # Additive migration: NULL means "the legacy single data_source".
        db.execute("ALTER TABLE user_access ADD COLUMN data_sources TEXT")
    db.execute("""CREATE TABLE IF NOT EXISTS trading_live_access (
        email TEXT PRIMARY KEY COLLATE NOCASE, granted_at TEXT NOT NULL
    )""")
    db.execute("""CREATE TABLE IF NOT EXISTS mt5_indicator_access (
        email TEXT PRIMARY KEY COLLATE NOCASE, granted_at TEXT NOT NULL
    )""")
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


_SELECT = """SELECT u.id, u.email, u.created_at, a.user_id AS managed, a.display_name,
    a.locked, a.trade_instances, a.data_source, a.data_sources,
    a.sessions_revoked_after,
    l.email AS live, m.email AS mt5i
    FROM users u
    LEFT JOIN user_access a ON a.user_id = u.id
    LEFT JOIN trading_live_access l ON l.email = u.email COLLATE NOCASE
    LEFT JOIN mt5_indicator_access m ON m.email = u.email COLLATE NOCASE"""


def _from_row(row: sqlite3.Row) -> UserAccess:
    if row["managed"] is None:
        return UserAccess(
            row["id"],
            row["email"],
            live_allowed=row["live"] is not None,
            created_at=row["created_at"],
            mt5_indicators=row["mt5i"] is not None,
        )
    try:
        trade = tuple(
            item for item in json.loads(row["trade_instances"]) if isinstance(item, str)
        )
    except (TypeError, ValueError):
        trade = ()
    default = row["data_source"] or DEFAULT_TERMINAL
    try:
        sources = tuple(
            item for item in json.loads(row["data_sources"]) if isinstance(item, str)
        )
    except (TypeError, ValueError):
        sources = ()
    return UserAccess(
        row["id"],
        row["email"],
        display_name=row["display_name"],
        locked=bool(row["locked"]),
        live_allowed=row["live"] is not None,
        trade_instances=trade,
        data_source=default,
        sessions_revoked_after=int(row["sessions_revoked_after"] or 0),
        created_at=row["created_at"],
        managed=True,
        data_sources=sources or (default,),
        mt5_indicators=row["mt5i"] is not None,
    )


def _query(where: str, value: str) -> UserAccess | None:
    with _connection() as db:
        row = db.execute(f"{_SELECT} WHERE {where}", (value,)).fetchone()
    return _from_row(row) if row else None


def _cached(kind: str, value: str) -> UserAccess | None:
    key = (kind, value.casefold() if kind == "email" else value)
    now = time.monotonic()
    with _cache.lock:
        hit = _cache.entries.get(key)
        if hit and now - hit[0] <= CACHE_SECONDS:
            return hit[1]
    result = _query("u.id=?" if kind == "id" else "u.email=? COLLATE NOCASE", value)
    with _cache.lock:
        if len(_cache.entries) > 4096:
            _cache.entries.clear()
        _cache.entries[key] = (now, result)
    return result


def access_for_user(user_id: str) -> UserAccess | None:
    """Policy of an existing user (briefly cached); None for unknown ids."""

    return _cached("id", user_id)


def access_for_email(email: str) -> UserAccess | None:
    return _cached("email", email.strip())


def is_locked_email(email: str) -> bool:
    access = access_for_email(email)
    return bool(access and access.locked)


# --- Validation -------------------------------------------------------------


def normalize_email(value: Any) -> str:
    email = str(value or "").strip().lower()
    if len(email) < 3 or len(email) > 254 or not EMAIL.match(email) or "*" in email:
        raise UserAdminError("invalid_email", "email")
    return email


def validate_password(value: Any) -> str:
    password = value if isinstance(value, str) else ""
    if len(password) < PASSWORD_MIN_LENGTH:
        raise UserAdminError("password_too_short", "password")
    if len(password) > PASSWORD_MAX_LENGTH:
        raise UserAdminError("password_too_long", "password")
    return password


def normalize_display_name(value: Any) -> str | None:
    text = " ".join(str(value or "").split())
    if not text:
        return None
    if len(text) > DISPLAY_NAME_MAX_LENGTH or not text.isprintable():
        raise UserAdminError("invalid_display_name", "displayName")
    return text


def normalize_instance(value: Any, field_name: str) -> str:
    text = str(value or "").strip().lower()
    if text != DEFAULT_TERMINAL and not INSTANCE_ID.match(text):
        raise UserAdminError("invalid_instance", field_name)
    return text


def normalize_trade_instances(values: Any) -> tuple[str, ...]:
    if values is None:
        return ()
    if isinstance(values, str) or not hasattr(values, "__iter__"):
        raise UserAdminError("invalid_instance", "tradeInstances")
    result: list[str] = []
    for item in values:
        text = normalize_instance(item, "tradeInstances")
        if text not in result:
            result.append(text)
    if len(result) > MAX_TRADE_INSTANCES:
        raise UserAdminError("invalid_instance", "tradeInstances")
    return tuple(result)


def normalize_data_sources(values: Any, default: str) -> tuple[str, ...]:
    """Granted data sources with ``default`` first; at least one entry."""

    if values is None:
        values = ()
    if isinstance(values, str) or not hasattr(values, "__iter__"):
        raise UserAdminError("invalid_instance", "dataSources")
    result = [default]
    for item in values:
        text = normalize_instance(item, "dataSources")
        if text not in result:
            result.append(text)
    if len(result) > MAX_DATA_SOURCES:
        raise UserAdminError("invalid_instance", "dataSources")
    return tuple(result)


def _sources_for(
    current_default: str,
    current_sources: tuple[str, ...],
    data_source: Any,
    data_sources: Any,
) -> tuple[str, tuple[str, ...]]:
    """Resolve (default, sources) from optional new values (None keeps)."""

    if data_sources is not None:
        listed = [normalize_instance(item, "dataSources") for item in data_sources]
        if data_source is not None:
            default = normalize_instance(data_source, "dataSource")
        elif current_default in listed or not listed:
            default = current_default
        else:
            default = listed[0]
        return default, normalize_data_sources(listed, default)
    if data_source is not None:
        default = normalize_instance(data_source, "dataSource")
        return default, normalize_data_sources(current_sources, default)
    return current_default, normalize_data_sources(current_sources, current_default)


def hash_password(password: str, salt: bytes) -> bytes:
    """Core's account hasher (PBKDF2-SHA256, same iterations as web login)."""

    return hashlib.pbkdf2_hmac(
        "sha256", password.encode(), salt, user_sync.PASSWORD_ITERATIONS
    )


# --- Admin service (in-process only) ----------------------------------------


def list_users() -> list[UserAccess]:
    with _connection() as db:
        rows = db.execute(f"{_SELECT} ORDER BY u.email").fetchall()
    return [_from_row(row) for row in rows]


def get_user(user_id: str) -> UserAccess:
    with _connection() as db:
        row = db.execute(f"{_SELECT} WHERE u.id=?", (user_id,)).fetchone()
    if row is None:
        raise UserAdminError("unknown_user")
    return _from_row(row)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _write_access(
    db: sqlite3.Connection,
    user_id: str,
    *,
    display_name: str | None,
    locked: bool,
    trade_instances: tuple[str, ...],
    data_source: str,
    data_sources: tuple[str, ...] = (),
) -> None:
    sources = normalize_data_sources(data_sources, data_source)
    db.execute(
        """INSERT INTO user_access(user_id, display_name, locked, trade_instances,
            data_source, data_sources, updated_at) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET display_name=excluded.display_name,
            locked=excluded.locked, trade_instances=excluded.trade_instances,
            data_source=excluded.data_source, data_sources=excluded.data_sources,
            updated_at=excluded.updated_at""",
        (
            user_id,
            display_name,
            int(locked),
            json.dumps(list(trade_instances)),
            data_source,
            json.dumps(list(sources)),
            _now(),
        ),
    )


def set_mt5_indicator_access(email: str, allowed: bool) -> None:
    """Grant or withdraw MT5 indicator use for an exact (existing) email."""

    email = normalize_email(email)
    with _connection() as db:
        if allowed:
            db.execute(
                "INSERT OR IGNORE INTO mt5_indicator_access(email, granted_at)"
                " VALUES(?, ?)",
                (email, _now()),
            )
        else:
            db.execute(
                "DELETE FROM mt5_indicator_access WHERE email=? COLLATE NOCASE",
                (email,),
            )
    invalidate_cache()


def mt5_indicators_allowed(email: str) -> bool:
    """Whether this enabled account may run MT5 indicators (cached briefly)."""

    access = access_for_email(email)
    return access is not None and access.mt5_indicators and not access.locked


def _revoke_sessions(db: sqlite3.Connection, user_id: str) -> None:
    """Delete refresh tokens and reject access tokens issued up to now."""

    db.execute("DELETE FROM refresh_tokens WHERE user_id=?", (user_id,))
    db.execute(
        "UPDATE user_access SET sessions_revoked_after=? WHERE user_id=?",
        (int(time.time()), user_id),
    )
    if db.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_tokens'"
    ).fetchone():
        db.execute(
            "UPDATE agent_tokens SET revoked_at=? WHERE owner_id=? AND revoked_at IS NULL",
            (_now(), user_id),
        )


def create_user(
    email: str,
    password: str,
    *,
    display_name: str | None = None,
    enabled: bool = True,
    live_trading: bool = False,
    trade_instances: Any = (),
    data_source: str | None = None,
    data_sources: Any = None,
    mt5_indicators: bool = False,
) -> UserAccess:
    email = normalize_email(email)
    password = validate_password(password)
    name = normalize_display_name(display_name)
    trade = normalize_trade_instances(trade_instances)
    source, sources = _sources_for(
        DEFAULT_TERMINAL, (DEFAULT_TERMINAL,), data_source, data_sources
    )
    salt = secrets.token_bytes(16)
    user_id = str(uuid4())
    try:
        with _connection() as db:
            db.execute(
                "INSERT INTO users(id, email, password_hash, password_salt, created_at)"
                " VALUES(?, ?, ?, ?, ?)",
                (user_id, email, hash_password(password, salt), salt, _now()),
            )
            _write_access(
                db,
                user_id,
                display_name=name,
                locked=not enabled,
                trade_instances=trade,
                data_source=source,
                data_sources=sources,
            )
    except sqlite3.IntegrityError as error:
        raise UserAdminError("email_exists", "email") from error
    set_live_access(email, bool(live_trading))
    set_mt5_indicator_access(email, bool(mt5_indicators))
    invalidate_cache()
    return get_user(user_id)


def update_user(
    user_id: str,
    *,
    display_name: Any = None,
    live_trading: bool | None = None,
    trade_instances: Any = None,
    data_source: str | None = None,
    enabled: bool | None = None,
    data_sources: Any = None,
    mt5_indicators: bool | None = None,
) -> UserAccess:
    """Change permissions; omitted (None) values are kept."""

    current = get_user(user_id)
    name = (
        current.display_name
        if display_name is None
        else normalize_display_name(display_name)
    )
    trade = (
        current.trade_instances
        if trade_instances is None
        else normalize_trade_instances(trade_instances)
    )
    source, sources = _sources_for(
        current.data_source, current.sources, data_source, data_sources
    )
    locked = current.locked if enabled is None else not enabled
    with _connection() as db:
        _write_access(
            db,
            user_id,
            display_name=name,
            locked=locked,
            trade_instances=trade,
            data_source=source,
            data_sources=sources,
        )
        if locked and not current.locked:
            _revoke_sessions(db, user_id)
    if live_trading is not None:
        set_live_access(current.email, bool(live_trading))
    if mt5_indicators is not None:
        set_mt5_indicator_access(current.email, bool(mt5_indicators))
    invalidate_cache()
    return get_user(user_id)


def set_locked(user_id: str, locked: bool) -> UserAccess:
    return update_user(user_id, enabled=not locked)


def reset_password(user_id: str, password: str) -> UserAccess:
    """Set a new password and sign the user out everywhere."""

    password = validate_password(password)
    current = get_user(user_id)
    salt = secrets.token_bytes(16)
    with _connection() as db:
        db.execute(
            "UPDATE users SET password_hash=?, password_salt=? WHERE id=?",
            (hash_password(password, salt), salt, user_id),
        )
        if not current.managed:
            _write_access(
                db,
                user_id,
                display_name=current.display_name,
                locked=current.locked,
                trade_instances=current.trade_instances,
                data_source=current.data_source,
                data_sources=current.sources,
            )
        _revoke_sessions(db, user_id)
    invalidate_cache()
    return get_user(user_id)


def delete_user(user_id: str) -> None:
    """Remove the account, its sessions, documents, policy and live grant.

    Owner-scoped workspace rows (``user:<id>``) are left in place; ids are UUIDs and
    never reused, so nothing can claim them.
    """

    current = get_user(user_id)
    with _connection() as db:
        db.execute("DELETE FROM users WHERE id=?", (user_id,))
        db.execute(
            "DELETE FROM mt5_indicator_access WHERE email=? COLLATE NOCASE",
            (current.email,),
        )
        if db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_tokens'"
        ).fetchone():
            db.execute(
                "UPDATE agent_tokens SET revoked_at=? WHERE owner_id=? AND revoked_at IS NULL",
                (_now(), user_id),
            )
    with _live_connection() as db:
        db.execute(
            "DELETE FROM trading_live_access WHERE email=? COLLATE NOCASE",
            (current.email,),
        )
    invalidate_cache()


def user_count() -> int:
    with _connection() as db:
        return int(db.execute("SELECT COUNT(*) FROM users").fetchone()[0])
