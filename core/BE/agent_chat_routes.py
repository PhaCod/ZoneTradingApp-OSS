"""FastAPI routes under ``/api/chat/*`` wiring Tier 1 LLM & Tier 2/3 Internal Agent.

Endpoints:
- LLM Config (Human JWT only):
  - ``GET /api/chat/llm-config``
  - ``PUT /api/chat/llm-config``
- Chat Sessions (Human JWT or Agent PAT with ``read:portfolio`` / ``read:market``):
  - ``GET /api/chat/sessions``
  - ``GET /api/chat/sessions/{session_id}``
  - ``DELETE /api/chat/sessions/{session_id}`` (Human JWT only)
- Streaming Agent Chat:
  - ``POST /api/chat/message/stream`` (SSE: status, trace, chunk, complete, error)
- Pine Script Auto-Fix:
  - ``POST /api/chat/fix-pine``

Safety invariants:
- Never imports ``MetaTrader5`` or ``BE.app``.
- Never returns plaintext API keys or leaks credentials in SSE error events.
- Resolves LLM configuration BEFORE opening ``StreamingResponse`` so missing config
  returns HTTP 400 ``LLM_NOT_CONFIGURED`` with zero fake fallback.
"""

from __future__ import annotations

import re
from typing import Any, Callable, Iterator

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from BE import access_control, agent_auth, agent_routes
from BE.internal_agent import (
    AgentChatService,
    AgentContextStore,
    ChatTools,
    ConversationStore,
    StrategySpec,
    autofix_pine,
    compile_strategy_spec_to_pine,
    format_sse,
)
from BE.llm import (
    LLMNotConfiguredError,
    LLMProviderError,
    LLMSchemaValidationError,
    ResolvedLLM,
    SUPPORTED_PROVIDERS,
    get_user_llm_config_public,
    resolve_llm,
    save_user_llm_config,
)

router = APIRouter(prefix="/api/chat", tags=["agent-chat"])

LLMResolver = Callable[..., ResolvedLLM]

_SECRET_PATTERN = re.compile(
    r"(?:"
    r"Bearer\s+[A-Za-z0-9._\-]{8,}"
    r"|sk-[A-Za-z0-9_\-]{8,}"
    r"|gsk_[A-Za-z0-9_\-]{8,}"
    r"|AIza[A-Za-z0-9_\-]{12,}"
    r"|zt_pat_[A-Za-z0-9_\-]{8,}"
    r")",
    re.IGNORECASE,
)


def _sanitize_error_message(message: str) -> str:
    text = str(message or "").strip()
    if not text:
        return "Unexpected error."
    return _SECRET_PATTERN.sub("[REDACTED]", text)


# --- Injectable Dependencies --------------------------------------------------


def get_llm_resolver() -> LLMResolver:
    """Return the active LLM resolver function (overridable in tests)."""
    return resolve_llm


def get_conversation_store() -> ConversationStore:
    """Return the SQLite-backed conversation store."""
    return ConversationStore()


def get_context_store(
    candle_fetcher: Any = Depends(agent_routes.get_candle_fetcher),
    quote_provider: Any = Depends(agent_routes.get_paper_quote_provider),
) -> AgentContextStore:
    """Return the domain context store wired to injectable market/quote providers."""
    return AgentContextStore(
        candle_fetcher=candle_fetcher,
        quote_provider=quote_provider,
    )


def get_chat_service(
    conversation_store: ConversationStore = Depends(get_conversation_store),
    context_store: AgentContextStore = Depends(get_context_store),
) -> AgentChatService:
    """Return the AgentChatService wired to the current stores."""
    return AgentChatService(
        conversation_store=conversation_store,
        context_store=context_store,
        tools=ChatTools(context_store),
    )


# --- Auth Helpers -------------------------------------------------------------


def _require_human(authorization: str | None) -> access_control.Principal:
    return agent_auth.require_human_principal(authorization)


def _require_chat_principal(
    authorization: str | None,
    *,
    required_scopes: tuple[str, ...] = ("read:portfolio", "read:market"),
) -> access_control.Principal:
    if not authorization:
        raise access_control.http_error(401, access_control.SESSION_INVALID)
    principal = access_control.principal_for(authorization)
    if not principal.authenticated or not principal.user_id:
        raise access_control.http_error(401, access_control.SESSION_INVALID)
    agent_auth.require_agent_scope(principal, required_scopes, allow_human=True)
    return principal


def _format_public_llm_config(
    owner_id: str, config: dict[str, Any] | None
) -> dict[str, Any]:
    if not config:
        return {
            "ownerId": owner_id,
            "provider": None,
            "model": None,
            "baseUrl": "",
            "contextWindow": None,
            "hasApiKey": False,
            "apiKeyPreview": "",
            "updatedAt": None,
            "configured": False,
            "supportedProviders": list(SUPPORTED_PROVIDERS),
        }
    return {
        **config,
        "configured": True,
        "supportedProviders": list(SUPPORTED_PROVIDERS),
    }


# --- Request Models -----------------------------------------------------------


class LLMConfigBody(BaseModel):
    provider: str = Field(min_length=1, max_length=64)
    model: str = Field(default="", max_length=200)
    apiKey: str | None = Field(default=None, max_length=500)
    baseUrl: str | None = Field(default=None, max_length=500)
    contextWindow: int | None = Field(default=None, ge=1024, le=10_000_000)


class ChatMessageBody(BaseModel):
    message: str = Field(min_length=1, max_length=20_000)
    sessionId: str | None = Field(default=None, max_length=120)
    toolCallId: str | None = Field(default=None, max_length=120)
    chartContext: dict[str, Any] | None = None
    provider: str | None = Field(default=None, max_length=64)
    model: str | None = Field(default=None, max_length=200)


class CompileStrategyBody(BaseModel):
    spec: StrategySpec
    maxAutofixRetries: int = Field(default=2, ge=0, le=3)
    provider: str | None = Field(default=None, max_length=64)
    model: str | None = Field(default=None, max_length=200)


class FixPineBody(BaseModel):
    source: str = Field(min_length=1, max_length=200_000)
    diagnostics: list[dict[str, Any]] = Field(default_factory=list)
    symbol: str | None = Field(default=None, max_length=120)
    timeframe: str = Field(default="1h", min_length=1, max_length=16)
    maxRetries: int = Field(default=2, ge=1, le=3)
    provider: str | None = Field(default=None, max_length=64)
    model: str | None = Field(default=None, max_length=200)


# --- 1. LLM Config (Human JWT ONLY) ------------------------------------------


@router.get("/llm-config")
def get_llm_config(
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_human(authorization)
    owner_id = str(principal.user_id)
    config = get_user_llm_config_public(owner_id)
    return _format_public_llm_config(owner_id, config)


@router.put("/llm-config")
def put_llm_config(
    body: LLMConfigBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_human(authorization)
    owner_id = str(principal.user_id)
    try:
        saved = save_user_llm_config(
            owner_id,
            provider=body.provider,
            model=body.model,
            api_key=body.apiKey,
            base_url=body.baseUrl,
            context_window=body.contextWindow,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=422,
            detail={"code": "invalid_llm_config", "message": str(exc)},
        ) from None
    return _format_public_llm_config(owner_id, saved)


# --- 2. Chat Sessions ---------------------------------------------------------


@router.get("/sessions")
def list_chat_sessions(
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    authorization: str | None = Header(default=None),
    store: ConversationStore = Depends(get_conversation_store),
) -> dict[str, Any]:
    principal = _require_chat_principal(authorization)
    owner_id = str(principal.user_id)
    sessions = store.list_sessions(owner_id, limit=limit, offset=offset)
    return {"sessions": sessions}


@router.get("/sessions/{session_id}")
def get_chat_session(
    session_id: str,
    authorization: str | None = Header(default=None),
    store: ConversationStore = Depends(get_conversation_store),
) -> dict[str, Any]:
    principal = _require_chat_principal(authorization)
    owner_id = str(principal.user_id)
    session = store.get_session(owner_id, session_id)
    if session is None:
        raise HTTPException(
            status_code=404,
            detail={
                "code": "chat_session_not_found",
                "message": "Chat session not found.",
            },
        )
    messages = store.list_messages(owner_id, session_id)
    return {"session": session, "messages": messages}


@router.delete("/sessions/{session_id}")
def delete_chat_session(
    session_id: str,
    authorization: str | None = Header(default=None),
    store: ConversationStore = Depends(get_conversation_store),
) -> dict[str, Any]:
    principal = _require_human(authorization)
    owner_id = str(principal.user_id)
    deleted = store.delete_session(owner_id, session_id)
    if not deleted:
        raise HTTPException(
            status_code=404,
            detail={
                "code": "chat_session_not_found",
                "message": "Chat session not found.",
            },
        )
    return {"deleted": True, "id": session_id}


# --- 3. Streaming Agent Chat --------------------------------------------------


@router.post("/message/stream")
def stream_chat_message(
    body: ChatMessageBody,
    authorization: str | None = Header(default=None),
    llm_resolver: LLMResolver = Depends(get_llm_resolver),
    service: AgentChatService = Depends(get_chat_service),
) -> StreamingResponse:
    principal = _require_chat_principal(authorization)
    owner_id = str(principal.user_id)

    # CRITICAL: resolve LLM BEFORE opening StreamingResponse so missing config
    # raises HTTP 400 LLM_NOT_CONFIGURED cleanly.
    try:
        resolved_llm = llm_resolver(
            owner_id,
            provider_override=body.provider,
            model_override=body.model,
        )
    except LLMNotConfiguredError as exc:
        raise exc.to_http_exception() from None

    # Validate explicit toolCallId BEFORE opening StreamingResponse so mismatch
    # returns HTTP 409 Conflict cleanly.
    if body.sessionId and body.toolCallId is not None:
        existing = service.conversation_store.get_session(owner_id, body.sessionId)
        pending = (
            existing.get("pendingQuestion")
            if existing and existing.get("status") == "waiting_for_user"
            else None
        )
        if isinstance(pending, dict) and pending.get("toolCallId"):
            expected_tc_id = str(pending["toolCallId"])
            if body.toolCallId != expected_tc_id:
                raise HTTPException(
                    status_code=409,
                    detail={
                        "code": "TOOL_CALL_ID_MISMATCH",
                        "message": (
                            f"Session '{body.sessionId}' is waiting for toolCallId "
                            f"'{expected_tc_id}', not '{body.toolCallId}'."
                        ),
                        "expectedToolCallId": expected_tc_id,
                    },
                )

    def _event_stream() -> Iterator[str]:
        try:
            for ev in service.stream_message(
                owner_id,
                principal,
                body.sessionId,
                body.message,
                resolved_llm=resolved_llm,
                chart_context=body.chartContext,
                tool_call_id=body.toolCallId,
            ):
                yield format_sse(ev["event"], ev["data"])
        except LLMNotConfiguredError as exc:
            yield format_sse(
                "error",
                {
                    "code": "LLM_NOT_CONFIGURED",
                    "message": _sanitize_error_message(exc.message),
                },
            )
        except LLMProviderError as exc:
            yield format_sse(
                "error",
                {
                    "code": "LLM_PROVIDER_ERROR",
                    "message": _sanitize_error_message(exc.message),
                    "provider": exc.provider or resolved_llm.provider,
                    "statusCode": exc.status_code,
                },
            )
        except HTTPException as exc:
            detail = (
                exc.detail
                if isinstance(exc.detail, dict)
                else {"message": str(exc.detail)}
            )
            yield format_sse(
                "error",
                {
                    "code": str(detail.get("code") or "http_error"),
                    "message": _sanitize_error_message(
                        str(detail.get("message") or detail)
                    ),
                    "statusCode": exc.status_code,
                },
            )
        except Exception as exc:
            yield format_sse(
                "error",
                {
                    "code": "internal_agent_error",
                    "message": _sanitize_error_message(
                        str(exc) or "Unexpected agent error."
                    ),
                },
            )

    return StreamingResponse(
        _event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


# --- 4. Pine Script Auto-Fix --------------------------------------------------


@router.post("/fix-pine")
def fix_pine_endpoint(
    body: FixPineBody,
    authorization: str | None = Header(default=None),
    llm_resolver: LLMResolver = Depends(get_llm_resolver),
    context_store: AgentContextStore = Depends(get_context_store),
) -> dict[str, Any]:
    principal = _require_chat_principal(
        authorization,
        required_scopes=("run:backtest", "read:market", "read:portfolio"),
    )
    owner_id = str(principal.user_id)

    try:
        resolved_llm = llm_resolver(
            owner_id,
            provider_override=body.provider,
            model_override=body.model,
        )
    except LLMNotConfiguredError as exc:
        raise exc.to_http_exception() from None

    def _validate(src: str) -> dict[str, Any]:
        if body.symbol:
            return context_store.validate_pine(
                src,
                symbol=body.symbol,
                timeframe=body.timeframe,
                principal=principal,
            )
        return context_store.validate_pine(src)

    try:
        result = autofix_pine(
            body.source,
            body.diagnostics,
            resolved_llm=resolved_llm,
            max_retries=body.maxRetries,
            validator=_validate,
        )
    except LLMNotConfiguredError as exc:
        raise exc.to_http_exception() from None
    except LLMProviderError as exc:
        raise exc.to_http_exception() from None
    except LLMSchemaValidationError as exc:
        raise exc.to_http_exception() from None

    return {
        "ok": bool(result.get("ok")),
        "fixedSource": str(result.get("fixedSource") or ""),
        "explanation": str(result.get("explanation") or ""),
        "changedLines": list(result.get("changedLines") or []),
        "attempts": int(result.get("attempts") or 0),
        "validation": result.get("validation") or {},
    }


# --- 5. 2-Step StrategySpec -> Pine v6 Compiler -------------------------------


@router.post("/compile-strategy")
def compile_strategy_endpoint(
    body: CompileStrategyBody,
    authorization: str | None = Header(default=None),
    llm_resolver: LLMResolver = Depends(get_llm_resolver),
    context_store: AgentContextStore = Depends(get_context_store),
) -> dict[str, Any]:
    principal = _require_chat_principal(
        authorization,
        required_scopes=("run:backtest", "read:market", "read:portfolio"),
    )
    owner_id = str(principal.user_id)

    try:
        resolved_llm = llm_resolver(
            owner_id,
            provider_override=body.provider,
            model_override=body.model,
        )
    except LLMNotConfiguredError as exc:
        raise exc.to_http_exception() from None

    try:
        return compile_strategy_spec_to_pine(
            body.spec,
            resolved_llm=resolved_llm,
            validator=context_store.validate_pine,
            max_autofix_retries=body.maxAutofixRetries,
        )
    except (LLMNotConfiguredError, LLMProviderError, LLMSchemaValidationError) as exc:
        raise exc.to_http_exception() from None
