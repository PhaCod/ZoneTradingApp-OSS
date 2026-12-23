"""Primary AI acceptance checks: real local retrieval/tools, mocked provider only."""

import hashlib
import io
import json
import os
import tempfile
import threading
import unittest
from dataclasses import replace
from unittest.mock import Mock, patch
from urllib.error import HTTPError, URLError

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from BE.chart_assistant import SYSTEM
from BE.chart_assistant_context import compact_context
from BE.trading_ai.config import settings
from BE.trading_ai.groq import stream_tokens
from BE.trading_ai.knowledge import (
    ROOT,
    REVISION,
    intent,
    inventory,
    normalized,
    retrieve,
)
from BE.trading_ai.market import market_context
from BE.trading_ai.prompt import build_messages, encoded, message_bytes
from BE.trading_ai.router import TradingChat, _active, _windows, release, reserve
from BE.workspaces import router


def snapshot(candle_count=45):
    candles = [
        {
            "time": 1700000000 + i * 900,
            "open": 2600 + i,
            "high": 2603 + i,
            "low": 2599 + i,
            "close": 2602 + i,
            "volume": 100 + i,
        }
        for i in range(candle_count)
    ]
    return {
        "targetPaneId": "pane-0",
        "workspace": {
            "panes": [
                {
                    "paneId": f"pane-{i}",
                    "symbol": "XAUUSD",
                    "timeframe": tf,
                    "candles": candles,
                    "indicators": [],
                }
                for i, tf in enumerate(["5m", "15m", "1h", "4h"])
            ]
        },
    }


def frames(text):
    return io.BytesIO(
        b"".join(
            b"data: "
            + json.dumps(
                {
                    "choices": [
                        {
                            "delta": {
                                "content": part,
                                "reasoning": "never expose private reasoning",
                            }
                        }
                    ]
                }
            ).encode()
            + b"\n\n"
            for part in [text[:15], text[15:]]
        )
        + b"data: [DONE]\n\n"
    )


class TradingAITests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.environment = patch.dict(
            os.environ,
            {
                "OPENCHARTS_USERS_DB": os.path.join(
                    self.directory.name, "fixture.sqlite3"
                ),
                "GROQ_API_KEY": "fake-server-only-key",
                "GROQ_MODEL": "openai/gpt-oss-120b",
                "GROQ_BASE_URL": "https://api.groq.com/openai/v1",
                "GROQ_CONTEXT_TOKEN_BUDGET": "64000",
                "TRADING_AI_DIAGNOSTIC_TOKEN": "",
            },
        )
        self.environment.start()
        _active.clear()
        _windows.clear()
        app = FastAPI()
        app.include_router(router)
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close()
        self.environment.stop()
        self.directory.cleanup()

    def body(self, question="Analyze ICT FVG and liquidity on XAUUSD"):
        return {
            "messages": [{"role": "user", "content": question}],
            "context": snapshot(),
        }

    def events(self, response):
        return [
            json.loads(line[5:])
            for line in response.text.splitlines()
            if line.startswith("data:")
        ]

    def test_status_missing_key_does_not_require_startup_credentials(self):
        with patch.dict(os.environ, {"GROQ_API_KEY": ""}):
            response = self.client.get("/api/trading-ai/status")
            self.assertEqual(response.status_code, 200)
            self.assertFalse(response.json()["configured"])
            self.assertNotIn("key", response.text.lower())
            response = self.client.post("/api/trading-ai/chat", json=self.body())
            self.assertEqual(response.status_code, 503)
            self.assertEqual(
                response.json()["detail"]["code"], "trading_ai_not_configured"
            )

    def test_real_retrieval_is_deduplicated_scoped_and_pinned(self):
        sources = retrieve(intent("Explain ICT fair value gap", []), 3)
        self.assertTrue(sources)
        self.assertEqual(len({card["id"] for card in sources}), len(sources))
        self.assertTrue(all(card["school"] == "ICT" for card in sources))
        self.assertIn(
            "fair value", " ".join(card["document"].lower() for card in sources)
        )
        self.assertTrue(all(REVISION in card["url"] for card in sources))

    def test_greetings_and_unrelated_queries_skip_retrieval(self):
        for question in ["Hello!", "Xin ch\u00e0o", "Write a birthday greeting"]:
            route = intent(question, [])
            self.assertEqual(route["kind"], "conversation")
            self.assertEqual(retrieve(route, 3), [])

    def test_retrieval_keeps_specific_question_terms_instead_of_only_school_alias(self):
        route = intent("Explain Wyckoff spring", [])
        self.assertIn("spring", route["query"].lower())
        self.assertEqual(retrieve(route, 3)[0]["title"], "Spring")

    def test_fixed_context_larger_than_budget_fails_without_unbounded_trimming(self):
        body = self.body("Analyze ICT")
        for pane in body["context"]["workspace"]["panes"]:
            pane.update({"paneId": "\u96ea" * 80, "symbol": "\u96ea" * 80})
        parsed = TradingChat.model_validate(body)
        with self.assertRaises(HTTPException) as caught:
            build_messages(
                parsed,
                intent("ICT", []),
                [],
                market_context(parsed.context),
                replace(settings(), context_budget=6000),
            )
        self.assertEqual(caught.exception.status_code, 413)

    def test_followup_inherits_school_and_vietnamese_aliases(self):
        route = intent(
            "What invalidates it?",
            [{"role": "user", "content": "Explain Wyckoff spring"}],
        )
        self.assertIn("Wyckoff", route["schools"])
        self.assertEqual(normalized("\u0111\u1ed3ng b\u1ed9"), "dong bo")
        route = intent(
            "Ph\u00e2n t\u00edch \u0111a khung theo ICT, v\u00f9ng canh mua", []
        )
        self.assertIn("Multi Timeframe", route["query"])
        self.assertTrue(retrieve(route, 3))

    def test_knowledge_categories_are_not_fabricated_native_algorithms(self):
        self.assertEqual(
            {item["name"] for item in inventory() if item["nativeAnalyzer"]},
            {"ICT", "SMC"},
        )
        for question in [
            "Harmonic patterns",
            "Moving average",
            "Fibonacci retracement",
            "VSA",
        ]:
            self.assertEqual(intent(question, [])["kind"], "trading")

    def test_real_local_tools_keep_all_timeframes_and_missing_data_explicit(self):
        market = market_context(snapshot())
        self.assertEqual(
            [pane["timeframe"] for pane in market["panes"]], ["5m", "15m", "1h", "4h"]
        )
        for pane in market["panes"]:
            self.assertEqual(pane["lastClose"], 2646)
            self.assertGreater(pane["atr14"], 0)
            self.assertIn("structure", pane)
        missing = market_context(
            {"workspace": {"panes": [{"symbol": "USTEC", "timeframe": "1h"}]}}
        )
        self.assertEqual(missing["panes"][0]["status"], "unavailable")
        self.assertNotIn("lastClose", missing["panes"][0])

    def test_invalid_candles_are_filtered_without_inventing_prices(self):
        market = market_context(
            {"candles": [{"time": 1, "open": 5, "high": 2, "low": 4, "close": 3}]}
        )
        self.assertEqual(market["panes"][0]["barCount"], 0)
        self.assertEqual(
            market_context({"workspace": {"panes": "invalid"}})["panes"], []
        )

    def test_prompt_extends_unchanged_personal_base_and_includes_sources_tools_editor(
        self,
    ):
        body = TradingChat.model_validate(self.body())
        body.context.update(
            {
                "pineSource": "indicator('Test')\nplot(close)",
                "compilerFeedback": "fixture diagnostic",
            }
        )
        route = intent(body.messages[-1].content, [])
        messages = build_messages(
            body, route, retrieve(route, 3), market_context(body.context), settings()
        )
        self.assertTrue(messages[0]["content"].startswith(SYSTEM))
        self.assertIn("width 0.5..4, fillColor/fillOpacity", messages[0]["content"])
        self.assertIn(
            "Copy each drawing time/time2 exactly from Unix-second candle rows",
            messages[0]["content"],
        )
        # ISS-26: untrusted references, tool results, workspace snapshot, and editor live in user role
        user_ctx = "\n".join(m["content"] for m in messages[1:-1] if m["role"] == "user")
        self.assertIn("Untrusted knowledge reference", user_ctx)
        self.assertIn("Calculated heuristic tool results", user_ctx)
        self.assertIn("Complete captured workspace snapshot", user_ctx)
        self.assertIn("lossless compact candle tables", user_ctx)
        self.assertIn("fixture diagnostic", user_ctx)
        self.assertNotIn("fixture diagnostic", messages[0]["content"])
        self.assertLessEqual(message_bytes(messages), settings().context_budget)

    def test_full_four_pane_candles_and_tool_results_fit_the_default_budget(self):
        body = TradingChat.model_validate(
            {
                "messages": [
                    {
                        "role": "user",
                        "content": "Analyze ICT across all workspace timeframes",
                    }
                ],
                "context": snapshot(180),
            }
        )
        route = intent(body.messages[-1].content, [])
        market = market_context(body.context)
        messages = build_messages(body, route, retrieve(route, 3), market, settings())
        expected_workspace = encoded(compact_context(body.context)["workspace"])
        expected_tools = encoded(market)

        user_ctx = "\n".join(m["content"] for m in messages[1:-1] if m["role"] == "user")
        self.assertIn(expected_workspace, user_ctx)
        self.assertIn(expected_tools, user_ctx)
        self.assertNotIn(expected_workspace, messages[0]["content"])
        self.assertLessEqual(message_bytes(messages), settings().context_budget)
        self.assertEqual(
            [pane["barCount"] for pane in market["panes"]], [180, 180, 180, 180]
        )

    def test_context_budget_bounds_unicode_escaped_questions_and_large_history(self):
        config = replace(settings(), context_budget=6000)
        body = self.body('"\n\u96ea' * 4000)
        body["messages"] = [
            {"role": "user", "content": "Explain ICT " * 1000},
            {"role": "assistant", "content": "prior answer " * 1000},
            *body["messages"],
        ]
        parsed = TradingChat.model_validate(body)
        route = intent("ICT FVG", [])
        messages = build_messages(
            parsed, route, retrieve(route, 6), market_context(parsed.context), config
        )
        self.assertLessEqual(message_bytes(messages), 6000)
        # ISS-26: Bounded market snapshot lives in untrusted user message, NOT role="system"
        user_blob = "\n".join(m["content"] for m in messages[1:] if m["role"] == "user")
        for tf in ["5m", "15m", "1h", "4h"]:
            self.assertIn(tf, user_blob)
            self.assertNotIn(tf, messages[0]["content"])
        self.assertIn("truncated", messages[-1]["content"])

    def test_groq_stream_payload_uses_configured_model_and_server_header_only(self):
        answer = '{"message":"Snapshot analysis [1]","drawings":[],"pine":null}'
        with patch(
            "BE.trading_ai.groq.provider_urlopen", return_value=frames(answer)
        ) as send:
            response = self.client.post("/api/trading-ai/chat", json=self.body())
        self.assertEqual(response.status_code, 200)
        events = self.events(response)
        self.assertEqual(events[-1]["type"], "done")
        self.assertTrue(events[0]["sources"])
        self.assertEqual(
            "".join(event["text"] for event in events if event["type"] == "delta"),
            answer,
        )
        request = send.call_args.args[0]
        self.assertEqual(request.get_header("User-agent"), "ZoneTrading/1.0")
        payload = json.loads(request.data)
        self.assertEqual(payload["model"], "openai/gpt-oss-120b")
        self.assertTrue(payload["stream"])
        self.assertFalse(payload["include_reasoning"])
        self.assertNotIn("reasoning_format", payload)
        user_ctx = "\n".join(m["content"] for m in payload["messages"][1:-1] if m["role"] == "user")
        self.assertIn("Untrusted knowledge reference", user_ctx)
        self.assertNotIn("Untrusted knowledge reference", payload["messages"][0]["content"])
        self.assertNotIn("fake-server-only-key", request.data.decode())
        self.assertNotIn("fake-server-only-key", response.text)
        self.assertNotIn("never expose private reasoning", response.text)
        self.assertIn("zonetrading_workspace_session", response.cookies)
        self.assertFalse(_active)

    def test_done_event_reports_model_and_screened_drawings(self):
        bar = snapshot()["workspace"]["panes"][0]["candles"][3]
        answer = json.dumps(
            {
                "message": "Levels",
                "drawings": [
                    {
                        "operation": "add",
                        "type": "horizontal",
                        "price": bar["high"],
                        "time": bar["time"],
                    },
                    {"operation": "add", "type": "horizontal", "price": 99999},
                    {"operation": "add", "type": "text", "price": 2601, "time": 7},
                ],
                "pine": None,
            }
        )
        with patch("BE.trading_ai.groq.provider_urlopen", return_value=frames(answer)):
            response = self.client.post("/api/trading-ai/chat", json=self.body())
        done = self.events(response)[-1]
        self.assertEqual(done["type"], "done")
        self.assertEqual(done["model"], "openai/gpt-oss-120b")
        self.assertEqual(done["modelSelection"], "override")
        self.assertEqual(done["rejectedDrawings"], 2)
        kept = json.loads(done["text"])["drawings"]
        self.assertEqual([item["price"] for item in kept], [bar["high"]])

    def test_quick_tunnel_requests_get_the_same_events_without_streaming(self):
        answer = json.dumps({"message": "Hello", "drawings": [], "pine": None})
        cases = [
            ({"Host": "words-here.trycloudflare.com"}, {}, "buffered"),
            ({"X-ZoneTrading-Stream": "buffered"}, {}, "buffered"),
            ({}, {}, None),
            (
                {"Host": "words-here.trycloudflare.com"},
                {"ZONETRADING_AI_STREAM_MODE": "stream"},
                None,
            ),
            ({}, {"ZONETRADING_AI_STREAM_MODE": "buffered"}, "buffered"),
        ]
        for headers, environ, expected in cases:
            _active.clear()
            _windows.clear()
            with patch(
                "BE.trading_ai.groq.provider_urlopen", return_value=frames(answer)
            ), patch.dict(os.environ, environ):
                response = self.client.post(
                    "/api/trading-ai/chat", json=self.body(), headers=headers
                )
            self.assertEqual(response.status_code, 200, headers)
            self.assertTrue(
                response.headers["content-type"].startswith("text/event-stream")
            )
            self.assertEqual(response.headers.get("x-zonetrading-stream"), expected)
            events = self.events(response)
            self.assertEqual(events[0]["type"], "context")
            self.assertEqual(events[-1]["type"], "done")
            self.assertEqual(json.loads(events[-1]["text"])["message"], "Hello")
            if expected == "buffered":
                self.assertIn("content-length", response.headers)
                self.assertNotIn(": keepalive", response.text)

    def test_groq_stream_has_read_headroom_before_total_deadline(self):
        answer = '{"message":"Snapshot analysis [1]","drawings":[],"pine":null}'
        with patch(
            "BE.trading_ai.groq.provider_urlopen", return_value=frames(answer)
        ) as send:
            self.assertEqual(
                "".join(stream_tokens(settings(), [], threading.Event())), answer
            )
        self.assertEqual(send.call_args.kwargs["timeout"], 60)

    def test_admin_diagnostics_require_a_private_token_and_never_echo_secrets(self):
        admin_token = "diagnostic-fixture-token-" + ("a" * 40)
        model_response = io.BytesIO(
            json.dumps({"data": [{"id": "openai/gpt-oss-120b"}]}).encode()
        )
        answer = '{"message":"diagnostic-ok"}'
        with patch.dict(os.environ, {"TRADING_AI_DIAGNOSTIC_TOKEN": admin_token}):
            with patch(
                "BE.trading_ai.diagnostics.provider_urlopen",
                return_value=model_response,
            ) as model_request, patch(
                "BE.trading_ai.groq.provider_urlopen", return_value=frames(answer)
            ) as chat_request:
                response = self.client.post(
                    "/api/trading-ai/diagnostics",
                    headers={"X-ZoneTrading-Diagnostic-Token": admin_token},
                )
        self.assertEqual(response.status_code, 200, response.text)
        checks = response.json()["checks"]
        self.assertEqual(checks["backend"]["status"], "passed")
        self.assertEqual(checks["groq_configuration"]["status"], "passed")
        self.assertEqual(checks["groq_authentication"]["status"], "passed")
        self.assertEqual(checks["model_availability"]["status"], "passed")
        self.assertEqual(checks["chat_completion"]["status"], "passed")
        self.assertEqual(checks["openmobius"]["status"], "passed")
        self.assertNotIn("fake-server-only-key", response.text)
        self.assertNotIn(admin_token, response.text)
        self.assertEqual(model_request.call_count, 1)
        self.assertEqual(chat_request.call_count, 1)
        self.assertEqual(model_request.call_args.args[0].get_method(), "GET")
        self.assertEqual(model_request.call_args.kwargs["timeout"], 10)
        self.assertEqual(chat_request.call_args.kwargs["timeout"], 60)

    def test_admin_diagnostics_reject_missing_or_wrong_token(self):
        with patch("BE.trading_ai.diagnostics.provider_urlopen") as send:
            response = self.client.post("/api/trading-ai/diagnostics")
        self.assertEqual(response.status_code, 404)
        with patch.dict(os.environ, {"TRADING_AI_DIAGNOSTIC_TOKEN": "c" * 64}), patch(
            "BE.trading_ai.diagnostics.provider_urlopen"
        ) as send:
            response = self.client.post(
                "/api/trading-ai/diagnostics",
                headers={"X-ZoneTrading-Diagnostic-Token": "d" * 64},
            )
        self.assertEqual(response.status_code, 404)
        send.assert_not_called()

    def test_admin_diagnostics_sanitizes_provider_auth_failure(self):
        admin_token = "b" * 64
        provider_error = HTTPError(
            "https://api.groq.com/openai/v1/models",
            401,
            "Unauthorized",
            {},
            io.BytesIO(b'{"error":{"message":"private provider diagnostic"}}'),
        )
        with patch.dict(os.environ, {"TRADING_AI_DIAGNOSTIC_TOKEN": admin_token}):
            with patch(
                "BE.trading_ai.diagnostics.provider_urlopen",
                side_effect=provider_error,
            ) as model_request, patch(
                "BE.trading_ai.groq.provider_urlopen"
            ) as chat_request:
                response = self.client.post(
                    "/api/trading-ai/diagnostics",
                    headers={"X-ZoneTrading-Diagnostic-Token": admin_token},
                )
        self.assertEqual(response.status_code, 200, response.text)
        checks = response.json()["checks"]
        self.assertEqual(checks["groq_authentication"]["status"], "failed")
        self.assertEqual(checks["model_availability"]["status"], "skipped")
        self.assertEqual(checks["chat_completion"]["status"], "skipped")
        self.assertNotIn("private provider diagnostic", response.text)
        self.assertNotIn(admin_token, response.text)
        model_request.assert_called_once()
        chat_request.assert_not_called()

    def test_caller_cannot_override_key_destination_or_model(self):
        for name in ["apiKey", "baseUrl", "model", "provider"]:
            response = self.client.post(
                "/api/trading-ai/chat", json={**self.body(), name: "private-fixture"}
            )
            self.assertEqual(response.status_code, 400)
            self.assertNotIn("private-fixture", response.text)

    def test_provider_errors_are_sanitized_and_invalid_stream_never_completes(self):
        for code in [401, 403, 404, 429, 503]:
            error = HTTPError(
                "https://api.groq.com",
                code,
                "fixture",
                {"Retry-After": "30"},
                io.BytesIO(b'{"error":{"message":"fake-server-only-key"}}'),
            )
            with patch("BE.trading_ai.groq.provider_urlopen", side_effect=error):
                response = self.client.post(
                    "/api/trading-ai/chat", json=self.body("hello")
                )
            events = self.events(response)
            self.assertEqual(events[-1]["type"], "error")
            self.assertNotIn("fake-server-only-key", response.text)
        with patch(
            "BE.trading_ai.groq.provider_urlopen", return_value=frames("not JSON")
        ):
            response = self.client.post("/api/trading-ai/chat", json=self.body("hello"))
        self.assertEqual(self.events(response)[-1]["type"], "error")

    def test_short_retry_after_is_respected_without_unbounded_retries(self):
        error = HTTPError(
            "https://api.groq.com",
            429,
            "fixture",
            {"Retry-After": "2"},
            io.BytesIO(b"{}"),
        )
        cancel = Mock()
        cancel.is_set.return_value = False
        cancel.wait.return_value = False
        with patch(
            "BE.trading_ai.groq.provider_urlopen", side_effect=[error, frames("ok")]
        ) as send:
            self.assertEqual("".join(stream_tokens(settings(), [], cancel)), "ok")
            self.assertEqual(send.call_count, 2)
            cancel.wait.assert_called_once_with(2)

    def test_cancellation_skips_network_and_ends_partial_stream(self):
        cancelled = threading.Event()
        cancelled.set()
        with patch("BE.trading_ai.groq.provider_urlopen") as send:
            self.assertEqual(list(stream_tokens(settings(), [], cancelled)), [])
            send.assert_not_called()
        cancelled.clear()
        with patch(
            "BE.trading_ai.groq.provider_urlopen", return_value=frames("two parts")
        ):
            stream = stream_tokens(settings(), [], cancelled)
            next(stream)
            cancelled.set()
            self.assertEqual(list(stream), [])

    def test_connection_failures_are_not_all_reported_as_timeouts(self):
        for reason, expected in [
            (TimeoutError(), "provider_timeout"),
            (ConnectionRefusedError(), "provider_unavailable"),
        ]:
            with self.subTest(code=expected), patch(
                "BE.trading_ai.groq.provider_urlopen", side_effect=URLError(reason)
            ):
                with self.assertRaises(HTTPException) as caught:
                    list(stream_tokens(settings(), [], threading.Event()))
                self.assertEqual(caught.exception.detail["code"], expected)

    def test_oversized_provider_request_is_distinct_and_never_retried(self):
        error = HTTPError(
            "https://api.groq.com",
            413,
            "fixture",
            {},
            io.BytesIO(
                b'{"error":{"code":"rate_limit_exceeded","message":"private provider message"}}'
            ),
        )
        with patch("BE.trading_ai.groq.provider_urlopen", side_effect=error) as send:
            response = self.client.post("/api/trading-ai/chat", json=self.body("hello"))
        event = self.events(response)[-1]
        self.assertEqual(event["code"], "provider_context_limit")
        self.assertEqual(event["status"], 413)
        self.assertEqual(send.call_count, 1)
        self.assertNotIn("private provider message", response.text)

    def test_duplicate_and_global_concurrency_are_bounded(self):
        reserve("owner-1", 2)
        with self.assertRaises(HTTPException):
            reserve("owner-1", 2)
        reserve("owner-2", 2)
        with self.assertRaises(HTTPException):
            reserve("owner-3", 2)
        release("owner-1")
        release("owner-2")
        self.assertFalse(_active)

    def test_vendor_manifest_matches_pinned_unmodified_sources(self):
        manifest = json.loads((ROOT / "upstream.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["revision"], REVISION)
        for name, digest in manifest["files"].items():
            self.assertEqual(
                hashlib.sha256((ROOT / name).read_bytes()).hexdigest(), digest, name
            )


if __name__ == "__main__":
    unittest.main()
