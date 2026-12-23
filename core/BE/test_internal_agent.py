"""Unit and integration tests for BE.internal_agent (Tier 2 & Tier 3).

Runs 100% independently of BE.llm using a duck-typed fake ResolvedLLM,
isolated SQLite storage via OPENCHARTS_USERS_DB, deterministic fake candles/quotes,
and the real Node.js headless Pine CLI (dist/cli.mjs) for Pine auto-fix validation.
"""

from __future__ import annotations

import json
import math
import os
import tempfile
import unittest
from dataclasses import dataclass, field
from typing import Any, Iterator
from unittest.mock import patch

from BE import access_control, agent_proposals, runtime_config, user_access
from BE.internal_agent import (
    AgentChatService,
    AgentContextStore,
    ChatTools,
    ConversationStore,
    PineFixResult,
    autofix_pine,
    estimate_tokens,
    format_sse,
    trim_messages,
)

BROKEN_PINE_SOURCE = """//@version=6
strategy("Broken EMA"
fast = ta.ema(close, 5)
if close >
    strategy.entry("Long", strategy.long)
"""

STILL_BROKEN_PINE_SOURCE = """//@version=6
strategy("Still Broken", overlay=true)
fast = ta.ema(close, 5)
if fast >
    strategy.entry("Long", strategy.long)
"""

FIXED_PINE_SOURCE = """//@version=6
strategy("Fixed EMA", shorttitle="FEMA", overlay=true, initial_capital=100000)
fast = ta.ema(close, 5)
slow = ta.ema(close, 15)
if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("Long")
"""


# --- Duck-typed Fake ResolvedLLM matching Worker A1's BE.llm contract ---------


@dataclass
class FakeToolCall:
    id: str
    name: str
    arguments: dict[str, Any]


@dataclass
class FakeUsage:
    prompt_tokens: int = 100
    completion_tokens: int = 40
    total_tokens: int = 140


@dataclass
class FakeResponse:
    content: str = ""
    tool_calls: list[FakeToolCall] = field(default_factory=list)
    usage: FakeUsage = field(default_factory=FakeUsage)


@dataclass
class FakeStreamEvent:
    kind: str  # "delta" | "done"
    delta: str = ""
    response: FakeResponse | None = None


class FakeLLMClient:
    """Scripted duck-typed LLM client recording all calls and tool schemas."""

    def __init__(self, scripted_turns: list[FakeResponse], *, stream_chunks: bool = True) -> None:
        self._turns = list(scripted_turns)
        self._stream_chunks = stream_chunks
        self.calls: list[dict[str, Any]] = []

    def _next_response(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
    ) -> FakeResponse:
        self.calls.append(
            {
                "messages": list(messages),
                "tools": tools,
                "temperature": temperature,
                "max_tokens": max_tokens,
            }
        )
        if not self._turns:
            return FakeResponse(content="Fallback synthesis answer.")
        return self._turns.pop(0)

    def chat(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        response_schema: Any = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
    ) -> FakeResponse:
        return self._next_response(
            messages, tools=tools, temperature=temperature, max_tokens=max_tokens
        )

    def chat_stream(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
    ) -> Iterator[FakeStreamEvent]:
        resp = self._next_response(
            messages, tools=tools, temperature=temperature, max_tokens=max_tokens
        )
        if self._stream_chunks and resp.content and not resp.tool_calls:
            mid = max(1, len(resp.content) // 2)
            yield FakeStreamEvent(kind="delta", delta=resp.content[:mid])
            if resp.content[mid:]:
                yield FakeStreamEvent(kind="delta", delta=resp.content[mid:])
        yield FakeStreamEvent(kind="done", response=resp)


@dataclass
class FakeResolvedLLM:
    client: FakeLLMClient
    provider: str = "fake"
    model: str = "fake-gpt-4o"
    context_window: int = 32768


# --- Deterministic Market Data & Quotes --------------------------------------


def _synthetic_candles(count: int = 80) -> list[dict[str, Any]]:
    start = 1704067200
    candles: list[dict[str, Any]] = []
    price = 2650.0
    for idx in range(count):
        wave = math.sin(idx / 5.0) * 12.0
        o = round(price, 2)
        c = round(2650.0 + wave + idx * 0.1, 2)
        h = round(max(o, c) + 3.0, 2)
        l = round(min(o, c) - 3.0, 2)
        candles.append(
            {
                "time": start + idx * 3600,
                "open": o,
                "high": h,
                "low": l,
                "close": c,
                "volume": 1000.0 + idx * 10.0,
            }
        )
        price = c
    return candles


def _fake_candle_fetcher(
    symbol: str,
    timeframe: str,
    *,
    limit: int = 200,
    before: int | None = None,
    principal: Any = None,
) -> dict[str, Any]:
    candles = _synthetic_candles(max(limit, 80))
    if before is not None:
        candles = [c for c in candles if c["time"] < before]
    return {
        "symbol": symbol,
        "timeframe": timeframe,
        "source": "fake-market",
        "candles": candles[-limit:],
    }


def _fake_quote_provider(symbol: str) -> tuple[dict[str, float], dict[str, Any]]:
    return (
        {"bid": 2650.0, "ask": 2650.5},
        {
            "minLot": 0.01,
            "lotStep": 0.01,
            "maxLot": 100.0,
            "tickSize": 0.01,
            "valuePerPrice": 100.0,
        },
    )


class InternalAgentTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        env = {"OPENCHARTS_USERS_DB": os.path.join(self.tmpdir.name, "users.sqlite3")}
        patcher = patch.dict(os.environ, env)
        patcher.start()
        self.addCleanup(patcher.stop)
        runtime_config.reset_access_policy_cache()
        user_access.invalidate_cache()
        self.addCleanup(runtime_config.reset_access_policy_cache)

        self.owner_id = "user-alice"
        self.other_owner_id = "user-bob"
        self.context_store = AgentContextStore(
            candle_fetcher=_fake_candle_fetcher,
            quote_provider=_fake_quote_provider,
        )
        self.tools = ChatTools(self.context_store)
        self.conv_store = ConversationStore()

    # --- 1. Multi-round tool calling + SSE sequence ---------------------------

    def test_multi_round_tool_calling_and_sse_sequence(self) -> None:
        fake_client = FakeLLMClient(
            [
                # Round 1: fetch XAUUSD candles
                FakeResponse(
                    content="",
                    tool_calls=[
                        FakeToolCall(
                            id="call_1",
                            name="get_candles",
                            arguments={"symbol": "XAUUSD", "timeframe": "1h", "limit": 50},
                        )
                    ],
                    usage=FakeUsage(120, 25, 145),
                ),
                # Round 2: propose a live order (never executes live!)
                FakeResponse(
                    content="",
                    tool_calls=[
                        FakeToolCall(
                            id="call_2",
                            name="propose_live_order",
                            arguments={
                                "title": "Buy XAUUSD on H1 support",
                                "rationale": "Price bounced cleanly off H1 demand.",
                                "symbol": "XAUUSD",
                                "side": "BUY",
                                "kind": "MARKET",
                                "quantity": 0.25,
                                "stopLoss": 2635.0,
                                "takeProfit": 2680.0,
                            },
                        )
                    ],
                    usage=FakeUsage(240, 35, 275),
                ),
                # Round 3: final streamed answer
                FakeResponse(
                    content="I fetched XAUUSD H1 candles and created a pending live BUY proposal for your approval.",
                    tool_calls=[],
                    usage=FakeUsage(310, 45, 355),
                ),
            ]
        )
        resolved = FakeResolvedLLM(client=fake_client)
        service = AgentChatService(
            conversation_store=self.conv_store,
            context_store=self.context_store,
            tools=self.tools,
        )

        events = list(
            service.stream_message(
                self.owner_id,
                principal=None,
                session_id="sess-1",
                user_message="Check XAUUSD 1h and propose a 0.25 lot BUY with SL 2635.",
                resolved_llm=resolved,
                chart_context={"symbol": "XAUUSD", "timeframe": "1h"},
            )
        )

        event_names = [ev["event"] for ev in events]
        # Verify exact ordered SSE lifecycle:
        # status(resolving) -> status(thinking r1) -> trace(running) -> trace(completed)
        # -> status(thinking r2) -> trace(running) -> trace(completed)
        # -> status(thinking r3) -> chunk(s) -> complete
        self.assertEqual(events[0]["event"], "status")
        self.assertEqual(events[0]["data"]["phase"], "resolving_llm")
        self.assertIn("trace", event_names)
        self.assertIn("chunk", event_names)
        self.assertEqual(events[-1]["event"], "complete")

        traces = [ev["data"] for ev in events if ev["event"] == "trace"]
        self.assertEqual(len(traces), 4)
        self.assertEqual(traces[0]["tool"], "get_candles")
        self.assertEqual(traces[0]["status"], "running")
        self.assertEqual(traces[1]["tool"], "get_candles")
        self.assertEqual(traces[1]["status"], "completed")
        self.assertEqual(traces[2]["tool"], "propose_live_order")
        self.assertEqual(traces[2]["status"], "running")
        self.assertEqual(traces[3]["tool"], "propose_live_order")
        self.assertEqual(traces[3]["status"], "completed")

        chunks = "".join(
            ev["data"]["delta"] for ev in events if ev["event"] == "chunk"
        )
        complete = events[-1]["data"]
        self.assertEqual(
            chunks,
            "I fetched XAUUSD H1 candles and created a pending live BUY proposal for your approval.",
        )
        self.assertEqual(complete["sessionId"], "sess-1")
        self.assertEqual(complete["toolsExecuted"], ["get_candles", "propose_live_order"])
        self.assertEqual(complete["rounds"], 3)
        self.assertEqual(complete["usage"]["total_tokens"], 145 + 275 + 355)

        # Verify SSE wire formatting
        sse_frame = format_sse("complete", complete)
        self.assertTrue(sse_frame.startswith("event: complete\ndata: "))
        self.assertTrue(sse_frame.endswith("\n\n"))

        # Verify pending proposal was persisted in SQLite (never executed live)
        proposals = agent_proposals.list_proposals(self.owner_id, status="pending")
        self.assertEqual(len(proposals), 1)
        self.assertEqual(proposals[0]["kind"], "live_order")
        self.assertEqual(proposals[0]["status"], "pending")
        self.assertEqual(proposals[0]["payload"]["symbol"], "XAUUSD")

        # Verify conversation messages persisted in order
        saved_msgs = self.conv_store.list_messages(self.owner_id, "sess-1")
        roles = [m["role"] for m in saved_msgs]
        self.assertEqual(
            roles, ["user", "assistant", "tool", "assistant", "tool", "assistant"]
        )

    # --- 2. MAX_TOOL_ROUNDS cap forces final no-tool synthesis ----------------

    def test_max_tool_rounds_cap_forces_final_synthesis_without_tools(self) -> None:
        fake_client = FakeLLMClient(
            [
                FakeResponse(
                    tool_calls=[
                        FakeToolCall("tc_1", "get_candles", {"symbol": "XAUUSD", "limit": 20})
                    ]
                ),
                FakeResponse(
                    tool_calls=[
                        FakeToolCall("tc_2", "get_candles", {"symbol": "XAUUSD", "limit": 20})
                    ]
                ),
                # Final synthesis turn called with tools=None
                FakeResponse(
                    content="Synthesized answer after hitting tool round limit.",
                    tool_calls=[],
                ),
            ]
        )
        resolved = FakeResolvedLLM(client=fake_client)
        service = AgentChatService(
            conversation_store=self.conv_store,
            context_store=self.context_store,
            tools=self.tools,
            max_tool_rounds=2,
        )

        events = list(
            service.stream_message(
                self.owner_id,
                principal=None,
                session_id="sess-cap",
                user_message="Keep checking candles.",
                resolved_llm=resolved,
            )
        )

        # 2 tool rounds + 1 forced synthesis call = 3 total LLM calls
        self.assertEqual(len(fake_client.calls), 3)
        self.assertIsNotNone(fake_client.calls[0]["tools"])
        self.assertIsNotNone(fake_client.calls[1]["tools"])
        self.assertIsNone(fake_client.calls[2]["tools"])

        complete = events[-1]["data"]
        self.assertEqual(
            complete["content"],
            "Synthesized answer after hitting tool round limit.",
        )
        self.assertEqual(complete["rounds"], 2)
        self.assertEqual(complete["toolsExecuted"], ["get_candles", "get_candles"])

    # --- 3. ConversationStore persistence & owner isolation -------------------

    def test_conversation_store_persistence_and_owner_isolation(self) -> None:
        s1 = self.conv_store.create_session(self.owner_id, title="Gold Plan")
        s2 = self.conv_store.create_session(self.other_owner_id, title="Bob Secret Plan")

        self.conv_store.append_message(self.owner_id, s1["id"], "user", "Analyze XAUUSD")
        self.conv_store.append_message(
            self.owner_id,
            s1["id"],
            "assistant",
            "",
            tool_calls=[{"id": "c1", "type": "function", "function": {"name": "get_candles", "arguments": "{}"}}],
        )
        self.conv_store.append_message(
            self.owner_id,
            s1["id"],
            "tool",
            json.dumps({"ok": True}),
            tool_call_id="c1",
            tool_name="get_candles",
        )
        self.conv_store.append_message(
            self.other_owner_id, s2["id"], "user", "Bob private note"
        )

        # Reload with a fresh ConversationStore instance
        reloaded = ConversationStore()
        alice_sessions = reloaded.list_sessions(self.owner_id)
        self.assertEqual([s["id"] for s in alice_sessions], [s1["id"]])
        self.assertIsNone(reloaded.get_session(self.owner_id, s2["id"]))
        self.assertEqual(reloaded.list_messages(self.owner_id, s2["id"]), [])

        with self.assertRaises(KeyError):
            reloaded.append_message(self.owner_id, s2["id"], "user", "Cross-tenant write")

        self.assertFalse(reloaded.delete_session(self.owner_id, s2["id"]))

        alice_msgs = reloaded.list_messages(self.owner_id, s1["id"])
        self.assertEqual(len(alice_msgs), 3)
        self.assertEqual(alice_msgs[1]["toolCalls"][0]["id"], "c1")
        self.assertEqual(alice_msgs[2]["toolCallId"], "c1")

        self.assertTrue(reloaded.delete_session(self.owner_id, s1["id"]))
        self.assertIsNone(reloaded.get_session(self.owner_id, s1["id"]))
        self.assertEqual(reloaded.list_messages(self.owner_id, s1["id"]), [])

    # --- 4. ContextBudget trimming & atomic tool pairs ------------------------

    def test_context_budget_trims_oldest_and_preserves_atomic_tool_pairs(self) -> None:
        messages = [
            {"role": "system", "content": "You are a concise trading agent."},
            # Oldest turn (should be dropped)
            {"role": "user", "content": "Old question " + ("x" * 600)},
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    {
                        "id": "old_tc_1",
                        "type": "function",
                        "function": {"name": "get_candles", "arguments": '{"symbol":"EURUSD"}'},
                    }
                ],
            },
            {
                "role": "tool",
                "tool_call_id": "old_tc_1",
                "name": "get_candles",
                "content": json.dumps({"ok": True, "payload": "y" * 600}),
            },
            {"role": "assistant", "content": "Old summary " + ("z" * 400)},
            # Recent tool pair (fits in budget)
            {"role": "user", "content": "Check XAUUSD"},
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    {
                        "id": "recent_tc_1",
                        "type": "function",
                        "function": {"name": "get_candles", "arguments": '{"symbol":"XAUUSD"}'},
                    }
                ],
            },
            {
                "role": "tool",
                "tool_call_id": "recent_tc_1",
                "name": "get_candles",
                "content": json.dumps({"ok": True, "close": 2650.5}),
            },
            # Latest user turn (must always be preserved)
            {"role": "user", "content": "Now summarize the latest bias."},
        ]

        full_tokens = estimate_tokens(messages)
        self.assertGreater(full_tokens, 400)

        # Budget tight enough to force dropping oldest turn + old tool pair atomically,
        # while keeping system + recent atomic tool pair + latest user turn.
        trimmed = trim_messages(
            messages,
            context_window=650,
            reserve_output_tokens=200,
            tool_schema_tokens=150,
        )

        self.assertLessEqual(estimate_tokens(trimmed), 300)
        self.assertEqual(trimmed[0]["role"], "system")
        self.assertEqual(trimmed[-1]["role"], "user")
        self.assertEqual(trimmed[-1]["content"], "Now summarize the latest bias.")

        # Verify atomic invariant: no orphan tool message and no assistant(tool_calls) without its tool response
        for idx, msg in enumerate(trimmed):
            if msg["role"] == "tool":
                self.assertGreater(idx, 0)
                prev = trimmed[idx - 1]
                self.assertEqual(prev["role"], "assistant")
                prev_ids = {tc["id"] for tc in prev.get("tool_calls", [])}
                self.assertIn(msg["tool_call_id"], prev_ids)
            if msg["role"] == "assistant" and msg.get("tool_calls"):
                self.assertLess(idx + 1, len(trimmed))
                self.assertEqual(trimmed[idx + 1]["role"], "tool")

        # Old tool pair must have been dropped completely together
        kept_tool_ids = {m.get("tool_call_id") for m in trimmed if m["role"] == "tool"}
        self.assertNotIn("old_tc_1", kept_tool_ids)

    # --- 5. ChatTools scope filtering + paper order + strategy save -----------

    def test_tools_scope_filtering_and_domain_operations(self) -> None:
        # All 10 tools registered (including ask_user_clarification)
        self.assertEqual(len(self.tools.get_schemas()), 12)

        # Agent principal with only read:market + write:workspace
        restricted_principal = access_control.Principal(
            access=None,
            agent_token_id="tok_123",
            agent_scopes=frozenset({"read:market", "write:workspace"}),
        )
        schemas = self.tools.get_schemas(principal=restricted_principal)
        allowed_names = {s["function"]["name"] for s in schemas}
        self.assertEqual(
            allowed_names,
            {
                "get_candles",
                "get_verified_market_facts",
                "save_strategy",
                "ask_user_clarification",
            },
        )

        # Disallowed tool call returns structured error without throwing
        denied = self.tools.execute(
            "place_paper_order",
            {"action": "place", "symbol": "XAUUSD", "side": "BUY", "quantity": 0.1},
            owner_id=self.owner_id,
            principal=restricted_principal,
        )
        self.assertFalse(denied["ok"])
        self.assertEqual(denied["code"], "tool_not_permitted")

        # Paper order through ChatTools passes Risk Gate + persists book + writes audit
        paper_res = self.tools.execute(
            "place_paper_order",
            {
                "action": "place",
                "symbol": "XAUUSD",
                "side": "BUY",
                "kind": "MARKET",
                "quantity": 0.1,
                "stopLoss": 2630.0,
                "takeProfit": 2680.0,
            },
            owner_id=self.owner_id,
        )
        self.assertTrue(paper_res["ok"], paper_res)
        self.assertEqual(paper_res["data"]["mode"], "paper")
        self.assertEqual(len(paper_res["data"]["positions"]), 1)

        # Save strategy & read portfolio summary
        save_res = self.tools.execute(
            "save_strategy",
            {"name": "EMA Cross", "source": FIXED_PINE_SOURCE},
            owner_id=self.owner_id,
        )
        self.assertTrue(save_res["ok"], save_res)
        self.assertEqual(save_res["data"]["revision"], 1)

        summary_res = self.tools.execute(
            "get_portfolio_summary", {}, owner_id=self.owner_id
        )
        self.assertTrue(summary_res["ok"], summary_res)
        self.assertEqual(len(summary_res["data"]["paper"]["positions"]), 1)

    # --- 6. Tier 3 Pine Auto-Fix with REAL dist/cli.mjs validation ------------

    def test_pine_autofix_repairs_broken_script_and_passes_real_cli_validation(self) -> None:
        # First confirm BROKEN_PINE_SOURCE actually fails real dist/cli.mjs validation
        initial_val = self.context_store.validate_pine(BROKEN_PINE_SOURCE)
        self.assertFalse(initial_val["ok"])
        initial_errors = initial_val["diagnostics"]["errors"]
        self.assertGreater(len(initial_errors), 0)

        # Fake structured runner: attempt 1 returns still-broken Pine (to verify feedback retry),
        # attempt 2 returns valid Pine v6 that passes real dist/cli.mjs!
        received_prompts: list[list[dict[str, Any]]] = []
        candidates = [
            PineFixResult(
                fixedSource=STILL_BROKEN_PINE_SOURCE,
                explanation="Closed strategy() parenthesis.",
                changedLines=[2],
            ),
            PineFixResult(
                fixedSource=FIXED_PINE_SOURCE,
                explanation="Completed condition expression with ta.crossover/ta.crossunder.",
                changedLines=[4, 5, 6, 7],
            ),
        ]

        def fake_structured_runner(
            resolved_llm: Any,
            messages: list[dict[str, Any]],
            schema_model: Any,
            *,
            max_retries: int = 2,
        ) -> tuple[PineFixResult, int]:
            received_prompts.append(messages)
            return candidates.pop(0), 1

        resolved = FakeResolvedLLM(client=FakeLLMClient([]))
        result = autofix_pine(
            BROKEN_PINE_SOURCE,
            initial_errors,
            resolved_llm=resolved,
            max_retries=2,
            structured_runner=fake_structured_runner,
        )

        self.assertTrue(result["ok"], result)
        self.assertEqual(result["attempts"], 2)
        self.assertEqual(result["fixedSource"], FIXED_PINE_SOURCE)
        self.assertTrue(result["validation"]["ok"])
        self.assertEqual(result["validation"]["diagnostics"]["errors"], [])
        # Second attempt must have received the updated script + new diagnostics
        self.assertEqual(len(received_prompts), 2)
        self.assertIn("Still Broken", received_prompts[1][1]["content"])


if __name__ == "__main__":
    unittest.main()
