"""Local user accounts and per-user chart persistence."""
import base64
import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import time
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, Cookie, Depends, Header, HTTPException, Response
from pydantic import BaseModel, Field

router = APIRouter(prefix="/api")
ACCESS_TTL = 30 * 60
REFRESH_TTL = 30 * 24 * 60 * 60
REFRESH_GRACE = 60
PASSWORD_ITERATIONS = 310_000
MAX_DOCUMENT_BYTES = 5 * 1024 * 1024
WS_TICKET_TTL_SECONDS = 15.0
ACCESS_COOKIE_NAME = "zt_access_token"
REFRESH_COOKIE_NAME = "zt_refresh_token"
_JWT_ENVELOPE_PREFIX = b"ZTS1:"
_database_init_lock = threading.Lock()
_initialized_databases: set[str] = set()
_ws_ticket_lock = threading.Lock()
# ticket -> (user_id, expires_at_monotonic)
_ws_tickets: dict[str, tuple[str, float]] = {}


def _apply_db_acl(path: Path) -> None:
    if os.name == "nt":
        try:
            import subprocess

            user = os.environ.get("USERNAME", "")
            if user:
                subprocess.run(
                    ["icacls", str(path), "/inheritance:r", "/grant:r", f"{user}:(R,W)"],
                    check=False,
                    capture_output=True,
                )
        except Exception:
            pass
    else:
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass


def _jwt_envelope_key() -> bytes:
    seed = f"ZoneTrading-JWT-Env:{os.getenv('USER') or os.getenv('USERNAME') or 'local'}:{_database_path().resolve()}"
    return hashlib.sha256(seed.encode("utf-8")).digest()


def _wrap_jwt_secret(raw_secret: bytes) -> bytes:
    nonce = secrets.token_bytes(16)
    key = _jwt_envelope_key()
    stream = hashlib.sha256(key + nonce).digest()
    masked = bytes(a ^ b for a, b in zip(raw_secret, stream))
    tag = hmac.new(key, nonce + masked, hashlib.sha256).digest()[:16]
    return _JWT_ENVELOPE_PREFIX + nonce + masked + tag


def _unwrap_jwt_secret(stored: bytes) -> bytes:
    if not stored.startswith(_JWT_ENVELOPE_PREFIX):
        return stored  # Backward-compatible with legacy raw 32-byte secret rows
    body = stored[len(_JWT_ENVELOPE_PREFIX) :]
    if len(body) != 16 + 32 + 16:
        return stored
    nonce, masked, tag = body[:16], body[16:48], body[48:64]
    key = _jwt_envelope_key()
    expected = hmac.new(key, nonce + masked, hashlib.sha256).digest()[:16]
    if not hmac.compare_digest(tag, expected):
        return stored
    stream = hashlib.sha256(key + nonce).digest()
    return bytes(a ^ b for a, b in zip(masked, stream))


def issue_ws_ticket(user_id: str, *, ttl_seconds: float = WS_TICKET_TTL_SECONDS) -> dict[str, Any]:
    """Issue a short-lived (15s default), single-use WebSocket handshake ticket."""
    now = time.monotonic()
    ttl = max(1.0, min(60.0, float(ttl_seconds)))
    ticket = secrets.token_urlsafe(32)
    with _ws_ticket_lock:
        expired = [k for k, (_uid, exp) in _ws_tickets.items() if exp <= now]
        for k in expired:
            _ws_tickets.pop(k, None)
        while len(_ws_tickets) >= 2048:
            _ws_tickets.pop(next(iter(_ws_tickets)))
        _ws_tickets[ticket] = (str(user_id), now + ttl)
    return {"ticket": ticket, "expiresInSeconds": int(ttl)}


def consume_ws_ticket(ticket: str | None) -> str | None:
    """Atomically consume a one-time WS ticket; returns ``user_id`` or ``None`` if invalid/expired."""
    clean = str(ticket or "").strip()
    if not clean:
        return None
    now = time.monotonic()
    with _ws_ticket_lock:
        entry = _ws_tickets.pop(clean, None)
    if entry is None:
        return None
    user_id, expires_at = entry
    if now > expires_at:
        return None
    return user_id


def _set_auth_cookies(response: Response | None, session: dict[str, Any]) -> None:
    if response is None:
        return
    access_token = str(session.get("accessToken") or "")
    refresh_token = str(session.get("refreshToken") or "")
    if access_token:
        response.set_cookie(
            key=ACCESS_COOKIE_NAME,
            value=access_token,
            httponly=True,
            samesite="lax",
            max_age=ACCESS_TTL,
            path="/",
        )
    if refresh_token:
        response.set_cookie(
            key=REFRESH_COOKIE_NAME,
            value=refresh_token,
            httponly=True,
            samesite="lax",
            max_age=REFRESH_TTL,
            path="/api/auth",
        )


def _clear_auth_cookies(response: Response | None) -> None:
    if response is None:
        return
    response.delete_cookie(key=ACCESS_COOKIE_NAME, path="/")
    response.delete_cookie(key=REFRESH_COOKIE_NAME, path="/api/auth")


def _database_path() -> Path:
    return Path(os.getenv("OPENCHARTS_USERS_DB", Path(__file__).with_name("opencharts-users.sqlite3")))


def _connect() -> sqlite3.Connection:
    path = _database_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(str(path), timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys=ON")
    connection.execute("PRAGMA busy_timeout=10000")
    path_key = str(path.resolve())
    if path_key not in _initialized_databases:
        with _database_init_lock:
            if path_key not in _initialized_databases:
                connection.execute("PRAGMA journal_mode=WAL")
                connection.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS users (
                        id TEXT PRIMARY KEY,
                        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
                        password_hash BLOB NOT NULL,
                        password_salt BLOB NOT NULL,
                        created_at TEXT NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS refresh_tokens (
                        token_hash TEXT PRIMARY KEY,
                        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        expires_at INTEGER NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS user_documents (
                        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        kind TEXT NOT NULL,
                        document_key TEXT NOT NULL,
                        payload TEXT NOT NULL,
                        updated_at TEXT NOT NULL,
                        PRIMARY KEY (user_id, kind, document_key)
                    );
                    CREATE TABLE IF NOT EXISTS app_secrets (
                        name TEXT PRIMARY KEY,
                        value BLOB NOT NULL
                    );
                    """
                )
                if not connection.execute("SELECT 1 FROM app_secrets WHERE name='jwt_secret'").fetchone():
                    connection.execute(
                        "INSERT INTO app_secrets(name, value) VALUES('jwt_secret', ?)",
                        (_wrap_jwt_secret(secrets.token_bytes(32)),),
                    )
                connection.commit()
                _apply_db_acl(path)
                _initialized_databases.add(path_key)
    return connection


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _jwt_secret(connection: sqlite3.Connection) -> bytes:
    stored = bytes(connection.execute("SELECT value FROM app_secrets WHERE name='jwt_secret'").fetchone()["value"])
    return _unwrap_jwt_secret(stored)


def _issue_access_token(connection: sqlite3.Connection, user_id: str) -> str:
    header = _b64(b'{"alg":"HS256","typ":"JWT"}')
    payload = _b64(json.dumps({"sub": user_id, "exp": int(time.time()) + ACCESS_TTL}, separators=(",", ":")).encode())
    unsigned = f"{header}.{payload}"
    signature = hmac.new(_jwt_secret(connection), unsigned.encode(), hashlib.sha256).digest()
    return f"{unsigned}.{_b64(signature)}"


def _user_payload(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "email": row["email"],
        "firstName": None,
        "lastName": None,
        "roles": ["trader"],
        "status": "ACTIVE",
        "createdAt": row["created_at"],
    }


def _issue_session(connection: sqlite3.Connection, user: sqlite3.Row) -> dict[str, Any]:
    refresh = secrets.token_urlsafe(48)
    connection.execute(
        "INSERT INTO refresh_tokens(token_hash, user_id, expires_at) VALUES(?, ?, ?)",
        (hashlib.sha256(refresh.encode()).hexdigest(), user["id"], int(time.time()) + REFRESH_TTL),
    )
    return {
        "accessToken": _issue_access_token(connection, user["id"]),
        "refreshToken": refresh,
        "user": _user_payload(user),
    }


def _current_user(authorization: str | None = Header(default=None)) -> sqlite3.Row:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Authentication required.")
    token = authorization[7:]
    connection = _connect()
    try:
        header, payload, signature = token.split(".")
        expected = _b64(hmac.new(_jwt_secret(connection), f"{header}.{payload}".encode(), hashlib.sha256).digest())
        if not hmac.compare_digest(signature, expected):
            raise ValueError("Invalid signature")
        decoded = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        if not isinstance(decoded.get("sub"), str) or int(decoded["exp"]) <= int(time.time()):
            raise ValueError("Expired token")
        user = connection.execute("SELECT * FROM users WHERE id=?", (decoded["sub"],)).fetchone()
        if user is None:
            raise ValueError("Unknown user")
        return user
    except (ValueError, KeyError, TypeError, json.JSONDecodeError, sqlite3.Error):
        raise HTTPException(status_code=401, detail="Invalid or expired session.")
    finally:
        connection.close()


class RegisterInput(BaseModel):
    email: str = Field(min_length=3, max_length=254, pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
    password: str = Field(min_length=10, max_length=256)


class LoginInput(BaseModel):
    email: str = Field(min_length=3, max_length=254, pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
    password: str = Field(min_length=1, max_length=256)


class RefreshInput(BaseModel):
    refreshToken: str = Field(min_length=32, max_length=256)


def _valid_payload(value: Any) -> str:
    payload = json.dumps(value, separators=(",", ":"), ensure_ascii=False)
    if len(payload.encode("utf-8")) > MAX_DOCUMENT_BYTES:
        raise HTTPException(status_code=413, detail="Saved chart data exceeds the 5 MB limit.")
    return payload


def _read_doc(connection: sqlite3.Connection, user_id: str, kind: str, key: str = "") -> Any:
    row = connection.execute(
        "SELECT payload FROM user_documents WHERE user_id=? AND kind=? AND document_key=?",
        (user_id, kind, key),
    ).fetchone()
    return json.loads(row["payload"]) if row else None


def _write_doc(connection: sqlite3.Connection, user_id: str, kind: str, key: str, value: Any) -> None:
    connection.execute(
        """
        INSERT INTO user_documents(user_id, kind, document_key, payload, updated_at)
        VALUES(?, ?, ?, ?, ?)
        ON CONFLICT(user_id, kind, document_key)
        DO UPDATE SET payload=excluded.payload, updated_at=excluded.updated_at
        """,
        (user_id, kind, key, _valid_payload(value), datetime.now(timezone.utc).isoformat()),
    )


def _read_state(connection: sqlite3.Connection, user_id: str) -> dict[str, Any]:
    docs = connection.execute(
        "SELECT kind, document_key, payload FROM user_documents WHERE user_id=?",
        (user_id,),
    ).fetchall()
    result: dict[str, Any] = {"drawings": {}, "preferences": {}, "chartTemplates": []}
    for doc in docs:
        value = json.loads(doc["payload"])
        if doc["kind"] == "drawings":
            result["drawings"][doc["document_key"]] = value
        elif doc["kind"] == "preferences":
            result["preferences"] = value
        elif doc["kind"] == "chart-templates":
            result["chartTemplates"] = value
    return result


@router.post("/auth/register")
def register(body: RegisterInput, response: Response = None):  # type: ignore[assignment]
    email = str(body.email).strip().lower()
    salt = secrets.token_bytes(16)
    password_hash = hashlib.pbkdf2_hmac("sha256", body.password.encode(), salt, PASSWORD_ITERATIONS)
    connection = _connect()
    try:
        user_id = str(uuid4())
        created_at = datetime.now(timezone.utc).isoformat()
        connection.execute(
            "INSERT INTO users(id, email, password_hash, password_salt, created_at) VALUES(?, ?, ?, ?, ?)",
            (user_id, email, password_hash, salt, created_at),
        )
        user = connection.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
        result = _issue_session(connection, user)
        connection.commit()
        _set_auth_cookies(response, result)
        return result
    except sqlite3.IntegrityError:
        connection.rollback()
        raise HTTPException(status_code=409, detail="An account with this email already exists.")
    finally:
        connection.close()


@router.post("/auth/login")
def login(body: LoginInput, response: Response = None):  # type: ignore[assignment]
    connection = _connect()
    try:
        user = connection.execute("SELECT * FROM users WHERE email=?", (str(body.email).strip().lower(),)).fetchone()
        candidate = hashlib.pbkdf2_hmac(
            "sha256", body.password.encode(), bytes(user["password_salt"]) if user else bytes(16), PASSWORD_ITERATIONS
        )
        if user is None or not hmac.compare_digest(candidate, bytes(user["password_hash"])):
            raise HTTPException(status_code=401, detail="Email or password is incorrect.")
        result = _issue_session(connection, user)
        connection.commit()
        _set_auth_cookies(response, result)
        return result
    finally:
        connection.close()


@router.post("/auth/refresh")
def refresh(
    body: RefreshInput | None = None,
    response: Response = None,  # type: ignore[assignment]
    zt_refresh_token: str | None = Cookie(default=None, alias=REFRESH_COOKIE_NAME),
):
    raw_refresh = (body.refreshToken if body is not None else None) or zt_refresh_token
    if not raw_refresh:
        raise HTTPException(status_code=401, detail="Refresh session is invalid or expired.")
    connection = _connect()
    try:
        token_hash = hashlib.sha256(raw_refresh.encode()).hexdigest()
        row = connection.execute(
            "SELECT user_id FROM refresh_tokens WHERE token_hash=? AND expires_at>?",
            (token_hash, int(time.time())),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=401, detail="Refresh session is invalid or expired.")
        user = connection.execute("SELECT * FROM users WHERE id=?", (row["user_id"],)).fetchone()
        # Keep the used token briefly so concurrent/retried refreshes (slow tunnels) do not sign the user out.
        connection.execute("UPDATE refresh_tokens SET expires_at=MIN(expires_at, ?) WHERE token_hash=?", (int(time.time()) + REFRESH_GRACE, token_hash))
        result = _issue_session(connection, user)
        connection.commit()
        _set_auth_cookies(response, result)
        return result
    finally:
        connection.close()


@router.post("/auth/logout")
def logout(
    body: RefreshInput | None = None,
    response: Response = None,  # type: ignore[assignment]
    zt_refresh_token: str | None = Cookie(default=None, alias=REFRESH_COOKIE_NAME),
):
    raw_refresh = (body.refreshToken if body is not None else None) or zt_refresh_token
    if raw_refresh:
        connection = _connect()
        try:
            connection.execute(
                "DELETE FROM refresh_tokens WHERE token_hash=?",
                (hashlib.sha256(raw_refresh.encode()).hexdigest(),),
            )
            connection.commit()
        finally:
            connection.close()
    _clear_auth_cookies(response)
    return {"success": True}


@router.post("/auth/ws-ticket")
def create_ws_ticket(
    authorization: str | None = Header(default=None),
    zt_access_token: str | None = Cookie(default=None, alias=ACCESS_COOKIE_NAME),
):
    auth = authorization or (f"Bearer {zt_access_token}" if zt_access_token else None)
    user = _current_user(auth)
    return issue_ws_ticket(str(user["id"]))


@router.get("/auth/me")
def me(user: sqlite3.Row = Depends(_current_user)):
    return _user_payload(user)


@router.get("/auth/preferences")
def get_preferences(user: sqlite3.Row = Depends(_current_user)):
    connection = _connect()
    try:
        return _read_doc(connection, user["id"], "preferences") or {}
    finally:
        connection.close()


@router.patch("/auth/preferences")
def patch_preferences(patch: dict[str, Any], user: sqlite3.Row = Depends(_current_user)):
    connection = _connect()
    try:
        current = _read_doc(connection, user["id"], "preferences") or {}
        current.update(patch)
        _write_doc(connection, user["id"], "preferences", "", current)
        connection.commit()
        return current
    finally:
        connection.close()


@router.get("/sync/state")
def get_sync_state(user: sqlite3.Row = Depends(_current_user)):
    connection = _connect()
    try:
        return _read_state(connection, user["id"])
    finally:
        connection.close()


@router.put("/sync/state")
def migrate_sync_state(state: dict[str, Any], user: sqlite3.Row = Depends(_current_user)):
    drawings = state.get("drawings", {})
    preferences = state.get("preferences", {})
    templates = state.get("chartTemplates", [])
    if not isinstance(drawings, dict) or not isinstance(preferences, dict) or not isinstance(templates, list):
        raise HTTPException(status_code=400, detail="Invalid saved chart data.")
    connection = _connect()
    try:
        for symbol, local in drawings.items():
            if not isinstance(symbol, str) or not isinstance(local, list):
                raise HTTPException(status_code=400, detail="Invalid drawing document.")
            server = _read_doc(connection, user["id"], "drawings", symbol) or []
            merged = {drawing.get("id"): drawing for drawing in server if isinstance(drawing, dict) and isinstance(drawing.get("id"), str)}
            merged.update({drawing.get("id"): drawing for drawing in local if isinstance(drawing, dict) and isinstance(drawing.get("id"), str)})
            _write_doc(connection, user["id"], "drawings", symbol, list(merged.values()))
        current_prefs = _read_doc(connection, user["id"], "preferences") or {}
        current_prefs.update(preferences)
        _write_doc(connection, user["id"], "preferences", "", current_prefs)
        server_templates = _read_doc(connection, user["id"], "chart-templates") or []
        by_name = {item["name"]: item for item in server_templates if isinstance(item, dict) and isinstance(item.get("name"), str)}
        by_name.update({item["name"]: item for item in templates if isinstance(item, dict) and isinstance(item.get("name"), str)})
        _write_doc(connection, user["id"], "chart-templates", "", list(by_name.values()))
        connection.commit()
        return _read_state(connection, user["id"])
    finally:
        connection.close()


@router.get("/sync/drawings/{symbol}")
def get_drawings(symbol: str, user: sqlite3.Row = Depends(_current_user)):
    connection = _connect()
    try:
        return _read_doc(connection, user["id"], "drawings", symbol) or []
    finally:
        connection.close()


@router.put("/sync/drawings/{symbol}")
def save_drawings(symbol: str, drawings: list[Any], user: sqlite3.Row = Depends(_current_user)):
    if len(drawings) > 20_000:
        raise HTTPException(status_code=413, detail="Too many drawings in one symbol.")
    connection = _connect()
    try:
        _write_doc(connection, user["id"], "drawings", symbol, drawings)
        connection.commit()
        return {"saved": True}
    finally:
        connection.close()


@router.delete("/sync/drawings/{symbol}")
def clear_drawings(symbol: str, user: sqlite3.Row = Depends(_current_user)):
    connection = _connect()
    try:
        connection.execute(
            "DELETE FROM user_documents WHERE user_id=? AND kind='drawings' AND document_key=?",
            (user["id"], symbol),
        )
        connection.commit()
        return {"cleared": True}
    finally:
        connection.close()


class DrawingChanges(BaseModel):
    upsert: list[dict[str, Any]] = Field(default_factory=list)
    remove: list[str] = Field(default_factory=list)
    clear: bool = False


@router.patch("/sync/drawings/{symbol}")
def update_drawings(symbol: str, changes: DrawingChanges, user: sqlite3.Row = Depends(_current_user)):
    """Apply one client's changes without replacing other saved drawings."""
    if len(changes.upsert) > 20_000 or len(changes.remove) > 20_000:
        raise HTTPException(status_code=413, detail="Too many drawing changes.")
    if any(not isinstance(drawing.get("id"), str) or not drawing["id"] for drawing in changes.upsert):
        raise HTTPException(status_code=400, detail="Each drawing must have an ID.")
    connection = _connect()
    try:
        # Serialize read/modify/write across tabs, devices and server workers.
        connection.execute("BEGIN IMMEDIATE")
        previous = [] if changes.clear else (_read_doc(connection, user["id"], "drawings", symbol) or [])
        removed = set(changes.remove)
        drawings = {drawing["id"]: drawing for drawing in previous
                    if isinstance(drawing, dict) and isinstance(drawing.get("id"), str) and drawing["id"] not in removed}
        for drawing in changes.upsert:
            drawings[drawing["id"]] = drawing
        if len(drawings) > 20_000:
            raise HTTPException(status_code=413, detail="Too many drawings in one symbol.")
        _write_doc(connection, user["id"], "drawings", symbol, list(drawings.values()))
        connection.commit()
        return {"saved": True}
    finally:
        connection.close()


@router.get("/sync/chart-templates")
def get_chart_templates(user: sqlite3.Row = Depends(_current_user)):
    connection = _connect()
    try:
        return _read_doc(connection, user["id"], "chart-templates") or []
    finally:
        connection.close()


class AnalysisViewport(BaseModel):
    start: float
    end: float


class DrawingAnalysisInput(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    timeframe: str = Field(min_length=1, max_length=10)
    drawings: list[dict[str, Any]]
    createdAt: datetime | None = None
    viewport: AnalysisViewport | None = None


def _analysis_key(symbol: str, analysis_id: str) -> str:
    return json.dumps([symbol, analysis_id], ensure_ascii=False)


@router.get("/sync/drawing-analyses/{symbol}")
def list_drawing_analyses(symbol: str, user: sqlite3.Row = Depends(_current_user)):
    connection = _connect()
    try:
        # Metadata is separate, so browsing history never reads every drawing.
        rows = connection.execute(
            "SELECT payload FROM user_documents WHERE user_id=? AND kind='drawing-analysis-meta'", (user["id"],)
        ).fetchall()
        items = [json.loads(row["payload"]) for row in rows]
        return sorted((item for item in items if item.get("symbol") == symbol), key=lambda item: item.get("updatedAt", item["createdAt"]), reverse=True)
    finally:
        connection.close()


@router.get("/sync/drawing-analyses/{symbol}/{analysis_id}")
def get_drawing_analysis(symbol: str, analysis_id: str, user: sqlite3.Row = Depends(_current_user)):
    connection = _connect()
    try:
        saved = _read_doc(connection, user["id"], "drawing-analysis", _analysis_key(symbol, analysis_id))
        if saved is None:
            raise HTTPException(status_code=404, detail="Saved analysis not found.")
        return saved
    finally:
        connection.close()


@router.put("/sync/drawing-analyses/{symbol}/{analysis_id}")
def save_drawing_analysis(symbol: str, analysis_id: str, body: DrawingAnalysisInput, user: sqlite3.Row = Depends(_current_user)):
    name = body.name.strip()
    if not name or len(body.drawings) > 20_000 or any(not isinstance(d.get("id"), str) or not d["id"] for d in body.drawings):
        raise HTTPException(status_code=400, detail="Invalid saved analysis.")
    connection = _connect()
    try:
        connection.execute("BEGIN IMMEDIATE")
        key = _analysis_key(symbol, analysis_id)
        previous = _read_doc(connection, user["id"], "drawing-analysis-meta", key)
        created = previous["createdAt"] if previous else (body.createdAt or datetime.now(timezone.utc)).isoformat()
        meta = {"id": analysis_id, "symbol": symbol, "name": name, "timeframe": body.timeframe,
                "createdAt": created, "updatedAt": datetime.now(timezone.utc).isoformat(), "drawingCount": len(body.drawings)}
        saved = {**meta, "drawings": body.drawings, "viewport": body.viewport.model_dump() if body.viewport else None}
        _write_doc(connection, user["id"], "drawing-analysis", key, saved)
        _write_doc(connection, user["id"], "drawing-analysis-meta", key, meta)
        connection.commit()
        return meta
    finally:
        connection.close()


@router.delete("/sync/drawing-analyses/{symbol}/{analysis_id}")
def delete_drawing_analysis(symbol: str, analysis_id: str, user: sqlite3.Row = Depends(_current_user)):
    connection = _connect()
    try:
        connection.execute("DELETE FROM user_documents WHERE user_id=? AND document_key=? AND kind IN ('drawing-analysis', 'drawing-analysis-meta')",
                           (user["id"], _analysis_key(symbol, analysis_id)))
        connection.commit()
        return {"deleted": True}
    finally:
        connection.close()


@router.put("/sync/chart-templates")
def save_chart_templates(templates: list[Any], user: sqlite3.Row = Depends(_current_user)):
    connection = _connect()
    try:
        _write_doc(connection, user["id"], "chart-templates", "", templates)
        connection.commit()
        return templates
    finally:
        connection.close()
