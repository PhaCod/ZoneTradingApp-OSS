import json
import os
import tempfile
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE.profile_preferences import router as profile_router
from BE.user_sync import router as auth_router
from BE.workspace_storage import connection


class AccountDrawingTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.env = patch.dict(
            os.environ,
            {"OPENCHARTS_USERS_DB": os.path.join(self.directory.name, "test.sqlite3")},
        )
        self.env.start()
        app = FastAPI()
        app.include_router(auth_router)
        app.include_router(profile_router)
        self.client = TestClient(app)
        self.first = self.account("first@example.test")
        self.second = self.account("second@example.test")

    def tearDown(self):
        self.client.close()
        self.env.stop()
        self.directory.cleanup()

    def account(self, email):
        response = self.client.post(
            "/api/auth/register", json={"email": email, "password": "password12345"}
        )
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def headers(self, account=None):
        return {"Authorization": "Bearer " + (account or self.first)["accessToken"]}

    def get(self, symbol="XAUUSD", account=None):
        response = self.client.get(
            f"/api/profile/drawings/{symbol}", headers=self.headers(account)
        )
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def put(self, drawings, revision=None, symbol="XAUUSD", account=None):
        if revision is None:
            revision = self.get(symbol, account)["revision"]
        return self.client.put(
            f"/api/profile/drawings/{symbol}",
            headers=self.headers(account),
            json={
                "revision": revision,
                "document": {"version": 1, "drawings": drawings},
            },
        )

    def get_server_symbol(self, server, symbol, aliases=(), account=None):
        response = self.client.get(
            "/api/profile/drawings/server-symbol",
            params=[
                ("server", server),
                ("symbol", symbol),
                *[("legacySymbols", alias) for alias in aliases],
            ],
            headers=self.headers(account),
        )
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def put_server_symbol(
        self, drawings, server, symbol, aliases=(), revision=None, account=None
    ):
        if revision is None:
            revision = self.get_server_symbol(server, symbol, aliases, account)[
                "revision"
            ]
        return self.client.put(
            "/api/profile/drawings/server-symbol",
            headers=self.headers(account),
            json={
                "server": server,
                "symbol": symbol,
                "legacySymbols": list(aliases),
                "revision": revision,
                "document": {"version": 1, "drawings": drawings},
            },
        )

    def test_requires_authentication(self):
        self.assertEqual(
            self.client.get("/api/profile/drawings/XAUUSD").status_code, 401
        )
        self.assertEqual(
            self.client.get(
                "/api/profile/drawings/server-symbol",
                params={"server": "ICMarkets-Demo", "symbol": "XAUUSD"},
            ).status_code,
            401,
        )
        self.assertEqual(
            self.client.put(
                "/api/profile/drawings/XAUUSD",
                json={"revision": 1, "document": {"version": 1, "drawings": []}},
            ).status_code,
            401,
        )

    def test_persists_full_extensible_drawings_and_isolates_symbols_and_owners(self):
        drawing = {
            "id": "first",
            "type": "trendline",
            "price": 2600,
            "price2": 2610,
            "time": 100,
            "time2": 200,
            "width": 0.5,
            "subpixelWidth": True,
            "targets": [{"price": 2610, "percent": 50}],
            "future": {"key": [1, 2]},
        }
        saved = self.put([drawing])
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(self.get()["document"]["drawings"], [drawing])
        self.assertEqual(self.get("EURUSD")["document"]["drawings"], [])
        self.assertEqual(self.get(account=self.second)["document"]["drawings"], [])

    def test_stale_writes_do_not_overwrite_or_resurrect_deletions(self):
        original = self.get()
        self.assertEqual(
            self.put([{"id": "one"}], original["revision"]).status_code, 200
        )
        self.assertEqual(self.put([], original["revision"]).status_code, 409)
        self.assertEqual(len(self.get()["document"]["drawings"]), 1)
        self.assertEqual(self.put([]).status_code, 200)
        self.assertEqual(self.get()["document"]["drawings"], [])

    def test_initializes_once_from_owned_workspaces_and_legacy_sources_without_changing_them(
        self,
    ):
        user_id = self.first["user"]["id"]
        first = {
            "layout": {
                "panes": [
                    {
                        "symbol": "XAUUSD",
                        "drawings": [{"id": "a", "price": 1}],
                        "drawingSets": {"EURUSD": [{"id": "euro"}]},
                    }
                ]
            }
        }
        second = {
            "layout": {
                "panes": [
                    {
                        "symbol": "XAUUSD",
                        "drawings": [{"id": "a", "price": 2}, {"id": "b"}],
                    }
                ]
            }
        }
        legacy = [{"id": "legacy", "price": 9}]
        with connection() as db:
            for identity, document, timestamp in [
                ("one", first, "2026-01-01"),
                ("two", second, "2026-02-01"),
            ]:
                db.execute(
                    "INSERT INTO workspace_records(owner_id,id,revision,payload,updated_at) VALUES(?,?,1,?,?)",
                    (f"user:{user_id}", identity, json.dumps(document), timestamp),
                )
            db.execute(
                "INSERT INTO user_documents(user_id,kind,document_key,payload,updated_at) VALUES(?,'drawings','XAUUSD',?,?)",
                (user_id, json.dumps(legacy), "2025-01-01"),
            )
        drawings = {
            drawing["id"]: drawing for drawing in self.get()["document"]["drawings"]
        }
        self.assertEqual(set(drawings), {"a", "b", "legacy"})
        self.assertEqual(drawings["a"]["price"], 2)
        self.assertEqual(self.get("EURUSD")["document"]["drawings"], [{"id": "euro"}])
        self.assertEqual(self.get(account=self.second)["document"]["drawings"], [])
        self.assertEqual(self.put([]).status_code, 200)
        self.assertEqual(self.get()["document"]["drawings"], [])
        with connection() as db:
            self.assertEqual(
                json.loads(
                    db.execute(
                        "SELECT payload FROM workspace_records WHERE id='one'"
                    ).fetchone()["payload"]
                ),
                first,
            )
            self.assertEqual(
                json.loads(
                    db.execute(
                        "SELECT payload FROM user_documents WHERE user_id=? AND kind='drawings'",
                        (user_id,),
                    ).fetchone()["payload"]
                ),
                legacy,
            )

    def test_preserves_archived_and_hidden_symbol_drawings(self):
        user_id = self.first["user"]["id"]
        document = {
            "layout": {
                "panes": [],
                "extensions": {
                    "terminal": {
                        "paneArchive": [
                            {"symbol": "XAUUSD", "drawings": [{"id": "archive"}]}
                        ],
                        "values": {
                            f"oc_drawings:{user_id}:XAUUSD": json.dumps(
                                [{"id": "cached"}]
                            )
                        },
                    }
                },
            }
        }
        with connection() as db:
            db.execute(
                "INSERT INTO workspace_records(owner_id,id,revision,payload,updated_at) VALUES(?,?,1,?,?)",
                (f"user:{user_id}", "archived", json.dumps(document), "2026-01-01"),
            )
        self.assertEqual(
            {item["id"] for item in self.get()["document"]["drawings"]},
            {"archive", "cached"},
        )

    def test_rejects_duplicate_ids_unknown_document_versions_and_nonfinite_values(self):
        self.assertEqual(self.put([{"id": "same"}, {"id": "same"}]).status_code, 422)
        self.assertEqual(self.put([{"id": ""}]).status_code, 422)
        response = self.client.put(
            "/api/profile/drawings/XAUUSD",
            headers=self.headers(),
            json={"revision": 1, "document": {"version": 2, "drawings": []}},
        )
        self.assertEqual(response.status_code, 422)
        response = self.client.put(
            "/api/profile/drawings/XAUUSD",
            headers={**self.headers(), "Content-Type": "application/json"},
            content='{"revision":1,"document":{"version":1,"drawings":[{"id":"x","price":NaN}]}}',
        )
        self.assertEqual(response.status_code, 422)

    def test_supports_broker_symbol_paths(self):
        response = self.put([{"id": "slash"}], symbol="EUR/USD")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.get("EUR/USD")["document"]["drawings"], [{"id": "slash"}])

    def test_server_symbol_identity_merges_aliases_and_preserves_id_collisions(self):
        self.assertEqual(
            self.put(
                [{"id": "same", "price": 1}, {"id": "first"}],
                symbol="mt5-first:XAUUSD",
            ).status_code,
            200,
        )
        self.assertEqual(
            self.put(
                [{"id": "same", "price": 2}, {"id": "second"}],
                symbol="mt5-second:XAUUSD",
            ).status_code,
            200,
        )
        aliases = ["mt5-first:XAUUSD", "mt5-second:XAUUSD"]
        drawings = self.get_server_symbol("ICMarkets-Demo", "XAUUSD", aliases)[
            "document"
        ]["drawings"]
        self.assertEqual(len(drawings), 4)
        self.assertEqual(
            {drawing["price"] for drawing in drawings if "price" in drawing}, {1, 2}
        )
        self.assertEqual(
            self.get_server_symbol("icmarkets-demo", "xauusd", aliases)["document"][
                "drawings"
            ],
            drawings,
        )
        self.assertEqual(
            self.get_server_symbol("FTMO-Demo", "XAUUSD")["document"]["drawings"],
            [],
        )
        self.assertEqual(
            self.get_server_symbol("ICMarkets-Demo", "EURUSD")["document"]["drawings"],
            [],
        )
        self.assertEqual(
            self.get_server_symbol(
                "ICMarkets-Demo", "XAUUSD", aliases, account=self.second
            )["document"]["drawings"],
            [],
        )

        initial = self.get_server_symbol("ICMarkets-Demo", "XAUUSD", aliases)
        self.assertEqual(
            self.put_server_symbol(
                [],
                "ICMarkets-Demo",
                "XAUUSD",
                aliases,
                revision=initial["revision"] - 1,
            ).status_code,
            409,
        )

        with connection() as db:
            primary_key = [
                row["name"]
                for row in sorted(
                    (
                        row
                        for row in db.execute(
                            "PRAGMA table_info(account_server_symbol_drawings)"
                        )
                        if row["pk"]
                    ),
                    key=lambda row: row["pk"],
                )
            ]
            self.assertEqual(primary_key, ["user_id", "server", "symbol"])
            self.assertEqual(
                db.execute(
                    "SELECT COUNT(*) FROM account_symbol_drawings WHERE user_id=?",
                    (self.first["user"]["id"],),
                ).fetchone()[0],
                2,
            )

    def test_server_symbol_migration_runs_once_and_accepts_later_aliases(self):
        self.assertEqual(
            self.put([{"id": "original"}], symbol="mt5-first:XAUUSD").status_code,
            200,
        )
        aliases = ["mt5-first:XAUUSD"]
        first = self.get_server_symbol("ICMarkets-Demo", "XAUUSD", aliases)
        self.assertEqual(
            [drawing["id"] for drawing in first["document"]["drawings"]], ["original"]
        )
        self.assertEqual(
            self.put_server_symbol(
                [], "ICMarkets-Demo", "XAUUSD", aliases, first["revision"]
            ).status_code,
            200,
        )
        self.assertEqual(
            self.put(
                [{"id": "written-by-old-client"}],
                symbol="mt5-first:XAUUSD",
            ).status_code,
            200,
        )
        self.assertEqual(
            self.get_server_symbol("ICMarkets-Demo", "XAUUSD", aliases)["document"][
                "drawings"
            ],
            [],
        )

        self.assertEqual(
            self.put(
                [{"id": "later-alias"}],
                symbol="mt5-later:XAUUSD",
            ).status_code,
            200,
        )
        updated = self.get_server_symbol(
            "ICMarkets-Demo",
            "XAUUSD",
            [*aliases, "mt5-later:XAUUSD"],
        )
        self.assertEqual(
            [drawing["id"] for drawing in updated["document"]["drawings"]],
            ["later-alias"],
        )
