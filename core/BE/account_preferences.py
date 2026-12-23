"""Revisioned account preferences shared by every workspace and device of an account.

The document is namespaced: ``{"version": 1, "namespaces": {ns: {key: value}}}``.
Known namespaces are validated strictly; unknown namespaces and unknown top-level
keys are preserved so newer clients can add settings without a Core change.
Guests never reach this router: their preferences stay in browser storage.
"""

from datetime import datetime, timezone
import json
import re
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from BE.profile_price_migration import object_value
from BE.user_sync import _current_user, _read_doc
from BE.workspace_models import TIMEFRAMES
from BE.workspace_storage import connection, migrate_account_workspaces

router = APIRouter(tags=["account preferences"])

MAX_PREFERENCE_BYTES = 256 * 1024
MAX_NAMESPACES = 64
MAX_KEYS_PER_NAMESPACE = 2_000
NAMESPACE_PATTERN = re.compile(r"^[A-Za-z][A-Za-z0-9_.-]{0,63}$")
# Pane/workspace-scoped values that intentionally stay inside workspace documents.
WORKSPACE_TRADER_KEYS = frozenset(
    {"chartSymbolContextPreferences", "activeIndicators", "sharedChartType"}
)
BOOLEAN_TEXT = {"true": True, "false": False}


def ensure_table(db):
    db.execute("""CREATE TABLE IF NOT EXISTS account_preferences (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL
    )""")


def _valid_key(key):
    return (
        isinstance(key, str)
        and 1 <= len(key) <= 200
        and not any(ord(char) < 32 for char in key)
    )


def _validate_trader(values):
    for key, value in values.items():
        if key in WORKSPACE_TRADER_KEYS:
            raise ValueError(f"trader.{key} belongs to a workspace, not the account.")
        if not isinstance(value, str):
            raise ValueError("Trader preferences must be strings.")
        if key == "toolbarTimeframes":
            try:
                selected = json.loads(value)
            except ValueError:
                raise ValueError("toolbarTimeframes must be a JSON list.")
            if not isinstance(selected, list) or not all(
                isinstance(item, str) and item in TIMEFRAMES for item in selected
            ):
                raise ValueError("toolbarTimeframes contains an unsupported timeframe.")


def _validate_known(namespace, values):
    if namespace == "trader":
        _validate_trader(values)
    elif namespace == "locale":
        if "language" in values and values["language"] not in ("en", "vi"):
            raise ValueError("locale.language must be en or vi.")
    elif namespace == "panels":
        for key in ("showRightPanel", "showBottomPanel"):
            if key in values and not isinstance(values[key], bool):
                raise ValueError(f"panels.{key} must be a boolean.")
        if "rightPanelTab" in values and (
            not isinstance(values["rightPanelTab"], str)
            or not 1 <= len(values["rightPanelTab"]) <= 40
        ):
            raise ValueError("panels.rightPanelTab must be a short string.")
    elif namespace == "watchlist":
        favorites = values.get("favorites", [])
        if (
            not isinstance(favorites, list)
            or len(favorites) > MAX_KEYS_PER_NAMESPACE
            or not all(
                isinstance(item, str) and 1 <= len(item) <= 120 for item in favorites
            )
        ):
            raise ValueError("watchlist.favorites must be a list of symbols.")
    elif namespace == "news":
        if "overlayConfig" in values and not isinstance(values["overlayConfig"], dict):
            raise ValueError("news.overlayConfig must be an object.")
    elif namespace == "sound":
        if "tradeMuted" in values and not isinstance(values["tradeMuted"], bool):
            raise ValueError("sound.tradeMuted must be a boolean.")


class PreferenceDocument(BaseModel):
    # Unknown top-level keys are kept for forward compatibility.
    model_config = ConfigDict(extra="allow")
    version: Literal[1] = 1
    namespaces: dict[str, dict[str, Any]] = Field(default_factory=dict)

    @model_validator(mode="after")
    def bounded(self):
        if len(self.namespaces) > MAX_NAMESPACES:
            raise ValueError("Too many preference namespaces.")
        for namespace, values in self.namespaces.items():
            if not NAMESPACE_PATTERN.match(namespace):
                raise ValueError("Invalid preference namespace.")
            if len(values) > MAX_KEYS_PER_NAMESPACE:
                raise ValueError("Too many preferences in one namespace.")
            if not all(_valid_key(key) for key in values):
                raise ValueError("Invalid preference key.")
            _validate_known(namespace, values)
        try:
            payload = json.dumps(
                self.model_dump(), separators=(",", ":"), allow_nan=False
            )
        except (ValueError, TypeError):
            # Raised directly so the error response never echoes NaN/Infinity input.
            raise HTTPException(422, "Preference values must be finite JSON values.")
        if len(payload.encode("utf-8")) > MAX_PREFERENCE_BYTES:
            raise HTTPException(413, "Account preferences exceed the 256 KB limit.")
        return self


class PreferenceWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(ge=0)
    document: PreferenceDocument


def _accept(namespaces, namespace, key, value):
    """Seed one value only when it passes the same validation as a client write."""
    candidate = {**namespaces.get(namespace, {}), key: value}
    try:
        PreferenceDocument(namespaces={namespace: candidate})
    except (ValidationError, HTTPException):
        return
    namespaces[namespace] = candidate


def _newest_workspace_values(db, user_id):
    row = db.execute(
        "SELECT payload FROM workspace_records WHERE owner_id=? ORDER BY updated_at DESC LIMIT 1",
        ("user:" + user_id,),
    ).fetchone()
    if row is None:
        return {}
    layout = object_value(object_value(row["payload"]).get("layout"))
    terminal = object_value(object_value(layout.get("extensions")).get("terminal"))
    return object_value(terminal.get("values"))


def seed_document(db, user_id):
    """Build the first document from read-only legacy and workspace sources."""
    migrate_account_workspaces(db, "user:" + user_id)
    legacy = _read_doc(db, user_id, "preferences")
    values = _newest_workspace_values(db, user_id)
    trader = {
        **(legacy if isinstance(legacy, dict) else {}),
        **object_value(values.get("trader_prefs:" + user_id)),
    }
    namespaces = {}
    for key, value in trader.items():
        if _valid_key(key) and key not in WORKSPACE_TRADER_KEYS:
            _accept(namespaces, "trader", key, value)
    for key in ("showRightPanel", "showBottomPanel"):
        if values.get(key) in BOOLEAN_TEXT:
            _accept(namespaces, "panels", key, BOOLEAN_TEXT[values[key]])
    if isinstance(values.get("rightPanelTab"), str):
        _accept(namespaces, "panels", "rightPanelTab", values["rightPanelTab"])
    if values.get("tradeSoundMuted") in BOOLEAN_TEXT:
        _accept(
            namespaces, "sound", "tradeMuted", BOOLEAN_TEXT[values["tradeSoundMuted"]]
        )
    try:
        favorites = json.loads(values.get("watchlist_favorites") or "null")
    except (ValueError, TypeError):
        favorites = None
    if isinstance(favorites, list):
        _accept(namespaces, "watchlist", "favorites", favorites)
    overlay = object_value(values.get("newsOverlayConfig"))
    if overlay:
        _accept(namespaces, "news", "overlayConfig", overlay)
    return PreferenceDocument(namespaces=namespaces)


def initialize(db, user_id):
    """Insert the seeded row once; the row itself marks that migration happened."""
    row = db.execute(
        "SELECT * FROM account_preferences WHERE user_id=?", (user_id,)
    ).fetchone()
    if row:
        return row
    document = seed_document(db, user_id)
    db.execute(
        "INSERT INTO account_preferences(user_id,revision,payload,updated_at) VALUES(?,1,?,?)",
        (
            user_id,
            document.model_dump_json(),
            datetime.now(timezone.utc).isoformat(),
        ),
    )
    return db.execute(
        "SELECT * FROM account_preferences WHERE user_id=?", (user_id,)
    ).fetchone()


def serialize(row):
    return {
        "revision": row["revision"],
        "document": json.loads(row["payload"]),
        "updatedAt": row["updated_at"],
    }


@router.get("/preferences")
def read_preferences(user=Depends(_current_user)):
    with connection() as db:
        ensure_table(db)
        row = db.execute(
            "SELECT * FROM account_preferences WHERE user_id=?", (user["id"],)
        ).fetchone()
        if row:
            return serialize(row)
        db.execute("BEGIN IMMEDIATE")
        return serialize(initialize(db, user["id"]))


@router.put("/preferences")
def write_preferences(body: PreferenceWrite, user=Depends(_current_user)):
    with connection() as db:
        ensure_table(db)
        db.execute("BEGIN IMMEDIATE")
        row = initialize(db, user["id"])
        if row["revision"] != body.revision:
            raise HTTPException(
                409, "Preferences changed in another session. Reload before saving."
            )
        revision = body.revision + 1
        now = datetime.now(timezone.utc).isoformat()
        db.execute(
            "UPDATE account_preferences SET revision=?,payload=?,updated_at=? WHERE user_id=?",
            (revision, body.document.model_dump_json(), now, user["id"]),
        )
        return {
            "revision": revision,
            "document": body.document.model_dump(),
            "updatedAt": now,
        }
