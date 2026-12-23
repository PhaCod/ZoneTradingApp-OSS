"""Internal AI Agent chat service with multi-round tool-calling loop and SSE events."""

from __future__ import annotations

import json
import time
from typing import Any, Iterator

from fastapi import HTTPException

from BE.agent_proposals import redact_secrets
from BE.internal_agent.context_budget import trim_messages
from BE.internal_agent.context_store import AgentContextStore
from BE.internal_agent.conversation_store import ConversationStore, to_llm_messages
from BE.internal_agent.tools import ChatTools

MAX_TOOL_ROUNDS = 40

DEFAULT_SYSTEM_PROMPT = (
    "You are ZoneTrading's internal trading & Pine Script AI assistant. "
    "Use the provided tools to inspect market candles, verified SMC/ICT market facts, "
    "portfolio state, validate/backtest Pine Script v6 strategies, execute risk-checked "
    "paper orders, or create pending live-order / portfolio-adjustment proposals for "
    "human approval. Never fabricate prices, levels, or backtest results—always rely "
    "on tool outputs. Live orders are never executed directly; always propose them."
)


def format_sse(event: str, data: dict[str, Any]) -> str:
    """Format a single Server-Sent Event frame."""
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False, default=str)}\n\n"


def _resolve_default_llm(owner_id: str) -> Any:
    """Lazily import ``BE.llm`` only when ``resolved_llm`` is not injected."""
    try:
        from BE.llm import resolve_llm  # type: ignore[import-not-found]
    except Exception as exc:
        raise RuntimeError(
            "No resolved_llm was supplied and BE.llm.resolve_llm is unavailable."
        ) from exc
    return resolve_llm(owner_id)


def _normalize_tool_call(tc: Any) -> dict[str, Any]:
    if isinstance(tc, dict):
        tc_id = str(tc.get("id") or "")
        fn = tc.get("function")
        if isinstance(fn, dict):
            name = str(fn.get("name") or "")
            raw_args = fn.get("arguments", {})
        else:
            name = str(tc.get("name") or "")
            raw_args = tc.get("arguments", {})
    else:
        tc_id = str(getattr(tc, "id", "") or "")
        name = str(getattr(tc, "name", "") or "")
        raw_args = getattr(tc, "arguments", {})

    if isinstance(raw_args, str):
        try:
            args_dict = json.loads(raw_args) if raw_args.strip() else {}
        except ValueError:
            args_dict = {}
        args_str = raw_args
    elif isinstance(raw_args, dict):
        args_dict = raw_args
        args_str = json.dumps(raw_args, ensure_ascii=False, default=str)
    else:
        args_dict = {}
        args_str = "{}"

    return {
        "id": tc_id,
        "name": name,
        "arguments": args_dict,
        "openai": {
            "id": tc_id,
            "type": "function",
            "function": {"name": name, "arguments": args_str},
        },
    }


def _extract_usage(response: Any) -> dict[str, int]:
    usage = getattr(response, "usage", None)
    if usage is None and isinstance(response, dict):
        usage = response.get("usage")
    if usage is None:
        return {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}
    if isinstance(usage, dict):
        prompt = int(usage.get("prompt_tokens", 0) or 0)
        completion = int(usage.get("completion_tokens", 0) or 0)
        total = int(usage.get("total_tokens", prompt + completion) or 0)
        return {
            "prompt_tokens": prompt,
            "completion_tokens": completion,
            "total_tokens": total,
        }
    prompt = int(getattr(usage, "prompt_tokens", 0) or 0)
    completion = int(getattr(usage, "completion_tokens", 0) or 0)
    total = int(getattr(usage, "total_tokens", prompt + completion) or 0)
    return {
        "prompt_tokens": prompt,
        "completion_tokens": completion,
        "total_tokens": total,
    }


def _summarize_tool_result(tool_name: str, result: dict[str, Any]) -> str:
    if not result.get("ok"):
        return f"{tool_name} failed: {result.get('error', 'unknown error')}"
    data = result.get("data") if isinstance(result.get("data"), dict) else result
    if tool_name == "get_candles":
        return f"Fetched {data.get('count', 0)} candles for {data.get('symbol', '?')} ({data.get('timeframe', '?')})"
    if tool_name == "get_verified_market_facts":
        return f"Verified market facts for {data.get('symbol', '?')} ({data.get('candleCount', 0)} candles)"
    if tool_name == "validate_pine":
        errors = (data.get("diagnostics") or {}).get("errors", [])
        return f"Pine validation ok={data.get('ok')} ({len(errors)} errors)"
    if tool_name == "run_backtest":
        metrics = data.get("metrics") or {}
        return f"Backtest finished: trades={metrics.get('totalTrades', '?')}, netProfit={metrics.get('netProfit', '?')}"
    if tool_name == "save_strategy":
        return f"Saved strategy {data.get('name', '?')} (rev {data.get('revision', 1)})"
    if tool_name == "get_portfolio_summary":
        paper = data.get("paper") or {}
        return f"Portfolio summary: paper balance={paper.get('balance', '?')}, pending proposals={data.get('pendingProposalsCount', 0)}"
    if tool_name == "place_paper_order":
        return f"Paper order #{data.get('order', '?')} executed at {data.get('price', '?')}"
    if tool_name in {"propose_live_order", "propose_portfolio_adjustment"}:
        return f"Created pending proposal {data.get('id', '?')} ({data.get('status', 'pending')})"
    return f"Completed {tool_name}"


def _build_system_message(
    base_prompt: str, chart_context: dict[str, Any] | None
) -> dict[str, Any]:
    if not chart_context:
        return {"role": "system", "content": base_prompt}
    safe_ctx = redact_secrets(chart_context)
    summary_parts: list[str] = []
    if safe_ctx.get("symbol"):
        summary_parts.append(f"Active symbol: {safe_ctx['symbol']}")
    if safe_ctx.get("timeframe"):
        summary_parts.append(f"Active timeframe: {safe_ctx['timeframe']}")
    if safe_ctx.get("workspaceId"):
        summary_parts.append(f"Workspace ID: {safe_ctx['workspaceId']}")
    if not summary_parts:
        return {"role": "system", "content": base_prompt}
    return {
        "role": "system",
        "content": f"{base_prompt}\n\nCurrent chart context: " + "; ".join(summary_parts) + ".",
    }


def _invoke_llm_turn(
    client: Any,
    messages: list[dict[str, Any]],
    *,
    tools: list[dict[str, Any]] | None,
    temperature: float = 0.2,
    max_tokens: int = 2048,
) -> Iterator[tuple[str, Any]]:
    """Yield ``("delta", text)`` chunks and finally ``("done", response)``."""
    stream_fn = getattr(client, "chat_stream", None)
    if callable(stream_fn):
        try:
            final_response = None
            for ev in stream_fn(
                messages,
                tools=tools,
                temperature=temperature,
                max_tokens=max_tokens,
            ):
                kind = getattr(ev, "kind", None)
                if kind is None and isinstance(ev, dict):
                    kind = ev.get("kind")
                if kind == "delta":
                    delta = getattr(ev, "delta", None)
                    if delta is None and isinstance(ev, dict):
                        delta = ev.get("delta", "")
                    if delta:
                        yield ("delta", str(delta))
                elif kind == "done":
                    final_response = getattr(ev, "response", None)
                    if final_response is None and isinstance(ev, dict):
                        final_response = ev.get("response")
            if final_response is not None:
                yield ("done", final_response)
                return
        except NotImplementedError:
            pass

    response = client.chat(
        messages,
        tools=tools,
        temperature=temperature,
        max_tokens=max_tokens,
    )
    yield ("done", response)


class AgentChatService:
    """Orchestrates multi-round LLM tool-calling, context trimming, persistence, and SSE."""

    MAX_TOOL_ROUNDS = MAX_TOOL_ROUNDS

    def __init__(
        self,
        *,
        conversation_store: ConversationStore | None = None,
        context_store: AgentContextStore | None = None,
        tools: ChatTools | None = None,
        max_tool_rounds: int | None = None,
        system_prompt: str = DEFAULT_SYSTEM_PROMPT,
        reserve_output_tokens: int = 2048,
        tool_schema_tokens: int = 1200,
    ) -> None:
        self.conversation_store = conversation_store or ConversationStore()
        self.context_store = context_store or (
            tools.context_store if tools is not None else AgentContextStore()
        )
        self.tools = tools or ChatTools(self.context_store)
        self.max_tool_rounds = (
            max(1, int(max_tool_rounds))
            if max_tool_rounds is not None
            else self.MAX_TOOL_ROUNDS
        )
        self.system_prompt = system_prompt
        self.reserve_output_tokens = reserve_output_tokens
        self.tool_schema_tokens = tool_schema_tokens

    def stream_message(
        self,
        owner_id: str,
        principal: Any,
        session_id: str | None,
        user_message: str,
        *,
        resolved_llm: Any = None,
        chart_context: dict[str, Any] | None = None,
        tool_call_id: str | None = None,
    ) -> Iterator[dict[str, Any]]:
        """Run a full user turn and yield ordered SSE event dicts."""
        yield {
            "event": "status",
            "data": {
                "phase": "resolving_llm",
                "round": 0,
                "maxRounds": self.max_tool_rounds,
            },
        }

        llm = resolved_llm if resolved_llm is not None else _resolve_default_llm(owner_id)
        client = llm.client
        context_window = int(getattr(llm, "context_window", 32768) or 32768)

        # Ensure owner-scoped conversation session exists.
        existing_session = (
            self.conversation_store.get_session(owner_id, session_id)
            if session_id
            else None
        )
        if existing_session is not None:
            active_session_id = existing_session["id"]
        else:
            title_seed = " ".join(str(user_message or "").split())[:80] or "New Chat"
            created = self.conversation_store.create_session(
                owner_id,
                title=title_seed,
                session_id=session_id,
            )
            active_session_id = created["id"]
            existing_session = created

        # Resume cleanly if the session is waiting for a clarification answer.
        pending_question = (
            existing_session.get("pendingQuestion")
            if existing_session.get("status") == "waiting_for_user"
            else None
        )
        if isinstance(pending_question, dict) and pending_question.get("toolCallId"):
            expected_tc_id = str(pending_question["toolCallId"])
            if tool_call_id is not None and tool_call_id != expected_tc_id:
                raise HTTPException(
                    status_code=409,
                    detail={
                        "code": "TOOL_CALL_ID_MISMATCH",
                        "message": (
                            f"Session '{active_session_id}' is waiting for toolCallId "
                            f"'{expected_tc_id}', not '{tool_call_id}'."
                        ),
                        "expectedToolCallId": expected_tc_id,
                    },
                )
            answer_payload = json.dumps(
                {
                    "ok": True,
                    "answer": str(user_message),
                    "field": pending_question.get("field"),
                    "question": pending_question.get("question"),
                },
                ensure_ascii=False,
            )
            self.conversation_store.append_message(
                owner_id,
                active_session_id,
                "tool",
                answer_payload,
                tool_call_id=expected_tc_id,
                tool_name="ask_user_clarification",
                metadata={"resumedFromUser": True},
            )
            self.conversation_store.clear_waiting_for_user(owner_id, active_session_id)
        else:
            self.conversation_store.append_message(
                owner_id,
                active_session_id,
                "user",
                user_message,
            )

        persisted = self.conversation_store.list_messages(owner_id, active_session_id)
        messages: list[dict[str, Any]] = [
            _build_system_message(self.system_prompt, chart_context),
            *to_llm_messages(persisted),
        ]

        tool_schemas = self.tools.get_schemas(
            principal=principal, chart_context=chart_context
        )

        total_usage = {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}
        tools_executed: list[str] = []
        rounds_used = 0
        final_content = ""
        reached_cap = True

        for round_idx in range(1, self.max_tool_rounds + 1):
            rounds_used = round_idx
            yield {
                "event": "status",
                "data": {
                    "phase": "thinking",
                    "round": round_idx,
                    "maxRounds": self.max_tool_rounds,
                },
            }

            trimmed = trim_messages(
                messages,
                context_window=context_window,
                reserve_output_tokens=self.reserve_output_tokens,
                tool_schema_tokens=self.tool_schema_tokens if tool_schemas else 0,
            )

            buffered_deltas: list[str] = []
            response = None
            for ev_kind, payload in _invoke_llm_turn(
                client,
                trimmed,
                tools=tool_schemas or None,
                max_tokens=self.reserve_output_tokens,
            ):
                if ev_kind == "delta":
                    buffered_deltas.append(payload)
                elif ev_kind == "done":
                    response = payload

            usage = _extract_usage(response)
            for key in total_usage:
                total_usage[key] += usage[key]

            raw_tool_calls = getattr(response, "tool_calls", None) or []
            if raw_tool_calls:
                normalized_calls = [_normalize_tool_call(tc) for tc in raw_tool_calls]
                openai_tool_calls = [item["openai"] for item in normalized_calls]
                assistant_text = str(getattr(response, "content", "") or "")

                messages.append(
                    {
                        "role": "assistant",
                        "content": assistant_text,
                        "tool_calls": openai_tool_calls,
                    }
                )
                self.conversation_store.append_message(
                    owner_id,
                    active_session_id,
                    "assistant",
                    assistant_text,
                    tool_calls=openai_tool_calls,
                )

                clarification_calls = [
                    tc for tc in normalized_calls if tc["name"] == "ask_user_clarification"
                ]
                other_calls = [
                    tc for tc in normalized_calls if tc["name"] != "ask_user_clarification"
                ]

                for tc in other_calls:
                    safe_args = redact_secrets(tc["arguments"])
                    yield {
                        "event": "trace",
                        "data": {
                            "status": "running",
                            "tool": tc["name"],
                            "toolCallId": tc["id"],
                            "args": safe_args,
                            "durationMs": 0,
                            "summary": f"Running {tc['name']}",
                        },
                    }
                    started = time.perf_counter()
                    tool_result = self.tools.execute(
                        tc["name"],
                        tc["arguments"],
                        owner_id=owner_id,
                        principal=principal,
                        chart_context=chart_context,
                    )
                    duration_ms = int(round((time.perf_counter() - started) * 1000))
                    tools_executed.append(tc["name"])

                    yield {
                        "event": "trace",
                        "data": {
                            "status": "completed" if tool_result.get("ok") else "error",
                            "tool": tc["name"],
                            "toolCallId": tc["id"],
                            "args": safe_args,
                            "durationMs": duration_ms,
                            "summary": _summarize_tool_result(tc["name"], tool_result),
                        },
                    }

                    tool_json = json.dumps(tool_result, ensure_ascii=False, default=str)
                    messages.append(
                        {
                            "role": "tool",
                            "tool_call_id": tc["id"],
                            "name": tc["name"],
                            "content": tool_json,
                        }
                    )
                    self.conversation_store.append_message(
                        owner_id,
                        active_session_id,
                        "tool",
                        tool_json,
                        tool_call_id=tc["id"],
                        tool_name=tc["name"],
                    )

                if clarification_calls:
                    # Coalesce any duplicate clarification tool calls in the same turn so
                    # OpenAI tool-call ordering has zero orphaned tool_call_ids on resume.
                    for extra in clarification_calls[1:]:
                        coalesced_json = json.dumps(
                            {
                                "ok": False,
                                "skipped": True,
                                "reason": "coalesced_into_first_clarification",
                            },
                            ensure_ascii=False,
                        )
                        messages.append(
                            {
                                "role": "tool",
                                "tool_call_id": extra["id"],
                                "name": extra["name"],
                                "content": coalesced_json,
                            }
                        )
                        self.conversation_store.append_message(
                            owner_id,
                            active_session_id,
                            "tool",
                            coalesced_json,
                            tool_call_id=extra["id"],
                            tool_name=extra["name"],
                        )

                    primary = clarification_calls[0]
                    safe_args = redact_secrets(primary["arguments"])
                    raw_options = safe_args.get("options")
                    pending_question = {
                        "toolCallId": primary["id"],
                        "question": str(safe_args.get("question") or "").strip(),
                        "field": safe_args.get("field"),
                        "options": list(raw_options) if isinstance(raw_options, list) else [],
                        "reason": safe_args.get("reason"),
                    }
                    self.conversation_store.set_waiting_for_user(
                        owner_id, active_session_id, pending_question
                    )
                    yield {
                        "event": "question",
                        "data": {
                            "sessionId": active_session_id,
                            **pending_question,
                        },
                    }
                    yield {
                        "event": "status",
                        "data": {
                            "phase": "waiting_for_user",
                            "round": round_idx,
                            "maxRounds": self.max_tool_rounds,
                            "sessionId": active_session_id,
                            "toolCallId": primary["id"],
                        },
                    }
                    return
                continue

            # No tool calls: this is the final assistant answer.
            reached_cap = False
            final_content = str(
                getattr(response, "content", "") or "".join(buffered_deltas)
            )
            if buffered_deltas:
                for delta in buffered_deltas:
                    yield {"event": "chunk", "data": {"delta": delta}}
            elif final_content:
                yield {"event": "chunk", "data": {"delta": final_content}}
            break

        if reached_cap:
            yield {
                "event": "status",
                "data": {
                    "phase": "synthesizing",
                    "round": self.max_tool_rounds,
                    "maxRounds": self.max_tool_rounds,
                },
            }
            trimmed = trim_messages(
                messages,
                context_window=context_window,
                reserve_output_tokens=self.reserve_output_tokens,
                tool_schema_tokens=0,
            )
            synth_deltas: list[str] = []
            synth_response = None
            for ev_kind, payload in _invoke_llm_turn(
                client,
                trimmed,
                tools=None,
                max_tokens=self.reserve_output_tokens,
            ):
                if ev_kind == "delta":
                    synth_deltas.append(payload)
                    yield {"event": "chunk", "data": {"delta": payload}}
                elif ev_kind == "done":
                    synth_response = payload

            synth_usage = _extract_usage(synth_response)
            for key in total_usage:
                total_usage[key] += synth_usage[key]

            final_content = str(
                getattr(synth_response, "content", "") or "".join(synth_deltas)
            )
            if not synth_deltas and final_content:
                yield {"event": "chunk", "data": {"delta": final_content}}

        saved_msg = self.conversation_store.append_message(
            owner_id,
            active_session_id,
            "assistant",
            final_content,
            metadata={
                "toolsExecuted": tools_executed,
                "rounds": rounds_used,
                "usage": total_usage,
                "provider": getattr(llm, "provider", None),
                "model": getattr(llm, "model", None),
            },
        )

        yield {
            "event": "complete",
            "data": {
                "sessionId": active_session_id,
                "messageId": saved_msg["id"],
                "content": final_content,
                "toolsExecuted": tools_executed,
                "rounds": rounds_used,
                "usage": total_usage,
            },
        }
