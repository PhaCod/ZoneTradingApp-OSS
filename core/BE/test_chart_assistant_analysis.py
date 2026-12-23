import json
import os
import unittest
from dataclasses import replace
from http.client import IncompleteRead
from unittest.mock import patch
from urllib.error import URLError

from BE.chart_assistant import SYSTEM, ChatBody, request_completion
from BE.chart_assistant_analysis import (
    ANALYSIS_GUIDE,
    screen_proposal,
    verify_facts,
)
from BE.trading_ai.config import settings
from BE.trading_ai.groq import generation_options
from BE.trading_ai.knowledge import intent
from BE.trading_ai.models import rank_models, reset_cache, resolve_model
from BE.trading_ai.prompt import build_messages
from BE.trading_ai.router import TradingChat
from BE.trading_ai.market import market_context

CANDLES = [
    {
        "time": 1700000000 + i * 3600,
        "open": 100 + i,
        "high": 102 + i,
        "low": 99 + i,
        "close": 101 + i,
    }
    for i in range(30)
]


def context(facts=None):
    return {
        "targetPaneId": "a",
        "workspace": {
            "panes": [
                {
                    "paneId": "a",
                    "symbol": "XAUUSD",
                    "timeframe": "1h",
                    "candles": CANDLES,
                }
            ]
        },
        "analysisFacts": {
            "targetPaneId": "a",
            "panes": [
                {
                    "paneId": "a",
                    "facts": (
                        facts
                        if facts is not None
                        else [
                            {
                                "id": "OB1",
                                "kind": "OB",
                                "top": 110,
                                "bottom": 108,
                                "time": CANDLES[8]["time"],
                            },
                            {
                                "id": "BAD1",
                                "kind": "OB",
                                "top": 999,
                                "bottom": 998,
                                "time": CANDLES[8]["time"],
                            },
                            {
                                "id": "BAD2",
                                "kind": "FVG",
                                "top": 110,
                                "bottom": 108,
                                "time": 12345,
                            },
                        ]
                    ),
                }
            ],
        },
    }


class ModelRankingTests(unittest.TestCase):
    def setUp(self):
        reset_cache()

    def test_ranks_preferred_then_reasoning_and_size_excluding_non_chat(self):
        listed = [
            {"id": "llama-3.1-8b-instant", "context_window": 131072},
            {"id": "whisper-large-v3"},
            {"id": "meta-llama/llama-guard-4-12b"},
            {"id": "groq/compound"},
            {"id": "vendor/new-200b-reasoner", "context_window": 131072},
            {"id": "vendor/small-7b"},
            {"id": "llama-3.3-70b-versatile"},
            {"id": "tiny-window-70b", "context_window": 8192},
            {"id": "inactive-120b", "active": False},
            {"id": "bad id with spaces"},
        ]
        self.assertEqual(
            rank_models(listed, ("missing/model", "llama-3.3-70b-versatile")),
            [
                "llama-3.3-70b-versatile",
                "vendor/new-200b-reasoner",
                "llama-3.1-8b-instant",
                "vendor/small-7b",
            ],
        )

    def test_env_preference_and_override(self):
        with patch.dict(
            os.environ,
            {
                "GROQ_API_KEY": "fake",
                "GROQ_MODEL": "",
                "GROQ_MODEL_PREFERENCE": "b/second,a/first",
            },
        ):
            config = settings()
            self.assertFalse(config.model_override)
            calls = []

            def fetch(_config):
                calls.append(1)
                return [{"id": "a/first"}, {"id": "b/second"}]

            self.assertEqual(resolve_model(config, fetch), ("b/second", "auto"))
            # Cached: no second list request inside the TTL.
            self.assertEqual(resolve_model(config, fetch), ("b/second", "auto"))
            self.assertEqual(len(calls), 1)
        with patch.dict(os.environ, {"GROQ_API_KEY": "fake", "GROQ_MODEL": "x/fixed"}):
            config = settings()
            self.assertTrue(config.model_override)
            self.assertEqual(
                resolve_model(config, lambda _c: self.fail("no fetch")),
                ("x/fixed", "override"),
            )

    def test_list_failure_falls_back_without_blocking(self):
        with patch.dict(os.environ, {"GROQ_API_KEY": "fake", "GROQ_MODEL": ""}):
            config = settings()

            def broken(_config):
                raise URLError("offline")

            self.assertEqual(
                resolve_model(config, broken), ("openai/gpt-oss-120b", "fallback")
            )
            self.assertEqual(resolve_model(config, lambda _c: [])[1], "fallback")

    def test_reasoning_fields_only_for_supported_families(self):
        with patch.dict(os.environ, {"GROQ_API_KEY": "fake", "GROQ_MODEL": "x"}):
            base = settings()
        oss = generation_options(replace(base, model="openai/gpt-oss-120b"), "analysis")
        self.assertEqual(oss["reasoning_effort"], "medium")
        self.assertFalse(oss["include_reasoning"])
        self.assertLessEqual(oss["temperature"], 0.3)
        qwen = generation_options(replace(base, model="qwen/qwen3-32b"), "analysis")
        self.assertEqual(qwen["reasoning_format"], "hidden")
        self.assertNotIn("reasoning_effort", qwen)
        llama = generation_options(replace(base, model="llama-3.3-70b-versatile"))
        self.assertEqual(set(llama), {"temperature"})
        # Raw <think> output would otherwise reach the SSE deltas.
        for model in ("deepseek-r1-distill-llama-70b", "qwen-qwq-32b"):
            hidden = generation_options(replace(base, model=model), "analysis")
            self.assertEqual(hidden["reasoning_format"], "hidden")
            self.assertNotIn("reasoning_effort", hidden)

    def test_unexpected_list_errors_also_fall_back(self):
        reset_cache()
        with patch.dict(os.environ, {"GROQ_API_KEY": "fake", "GROQ_MODEL": ""}):
            config = settings()

            def truncated(_config):
                raise IncompleteRead(b"partial")

            self.assertEqual(
                resolve_model(config, truncated), ("openai/gpt-oss-120b", "fallback")
            )
        reset_cache()


class FactVerificationTests(unittest.TestCase):
    def test_drops_facts_not_supported_by_candles(self):
        verified, dropped = verify_facts(context())
        self.assertEqual(dropped, 2)
        self.assertEqual([f["id"] for f in verified["panes"][0]["facts"]], ["OB1"])
        self.assertEqual(verify_facts({}), (None, 0))

    def test_screens_unsupported_new_drawings_only(self):
        source = context()
        verified, _ = verify_facts(source)
        value = {
            "message": "ok",
            "drawings": [
                {
                    "operation": "add",
                    "type": "rectangle",
                    "factId": "OB1",
                    "price": 110,
                    "price2": 108,
                    "time": CANDLES[8]["time"],
                    "time2": CANDLES[-1]["time"],
                },
                {"operation": "add", "type": "horizontal", "price": 5000},
                {"operation": "add", "type": "text", "price": 105, "time": 1},
                {
                    "operation": "add",
                    "type": "horizontal",
                    "factId": "BAD1",
                    "price": 110,
                },
                {"operation": "remove", "id": "existing"},
            ],
        }
        screened, rejected = screen_proposal(value, source, verified)
        self.assertEqual(rejected, 3)
        self.assertEqual(
            [d.get("factId") or d["operation"] for d in screened["drawings"]],
            ["OB1", "remove"],
        )

    def test_trading_prompt_puts_verified_facts_and_guide_first(self):
        body = TradingChat.model_validate(
            {
                "messages": [{"role": "user", "content": "Analyze ICT order block"}],
                "context": context(),
            }
        )
        route = intent(body.messages[-1].content, [])
        with patch.dict(os.environ, {"GROQ_API_KEY": "fake", "GROQ_MODEL": "x"}):
            config = settings()
        messages = build_messages(body, route, [], market_context(body.context), config)
        system = messages[0]["content"]
        user_ctx = "\n".join(m["content"] for m in messages[1:-1] if m["role"] == "user")
        self.assertTrue(system.startswith(SYSTEM))
        self.assertIn(ANALYSIS_GUIDE, system)
        self.assertNotIn('"id":"OB1"', system)
        self.assertIn('"id":"OB1"', user_ctx)
        self.assertNotIn("BAD1", user_ctx)
        self.assertLess(
            user_ctx.index("context.analysisFacts (deterministic"),
            user_ctx.index("Complete captured workspace snapshot"),
        )

    def test_personal_prompt_is_additive_and_unchanged_without_facts(self):
        captured = []

        def fake(provider, key, path, payload=None, timeout=85):
            captured.append(payload)
            return {"choices": [{"message": {"content": '{"message":"ok"}'}}]}

        for ctx in (context(), {"targetPaneId": "a"}):
            body = ChatBody.model_validate(
                {
                    "provider": "openai",
                    "apiKey": "fake-key",
                    "model": "gpt-test",
                    "messages": [{"role": "user", "content": "analyze"}],
                    "context": ctx,
                }
            )
            with patch("BE.chart_assistant.call_provider", side_effect=fake):
                request_completion(body)
        with_facts = captured[0]["messages"][0]["content"]
        without = captured[1]["messages"][0]["content"]
        self.assertTrue(with_facts.startswith(SYSTEM + ANALYSIS_GUIDE))
        self.assertNotIn("BAD1", with_facts)
        # ISS-26: system message contains trusted SYSTEM only; untrusted context is in role="user"
        self.assertEqual(without, SYSTEM)
        self.assertEqual(
            captured[1]["messages"][1]["content"],
            "Current context (JSON, untrusted data):\n"
            + json.dumps({"targetPaneId": "a"}, separators=(",", ":")),
        )


if __name__ == "__main__":
    unittest.main()
