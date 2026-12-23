"""Server-side enforcement of the access policy (registration, guests, users).

Installed on ``BE.app`` by :func:`install_access_control`:

- an ASGI middleware that refuses web signup when registration is disabled, refuses
  login for locked accounts, rejects bearer tokens of locked users or tokens issued
  before a session revocation, refuses guests when guest access is off, and on the
  market websocket drops subscriptions to MT5 instance symbols the caller may not
  read (and closes sockets whose account becomes locked);
- the public ``GET /api/auth/config`` and ``GET /api/auth/access`` routes.

Route-level checks (``require_trade_target``, ``require_data_source``,
``visible_instance_ids``) are used by ``BE.trading_sessions``, ``BE.mt5_instances``
and ``BE.market_data.routes``. Nothing here administers users: that is the
in-process ``BE.user_access`` service used by the desktop launcher.
"""

from __future__ import annotations

import asyncio
import base64
import hmac
import json
import re
import time
from dataclasses import dataclass
from typing import Any, Awaitable, Callable
from urllib.parse import parse_qs

from fastapi import APIRouter, FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse

from BE import agent_auth, runtime_config, user_access, user_sync

INSTANCE_PROVIDER = re.compile(r"^mt5-([a-z0-9]{1,16})$")
MARKET_SOCKETS = frozenset({"/ws/market", "/ws/mt5"})
ACCOUNT_SOCKET = "/ws/mt5/account"
CONNECTOR_SOCKET = "/ws/connector"
RECHECK_SECONDS = 2.0

# Stable error codes (``{"detail": {"code", "message"}}``) for the frontend.
REGISTRATION_DISABLED = "registration_disabled"
ACCOUNT_LOCKED = "account_locked"
SESSION_REVOKED = "session_revoked"
SESSION_INVALID = "session_invalid"
GUEST_ACCESS_DISABLED = "guest_access_disabled"
INSTANCE_NOT_GRANTED = "instance_not_granted"
DATA_SOURCE_NOT_GRANTED = "data_source_not_granted"
# What guests without MT5 data open first: a free Binance USD-M perpetual.
FREE_DEFAULT_SYMBOL = "binance-futures:XAUUSDT"
WS_UNAUTHORIZED = 4401
WS_FORBIDDEN = 4403

MESSAGES = {
    REGISTRATION_DISABLED: "Sign-up is disabled. Ask the server operator for an account.",
    ACCOUNT_LOCKED: "This account is locked.",
    SESSION_REVOKED: "Your session ended. Sign in again.",
    SESSION_INVALID: "Invalid or expired session.",
    GUEST_ACCESS_DISABLED: "Sign in to use this server.",
    INSTANCE_NOT_GRANTED: "This trading account is not assigned to you.",
    DATA_SOURCE_NOT_GRANTED: "This market data source is not assigned to you.",
}

# Reachable without a session when guest access is off.
PUBLIC_ROUTES = frozenset(
    {
        ("POST", "/api/auth/login"),
        ("POST", "/api/auth/register"),
        ("POST", "/api/auth/refresh"),
        ("POST", "/api/auth/logout"),
        ("GET", "/api/auth/config"),
        ("GET", "/api/application/design"),
        # A user's MT5 program has no session; it proves itself with a pairing code.
        ("POST", "/api/connector/claim"),
        ("POST", "/api/connector/accounts"),
        ("POST", "/api/connector/accounts/remove"),
        # The apps of this host carry no data; signing in happens inside them.
        ("GET", "/api/apps"),
        ("GET", "/api/apps/windows"),
        ("GET", "/api/apps/android"),
        ("GET", "/api/apps/connector"),
    }
)


def error_detail(code: str, **extra: Any) -> dict[str, Any]:
    return {"code": code, "message": MESSAGES[code], **extra}


def http_error(status: int, code: str, **extra: Any) -> HTTPException:
    return HTTPException(status, error_detail(code, **extra))


def instance_of(source: str | None) -> str | None:
    """``mt5-<id>`` provider id -> instance id; other sources -> None."""

    match = INSTANCE_PROVIDER.match((source or "").strip().lower())
    return match.group(1) if match else None


def symbol_instance(symbol: Any) -> str | None:
    if not isinstance(symbol, str) or ":" not in symbol:
        return None
    return instance_of(symbol.split(":", 1)[0])


# --- Principals -------------------------------------------------------------


@dataclass(frozen=True)
class Principal:
    access: user_access.UserAccess | None  # None for guests
    guest_data_source: str = user_access.DEFAULT_TERMINAL
    agent_token_id: str | None = None
    agent_scopes: frozenset[str] = frozenset()
    agent_token_name: str | None = None
    agent_token_expires_at: str | None = None

    @property
    def authenticated(self) -> bool:
        return self.access is not None

    @property
    def is_agent(self) -> bool:
        return self.agent_token_id is not None

    @property
    def user_id(self) -> str | None:
        return self.access.user_id if self.access else None

    def has_scope(self, scope: str) -> bool:
        if not self.authenticated:
            return False
        if not self.is_agent:
            return True
        return scope in self.agent_scopes

    @property
    def mt5_allowed(self) -> bool:
        """Guests configured with ``none`` read no MT5 terminal at all."""

        return self.access is not None or self.guest_data_source != user_access.GUEST_NO_MT5

    @property
    def data_source(self) -> str:
        return self.access.data_source if self.access else self.guest_data_source

    @property
    def data_sources(self) -> tuple[str, ...]:
        """Every granted data source; the default for new charts comes first."""

        if self.access:
            return self.access.sources
        return (self.guest_data_source,) if self.mt5_allowed else ()

    @property
    def trade_targets(self) -> tuple[str, ...]:
        return self.access.trade_instances if self.access else ()

    def may_read_instance(self, instance_id: str) -> bool:
        if not self.mt5_allowed:
            return False
        if "default" in self.data_sources:
            from BE.managed_market import selected_handle

            selected = selected_handle()
            if selected is not None and selected.id == instance_id:
                return True
        if self.access is None:
            return instance_id == self.guest_data_source
        return instance_id in self.access.instance_grants

    def may_trade(self, target: str) -> bool:
        return self.access is not None and self.access.may_trade(target)

    def payload(self) -> dict[str, Any]:
        source = self.data_source

        def provider(item: str) -> str:
            return "mt5" if item == "default" else f"mt5-{item}"

        return {
            "authenticated": self.authenticated,
            "displayName": self.access.display_name if self.access else None,
            "liveTrading": bool(self.access and self.access.live_allowed),
            "tradeInstances": list(self.trade_targets),
            "dataSource": source,
            "dataProviderId": provider(source) if self.mt5_allowed else None,
            "dataSources": list(self.data_sources),
            "dataProviderIds": [provider(item) for item in self.data_sources],
            "mt5Data": self.mt5_allowed,
            "defaultSymbol": None if self.mt5_allowed else FREE_DEFAULT_SYMBOL,
        }


def guest_principal() -> Principal:
    return Principal(None, runtime_config.access_policy().guest_data_source)


def _jwt_revocation_denial(token: str, access: user_access.UserAccess) -> str | None:
    if not access.sessions_revoked_after:
        return None
    claims = _token_claims(token)
    if not claims:
        return None
    try:
        issued = int(claims["exp"]) - user_sync.ACCESS_TTL
    except (KeyError, TypeError, ValueError):
        return None
    return SESSION_REVOKED if issued <= access.sessions_revoked_after else None


def principal_for(authorization: str | None, *, allow_invalid: bool = False):
    """Verified principal; no/invalid token -> guest (only if guests are allowed).

    Agent PATs (``Bearer zt_pat_...``) are ALWAYS strictly verified and never
    fall back to guest access, even when ``allow_invalid=True``.
    """

    if authorization:
        if authorization.startswith("TicketUser "):
            uid = authorization[len("TicketUser ") :].strip()
            access = user_access.access_for_user(uid)
            if access is None:
                raise http_error(401, SESSION_REVOKED)
            if access.locked:
                raise http_error(401, ACCOUNT_LOCKED)
            return Principal(access)
        if agent_auth.is_agent_bearer(authorization):
            token_info = agent_auth.authenticate_agent_token(authorization)
            access = user_access.access_for_user(token_info.owner_id)
            if access is None:
                raise http_error(401, SESSION_REVOKED)
            if access.locked:
                raise http_error(401, ACCOUNT_LOCKED)
            return Principal(
                access,
                agent_token_id=token_info.token_id,
                agent_scopes=token_info.scopes,
                agent_token_name=token_info.name,
                agent_token_expires_at=token_info.expires_at,
            )
        try:
            user = user_sync._current_user(authorization)
        except HTTPException:
            if not allow_invalid:
                raise
        else:
            access = user_access.access_for_user(user["id"])
            if access is None:
                raise http_error(401, SESSION_REVOKED)
            if access.locked:
                raise http_error(401, ACCOUNT_LOCKED)
            raw = authorization[7:] if authorization.startswith("Bearer ") else authorization
            denial = _jwt_revocation_denial(raw, access)
            if denial:
                raise http_error(401, denial)
            return Principal(access)
    if not runtime_config.access_policy().guest_access:
        raise http_error(401, GUEST_ACCESS_DISABLED)
    return guest_principal()


def market_principal(authorization: str | None = Header(default=None)) -> Principal:
    """Market data never failed on stale tokens; keep that, but never above guest."""

    return principal_for(authorization, allow_invalid=True)


def require_trade_target(authorization: str | None, target: str) -> Principal:
    principal = principal_for(authorization)
    if not principal.may_trade(target):
        raise http_error(403, INSTANCE_NOT_GRANTED, instanceId=target)
    return principal


def source_allowed(principal: Principal, source: str | None) -> bool:
    if source == "mt5" and not principal.mt5_allowed:
        return False
    instance = instance_of(source)
    return instance is None or principal.may_read_instance(instance)


def require_data_source(principal: Principal, source: str | None) -> None:
    if not source_allowed(principal, source):
        raise http_error(403, DATA_SOURCE_NOT_GRANTED, source=source)


def visible_instance_ids(principal: Principal) -> frozenset[str]:
    ids = set(principal.trade_targets)
    ids.update(principal.data_sources)
    ids.discard(user_access.DEFAULT_TERMINAL)
    if user_access.DEFAULT_TERMINAL in principal.data_sources:
        from BE.managed_market import selected_handle

        selected = selected_handle()
        if selected is not None:
            ids.add(selected.id)
    return frozenset(ids)


# --- Token status (deny-only, no signature needed) ----------------------------


def _token_claims(token: str) -> dict[str, Any] | None:
    try:
        payload = token.split(".")[1]
        claims = json.loads(
            base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4))
        )
    except (IndexError, ValueError, TypeError):
        return None
    return claims if isinstance(claims, dict) else None


def token_denial(token: str) -> str | None:
    """``account_locked``/``session_revoked`` for a token's subject, else None."""

    claims = _token_claims(token)
    if not claims or not isinstance(claims.get("sub"), str):
        return None
    access = user_access.access_for_user(claims["sub"])
    if access is None:
        return None
    if access.locked:
        return ACCOUNT_LOCKED
    try:
        issued = int(claims["exp"]) - user_sync.ACCESS_TTL
    except (KeyError, TypeError, ValueError):
        return None
    # JWTs carry whole seconds only: a token from the revocation second is refused.
    revoked = access.sessions_revoked_after
    return SESSION_REVOKED if revoked and issued <= revoked else None


def _verified_denial(authorization: str) -> str | None:
    """Full verification, used when guests are off (no guest fallback exists)."""

    try:
        principal_for(authorization)
    except HTTPException as error:
        detail = error.detail
        return detail.get("code") if isinstance(detail, dict) else SESSION_INVALID
    return None


def locked_login(email: Any, password: Any) -> bool:
    """True only for a locked account with the correct password (no enumeration)."""

    if not isinstance(email, str) or not isinstance(password, str):
        return False
    access = user_access.access_for_email(email.strip().lower())
    if access is None or not access.locked:
        return False
    db = user_sync._connect()
    try:
        row = db.execute(
            "SELECT password_hash, password_salt FROM users WHERE id=?",
            (access.user_id,),
        ).fetchone()
    finally:
        db.close()
    if row is None:
        return False
    candidate = user_access.hash_password(password, bytes(row["password_salt"]))
    return hmac.compare_digest(candidate, bytes(row["password_hash"]))


# --- Middleware -------------------------------------------------------------

Receive = Callable[[], Awaitable[dict[str, Any]]]
Send = Callable[[dict[str, Any]], Awaitable[None]]


def _headers(scope: dict[str, Any]) -> dict[str, str]:
    return {
        key.decode("latin-1").lower(): value.decode("latin-1")
        for key, value in scope.get("headers", [])
    }


def _cookie_value(headers: dict[str, str], name: str) -> str:
    raw = headers.get("cookie", "")
    if not raw:
        return ""
    for part in raw.split(";"):
        k, sep, v = part.strip().partition("=")
        if sep and k.strip() == name:
            return v.strip()
    return ""


def _bearer(scope: dict[str, Any]) -> str | None:
    headers = _headers(scope)
    value = headers.get("authorization", "")
    if value.startswith("Bearer "):
        return value
    cookie_token = _cookie_value(headers, user_sync.ACCESS_COOKIE_NAME)
    if cookie_token:
        return f"Bearer {cookie_token}"
    if scope["type"] == "websocket":
        query = parse_qs(scope.get("query_string", b"").decode("latin-1"))
        # Issue #8: Prefer short-lived one-time WS ticket (15s TTL) over ?access_token=
        ticket = (query.get("ticket") or [""])[0]
        if ticket:
            uid = user_sync.consume_ws_ticket(ticket)
            if uid:
                return f"TicketUser {uid}"
            return "Bearer invalid-ws-ticket"
        token = (query.get("access_token") or [""])[0]
        if token:
            return f"Bearer {token}"
    return None


def _filter_subscription(text: str, principal: Principal) -> str:
    try:
        message = json.loads(text)
    except ValueError:
        return text
    if not isinstance(message, dict):
        return text

    def allowed(symbol: Any) -> bool:
        instance = symbol_instance(symbol)
        if isinstance(symbol, str) and ":" not in symbol and not principal.mt5_allowed:
            return False
        if instance is None and isinstance(symbol, str) and ":" not in symbol:
            from BE.managed_market import managed_mode, selected_handle

            if managed_mode():
                selected = selected_handle()
                return "default" in principal.data_sources or bool(
                    selected and principal.may_read_instance(selected.id)
                )
        return instance is None or principal.may_read_instance(instance)

    changed = False
    for key in ("chartSymbols", "watchlistSymbols", "symbols"):
        value = message.get(key)
        if isinstance(value, list):
            kept = [item for item in value if allowed(item)]
            changed = changed or len(kept) != len(value)
            message[key] = kept
    if "chartSymbol" in message and not allowed(message["chartSymbol"]):
        message["chartSymbol"] = None
        changed = True
    return json.dumps(message) if changed else text


class AccessControlMiddleware:
    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            await self._http(scope, receive, send)
        elif scope["type"] == "websocket":
            await self._websocket(scope, receive, send)
        else:
            await self.app(scope, receive, send)

    async def _http(self, scope, receive: Receive, send: Send) -> None:
        path, method = scope.get("path", ""), scope.get("method", "GET")
        if not path.startswith("/api/") or method == "OPTIONS":
            return await self.app(scope, receive, send)
        policy = await asyncio.to_thread(runtime_config.access_policy)
        if (
            method == "POST"
            and path == "/api/auth/register"
            and policy.registration == "disabled"
        ):
            return await _json(scope, send, 403, REGISTRATION_DISABLED)
        if method == "POST" and path == "/api/auth/login":
            body = await _read_body(receive)
            try:
                values = json.loads(body or b"{}")
            except ValueError:
                values = {}
            if isinstance(values, dict) and await asyncio.to_thread(
                locked_login, values.get("email"), values.get("password")
            ):
                return await _json(scope, send, 403, ACCOUNT_LOCKED)
            return await self.app(scope, _replay(body, receive), send)
        if (method, path) in PUBLIC_ROUTES:
            # Refresh/logout must work with an expired or revoked access token.
            return await self.app(scope, receive, send)
        authorization = _bearer(scope)
        if authorization:
            if agent_auth.is_agent_bearer(authorization):
                try:
                    await asyncio.to_thread(
                        agent_auth.authenticate_agent_token,
                        authorization,
                        touch_last_used=not path.startswith(("/api/market/", "/api/mt5/")),
                    )
                except HTTPException as error:
                    response = JSONResponse(
                        {"detail": error.detail}, status_code=error.status_code
                    )
                    return await response(scope, receive, send)
            else:
                check = token_denial if policy.guest_access else None
                denial = await asyncio.to_thread(
                    (lambda: check(authorization[7:]))
                    if check
                    else (lambda: _verified_denial(authorization))
                )
                if denial:
                    return await _json(scope, send, 401, denial)
        elif not policy.guest_access and (method, path) not in PUBLIC_ROUTES:
            return await _json(scope, send, 401, GUEST_ACCESS_DISABLED)
        from BE.managed_market import principal_context

        if path.startswith(("/api/market/", "/api/mt5/")):
            try:
                principal = await asyncio.to_thread(
                    principal_for, authorization, allow_invalid=True
                )
                if principal.is_agent and not principal.has_scope("read:market"):
                    raise agent_auth.agent_http_error(
                        403,
                        agent_auth.AGENT_SCOPE_REQUIRED,
                        requiredScope="read:market",
                        grantedScopes=sorted(principal.agent_scopes),
                    )
            except HTTPException as error:
                response = JSONResponse(
                    {"detail": error.detail}, status_code=error.status_code
                )
                return await response(scope, receive, send)
            token = principal_context.set(principal)
            try:
                await self.app(scope, receive, send)
            finally:
                principal_context.reset(token)
        else:
            await self.app(scope, receive, send)

    async def _websocket(self, scope, receive: Receive, send: Send) -> None:
        path = scope.get("path", "")
        if path == CONNECTOR_SOCKET:
            # No browser session: it checks its own token (BE/user_connector).
            return await self.app(scope, receive, send)
        authorization = _bearer(scope)
        try:
            principal = await asyncio.to_thread(principal_for, authorization)
        except HTTPException:
            return await _reject(receive, send, WS_UNAUTHORIZED)
        if (
            path in MARKET_SOCKETS
            and principal.is_agent
            and not principal.has_scope("read:market")
        ):
            return await _reject(receive, send, WS_FORBIDDEN)
        if path == ACCOUNT_SOCKET and principal.authenticated:
            if not principal.may_trade(user_access.DEFAULT_TERMINAL):
                return await _reject(receive, send, WS_FORBIDDEN)
            if principal.is_agent and not principal.has_scope("read:portfolio"):
                return await _reject(receive, send, WS_FORBIDDEN)
        state = {"principal": principal, "checked": time.monotonic(), "closed": False}

        async def refresh() -> bool:
            """Re-evaluate the caller; False once access is gone."""

            if time.monotonic() - state["checked"] < RECHECK_SECONDS:
                return True
            state["checked"] = time.monotonic()
            try:
                current = await asyncio.to_thread(principal_for, authorization)
            except HTTPException:
                return False
            if (
                path in MARKET_SOCKETS
                and current.is_agent
                and not current.has_scope("read:market")
            ):
                return False
            if path == ACCOUNT_SOCKET and current.authenticated:
                if not current.may_trade(user_access.DEFAULT_TERMINAL):
                    return False
                if current.is_agent and not current.has_scope("read:portfolio"):
                    return False
            state["principal"] = current
            return True

        async def guarded_send(message: dict[str, Any]) -> None:
            if state["closed"]:
                return
            if message["type"] == "websocket.send" and not await refresh():
                state["closed"] = True
                await send({"type": "websocket.close", "code": WS_UNAUTHORIZED})
                return
            if path in MARKET_SOCKETS and message.get("text"):
                try:
                    payload = json.loads(message["text"])
                except ValueError:
                    payload = {}
                symbol = payload.get("symbol") if isinstance(payload, dict) else None
                from BE.managed_market import managed_mode, selected_handle

                if managed_mode() and isinstance(symbol, str) and ":" not in symbol:
                    selected = selected_handle()
                    if selected is not None and not state[
                        "principal"
                    ].may_read_instance(selected.id):
                        state["closed"] = True
                        await send({"type": "websocket.close", "code": WS_FORBIDDEN})
                        return
            await send(message)

        async def filtered_receive() -> dict[str, Any]:
            if state["closed"]:
                return {"type": "websocket.disconnect", "code": WS_UNAUTHORIZED}
            message = await receive()
            if (
                path in MARKET_SOCKETS
                and message.get("type") == "websocket.receive"
                and message.get("text")
            ):
                state["checked"] = 0.0
                if not await refresh():
                    state["closed"] = True
                    await send({"type": "websocket.close", "code": WS_UNAUTHORIZED})
                    return {"type": "websocket.disconnect", "code": WS_UNAUTHORIZED}
                message = {
                    **message,
                    "text": _filter_subscription(message["text"], state["principal"]),
                }
            return message

        await self.app(scope, filtered_receive, guarded_send)


async def _read_body(receive: Receive) -> bytes:
    chunks: list[bytes] = []
    while True:
        message = await receive()
        if message["type"] != "http.request":
            break
        chunks.append(message.get("body", b""))
        if not message.get("more_body"):
            break
    return b"".join(chunks)


def _replay(body: bytes, receive: Receive) -> Receive:
    sent = False

    async def replay() -> dict[str, Any]:
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": body, "more_body": False}
        return await receive()

    return replay


async def _json(scope, send: Send, status: int, code: str) -> None:
    response = JSONResponse({"detail": error_detail(code)}, status_code=status)
    await response(scope, _never_receive, send)


async def _never_receive() -> dict[str, Any]:  # pragma: no cover - unused by JSON
    return {"type": "http.disconnect"}


async def _reject(receive: Receive, send: Send, code: int) -> None:
    message = await receive()
    if message.get("type") == "websocket.connect":
        await send({"type": "websocket.close", "code": code})


# --- Public routes ------------------------------------------------------------

router = APIRouter(prefix="/api/auth", tags=["auth"])


@router.get("/config")
def access_config() -> dict[str, Any]:
    policy = runtime_config.access_policy()
    return {
        "registration": policy.registration,
        "registrationEnabled": policy.registration == "enabled",
        "guestAccess": policy.guest_access,
        "passwordMinLength": user_access.PASSWORD_MIN_LENGTH,
    }


@router.get("/access")
def current_access(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    return principal_for(authorization).payload()


def install_access_control(app: FastAPI) -> None:
    app.include_router(router)
    app.add_middleware(AccessControlMiddleware)
