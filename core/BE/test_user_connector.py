"""Pairing, ownership and the path from the host to a connector and back."""

import asyncio
import json
import os
import socket as sockets
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import uvicorn
from fastapi import FastAPI

from BE.access_control import install_access_control
from BE.user_connector import routes, rules, store
from BE.user_connector.hub import Hub
from BE.user_sync import router as auth_router
from connector.agent import Agent, PairingError, pair
from connector.config import CodeError, split_code

ORDER = {"requestId": "order-0001", "action": "place"}


class FakeCore:
    """Stands in for the Core beside the user's terminal."""

    def __init__(self):
        self.asked = []
        self.delay = 0

    async def ask(self, method, path, query, body):
        if path == "mt5/state":
            account = {"login": 7, "server": "Demo\n-1", "tradeMode": 0}
            account["tradingAllowed"] = True
            return 200, json.dumps({"account": account, "positions": []}).encode()
        self.asked.append((method, path, query, body.decode()))
        await asyncio.sleep(self.delay)
        if path == "market/symbols":
            return 200, b"[" + b"1," * 900_000 + b"1]"
        return (409, b'{"detail":"no"}') if method == "POST" else (200, b"{}")


class RulesTests(unittest.TestCase):
    def test_only_known_paths_pass(self):
        for path in ("market/symbols", "market/candles/US30.cash", "mt5/state"):
            self.assertTrue(rules.allowed("GET", path), path)
        self.assertTrue(rules.allowed("POST", "mt5/trade"))
        for method, path in (
            ("GET", "mt5/trade"),
            ("POST", "market/symbols"),
            ("GET", "auth/me"),
            ("GET", "market/candles/../../auth/me"),
            ("GET", "market/candles/binance:BTCUSDT"),
            ("GET", "market/candles/a/b"),
            ("DELETE", "mt5/state"),
            ("GET", "trading/state"),
            ("GET", "mt5/state\n"),
        ):
            self.assertFalse(rules.allowed(method, path), path)

    def test_an_answer_cannot_grow_without_limit(self):
        with patch.object(rules, "MAX_ANSWER", 1000):
            with self.assertRaises(ValueError):
                rules.unpack_answer(rules.pack_answer(1, 200, b"0" * 5000))
        self.assertEqual(
            rules.unpack_answer(rules.pack_answer(1, 200, b"{}")), (1, 200, b"{}")
        )
        for frame in (b"", b"{}\nx", b"[]\nx", b'{"id":true,"status":200}\nx'):
            with self.assertRaises(ValueError):
                rules.unpack_answer(frame)

    def test_the_code_names_a_safe_server(self):
        self.assertEqual(
            split_code(" https://a.example/#ABCDE-FGHJK "),
            ("https://a.example", "ABCDE-FGHJK"),
        )
        split_code("http://127.0.0.1:3010/#ABCDE-FGHJK")
        split_code("http://192.168.1.5:3020/#ABCDE-FGHJK")
        for text in ("ABCDE-FGHJK", "http://a.example/#ABCDE-FGHJK", "https://a/"):
            with self.assertRaises(CodeError):
                split_code(text)


class ConnectorTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(directory.cleanup)
        self.folder = directory.name
        database = os.path.join(directory.name, "test.sqlite3")
        with sockets.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        self.server = f"http://127.0.0.1:{port}"
        for change in (
            patch.dict(os.environ, {"OPENCHARTS_USERS_DB": database}),
            patch.object(store, "codes", store.PairingCodes()),
            patch.object(routes, "hub", Hub()),
        ):
            change.start()
            self.addCleanup(change.stop)
        app = FastAPI()
        app.include_router(auth_router)
        app.include_router(routes.router)
        app.include_router(routes.socket_router)
        install_access_control(app)
        # The program needs a real server; the website's part uses the same app.
        config = uvicorn.Config(app, port=port, log_level="critical")
        host = uvicorn.Server(config)
        thread = threading.Thread(target=host.run, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 10)
        self.addCleanup(setattr, host, "should_exit", True)
        self.until(lambda: host.started)
        import httpx

        self.web = httpx.Client(base_url=self.server, timeout=20)
        self.addCleanup(self.web.close)
        self.first = self.account("first@example.test")
        self.second = self.account("second@example.test")
        self.states = []

    def until(self, done):
        for _ in range(200):
            if done():
                return
            time.sleep(0.05)
        self.fail("Took too long")

    def account(self, email):
        body = {"email": email, "password": "password12345"}
        answer = self.web.post("/api/auth/register", json=body)
        return {"Authorization": "Bearer " + answer.json()["accessToken"]}

    def list(self, account):
        answer = self.web.get("/api/connector", headers=account)
        self.assertEqual(answer.status_code, 200, answer.text)
        return answer.json()["connectors"]

    def pair(self, account):
        answer = self.web.post("/api/connector/pairing", headers=account)
        return pair(*split_code(answer.json()["code"]), "Home PC")

    def start(self, token):
        core = FakeCore()
        agent = Agent(
            self.server, token, core, lambda state, _: self.states.append(state)
        )
        loop = asyncio.new_event_loop()
        task = loop.create_task(agent.run())

        def run():
            try:
                loop.run_until_complete(task)
            except asyncio.CancelledError:
                pass
            loop.close()

        thread = threading.Thread(target=run, daemon=True)
        thread.start()

        def stop():
            if not loop.is_closed():
                loop.call_soon_threadsafe(task.cancel)
            thread.join(10)

        self.addCleanup(stop)
        self.until(lambda: "online" in self.states)
        return core

    def test_only_the_owner_reaches_the_terminal(self):
        core = self.start(self.pair(self.first))
        self.until(lambda: self.list(self.first)[0]["account"])
        shown = self.list(self.first)[0]
        self.assertTrue(shown["online"])
        self.assertEqual(shown["name"], "Home PC")
        self.assertEqual(shown["account"]["server"], "Demo-1")
        self.assertEqual(shown["account"]["mode"], "demo")
        self.assertEqual(self.list(self.second), [])

        base = f"/api/connector/{shown['id']}"
        answer = self.web.get(
            f"{base}/market/candles/US30.cash?limit=999999&source=mt5-x",
            headers=self.first,
        )
        self.assertEqual((answer.status_code, answer.json()), (200, {}))
        self.assertEqual(
            core.asked,
            [("GET", "market/candles/US30.cash", [("limit", "50000")], "")],
        )
        large = self.web.get(f"{base}/market/symbols", headers=self.first)
        self.assertEqual(len(large.json()), 900_001)

        order = self.web.post(f"{base}/mt5/trade", json=ORDER, headers=self.first)
        self.assertEqual((order.status_code, order.json()), (409, {"detail": "no"}))
        self.assertEqual(json.loads(core.asked[-1][3]), ORDER)
        before = len(core.asked)

        for headers, status in ((self.second, 503), ({}, 401)):
            refused = self.web.post(f"{base}/mt5/trade", json=ORDER, headers=headers)
            self.assertEqual(refused.status_code, status)
        foreign = {**self.first, "Origin": "https://evil.example"}
        answer = self.web.post(f"{base}/mt5/trade", json=ORDER, headers=foreign)
        self.assertEqual(answer.status_code, 403)
        answer = self.web.get(f"{base}/auth/me", headers=self.first)
        self.assertEqual(answer.status_code, 404)
        self.assertEqual(len(core.asked), before)

        # Removing needs the owner and ends the program's connection.
        self.assertEqual(self.web.delete(base, headers=self.second).status_code, 404)
        self.assertEqual(self.web.delete(base, headers=self.first).status_code, 204)
        self.until(lambda: self.states[-1] == "removed")
        self.assertEqual(self.list(self.first), [])

    def test_an_order_without_an_answer_is_unknown_and_sent_once(self):
        core = self.start(self.pair(self.first))
        core.delay = 1
        connector = self.list(self.first)[0]["id"]
        with patch.object(routes, "TRADE_SECONDS", 0.2):
            answer = self.web.post(
                f"/api/connector/{connector}/mt5/trade", json=ORDER, headers=self.first
            )
        self.assertEqual(answer.status_code, 504)
        self.assertEqual(answer.json()["detail"]["code"], "trade_result_unknown")
        self.assertEqual(len(core.asked), 1)

    def test_a_code_works_once_and_guessing_is_limited(self):
        answer = self.web.post("/api/connector/pairing", headers=self.first)
        server, code = split_code(answer.json()["code"])
        pair(server, code, "PC")
        for _ in range(store.CLAIMS_PER_MINUTE - 1):
            with self.assertRaises(PairingError) as wrong:
                pair(server, code, "PC")
            self.assertEqual(wrong.exception.code, "pairing_code_invalid")
        with self.assertRaises(PairingError) as limited:
            pair(server, code, "PC")
        self.assertEqual(limited.exception.code, "too_many_attempts")

    def test_a_wrong_token_is_refused(self):
        self.assertIsNone(store.by_token("zt_conn_wrong"))
        self.assertIsNone(store.by_token("wrong"))

    def test_a_computer_brings_its_own_accounts(self):
        answer = self.web.post("/api/connector/pairing", headers=self.first)
        token = pair(*split_code(answer.json()["code"]), "Home PC", computer=True)
        mine = {"x-connector-token": token}
        path = "/api/connector/accounts"
        made = self.web.post(path, json={"name": "FTMO"}, headers=mine).json()
        # The computer itself is no connection; its accounts are.
        self.assertIsNone(store.by_token(token))
        self.assertEqual([one["name"] for one in self.list(self.first)], ["FTMO"])
        other = {"x-connector-token": made["token"]}
        for headers in (other, {}):
            refused = self.web.post(path, json={"name": "X"}, headers=headers)
            self.assertEqual(refused.status_code, 401)
        self.start(made["token"])
        self.until(lambda: self.list(self.first)[0]["online"])
        gone = self.web.post(f"{path}/remove", json={"id": "all"}, headers=mine)
        self.assertEqual(gone.status_code, 204)
        self.until(lambda: self.states[-1] == "removed")
        self.assertEqual(self.list(self.first), [])
        refused = self.web.post(path, json={"name": "X"}, headers=mine)
        self.assertEqual(refused.status_code, 401)


if __name__ == "__main__":
    unittest.main()
