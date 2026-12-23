"""One in-process orchestrator; personal AI contracts remain unchanged."""

import asyncio
from dataclasses import replace
import hmac
import json
import os
import queue
import threading
from collections import OrderedDict, deque
from time import monotonic

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from BE.chart_assistant import Message, parse_body
from BE.workspace_identity import workspace_owner
from .config import settings
from .groq import public_sources, stream_tokens
from .diagnostics import run_diagnostics
from .knowledge import inventory, intent, retrieve, REVISION
from .market import market_context
from .prompt import build_messages
from .models import cached_model, resolve_model
from BE.chart_assistant_analysis import screen_proposal

router = APIRouter(prefix="/trading-ai", tags=["trading-ai"])
_lock = threading.Lock()
_active = set()
_windows = OrderedDict()
_diagnostics_lock = threading.Lock()


STREAM_MODE_HEADER = "X-ZoneTrading-Stream"
STREAM_MODE_ENV = "ZONETRADING_AI_STREAM_MODE"
BUFFERED_HOST_SUFFIXES = (".trycloudflare.com",)


def buffered_events(request: Request) -> bool:
    """Whether /chat returns its SSE events as one complete response.

    Cloudflare quick tunnels do not support Server-Sent Events, so requests
    whose Host is a trycloudflare.com name are buffered automatically. A client
    may ask with ``X-ZoneTrading-Stream: buffered`` (or ``stream``), and the
    ``ZONETRADING_AI_STREAM_MODE`` runtime flag (``auto``|``stream``|``buffered``)
    overrides both. The event payloads are identical in either mode.
    """

    mode = os.getenv(STREAM_MODE_ENV, "auto").strip().lower()
    if mode in ("stream", "buffered"):
        return mode == "buffered"
    asked = (request.headers.get(STREAM_MODE_HEADER) or "").strip().lower()
    if asked in ("stream", "buffered"):
        return asked == "buffered"
    host = (request.headers.get("host") or "").split(":", 1)[0].strip().lower()
    return host.endswith(BUFFERED_HOST_SUFFIXES)


class TradingChat(BaseModel):
    model_config = ConfigDict(extra="forbid")
    messages: list[Message] = Field(min_length=1, max_length=20)
    context: dict = Field(default_factory=dict)


@router.get("/status")
def status(_owner=Depends(workspace_owner)):
    config = settings()
    return {
        "configured": bool(config.key),
        # Metadata only: never fetches the provider list on page load.
        "model": (
            config.model if config.model_override else (cached_model() or config.model)
        ),
        "modelSelection": "override" if config.model_override else "auto",
        "retrieval": "openmobius-bm25-local",
        "revision": REVISION,
        "capabilities": inventory(),
    }


@router.post("/diagnostics")
def diagnostics(
    token: str | None = Header(default=None, alias="X-ZoneTrading-Diagnostic-Token"),
):
    expected = os.getenv("TRADING_AI_DIAGNOSTIC_TOKEN", "").strip()
    if (
        len(expected) < 32
        or not token
        or not hmac.compare_digest(expected.encode(), token.encode())
    ):
        raise HTTPException(404, "Not Found")
    if not _diagnostics_lock.acquire(blocking=False):
        raise HTTPException(
            429,
            {
                "code": "trading_ai_diagnostic_busy",
                "message": "A diagnostic is already running",
            },
        )
    try:
        return run_diagnostics(settings())
    finally:
        _diagnostics_lock.release()


def reserve(owner, maximum):
    now = monotonic()
    with _lock:
        if owner in _active or len(_active) >= maximum:
            raise HTTPException(
                429,
                {
                    "code": "trading_ai_busy",
                    "message": "A trading AI request is already running; wait or stop it first",
                    "retryAfterSeconds": 2,
                },
            )
        window = _windows.setdefault(owner, deque())
        while window and now - window[0] > 60:
            window.popleft()
        if len(window) >= 20:
            raise HTTPException(
                429,
                {
                    "code": "provider_rate_limit",
                    "message": "Please slow down trading AI requests",
                    "retryAfterSeconds": 5,
                },
            )
        window.append(now)
        _windows.move_to_end(owner)
        while len(_windows) > 512:
            _windows.popitem(last=False)
        _active.add(owner)


def release(owner):
    with _lock:
        _active.discard(owner)


_TRUSTED_PROXY_HOSTS = frozenset({"127.0.0.1", "::1", "testclient"})


def _rate_limit_key(request: Request, owner) -> str:
    """ISS-25: Key guests by client IP so omitting cookies cannot bypass rate limits."""
    if getattr(owner, "authenticated", False):
        return str(owner.id)
    peer_host = request.client.host if request.client else "unknown"
    if peer_host in _TRUSTED_PROXY_HOSTS:
        forwarded = (request.headers.get("x-forwarded-for") or "").split(",", 1)[0].strip()
        if forwarded:
            return f"guest_ip:{forwarded}"
    return f"guest_ip:{peer_host}"


@router.post("/chat")
async def chat(request: Request, response: Response, owner=Depends(workspace_owner)):
    config = settings()
    if not config.key:
        raise HTTPException(
            503,
            {
                "code": "trading_ai_not_configured",
                "message": "ZoneTrading AI has not been configured by the server administrator",
            },
        )
    body = await parse_body(request, TradingChat)
    if (
        body.messages[-1].role != "user"
        or len(json.dumps(body.context)) > 260_000
        or sum(len(message.content) for message in body.messages) > 450_000
    ):
        raise HTTPException(413, "Trading AI context is too large or invalid")
    rl_key = _rate_limit_key(request, owner)
    reserve(rl_key, config.concurrency)
    cancelled = threading.Event()
    events = queue.Queue(maxsize=32)

    def emit(value):
        while not cancelled.is_set():
            try:
                events.put(value, timeout=0.5)
                return
            except queue.Full:
                continue

    def work():
        try:
            history = [message.model_dump() for message in body.messages]
            route = intent(history[-1]["content"], history[:-1])
            sources = retrieve(route, config.retrieval_limit)
            market = (
                market_context(body.context)
                if route["kind"] == "trading"
                else {"panes": []}
            )
            messages = build_messages(body, route, sources, market, config)
            model, selection = resolve_model(config)
            active = replace(config, model=model)
            sources = [
                source
                for source in sources
                if source["id"] in route.get("includedSources", [])
            ]
            emit(
                {
                    "type": "context",
                    "sources": public_sources(sources),
                    "schools": route["schools"],
                    "panes": len(market["panes"]),
                    "retrieval": "bm25-local",
                }
            )
            text = ""
            profile = "analysis" if route["kind"] == "trading" else "conversation"
            for token in stream_tokens(active, messages, cancelled, profile):
                if cancelled.is_set():
                    return
                text += token
                if len(text) > 220_000:
                    raise HTTPException(
                        502,
                        {
                            "code": "trading_ai_invalid_response",
                            "message": "AI response is too large",
                        },
                    )
                emit({"type": "delta", "text": token})
            if cancelled.is_set():
                return
            if not text.strip():
                raise HTTPException(
                    502,
                    {
                        "code": "trading_ai_invalid_response",
                        "message": "AI returned no answer",
                    },
                )
            # Existing frontend applies the strict drawing/Pine schema. Validate the
            # basic proposal here as well, before advertising a complete answer.
            value = json.loads(text)
            if (
                not isinstance(value, dict)
                or not isinstance(value.get("message"), str)
                or not value["message"].strip()
            ):
                raise ValueError("invalid proposal")
            value, rejected = screen_proposal(
                value, body.context, route.get("verifiedFacts")
            )
            if rejected:
                text = json.dumps(value, ensure_ascii=False)
            emit(
                {
                    "type": "done",
                    "text": text,
                    "sources": public_sources(sources),
                    "model": model,
                    "modelSelection": selection,
                    "rejectedDrawings": rejected,
                }
            )
        except HTTPException as error:
            detail = (
                error.detail
                if isinstance(error.detail, dict)
                else {
                    "code": "trading_ai_failed",
                    "message": "Trading AI request failed",
                }
            )
            emit({"type": "error", "status": error.status_code, **detail})
        except Exception:
            # No exception repr/body: it could contain a credential or provider data.
            emit(
                {
                    "type": "error",
                    "status": 502,
                    "code": "trading_ai_invalid_response",
                    "message": "Trading AI could not complete this response",
                }
            )
        finally:
            release(rl_key)
            emit(None)

    async def response_stream():
        task = asyncio.create_task(asyncio.to_thread(work))
        started = monotonic()
        try:
            while True:
                if await request.is_disconnected():
                    break
                if monotonic() - started > 75:
                    yield "data: " + json.dumps(
                        {
                            "type": "error",
                            "status": 504,
                            "code": "provider_timeout",
                            "message": "Trading AI request timed out",
                        }
                    ) + "\n\n"
                    break
                try:
                    value = await asyncio.to_thread(events.get, True, 2)
                except queue.Empty:
                    yield ": keepalive\n\n"
                    continue
                if value is None:
                    break
                yield "data: " + json.dumps(value, ensure_ascii=False) + "\n\n"
        finally:
            cancelled.set()
            # A bounded socket read may finish after disconnect; its result is ignored.
            task.add_done_callback(
                lambda finished: None if finished.cancelled() else finished.exception()
            )

    if buffered_events(request):
        # Quick tunnels do not support SSE: send the same event body at once.
        chunks = [
            chunk async for chunk in response_stream() if not chunk.startswith(":")
        ]
        complete = Response(
            "".join(chunks),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache, no-store",
                STREAM_MODE_HEADER: "buffered",
            },
        )
        complete.raw_headers.extend(
            (name, value)
            for name, value in response.raw_headers
            if name.lower() == b"set-cookie"
        )
        return complete

    stream = StreamingResponse(
        response_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-store", "X-Accel-Buffering": "no"},
    )
    stream.raw_headers.extend(
        (name, value)
        for name, value in response.raw_headers
        if name.lower() == b"set-cookie"
    )
    return stream
