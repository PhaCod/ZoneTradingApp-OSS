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

URL = "/api/profile/preferences"


class AccountPreferenceTests(unittest.TestCase):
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

    def get(self, account=None):
        response = self.client.get(URL, headers=self.headers(account))
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def put(self, namespaces, revision=None, account=None, **extra):
        if revision is None:
            revision = self.get(account)["revision"]
        return self.client.put(
            URL,
            headers=self.headers(account),
            json={
                "revision": revision,
                "document": {"version": 1, "namespaces": namespaces, **extra},
            },
        )

    def test_requires_authentication(self):
        self.assertEqual(self.client.get(URL).status_code, 401)
        self.assertEqual(
            self.client.put(
                URL, json={"revision": 1, "document": {"version": 1}}
            ).status_code,
            401,
        )

    def test_first_read_creates_revision_one_and_isolates_owners(self):
        first = self.get()
        self.assertEqual(first["revision"], 1)
        self.assertEqual(first["document"], {"version": 1, "namespaces": {}})
        saved = self.put({"sound": {"tradeMuted": True}}, first["revision"])
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json()["revision"], 2)
        self.assertEqual(
            self.get()["document"]["namespaces"], {"sound": {"tradeMuted": True}}
        )
        self.assertEqual(self.get(self.second)["document"]["namespaces"], {})

    def test_stale_revision_conflicts_without_overwriting(self):
        original = self.get()["revision"]
        self.assertEqual(
            self.put({"locale": {"language": "vi"}}, original).status_code, 200
        )
        stale = self.put({"locale": {"language": "en"}}, original)
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(
            self.get()["document"]["namespaces"]["locale"], {"language": "vi"}
        )

    def test_unknown_namespaces_and_top_level_keys_are_preserved(self):
        response = self.put(
            {"keyboard": {"bindings": {"undo": ["Mod+Z"]}}, "futureThing": {"a": [1]}},
            future={"nested": True},
        )
        self.assertEqual(response.status_code, 200, response.text)
        document = self.get()["document"]
        self.assertEqual(document["future"], {"nested": True})
        self.assertEqual(document["namespaces"]["futureThing"], {"a": [1]})
        self.assertEqual(
            document["namespaces"]["keyboard"], {"bindings": {"undo": ["Mod+Z"]}}
        )

    def test_validates_known_namespaces_and_timeframe_domain(self):
        self.assertEqual(
            self.put(
                {"trader": {"toolbarTimeframes": json.dumps(["1m", "20m", "1w"])}}
            ).status_code,
            200,
        )
        for namespaces in [
            {"trader": {"toolbarTimeframes": json.dumps(["7m"])}},
            {"trader": {"toolbarTimeframes": "not json"}},
            {"trader": {"timeZone": 3}},
            {"trader": {"chartSymbolContextPreferences": "{}"}},
            {"locale": {"language": "fr"}},
            {"panels": {"showRightPanel": "true"}},
            {"sound": {"tradeMuted": 1}},
            {"watchlist": {"favorites": [1]}},
            {"bad namespace": {}},
            {"ok": {"": 1}},
        ]:
            self.assertEqual(self.put(namespaces).status_code, 422, namespaces)
        response = self.client.put(
            URL,
            headers={**self.headers(), "Content-Type": "application/json"},
            content='{"revision":2,"document":{"version":1,"namespaces":{"x":{"y":NaN}}}}',
        )
        self.assertEqual(response.status_code, 422)
        response = self.client.put(
            URL,
            headers=self.headers(),
            json={"revision": 2, "document": {"version": 2, "namespaces": {}}},
        )
        self.assertEqual(response.status_code, 422)

    def test_rejects_oversized_documents(self):
        response = self.put({"big": {"value": "x" * (260 * 1024)}})
        self.assertEqual(response.status_code, 413)

    def test_seeds_once_from_legacy_and_newest_workspace_without_changing_sources(
        self,
    ):
        user_id = self.first["user"]["id"]
        legacy = {"timeZone": "Asia/Ho_Chi_Minh", "magnetMode": "weak", "bad": 5}
        old_values = {
            "trader_prefs:" + user_id: json.dumps({"timeZone": "UTC"}),
            "tradeSoundMuted": "false",
        }
        new_values = {
            "trader_prefs:"
            + user_id: json.dumps(
                {
                    "magnetMode": "strong",
                    "activeIndicators": "[]",
                    "toolbarTimeframes": json.dumps(["1m", "9m"]),
                }
            ),
            "showRightPanel": "false",
            "rightPanelTab": "news",
            "tradeSoundMuted": "true",
            "watchlist_favorites": json.dumps(["XAUUSD"]),
            "newsOverlayConfig": json.dumps({"enabled": True}),
            "opencharts:one-click:1:server:XAUUSD": "true",
        }
        documents = {}
        with connection() as db:
            db.execute(
                "INSERT INTO user_documents(user_id,kind,document_key,payload,updated_at) VALUES(?,'preferences','',?,?)",
                (user_id, json.dumps(legacy), "2025-01-01"),
            )
            for identity, values, timestamp in [
                ("old", old_values, "2026-01-01"),
                ("new", new_values, "2026-02-01"),
            ]:
                document = {
                    "layout": {
                        "extensions": {"terminal": {"version": 1, "values": values}}
                    }
                }
                documents[identity] = json.dumps(document)
                db.execute(
                    "INSERT INTO workspace_records(owner_id,id,revision,payload,updated_at) VALUES(?,?,1,?,?)",
                    (f"user:{user_id}", identity, documents[identity], timestamp),
                )
        namespaces = self.get()["document"]["namespaces"]
        self.assertEqual(
            namespaces["trader"],
            {"timeZone": "Asia/Ho_Chi_Minh", "magnetMode": "strong"},
        )
        self.assertEqual(
            namespaces["panels"], {"showRightPanel": False, "rightPanelTab": "news"}
        )
        self.assertEqual(namespaces["sound"], {"tradeMuted": True})
        self.assertEqual(namespaces["watchlist"], {"favorites": ["XAUUSD"]})
        self.assertEqual(namespaces["news"], {"overlayConfig": {"enabled": True}})
        self.assertNotIn("one-click", json.dumps(namespaces))
        self.assertEqual(self.get(self.second)["document"]["namespaces"], {})
        # Deleting a seeded value never resurrects it from the legacy sources.
        self.assertEqual(self.put({}).status_code, 200)
        self.assertEqual(self.get()["document"]["namespaces"], {})
        with connection() as db:
            for identity, payload in documents.items():
                self.assertEqual(
                    db.execute(
                        "SELECT payload FROM workspace_records WHERE id=?", (identity,)
                    ).fetchone()["payload"],
                    payload,
                )
            self.assertEqual(
                json.loads(
                    db.execute(
                        "SELECT payload FROM user_documents WHERE user_id=? AND kind='preferences'",
                        (user_id,),
                    ).fetchone()["payload"]
                ),
                legacy,
            )


if __name__ == "__main__":
    unittest.main()
