"""Layered chart settings of an account: general, per symbol, per timeframe, or both.

A layer holds only what the user changed there; a missing key inherits from the layer
below. The order is app default < general < symbol < timeframe < pair (one symbol at one
timeframe). ``chart_settings_fields.json`` says which layers may hold a field, so a price
offset can never become general. Writes are single changes, not whole documents: two
devices changing different fields do not conflict and never overwrite each other.
"""

from datetime import datetime, timezone
import json
import math
from pathlib import Path
import re
from typing import Any, Literal
import unicodedata

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

from BE.price_line_preferences import COLOR
from BE.profile_price_migration import object_value
from BE.user_sync import _current_user
from BE.workspace_models import TIMEFRAMES
from BE.workspace_storage import connection

router = APIRouter(tags=["chart settings"])

SCHEMA = json.loads(
    Path(__file__).with_name("chart_settings_fields.json").read_text("utf-8")
)
FIELDS = {field["key"]: field for field in SCHEMA["fields"]}
MAX_CHANGES = 500
MAX_SYMBOLS = 1_000
EMPTY = {"version": 1, "general": {}, "symbols": {}, "timeframes": {}, "pairs": {}}

# Where the first document comes from: the older account-wide chart style and preferences.
FROM_STYLE = {
    "upColor": "candle.upBody",
    "downColor": "candle.downBody",
    "borderVisible": "candle.showBorder",
    "borderUpColor": "candle.upBorder",
    "borderDownColor": "candle.downBorder",
    "wickUpColor": "candle.upWick",
    "wickDownColor": "candle.downWick",
    "background": "canvas.background",
    "colorCurrentPriceLine": "price.line",
    "colorCurrentPriceBg": "price.labelGround",
    "colorCurrentPriceText": "price.labelText",
}
FROM_TRADER = {
    "showWicks": "candle.showWick",
    "showGrid": "canvas.showGrid",
    "colorGrid": "canvas.grid",
    "colorScaleText": "canvas.text",
    "showVolume": "canvas.showVolume",
    "showCrosshairVertical": "crosshair.showVertical",
    "showCrosshairHorizontal": "crosshair.showHorizontal",
    "colorCrosshair": "crosshair.line",
    "colorCrosshairVertical": "crosshair.vertical",
    "colorCrosshairHorizontal": "crosshair.horizontal",
    "colorCrosshairCursor": "crosshair.pointer",
    "colorCrosshairTimeLabelBg": "crosshair.timeGround",
    "colorCrosshairTimeLabelText": "crosshair.timeText",
    "colorChartLine": "line.color",
    "showWatermark": "canvas.showWatermark",
    "showCountdown": "price.showCountdown",
    "colorSessionBreaks": "session.breakLine",
    "sessionBreakStyle": "session.breakStyle",
}
TEXT_SWITCH = {"true": True, "false": False}


def ensure_table(db):
    db.execute("""CREATE TABLE IF NOT EXISTS account_chart_settings (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL
    )""")


def valid_value(field, value):
    kind = field["type"]
    if kind == "switch":
        return isinstance(value, bool)
    if kind == "color":
        # Empty means the colour of the active theme.
        return isinstance(value, str) and re.fullmatch(COLOR, value) is not None
    if kind == "choice":
        return value in field["options"]
    if kind == "text":
        return (
            isinstance(value, str)
            and len(value) <= field["max"]
            and not any(unicodedata.category(char) == "Cc" for char in value)
        )
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    if kind == "integer" and not isinstance(value, int):
        return False
    return math.isfinite(value) and field["min"] <= value <= field["max"]


class Change(BaseModel):
    """Sets one field in one layer; ``value: null`` makes it inherit again."""

    model_config = ConfigDict(extra="forbid")
    scope: Literal["general", "symbol", "timeframe", "pair"]
    symbol: str | None = Field(default=None, min_length=1, max_length=120)
    timeframe: str | None = None
    key: str
    value: Any = None

    @model_validator(mode="after")
    def fits(self):
        field = FIELDS.get(self.key)
        if field is None:
            raise ValueError("Unknown chart setting.")
        if self.scope not in SCHEMA["reach"][field["reach"]]:
            raise ValueError(f"{self.key} cannot be set for this scope: {self.scope}.")
        if (self.symbol is not None) != (self.scope in ("symbol", "pair")):
            raise ValueError("The symbol does not match the scope.")
        if self.symbol and any(ord(char) < 32 for char in self.symbol):
            raise ValueError("Invalid symbol.")
        if (self.timeframe is not None) != (self.scope in ("timeframe", "pair")):
            raise ValueError("The timeframe does not match the scope.")
        if self.timeframe is not None and self.timeframe not in TIMEFRAMES:
            raise ValueError("Unsupported timeframe.")
        if self.value is not None and not valid_value(field, self.value):
            raise ValueError(f"Invalid value for {self.key}.")
        return self


class ChangeSet(BaseModel):
    model_config = ConfigDict(extra="forbid")
    changes: list[Change] = Field(min_length=1, max_length=MAX_CHANGES)


def _path(change):
    return {
        "general": ["general"],
        "symbol": ["symbols", change.symbol],
        "timeframe": ["timeframes", change.timeframe],
        "pair": ["pairs", change.symbol, change.timeframe],
    }[change.scope]


def apply(document, change):
    """Writes one change and drops layers that became empty."""
    path = _path(change)
    layers = [document]
    for name in path:
        layers.append(layers[-1].setdefault(name, {}))
    if change.value is None:
        layers[-1].pop(change.key, None)
    else:
        layers[-1][change.key] = change.value
    for depth in range(len(path) - 1, 0, -1):
        if not layers[depth + 1]:
            layers[depth].pop(path[depth], None)


def seed_document(db, user_id):
    """Copies older account-wide values once; the originals stay as they are."""
    document = json.loads(json.dumps(EMPTY))
    style = db.execute(
        "SELECT payload FROM chart_profiles WHERE user_id=?", (user_id,)
    ).fetchone()
    trader = {}
    if db.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='account_preferences'"
    ).fetchone():
        row = db.execute(
            "SELECT payload FROM account_preferences WHERE user_id=?", (user_id,)
        ).fetchone()
        spaces = (
            object_value(object_value(row["payload"]).get("namespaces")) if row else {}
        )
        trader = object_value(spaces.get("trader"))
    for source, names in (
        (object_value(style["payload"]) if style else {}, FROM_STYLE),
        (trader, FROM_TRADER),
    ):
        for old, key in names.items():
            value = source.get(old)
            if FIELDS[key]["type"] == "switch" and isinstance(value, str):
                value = TEXT_SWITCH.get(value)
            if value in (None, "") or not valid_value(FIELDS[key], value):
                continue
            document["general"][key] = value
    return document


def _load(db, user_id):
    ensure_table(db)
    row = db.execute(
        "SELECT revision,payload FROM account_chart_settings WHERE user_id=?",
        (user_id,),
    ).fetchone()
    if row:
        return row["revision"], json.loads(row["payload"])
    document = seed_document(db, user_id)
    _store(db, user_id, 1, document)
    return 1, document


def _store(db, user_id, revision, document):
    db.execute(
        """INSERT INTO account_chart_settings(user_id,revision,payload,updated_at)
        VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET revision=excluded.revision,
        payload=excluded.payload,updated_at=excluded.updated_at""",
        (
            user_id,
            revision,
            json.dumps(document, separators=(",", ":"), allow_nan=False),
            datetime.now(timezone.utc).isoformat(),
        ),
    )


@router.get("/chart-settings")
def read_chart_settings(user=Depends(_current_user)):
    with connection() as db:
        db.execute("BEGIN IMMEDIATE")
        revision, document = _load(db, user["id"])
        return {"revision": revision, "document": document}


@router.patch("/chart-settings")
def change_chart_settings(body: ChangeSet, user=Depends(_current_user)):
    with connection() as db:
        db.execute("BEGIN IMMEDIATE")
        revision, document = _load(db, user["id"])
        for change in body.changes:
            apply(document, change)
        symbols = {*document["symbols"], *document["pairs"]}
        if len(symbols) > MAX_SYMBOLS:
            raise HTTPException(413, "Too many symbols have their own chart settings.")
        _store(db, user["id"], revision + 1, document)
        return {"revision": revision + 1, "document": document}
