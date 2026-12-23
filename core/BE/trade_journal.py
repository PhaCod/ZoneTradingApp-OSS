"""Owner-isolated trade journal for account and guest paper workspaces."""

import json
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from BE.workspace_identity import WorkspaceOwner, workspace_owner
from BE.workspace_storage import connection

router = APIRouter(prefix="/trading/journal", tags=["journal"])


class JournalWrite(BaseModel):
    accountId: str | None = Field(default=None, max_length=160)
    positionId: str | None = Field(default=None, max_length=160)
    symbolName: str | None = Field(default=None, max_length=80)
    side: str | None = Field(default=None, max_length=10)
    entryPrice: float | None = Field(default=None, allow_inf_nan=False)
    exitPrice: float | None = Field(default=None, allow_inf_nan=False)
    pnl: float | None = Field(default=None, allow_inf_nan=False)
    emotion: str | None = Field(default=None, max_length=100)
    rating: int | None = Field(default=None, ge=1, le=5)
    tags: list[str] = Field(default_factory=list, max_length=40)
    notes: str = Field(default="", max_length=20000)
    actor_type: Literal["human", "agent"] = Field(default="human")
    actor_id: str | None = Field(default=None, max_length=160)


@contextmanager
def journal_connection():
    with connection() as db:
        db.execute("""CREATE TABLE IF NOT EXISTS trading_journal (
            owner_id TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL,
            created_at TEXT NOT NULL, PRIMARY KEY(owner_id,id)
        )""")
        yield db


@router.get("")
def entries(
    accountId: str,
    symbol: str | None = None,
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    owner: WorkspaceOwner = Depends(workspace_owner),
):
    with journal_connection() as db:
        records = [
            json.loads(row["payload"])
            for row in db.execute(
                "SELECT payload FROM trading_journal WHERE owner_id=? ORDER BY created_at DESC",
                (owner.id,),
            )
        ]
        records = [
            item
            for item in records
            if item["accountId"] == accountId
            and (not symbol or item.get("symbolName") == symbol)
        ]
        return {"entries": records[offset : offset + limit], "total": len(records)}


@router.post("")
def create(body: JournalWrite, owner: WorkspaceOwner = Depends(workspace_owner)):
    if not body.accountId:
        raise HTTPException(422, "Choose a trading account.")
    entry = {
        **body.model_dump(),
        "id": str(uuid4()),
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }
    with journal_connection() as db:
        db.execute(
            "INSERT INTO trading_journal(owner_id,id,payload,created_at) VALUES(?,?,?,?)",
            (
                owner.id,
                entry["id"],
                json.dumps(entry, allow_nan=False),
                entry["createdAt"],
            ),
        )
        return entry


@router.patch("/{entry_id}")
def update(
    entry_id: str, body: JournalWrite, owner: WorkspaceOwner = Depends(workspace_owner)
):
    with journal_connection() as db:
        row = db.execute(
            "SELECT payload FROM trading_journal WHERE owner_id=? AND id=?",
            (owner.id, entry_id),
        ).fetchone()
        if not row:
            raise HTTPException(404, "Journal entry does not exist.")
        entry = {**json.loads(row["payload"]), **body.model_dump(exclude_unset=True)}
        db.execute(
            "UPDATE trading_journal SET payload=? WHERE owner_id=? AND id=?",
            (json.dumps(entry, allow_nan=False), owner.id, entry_id),
        )
        return entry


@router.delete("/{entry_id}")
def delete(entry_id: str, owner: WorkspaceOwner = Depends(workspace_owner)):
    with journal_connection() as db:
        db.execute(
            "DELETE FROM trading_journal WHERE owner_id=? AND id=?",
            (owner.id, entry_id),
        )
        return {"deleted": True}
