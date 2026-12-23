"""Scoped Personal Access Tokens (PATs) and scope enforcement for AI agents.

Token format (Contract Section 1.2):
    ``Authorization: Bearer zt_pat_<tokenId>_<secret>``

- ``<tokenId>`` is a 12-character hex identifier indexed in SQLite.
- ``<secret>`` is a 32-byte CSPRNG URL-safe secret; only ``SHA-256(secret)`` is
  persisted in SQLite (``agent_tokens.secret_hash``). The full plaintext token
  is returned once upon creation and never retrievable again.
- Revocation (``revoked_at``) and expiration (``expires_at``) are enforced
  immediately on every HTTP and WebSocket request.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable, Iterator, Sequence

from fastapi import HTTPException

from BE import user_access
from BE.workspace_storage import connection

TOKEN_PREFIX = "zt_pat_"
TOKEN_ID_BYTES = 6  # 12 hex characters
TOKEN_SECRET_BYTES = 32
DEFAULT_EXPIRES_IN_DAYS = 30
MIN_EXPIRES_IN_DAYS = 1
MAX_EXPIRES_IN_DAYS = 90
MAX_TOKEN_NAME_LENGTH = 80

# Exact 7 scopes from Contract Section 1.1.
AGENT_SCOPES: tuple[str, ...] = (
    "read:market",
    "read:portfolio",
    "run:backtest",
    "write:workspace",
    "trade:paper",
    "propose:live",
    "trade:live",
)
AGENT_SCOPE_SET: frozenset[str] = frozenset(AGENT_SCOPES)

# Standard error codes from Contract Section 1.4.
AGENT_TOKEN_INVALID = "agent_token_invalid"
AGENT_TOKEN_EXPIRED = "agent_token_expired"
AGENT_TOKEN_REVOKED = "agent_token_revoked"
AGENT_SCOPE_REQUIRED = "agent_scope_required"
HUMAN_SESSION_REQUIRED = "human_session_required"
AGENT_RISK_REJECTED = "agent_risk_rejected"
AGENT_TOKEN_NOT_FOUND = "agent_token_not_found"
INVALID_SCOPE = "invalid_scope"
INVALID_TOKEN_REQUEST = "invalid_token_request"

MESSAGES: dict[str, str] = {
    AGENT_TOKEN_INVALID: "Invalid agent token.",
    AGENT_TOKEN_EXPIRED: "Agent token has expired.",
    AGENT_TOKEN_REVOKED: "Agent token has been revoked.",
    AGENT_SCOPE_REQUIRED: "Agent token is missing the required scope.",
    HUMAN_SESSION_REQUIRED: "This action requires a human user session.",
    AGENT_RISK_REJECTED: "Action rejected by Risk Gate.",
    AGENT_TOKEN_NOT_FOUND: "Agent token not found.",
    INVALID_SCOPE: "One or more requested scopes are invalid.",
    INVALID_TOKEN_REQUEST: "Invalid agent token parameters.",
}


def agent_error_detail(
    code: str, message: str | None = None, **extra: Any
) -> dict[str, Any]:
    return {"code": code, "message": message or MESSAGES.get(code, code), **extra}


def agent_http_error(
    status: int, code: str, message: str | None = None, **extra: Any
) -> HTTPException:
    return HTTPException(status, agent_error_detail(code, message=message, **extra))


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat()


def _parse_iso(value: str) -> datetime:
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _hash_secret(secret: str) -> str:
    return hashlib.sha256(secret.encode("utf-8")).hexdigest()


@contextmanager
def _token_connection() -> Iterator[Any]:
    with connection() as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS agent_tokens (
                id TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                name TEXT NOT NULL,
                scopes TEXT NOT NULL,
                prefix TEXT NOT NULL,
                secret_hash TEXT NOT NULL,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                last_used_at TEXT,
                revoked_at TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_agent_tokens_owner
                ON agent_tokens(owner_id, created_at DESC);
            """
        )
        yield db


@dataclass(frozen=True)
class AuthenticatedAgentToken:
    token_id: str
    owner_id: str
    name: str
    scopes: frozenset[str]
    prefix: str
    created_at: str
    expires_at: str
    last_used_at: str | None = None


def extract_bearer_token(authorization: str | None) -> str | None:
    if not authorization:
        return None
    text = authorization.strip()
    if text.startswith("Bearer "):
        token = text[7:].strip()
        return token or None
    return text or None


def is_agent_bearer(authorization: str | None) -> bool:
    token = extract_bearer_token(authorization)
    return bool(token and token.startswith(TOKEN_PREFIX))


def _serialize_row(row: Any) -> dict[str, Any]:
    try:
        scopes = json.loads(row["scopes"])
        if not isinstance(scopes, list):
            scopes = []
    except (TypeError, ValueError):
        scopes = []
    return {
        "id": row["id"],
        "name": row["name"],
        "scopes": scopes,
        "prefix": row["prefix"],
        "createdAt": row["created_at"],
        "expiresAt": row["expires_at"],
        "lastUsedAt": row["last_used_at"],
        "revokedAt": row["revoked_at"],
    }


def _normalize_name(name: Any) -> str:
    text = " ".join(str(name or "").split())
    if not text or len(text) > MAX_TOKEN_NAME_LENGTH or not text.isprintable():
        raise agent_http_error(
            422,
            INVALID_TOKEN_REQUEST,
            f"Token name must be 1..{MAX_TOKEN_NAME_LENGTH} printable characters.",
        )
    return text


def _normalize_scopes(scopes: Any) -> list[str]:
    if isinstance(scopes, str) or not isinstance(scopes, Iterable):
        raise agent_http_error(422, INVALID_SCOPE, "Scopes must be a list of scope names.")
    normalized: list[str] = []
    invalid: list[str] = []
    for item in scopes:
        if not isinstance(item, str) or item not in AGENT_SCOPE_SET:
            invalid.append(str(item))
        elif item not in normalized:
            normalized.append(item)
    if invalid:
        raise agent_http_error(
            422,
            INVALID_SCOPE,
            f"Unsupported scopes: {', '.join(invalid)}",
            invalidScopes=invalid,
            allowedScopes=list(AGENT_SCOPES),
        )
    if not normalized:
        raise agent_http_error(422, INVALID_SCOPE, "At least one scope is required.")
    return normalized


def _normalize_expires_in_days(expires_in_days: Any) -> int:
    if isinstance(expires_in_days, bool) or not isinstance(expires_in_days, int):
        raise agent_http_error(
            422,
            INVALID_TOKEN_REQUEST,
            f"expiresInDays must be an integer between {MIN_EXPIRES_IN_DAYS} and {MAX_EXPIRES_IN_DAYS}.",
        )
    if not (MIN_EXPIRES_IN_DAYS <= expires_in_days <= MAX_EXPIRES_IN_DAYS):
        raise agent_http_error(
            422,
            INVALID_TOKEN_REQUEST,
            f"expiresInDays must be between {MIN_EXPIRES_IN_DAYS} and {MAX_EXPIRES_IN_DAYS}.",
        )
    return expires_in_days


def create_token(
    owner_id: str,
    name: str,
    scopes: Sequence[str],
    expires_in_days: int = DEFAULT_EXPIRES_IN_DAYS,
) -> dict[str, Any]:
    """Create a scoped Agent PAT and return ``{token, record}`` (plaintext returned once)."""

    clean_name = _normalize_name(name)
    clean_scopes = _normalize_scopes(scopes)
    days = _normalize_expires_in_days(expires_in_days)

    token_id = secrets.token_hex(TOKEN_ID_BYTES)
    secret = secrets.token_urlsafe(TOKEN_SECRET_BYTES)
    prefix = f"{TOKEN_PREFIX}{token_id}"
    plaintext = f"{prefix}_{secret}"
    secret_hash = _hash_secret(secret)

    now = _now()
    created_at = _iso(now)
    expires_at = _iso(now + timedelta(days=days))

    with _token_connection() as db:
        db.execute(
            """INSERT INTO agent_tokens(
                id, owner_id, name, scopes, prefix, secret_hash,
                created_at, expires_at, last_used_at, revoked_at
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)""",
            (
                token_id,
                owner_id,
                clean_name,
                json.dumps(clean_scopes),
                prefix,
                secret_hash,
                created_at,
                expires_at,
            ),
        )
        row = db.execute(
            "SELECT * FROM agent_tokens WHERE id=?", (token_id,)
        ).fetchone()
    return {"token": plaintext, "record": _serialize_row(row)}


def list_tokens(owner_id: str) -> list[dict[str, Any]]:
    """List token metadata for ``owner_id`` (never returns secrets or hashes)."""

    with _token_connection() as db:
        rows = db.execute(
            "SELECT * FROM agent_tokens WHERE owner_id=? ORDER BY created_at DESC",
            (owner_id,),
        ).fetchall()
    return [_serialize_row(row) for row in rows]


def revoke_token(owner_id: str, token_id: str) -> dict[str, Any]:
    """Immediately revoke an agent token owned by ``owner_id``."""

    with _token_connection() as db:
        row = db.execute(
            "SELECT id, revoked_at FROM agent_tokens WHERE owner_id=? AND id=?",
            (owner_id, token_id),
        ).fetchone()
        if row is None:
            raise agent_http_error(404, AGENT_TOKEN_NOT_FOUND, tokenId=token_id)
        revoked_at = row["revoked_at"] or _iso(_now())
        if row["revoked_at"] is None:
            db.execute(
                "UPDATE agent_tokens SET revoked_at=? WHERE owner_id=? AND id=?",
                (revoked_at, owner_id, token_id),
            )
    return {"revoked": True, "id": token_id, "revokedAt": revoked_at}


def revoke_all_tokens_for_user(owner_id: str) -> int:
    """Revoke every active agent token belonging to ``owner_id``."""

    revoked_at = _iso(_now())
    with _token_connection() as db:
        cursor = db.execute(
            "UPDATE agent_tokens SET revoked_at=? WHERE owner_id=? AND revoked_at IS NULL",
            (revoked_at, owner_id),
        )
        return int(cursor.rowcount or 0)


def authenticate_agent_token(
    authorization_or_token: str | None,
    *,
    touch_last_used: bool = True,
) -> AuthenticatedAgentToken:
    """Validate an Agent PAT, checking hash, revocation, expiry, and owner status."""

    raw = extract_bearer_token(authorization_or_token)
    if not raw or not raw.startswith(TOKEN_PREFIX):
        raise agent_http_error(401, AGENT_TOKEN_INVALID)

    remainder = raw[len(TOKEN_PREFIX) :]
    token_id, sep, secret = remainder.partition("_")
    if not sep or not token_id or not secret:
        raise agent_http_error(401, AGENT_TOKEN_INVALID)

    with _token_connection() as db:
        row = db.execute(
            "SELECT * FROM agent_tokens WHERE id=?", (token_id,)
        ).fetchone()
        if row is None:
            raise agent_http_error(401, AGENT_TOKEN_INVALID)

        candidate_hash = _hash_secret(secret)
        if not hmac.compare_digest(candidate_hash, str(row["secret_hash"])):
            raise agent_http_error(401, AGENT_TOKEN_INVALID)

        if row["revoked_at"] is not None:
            raise agent_http_error(401, AGENT_TOKEN_REVOKED, tokenId=token_id)

        now = _now()
        if _parse_iso(row["expires_at"]) <= now:
            raise agent_http_error(401, AGENT_TOKEN_EXPIRED, tokenId=token_id)

        access = user_access.access_for_user(row["owner_id"])
        if access is None:
            raise agent_http_error(401, AGENT_TOKEN_REVOKED, tokenId=token_id)
        if access.locked:
            raise HTTPException(
                401, {"code": "account_locked", "message": "This account is locked."}
            )
        if access.sessions_revoked_after:
            created_epoch = int(_parse_iso(row["created_at"]).timestamp())
            if created_epoch <= access.sessions_revoked_after:
                raise agent_http_error(401, AGENT_TOKEN_REVOKED, tokenId=token_id)

        last_used_at = row["last_used_at"]
        if touch_last_used:
            last_used_at = _iso(now)
            db.execute(
                "UPDATE agent_tokens SET last_used_at=? WHERE id=?",
                (last_used_at, token_id),
            )

    try:
        scopes_raw = json.loads(row["scopes"])
        scopes = frozenset(
            item for item in scopes_raw if isinstance(item, str) and item in AGENT_SCOPE_SET
        )
    except (TypeError, ValueError):
        scopes = frozenset()

    return AuthenticatedAgentToken(
        token_id=row["id"],
        owner_id=row["owner_id"],
        name=row["name"],
        scopes=scopes,
        prefix=row["prefix"],
        created_at=row["created_at"],
        expires_at=row["expires_at"],
        last_used_at=last_used_at,
    )


def require_agent_scope(
    principal: Any,
    required_scope: str | Sequence[str],
    *,
    allow_human: bool = True,
) -> Any:
    """Enforce that ``principal`` holds ``required_scope`` (or is a human session).

    ``required_scope`` may be a single scope string or a sequence of acceptable
    scopes (any one of which satisfies the check).
    """

    if principal is None or not getattr(principal, "authenticated", False):
        raise agent_http_error(401, AGENT_TOKEN_INVALID)

    is_agent = bool(getattr(principal, "is_agent", False))
    if not is_agent:
        if allow_human:
            return principal
        raise agent_http_error(
            403,
            AGENT_SCOPE_REQUIRED,
            requiredScope=required_scope if isinstance(required_scope, str) else list(required_scope),
            grantedScopes=[],
        )

    granted = frozenset(getattr(principal, "agent_scopes", ()))
    if isinstance(required_scope, str):
        if required_scope in granted:
            return principal
        raise agent_http_error(
            403,
            AGENT_SCOPE_REQUIRED,
            requiredScope=required_scope,
            grantedScopes=sorted(granted),
        )

    needed = [scope for scope in required_scope if isinstance(scope, str)]
    if any(scope in granted for scope in needed):
        return principal
    raise agent_http_error(
        403,
        AGENT_SCOPE_REQUIRED,
        requiredScope=needed[0] if len(needed) == 1 else " | ".join(needed),
        grantedScopes=sorted(granted),
    )


def require_human_principal(
    authorization: str | None = None,
    *,
    principal: Any = None,
) -> Any:
    """Require an authenticated human user session (rejects guests and Agent PATs)."""

    if principal is None:
        from BE import access_control

        if not authorization:
            raise access_control.http_error(401, access_control.SESSION_INVALID)
        principal = access_control.principal_for(authorization)

    if not getattr(principal, "authenticated", False):
        from BE import access_control

        raise access_control.http_error(401, access_control.SESSION_INVALID)

    if getattr(principal, "is_agent", False):
        raise agent_http_error(403, HUMAN_SESSION_REQUIRED)

    return principal
