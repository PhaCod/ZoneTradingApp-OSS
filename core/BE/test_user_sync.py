import os
import tempfile
import time
import unittest
from unittest import mock
from pathlib import Path

from fastapi import HTTPException

from BE.user_sync import (
    REFRESH_GRACE,
    LoginInput,
    RefreshInput,
    RegisterInput,
    _current_user,
    get_drawings,
    get_sync_state,
    login,
    migrate_sync_state,
    refresh,
    register,
    logout,
    save_drawings,
    update_drawings,
    DrawingChanges,
    DrawingAnalysisInput,
    AnalysisViewport,
    save_drawing_analysis,
    list_drawing_analyses,
    get_drawing_analysis,
    delete_drawing_analysis,
    clear_drawings,
)


class UserSyncTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.previous_database = os.environ.get("OPENCHARTS_USERS_DB")
        os.environ["OPENCHARTS_USERS_DB"] = str(Path(self.temp.name) / "users.sqlite3")

    def tearDown(self):
        if self.previous_database is None:
            os.environ.pop("OPENCHARTS_USERS_DB", None)
        else:
            os.environ["OPENCHARTS_USERS_DB"] = self.previous_database
        self.temp.cleanup()

    def test_registration_login_and_password_rejection(self):
        first = register(RegisterInput(email="Trader@example.com", password="a-strong-password"))
        signed_in = login(LoginInput(email="trader@example.com", password="a-strong-password"))
        self.assertEqual(first["user"]["id"], signed_in["user"]["id"])
        self.assertNotEqual(first["refreshToken"], signed_in["refreshToken"])
        with self.assertRaises(HTTPException) as error:
            login(LoginInput(email="trader@example.com", password="wrong-password"))
        self.assertEqual(error.exception.status_code, 401)

    def test_refresh_tokens_rotate_and_logout_revokes_the_current_token(self):
        auth = register(RegisterInput(email="rotate@example.com", password="rotate-this-password"))
        rotated = refresh(RefreshInput(refreshToken=auth["refreshToken"]))
        # A used token stays valid for REFRESH_GRACE seconds (concurrent/aborted
        # refreshes over slow tunnels), then expires.
        refresh(RefreshInput(refreshToken=auth["refreshToken"]))
        later = time.time() + REFRESH_GRACE + 1
        with mock.patch("BE.user_sync.time.time", return_value=later):
            with self.assertRaises(HTTPException):
                refresh(RefreshInput(refreshToken=auth["refreshToken"]))
        logout(RefreshInput(refreshToken=rotated["refreshToken"]))
        with self.assertRaises(HTTPException):
            refresh(RefreshInput(refreshToken=rotated["refreshToken"]))

    def test_drawings_and_migrated_templates_are_isolated_per_user(self):
        first = register(RegisterInput(email="first@example.com", password="first-strong-password"))
        second = register(RegisterInput(email="second@example.com", password="second-strong-password"))
        first_user = _current_user(f"Bearer {first['accessToken']}")
        second_user = _current_user(f"Bearer {second['accessToken']}")
        local = {
            "drawings": {"XAUUSD": [{"id": "drawing-1", "type": "trendline"}]},
            "preferences": {"drawingTemplates": '[{"name":"Trend"}]'},
            "chartTemplates": [{"id": "chart-1", "name": "Scalp"}],
        }
        migrated = migrate_sync_state(local, first_user)
        self.assertEqual(migrated["drawings"]["XAUUSD"][0]["id"], "drawing-1")
        self.assertEqual(migrated["chartTemplates"][0]["name"], "Scalp")
        save_drawings("EURUSD", [{"id": "drawing-2"}], first_user)
        self.assertEqual(get_drawings("EURUSD", first_user), [{"id": "drawing-2"}])
        self.assertEqual(get_sync_state(second_user), {"drawings": {}, "preferences": {}, "chartTemplates": []})

    def test_migration_merges_local_data_without_discarding_server_entries(self):
        auth = register(RegisterInput(email="merge@example.com", password="another-strong-password"))
        user = _current_user(f"Bearer {auth['accessToken']}")
        migrate_sync_state({
            "drawings": {"XAUUSD": [{"id": "existing"}]},
            "preferences": {"keep": "server"},
            "chartTemplates": [{"id": "template-1", "name": "Existing"}],
        }, user)
        result = migrate_sync_state({
            "drawings": {"XAUUSD": [{"id": "local"}]},
            "preferences": {"new": "local"},
            "chartTemplates": [{"id": "template-2", "name": "Imported"}],
        }, user)
        self.assertEqual({item["id"] for item in result["drawings"]["XAUUSD"]}, {"existing", "local"})
        self.assertEqual(result["preferences"], {"keep": "server", "new": "local"})
        self.assertEqual({item["name"] for item in result["chartTemplates"]}, {"Existing", "Imported"})

    def test_drawing_changes_keep_symbols_accounts_and_unrelated_objects_separate(self):
        auth = register(RegisterInput(email="drawings@example.com", password="drawing-password"))
        user = _current_user(f"Bearer {auth['accessToken']}")
        other_auth = register(RegisterInput(email="private@example.com", password="another-password"))
        other = _current_user(f"Bearer {other_auth['accessToken']}")
        wave = {"id": "wave", "type": "path", "elliottPattern": "impulse", "pathPoints": [{"time": 100, "price": 50}], "visibleTimeframes": ["5m"], "textOffsetX": 12}
        update_drawings("XAUUSD", DrawingChanges(upsert=[wave, {"id": "line", "price": 100}]), user)
        update_drawings("EURUSD", DrawingChanges(upsert=[{"id": "eur"}]), user)
        update_drawings("XAUUSD", DrawingChanges(upsert=[{"id": "line", "price": 120}]), user)
        self.assertEqual(get_drawings("XAUUSD", user), [wave, {"id": "line", "price": 120}])
        self.assertEqual(get_drawings("EURUSD", user), [{"id": "eur"}])
        self.assertEqual(get_drawings("XAUUSD", other), [])
        update_drawings("XAUUSD", DrawingChanges(remove=["wave"]), user)
        self.assertEqual(get_drawings("XAUUSD", user), [{"id": "line", "price": 120}])
        update_drawings("XAUUSD", DrawingChanges(clear=True, upsert=[wave]), user)
        self.assertEqual(get_drawings("XAUUSD", user), [wave])
        with self.assertRaises(HTTPException):
            update_drawings("XAUUSD", DrawingChanges(upsert=[{"type": "trendline"}]), user)
        self.assertEqual(get_drawings("XAUUSD", user), [wave])

    def test_concurrent_incremental_saves_do_not_replace_other_drawings(self):
        from concurrent.futures import ThreadPoolExecutor
        auth = register(RegisterInput(email="parallel@example.com", password="parallel-password"))
        user = _current_user(f"Bearer {auth['accessToken']}")
        def save(index):
            update_drawings("XAUUSD", DrawingChanges(upsert=[{"id": str(index), "price": index}]), user)
        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(save, range(100)))
        self.assertEqual(len(get_drawings("XAUUSD", user)), 100)

    def test_overwrite_analysis_preserves_identity_and_keeps_working_drawings(self):
        auth = register(RegisterInput(email="overwrite@example.com", password="analysis-password"))
        user = _current_user(f"Bearer {auth['accessToken']}")
        save_drawings("XAUUSD", [{"id": "working"}], user)
        original = save_drawing_analysis("XAUUSD", "plan-a", DrawingAnalysisInput(name="Original", timeframe="5m", drawings=[{"id": "old"}]), user)
        updated = save_drawing_analysis("XAUUSD", "plan-a", DrawingAnalysisInput(name="Revised", timeframe="1h", drawings=[{"id": "edited", "price": 120}]), user)
        self.assertEqual(updated["id"], original["id"])
        self.assertEqual(updated["createdAt"], original["createdAt"])
        self.assertGreaterEqual(updated["updatedAt"], original["updatedAt"])
        self.assertEqual(list_drawing_analyses("XAUUSD", user), [updated])
        self.assertEqual(get_drawing_analysis("XAUUSD", "plan-a", user)["drawings"], [{"id": "edited", "price": 120}])
        self.assertEqual(get_drawings("XAUUSD", user), [{"id": "working"}])
        save_drawing_analysis("XAUUSD", "plan-a", DrawingAnalysisInput(name="Cleared", timeframe="1h", drawings=[]), user)
        self.assertEqual(get_drawing_analysis("XAUUSD", "plan-a", user)["drawings"], [])

    def test_named_analyses_survive_clearing_the_workspace_and_remain_private(self):
        auth = register(RegisterInput(email="analysis@example.com", password="analysis-password"))
        user = _current_user(f"Bearer {auth['accessToken']}")
        other_auth = register(RegisterInput(email="other-analysis@example.com", password="analysis-password"))
        other = _current_user(f"Bearer {other_auth['accessToken']}")
        drawings = [{"id": "wave", "type": "path", "pathPoints": [{"time": 100, "price": 50}], "visibleTimeframes": ["5m"]}]
        save_drawings("XAUUSD", drawings, user)
        meta = save_drawing_analysis("XAUUSD", "first", DrawingAnalysisInput(name="London plan", timeframe="5m", drawings=drawings, viewport=AnalysisViewport(start=100, end=200)), user)
        clear_drawings("XAUUSD", user)
        save_drawings("XAUUSD", [{"id": "new-analysis"}], user)
        self.assertNotIn("drawings", meta)
        self.assertEqual(list_drawing_analyses("XAUUSD", user), [meta])
        self.assertEqual(list_drawing_analyses("EURUSD", user), [])
        self.assertEqual(list_drawing_analyses("XAUUSD", other), [])
        saved = get_drawing_analysis("XAUUSD", "first", user)
        self.assertEqual(saved["drawings"], drawings)
        self.assertEqual(saved["viewport"], {"start": 100, "end": 200})
        with self.assertRaises(HTTPException):
            get_drawing_analysis("XAUUSD", "first", other)
        delete_drawing_analysis("XAUUSD", "first", other)
        self.assertEqual(get_drawing_analysis("XAUUSD", "first", user)["drawings"], drawings)
        delete_drawing_analysis("XAUUSD", "first", user)
        self.assertEqual(list_drawing_analyses("XAUUSD", user), [])
        self.assertEqual(get_drawings("XAUUSD", user), [{"id": "new-analysis"}])


if __name__ == "__main__":
    unittest.main()
