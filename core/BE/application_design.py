"""Application-wide design tokens; only locally granted live-access accounts may edit."""

import json
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from BE.trading_access import require_live_access
from BE.workspace_storage import connection

router = APIRouter(prefix="/api/application/design", tags=["application"])


class DesignTokens(BaseModel):
    model_config = ConfigDict(extra="forbid")
    radius: int = Field(default=6, ge=0, le=24)
    fontSize: int = Field(default=14, ge=12, le=18)


class DesignWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(ge=0)
    document: DesignTokens


def ensure_table(db):
    db.execute("""CREATE TABLE IF NOT EXISTS application_design (
        id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL,
        payload TEXT NOT NULL, updated_at TEXT NOT NULL
    )""")


@router.get("")
def read_design():
    with connection() as db:
        ensure_table(db)
        row = db.execute(
            "SELECT revision,payload FROM application_design WHERE id=1"
        ).fetchone()
        return {
            "revision": row["revision"] if row else 0,
            "document": (
                json.loads(row["payload"]) if row else DesignTokens().model_dump()
            ),
        }


@router.put("")
def update_design(body: DesignWrite, user=Depends(require_live_access)):
    with connection() as db:
        ensure_table(db)
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT revision FROM application_design WHERE id=1"
        ).fetchone()
        revision = row["revision"] if row else 0
        if revision != body.revision:
            raise HTTPException(
                409, "Global design changed in another session. Reload before saving."
            )
        db.execute(
            """INSERT INTO application_design(id,revision,payload,updated_at) VALUES(1,?,?,?)
            ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,
            payload=excluded.payload,updated_at=excluded.updated_at""",
            (
                revision + 1,
                body.document.model_dump_json(),
                datetime.now(timezone.utc).isoformat(),
            ),
        )
        return {"revision": revision + 1, "document": body.document.model_dump()}
