import io
import json
import os
import tempfile
import unittest
import time
from unittest.mock import patch
from urllib.error import HTTPError, URLError
from BE.chart_assistant_context import compact_context, candle_table

from fastapi import FastAPI
from fastapi.testclient import TestClient
from BE.workspaces import router


class ChartAssistantTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.env = patch.dict(
            os.environ,
            {"OPENCHARTS_USERS_DB": os.path.join(self.directory.name, "test.sqlite3")},
        )
        self.env.start()
        app = FastAPI()
        app.include_router(router)
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close()
        self.env.stop()
        self.directory.cleanup()

    def body(self, provider="openai"):
        return {
            "provider": provider,
            "apiKey": "test-key-not-for-storage",
            "model": "fixture-model",
            "messages": [{"role": "user", "content": "Analyze the chart"}],
            "context": {"symbol": "XAUUSD", "candles": []},
        }

    def test_all_three_native_provider_formats_and_secret_headers(self):
        for provider, reply in [
            (
                "openai",
                {
                    "choices": [
                        {"message": {"content": '{"message":"ok","drawings":[]}'}}
                    ]
                },
            ),
            (
                "claude",
                {
                    "content": [
                        {"type": "text", "text": '{"message":"ok","drawings":[]}'}
                    ]
                },
            ),
            (
                "gemini",
                {
                    "candidates": [
                        {
                            "content": {
                                "parts": [
                                    {"text": "private reasoning", "thought": True},
                                    {"text": '{"message":"ok","drawings":[]}'},
                                ]
                            }
                        }
                    ]
                },
            ),
        ]:
            with self.subTest(provider=provider), patch(
                "BE.chart_assistant.urlopen",
                return_value=io.BytesIO(json.dumps(reply).encode()),
            ) as send:
                response = self.client.post(
                    "/api/assistant/chat", json=self.body(provider)
                )
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(json.loads(response.json()["text"])["message"], "ok")
                request = send.call_args.args[0]
                self.assertNotIn("test-key-not-for-storage", request.full_url)
                self.assertNotIn("test-key-not-for-storage", request.data.decode())
                headers = {key.lower(): value for key, value in request.header_items()}
                key_header = {
                    "openai": "authorization",
                    "claude": "x-api-key",
                    "gemini": "x-goog-api-key",
                }[provider]
                self.assertIn("test-key-not-for-storage", headers[key_header])
                self.assertEqual(send.call_args.kwargs["timeout"], 85)
        with open(os.environ["OPENCHARTS_USERS_DB"], "rb") as database:
            self.assertNotIn(b"test-key-not-for-storage", database.read())

    def test_models_are_normalized_for_each_provider(self):
        for provider, payload, expected in [
            (
                "openai",
                {"data": [{"id": "z-model"}, {"id": "a-model"}]},
                ["a-model", "z-model"],
            ),
            ("claude", {"data": [{"id": "claude-model"}]}, ["claude-model"]),
            (
                "gemini",
                {
                    "models": [
                        {
                            "name": "models/gemini-model",
                            "supportedGenerationMethods": ["generateContent"],
                        },
                        {
                            "name": "models/embedding",
                            "supportedGenerationMethods": ["embedContent"],
                        },
                    ]
                },
                ["gemini-model"],
            ),
        ]:
            with patch(
                "BE.chart_assistant.urlopen",
                return_value=io.BytesIO(json.dumps(payload).encode()),
            ):
                response = self.client.post(
                    "/api/assistant/models",
                    json={"provider": provider, "apiKey": "test-key"},
                )
                self.assertEqual(response.json()["models"], expected)
                self.assertEqual(
                    sorted(item["id"] for item in response.json()["catalog"]), expected
                )
                self.assertFalse(response.json()["truncated"])

    def test_models_follow_provider_pages_and_keep_display_names(self):
        for provider, pages, query in [
            (
                "claude",
                [
                    {
                        "data": [{"id": "claude-new", "display_name": "Claude New"}],
                        "has_more": True,
                        "last_id": "cursor/+?",
                    },
                    {
                        "data": [{"id": "claude-old", "display_name": "Claude Old"}],
                        "has_more": False,
                    },
                ],
                "after_id=cursor%2F%2B%3F",
            ),
            (
                "gemini",
                [
                    {
                        "models": [
                            {
                                "name": "models/gemini-flash",
                                "displayName": "Gemini Flash",
                                "supportedGenerationMethods": ["generateContent"],
                            }
                        ],
                        "nextPageToken": "cursor/+?",
                    },
                    {
                        "models": [
                            {
                                "name": "models/gemini-pro",
                                "displayName": "Gemini Pro",
                                "supportedGenerationMethods": ["generateContent"],
                            }
                        ]
                    },
                ],
                "pageToken=cursor%2F%2B%3F",
            ),
        ]:
            with self.subTest(provider=provider), patch(
                "BE.chart_assistant.urlopen",
                side_effect=[io.BytesIO(json.dumps(page).encode()) for page in pages],
            ) as send:
                response = self.client.post(
                    "/api/assistant/models",
                    json={"provider": provider, "apiKey": "private-key"},
                )
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(len(response.json()["catalog"]), 1)
                self.assertEqual(send.call_count, 1)
                self.assertEqual(send.call_args.kwargs["timeout"], 20)
                self.assertEqual(response.json()["nextCursor"], "cursor/+?")
                self.assertNotEqual(
                    response.json()["catalog"][0]["name"],
                    response.json()["catalog"][0]["id"],
                )
                next_page = self.client.post(
                    "/api/assistant/models",
                    json={
                        "provider": provider,
                        "apiKey": "private-key",
                        "cursor": response.json()["nextCursor"],
                    },
                )
                self.assertEqual(next_page.status_code, 200, next_page.text)
                self.assertEqual(len(next_page.json()["catalog"]), 1)
                self.assertEqual(next_page.json()["nextCursor"], "")
                self.assertEqual(send.call_count, 2)
                self.assertIn(query, send.call_args.args[0].full_url)
                self.assertNotIn("private-key", response.text)

    def test_model_discovery_excludes_non_text_and_bounds_repeated_pages(self):
        with patch(
            "BE.chart_assistant.urlopen",
            return_value=io.BytesIO(
                json.dumps(
                    {
                        "data": [
                            {"id": "gpt-text", "created": 2},
                            {"id": "gpt-older", "created": 1},
                            {"id": "text-embedding-3"},
                            {"id": "gpt-realtime"},
                            {"id": "gpt-image"},
                            {"id": "gpt-audio"},
                            {"id": "tts-1"},
                            {"id": "../../invalid?"},
                            None,
                        ]
                    }
                ).encode()
            ),
        ):
            result = self.client.post(
                "/api/assistant/models", json={"provider": "openai", "apiKey": "key"}
            ).json()
            self.assertEqual(result["models"], ["gpt-older", "gpt-text"])
            self.assertEqual(result["catalog"][0]["id"], "gpt-text")
        page = {"data": [{"id": "claude-model"}], "has_more": True, "last_id": "same"}
        with patch(
            "BE.chart_assistant.urlopen",
            side_effect=lambda *args, **kwargs: io.BytesIO(json.dumps(page).encode()),
        ) as send:
            response = self.client.post(
                "/api/assistant/models", json={"provider": "claude", "apiKey": "key"}
            )
            self.assertEqual(send.call_count, 1)
            self.assertEqual(response.json()["nextCursor"], "same")
            response = self.client.post(
                "/api/assistant/models",
                json={"provider": "claude", "apiKey": "key", "cursor": "same"},
            )
            self.assertEqual(send.call_count, 2)
            self.assertEqual(response.json()["nextCursor"], "")

    def test_validation_does_not_echo_credentials_and_disallows_custom_destinations(
        self,
    ):
        body = self.body()
        body["apiKey"] = ["private-invalid-value"]
        response = self.client.post("/api/assistant/chat", json=body)
        self.assertEqual(response.status_code, 400)
        self.assertNotIn("private-invalid-value", response.text)
        body = self.body()
        body["baseUrl"] = "http://127.0.0.1:8000"
        self.assertEqual(
            self.client.post("/api/assistant/chat", json=body).status_code, 400
        )
        body = self.body("gemini")
        body["model"] = "models/../../secret"
        with patch("BE.chart_assistant.urlopen") as send:
            self.assertEqual(
                self.client.post("/api/assistant/chat", json=body).status_code, 400
            )
            send.assert_not_called()

    def test_provider_errors_never_echo_upstream_details_or_keys(self):
        for status, expected in [(401, 401), (403, 403), (429, 429), (500, 503)]:
            error = HTTPError(
                "https://api.openai.com/v1/chat/completions",
                status,
                "test-key-not-for-storage",
                {},
                io.BytesIO(b"private provider body"),
            )
            with patch("BE.chart_assistant.urlopen", side_effect=error):
                response = self.client.post("/api/assistant/chat", json=self.body())
            self.assertEqual(response.status_code, expected)
            self.assertNotIn("test-key-not-for-storage", response.text)
            self.assertNotIn("private provider body", response.text)

    def test_quota_and_rate_limit_have_distinct_safe_codes_without_extra_calls(self):
        for upstream, expected in [
            ("insufficient_quota", "provider_quota_exceeded"),
            ("credit_balance_exhausted", "provider_quota_exceeded"),
            ("project_spend_limit_exceeded", "provider_quota_exceeded"),
            ("organization_usage_limit_exceeded", "provider_quota_exceeded"),
            ("rate_limit_exceeded", "provider_rate_limit"),
        ]:
            payload = {
                "error": {
                    "code": upstream,
                    "message": "private key test-key-not-for-storage; provider body",
                }
            }
            error = HTTPError(
                "https://api.openai.com/v1/chat/completions",
                429,
                "private",
                {"Retry-After": "12"},
                io.BytesIO(json.dumps(payload).encode()),
            )
            with patch("BE.chart_assistant.urlopen", side_effect=error) as send:
                response = self.client.post("/api/assistant/chat", json=self.body())
                self.assertEqual(response.status_code, 429)
                self.assertEqual(response.json()["detail"]["code"], expected)
                self.assertEqual(send.call_count, 1)
                self.assertNotIn("test-key-not-for-storage", response.text)
                self.assertNotIn("provider body", response.text)
                if expected == "provider_rate_limit":
                    self.assertEqual(response.json()["detail"]["retryAfterSeconds"], 12)
                else:
                    self.assertNotIn("retryAfterSeconds", response.json()["detail"])

    def test_openai_catalog_removes_unsupported_retired_and_duplicate_models(self):
        ids = [
            "gpt-5-pro",
            "o3-pro",
            "o1-preview",
            "o1-mini",
            "gpt-4.1",
            "gpt-4.1-2025-04-14",
            "gpt-4.1-mini",
            "gpt-4.1-mini-2025-04-14",
            "ft:gpt-4.1:project:test",
            "retired-model",
        ]
        payload = {
            "data": [
                {
                    "id": name,
                    "shutdown_date": "2000-01-01" if name == "retired-model" else None,
                }
                for name in ids
            ]
        }
        with patch(
            "BE.chart_assistant.urlopen",
            return_value=io.BytesIO(json.dumps(payload).encode()),
        ) as send:
            response = self.client.post(
                "/api/assistant/models", json={"provider": "openai", "apiKey": "key"}
            )
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()["models"], ["gpt-4.1", "gpt-4.1-mini"])
            self.assertEqual(response.json()["catalog"][0]["id"], "gpt-4.1-mini")
            self.assertEqual(send.call_count, 1)
            self.assertEqual(send.call_args.args[0].method, "GET")

    def test_missing_empty_and_oversized_provider_output_is_rejected(self):
        for raw in [b"not json", b"{}", b"x" * 2_000_001]:
            with patch("BE.chart_assistant.urlopen", return_value=io.BytesIO(raw)):
                self.assertEqual(
                    self.client.post(
                        "/api/assistant/chat", json=self.body()
                    ).status_code,
                    502,
                )

    def test_guest_origin_and_body_limits(self):
        self.assertEqual(
            self.client.post(
                "/api/assistant/chat",
                json=self.body(),
                headers={"Origin": "https://foreign.example"},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                "/api/assistant/chat", content=b"x" * 2_000_001
            ).status_code,
            413,
        )

    def test_timeouts_are_bounded_safe_and_distinct_from_quota(self):
        for error in [
            TimeoutError("private timeout detail"),
            URLError(TimeoutError("private timeout detail")),
            HTTPError(
                "https://provider.invalid",
                524,
                "private timeout detail",
                {},
                io.BytesIO(b"<html>private upstream body</html>"),
            ),
        ]:
            with self.subTest(error=type(error).__name__), patch(
                "BE.chart_assistant.urlopen", side_effect=error
            ) as send:
                response = self.client.post(
                    "/api/assistant/chat", json=self.body("gemini")
                )
                self.assertEqual(response.status_code, 504)
                self.assertEqual(response.json()["detail"]["code"], "provider_timeout")
                self.assertNotIn("private", response.text)
                self.assertEqual(send.call_count, 1)

        def slow_completion(body):
            time.sleep(0.05)
            return {"text": "late"}

        with patch("BE.chart_assistant.CHAT_DEADLINE_SECONDS", 0.005), patch(
            "BE.chart_assistant.request_completion", side_effect=slow_completion
        ):
            response = self.client.post("/api/assistant/chat", json=self.body())
            self.assertEqual(response.status_code, 504)
            self.assertEqual(response.json()["detail"]["code"], "provider_timeout")
            self.assertNotIn("text", response.json())

    def test_model_discovery_has_a_total_deadline(self):
        def slow_discovery(*_args):
            time.sleep(0.05)
            return {"models": [], "catalog": [], "truncated": False, "nextCursor": ""}

        with patch("BE.chart_assistant.MODEL_LIST_DEADLINE_SECONDS", 0.005), patch(
            "BE.chart_assistant.discover_models", side_effect=slow_discovery
        ) as discover:
            response = self.client.post(
                "/api/assistant/models",
                json={"provider": "gemini", "apiKey": "test-key"},
            )
        self.assertEqual(response.status_code, 504)
        self.assertEqual(response.json()["detail"]["code"], "provider_models_timeout")
        discover.assert_called_once()

    def test_gemini_38_uses_supported_low_thinking_without_switching_model(self):
        for model in ["gemini-3.8-flash", "gemini-2.5-flash"]:
            body = self.body("gemini")
            body["model"] = model
            body["messages"][0][
                "content"
            ] = "Analyze multi-timeframe XAUUSD ICT buy and sell zones"
            reply = {
                "candidates": [
                    {"content": {"parts": [{"text": '{"message":"ok","drawings":[]}'}]}}
                ]
            }
            with patch(
                "BE.chart_assistant.urlopen",
                return_value=io.BytesIO(json.dumps(reply).encode()),
            ) as send:
                response = self.client.post("/api/assistant/chat", json=body)
                self.assertEqual(response.status_code, 200, response.text)
                request = send.call_args.args[0]
                self.assertIn(model + ":generateContent", request.full_url)
                config = json.loads(request.data)["generationConfig"]
                self.assertEqual(config["maxOutputTokens"], 8192)
                if model.startswith("gemini-3"):
                    self.assertEqual(config["thinkingConfig"], {"thinkingLevel": "LOW"})
                else:
                    self.assertNotIn("thinkingConfig", config)

    def test_model_snapshot_compaction_preserves_every_bar_pane_and_price(self):
        bars = [
            {
                "time": 1_700_000_000 + index * 60,
                "open": 2600.12345,
                "high": 2602.54321,
                "low": 2598.23456,
                "close": 2601.99999,
                "volume": index,
            }
            for index in range(180)
        ]
        panes = [
            {
                "paneId": str(index),
                "symbol": "XAUUSD" if index < 3 else "USTEC",
                "timeframe": ["1m", "15m", "1h", "4h"][index],
                "candles": bars,
                "indicators": [],
            }
            for index in range(4)
        ]
        source = {
            "targetPaneId": "0",
            "candles": bars,
            "indicators": [],
            "drawings": [{"id": "a", "price": 2600.12345}],
            "workspace": {"panes": panes},
        }
        original = json.dumps(source)
        result = compact_context(source)
        self.assertLess(len(json.dumps(result)), len(original) * 0.65)
        self.assertEqual(len(result["workspace"]["panes"]), 4)
        self.assertNotIn("candles", result)
        for pane in result["workspace"]["panes"]:
            table = pane["candles"]
            restored = [dict(zip(table["columns"], row)) for row in table["rows"]]
            self.assertEqual(restored, bars)
        self.assertEqual(result["drawings"], source["drawings"])
        self.assertEqual(json.dumps(source), original)
        unknown = [{**bars[0], "customField": "keep"}]
        self.assertEqual(candle_table(unknown), unknown)


if __name__ == "__main__":
    unittest.main()
