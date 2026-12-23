"""Issue #21 tests & benchmarks:
- Interactive Strategy Interview Protocol (ask_user_clarification + SSE pause/resume + 409 mismatch + multi-tool safety)
- Pydantic StrategySpec IR via generate_structured_with_schema_retries
- 2-step StrategySpec -> Pine v6 -> validate_pine -> autofix_pine via real headless dist/cli.mjs
"""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE import access_control, agent_chat_routes
from BE.internal_agent import (
    AgentChatService,
    AgentContextStore,
    ChatTools,
    ConversationStore,
    StrategySpec,
    compile_strategy_spec_to_pine,
    extract_strategy_spec,
)


def _parse_sse(raw_text: str) -> list[dict[str, object]]:
    events: list[dict[str, object]] = []
    for block in raw_text.strip().split("\n\n"):
        if not block.strip():
            continue
        ev_name = "message"
        data_lines: list[str] = []
        for line in block.splitlines():
            if line.startswith("event:"):
                ev_name = line.split(":", 1)[1].strip()
            elif line.startswith("data:"):
                data_lines.append(line.split(":", 1)[1].strip())
        if data_lines:
            events.append({"event": ev_name, "data": json.loads("\n".join(data_lines))})
    return events


class _SeqClient:
    """Deterministic mock LLM client recording every messages snapshot it receives."""

    def __init__(self, responses: list[SimpleNamespace]) -> None:
        self._responses = list(responses)
        self.calls: list[list[dict]] = []

    def chat(self, messages, **kwargs):
        self.calls.append([dict(m) for m in messages])
        if not self._responses:
            raise AssertionError("Unexpected extra LLM call")
        return self._responses.pop(0)


class Issue21StrategyInterviewTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db_path = Path(self.tmp.name) / "issue21_users.sqlite3"
        self.env = patch.dict(os.environ, {"OPENCHARTS_USERS_DB": str(self.db_path)})
        self.env.start()
        self.addCleanup(self.env.stop)

        self.principal = SimpleNamespace(
            authenticated=True,
            user_id="user-21",
            email="trader21@example.com",
            is_agent=False,
        )
        self.patch_principal = patch.object(
            access_control, "principal_for", return_value=self.principal
        )
        self.patch_principal.start()
        self.addCleanup(self.patch_principal.stop)

    def test_sse_multi_turn_clarification_multi_tool_409_guard_and_restart_resume(self):
        # Turn 1: LLM invokes BOTH get_portfolio_summary AND ask_user_clarification in one turn.
        turn1_resp = SimpleNamespace(
            content="",
            tool_calls=[
                {
                    "id": "call_port_1",
                    "type": "function",
                    "function": {"name": "get_portfolio_summary", "arguments": "{}"},
                },
                {
                    "id": "call_ask_1",
                    "type": "function",
                    "function": {
                        "name": "ask_user_clarification",
                        "arguments": json.dumps(
                            {
                                "question": "Which timeframe should this EMA strategy trade?",
                                "field": "timeframe",
                                "options": ["15m", "1h", "4h"],
                                "reason": "Timeframe is required for StrategySpec.",
                            }
                        ),
                    },
                },
            ],
            usage={"prompt_tokens": 50, "completion_tokens": 20, "total_tokens": 70},
        )
        # Turn 2 (after user answers): LLM receives BOTH tool results cleanly and finishes.
        turn2_resp = SimpleNamespace(
            content="Locked timeframe=1h for XAUUSD EMA crossover strategy.",
            tool_calls=[],
            usage={"prompt_tokens": 80, "completion_tokens": 15, "total_tokens": 95},
        )
        client = _SeqClient([turn1_resp, turn2_resp])
        resolved_llm = SimpleNamespace(
            client=client, provider="mock", model="mock-1", context_window=32768
        )

        app = FastAPI()
        app.include_router(agent_chat_routes.router)
        app.dependency_overrides[agent_chat_routes.get_llm_resolver] = (
            lambda: lambda *_a, **_k: resolved_llm
        )

        with TestClient(app) as http:
            # --- Turn 1: Pause with SSE event: question ---
            res1 = http.post(
                "/api/chat/message/stream",
                headers={"Authorization": "Bearer fake-human-jwt"},
                json={"message": "Build an EMA crossover strategy for XAUUSD"},
            )
            self.assertEqual(res1.status_code, 200, res1.text)
            events1 = _parse_sse(res1.text)
            event_names1 = [e["event"] for e in events1]
            self.assertIn("question", event_names1)
            self.assertNotIn("complete", event_names1)

            q_ev = next(e["data"] for e in events1 if e["event"] == "question")
            session_id = q_ev["sessionId"]
            self.assertEqual(q_ev["toolCallId"], "call_ask_1")
            self.assertEqual(q_ev["field"], "timeframe")
            self.assertEqual(q_ev["options"], ["15m", "1h", "4h"])

            # Verify SQLite persisted waiting_for_user state
            store = ConversationStore()
            sess = store.get_session("user-21", session_id)
            self.assertIsNotNone(sess)
            self.assertEqual(sess["status"], "waiting_for_user")
            self.assertEqual(sess["pendingQuestion"]["toolCallId"], "call_ask_1")

            # --- Edge Case 2: Wrong explicit toolCallId -> 409 Conflict ---
            bad = http.post(
                "/api/chat/message/stream",
                headers={"Authorization": "Bearer fake-human-jwt"},
                json={
                    "sessionId": session_id,
                    "toolCallId": "wrong_call_id",
                    "message": "1h",
                },
            )
            self.assertEqual(bad.status_code, 409)
            self.assertEqual(bad.json()["detail"]["code"], "TOOL_CALL_ID_MISMATCH")
            self.assertEqual(bad.json()["detail"]["expectedToolCallId"], "call_ask_1")

            # --- Turn 2: Resume without explicit toolCallId (auto-binds to call_ask_1) ---
            res2 = http.post(
                "/api/chat/message/stream",
                headers={"Authorization": "Bearer fake-human-jwt"},
                json={"sessionId": session_id, "message": "Use 1h timeframe"},
            )
            self.assertEqual(res2.status_code, 200, res2.text)
            events2 = _parse_sse(res2.text)
            complete = next(e["data"] for e in events2 if e["event"] == "complete")
            self.assertEqual(complete["sessionId"], session_id)
            self.assertIn("1h", complete["content"])

            # Session returned to active with no pendingQuestion
            sess_after = store.get_session("user-21", session_id)
            self.assertEqual(sess_after["status"], "active")
            self.assertIsNone(sess_after["pendingQuestion"])

        # Verify OpenAI tool-call protocol ordering (0 orphaned tool_call_ids):
        # Turn 2 LLM received [system, user, assistant(2 tool_calls), tool(call_port_1), tool(call_ask_1)]
        self.assertEqual(len(client.calls), 2)
        t2_msgs = client.calls[1]
        tool_msgs = [m for m in t2_msgs if m["role"] == "tool"]
        self.assertEqual([m["tool_call_id"] for m in tool_msgs], ["call_port_1", "call_ask_1"])
        answer_obj = json.loads(tool_msgs[1]["content"])
        self.assertEqual(answer_obj["answer"], "Use 1h timeframe")

    def test_extract_strategy_spec_with_schema_self_repair_retry(self):
        # Attempt 1: invalid (missing required exitRules & symbols) -> schema retry
        invalid_json = json.dumps({"name": "Bad Spec", "timeframe": "1h"})
        valid_json = json.dumps(
            {
                "name": "XAU EMA Cross",
                "symbols": ["XAUUSD"],
                "timeframe": "1h",
                "sessionFilter": "London+NY",
                "indicators": ["EMA(9)", "EMA(21)"],
                "entryLongRules": ["EMA(9) crosses above EMA(21)"],
                "entryShortRules": ["EMA(9) crosses below EMA(21)"],
                "exitRules": ["SL 1.5*ATR", "TP 3.0*ATR"],
                "riskPerTradePct": 1.0,
                "pyramiding": 0,
            }
        )
        client = _SeqClient(
            [
                SimpleNamespace(content=invalid_json),
                SimpleNamespace(content=valid_json),
            ]
        )
        resolved = SimpleNamespace(client=client, provider="mock", model="mock-1")
        spec, attempts = extract_strategy_spec(
            resolved, [{"role": "user", "content": "XAUUSD 1h EMA 9/21 crossover"}]
        )
        self.assertEqual(attempts, 2)
        self.assertIsInstance(spec, StrategySpec)
        self.assertEqual(spec.symbols, ["XAUUSD"])
        self.assertEqual(spec.timeframe, "1h")
        self.assertEqual(spec.riskPerTradePct, 1.0)

    def test_two_step_compile_strategy_spec_to_pine_v6_and_autofix_with_real_headless_cli(self):
        spec = StrategySpec(
            name="XAU EMA Cross",
            symbols=["XAUUSD"],
            timeframe="1h",
            sessionFilter="London+NY",
            indicators=["EMA(9)", "EMA(21)"],
            entryLongRules=["ta.crossover(emaFast, emaSlow)"],
            entryShortRules=["ta.crossunder(emaFast, emaSlow)"],
            exitRules=["Reverse signal exit"],
            riskPerTradePct=1.0,
            pyramiding=0,
        )
        # Step 1 compile returns intentionally broken Pine (unclosed parenthesis)
        broken_pine = (
            '//@version=6\n'
            'strategy("XAU EMA Cross", overlay=true, pyramiding=0)\n'
            'fast = ta.ema(close, 9\n'
            'slow = ta.ema(close, 21)\n'
            'if ta.crossover(fast, slow)\n'
            '    strategy.entry("Long", strategy.long)\n'
        )
        # Autofix repairs it into valid Pine v6 that passes REAL dist/cli.mjs!
        valid_pine = (
            '//@version=6\n'
            'strategy("XAU EMA Cross", overlay=true, pyramiding=0)\n'
            'fast = ta.ema(close, 9)\n'
            'slow = ta.ema(close, 21)\n'
            'if ta.crossover(fast, slow)\n'
            '    strategy.entry("Long", strategy.long)\n'
            'if ta.crossunder(fast, slow)\n'
            '    strategy.entry("Short", strategy.short)\n'
            'plot(fast, color=color.green)\n'
            'plot(slow, color=color.red)\n'
        )
        client = _SeqClient(
            [
                SimpleNamespace(
                    content=json.dumps({"source": broken_pine, "explanation": "Initial draft"})
                ),
                SimpleNamespace(
                    content=json.dumps(
                        {
                            "fixedSource": valid_pine,
                            "explanation": "Closed missing parenthesis in ta.ema(close, 9)",
                            "changedLines": [3],
                        }
                    )
                ),
            ]
        )
        resolved = SimpleNamespace(client=client, provider="mock", model="mock-1")
        result = compile_strategy_spec_to_pine(
            spec,
            resolved_llm=resolved,
            validator=AgentContextStore().validate_pine,
            max_autofix_retries=2,
        )
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["compileAttempts"], 1)
        self.assertEqual(result["autofixAttempts"], 1)
        self.assertTrue(result["validation"]["ok"])
        self.assertEqual(result["validation"]["diagnostics"]["errors"], [])
        self.assertIn("//@version=6", result["source"])


if __name__ == "__main__":
    unittest.main()
