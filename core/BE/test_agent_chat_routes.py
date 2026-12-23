"""Integration tests for BE.agent_chat_routes (/api/chat/*).

Runs against FastAPI TestClient + AccessControlMiddleware + SQLite workspace
storage + mocked LLM clients + real Node.js headless Pine CLI
(``web/src/features/pine/headless/dist/cli.mjs``). Never imports MetaTrader5.
"""

from __future__ import annotations

import json
import math
import os
import tempfile
import unittest
from typing import Any, Iterator
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE import (
    access_control,
    agent_chat_routes,
    agent_routes,
    runtime_config,
    user_access,
)
from BE.llm import (
    LLMProviderError,
    LLMResponse,
    LLMStreamEvent,
    LLMUsage,
    ResolvedLLM,
    ToolCall,
)
from BE.user_sync import router as auth_router

PASSWORD = "correct-horse-99"

LLM_ENV_VARS = (
    "LLM_PROVIDER",
    "OPENAI_API_KEY",
    "OPENAI_MODEL",
    "OPENAI_BASE_URL",
    "GROQ_API_KEY",
    "GROQ_MODEL",
    "GROQ_BASE_URL",
    "GEMINI_API_KEY",
    "GEMINI_MODEL",
    "GEMINI_BASE_URL",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_MODEL",
    "ANTHROPIC_BASE_URL",
    "OPENROUTER_API_KEY",
    "OPENROUTER_MODEL",
    "OPENROUTER_BASE_URL",
    "OLLAMA_BASE_URL",
    "OLLAMA_MODEL",
)

BROKEN_PINE_SOURCE = """//@version=6
strategy("Broken EMA"
fast = ta.ema(close, 5)
if close >
"""

FIXED_PINE_SOURCE = """//@version=6
strategy("Fixed EMA", overlay=true, initial_capital=100000)
fast = ta.ema(close, 5)
slow = ta.ema(close, 15)
if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("Long")
"""


def _generate_synthetic_candles(
    count: int = 80, start_epoch_sec: int = 1704067200, step_sec: int = 3600
) -> list[dict[str, Any]]:
    candles: list[dict[str, Any]] = []
    price = 2050.0
    for idx in range(count):
        wave = math.sin(idx / 6.0) * 12.0
        open_p = round(price, 2)
        close_p = round(2050.0 + wave + idx * 0.1, 2)
        high_p = round(max(open_p, close_p) + 3.0, 2)
        low_p = round(min(open_p, close_p) - 3.0, 2)
        candles.append(
            {
                "time": start_epoch_sec + idx * step_sec,
                "open": open_p,
                "high": high_p,
                "low": low_p,
                "close": close_p,
                "volume": 1000.0,
            }
        )
        price = close_p
    return candles


def _fake_candle_fetcher(
    symbol: str,
    timeframe: str,
    *,
    limit: int = 200,
    before: int | None = None,
    principal: Any = None,
) -> dict[str, Any]:
    all_candles = _generate_synthetic_candles(max(limit, 80))
    if before is not None:
        all_candles = [c for c in all_candles if c["time"] < before]
    return {
        "symbol": symbol,
        "timeframe": timeframe,
        "source": "fake-market",
        "candles": all_candles[-limit:],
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


def _parse_sse(raw_text: str) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    for block in raw_text.strip().split("\n\n"):
        if not block.strip():
            continue
        event_name = "message"
        data_lines: list[str] = []
        for line in block.splitlines():
            if line.startswith("event:"):
                event_name = line[6:].strip()
            elif line.startswith("data:"):
                data_lines.append(line[5:].strip())
        data_raw = "\n".join(data_lines)
        parsed_data = json.loads(data_raw) if data_raw else {}
        events.append({"event": event_name, "data": parsed_data})
    return events


class _ScriptedToolLLMClient:
    """Deterministic fake LLM: round 1 calls get_candles, round 2 streams answer."""

    def __init__(self) -> None:
        self.calls = 0

    def chat(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        response_schema: dict[str, Any] | None = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
    ) -> LLMResponse:
        self.calls += 1
        if self.calls == 1:
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCall(
                        id="call_candles_1",
                        name="get_candles",
                        arguments={"symbol": "XAUUSD", "timeframe": "1h", "limit": 20},
                    )
                ],
                usage=LLMUsage(prompt_tokens=100, completion_tokens=20, total_tokens=120),
                raw_model="mock-gpt",
            )
        return LLMResponse(
            content="XAUUSD 1h candles fetched successfully.",
            tool_calls=[],
            usage=LLMUsage(prompt_tokens=180, completion_tokens=30, total_tokens=210),
            raw_model="mock-gpt",
        )

    def chat_stream(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
    ) -> Iterator[LLMStreamEvent]:
        resp = self.chat(
            messages, tools=tools, temperature=temperature, max_tokens=max_tokens
        )
        if not resp.tool_calls and resp.content:
            yield LLMStreamEvent(kind="delta", delta="XAUUSD 1h candles ")
            yield LLMStreamEvent(kind="delta", delta="fetched successfully.")
        yield LLMStreamEvent(kind="done", response=resp)


class _ErroringLLMClient:
    """Fake LLM that raises LLMProviderError containing a sensitive key."""

    def chat(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        response_schema: dict[str, Any] | None = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
    ) -> LLMResponse:
        raise LLMProviderError(
            "Upstream 401 unauthorized for key sk-supersecret1234567890",
            provider="openai",
            status_code=401,
        )


class _PineFixLLMClient:
    """Fake LLM that returns a valid PineFixResult JSON payload."""

    def chat(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        response_schema: dict[str, Any] | None = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
    ) -> LLMResponse:
        payload = {
            "fixedSource": FIXED_PINE_SOURCE,
            "explanation": "Closed strategy() call parentheses and completed crossover condition.",
            "changedLines": [2, 4, 5],
        }
        return LLMResponse(
            content=json.dumps(payload),
            usage=LLMUsage(prompt_tokens=80, completion_tokens=60, total_tokens=140),
            raw_model="mock-gpt",
        )


def _build_test_app() -> FastAPI:
    app = FastAPI()
    app.include_router(auth_router)
    app.include_router(agent_routes.router)
    app.include_router(agent_chat_routes.router)
    access_control.install_access_control(app)
    app.dependency_overrides[agent_routes.get_candle_fetcher] = lambda: _fake_candle_fetcher
    app.dependency_overrides[agent_routes.get_paper_quote_provider] = (
        lambda: _fake_quote_provider
    )
    return app


class AgentChatRoutesIntegrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        env: dict[str, str] = {
            "OPENCHARTS_USERS_DB": os.path.join(self.directory.name, "users.sqlite3"),
        }
        for key in LLM_ENV_VARS:
            env[key] = ""
        patcher = patch.dict(os.environ, env)
        patcher.start()
        self.addCleanup(patcher.stop)
        runtime_config.reset_access_policy_cache()
        user_access.invalidate_cache()
        self.addCleanup(runtime_config.reset_access_policy_cache)

        self.app = _build_test_app()
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)

        self.user = user_access.create_user(
            "chat-owner@example.test",
            PASSWORD,
            display_name="Chat Trader",
            trade_instances=("default",),
        )
        self.other_user = user_access.create_user(
            "chat-other@example.test",
            PASSWORD,
            display_name="Other Trader",
        )
        self.human_jwt = self._login_jwt("chat-owner@example.test")
        self.other_jwt = self._login_jwt("chat-other@example.test")

    def _login_jwt(self, email: str) -> str:
        resp = self.client.post(
            "/api/auth/login", json={"email": email, "password": PASSWORD}
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()["accessToken"]

    def _auth_header(self, token: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {token}"}

    def _mint_pat(self, scopes: list[str], name: str = "Chat Agent") -> str:
        resp = self.client.post(
            "/api/agent/tokens",
            headers=self._auth_header(self.human_jwt),
            json={"name": name, "scopes": scopes, "expiresInDays": 7},
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()["token"]

    def test_stream_without_llm_config_returns_400_llm_not_configured(self) -> None:
        resp = self.client.post(
            "/api/chat/message/stream",
            headers=self._auth_header(self.human_jwt),
            json={"message": "Analyze XAUUSD 1h"},
        )
        self.assertEqual(resp.status_code, 400, resp.text)
        detail = resp.json()["detail"]
        self.assertEqual(detail["code"], "LLM_NOT_CONFIGURED")
        self.assertTrue(detail["message"])

    def test_llm_config_masks_api_key_and_blocks_agent_pat(self) -> None:
        # Unconfigured initial state
        init_resp = self.client.get(
            "/api/chat/llm-config", headers=self._auth_header(self.human_jwt)
        )
        self.assertEqual(init_resp.status_code, 200, init_resp.text)
        init_data = init_resp.json()
        self.assertFalse(init_data["configured"])
        self.assertFalse(init_data["hasApiKey"])
        self.assertEqual(init_data["apiKeyPreview"], "")

        # Save config as human
        raw_secret = "sk-proj-abcdef1234567890"
        put_resp = self.client.put(
            "/api/chat/llm-config",
            headers=self._auth_header(self.human_jwt),
            json={
                "provider": "openai",
                "model": "gpt-4o-mini",
                "apiKey": raw_secret,
                "contextWindow": 128000,
            },
        )
        self.assertEqual(put_resp.status_code, 200, put_resp.text)
        put_data = put_resp.json()
        self.assertTrue(put_data["configured"])
        self.assertEqual(put_data["provider"], "openai")
        self.assertEqual(put_data["model"], "gpt-4o-mini")
        self.assertTrue(put_data["hasApiKey"])
        self.assertEqual(put_data["apiKeyPreview"], "sk-...7890")
        self.assertNotIn(raw_secret, put_resp.text)

        # GET returns masked preview, never plaintext
        get_resp = self.client.get(
            "/api/chat/llm-config", headers=self._auth_header(self.human_jwt)
        )
        self.assertEqual(get_resp.status_code, 200, get_resp.text)
        get_data = get_resp.json()
        self.assertTrue(get_data["configured"])
        self.assertEqual(get_data["apiKeyPreview"], "sk-...7890")
        self.assertNotIn(raw_secret, get_resp.text)

        # Agent PAT is blocked with 403 human_session_required
        pat = self._mint_pat(["read:portfolio", "read:market"])
        pat_get = self.client.get(
            "/api/chat/llm-config", headers=self._auth_header(pat)
        )
        self.assertEqual(pat_get.status_code, 403, pat_get.text)
        self.assertEqual(pat_get.json()["detail"]["code"], "human_session_required")

        pat_put = self.client.put(
            "/api/chat/llm-config",
            headers=self._auth_header(pat),
            json={"provider": "openai", "model": "gpt-4o-mini"},
        )
        self.assertEqual(pat_put.status_code, 403, pat_put.text)
        self.assertEqual(pat_put.json()["detail"]["code"], "human_session_required")

    def test_stream_persists_session_and_delete_cleans_up(self) -> None:
        mock_client = _ScriptedToolLLMClient()
        self.app.dependency_overrides[agent_chat_routes.get_llm_resolver] = (
            lambda: (
                lambda owner_id, provider_override=None, model_override=None: ResolvedLLM(
                    client=mock_client,
                    provider="openai",
                    model="mock-gpt",
                    context_window=64000,
                    source="test",
                )
            )
        )

        resp = self.client.post(
            "/api/chat/message/stream",
            headers=self._auth_header(self.human_jwt),
            json={
                "message": "Check XAUUSD 1h candles",
                "chartContext": {"symbol": "XAUUSD", "timeframe": "1h"},
            },
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertIn("text/event-stream", resp.headers.get("content-type", ""))
        self.assertEqual(resp.headers.get("cache-control"), "no-cache")
        self.assertEqual(resp.headers.get("x-accel-buffering"), "no")

        events = _parse_sse(resp.text)
        event_names = [ev["event"] for ev in events]
        self.assertIn("status", event_names)
        self.assertIn("trace", event_names)
        self.assertIn("chunk", event_names)
        self.assertIn("complete", event_names)

        trace_events = [ev["data"] for ev in events if ev["event"] == "trace"]
        self.assertTrue(
            any(t["tool"] == "get_candles" and t["status"] == "running" for t in trace_events)
        )
        self.assertTrue(
            any(t["tool"] == "get_candles" and t["status"] == "completed" for t in trace_events)
        )

        complete_data = next(ev["data"] for ev in events if ev["event"] == "complete")
        session_id = complete_data["sessionId"]
        self.assertTrue(session_id)
        self.assertEqual(complete_data["content"], "XAUUSD 1h candles fetched successfully.")
        self.assertEqual(complete_data["toolsExecuted"], ["get_candles"])

        # Sessions list includes the persisted session
        list_resp = self.client.get(
            "/api/chat/sessions", headers=self._auth_header(self.human_jwt)
        )
        self.assertEqual(list_resp.status_code, 200, list_resp.text)
        sessions = list_resp.json()["sessions"]
        self.assertEqual(len(sessions), 1)
        self.assertEqual(sessions[0]["id"], session_id)

        # Session detail returns persisted user, assistant tool_calls, tool, and final assistant messages
        detail_resp = self.client.get(
            f"/api/chat/sessions/{session_id}",
            headers=self._auth_header(self.human_jwt),
        )
        self.assertEqual(detail_resp.status_code, 200, detail_resp.text)
        detail_data = detail_resp.json()
        self.assertEqual(detail_data["session"]["id"], session_id)
        roles = [m["role"] for m in detail_data["messages"]]
        self.assertEqual(roles, ["user", "assistant", "tool", "assistant"])
        self.assertEqual(
            detail_data["messages"][-1]["content"],
            "XAUUSD 1h candles fetched successfully.",
        )

        # Cross-owner isolation: other user gets 404
        other_resp = self.client.get(
            f"/api/chat/sessions/{session_id}",
            headers=self._auth_header(self.other_jwt),
        )
        self.assertEqual(other_resp.status_code, 404)

        # Agent PAT with read:portfolio can read session, but cannot DELETE it
        pat = self._mint_pat(["read:portfolio"])
        pat_get = self.client.get(
            f"/api/chat/sessions/{session_id}", headers=self._auth_header(pat)
        )
        self.assertEqual(pat_get.status_code, 200, pat_get.text)

        pat_del = self.client.delete(
            f"/api/chat/sessions/{session_id}", headers=self._auth_header(pat)
        )
        self.assertEqual(pat_del.status_code, 403)
        self.assertEqual(pat_del.json()["detail"]["code"], "human_session_required")

        # Human DELETE cleans up
        del_resp = self.client.delete(
            f"/api/chat/sessions/{session_id}",
            headers=self._auth_header(self.human_jwt),
        )
        self.assertEqual(del_resp.status_code, 200, del_resp.text)
        self.assertEqual(del_resp.json(), {"deleted": True, "id": session_id})

        after_del = self.client.get(
            f"/api/chat/sessions/{session_id}",
            headers=self._auth_header(self.human_jwt),
        )
        self.assertEqual(after_del.status_code, 404)

    def test_stream_provider_error_emits_redacted_sse_error_event(self) -> None:
        self.app.dependency_overrides[agent_chat_routes.get_llm_resolver] = (
            lambda: (
                lambda owner_id, provider_override=None, model_override=None: ResolvedLLM(
                    client=_ErroringLLMClient(),
                    provider="openai",
                    model="mock-gpt",
                    context_window=64000,
                    source="test",
                )
            )
        )

        resp = self.client.post(
            "/api/chat/message/stream",
            headers=self._auth_header(self.human_jwt),
            json={"message": "Hello"},
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertNotIn("sk-supersecret1234567890", resp.text)
        events = _parse_sse(resp.text)
        error_events = [ev["data"] for ev in events if ev["event"] == "error"]
        self.assertEqual(len(error_events), 1)
        self.assertEqual(error_events[0]["code"], "LLM_PROVIDER_ERROR")
        self.assertIn("[REDACTED]", error_events[0]["message"])

    def test_fix_pine_repairs_broken_script_and_validates_with_real_cli(self) -> None:
        # Without LLM config -> 400 LLM_NOT_CONFIGURED
        unconf_resp = self.client.post(
            "/api/chat/fix-pine",
            headers=self._auth_header(self.human_jwt),
            json={
                "source": BROKEN_PINE_SOURCE,
                "diagnostics": [{"line": 2, "message": "Syntax error"}],
            },
        )
        self.assertEqual(unconf_resp.status_code, 400, unconf_resp.text)
        self.assertEqual(unconf_resp.json()["detail"]["code"], "LLM_NOT_CONFIGURED")

        # With mocked LLM -> repairs and passes real dist/cli.mjs validation
        self.app.dependency_overrides[agent_chat_routes.get_llm_resolver] = (
            lambda: (
                lambda owner_id, provider_override=None, model_override=None: ResolvedLLM(
                    client=_PineFixLLMClient(),
                    provider="openai",
                    model="mock-gpt",
                    context_window=64000,
                    source="test",
                )
            )
        )

        fix_resp = self.client.post(
            "/api/chat/fix-pine",
            headers=self._auth_header(self.human_jwt),
            json={
                "source": BROKEN_PINE_SOURCE,
                "diagnostics": [{"line": 2, "message": "Expected ')'"}],
                "symbol": "XAUUSD",
                "timeframe": "1h",
                "maxRetries": 2,
            },
        )
        self.assertEqual(fix_resp.status_code, 200, fix_resp.text)
        data = fix_resp.json()
        self.assertTrue(data["ok"], data)
        self.assertEqual(data["fixedSource"], FIXED_PINE_SOURCE)
        self.assertTrue(data["explanation"])
        self.assertEqual(data["changedLines"], [2, 4, 5])
        self.assertEqual(data["attempts"], 1)
        self.assertTrue(data["validation"]["ok"])


if __name__ == "__main__":
    unittest.main()
