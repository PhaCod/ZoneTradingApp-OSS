"""Read-only discovery of an account's original templates and saved analyses."""

import json

from fastapi import APIRouter, Depends

from BE.user_sync import _connect, _current_user, _read_doc

router = APIRouter(prefix="/migration", tags=["migration"])


@router.get("/legacy-library")
def legacy_library(user=Depends(_current_user)):
    db = _connect()
    try:
        templates = _read_doc(db, user["id"], "chart-templates") or []
        rows = db.execute(
            "SELECT payload FROM user_documents WHERE user_id=? AND kind='drawing-analysis-meta'",
            (user["id"],),
        ).fetchall()
        analyses = [json.loads(row["payload"]) for row in rows]
        analyses.sort(
            key=lambda item: str(item.get("updatedAt", item.get("createdAt", ""))),
            reverse=True,
        )
        return {"templates": templates, "analyses": analyses}
    finally:
        db.close()
