"""A user's PC: signing in, one connection per MT5 account, signing out."""

import json
import os
import socket
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import httpx
import uvicorn
from fastapi import FastAPI

from BE.access_control import install_access_control
from BE.user_connector import routes, store
from BE.user_connector.hub import Hub
from BE.user_sync import router as auth_router
from zonetrading_server import member as members
from zonetrading_server.host_rpc import RpcError


def instance(name, role):
    return SimpleNamespace(id=name, name=name.upper(), role=role)


class FakeMt5:
    def __init__(self):
        self.items = [instance("one", "both"), instance("two", "data")]

    def instances(self):
        return list(self.items)

    def subscribe(self, _listener):
        pass


class MemberTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        for change in (
            patch.dict(
                os.environ, {"OPENCHARTS_USERS_DB": str(self.folder / "t.sqlite3")}
            ),
            patch.object(store, "codes", store.PairingCodes()),
            patch.object(routes, "hub", Hub()),
            patch.object(members, "LOOK_SECONDS", 0.1),
        ):
            change.start()
            self.addCleanup(change.stop)
        app = FastAPI()
        for router in (auth_router, routes.router, routes.socket_router):
            app.include_router(router)
        install_access_control(app)
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        host = uvicorn.Server(uvicorn.Config(app, port=port, log_level="critical"))
        thread = threading.Thread(target=host.run, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 10)
        self.addCleanup(setattr, host, "should_exit", True)
        self.until(lambda: host.started)
        self.server = f"http://127.0.0.1:{port}"
        self.web = httpx.Client(base_url=self.server, timeout=20)
        self.addCleanup(self.web.close)
        body = {"email": "me@example.test", "password": "password12345"}
        made = self.web.post("/api/auth/register", json=body).json()
        self.me = {"Authorization": f"Bearer {made['accessToken']}"}
        self.owner = made["user"]["id"]
        self.mt5 = FakeMt5()
        controller = SimpleNamespace(
            url=self.server,
            status=SimpleNamespace(state=SimpleNamespace(value="running")),
        )
        self.member = members.Member(self.folder, controller, self.mt5, self.server)
        self.member._grant = lambda _instances: None
        state = {"login": 5, "server": "S", "company": "C", "currency": "USD"}

        def core(_method, target, _body):
            self.asked.append(target)
            if target.endswith("/state"):
                return 200, json.dumps({"account": state}).encode()
            return 200, b'[{"id": "mt5-one:EURUSD"}]'

        self.asked = []
        self.member.ask_core = core
        self.member.data_only_state = lambda name: (
            (200, json.dumps({"account": state}).encode()) if name == "two" else None
        )
        self.member.start()
        self.addCleanup(self.member.shutdown)

    def until(self, done):
        for _ in range(200):
            if done():
                return
            time.sleep(0.05)
        self.fail("Took too long")

    def list(self):
        rows = self.web.get("/api/connector", headers=self.me).json()["connectors"]
        return {row["name"]: row for row in rows}

    def online(self):
        return {name for name, row in self.list().items() if row["online"]}

    def test_every_account_gets_its_own_connection(self):
        with self.assertRaises(RpcError) as wrong:
            self.member.sign_in(self.server, "me@example.test", "not the password")
        self.assertEqual(wrong.exception.key, "member.wrong_password")
        self.member.sign_in(self.server, "me@example.test", "password12345")
        self.until(lambda: self.online() == {"ONE", "TWO"})
        rows = self.list()
        self.until(lambda: self.list()["TWO"]["role"] == "data")
        self.assertNotIn("password12345", (self.folder / "member.json").read_text())

        path = f"/api/connector/{rows['ONE']['id']}/market"
        symbols = self.web.get(f"{path}/symbols", headers=self.me)
        self.assertEqual(symbols.json(), [{"id": "EURUSD"}])
        self.web.get(f"{path}/candles/US30.cash?limit=5", headers=self.me)
        self.assertEqual(
            self.asked[-1], "/api/market/candles/mt5-one:US30.cash?limit=5"
        )

        # Removed in the app: it stays off here until it is switched on again.
        self.web.delete(f"/api/connector/{rows['ONE']['id']}", headers=self.me)
        self.until(lambda: not self.member.to_json()["accounts"]["one"]["on"])
        time.sleep(0.4)
        self.assertEqual(set(self.list()), {"TWO"})
        self.member.share("one", True)
        self.until(lambda: self.online() == {"ONE", "TWO"})

        self.member.sign_in(self.server, "me@example.test", "password12345")
        self.until(lambda: self.online() == {"ONE", "TWO"})
        self.assertEqual(len(store.owned(self.owner)), 2)

        self.mt5.items.pop()
        self.until(lambda: set(self.list()) == {"ONE"})
        self.member.sign_out()
        self.assertEqual(self.list(), {})
        self.assertFalse(self.member.to_json()["signedIn"])


if __name__ == "__main__":
    unittest.main()
