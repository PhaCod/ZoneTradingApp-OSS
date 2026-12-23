"""Pairing, listing and using a user's own connectors."""

from __future__ import annotations

import asyncio
import os
from typing import Any

from fastapi import APIRouter, Header, HTTPException, Request, Response, WebSocket
from pydantic import BaseModel, Field

from BE import agent_auth, app_packages, user_access
from BE.live_trading import check_origin
from BE.user_connector import rules, store
from BE.user_connector.hub import ConnectorBusy, ConnectorOffline, NoAnswer, hub

PUBLIC_URL_ENV = "ZONETRADING_PUBLIC_URL"
READ_SECONDS = 25
# Longer than the terminal takes to answer an order.
TRADE_SECONDS = 45

router = APIRouter(prefix="/api/connector", tags=["user-connector"])
socket_router = APIRouter()


def problem(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status, {"code": code, "message": message})


async def _user_id(authorization: str | None) -> str:
    """The signed-in person. Guests and agent tokens never reach a user's terminal."""

    principal = await asyncio.to_thread(
        agent_auth.require_human_principal, authorization
    )
    return principal.user_id


@router.get("")
async def connectors(
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    user_id = await _user_id(authorization)
    rows = await asyncio.to_thread(store.owned, user_id)
    result = []
    for row in rows:
        status = hub.status(row["id"], user_id)
        shown = status or rules.clean_status(None)
        result.append({**row, "online": status is not None, **shown})
    return {
        "programAvailable": app_packages.available()["connector"],
        "connectors": result,
    }


@router.post("/pairing")
async def pairing(
    request: Request, authorization: str | None = Header(default=None)
) -> dict[str, Any]:
    user_id = await _user_id(authorization)
    if len(await asyncio.to_thread(store.owned, user_id)) >= store.MAX_PER_USER:
        raise problem(409, "too_many_connectors", "Remove a connection first.")
    server = os.getenv(PUBLIC_URL_ENV, "").strip() or str(request.base_url)
    code = store.codes.create(user_id)
    return {"code": f"{server.rstrip('/')}/#{code}", "expiresIn": store.CODE_SECONDS}


class ClaimInput(BaseModel):
    code: str = Field(min_length=8, max_length=20)
    name: str = Field(default="MT5", min_length=1, max_length=60)
    # A computer that brings several MT5 accounts, each added with its token.
    computer: bool = False


@router.post("/claim")
def claim(body: ClaimInput) -> dict[str, str]:
    """Called by the program, which has no account: the code proves who paired it."""

    try:
        user_id = store.codes.claim(body.code)
    except store.TooManyClaims as error:
        raise problem(429, "too_many_attempts", "Try again in a minute.") from error
    access = user_access.access_for_user(user_id) if user_id else None
    if access is None or access.locked:
        raise problem(404, "pairing_code_invalid", "This code is wrong or has expired.")
    kind = "pc" if body.computer else "mt5"
    added = store.add(access.user_id, body.name.strip() or "MT5", kind)
    if added is None:
        raise problem(409, "too_many_connectors", "Remove a connection first.")
    return {"id": added[0], "token": added[1]}


def _computer(token: str | None) -> tuple[str, str]:
    """``(computer id, user id)`` of a program that has been signed in."""

    owner = store.by_token(token or "", "pc")
    access = user_access.access_for_user(owner[1]) if owner else None
    if owner is None or access is None or access.locked:
        raise problem(401, "computer_unknown", "Sign in again on this computer.")
    return owner


class AccountInput(BaseModel):
    name: str = Field(default="MT5", min_length=1, max_length=60)


@router.post("/accounts")
def add_account(
    body: AccountInput, x_connector_token: str | None = Header(default=None)
) -> dict[str, str]:
    """One more MT5 account of a signed-in computer, with a token of its own."""

    computer_id, user_id = _computer(x_connector_token)
    added = store.add(user_id, body.name.strip() or "MT5", "mt5", computer_id)
    if added is None:
        raise problem(409, "too_many_connectors", "Remove a connection first.")
    return {"id": added[0], "token": added[1]}


class RemoveInput(BaseModel):
    id: str = Field(min_length=3, max_length=40)


@router.post("/accounts/remove", status_code=204)
async def remove_account(
    body: RemoveInput, x_connector_token: str | None = Header(default=None)
) -> Response:
    """Takes one account away, or with ``all`` this computer and everything on it."""

    computer_id, user_id = await asyncio.to_thread(_computer, x_connector_token)
    mine = await asyncio.to_thread(store.children, computer_id)
    if body.id == "all":
        gone = [*mine, computer_id]
    else:
        gone = [body.id] if body.id in mine else []
    for one in gone:
        await asyncio.to_thread(store.remove, user_id, one)
        await hub.close(one)
    return Response(status_code=204)


@router.delete("/{connector_id}", status_code=204)
async def remove(
    connector_id: str, authorization: str | None = Header(default=None)
) -> Response:
    user_id = await _user_id(authorization)
    if not await asyncio.to_thread(store.remove, user_id, connector_id):
        raise problem(404, "connector_unknown", "This connection does not exist.")
    await hub.close(connector_id)
    return Response(status_code=204)


async def _body(request: Request) -> str:
    body = b""
    async for chunk in request.stream():
        body += chunk
        if len(body) > rules.MAX_REQUEST:
            raise problem(413, "request_too_large", "The request is too large.")
    try:
        return body.decode("utf-8")
    except UnicodeDecodeError as error:
        raise problem(400, "bad_request", "The request is not text.") from error


@router.api_route("/{connector_id}/{path:path}", methods=["GET", "POST"])
async def relay(
    connector_id: str,
    path: str,
    request: Request,
    authorization: str | None = Header(default=None),
) -> Response:
    """The same answers as this server's own routes, from the user's terminal."""

    user_id = await _user_id(authorization)
    if not rules.allowed(request.method, path):
        raise problem(404, "not_relayed", "This cannot be asked of a connection.")
    trading = request.method == "POST"
    if trading:
        check_origin(request.headers.get("origin"))
    message = {
        "method": request.method,
        "path": path,
        "query": rules.clean_query(request.query_params.multi_items()),
        "body": await _body(request) if trading else "",
    }
    timeout = TRADE_SECONDS if trading else READ_SECONDS
    try:
        status, answer = await hub.ask(connector_id, user_id, message, timeout)
    except ConnectorOffline as error:
        raise problem(503, "connector_offline", "Your MT5 is not connected.") from error
    except ConnectorBusy as error:
        raise problem(429, "connector_busy", "Too many requests at once.") from error
    except NoAnswer as error:
        if trading:
            # Never sent again here: the order may have reached the broker.
            raise problem(
                504,
                "trade_result_unknown",
                "No answer from your MT5. Check your positions before trying again.",
            ) from error
        raise problem(504, "connector_timeout", "Your MT5 did not answer.") from error
    return Response(
        answer,
        status,
        media_type="application/json",
        headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"},
    )


@socket_router.websocket(rules.SOCKET)
async def connector_socket(socket: WebSocket) -> None:
    token = socket.headers.get(rules.TOKEN_HEADER, "")
    owner = await asyncio.to_thread(store.by_token, token)
    access = owner and await asyncio.to_thread(user_access.access_for_user, owner[1])
    # Browsers send an origin; the program does not.
    if not access or access.locked or socket.headers.get("origin"):
        await socket.close(code=rules.REMOVED)
        return
    await hub.serve(owner[0], owner[1], socket)
