"""Workspace hierarchy, ownership, templates, revisions, and account appearance."""

import json
import os
import tempfile
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE.user_sync import router as auth_router, _connect
from BE.workspaces import router as workspace_router
from BE.profile_preferences import router as profile_router


def document(name="Research"):
    return {
        "version": 2,
        "name": name,
        "layout": {
            "version": 1,
            "id": "layout-1",
            "name": name,
            "arrangement": "1",
            "activePaneId": "chart-1",
            "panes": [
                {
                    "id": "chart-1",
                    "symbol": "XAUUSD",
                    "timeframe": "15m",
                    "chartType": "candles",
                    "settings": {"showBidLine": True, "showAskLine": False},
                    "indicators": [
                        {
                            "id": "rsi-14",
                            "definitionId": "builtin.rsi",
                            "version": 1,
                            "enabled": True,
                            "inputs": {"period": 14},
                            "style": {"color": "#ff0000"},
                        },
                        {
                            "id": "rsi-30",
                            "definitionId": "builtin.rsi",
                            "version": 1,
                            "enabled": True,
                            "inputs": {"period": 30},
                            "style": {},
                        },
                        {
                            "id": "future",
                            "definitionId": "custom.future",
                            "version": 7,
                            "inputs": {"nested": {"levels": [1, 2, 3]}},
                            "style": {"custom": True},
                        },
                    ],
                }
            ],
        },
    }


class WorkspaceTests(unittest.TestCase):
    def test_pine_source_keeps_account_pane_template_and_revision_contracts(self):
        first, _ = self.account("pine-first@example.test")
        second, _ = self.account("pine-second@example.test")
        payload = document()
        original = payload["layout"]["panes"][0]["indicators"][0].copy()
        source = '//@version=6\nindicator("Saved Pine", overlay=true)\nplot(close)'
        pine = {
            "id": "pine-gold",
            "definitionId": "pine.script",
            "version": 1,
            "enabled": True,
            "inputs": {"int:Period:0": 21},
            "style": {"color": "#abcdef"},
            "extensions": {
                "retained": {"future": [1, 2]},
                "pine": {
                    "source": source,
                    "title": "Saved Pine",
                    "overlay": True,
                    "inputs": [],
                },
            },
        }
        payload["layout"]["panes"][0]["indicators"].append(pine)
        response = self.client.put(
            "/api/workspaces/pine",
            headers=first,
            json={"revision": 0, "document": payload},
        )
        self.assertEqual(response.status_code, 200, response.text)
        saved = self.client.get("/api/workspaces", headers=first).json()[0]
        indicators = saved["document"]["layout"]["panes"][0]["indicators"]
        self.assertEqual(indicators[-1], pine)
        self.assertEqual(indicators[0], {**original, "extensions": {}})
        self.assertEqual(self.client.get("/api/workspaces", headers=second).json(), [])
        self.assertEqual(self.client.get("/api/workspaces").json(), [])
        stale = self.client.put(
            "/api/workspaces/pine",
            headers=first,
            json={"revision": 0, "document": payload},
        )
        self.assertEqual(stale.status_code, 409)
        template = self.client.put(
            "/api/layout-templates/pine-template",
            headers=first,
            json={
                "revision": 0,
                "document": {
                    "version": 1,
                    "name": "Pine template",
                    "layout": saved["document"]["layout"],
                },
            },
        )
        self.assertEqual(template.status_code, 200, template.text)
        restored = self.client.get("/api/layout-templates", headers=first).json()[0]
        self.assertEqual(
            restored["document"]["layout"]["panes"][0]["indicators"][-1], pine
        )

    def test_heikin_ashi_chart_type_round_trips(self):
        payload = document()
        payload["layout"]["panes"][0]["chartType"] = "heikin-ashi"
        response = self.client.put(
            "/api/workspaces/heikin", json={"revision": 0, "document": payload}
        )
        self.assertEqual(response.status_code, 200, response.text)
        saved = self.client.get("/api/workspaces").json()[0]["document"]["layout"][
            "panes"
        ][0]
        self.assertEqual(saved["chartType"], "heikin-ashi")

    def test_bubble_chart_and_native_indicator_settings_round_trip(self):
        payload = document()
        pane = payload["layout"]["panes"][0]
        pane["chartType"] = "bubble"
        pane["indicators"] = [
            {
                "id": "structure-1",
                "definitionId": "ict.market-structure",
                "version": 1,
                "enabled": True,
                "inputs": {"pivotLength": 5, "requireSweep": True},
                "style": {},
            },
            {
                "id": "trend-1",
                "definitionId": "zonetrading.trendline-architect",
                "version": 1,
                "enabled": True,
                "inputs": {"pivotLength": 8, "touchesNeeded": 3},
                "style": {},
            },
        ]
        pane["settings"]["extensions"] = {
            "bubbleSettings": '{"pixelScale":1.5,"historyBars":550}'
        }
        response = self.client.put(
            "/api/workspaces/bubble", json={"revision": 0, "document": payload}
        )
        self.assertEqual(response.status_code, 200, response.text)
        saved = self.client.get("/api/workspaces").json()[0]["document"]["layout"][
            "panes"
        ][0]
        self.assertEqual(saved["chartType"], "bubble")
        self.assertEqual(
            saved["indicators"],
            [{**indicator, "extensions": {}} for indicator in pane["indicators"]],
        )
        self.assertEqual(
            saved["settings"]["extensions"], pane["settings"]["extensions"]
        )

    def test_legacy_library_is_read_only_and_account_scoped(self):
        first, _ = self.account("legacy-first@example.test")
        second, _ = self.account("legacy-second@example.test")
        templates = [{"id": "old", "name": "Original", "panels": []}]
        self.client.put("/api/sync/chart-templates", headers=first, json=templates)
        self.client.put(
            "/api/sync/drawing-analyses/XAUUSD/analysis-1",
            headers=first,
            json={
                "name": "Gold",
                "timeframe": "15m",
                "drawings": [{"id": "line", "type": "horizontal", "price": 2600}],
            },
        )
        self.assertEqual(
            self.client.get("/api/migration/legacy-library").status_code, 401
        )
        library = self.client.get("/api/migration/legacy-library", headers=first)
        self.assertEqual(library.status_code, 200)
        value = library.json()
        self.assertEqual(value["templates"], templates)
        self.assertEqual(value["analyses"][0]["symbol"], "XAUUSD")
        self.assertNotIn("drawings", value["analyses"][0])
        self.assertEqual(
            self.client.get("/api/migration/legacy-library", headers=second).json(),
            {"templates": [], "analyses": []},
        )
        self.assertEqual(
            self.client.get("/api/sync/chart-templates", headers=first).json(),
            templates,
        )
        self.assertEqual(
            self.client.get(
                "/api/sync/drawing-analyses/XAUUSD/analysis-1", headers=first
            ).json()["drawings"][0]["id"],
            "line",
        )

    def test_nonfinite_documents_fail_with_a_json_error(self):
        value = document()
        value["layout"]["extensions"] = {"invalid": float("inf")}
        response = self.client.put(
            "/api/workspaces/invalid",
            content=json.dumps({"revision": 0, "document": value}),
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("finite", response.json()["detail"])

    def test_foreign_origin_cannot_write_a_guest_workspace(self):
        response = self.client.put(
            "/api/workspaces/invalid",
            json={"revision": 0, "document": document()},
            headers={"Origin": "https://unrelated.example"},
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(self.client.get("/api/workspaces").json(), [])

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.environment = patch.dict(
            os.environ,
            {"OPENCHARTS_USERS_DB": os.path.join(self.directory.name, "test.sqlite3")},
        )
        self.environment.start()
        app = FastAPI()
        app.include_router(auth_router)
        app.include_router(workspace_router)
        app.include_router(profile_router)
        self.client = TestClient(app)
        self.app = app

    def tearDown(self):
        self.client.close()
        self.environment.stop()
        self.directory.cleanup()

    def account(self, email):
        response = self.client.post(
            "/api/auth/register",
            json={"email": email, "password": "workspace-test-password"},
        )
        self.assertEqual(response.status_code, 200)
        value = response.json()
        return {"Authorization": "Bearer " + value["accessToken"]}, value["user"]["id"]

    def test_guest_workspaces_are_saved_in_backend_and_cookie_is_private(self):
        response = self.client.get("/api/workspaces/session")
        self.assertEqual(response.status_code, 200)
        self.assertIn("HttpOnly", response.headers["set-cookie"])
        self.assertIn("SameSite=lax", response.headers["set-cookie"])
        saved = self.client.put(
            "/api/workspaces/research", json={"revision": 0, "document": document()}
        )
        self.assertEqual(saved.status_code, 200, saved.text)
        records = self.client.get("/api/workspaces").json()
        self.assertEqual(len(records), 1)
        self.assertEqual(
            records[0]["document"]["layout"]["panes"][0]["indicators"][2]["inputs"],
            {"nested": {"levels": [1, 2, 3]}},
        )
        other = TestClient(self.app)
        self.assertEqual(other.get("/api/workspaces").json(), [])
        other.close()

    def test_accounts_are_isolated_from_each_other_and_guest(self):
        first, _ = self.account("first@example.test")
        second, _ = self.account("second@example.test")
        saved = self.client.put(
            "/api/workspaces/research",
            headers=first,
            json={"revision": 0, "document": document()},
        )
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(self.client.get("/api/workspaces", headers=second).json(), [])
        self.assertEqual(self.client.get("/api/workspaces").json(), [])
        self.assertEqual(
            self.client.delete(
                "/api/workspaces/research", headers={**second, "If-Match": "1"}
            ).status_code,
            404,
        )
        self.assertEqual(
            self.client.get("/api/workspaces", headers=first).json()[0]["id"],
            "research",
        )

    def test_revision_conflict_preserves_saved_document(self):
        body = {"revision": 0, "document": document()}
        self.client.put("/api/workspaces/research", json=body)
        stale = self.client.put("/api/workspaces/research", json=body)
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(
            self.client.delete(
                "/api/workspaces/research", headers={"If-Match": "0"}
            ).status_code,
            409,
        )
        self.assertEqual(
            self.client.delete(
                "/api/workspaces/research", headers={"If-Match": "1"}
            ).status_code,
            200,
        )
        self.assertEqual(self.client.get("/api/workspaces").json(), [])

    def test_duplicate_chart_ids_and_invalid_layout_are_rejected(self):
        value = document()
        value["layout"]["arrangement"] = "2-columns"
        self.assertEqual(
            self.client.put(
                "/api/workspaces/research", json={"revision": 0, "document": value}
            ).status_code,
            422,
        )
        value["layout"]["panes"].append(value["layout"]["panes"][0])
        self.assertEqual(
            self.client.put(
                "/api/workspaces/research", json={"revision": 0, "document": value}
            ).status_code,
            422,
        )

    def test_legacy_workspace_payload_migrates_without_losing_indicators(self):
        value = {
            "version": 1,
            "name": "Legacy",
            "layout": "1",
            "activePaneId": "chart-1",
            "panes": [
                {
                    "id": "chart-1",
                    "symbol": "EURUSD",
                    "timeframe": "1h",
                    "indicators": ["RSI 14", "SMA 20"],
                }
            ],
        }
        response = self.client.put(
            "/api/workspaces/legacy", json={"revision": 0, "document": value}
        )
        self.assertEqual(response.status_code, 200, response.text)
        migrated = response.json()["document"]
        self.assertEqual(migrated["version"], 2)
        self.assertEqual(
            migrated["layout"]["panes"][0]["indicators"][0]["inputs"]["period"], 14
        )

    def test_old_workspace_table_is_copied_without_modifying_legacy_row(self):
        headers, user_id = self.account("migration@example.test")
        value = {
            "version": 1,
            "name": "Old",
            "layout": "1",
            "activePaneId": "chart-1",
            "panes": [{"id": "chart-1", "symbol": "XAUUSD", "timeframe": "15m"}],
        }
        db = _connect()
        db.execute(
            "CREATE TABLE workspaces(user_id TEXT,id TEXT,revision INTEGER,payload TEXT,updated_at TEXT)"
        )
        db.execute(
            "INSERT INTO workspaces VALUES(?,?,?,?,?)",
            (user_id, "old", 4, json.dumps(value), "2026-11-22"),
        )
        db.commit()
        migrated = self.client.get("/api/workspaces", headers=headers)
        self.assertEqual(migrated.status_code, 200, migrated.text)
        self.assertEqual(migrated.json()[0]["revision"], 4)
        self.assertEqual(migrated.json()[0]["document"]["version"], 2)
        self.assertEqual(
            json.loads(db.execute("SELECT payload FROM workspaces").fetchone()[0]),
            value,
        )
        self.assertEqual(
            self.client.delete(
                "/api/workspaces/old", headers={**headers, "If-Match": "4"}
            ).status_code,
            200,
        )
        self.assertEqual(self.client.get("/api/workspaces", headers=headers).json(), [])
        db.close()

    def test_templates_retain_the_entire_layout_and_multiple_indicator_instances(self):
        template = {
            "format": "zonetrading.layout-template",
            "version": 1,
            "name": "Two RSIs",
            "layout": document()["layout"],
        }
        response = self.client.put(
            "/api/layout-templates/template-1",
            json={"revision": 0, "document": template},
        )
        self.assertEqual(response.status_code, 200, response.text)
        value = self.client.get("/api/layout-templates").json()[0]["document"]
        self.assertEqual(
            [
                item["inputs"]["period"]
                for item in value["layout"]["panes"][0]["indicators"][:2]
            ],
            [14, 30],
        )
        self.assertEqual(
            self.client.delete(
                "/api/layout-templates/template-1", headers={"If-Match": "1"}
            ).status_code,
            200,
        )

    def test_chart_appearance_is_account_global_and_never_written_to_workspace(self):
        first, _ = self.account("style@example.test")
        second, _ = self.account("style-other@example.test")
        self.assertEqual(self.client.get("/api/profile/chart-style").status_code, 401)
        style = self.client.get("/api/profile/chart-style", headers=first).json()[
            "document"
        ]
        # New accounts follow the client theme: hollow bodies, visible borders.
        self.assertEqual(style["upColor"], "")
        self.assertEqual(style["borderDownColor"], "")
        self.assertTrue(style["borderVisible"])
        style.update(
            {"background": "#223344", "upColor": "#aabbcc", "borderVisible": True}
        )
        response = self.client.put(
            "/api/profile/chart-style",
            headers=first,
            json={"revision": 0, "document": style},
        )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(
            self.client.get("/api/profile/chart-style", headers=first).json()[
                "document"
            ],
            style,
        )
        self.assertIsNone(
            self.client.get("/api/profile/chart-style", headers=second).json()[
                "document"
            ]["background"]
        )
        self.assertEqual(
            self.client.put(
                "/api/profile/chart-style",
                headers=first,
                json={"revision": 0, "document": style},
            ).status_code,
            409,
        )
        self.client.put(
            "/api/workspaces/research",
            headers=first,
            json={"revision": 0, "document": document()},
        )
        self.assertNotIn(
            "upColor",
            json.dumps(self.client.get("/api/workspaces", headers=first).json()),
        )

    def test_account_price_lines_theme_round_trip_isolation_and_conflict(self):
        first, _ = self.account("lines@example.test")
        second, _ = self.account("lines-other@example.test")
        style = self.client.get("/api/profile/chart-style", headers=first).json()[
            "document"
        ]
        style.update(
            {
                "bidLineWidth": "3",
                "askLineStyle": "solid",
                "colorBidLabelBg": "#123456",
                "colorAskLabelText": "#abcdef",
                "bidLabelTitle": "Broker bid",
                "askLabelVisible": False,
                "currentPriceLabelFontSize": "17",
                "applicationAppearance": {
                    "preference": "dark",
                    "preset": "mint",
                    "accent": "#14b8a6",
                    "vibrant": True,
                },
            }
        )
        saved = self.client.put(
            "/api/profile/chart-style",
            headers=first,
            json={"revision": 0, "document": style},
        )
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(
            self.client.get("/api/profile/chart-style", headers=first).json()[
                "document"
            ],
            style,
        )
        other = self.client.get("/api/profile/chart-style", headers=second).json()[
            "document"
        ]
        self.assertEqual(other["bidLineWidth"], "1")
        self.assertIsNone(other["applicationAppearance"])
        self.assertEqual(
            self.client.put(
                "/api/profile/chart-style",
                headers=first,
                json={"revision": 0, "document": style},
            ).status_code,
            409,
        )
        for key, invalid in [
            ("bidLineWidth", "99"),
            ("currentPriceLabelFontSize", "NaN"),
            ("colorAskLabelText", "bogus"),
            ("askLineStyle", "unknown"),
        ]:
            with self.subTest(key=key):
                response = self.client.put(
                    "/api/profile/chart-style",
                    headers=first,
                    json={"revision": 1, "document": {**style, key: invalid}},
                )
                self.assertEqual(response.status_code, 422, response.text)

    def test_missing_line_preferences_copy_legacy_account_values_without_writing_them(
        self,
    ):
        headers, _ = self.account("line-migration@example.test")
        legacy = {
            "currentPriceLabelFontSize": "18",
            "colorBidLine": "#aabbcc",
            "currentPriceLabelWidth": "bad-value",
            "currentPriceLabelPaddingX": "13",
            "unrelated": "preserved",
        }
        self.client.patch("/api/auth/preferences", headers=headers, json=legacy)
        style = self.client.get("/api/profile/chart-style", headers=headers).json()[
            "document"
        ]
        self.assertEqual(style["currentPriceLabelFontSize"], "18")
        self.assertEqual(style["colorBidLine"], "#aabbcc")
        self.assertEqual(style["currentPriceLabelWidth"], "92")
        self.assertEqual(style["currentPriceLabelPaddingLeft"], "13")
        self.assertEqual(style["currentPriceLabelPaddingRight"], "13")
        self.assertEqual(
            self.client.get("/api/auth/preferences", headers=headers).json(), legacy
        )

    def test_added_timeframes_roundtrip_without_renaming_symbols(self):
        for timeframe in [
            "2m",
            "3m",
            "4m",
            "6m",
            "10m",
            "12m",
            "20m",
            "2h",
            "3h",
            "6h",
            "8h",
            "12h",
        ]:
            with self.subTest(timeframe=timeframe):
                payload = document()
                payload["layout"]["panes"][0].update(
                    {"symbol": "USTEC", "timeframe": timeframe}
                )
                response = self.client.put(
                    f"/api/workspaces/tf-{timeframe}",
                    json={"revision": 0, "document": payload},
                )
                self.assertEqual(response.status_code, 200, response.text)
                pane = response.json()["document"]["layout"]["panes"][0]
                self.assertEqual(pane["timeframe"], timeframe)
                self.assertEqual(pane["symbol"], "USTEC")

    def test_missing_account_price_styles_copy_owned_active_workspace_context(self):
        headers, user_id = self.account("workspace-price@example.test")
        payload = document()
        preferences = {
            "colorBidLine": "#123456",
            "currentPriceLabelWidth": "120",
            "chartSymbolContextPreferences": json.dumps(
                {
                    json.dumps(["chart-1"], separators=(",", ":")): {
                        "currentPriceLabelWidth": "134"
                    }
                }
            ),
        }
        payload["layout"]["extensions"] = {
            "terminal": {
                "version": 1,
                "values": {"trader_prefs:" + user_id: json.dumps(preferences)},
            }
        }
        saved = self.client.put(
            "/api/workspaces/old-price",
            headers=headers,
            json={"revision": 0, "document": payload},
        )
        self.assertEqual(saved.status_code, 200, saved.text)
        before = self.client.get("/api/workspaces", headers=headers).json()
        profile = self.client.get("/api/profile/chart-style", headers=headers).json()[
            "document"
        ]
        self.assertEqual(profile["colorBidLine"], "#123456")
        self.assertEqual(profile["currentPriceLabelWidth"], "134")
        self.assertEqual(
            self.client.get("/api/workspaces", headers=headers).json(), before
        )

    def test_old_profile_client_does_not_reset_new_line_or_theme_fields(self):
        headers, _ = self.account("old-profile@example.test")
        first = self.client.put(
            "/api/profile/chart-style",
            headers=headers,
            json={
                "revision": 0,
                "document": {
                    "bidLineWidth": "3",
                    "applicationAppearance": {
                        "preference": "dark",
                        "accent": "#abcdef",
                        "preset": "custom",
                        "vibrant": False,
                    },
                },
            },
        )
        self.assertEqual(first.status_code, 200, first.text)
        old = self.client.put(
            "/api/profile/chart-style",
            headers=headers,
            json={"revision": 1, "document": {"version": 1, "upColor": "#123456"}},
        )
        self.assertEqual(old.status_code, 200, old.text)
        self.assertEqual(old.json()["document"]["bidLineWidth"], "3")
        self.assertEqual(
            old.json()["document"]["applicationAppearance"]["preference"], "dark"
        )


if __name__ == "__main__":
    unittest.main()
