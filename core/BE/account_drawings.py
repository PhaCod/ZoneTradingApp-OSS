"""Versioned, account-owned drawing sets shared by every workspace for a symbol."""

from datetime import datetime, timezone
import hashlib
import json
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, model_validator

from BE.user_sync import _current_user, _valid_payload
from BE.workspace_storage import connection, migrate_account_workspaces

router = APIRouter(prefix="/drawings", tags=["account drawings"])


class DrawingDocument(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: Literal[1] = 1
    drawings: list[dict[str, Any]] = Field(default_factory=list, max_length=20_000)

    @model_validator(mode="after")
    def valid_drawings(self):
        ids = set()
        for drawing in self.drawings:
            identity = drawing.get("id")
            if (
                not isinstance(identity, str)
                or not 1 <= len(identity) <= 150
                or identity in ids
            ):
                raise ValueError("Every drawing must have a unique, nonempty id.")
            ids.add(identity)
        # Reject NaN/Infinity anywhere, including extensible indicator/drawing metadata.
        try:
            json.dumps(self.drawings, allow_nan=False)
        except (ValueError, TypeError):
            raise HTTPException(422, "Drawing values must be finite JSON values.")
        _valid_payload(self.model_dump())
        return self


class DrawingWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(ge=0)
    document: DrawingDocument


class ServerSymbolDrawingWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    server: str = Field(min_length=1, max_length=120)
    symbol: str = Field(min_length=1, max_length=120)
    legacySymbols: list[str] = Field(default_factory=list, max_length=256)
    revision: int = Field(ge=0)
    document: DrawingDocument


def drawing_symbol(symbol):
    if not symbol or len(symbol) > 120 or any(ord(char) < 32 for char in symbol):
        raise HTTPException(422, "Invalid drawing symbol.")
    return symbol


def server_symbol_identity(server, symbol):
    drawing_symbol(server)
    drawing_symbol(symbol)
    server_key = server.strip().lower()
    symbol_key = symbol.strip().upper()
    if not server_key or not symbol_key:
        raise HTTPException(422, "Invalid server-symbol drawing identity.")
    return server_key, symbol_key


def ensure_table(db):
    db.execute("""CREATE TABLE IF NOT EXISTS account_symbol_drawings (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        symbol TEXT NOT NULL, revision INTEGER NOT NULL,
        payload TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY(user_id, symbol)
    )""")


def ensure_server_symbol_table(db):
    db.execute("""CREATE TABLE IF NOT EXISTS account_server_symbol_drawings (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        server TEXT NOT NULL, symbol TEXT NOT NULL,
        revision INTEGER NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY(user_id, server, symbol)
    )""")
    db.execute("""CREATE TABLE IF NOT EXISTS account_drawing_alias_migrations (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        server TEXT NOT NULL, symbol TEXT NOT NULL, legacy_symbol TEXT NOT NULL,
        PRIMARY KEY(user_id, server, symbol, legacy_symbol)
    )""")


def source_drawings(document, symbol, user_id):
    layout = document.get("layout", {}) if isinstance(document, dict) else {}
    if not isinstance(layout, dict):
        return []
    extensions = layout.get("extensions", {})
    terminal = extensions.get("terminal", {}) if isinstance(extensions, dict) else {}
    terminal = terminal if isinstance(terminal, dict) else {}
    values = terminal.get("values", {})
    found = []
    raw = (
        values.get(f"oc_drawings:{user_id}:{symbol}")
        if isinstance(values, dict)
        else None
    )
    if isinstance(raw, str):
        try:
            value = json.loads(raw)
            if isinstance(value, list):
                found.extend(value)
        except (ValueError, TypeError):
            pass
    archive = terminal.get("paneArchive", [])
    panes = layout.get("panes", [])
    for pane in [
        *(archive if isinstance(archive, list) else []),
        *(panes if isinstance(panes, list) else []),
    ]:
        if not isinstance(pane, dict):
            continue
        sets = pane.get("drawingSets", {})
        previous = sets.get(symbol, []) if isinstance(sets, dict) else []
        if isinstance(previous, list):
            found.extend(previous)
        current = pane.get("drawings", [])
        if pane.get("symbol") == symbol and isinstance(current, list):
            found.extend(current)
    return found


def owned_symbol_drawings(db, user_id, symbol):
    owner = f"user:{user_id}"
    migrate_account_workspaces(db, owner)
    sources = []
    for row in db.execute(
        "SELECT payload,updated_at FROM workspace_records WHERE owner_id=?", (owner,)
    ):
        sources.append(
            (
                row["updated_at"],
                source_drawings(json.loads(row["payload"]), symbol, user_id),
            )
        )
    # Legacy chart records are read-only input. Never rewrite templates or analyses.
    for row in db.execute(
        "SELECT payload,updated_at FROM user_documents WHERE user_id=? AND kind='drawings' AND document_key=?",
        (user_id, symbol),
    ):
        value = json.loads(row["payload"])
        sources.append(
            (
                row["updated_at"],
                (
                    value
                    if isinstance(value, list)
                    else value.get("drawings", []) if isinstance(value, dict) else []
                ),
            )
        )
    merged = {}
    for _, drawings in sorted(sources, key=lambda source: source[0]):
        for drawing in drawings:
            if (
                isinstance(drawing, dict)
                and isinstance(drawing.get("id"), str)
                and drawing["id"]
            ):
                merged[drawing["id"]] = drawing
    return list(merged.values())


def legacy_symbol_drawings(db, user_id, symbol):
    existing = db.execute(
        "SELECT payload FROM account_symbol_drawings WHERE user_id=? AND symbol=?",
        (user_id, symbol),
    ).fetchone()
    if existing:
        return json.loads(existing["payload"])["drawings"]
    return owned_symbol_drawings(db, user_id, symbol)


def initialize_symbol(db, user_id, symbol):
    """Copy existing owned sources once. An intentionally empty set stays empty."""
    existing = db.execute(
        "SELECT * FROM account_symbol_drawings WHERE user_id=? AND symbol=?",
        (user_id, symbol),
    ).fetchone()
    if existing:
        return existing
    merged = {
        drawing["id"]: drawing
        for drawing in owned_symbol_drawings(db, user_id, symbol)
        if isinstance(drawing, dict)
        and isinstance(drawing.get("id"), str)
        and drawing["id"]
    }
    document = DrawingDocument(drawings=list(merged.values()))
    now = datetime.now(timezone.utc).isoformat()
    db.execute(
        "INSERT INTO account_symbol_drawings(user_id,symbol,revision,payload,updated_at) VALUES(?,?,1,?,?)",
        (user_id, symbol, document.model_dump_json(), now),
    )
    return db.execute(
        "SELECT * FROM account_symbol_drawings WHERE user_id=? AND symbol=?",
        (user_id, symbol),
    ).fetchone()


def serialize(row):
    return {
        "revision": row["revision"],
        "document": json.loads(row["payload"]),
        "updatedAt": row["updated_at"],
    }


def preserve_drawing_id(identity, source_symbol, drawing):
    encoded = json.dumps(
        drawing, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    )
    digest = hashlib.sha256(f"{source_symbol}\0{encoded}".encode("utf-8")).hexdigest()[
        :15
    ]
    return f"{identity[:134]}~{digest}"


def merge_server_symbol_drawings(db, user_id, server, symbol, legacy_symbols):
    server_key, symbol_key = server_symbol_identity(server, symbol)
    candidates = sorted({drawing_symbol(item) for item in [symbol, *legacy_symbols]})
    row = db.execute(
        """SELECT * FROM account_server_symbol_drawings
           WHERE user_id=? AND server=? AND symbol=?""",
        (user_id, server_key, symbol_key),
    ).fetchone()
    merged = (
        {
            drawing["id"]: drawing
            for drawing in json.loads(row["payload"])["drawings"]
            if isinstance(drawing, dict) and isinstance(drawing.get("id"), str)
        }
        if row
        else {}
    )
    changed = False

    for legacy_symbol in candidates:
        migrated = db.execute(
            """SELECT 1 FROM account_drawing_alias_migrations
               WHERE user_id=? AND server=? AND symbol=? AND legacy_symbol=?""",
            (user_id, server_key, symbol_key, legacy_symbol),
        ).fetchone()
        if migrated:
            continue
        for drawing in legacy_symbol_drawings(db, user_id, legacy_symbol):
            if not isinstance(drawing, dict) or not isinstance(drawing.get("id"), str):
                continue
            identity = drawing["id"]
            existing = merged.get(identity)
            if existing is None:
                merged[identity] = drawing
                changed = True
            elif existing != drawing:
                new_identity = preserve_drawing_id(identity, legacy_symbol, drawing)
                while new_identity in merged and merged[new_identity] != drawing:
                    new_identity = preserve_drawing_id(
                        new_identity, legacy_symbol, drawing
                    )
                if new_identity not in merged:
                    merged[new_identity] = {**drawing, "id": new_identity}
                    changed = True
        db.execute(
            """INSERT INTO account_drawing_alias_migrations
               (user_id,server,symbol,legacy_symbol) VALUES(?,?,?,?)""",
            (user_id, server_key, symbol_key, legacy_symbol),
        )

    document = DrawingDocument(drawings=list(merged.values()))
    now = datetime.now(timezone.utc).isoformat()
    if row is None:
        db.execute(
            """INSERT INTO account_server_symbol_drawings
               (user_id,server,symbol,revision,payload,updated_at) VALUES(?,?,?,1,?,?)""",
            (user_id, server_key, symbol_key, document.model_dump_json(), now),
        )
    elif changed:
        db.execute(
            """UPDATE account_server_symbol_drawings
               SET revision=revision+1,payload=?,updated_at=?
               WHERE user_id=? AND server=? AND symbol=?""",
            (document.model_dump_json(), now, user_id, server_key, symbol_key),
        )
    return db.execute(
        """SELECT * FROM account_server_symbol_drawings
           WHERE user_id=? AND server=? AND symbol=?""",
        (user_id, server_key, symbol_key),
    ).fetchone()


@router.get("/server-symbol")
def read_server_symbol_drawings(
    server: str,
    symbol: str,
    legacy_symbols: list[str] = Query(
        default=[], alias="legacySymbols", max_length=256
    ),
    user=Depends(_current_user),
):
    with connection() as db:
        ensure_table(db)
        ensure_server_symbol_table(db)
        db.execute("BEGIN IMMEDIATE")
        row = merge_server_symbol_drawings(
            db, user["id"], server, symbol, legacy_symbols
        )
        return serialize(row)


@router.put("/server-symbol")
def write_server_symbol_drawings(
    body: ServerSymbolDrawingWrite,
    user=Depends(_current_user),
):
    server_key, symbol_key = server_symbol_identity(body.server, body.symbol)
    with connection() as db:
        ensure_table(db)
        ensure_server_symbol_table(db)
        db.execute("BEGIN IMMEDIATE")
        row = merge_server_symbol_drawings(
            db, user["id"], body.server, body.symbol, body.legacySymbols
        )
        if row["revision"] != body.revision:
            raise HTTPException(
                409, "These drawings changed in another session. Reload before saving."
            )
        revision = body.revision + 1
        now = datetime.now(timezone.utc).isoformat()
        db.execute(
            """UPDATE account_server_symbol_drawings
               SET revision=?,payload=?,updated_at=?
               WHERE user_id=? AND server=? AND symbol=?""",
            (
                revision,
                body.document.model_dump_json(),
                now,
                user["id"],
                server_key,
                symbol_key,
            ),
        )
        return {
            "revision": revision,
            "document": body.document.model_dump(),
            "updatedAt": now,
        }


@router.get("/{symbol:path}")
def read_drawings(symbol: str, user=Depends(_current_user)):
    symbol = drawing_symbol(symbol)
    with connection() as db:
        ensure_table(db)
        row = db.execute(
            "SELECT * FROM account_symbol_drawings WHERE user_id=? AND symbol=?",
            (user["id"], symbol),
        ).fetchone()
        if row:
            return serialize(row)
        db.execute("BEGIN IMMEDIATE")
        return serialize(initialize_symbol(db, user["id"], symbol))


@router.put("/{symbol:path}")
def write_drawings(symbol: str, body: DrawingWrite, user=Depends(_current_user)):
    symbol = drawing_symbol(symbol)
    with connection() as db:
        ensure_table(db)
        db.execute("BEGIN IMMEDIATE")
        row = initialize_symbol(db, user["id"], symbol)
        if row["revision"] != body.revision:
            raise HTTPException(
                409, "These drawings changed in another session. Reload before saving."
            )
        revision = body.revision + 1
        now = datetime.now(timezone.utc).isoformat()
        db.execute(
            "UPDATE account_symbol_drawings SET revision=?,payload=?,updated_at=? WHERE user_id=? AND symbol=?",
            (revision, body.document.model_dump_json(), now, user["id"], symbol),
        )
        return {
            "revision": revision,
            "document": body.document.model_dump(),
            "updatedAt": now,
        }
