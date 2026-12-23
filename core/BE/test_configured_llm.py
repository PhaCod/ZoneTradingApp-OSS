"""Unit tests for BE.llm (Tier 1 Single LLM Resolver + Tier 3 Structured Retries)."""

from __future__ import annotations

import io
import json
import os
import tempfile
import unittest
from typing import Any, Iterator
from unittest.mock import patch
from urllib.error import HTTPError

from pydantic import BaseModel, Field

from BE.llm import (
    AnthropicClient,
    GeminiClient,
    LLMNotConfiguredError,
    LLMProviderError,
    LLMResponse,
    LLMSchemaValidationError,
    LLMStreamEvent,
    LLMUsage,
    OpenAICompatibleClient,
    ResolvedLLM,
    ToolCall,
    delete_user_llm_config,
    generate_structured_with_schema_retries,
    get_user_llm_config_public,
    lookup_context_window,
    mask_api_key,
    resolve_llm,
    save_user_llm_config,
)


_LLM_ENV_VARS = (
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


class _FakeHTTPResponse:
    def __init__(self, body: bytes | list[bytes]) -> None:
        if isinstance(body, list):
            self._lines = body
            self._raw = b"".join(body)
        else:
            self._raw = body
            self._lines = body.splitlines(keepends=True)

    def read(self) -> bytes:
        return self._raw

    def __iter__(self) -> Iterator[bytes]:
        return iter(self._lines)

    def __enter__(self) -> "_FakeHTTPResponse":
        return self

    def __exit__(self, exc_type, exc, tb) -> bool:
        return False


class _TradePlanSchema(BaseModel):
    symbol: str = Field(..., min_length=3)
    direction: str = Field(..., pattern="^(BUY|SELL)$")
    confidence: float = Field(..., ge=0.0, le=1.0)


class _StubLLMClient:
    def __init__(self, outputs: list[str]) -> None:
        self._outputs = list(outputs)
        self.calls: list[dict[str, Any]] = []

    def chat(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        response_schema: dict[str, Any] | None = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
    ) -> LLMResponse:
        self.calls.append(
            {
                "messages": [dict(m) for m in messages],
                "response_schema": response_schema,
                "temperature": temperature,
                "max_tokens": max_tokens,
            }
        )
        content = self._outputs.pop(0)
        return LLMResponse(content=content, usage=LLMUsage(10, 10, 20), raw_model="stub")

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
        yield LLMStreamEvent(kind="delta", delta=resp.content)
        yield LLMStreamEvent(kind="done", response=resp)


class ConfiguredLLMTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory()
        self._db_path = os.path.join(self._tmpdir.name, "test-llm-users.sqlite3")
        clean_env = {k: "" for k in _LLM_ENV_VARS}
        clean_env["OPENCHARTS_USERS_DB"] = self._db_path
        self._env_patch = patch.dict(os.environ, clean_env, clear=False)
        self._env_patch.start()

    def tearDown(self) -> None:
        self._env_patch.stop()
        self._tmpdir.cleanup()

    def test_unconfigured_raises_400_llm_not_configured(self) -> None:
        with self.assertRaises(LLMNotConfiguredError) as ctx:
            resolve_llm(owner_id="user:nobody")
        http_exc = ctx.exception.to_http_exception()
        self.assertEqual(http_exc.status_code, 400)
        self.assertEqual(http_exc.detail["code"], "LLM_NOT_CONFIGURED")
        self.assertTrue(http_exc.detail["message"])

    def test_user_config_save_read_masks_key_and_resolves(self) -> None:
        secret = "sk-proj-supersecretkey1234"
        saved = save_user_llm_config(
            "user:alice",
            provider="openai",
            model="gpt-4o",
            api_key=secret,
            context_window=128_000,
        )
        self.assertTrue(saved["hasApiKey"])
        self.assertEqual(saved["apiKeyPreview"], "sk-...1234")
        self.assertNotIn("apiKey", saved)
        self.assertNotIn("api_key", saved)
        self.assertNotIn(secret, json.dumps(saved))

        fetched = get_user_llm_config_public("user:alice")
        self.assertIsNotNone(fetched)
        assert fetched is not None
        self.assertEqual(fetched["provider"], "openai")
        self.assertEqual(fetched["model"], "gpt-4o")
        self.assertTrue(fetched["hasApiKey"])
        self.assertEqual(fetched["apiKeyPreview"], "sk-...1234")
        self.assertNotIn(secret, json.dumps(fetched))

        # Updating model with api_key=None preserves stored API key
        updated = save_user_llm_config(
            "user:alice", provider="openai", model="gpt-4o-mini", api_key=None
        )
        self.assertTrue(updated["hasApiKey"])
        self.assertEqual(updated["apiKeyPreview"], "sk-...1234")

        resolved = resolve_llm(owner_id="user:alice")
        self.assertEqual(resolved.provider, "openai")
        self.assertEqual(resolved.model, "gpt-4o-mini")
        self.assertEqual(resolved.context_window, 128_000)
        self.assertEqual(resolved.source, "user_config")
        self.assertIsInstance(resolved.client, OpenAICompatibleClient)

        self.assertTrue(delete_user_llm_config("user:alice"))
        self.assertIsNone(get_user_llm_config_public("user:alice"))

    def test_mask_api_key_edge_cases(self) -> None:
        self.assertEqual(mask_api_key(""), "")
        self.assertEqual(mask_api_key("short"), "***")
        self.assertEqual(mask_api_key("sk-1234567890abcd"), "sk-...abcd")

    def test_env_fallback_resolution_all_providers(self) -> None:
        cases = [
            ("openai", {"OPENAI_API_KEY": "sk-env-openai1234"}, OpenAICompatibleClient, 128_000),
            ("groq", {"GROQ_API_KEY": "gsk_env_groq1234"}, OpenAICompatibleClient, 128_000),
            ("gemini", {"GEMINI_API_KEY": "AIzaSyEnvGemini1234"}, GeminiClient, 1_000_000),
            ("anthropic", {"ANTHROPIC_API_KEY": "sk-ant-env1234"}, AnthropicClient, 200_000),
            ("openrouter", {"OPENROUTER_API_KEY": "sk-or-env1234"}, OpenAICompatibleClient, 128_000),
            ("ollama", {"OLLAMA_BASE_URL": "http://127.0.0.1:11434"}, OpenAICompatibleClient, 32_000),
        ]
        for provider, env_vars, expected_cls, expected_cw in cases:
            with self.subTest(provider=provider):
                with patch.dict(os.environ, env_vars, clear=False):
                    resolved = resolve_llm(provider_override=provider)
                    self.assertEqual(resolved.provider, provider)
                    self.assertEqual(resolved.source, "env")
                    self.assertIsInstance(resolved.client, expected_cls)
                    self.assertEqual(resolved.context_window, expected_cw)

        # Ollama normalizes base_url to /v1 without requiring API key
        with patch.dict(os.environ, {"OLLAMA_BASE_URL": "http://localhost:11434"}, clear=False):
            resolved = resolve_llm()
            self.assertEqual(resolved.provider, "ollama")
            assert isinstance(resolved.client, OpenAICompatibleClient)
            self.assertEqual(resolved.client.base_url, "http://localhost:11434/v1")

    def test_context_window_lookup(self) -> None:
        self.assertEqual(lookup_context_window("openai", "gpt-4o"), 128_000)
        self.assertEqual(lookup_context_window("gemini", "gemini-2.5-pro"), 1_000_000)
        self.assertEqual(lookup_context_window("anthropic", "claude-3-7-sonnet"), 200_000)
        self.assertEqual(lookup_context_window("groq", "mixtral-8x7b"), 64_000)
        self.assertEqual(lookup_context_window("ollama", "llama3.1"), 32_000)
        self.assertEqual(lookup_context_window("ollama", "llama3.1", explicit=65_536), 65_536)

    def test_openai_compatible_chat_tools_schema_and_stream(self) -> None:
        captured: list[dict[str, Any]] = []

        def fake_transport(req, timeout):
            payload = json.loads(req.data.decode("utf-8"))
            captured.append(
                {"url": req.full_url, "headers": dict(req.header_items()), "payload": payload}
            )
            if payload.get("stream"):
                sse = [
                    b'data: {"model":"gpt-4o","choices":[{"delta":{"content":"Hel"}}]}\n\n',
                    b'data: {"model":"gpt-4o","choices":[{"delta":{"content":"lo"}}]}\n\n',
                    b'data: {"model":"gpt-4o","choices":[{"delta":{"tool_calls":[{"index":0,"id":"tc_1","function":{"name":"get_quote","arguments":"{\\"sym"}}]}}]}\n\n',
                    b'data: {"model":"gpt-4o","choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"bol\\":\\"XAUUSD\\"}"}}]}}]}\n\n',
                    b"data: [DONE]\n\n",
                ]
                return _FakeHTTPResponse(sse)

            return _FakeHTTPResponse(
                json.dumps(
                    {
                        "model": "gpt-4o-2024-08-06",
                        "choices": [
                            {
                                "message": {
                                    "content": "Checking quote",
                                    "tool_calls": [
                                        {
                                            "id": "call_abc",
                                            "type": "function",
                                            "function": {
                                                "name": "get_quote",
                                                "arguments": '{"symbol":"XAUUSD"}',
                                            },
                                        }
                                    ],
                                }
                            }
                        ],
                        "usage": {"prompt_tokens": 12, "completion_tokens": 8, "total_tokens": 20},
                    }
                ).encode("utf-8")
            )

        client = OpenAICompatibleClient(
            provider="openai",
            model="gpt-4o",
            api_key="sk-test-secret-9999",
            transport=fake_transport,
        )
        tools = [
            {
                "name": "get_quote",
                "description": "Fetch live quote",
                "parameters": {"type": "object", "properties": {"symbol": {"type": "string"}}},
            }
        ]
        schema = _TradePlanSchema.model_json_schema()
        resp = client.chat(
            [{"role": "user", "content": "Quote XAUUSD"}],
            tools=tools,
            response_schema=schema,
        )
        self.assertEqual(resp.content, "Checking quote")
        self.assertEqual(len(resp.tool_calls), 1)
        self.assertEqual(resp.tool_calls[0], ToolCall("call_abc", "get_quote", {"symbol": "XAUUSD"}))
        self.assertEqual(resp.usage.total_tokens, 20)
        self.assertEqual(captured[0]["payload"]["response_format"]["type"], "json_schema")

        events = list(client.chat_stream([{"role": "user", "content": "Hi"}], tools=tools))
        deltas = [e.delta for e in events if e.kind == "delta"]
        self.assertEqual("".join(deltas), "Hello")
        done = events[-1]
        self.assertEqual(done.kind, "done")
        assert done.response is not None
        self.assertEqual(done.response.content, "Hello")
        self.assertEqual(done.response.tool_calls[0].name, "get_quote")
        self.assertEqual(done.response.tool_calls[0].arguments, {"symbol": "XAUUSD"})

    def test_gemini_chat_tools_schema_and_stream(self) -> None:
        captured: list[dict[str, Any]] = []

        def fake_transport(req, timeout):
            payload = json.loads(req.data.decode("utf-8"))
            captured.append(
                {"url": req.full_url, "headers": dict(req.header_items()), "payload": payload}
            )
            if "streamGenerateContent" in req.full_url:
                sse = [
                    b'data: {"candidates":[{"content":{"parts":[{"text":"Gold "}]}}]}\n\n',
                    b'data: {"candidates":[{"content":{"parts":[{"text":"trend"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":3,"totalTokenCount":8}}\n\n',
                ]
                return _FakeHTTPResponse(sse)

            return _FakeHTTPResponse(
                json.dumps(
                    {
                        "modelVersion": "gemini-2.5-flash",
                        "candidates": [
                            {
                                "content": {
                                    "role": "model",
                                    "parts": [
                                        {"text": "Calling tool"},
                                        {
                                            "functionCall": {
                                                "name": "get_candles",
                                                "args": {"symbol": "BTCUSD", "tf": "15m"},
                                            }
                                        },
                                    ],
                                }
                            }
                        ],
                        "usageMetadata": {
                            "promptTokenCount": 20,
                            "candidatesTokenCount": 10,
                            "totalTokenCount": 30,
                        },
                    }
                ).encode("utf-8")
            )

        secret = "AIzaSySecretKeyNeverLeak1234"
        client = GeminiClient(
            model="gemini-2.5-flash",
            api_key=secret,
            transport=fake_transport,
        )
        resp = client.chat(
            [
                {"role": "system", "content": "You are a trading analyst."},
                {"role": "user", "content": "Analyze BTCUSD"},
            ],
            tools=[
                {
                    "name": "get_candles",
                    "description": "Load OHLCV",
                    "parameters": {"type": "object", "properties": {"symbol": {"type": "string"}}},
                }
            ],
            response_schema=_TradePlanSchema.model_json_schema(),
        )
        self.assertNotIn(secret, captured[0]["url"])
        self.assertEqual(captured[0]["payload"]["generationConfig"]["responseMimeType"], "application/json")
        self.assertIn("systemInstruction", captured[0]["payload"])
        self.assertEqual(resp.content, "Calling tool")
        self.assertEqual(resp.tool_calls[0].name, "get_candles")
        self.assertEqual(resp.tool_calls[0].arguments, {"symbol": "BTCUSD", "tf": "15m"})
        self.assertEqual(resp.usage.total_tokens, 30)

        events = list(client.chat_stream([{"role": "user", "content": "Stream"}]))
        self.assertEqual("".join(e.delta for e in events if e.kind == "delta"), "Gold trend")
        done = events[-1]
        self.assertEqual(done.kind, "done")
        assert done.response is not None
        self.assertEqual(done.response.content, "Gold trend")
        self.assertEqual(done.response.usage.total_tokens, 8)

    def test_anthropic_chat_tools_and_stream(self) -> None:
        captured: list[dict[str, Any]] = []

        def fake_transport(req, timeout):
            payload = json.loads(req.data.decode("utf-8"))
            captured.append(
                {"url": req.full_url, "headers": dict(req.header_items()), "payload": payload}
            )
            if payload.get("stream"):
                sse = [
                    b'data: {"type":"message_start","message":{"model":"claude-3-5-sonnet","usage":{"input_tokens":11}}}\n\n',
                    b'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Setup "}}\n\n',
                    b'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ready"}}\n\n',
                    b'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_9","name":"calc_risk","input":{}}}\n\n',
                    b'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"risk\\":1.0}"}}\n\n',
                    b'data: {"type":"message_delta","usage":{"output_tokens":7}}\n\n',
                    b'data: {"type":"message_stop"}\n\n',
                ]
                return _FakeHTTPResponse(sse)

            return _FakeHTTPResponse(
                json.dumps(
                    {
                        "model": "claude-3-5-sonnet-20241022",
                        "content": [
                            {"type": "text", "text": "Calculating risk"},
                            {
                                "type": "tool_use",
                                "id": "toolu_1",
                                "name": "calc_risk",
                                "input": {"risk": 0.5},
                            },
                        ],
                        "usage": {"input_tokens": 15, "output_tokens": 9},
                    }
                ).encode("utf-8")
            )

        client = AnthropicClient(
            model="claude-3-5-sonnet-latest",
            api_key="sk-ant-secret-key-5678",
            transport=fake_transport,
        )
        resp = client.chat(
            [
                {"role": "system", "content": "Be concise."},
                {"role": "user", "content": "Compute risk"},
            ],
            tools=[
                {
                    "name": "calc_risk",
                    "description": "Compute position risk",
                    "parameters": {"type": "object", "properties": {"risk": {"type": "number"}}},
                }
            ],
        )
        self.assertEqual(captured[0]["payload"]["system"], "Be concise.")
        self.assertEqual(captured[0]["payload"]["tools"][0]["input_schema"]["type"], "object")
        self.assertEqual(resp.content, "Calculating risk")
        self.assertEqual(resp.tool_calls[0], ToolCall("toolu_1", "calc_risk", {"risk": 0.5}))
        self.assertEqual(resp.usage.total_tokens, 24)

        events = list(client.chat_stream([{"role": "user", "content": "Stream"}]))
        self.assertEqual("".join(e.delta for e in events if e.kind == "delta"), "Setup ready")
        done = events[-1]
        assert done.response is not None
        self.assertEqual(done.response.tool_calls[0], ToolCall("toolu_9", "calc_risk", {"risk": 1.0}))
        self.assertEqual(done.response.usage.total_tokens, 18)

    def test_provider_error_never_leaks_api_key(self) -> None:
        secret = "sk-super-secret-value-9876"

        def failing_transport(req, timeout):
            err_json = json.dumps(
                {"error": {"message": f"Invalid key provided: {secret}"}}
            ).encode("utf-8")
            raise HTTPError(
                req.full_url,
                401,
                "Unauthorized",
                hdrs={},
                fp=io.BytesIO(err_json),
            )

        client = OpenAICompatibleClient(
            provider="openai",
            model="gpt-4o",
            api_key=secret,
            transport=failing_transport,
        )
        with self.assertRaises(LLMProviderError) as ctx:
            client.chat([{"role": "user", "content": "hello"}])
        self.assertNotIn(secret, ctx.exception.message)
        self.assertIn("[REDACTED]", ctx.exception.message)
        http_exc = ctx.exception.to_http_exception()
        self.assertEqual(http_exc.status_code, 502)
        self.assertEqual(http_exc.detail["code"], "LLM_PROVIDER_ERROR")
        self.assertEqual(http_exc.detail["provider"], "openai")

    def test_structured_generation_first_attempt_success_with_fences(self) -> None:
        stub = _StubLLMClient(
            ['```json\n{"symbol": "XAUUSD", "direction": "BUY", "confidence": 0.85}\n```']
        )
        resolved = ResolvedLLM(
            client=stub,
            provider="openai",
            model="gpt-4o",
            context_window=128_000,
            source="test",
        )
        model, attempts = generate_structured_with_schema_retries(
            resolved,
            [{"role": "user", "content": "Give trade plan"}],
            _TradePlanSchema,
            max_retries=2,
        )
        self.assertEqual(attempts, 1)
        self.assertEqual(model.symbol, "XAUUSD")
        self.assertEqual(model.direction, "BUY")
        self.assertAlmostEqual(model.confidence, 0.85)
        self.assertEqual(len(stub.calls), 1)

    def test_structured_generation_second_attempt_self_repair(self) -> None:
        stub = _StubLLMClient(
            [
                '{"symbol": "XAUUSD", "direction": "LONG", "confidence": 1.5}',
                '{"symbol": "XAUUSD", "direction": "BUY", "confidence": 0.72}',
            ]
        )
        resolved = ResolvedLLM(
            client=stub,
            provider="openai",
            model="gpt-4o",
            context_window=128_000,
            source="test",
        )
        original_messages = [{"role": "user", "content": "Give trade plan"}]
        model, attempts = generate_structured_with_schema_retries(
            resolved, original_messages, _TradePlanSchema, max_retries=2
        )
        self.assertEqual(attempts, 2)
        self.assertEqual(model.direction, "BUY")
        self.assertAlmostEqual(model.confidence, 0.72)
        # Caller message list was not mutated
        self.assertEqual(len(original_messages), 1)
        # Second call included invalid output + validation error feedback
        second_msgs = stub.calls[1]["messages"]
        self.assertEqual(len(second_msgs), 3)
        self.assertEqual(second_msgs[1]["role"], "assistant")
        self.assertIn("LONG", second_msgs[1]["content"])
        self.assertEqual(second_msgs[2]["role"], "user")
        self.assertIn("direction", second_msgs[2]["content"])
        self.assertIn("confidence", second_msgs[2]["content"])

    def test_structured_generation_exhausts_retries_without_fake_fallback(self) -> None:
        stub = _StubLLMClient(
            [
                "not even json",
                '{"symbol": "X", "direction": "HOLD", "confidence": -1}',
                '{"symbol": "X", "direction": "HOLD", "confidence": 2}',
            ]
        )
        resolved = ResolvedLLM(
            client=stub,
            provider="openai",
            model="gpt-4o",
            context_window=128_000,
            source="test",
        )
        with self.assertRaises(LLMSchemaValidationError) as ctx:
            generate_structured_with_schema_retries(
                resolved,
                [{"role": "user", "content": "Give trade plan"}],
                _TradePlanSchema,
                max_retries=2,
            )
        self.assertEqual(len(stub.calls), 3)
        self.assertEqual(ctx.exception.attempts, 3)
        self.assertTrue(len(ctx.exception.errors) >= 1)
        http_exc = ctx.exception.to_http_exception()
        self.assertEqual(http_exc.status_code, 422)
        self.assertEqual(http_exc.detail["code"], "LLM_SCHEMA_VALIDATION_FAILED")
        self.assertTrue(http_exc.detail["errors"])


if __name__ == "__main__":
    unittest.main()
