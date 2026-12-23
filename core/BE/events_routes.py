"""REST endpoints for Macro, News & Economic Calendar Event Hub (Issue #50)."""

from __future__ import annotations

import os
import threading
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query

from BE import access_control, agent_auth
from zonetrading_sdk.events_feed import (
    EventFeedStore,
    extract_symbol_tokens,
    normalize_event_impact,
    normalize_event_kind,
)

router = APIRouter(prefix="/api/events", tags=["events"])

_STORES_LOCK = threading.Lock()
_STORES: dict[str, EventFeedStore] = {}


def _default_events_db_path() -> Path:
    explicit = os.getenv("ZONETRADING_EVENTS_DB")
    if explicit:
        return Path(explicit)
    users_db = os.getenv("OPENCHARTS_USERS_DB")
    if users_db:
        return Path(users_db).with_name("events_feed.sqlite3")
    return Path(__file__).resolve().with_name("events_feed.sqlite3")


def get_event_feed_store() -> EventFeedStore:
    """FastAPI dependency returning the process/DB-scoped ``EventFeedStore``."""
    path = _default_events_db_path()
    key = str(path.resolve())
    with _STORES_LOCK:
        store = _STORES.get(key)
        if store is None:
            store = EventFeedStore(path)
            _STORES[key] = store
        return store


def reset_event_feed_stores() -> None:
    """Close and clear cached ``EventFeedStore`` instances (for test cleanup)."""
    with _STORES_LOCK:
        for store in _STORES.values():
            try:
                store.close()
            except Exception:
                pass
        _STORES.clear()


@router.get("/calendar")
def get_events_calendar(
    fromSec: int | None = Query(default=None),
    toSec: int | None = Query(default=None),
    impact: str | None = Query(default=None),
    kind: str | None = Query(default=None),
    symbol: str | None = Query(default=None),
    currency: str | None = Query(default=None),
    limit: int = Query(default=200, ge=1, le=1000),
    principal: access_control.Principal = Depends(access_control.market_principal),
    store: EventFeedStore = Depends(get_event_feed_store),
) -> dict[str, Any]:
    """Query stored macro, corporate, and news calendar events."""
    if principal.is_agent:
        agent_auth.require_agent_scope(principal, "read:market", allow_human=True)

    if fromSec is not None and toSec is not None and fromSec > toSec:
        raise HTTPException(
            400,
            {"code": "invalid_range", "message": "fromSec must be <= toSec."},
        )

    norm_impact: str | None = None
    if impact is not None and impact.strip() and impact.strip().lower() != "all":
        try:
            norm_impact = normalize_event_impact(impact)
        except ValueError as exc:
            raise HTTPException(
                422,
                {"code": "invalid_impact", "message": str(exc)},
            ) from exc

    norm_kind: str | None = None
    if kind is not None and kind.strip() and kind.strip().lower() != "all":
        try:
            norm_kind = normalize_event_kind(kind)
        except ValueError as exc:
            raise HTTPException(
                422,
                {"code": "invalid_kind", "message": str(exc)},
            ) from exc

    ccy_filter: str | list[str] | None = None
    sym_tokens = extract_symbol_tokens(symbol) if symbol and symbol.strip() else ()
    ccy_clean = currency.strip().upper() if currency and currency.strip() else ""

    if sym_tokens and ccy_clean:
        if ccy_clean not in sym_tokens:
            return {
                "fromSec": fromSec,
                "toSec": toSec,
                "impact": norm_impact or impact,
                "kind": norm_kind or kind,
                "symbol": symbol,
                "currency": currency,
                "count": 0,
                "events": [],
            }
        ccy_filter = ccy_clean
    elif sym_tokens:
        ccy_filter = list(sym_tokens)
    elif ccy_clean:
        ccy_filter = ccy_clean

    events = store.query(
        from_sec=fromSec,
        to_sec=toSec,
        impact=norm_impact,
        kind=norm_kind,
        currency_or_symbol=ccy_filter,
        limit=limit,
    )

    return {
        "fromSec": fromSec,
        "toSec": toSec,
        "impact": norm_impact or impact,
        "kind": norm_kind or kind,
        "symbol": symbol,
        "currency": currency,
        "count": len(events),
        "events": [ev.payload() for ev in events],
    }
