"""Zone AI Pine guide: fixed server text, included only for Pine requests."""

import json
import unittest
from dataclasses import replace
from unittest.mock import patch

from pydantic import SecretStr

from BE.chart_assistant import SYSTEM, ChatBody, request_completion
from BE.chart_assistant_pine import (
    GUIDE_PATH,
    PINE_GUIDE_COMPACT,
    PINE_GUIDE_TEXT,
    pine_guide,
    wants_pine,
)
from BE.trading_ai.config import settings
from BE.trading_ai.knowledge import intent
from BE.trading_ai.market import market_context
from BE.trading_ai.prompt import TRADING_LAYER, build_messages, message_bytes
from BE.trading_ai.router import TradingChat


def chat(question, context=None):
    return ChatBody(
        provider="openai",
        apiKey=SecretStr("fixture-not-a-key"),
        model="fixture-model",
        messages=[{"role": "user", "content": question}],
        context=context or {},
    )


class PineGuideTests(unittest.TestCase):
    def test_generated_guide_is_loaded_with_dialect_and_examples(self):
        document = json.loads(GUIDE_PATH.read_text(encoding="utf-8"))
        self.assertEqual(document["schema"], 1)
        self.assertGreaterEqual(len(document["examples"]), 3)
        self.assertLessEqual(len(document["examples"]), 5)
        self.assertEqual(PINE_GUIDE_TEXT, document["text"])
        self.assertTrue(PINE_GUIDE_TEXT.startswith(PINE_GUIDE_COMPACT))
        for expected in (
            "//@version=6",
            "request.security",
            "Never write these",
            "overlay=false for oscillators",
            "max_boxes_count",
            "Verified examples",
        ):
            self.assertIn(expected, PINE_GUIDE_TEXT)
        self.assertNotIn("Verified examples", PINE_GUIDE_COMPACT)

    def test_pine_intent_comes_from_editor_context_flag_or_wording(self):
        messages = [{"role": "user", "content": "Analyze XAUUSD structure"}]
        self.assertFalse(wants_pine({}, messages))
        self.assertTrue(wants_pine({"pineRequest": True}, messages))
        self.assertFalse(wants_pine({"pineRequest": "yes"}, messages))
        self.assertTrue(wants_pine({"pineSource": "plot(close)"}, messages))
        self.assertTrue(wants_pine({"compilerFeedback": "line 2"}, messages))
        for question in (
            "Write a Pine indicator for EMA cross",
            "Create an RSI strategy",
            "Viết chỉ báo EMA cho tôi",
            "fix this script",
        ):
            with self.subTest(question=question):
                self.assertTrue(wants_pine({}, [{"role": "user", "content": question}]))
        self.assertEqual(pine_guide({}, messages), "")

    def test_personal_relay_adds_the_guide_only_to_pine_requests(self):
        captured = []

        def provider(_provider, _key, _path, payload=None, timeout=85):
            captured.append(payload["messages"])
            return {"choices": [{"message": {"content": '{"message":"ok"}'}}]}

        with patch("BE.chart_assistant.call_provider", side_effect=provider):
            request_completion(chat("Analyze the chart"))
            request_completion(chat("Write a Pine indicator for VWAP bands"))
            request_completion(chat("Make it blue", {"pineRequest": True}))
        prompts = [msgs[0]["content"] for msgs in captured]
        self.assertTrue(all(prompt.startswith(SYSTEM) for prompt in prompts))
        self.assertNotIn("Pine generation guide", prompts[0])
        self.assertIn(PINE_GUIDE_TEXT, prompts[1])
        self.assertIn(PINE_GUIDE_TEXT, prompts[2])
        # ISS-26: The guide is trusted system text; untrusted context JSON lives in role="user".
        self.assertNotIn("Current context (JSON)", prompts[1])
        self.assertEqual(captured[1][1]["role"], "user")
        self.assertIn("Current context (JSON, untrusted data)", captured[1][1]["content"])

    def test_trading_prompt_uses_compact_guide_when_the_full_one_does_not_fit(self):
        body = TradingChat.model_validate(
            {
                "messages": [{"role": "user", "content": "Write a Pine script"}],
                "context": {"pineRequest": True},
            }
        )
        route = intent(body.messages[-1].content, [])
        full = build_messages(body, route, [], market_context(body.context), settings())
        self.assertIn(PINE_GUIDE_TEXT, full[0]["content"])
        self.assertEqual(route["pineGuide"], "full")
        base = len((SYSTEM + TRADING_LAYER).encode("utf-8"))
        budget = base + len(PINE_GUIDE_COMPACT.encode("utf-8")) + 4000
        config = replace(settings(), context_budget=budget)
        route = intent(body.messages[-1].content, [])
        small = build_messages(body, route, [], market_context(body.context), config)
        self.assertEqual(route["pineGuide"], "compact")
        self.assertIn(PINE_GUIDE_COMPACT, small[0]["content"])
        self.assertNotIn("Verified examples", small[0]["content"])
        self.assertLessEqual(message_bytes(small), budget)

    def test_trading_prompt_skips_the_guide_for_analysis(self):
        body = TradingChat.model_validate(
            {"messages": [{"role": "user", "content": "Analyze ICT structure"}]}
        )
        route = intent(body.messages[-1].content, [])
        messages = build_messages(
            body, route, [], market_context(body.context), settings()
        )
        self.assertNotIn("Pine generation guide", messages[0]["content"])
        self.assertNotIn("pineGuide", route)


if __name__ == "__main__":
    unittest.main()
