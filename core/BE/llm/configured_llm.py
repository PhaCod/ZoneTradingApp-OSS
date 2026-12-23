"""Single LLM resolver with per-user SQLite configuration and env fallback."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import os
from typing import Any

from BE.llm.errors import LLMNotConfiguredError
from BE.llm.providers import (
    AnthropicClient,
    GeminiClient,
    HttpTransport,
    LLMClient,
    OpenAICompatibleClient,
)
from BE.workspace_storage import connection as workspace_connection


SUPPORTED_PROVIDERS = ("openai", "groq", "gemini", "anthropic", "openrouter", "ollama")

_PROVIDER_DEFAULTS: dict[str, dict[str, Any]] = {
    "openai": {
        "model": "gpt-4o-mini",
        "base_url": "https://api.openai.com/v1",
        "api_key_env": "OPENAI_API_KEY",
        "model_env": "OPENAI_MODEL",
        "base_url_env": "OPENAI_BASE_URL",
        "requires_key": True,
        "default_context_window": 128_000,
    },
    "groq": {
        "model": "llama-3.3-70b-versatile",
        "base_url": "https://api.groq.com/openai/v1",
        "api_key_env": "GROQ_API_KEY",
        "model_env": "GROQ_MODEL",
        "base_url_env": "GROQ_BASE_URL",
        "requires_key": True,
        "default_context_window": 64_000,
    },
    "gemini": {
        "model": "gemini-2.5-flash",
        "base_url": "https://generativelanguage.googleapis.com/v1beta",
        "api_key_env": "GEMINI_API_KEY",
        "model_env": "GEMINI_MODEL",
        "base_url_env": "GEMINI_BASE_URL",
        "requires_key": True,
        "default_context_window": 1_000_000,
    },
    "anthropic": {
        "model": "claude-3-5-sonnet-latest",
        "base_url": "https://api.anthropic.com",
        "api_key_env": "ANTHROPIC_API_KEY",
        "model_env": "ANTHROPIC_MODEL",
        "base_url_env": "ANTHROPIC_BASE_URL",
        "requires_key": True,
        "default_context_window": 200_000,
    },
    "openrouter": {
        "model": "openai/gpt-4o-mini",
        "base_url": "https://openrouter.ai/api/v1",
        "api_key_env": "OPENROUTER_API_KEY",
        "model_env": "OPENROUTER_MODEL",
        "base_url_env": "OPENROUTER_BASE_URL",
        "requires_key": True,
        "default_context_window": 128_000,
    },
    "ollama": {
        "model": "llama3.1",
        "base_url": "http://127.0.0.1:11434/v1",
        "api_key_env": None,
        "model_env": "OLLAMA_MODEL",
        "base_url_env": "OLLAMA_BASE_URL",
        "requires_key": False,
        "default_context_window": 32_000,
    },
}

_CREATE_TABLE_SQL = """
CREATE TABLE IF NOT EXISTS llm_user_configs (
    owner_id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    api_key TEXT NOT NULL DEFAULT '',
    base_url TEXT NOT NULL DEFAULT '',
    context_window INTEGER,
    updated_at TEXT NOT NULL
);
"""


@dataclass(frozen=True)
class ResolvedLLM:
    client: LLMClient
    provider: str
    model: str
    context_window: int
    source: str


def mask_api_key(api_key: str) -> str:
    """Return a non-reversible masked preview such as 'sk-...1234'."""
    key = (api_key or "").strip()
    if not key:
        return ""
    if len(key) <= 8:
        return "***"
    return f"{key[:3]}...{key[-4:]}"


def lookup_context_window(
    provider: str, model: str, explicit: int | None = None
) -> int:
    if explicit is not None and explicit > 0:
        return int(explicit)

    prov = provider.strip().lower()
    m = (model or "").strip().lower()

    if prov == "ollama":
        return 32_000
    if "gemini-2.5" in m or "gemini-2.0" in m or "gemini-1.5" in m:
        return 1_000_000
    if "claude-" in m:
        return 200_000
    if any(tok in m for tok in ("gpt-4o", "gpt-4.1", "gpt-4-turbo", "o1", "o3", "o4")):
        return 128_000
    if any(tok in m for tok in ("llama-3.3", "llama-3.1", "llama3.3", "llama3.1")):
        return 128_000
    if any(tok in m for tok in ("llama-3", "mixtral", "qwen", "deepseek")):
        return 64_000

    meta = _PROVIDER_DEFAULTS.get(prov)
    return int(meta["default_context_window"]) if meta else 32_000


def _ensure_table(db: Any) -> None:
    db.execute(_CREATE_TABLE_SQL)


def _normalize_provider(provider: str) -> str:
    normalized = (provider or "").strip().lower()
    if normalized not in _PROVIDER_DEFAULTS:
        raise ValueError(
            f"Unsupported LLM provider '{provider}'. Supported: {', '.join(SUPPORTED_PROVIDERS)}"
        )
    return normalized


def _normalize_ollama_base_url(base_url: str) -> str:
    cleaned = base_url.strip().rstrip("/")
    if not cleaned:
        return ""
    if not cleaned.endswith("/v1"):
        cleaned = f"{cleaned}/v1"
    return cleaned


def _build_client(
    *,
    provider: str,
    model: str,
    api_key: str,
    base_url: str,
    transport: HttpTransport | None = None,
) -> LLMClient:
    meta = _PROVIDER_DEFAULTS[provider]
    effective_base_url = (base_url or "").strip() or meta["base_url"]
    if provider == "gemini":
        return GeminiClient(
            model=model,
            api_key=api_key,
            base_url=effective_base_url,
            transport=transport,
        )
    if provider == "anthropic":
        return AnthropicClient(
            model=model,
            api_key=api_key,
            base_url=effective_base_url,
            transport=transport,
        )
    if provider == "ollama":
        effective_base_url = _normalize_ollama_base_url(effective_base_url)
    return OpenAICompatibleClient(
        provider=provider,
        model=model,
        api_key=api_key,
        base_url=effective_base_url,
        transport=transport,
    )


def _serialize_public_row(row: Any) -> dict[str, Any]:
    api_key = row["api_key"] or ""
    return {
        "ownerId": row["owner_id"],
        "provider": row["provider"],
        "model": row["model"],
        "baseUrl": row["base_url"],
        "contextWindow": row["context_window"],
        "hasApiKey": bool(api_key.strip()),
        "apiKeyPreview": mask_api_key(api_key),
        "updatedAt": row["updated_at"],
    }


def save_user_llm_config(
    owner_id: str,
    *,
    provider: str,
    model: str = "",
    api_key: str | None = None,
    base_url: str | None = None,
    context_window: int | None = None,
) -> dict[str, Any]:
    """Persist per-user LLM configuration and return its public (masked) view."""
    owner = (owner_id or "").strip()
    if not owner:
        raise ValueError("owner_id is required")
    prov = _normalize_provider(provider)
    meta = _PROVIDER_DEFAULTS[prov]
    effective_model = (model or "").strip() or meta["model"]
    now = datetime.now(timezone.utc).isoformat()

    with workspace_connection() as db:
        _ensure_table(db)
        existing = db.execute(
            "SELECT * FROM llm_user_configs WHERE owner_id=?", (owner,)
        ).fetchone()

        if api_key is None:
            stored_key = existing["api_key"] if existing else ""
        else:
            stored_key = api_key.strip()

        if base_url is None:
            stored_base_url = (
                existing["base_url"]
                if (existing and existing["provider"] == prov)
                else ""
            )
        else:
            stored_base_url = base_url.strip()

        stored_cw = int(context_window) if (context_window is not None and context_window > 0) else None

        db.execute(
            """
            INSERT INTO llm_user_configs(owner_id, provider, model, api_key, base_url, context_window, updated_at)
            VALUES(?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(owner_id) DO UPDATE SET
                provider=excluded.provider,
                model=excluded.model,
                api_key=excluded.api_key,
                base_url=excluded.base_url,
                context_window=excluded.context_window,
                updated_at=excluded.updated_at
            """,
            (owner, prov, effective_model, stored_key, stored_base_url, stored_cw, now),
        )
        row = db.execute(
            "SELECT * FROM llm_user_configs WHERE owner_id=?", (owner,)
        ).fetchone()
        return _serialize_public_row(row)


def get_user_llm_config_public(owner_id: str) -> dict[str, Any] | None:
    """Return the user's LLM config with API key masked (never plaintext)."""
    owner = (owner_id or "").strip()
    if not owner:
        return None
    with workspace_connection() as db:
        _ensure_table(db)
        row = db.execute(
            "SELECT * FROM llm_user_configs WHERE owner_id=?", (owner,)
        ).fetchone()
        if not row:
            return None
        return _serialize_public_row(row)


def delete_user_llm_config(owner_id: str) -> bool:
    """Remove saved per-user LLM configuration."""
    owner = (owner_id or "").strip()
    if not owner:
        return False
    with workspace_connection() as db:
        _ensure_table(db)
        cur = db.execute("DELETE FROM llm_user_configs WHERE owner_id=?", (owner,))
        return cur.rowcount > 0


def _load_user_config_row(owner_id: str) -> dict[str, Any] | None:
    with workspace_connection() as db:
        _ensure_table(db)
        row = db.execute(
            "SELECT * FROM llm_user_configs WHERE owner_id=?", (owner_id,)
        ).fetchone()
        return dict(row) if row else None


def _resolve_from_env(
    provider: str,
    *,
    model_override: str | None = None,
    transport: HttpTransport | None = None,
) -> ResolvedLLM | None:
    meta = _PROVIDER_DEFAULTS[provider]
    if meta["requires_key"]:
        api_key = (os.getenv(meta["api_key_env"]) or "").strip()
        if not api_key:
            return None
        base_url = (os.getenv(meta["base_url_env"]) or "").strip() or meta["base_url"]
    else:
        api_key = ""
        base_url = (os.getenv(meta["base_url_env"]) or "").strip()
        if not base_url:
            return None

    env_model = (os.getenv(meta["model_env"]) or "").strip()
    model = (model_override or "").strip() or env_model or meta["model"]
    cw = lookup_context_window(provider, model)
    client = _build_client(
        provider=provider,
        model=model,
        api_key=api_key,
        base_url=base_url,
        transport=transport,
    )
    return ResolvedLLM(
        client=client,
        provider=provider,
        model=model,
        context_window=cw,
        source="env",
    )


def resolve_llm(
    owner_id: str | None = None,
    *,
    provider_override: str | None = None,
    model_override: str | None = None,
    transport: HttpTransport | None = None,
) -> ResolvedLLM:
    """Resolve an active LLMClient from user SQLite config first, then environment variables."""
    target_provider: str | None = None
    if provider_override is not None and provider_override.strip():
        try:
            target_provider = _normalize_provider(provider_override)
        except ValueError as exc:
            raise LLMNotConfiguredError(str(exc)) from None

    owner = (owner_id or "").strip()
    if owner:
        row = _load_user_config_row(owner)
        if row:
            row_provider = str(row["provider"]).strip().lower()
            if row_provider in _PROVIDER_DEFAULTS and (
                target_provider is None or target_provider == row_provider
            ):
                meta = _PROVIDER_DEFAULTS[row_provider]
                api_key = str(row["api_key"] or "").strip()
                base_url = str(row["base_url"] or "").strip()
                valid = bool(base_url) if not meta["requires_key"] else bool(api_key)
                if valid:
                    model = (
                        (model_override or "").strip()
                        or str(row["model"] or "").strip()
                        or meta["model"]
                    )
                    explicit_cw = (
                        row["context_window"]
                        if (not model_override or model_override.strip() == row["model"])
                        else None
                    )
                    cw = lookup_context_window(row_provider, model, explicit=explicit_cw)
                    client = _build_client(
                        provider=row_provider,
                        model=model,
                        api_key=api_key,
                        base_url=base_url or meta["base_url"],
                        transport=transport,
                    )
                    return ResolvedLLM(
                        client=client,
                        provider=row_provider,
                        model=model,
                        context_window=cw,
                        source="user_config",
                    )

    if target_provider is not None:
        resolved = _resolve_from_env(
            target_provider, model_override=model_override, transport=transport
        )
        if resolved is not None:
            return resolved
        raise LLMNotConfiguredError(
            f"LLM provider '{target_provider}' is not configured in user settings or environment."
        )

    preferred_env = (os.getenv("LLM_PROVIDER") or "").strip().lower()
    order = list(SUPPORTED_PROVIDERS)
    if preferred_env in _PROVIDER_DEFAULTS:
        order.remove(preferred_env)
        order.insert(0, preferred_env)

    for prov in order:
        resolved = _resolve_from_env(
            prov, model_override=model_override, transport=transport
        )
        if resolved is not None:
            return resolved

    raise LLMNotConfiguredError()
