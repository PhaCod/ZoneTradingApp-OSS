"""Tests for offline schema-drift guard, SQLite WAL store, and tool."""

from __future__ import annotations

import os
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from BE import access_control
from BE.internal_agent.schema_drift_store import SchemaDriftStore
from BE.internal_agent.schema_guard import (
    REDACTED_KEY,
    SchemaDriftError,
    compute_schema_hash,
    extract_redacted_schema,
    suggest_patch_offline,
    validate_payload_schema,
)
from BE.internal_agent.tools import ChatTools


class SchemaDriftGuardTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        self.db_path = os.path.join(self.tmpdir.name, "schema_drift.sqlite3")
        self.store = SchemaDriftStore(db_path=self.db_path)

    def test_valid_payload_passes_and_does_not_record_drift(self) -> None:
        expected = {
            "symbol": "str",
            "price": "float",
            "volume": "int|float",
            "bars": [{"open": "float", "close": "float", "ts": "int"}],
            "tags": "list[str]",
        }
        payload = {
            "symbol": "XAUUSD",
            "price": 2650.25,
            "volume": 10,
            "bars": [{"open": 2648.0, "close": 2650.25, "ts": 1704067200}],
            "tags": ["gold", "spot"],
        }
        res = validate_payload_schema(
            payload,
            expected,
            provider="broker_a",
            endpoint="/v1/quotes",
            drift_store=self.store,
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["diff"]["is_breaking"], False)
        self.assertEqual(self.store.list_drifts(), [])

    def test_fail_closed_on_missing_and_wrong_type_fields(self) -> None:
        expected = {
            "symbol": "str",
            "price": "float",
            "is_live": "bool",
            "bars": [{"open": "float", "close": "float"}],
        }
        bad_payload = {
            "symbol": "EURUSD",
            "price": "1.0842",  # wrong type: str instead of float
            "is_live": 1,  # wrong type: int instead of bool
            "bars": [{"open": 1.0840}],  # missing nested close
        }
        with self.assertRaises(SchemaDriftError) as ctx:
            validate_payload_schema(
                bad_payload,
                expected,
                provider="broker_a",
                endpoint="/v1/ticker",
                drift_store=self.store,
            )

        err = ctx.exception
        self.assertEqual(err.provider, "broker_a")
        self.assertEqual(err.endpoint, "/v1/ticker")
        self.assertIsNotNone(err.drift_id)
        self.assertIn("bars[].close", err.diff["missing_fields"])
        mismatched_paths = {m["path"] for m in err.diff["type_mismatches"]}
        self.assertIn("price", mismatched_paths)
        self.assertIn("is_live", mismatched_paths)
        # Raw payload values must never leak into exception text.
        self.assertNotIn("EURUSD", str(err))
        self.assertNotIn("1.0842", str(err))

    def test_strict_redaction_in_schema_and_sqlite(self) -> None:
        secret_values = [
            "sk-live-SUPERSECRETKEY999999",
            "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
            "hunter2-password!",
            "my-passphrase-value",
            "session=abc123cookie",
            "ACCT-987654321",
            "99999.77",
            "123456.88",
            "user@example.com",
            "EURUSD_RAW_STRING_VALUE",
        ]
        payload = {
            "api_key": secret_values[0],
            "authorization": f"Bearer {secret_values[1]}",
            "password": secret_values[2],
            "passphrase": secret_values[3],
            "cookie": secret_values[4],
            "account_number": secret_values[5],
            "balance": 99999.77,
            "equity": 123456.88,
            "email": secret_values[8],
            "symbol": secret_values[9],
            "nested": {
                "token": "nested-secret-token",
                "credentials": {"secret": "deep-secret"},
            },
            # Missing expected "price" triggers persistence into SQLite.
        }
        expected = {"symbol": "str", "price": "float"}

        schema = extract_redacted_schema(payload)
        self.assertIn(REDACTED_KEY, schema)
        self.assertNotIn("api_key", schema)
        self.assertNotIn("password", schema)
        self.assertNotIn("balance", schema)
        self.assertNotIn("equity", schema)
        self.assertNotIn("token", schema["nested"])
        self.assertNotIn("credentials", schema["nested"])
        self.assertEqual(schema["symbol"], "str")

        with self.assertRaises(SchemaDriftError) as ctx:
            validate_payload_schema(
                payload,
                expected,
                provider="broker_b",
                endpoint="/v2/account",
                drift_store=self.store,
            )

        # Verify raw SQLite table text contains zero secrets or raw values.
        conn = sqlite3.connect(self.db_path)
        try:
            mode = conn.execute("PRAGMA journal_mode;").fetchone()[0]
            self.assertEqual(str(mode).lower(), "wal")
            rows = conn.execute("SELECT * FROM schema_drift_events").fetchall()
            self.assertEqual(len(rows), 1)
            serialized = repr(rows) + str(ctx.exception)
        finally:
            conn.close()

        for secret in secret_values:
            self.assertNotIn(secret, serialized)
        for key_name in ("api_key", "authorization", "password", "passphrase", "cookie", "balance", "equity", "nested-secret-token", "deep-secret"):
            self.assertNotIn(key_name, serialized)

    def test_deduplication_increments_occurrences(self) -> None:
        expected = {"symbol": "str", "bid": "float", "ask": "float"}
        drifted_1 = {"symbol": "XAUUSD", "bid_price": 2650.0, "ask": 2650.5}
        drifted_2 = {"symbol": "GBPUSD", "bid_price": 1.2700, "ask": 1.2702}

        for p in (drifted_1, drifted_2):
            with self.assertRaises(SchemaDriftError):
                validate_payload_schema(
                    p,
                    expected,
                    provider="broker_c",
                    endpoint="/v1/book",
                    drift_store=self.store,
                )

        events = self.store.list_drifts(provider="broker_c")
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["occurrences"], 2)
        self.assertEqual(events[0]["schema_hash"], compute_schema_hash(extract_redacted_schema(drifted_1)))

        # Distinct shape produces a second row.
        drifted_3 = {"symbol": "GBPUSD", "bid": "bad-type", "ask": 1.2702}
        with self.assertRaises(SchemaDriftError):
            validate_payload_schema(
                drifted_3,
                expected,
                provider="broker_c",
                endpoint="/v1/book",
                drift_store=self.store,
            )
        events = self.store.list_drifts(provider="broker_c")
        self.assertEqual(len(events), 2)
        self.assertEqual(sum(e["occurrences"] for e in events), 3)

    def test_offline_patch_suggestion_and_tool_zero_llm_calls(self) -> None:
        expected = {"symbol": "str", "price": "float", "ts": "int"}
        payload = {"symbol": "XAUUSD", "last_price": 2650.1, "ts": "1704067200"}
        with self.assertRaises(SchemaDriftError) as ctx:
            validate_payload_schema(
                payload,
                expected,
                provider="broker_d",
                endpoint="/v1/last",
                drift_store=self.store,
            )

        drift_id = ctx.exception.drift_id
        assert drift_id is not None
        event = self.store.get_drift(drift_id)
        assert event is not None

        suggestion = suggest_patch_offline(event)
        self.assertEqual(suggestion["mode"], "offline_template")
        self.assertEqual(suggestion["llm_calls"], 0)
        self.assertTrue(suggestion["requires_human_review"])
        self.assertIn("price", suggestion["suggested_diff"])
        self.assertIn("last_price", suggestion["suggested_diff"])
        self.assertTrue(any(a["kind"] == "possible_rename" for a in suggestion["actions"]))
        self.assertTrue(any(a["kind"] == "type_mismatch" for a in suggestion["actions"]))

        # Execute on-demand tool through ChatTools with OPENCHARTS_SCHEMA_DRIFT_DB set
        # and verify scope enforcement + 0 LLM calls.
        tools = ChatTools()
        diag_principal = access_control.Principal(
            access=None,
            agent_token_id="tok_diag",
            agent_scopes=frozenset({"read:diagnostics"}),
        )
        market_only = access_control.Principal(
            access=None,
            agent_token_id="tok_mkt",
            agent_scopes=frozenset({"read:market"}),
        )

        denied = tools.execute(
            "suggest_schema_drift_fix",
            {"driftId": drift_id},
            owner_id="user-alice",
            principal=market_only,
        )
        self.assertFalse(denied["ok"])
        self.assertEqual(denied["code"], "tool_not_permitted")

        with patch.dict(os.environ, {"OPENCHARTS_SCHEMA_DRIFT_DB": self.db_path}):
            single = tools.execute(
                "suggest_schema_drift_fix",
                {"driftId": drift_id},
                owner_id="user-alice",
                principal=diag_principal,
            )
            listed = tools.execute(
                "suggest_schema_drift_fix",
                {"provider": "broker_d", "limit": 5},
                owner_id="user-alice",
                principal=diag_principal,
            )

        self.assertTrue(single["ok"])
        self.assertEqual(single["llm_calls"], 0)
        self.assertEqual(single["suggestion"]["drift_id"], drift_id)

        self.assertTrue(listed["ok"])
        self.assertEqual(listed["llm_calls"], 0)
        self.assertEqual(listed["count"], 1)
        self.assertEqual(listed["suggestions"][0]["provider"], "broker_d")


if __name__ == "__main__":
    unittest.main()
