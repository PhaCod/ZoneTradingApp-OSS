"""Owner-scoped chart-feed to MT5 execution routes.

The browser owns route editing and sends an explicit destination symbol with
each order. Core stores revisions for account sync, imports legacy mappings
once, and continues to enforce source and trade grants at execution time.
"""

from __future__ import annotations

import json
import re
import sqlite3
from typing import Any

from fastapi import HTTPException
from pydantic import BaseModel, Field

from BE import symbol_mapping, user_sync

SOURCE_ID = re.compile(r"^(?:mt5|mt5-[a-z0-9]{1,16})$")
TARGET_ID = re.compile(r"^(?:default|[a-z0-9]{1,16})$")
MAX_ROUTES = 500


class RouteInput(BaseModel):
    sourceId: str = Field(min_length=1, max_length=24)
    targetInstanceId: str = Field(min_length=1, max_length=16)
    rules: dict[str, Any] = Field(default_factory=dict)


class RoutesInput(BaseModel):
    revision: int = Field(ge=0)
    routes: list[RouteInput] = Field(max_length=MAX_ROUTES)


def _migration(connection: sqlite3.Connection, user_id: str) -> dict[str, Any]:
    existing = user_sync._read_doc(connection, user_id, "trade-routes")
    if isinstance(existing, dict):
        return existing

    routes = []
    table = connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='symbol_mappings'"
    ).fetchone()
    if table is not None:
        rows = connection.execute(
            """SELECT instance_id, payload FROM symbol_mappings
            WHERE scope=? ORDER BY instance_id""",
            (f"user:{user_id}",),
        ).fetchall()
        for row in rows:
            try:
                rules = symbol_mapping.normalize_rules(json.loads(row["payload"]))
            except (json.JSONDecodeError, HTTPException):
                continue
            routes.append(
                {
                    "sourceId": "*",
                    "targetInstanceId": row["instance_id"],
                    "rules": rules,
                }
            )

    migrated = {"revision": 1 if routes else 0, "routes": routes}
    user_sync._write_doc(connection, user_id, "trade-routes", "", migrated)
    return migrated


def _normalise(routes: list[RouteInput]) -> list[dict[str, Any]]:
    result = []
    seen: set[tuple[str, str]] = set()
    for route in routes:
        source_id = route.sourceId.strip().lower()
        target_id = route.targetInstanceId.strip().lower()
        if source_id != "*" and not SOURCE_ID.fullmatch(source_id):
            raise HTTPException(422, "Invalid market source in trade route.")
        if not TARGET_ID.fullmatch(target_id):
            raise HTTPException(422, "Invalid trading account in trade route.")
        key = (source_id, target_id)
        if key in seen:
            raise HTTPException(422, "Duplicate chart-to-account route.")
        seen.add(key)
        result.append(
            {
                "sourceId": source_id,
                "targetInstanceId": target_id,
                "rules": symbol_mapping.normalize_rules(route.rules),
            }
        )
    return result


def get_routes(user_id: str) -> dict[str, Any]:
    connection = user_sync._connect()
    try:
        connection.execute("BEGIN IMMEDIATE")
        result = _migration(connection, user_id)
        connection.commit()
        return result
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def save_routes(user_id: str, body: RoutesInput) -> dict[str, Any]:
    routes = _normalise(body.routes)
    connection = user_sync._connect()
    try:
        connection.execute("BEGIN IMMEDIATE")
        current = _migration(connection, user_id)
        if body.revision != current["revision"]:
            raise HTTPException(
                409,
                {
                    "code": "route_revision_conflict",
                    "message": "Trade routes changed elsewhere. Reload before saving.",
                    "revision": current["revision"],
                },
            )
        updated = {"revision": current["revision"] + 1, "routes": routes}
        user_sync._write_doc(connection, user_id, "trade-routes", "", updated)
        connection.commit()
        return updated
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


__all__ = ["RoutesInput", "get_routes", "save_routes"]
