"""HTTP API for MT5 indicators (accounts with live MT5 access only).

``POST /subscriptions`` starts (or joins) one indicator run; ``GET
/subscriptions/{id}?since=<seq>`` waits briefly for a newer snapshot and
returns only what changed. The wait stays below the 15-second dev proxy limit.
"""

from __future__ import annotations

import asyncio
import time
from typing import Any

from fastapi import APIRouter, Header, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

from . import bridge, library

WAIT_SECONDS = 10.0
# The bridge writes within ~5 ms of a change; files are checked every 10 ms.
POLL_SECONDS = 0.01
ALIVE_SECONDS = 1.0


class SubscribeBody(BaseModel):
    library: str = Field(min_length=16, max_length=16)
    symbol: str = Field(min_length=1, max_length=120)
    minutes: int
    inputs: dict[str, Any] = Field(default_factory=dict)
    bars: int = 1500
    restart: bool = False


def _signed_in(authorization: str | None) -> dict[str, Any]:
    from BE.user_sync import _current_user

    if not authorization:
        raise HTTPException(401, {"code": "sign_in"})
    return _current_user(authorization)


def _user(authorization: str | None) -> dict[str, Any]:
    """The account, which needs the per-account MT5 indicator grant."""

    from BE.user_access import mt5_indicators_allowed

    user = _signed_in(authorization)
    if not mt5_indicators_allowed(user["email"]):
        raise HTTPException(403, {"code": "mt5_indicators_denied"})
    return user


def _library_error(error: library.LibraryError) -> HTTPException:
    status = 404 if error.code == "unknown_indicator" else 400
    return HTTPException(status, {"code": error.code})


def _bridge_error(error: bridge.BridgeError) -> HTTPException:
    return HTTPException(error.status, {"code": error.code, "message": str(error)})


def _handle_for(symbol: str, authorization: str | None):
    """The MT5 instance serving ``symbol`` (``mt5-<id>:NAME`` or the default)."""

    from BE.access_control import principal_for, symbol_instance
    from BE.managed_market import selected_handle
    from BE.mt5_instances import get_handle

    instance_id = symbol_instance(symbol)
    handle = get_handle(instance_id) if instance_id else selected_handle()
    if handle is None:
        raise HTTPException(409, {"code": "mt5_source_required"})
    if not principal_for(authorization).may_read_instance(handle.id):
        raise HTTPException(403, {"code": "data_source_denied"})
    name = symbol.split(":", 1)[1] if instance_id else symbol
    try:
        resolved = handle.call("resolve", {"symbol": name}, timeout=15)
    except Exception as error:  # MarketDataError and transport failures
        raise HTTPException(503, {"code": "terminal_unavailable"}) from error
    return handle, str(resolved or name)


def _validate_inputs(inputs: dict[str, Any]) -> dict[str, Any]:
    if len(inputs) > 500:
        raise HTTPException(400, {"code": "inputs"})
    clean: dict[str, Any] = {}
    for key, value in inputs.items():
        if not isinstance(key, str) or not key or len(key) > 200 or "\n" in key:
            raise HTTPException(400, {"code": "inputs"})
        if not isinstance(value, (str, int, float, bool)):
            raise HTTPException(400, {"code": "inputs"})
        clean[key] = value
    return clean


def build_router() -> APIRouter:
    router = APIRouter(prefix="/api/mt5-indicators")

    @router.get("/access")
    def access(authorization: str | None = Header(default=None)):
        from BE.user_access import mt5_indicators_allowed

        user = _signed_in(authorization)
        return {"allowed": mt5_indicators_allowed(user["email"])}

    @router.get("/library")
    def list_library(authorization: str | None = Header(default=None)):
        user = _user(authorization)
        return {"items": library.items(user["email"])}

    @router.post("/library")
    async def upload(
        request: Request,
        name: str = Query(min_length=1, max_length=260),
        authorization: str | None = Header(default=None),
    ):
        user = _user(authorization)
        size = int(request.headers.get("content-length") or 0)
        if size > library.MAX_BYTES:
            raise HTTPException(413, {"code": "file_size"})
        data = await request.body()
        try:
            item = await run_in_threadpool(library.add, user["email"], name, data)
        except library.LibraryError as error:
            raise _library_error(error) from error
        return {"item": item}

    @router.delete("/library/{item_id}")
    def remove(item_id: str, authorization: str | None = Header(default=None)):
        user = _user(authorization)
        try:
            library.remove(user["email"], item_id)
        except library.LibraryError as error:
            raise _library_error(error) from error
        return {"ok": True}

    @router.get("/library/{item_id}/inputs")
    def inputs(item_id: str, authorization: str | None = Header(default=None)):
        from .templates import TemplateError, parse_template

        user = _user(authorization)
        try:
            library.owned(user["email"], item_id)
        except library.LibraryError as error:
            raise _library_error(error) from error
        text = library.default_template(item_id)
        if text is None:
            return {"discovered": False, "inputs": []}
        try:
            parsed = parse_template(text, f"Indicators\\ZoneTrading\\{item_id}.ex5")
        except TemplateError:
            return {"discovered": False, "inputs": []}
        return {"discovered": True, **parsed.to_json()}

    @router.post("/subscriptions")
    def subscribe(
        body: SubscribeBody, authorization: str | None = Header(default=None)
    ):
        user = _user(authorization)
        try:
            library.owned(user["email"], body.library)
        except library.LibraryError as error:
            raise _library_error(error) from error
        handle, symbol = _handle_for(body.symbol, authorization)
        host = bridge.host_for(handle)
        bridge.expire_all()
        try:
            sub = host.subscribe(
                user["email"],
                body.library,
                symbol,
                body.minutes,
                _validate_inputs(body.inputs),
                body.bars,
                body.restart,
            )
        except bridge.BridgeError as error:
            raise _bridge_error(error) from error
        except OSError as error:
            raise HTTPException(503, {"code": "bridge_files"}) from error
        return {"id": sub.id, "state": sub.state}

    @router.get("/subscriptions/{sub_id}")
    async def read(
        sub_id: str,
        since: int = Query(default=0, ge=0),
        authorization: str | None = Header(default=None),
    ):
        user = await run_in_threadpool(_user, authorization)
        found = bridge.find(sub_id)
        if found is None or user["email"] not in found[1].readers:
            raise HTTPException(404, {"code": "unknown_subscription"})
        host, sub = found
        deadline = time.monotonic() + WAIT_SECONDS
        alive_at = 0.0
        while True:
            # A stat per file is cheap enough for the event loop; reading and
            # parsing a changed snapshot runs in the thread pool.
            if host.pending(sub):
                await run_in_threadpool(host.refresh, sub)
            latest = sub.history[-1].seq if sub.history else 0
            ready = sub.template is not None and not sub.waiting_default
            if (ready and latest > since) or sub.state == "error":
                break
            now = time.monotonic()
            if now >= deadline:
                break
            if now >= alive_at:
                alive_at = now + ALIVE_SECONDS
                if not host.alive():
                    return {"id": sub.id, "state": "stopped", "seq": since}
            await asyncio.sleep(POLL_SECONDS)
        return host.payload(sub, since)

    @router.delete("/subscriptions/{sub_id}")
    def unsubscribe(sub_id: str, authorization: str | None = Header(default=None)):
        user = _user(authorization)
        found = bridge.find(sub_id)
        if found is not None:
            found[0].unsubscribe(sub_id, user["email"])
        return {"ok": True}

    return router
