import os
import tempfile
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE.profile_preferences import router as profile_router
from BE.user_sync import router as auth_router

URL = "/api/profile/chart-settings"


class ChartSettingsTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        database = os.path.join(directory.name, "test.sqlite3")
        env = patch.dict(os.environ, {"OPENCHARTS_USERS_DB": database})
        env.start()
        self.addCleanup(env.stop)
        app = FastAPI()
        app.include_router(auth_router)
        app.include_router(profile_router)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.first = self.account("first@example.test")
        self.second = self.account("second@example.test")

    def account(self, email):
        answer = self.client.post(
            "/api/auth/register", json={"email": email, "password": "password12345"}
        )
        self.assertEqual(answer.status_code, 200, answer.text)
        return answer.json()

    def headers(self, account=None):
        return {"Authorization": "Bearer " + (account or self.first)["accessToken"]}

    def send(self, *changes, account=None):
        return self.client.patch(
            URL, json={"changes": list(changes)}, headers=self.headers(account)
        )

    def document(self, account=None):
        answer = self.client.get(URL, headers=self.headers(account))
        self.assertEqual(answer.status_code, 200, answer.text)
        return answer.json()["document"]

    def test_layers_are_separate_and_empty_ones_disappear(self):
        red = {"key": "candle.upBody", "value": "#ff0000"}
        answer = self.send(
            {"scope": "general", **red},
            {"scope": "symbol", "symbol": "XAUUSD", **red},
            {"scope": "timeframe", "timeframe": "5m", **red},
            {"scope": "pair", "symbol": "XAUUSD", "timeframe": "5m", **red},
        )
        self.assertEqual(answer.status_code, 200, answer.text)
        layer = {"candle.upBody": "#ff0000"}
        self.assertEqual(
            self.document(),
            {
                "version": 1,
                "general": layer,
                "symbols": {"XAUUSD": layer},
                "timeframes": {"5m": layer},
                "pairs": {"XAUUSD": {"5m": layer}},
            },
        )
        clear = {"key": "candle.upBody", "value": None}
        self.send(
            {"scope": "symbol", "symbol": "XAUUSD", **clear},
            {"scope": "pair", "symbol": "XAUUSD", "timeframe": "5m", **clear},
        )
        self.assertEqual(self.document()["symbols"], {})
        self.assertEqual(self.document()["pairs"], {})

    def test_a_field_stays_in_its_layers(self):
        offset = {"key": "symbol.priceOffset", "value": 1.5}
        refused = [
            {"scope": "general", **offset},
            {"scope": "timeframe", "timeframe": "5m", **offset},
            {"scope": "pair", "symbol": "XAUUSD", "timeframe": "5m", **offset},
            {"scope": "symbol", "symbol": "X", "key": "crosshair.line", "value": ""},
            {"scope": "symbol", **offset},
            {"scope": "general", "key": "candle.unknown", "value": ""},
            {"scope": "general", "key": "candle.upBody", "value": "red"},
            {"scope": "general", "key": "canvas.showGrid", "value": 1},
            {
                "scope": "timeframe",
                "timeframe": "7m",
                "key": "canvas.showGrid",
                "value": True,
            },
            {"scope": "symbol", "symbol": "X", "key": "symbol.decimals", "value": 2.5},
        ]
        for change in refused:
            self.assertEqual(self.send(change).status_code, 422, change)
        self.assertEqual(
            self.send({"scope": "symbol", "symbol": "XAUUSD", **offset}).status_code,
            200,
        )

    def test_one_bad_change_saves_nothing(self):
        good = {"scope": "general", "key": "canvas.showGrid", "value": True}
        self.assertEqual(self.send(good, {**good, "key": "nope"}).status_code, 422)
        self.assertEqual(self.document()["general"], {})

    def test_accounts_are_separate_and_guests_are_refused(self):
        self.send({"scope": "general", "key": "canvas.showGrid", "value": True})
        self.assertEqual(self.document(self.second)["general"], {})
        self.assertEqual(self.client.get(URL).status_code, 401)

    def test_old_account_values_seed_the_general_layer_once(self):
        saved = self.client.put(
            "/api/profile/chart-style",
            json={
                "revision": 0,
                "document": {"upColor": "#00ff00", "borderVisible": False},
            },
            headers=self.headers(),
        )
        self.assertEqual(saved.status_code, 200, saved.text)
        general = self.document()["general"]
        self.assertEqual(general["candle.upBody"], "#00ff00")
        self.assertIs(general["candle.showBorder"], False)
        self.send({"scope": "general", "key": "candle.upBody", "value": None})
        self.assertNotIn("candle.upBody", self.document()["general"])
