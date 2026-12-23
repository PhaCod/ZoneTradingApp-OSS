"""Shared chart appearance belongs to an account, never to a symbol or layout."""

from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from BE.user_sync import _current_user, _read_doc
from BE.workspace_storage import connection
from BE.price_line_preferences import COLOR, PriceLineStyle
from BE.profile_price_migration import workspace_price_preferences

router = APIRouter(prefix="/api/profile", tags=["profile"])
from BE.account_drawings import router as account_drawings_router

router.include_router(account_drawings_router)
from BE.account_preferences import router as account_preferences_router

router.include_router(account_preferences_router)
from BE.chart_settings import router as chart_settings_router

router.include_router(chart_settings_router)
HEX = r"^#[0-9a-fA-F]{6}$"


def existing_style(db, user_id, row):
    """Copy missing old account-level line settings without changing legacy data."""
    import json
    from pydantic import ValidationError

    raw = json.loads(row["payload"]) if row else {}
    legacy = {
        **workspace_price_preferences(db, user_id),
        **(_read_doc(db, user_id, "preferences") or {}),
    }
    if "currentPriceLabelPaddingX" in legacy:
        legacy = {**legacy}
        legacy.setdefault(
            "currentPriceLabelPaddingLeft", legacy["currentPriceLabelPaddingX"]
        )
        legacy.setdefault(
            "currentPriceLabelPaddingRight", legacy["currentPriceLabelPaddingX"]
        )
    for key in PriceLineStyle.model_fields:
        if key in raw or key not in legacy:
            continue
        try:
            validated = PriceLineStyle.model_validate({key: legacy[key]})
            raw[key] = getattr(validated, key)
        except ValidationError:
            continue
    return ChartStyle.model_validate(raw).model_dump()


class ApplicationAppearance(BaseModel):
    model_config = ConfigDict(extra="forbid")
    preference: Literal["system", "light", "dark"] = "system"
    preset: str = Field(default="default", max_length=40)
    accent: str = Field(default="#006fee", pattern=HEX)
    vibrant: bool = False


class ChartStyle(PriceLineStyle):
    model_config = ConfigDict(extra="forbid")
    version: Literal[1] = 1
    background: str | None = Field(default=None, pattern=HEX)
    # Empty candle colors follow the client chart theme (hollow bodies with
    # theme-coloured borders/wicks); saved hex values are kept unchanged.
    upColor: str = Field(default="", pattern=COLOR)
    downColor: str = Field(default="", pattern=COLOR)
    wickUpColor: str = Field(default="", pattern=COLOR)
    wickDownColor: str = Field(default="", pattern=COLOR)
    borderVisible: bool = True
    borderUpColor: str = Field(default="", pattern=COLOR)
    borderDownColor: str = Field(default="", pattern=COLOR)
    applicationAppearance: ApplicationAppearance | None = None


class ChartStyleWrite(BaseModel):
    revision: int = Field(ge=0)
    document: ChartStyle


@router.get("/chart-style")
def get_chart_style(user=Depends(_current_user)):
    with connection() as db:
        row = db.execute(
            "SELECT revision,payload FROM chart_profiles WHERE user_id=?", (user["id"],)
        ).fetchone()
        return {
            "revision": row["revision"] if row else 0,
            "document": (existing_style(db, user["id"], row)),
        }


@router.put("/chart-style")
def save_chart_style(body: ChartStyleWrite, user=Depends(_current_user)):
    with connection() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT revision,payload FROM chart_profiles WHERE user_id=?", (user["id"],)
        ).fetchone()
        revision = row["revision"] if row else 0
        if revision != body.revision:
            raise HTTPException(
                409,
                "Chart appearance changed in another session. Reload before retrying.",
            )
        document = ChartStyle.model_validate(
            {
                **existing_style(db, user["id"], row),
                **body.document.model_dump(exclude_unset=True),
            }
        ).model_dump()
        db.execute(
            """INSERT INTO chart_profiles(user_id,revision,payload,updated_at) VALUES(?,?,?,?)
            ON CONFLICT(user_id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload,updated_at=excluded.updated_at""",
            (
                user["id"],
                revision + 1,
                ChartStyle.model_validate(document).model_dump_json(),
                datetime.now(timezone.utc).isoformat(),
            ),
        )
        return {"revision": revision + 1, "document": document}
