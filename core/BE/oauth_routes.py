"""Web OAuth2 PKCE (OpenRouter 1-click AI) + Extensible Multi-Broker OAuth Framework.

Endpoints (under ``/api/oauth``):
- ``GET /api/oauth/providers``
- ``GET /api/oauth/{provider}/status``
- ``POST /api/oauth/{provider}/disconnect``
- ``DELETE /api/oauth/{provider}``
- ``POST /api/oauth/openrouter/start``
- ``POST /api/oauth/openrouter/exchange``
- ``POST /api/oauth/{provider}/start``
- ``POST /api/oauth/{provider}/callback``

Safety invariants:
- Every endpoint requires a human JWT session via ``BE.agent_auth.require_human_principal``
  (guests receive ``401``; Agent PATs receive ``403 human_session_required``).
- PKCE ``code_verifier`` is kept strictly server-side with a 10-minute TTL bound to
  the caller's ``owner_id`` and is one-time consumed on exchange/callback.
- Never logs or returns plaintext ``code_verifier``, ``api_key``, ``access_token``,
  ``refresh_token``, or ``client_secret``.
- Never imports ``MetaTrader5`` or ``BE.app``.
"""

from __future__ import annotations

import base64
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import json
import os
import secrets
import threading
import time
from typing import Any, Literal
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from urllib.request import Request, urlopen

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field

from BE import agent_auth, connections_routes
from BE.llm import configured_llm
from zonetrading_sdk.vault.local_vault import VaultLockedError, mask_api_key

try:
    from BE.chart_assistant_transport import provider_urlopen as _default_urlopen
except Exception:  # pragma: no cover - fallback if transport helper unavailable
    _default_urlopen = urlopen

router = APIRouter(prefix="/api/oauth", tags=["oauth"])

STATE_TTL_SECONDS = 600
DEFAULT_OPENROUTER_MODEL = "anthropic/claude-3.5-sonnet"
OPENROUTER_VAULT_PROVIDER_ID = "oauth-openrouter"
OPENROUTER_AUTH_URL = "https://openrouter.ai/auth"
OPENROUTER_KEYS_URL = "https://openrouter.ai/api/v1/auth/keys"
DEFAULT_CALLBACK_URL = "http://localhost:5173/oauth/callback"

LLM_KEY_PORTALS: dict[str, str] = {
    "openai": "https://platform.openai.com/api-keys",
    "anthropic": "https://console.anthropic.com/settings/keys",
    "gemini": "https://aistudio.google.com/app/apikey",
    "groq": "https://console.groq.com/keys",
    "openrouter": "https://openrouter.ai/keys",
}


@dataclass(frozen=True)
class _BrokerOAuthSpec:
    provider_id: str
    label: str
    env_prefix: str
    default_auth_url: str
    default_token_url: str
    default_scope: str
    key_portal_url: str


_BROKER_OAUTH_SPECS: dict[str, _BrokerOAuthSpec] = {
    "binance": _BrokerOAuthSpec(
        provider_id="binance",
        label="Binance",
        env_prefix="ZONETRADING_OAUTH_BINANCE",
        default_auth_url="https://accounts.binance.com/en/oauth/authorize",
        default_token_url="https://accounts.binance.com/oauth/token",
        default_scope="user:openId,spot:read,spot:trade",
        key_portal_url="https://www.binance.com/en/my/settings/api-management",
    ),
    "vn-dnse": _BrokerOAuthSpec(
        provider_id="vn-dnse",
        label="DNSE LightSpeed",
        env_prefix="ZONETRADING_OAUTH_VN_DNSE",
        default_auth_url="https://auth.dnse.com.vn/oauth2/authorize",
        default_token_url="https://auth.dnse.com.vn/oauth2/token",
        default_scope="read trade",
        key_portal_url="https://developers.dnse.com.vn/",
    ),
}


# ---------------------------------------------------------------------------
# PKCE helpers & server-side TTL state store
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class _PendingOAuthState:
    state: str
    owner_id: str
    provider: str
    code_verifier: str
    callback_url: str
    return_to: str
    expires_at: float


class _OAuthStateStore:
    """Thread-safe server-side PKCE state store with TTL pruning and one-time consume."""

    def __init__(
        self,
        *,
        ttl_seconds: int = STATE_TTL_SECONDS,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._ttl_seconds = ttl_seconds
        self._clock = clock
        self._lock = threading.RLock()
        self._entries: dict[str, _PendingOAuthState] = {}

    def _prune_unlocked(self, now: float) -> None:
        expired = [k for k, v in self._entries.items() if now >= v.expires_at]
        for key in expired:
            self._entries.pop(key, None)

    def create(
        self,
        *,
        owner_id: str,
        provider: str,
        code_verifier: str,
        callback_url: str,
        return_to: str,
        state: str | None = None,
    ) -> _PendingOAuthState:
        now = self._clock()
        token = state or secrets.token_urlsafe(24)
        entry = _PendingOAuthState(
            state=token,
            owner_id=owner_id,
            provider=provider,
            code_verifier=code_verifier,
            callback_url=callback_url,
            return_to=return_to,
            expires_at=now + self._ttl_seconds,
        )
        with self._lock:
            self._prune_unlocked(now)
            self._entries[token] = entry
        return entry

    def consume(
        self,
        state: str,
        *,
        owner_id: str,
        provider: str,
    ) -> _PendingOAuthState:
        token = (state or "").strip()
        if not token:
            raise HTTPException(
                400,
                {
                    "code": "oauth_state_invalid",
                    "message": "OAuth state parameter is missing or invalid.",
                },
            )
        now = self._clock()
        with self._lock:
            entry = self._entries.get(token)
            if entry is None:
                self._prune_unlocked(now)
                raise HTTPException(
                    400,
                    {
                        "code": "oauth_state_invalid",
                        "message": "OAuth state is invalid or has already been used.",
                    },
                )
            if now >= entry.expires_at:
                self._entries.pop(token, None)
                self._prune_unlocked(now)
                raise HTTPException(
                    400,
                    {
                        "code": "oauth_state_expired",
                        "message": "OAuth session expired. Please start the connection flow again.",
                    },
                )
            if entry.owner_id != owner_id or entry.provider != provider:
                raise HTTPException(
                    400,
                    {
                        "code": "oauth_state_invalid",
                        "message": "OAuth state does not match the current user or provider.",
                    },
                )
            self._entries.pop(token, None)
            self._prune_unlocked(now)
            return entry

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()


_state_store = _OAuthStateStore()


def clear_oauth_state_store() -> None:
    """Clear all pending PKCE states (intended for test teardown)."""
    _state_store.clear()


def _generate_pkce_pair() -> tuple[str, str]:
    """Return ``(code_verifier, code_challenge)`` using S256."""
    verifier = secrets.token_urlsafe(48)
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return verifier, challenge


def _sanitize_return_to(return_to: str | None) -> str:
    value = (return_to or "").strip()
    if not value or not value.startswith("/") or value.startswith("//"):
        return "/"
    return value


def _resolve_callback_url(callback_url: str | None) -> str:
    candidate = (
        (callback_url or "").strip()
        or (os.getenv("ZONETRADING_OAUTH_CALLBACK_URL") or "").strip()
        or DEFAULT_CALLBACK_URL
    )
    parsed = urlsplit(candidate)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise HTTPException(
            400,
            {
                "code": "oauth_invalid_callback_url",
                "message": "callbackUrl must be a valid http or https URL.",
            },
        )
    return candidate


def _embed_query_params(url: str, extra: dict[str, str]) -> str:
    parts = urlsplit(url)
    params = parse_qsl(parts.query, keep_blank_values=True)
    existing_keys = {k for k, _ in params}
    for key, value in extra.items():
        if key not in existing_keys:
            params.append((key, value))
    return urlunsplit(
        (parts.scheme, parts.netloc, parts.path, urlencode(params), parts.fragment)
    )


# ---------------------------------------------------------------------------
# Injectable HTTP transport
# ---------------------------------------------------------------------------

OAuthTransport = Callable[
    [str, dict[str, Any], dict[str, str], float], dict[str, Any]
]


def _redact_secrets(text: str, secrets_to_hide: tuple[str, ...]) -> str:
    cleaned = text or ""
    for secret in secrets_to_hide:
        if secret and secret in cleaned:
            cleaned = cleaned.replace(secret, "[REDACTED]")
    return cleaned


def _default_oauth_transport(
    url: str,
    payload: dict[str, Any],
    headers: dict[str, str],
    timeout: float = 15.0,
) -> dict[str, Any]:
    req_headers = {"Accept": "application/json", **headers}
    content_type = req_headers.get("Content-Type", "application/json").lower()
    if content_type.startswith("application/x-www-form-urlencoded"):
        body_bytes = urlencode(payload).encode("utf-8")
    else:
        req_headers["Content-Type"] = "application/json"
        body_bytes = json.dumps(payload).encode("utf-8")

    request = Request(url, data=body_bytes, headers=req_headers, method="POST")
    secret_values = tuple(
        str(payload[k])
        for k in ("code_verifier", "client_secret", "code")
        if payload.get(k)
    )
    try:
        with _default_urlopen(request, timeout=timeout) as resp:
            raw = resp.read()
    except HTTPError as exc:
        raw_err = ""
        try:
            raw_err = exc.read().decode("utf-8", errors="replace")[:300]
        except Exception:
            raw_err = ""
        safe_err = _redact_secrets(raw_err, secret_values)
        raise HTTPException(
            502,
            {
                "code": "oauth_exchange_failed",
                "message": f"OAuth provider returned HTTP {exc.code}."
                + (f" {safe_err}" if safe_err else ""),
            },
        ) from None
    except URLError:
        raise HTTPException(
            502,
            {
                "code": "oauth_exchange_failed",
                "message": "Could not reach OAuth provider token endpoint.",
            },
        ) from None

    try:
        parsed = json.loads(raw.decode("utf-8"))
    except Exception:
        raise HTTPException(
            502,
            {
                "code": "oauth_exchange_failed",
                "message": "OAuth provider returned an invalid JSON response.",
            },
        ) from None
    if not isinstance(parsed, dict):
        raise HTTPException(
            502,
            {
                "code": "oauth_exchange_failed",
                "message": "OAuth provider returned an unexpected response payload.",
            },
        )
    return parsed


def get_oauth_transport() -> OAuthTransport:
    """Return the active OAuth HTTP transport callable (overridable in tests)."""
    return _default_oauth_transport


# ---------------------------------------------------------------------------
# Request models
# ---------------------------------------------------------------------------


class OAuthStartRequest(BaseModel):
    callbackUrl: str | None = Field(default=None, max_length=2048)
    returnTo: str | None = Field(default=None, max_length=1024)


class OpenRouterExchangeRequest(BaseModel):
    code: str = Field(..., min_length=1, max_length=2048)
    state: str = Field(..., min_length=1, max_length=512)
    model: str | None = Field(default=None, max_length=200)


class BrokerOAuthCallbackRequest(BaseModel):
    code: str = Field(..., min_length=1, max_length=2048)
    state: str = Field(..., min_length=1, max_length=512)
    accountId: str | None = Field(default=None, max_length=128)
    tradeMode: Literal["REAL", "DEMO"] = "DEMO"


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------


def _require_human_owner(authorization: str | None) -> str:
    principal = agent_auth.require_human_principal(authorization)
    return str(principal.user_id)


def _broker_client_id(spec: _BrokerOAuthSpec) -> str:
    return (os.getenv(f"{spec.env_prefix}_CLIENT_ID") or "").strip()


def _broker_client_secret(spec: _BrokerOAuthSpec) -> str:
    return (os.getenv(f"{spec.env_prefix}_CLIENT_SECRET") or "").strip()


def _broker_auth_url(spec: _BrokerOAuthSpec) -> str:
    return (os.getenv(f"{spec.env_prefix}_AUTH_URL") or "").strip() or spec.default_auth_url


def _broker_token_url(spec: _BrokerOAuthSpec) -> str:
    return (os.getenv(f"{spec.env_prefix}_TOKEN_URL") or "").strip() or spec.default_token_url


def _broker_scope(spec: _BrokerOAuthSpec) -> str:
    return (os.getenv(f"{spec.env_prefix}_SCOPE") or "").strip() or spec.default_scope


def _ms_to_iso(timestamp_ms: int | None) -> str | None:
    if timestamp_ms is None:
        return None
    try:
        return datetime.fromtimestamp(float(timestamp_ms) / 1000.0, tz=timezone.utc).isoformat()
    except Exception:
        return None


def _validate_supported_provider(provider: str) -> str:
    provider_id = (provider or "").strip().lower()
    if provider_id == "openrouter" or provider_id in _BROKER_OAUTH_SPECS:
        return provider_id
    raise HTTPException(
        404,
        {
            "code": "oauth_provider_unsupported",
            "message": f"Unsupported OAuth provider '{provider}'.",
        },
    )


def _find_vault_account(
    vault_factory: connections_routes.VaultFactory,
    owner_id: str,
    vault_provider_id: str,
    *,
    account_id: str | None = None,
) -> dict[str, Any] | None:
    """Return the latest non-secret vault account summary matching provider_id, or None."""
    try:
        vault = vault_factory(f"user:{owner_id}")
        if vault.is_locked:
            return None
        accounts = vault.list_accounts()
    except (VaultLockedError, Exception):
        return None

    matches = [
        acct
        for acct in accounts
        if acct.get("providerId") == vault_provider_id
        and (account_id is None or acct.get("accountId") == account_id)
    ]
    if not matches:
        return None
    # Prefer OAuth2-tagged credentials and most recently updated entry.
    matches.sort(
        key=lambda item: (
            1 if (item.get("metadata") or {}).get("authType") == "oauth2" else 0,
            int(item.get("updatedAtMs") or 0),
        ),
        reverse=True,
    )
    return matches[0]


def _disconnect_provider(
    owner_id: str,
    provider: str,
    vault_factory: connections_routes.VaultFactory,
) -> dict[str, Any]:
    provider_id = _validate_supported_provider(provider)
    vault_owner_id = f"user:{owner_id}"

    if provider_id == "openrouter":
        try:
            vault = vault_factory(vault_owner_id)
            if not vault.is_locked:
                vault.delete_credential(OPENROUTER_VAULT_PROVIDER_ID, owner_id)
        except (VaultLockedError, Exception):
            pass

        existing_llm = configured_llm.get_user_llm_config_public(owner_id)
        if existing_llm and str(existing_llm.get("provider") or "").lower() == "openrouter":
            configured_llm.delete_user_llm_config(owner_id)
    else:
        spec = _BROKER_OAUTH_SPECS[provider_id]
        try:
            vault = vault_factory(vault_owner_id)
            if not vault.is_locked:
                accounts = vault.list_accounts()
                for acct in accounts:
                    if acct.get("providerId") == spec.provider_id:
                        acct_id = str(acct.get("accountId") or "")
                        if acct_id:
                            vault.delete_credential(spec.provider_id, acct_id)
        except (VaultLockedError, Exception):
            pass

    return {
        "provider": provider_id,
        "disconnected": True,
    }


def _start_openrouter_flow(owner_id: str, body: OAuthStartRequest) -> dict[str, Any]:
    callback_url = _resolve_callback_url(body.callbackUrl)
    return_to = _sanitize_return_to(body.returnTo)
    code_verifier, code_challenge = _generate_pkce_pair()
    state = secrets.token_urlsafe(24)

    callback_with_state = _embed_query_params(
        callback_url, {"state": state, "provider": "openrouter"}
    )
    _state_store.create(
        owner_id=owner_id,
        provider="openrouter",
        code_verifier=code_verifier,
        callback_url=callback_with_state,
        return_to=return_to,
        state=state,
    )

    authorize_url = (
        f"{OPENROUTER_AUTH_URL}?"
        + urlencode(
            {
                "callback_url": callback_with_state,
                "code_challenge": code_challenge,
                "code_challenge_method": "S256",
            }
        )
    )
    return {
        "authorizeUrl": authorize_url,
        "state": state,
        "provider": "openrouter",
        "expiresInSeconds": STATE_TTL_SECONDS,
    }


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@router.get("/providers")
def list_oauth_providers(
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    _require_human_owner(authorization)
    providers: list[dict[str, Any]] = [
        {
            "id": "openrouter",
            "label": "OpenRouter (Claude / GPT / Gemini)",
            "kind": "llm",
            "configured": True,
            "oauthSupported": True,
            "keyPortalUrl": LLM_KEY_PORTALS["openrouter"],
        }
    ]
    for spec in _BROKER_OAUTH_SPECS.values():
        providers.append(
            {
                "id": spec.provider_id,
                "label": spec.label,
                "kind": "broker",
                "configured": bool(_broker_client_id(spec)),
                "oauthSupported": True,
                "keyPortalUrl": spec.key_portal_url,
            }
        )
    return {
        "providers": providers,
        "llmKeyPortals": dict(LLM_KEY_PORTALS),
    }


@router.post("/openrouter/start")
def start_openrouter_oauth(
    body: OAuthStartRequest,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    owner_id = _require_human_owner(authorization)
    return _start_openrouter_flow(owner_id, body)


@router.post("/openrouter/exchange")
def exchange_openrouter_oauth(
    body: OpenRouterExchangeRequest,
    authorization: str | None = Header(default=None),
    transport: OAuthTransport = Depends(get_oauth_transport),
    vault_factory: connections_routes.VaultFactory = Depends(
        connections_routes.get_vault_factory
    ),
) -> dict[str, Any]:
    owner_id = _require_human_owner(authorization)
    entry = _state_store.consume(
        body.state, owner_id=owner_id, provider="openrouter"
    )

    payload = {
        "code": body.code.strip(),
        "code_verifier": entry.code_verifier,
        "code_challenge_method": "S256",
    }
    response_data = transport(
        OPENROUTER_KEYS_URL,
        payload,
        {"Content-Type": "application/json", "Accept": "application/json"},
        15.0,
    )
    api_key = str(response_data.get("key") or "").strip()
    if not api_key:
        raise HTTPException(
            502,
            {
                "code": "oauth_exchange_failed",
                "message": "OpenRouter did not return an API key.",
            },
        )

    selected_model = (body.model or "").strip() or DEFAULT_OPENROUTER_MODEL
    public_config = configured_llm.save_user_llm_config(
        owner_id,
        provider="openrouter",
        model=selected_model,
        api_key=api_key,
    )

    # Also persist encrypted credential in LocalCredentialVault when unlocked.
    # Gracefully skip if vault is unconfigured or locked so existing flow never breaks.
    try:
        vault = vault_factory(f"user:{owner_id}")
        if not vault.is_locked:
            vault.put_credential(
                provider_id=OPENROUTER_VAULT_PROVIDER_ID,
                account_id=owner_id,
                api_key=api_key,
                api_secret=api_key,
                trade_mode="DEMO",
                permissions=("read",),
                metadata={
                    "authType": "oauth2",
                    "provider": "openrouter",
                    "model": selected_model,
                },
            )
    except (VaultLockedError, Exception):
        pass

    return {
        "ok": True,
        "provider": "openrouter",
        "returnTo": entry.return_to,
        "llmConfig": public_config,
    }


@router.get("/{provider}/status")
def get_provider_oauth_status(
    provider: str,
    authorization: str | None = Header(default=None),
    vault_factory: connections_routes.VaultFactory = Depends(
        connections_routes.get_vault_factory
    ),
) -> dict[str, Any]:
    owner_id = _require_human_owner(authorization)
    provider_id = _validate_supported_provider(provider)

    if provider_id == "openrouter":
        vault_acct = _find_vault_account(
            vault_factory,
            owner_id,
            OPENROUTER_VAULT_PROVIDER_ID,
            account_id=owner_id,
        )
        if vault_acct is not None:
            return {
                "provider": "openrouter",
                "connected": True,
                "configured": True,
                "apiKeyPreview": vault_acct.get("apiKeyPreview") or None,
                "storage": "vault",
                "updatedAt": _ms_to_iso(vault_acct.get("updatedAtMs")),
            }

        llm_cfg = configured_llm.get_user_llm_config_public(owner_id)
        if (
            llm_cfg
            and str(llm_cfg.get("provider") or "").lower() == "openrouter"
            and bool(llm_cfg.get("hasApiKey"))
        ):
            return {
                "provider": "openrouter",
                "connected": True,
                "configured": True,
                "apiKeyPreview": llm_cfg.get("apiKeyPreview") or None,
                "storage": "llm_config",
                "updatedAt": llm_cfg.get("updatedAt"),
            }

        return {
            "provider": "openrouter",
            "connected": False,
            "configured": True,
            "apiKeyPreview": None,
            "storage": "none",
            "updatedAt": None,
        }

    spec = _BROKER_OAUTH_SPECS[provider_id]
    configured = bool(_broker_client_id(spec))
    vault_acct = _find_vault_account(vault_factory, owner_id, spec.provider_id)
    if vault_acct is not None:
        return {
            "provider": spec.provider_id,
            "connected": True,
            "configured": configured,
            "apiKeyPreview": vault_acct.get("apiKeyPreview") or None,
            "storage": "vault",
            "updatedAt": _ms_to_iso(vault_acct.get("updatedAtMs")),
        }

    return {
        "provider": spec.provider_id,
        "connected": False,
        "configured": configured,
        "apiKeyPreview": None,
        "storage": "none",
        "updatedAt": None,
    }


@router.post("/{provider}/disconnect")
def disconnect_provider_oauth(
    provider: str,
    authorization: str | None = Header(default=None),
    vault_factory: connections_routes.VaultFactory = Depends(
        connections_routes.get_vault_factory
    ),
) -> dict[str, Any]:
    owner_id = _require_human_owner(authorization)
    return _disconnect_provider(owner_id, provider, vault_factory)


@router.delete("/{provider}")
def delete_provider_oauth(
    provider: str,
    authorization: str | None = Header(default=None),
    vault_factory: connections_routes.VaultFactory = Depends(
        connections_routes.get_vault_factory
    ),
) -> dict[str, Any]:
    owner_id = _require_human_owner(authorization)
    return _disconnect_provider(owner_id, provider, vault_factory)


@router.post("/{provider}/start")
def start_provider_oauth(
    provider: str,
    body: OAuthStartRequest,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    owner_id = _require_human_owner(authorization)
    provider_id = (provider or "").strip().lower()
    if provider_id == "openrouter":
        return _start_openrouter_flow(owner_id, body)

    spec = _BROKER_OAUTH_SPECS.get(provider_id)
    if spec is None:
        raise HTTPException(
            404,
            {
                "code": "oauth_provider_unsupported",
                "message": f"Unsupported OAuth provider '{provider}'.",
            },
        )

    client_id = _broker_client_id(spec)
    if not client_id:
        raise HTTPException(
            400,
            {
                "code": "oauth_provider_not_configured",
                "message": (
                    f"{spec.label} OAuth is not configured on this server. "
                    "Use API key connection instead."
                ),
                "provider": spec.provider_id,
                "keyPortalUrl": spec.key_portal_url,
            },
        )

    callback_url = _resolve_callback_url(body.callbackUrl)
    return_to = _sanitize_return_to(body.returnTo)
    code_verifier, code_challenge = _generate_pkce_pair()
    state = secrets.token_urlsafe(24)

    _state_store.create(
        owner_id=owner_id,
        provider=spec.provider_id,
        code_verifier=code_verifier,
        callback_url=callback_url,
        return_to=return_to,
        state=state,
    )

    auth_url = _broker_auth_url(spec)
    authorize_url = (
        f"{auth_url}?"
        + urlencode(
            {
                "response_type": "code",
                "client_id": client_id,
                "redirect_uri": callback_url,
                "scope": _broker_scope(spec),
                "state": state,
                "code_challenge": code_challenge,
                "code_challenge_method": "S256",
            }
        )
    )
    return {
        "authorizeUrl": authorize_url,
        "state": state,
        "provider": spec.provider_id,
        "expiresInSeconds": STATE_TTL_SECONDS,
    }


@router.post("/{provider}/callback")
def callback_provider_oauth(
    provider: str,
    body: BrokerOAuthCallbackRequest,
    authorization: str | None = Header(default=None),
    transport: OAuthTransport = Depends(get_oauth_transport),
    vault_factory: connections_routes.VaultFactory = Depends(
        connections_routes.get_vault_factory
    ),
) -> dict[str, Any]:
    owner_id = _require_human_owner(authorization)
    provider_id = (provider or "").strip().lower()
    spec = _BROKER_OAUTH_SPECS.get(provider_id)
    if spec is None:
        raise HTTPException(
            404,
            {
                "code": "oauth_provider_unsupported",
                "message": f"Unsupported OAuth provider '{provider}'.",
            },
        )

    client_id = _broker_client_id(spec)
    if not client_id:
        raise HTTPException(
            400,
            {
                "code": "oauth_provider_not_configured",
                "message": (
                    f"{spec.label} OAuth is not configured on this server. "
                    "Use API key connection instead."
                ),
                "provider": spec.provider_id,
                "keyPortalUrl": spec.key_portal_url,
            },
        )

    entry = _state_store.consume(
        body.state, owner_id=owner_id, provider=spec.provider_id
    )

    token_payload: dict[str, Any] = {
        "grant_type": "authorization_code",
        "code": body.code.strip(),
        "redirect_uri": entry.callback_url,
        "client_id": client_id,
        "code_verifier": entry.code_verifier,
    }
    client_secret = _broker_client_secret(spec)
    if client_secret:
        token_payload["client_secret"] = client_secret

    token_response = transport(
        _broker_token_url(spec),
        token_payload,
        {
            "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "application/json",
        },
        15.0,
    )

    access_token = str(
        token_response.get("access_token")
        or token_response.get("api_key")
        or token_response.get("apiKey")
        or ""
    ).strip()
    refresh_token = str(
        token_response.get("refresh_token")
        or token_response.get("api_secret")
        or token_response.get("apiSecret")
        or ""
    ).strip()
    if not access_token:
        raise HTTPException(
            502,
            {
                "code": "oauth_exchange_failed",
                "message": f"{spec.label} did not return an access token.",
            },
        )

    vault_owner_id = f"user:{owner_id}"
    vault = vault_factory(vault_owner_id)
    if vault.is_locked:
        raise HTTPException(
            401,
            {
                "code": "vault_locked",
                "message": "Credential vault is locked. Unlock with PIN first.",
            },
        )

    account_id = (
        (body.accountId or "").strip()
        or str(
            token_response.get("account_id")
            or token_response.get("accountId")
            or token_response.get("uid")
            or ""
        ).strip()
        or f"{spec.provider_id}-oauth"
    )
    metadata: dict[str, Any] = {
        "authType": "oauth2",
        "label": f"{spec.label} (OAuth)",
        "testnet": body.tradeMode != "REAL",
    }
    if token_response.get("scope"):
        metadata["scope"] = str(token_response["scope"])

    try:
        record = vault.put_credential(
            provider_id=spec.provider_id,
            account_id=account_id,
            api_key=access_token,
            api_secret=refresh_token or access_token,
            trade_mode=body.tradeMode,
            permissions=("read", "trade"),
            metadata=metadata,
        )
    except VaultLockedError as exc:
        raise HTTPException(
            401, {"code": "vault_locked", "message": str(exc)}
        ) from exc

    return {
        "ok": True,
        "provider": spec.provider_id,
        "accountId": record.account_id,
        "returnTo": entry.return_to,
        "apiKeyPreview": mask_api_key(record.api_key),
    }
