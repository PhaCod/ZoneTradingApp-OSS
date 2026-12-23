"""Registration lock, per-user permissions and guest policy (isolated DB, no broker)."""

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from fastapi import FastAPI, WebSocket
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from BE import mt5_instances, runtime_config, user_access
from BE.access_control import install_access_control
from BE.market_data.registry import MarketDataRegistry
from BE.market_data.routes import build_market_router
from BE.test_mt5_instances import DefaultMt5, FakeHandle
from BE.trading_sessions import market_provider
from BE.user_sync import router as auth_router
from BE.workspaces import router as workspace_router

PASSWORD = "correct-horse-1"


def build_app(registry):
    app = FastAPI()
    app.include_router(auth_router)
    app.include_router(workspace_router)
    app.include_router(build_market_router(registry))
    install_access_control(app)

    @app.websocket("/ws/market")
    @app.websocket("/ws/mt5")
    async def echo(socket: WebSocket):
        await socket.accept()
        try:
            while True:
                await socket.send_json(await socket.receive_json())
        except WebSocketDisconnect:
            pass

    app.dependency_overrides[market_provider] = lambda: lambda symbol: (
        {"bid": 100.0, "ask": 100.1},
        {"minLot": 0.01, "lotStep": 0.01, "maxLot": 10, "valuePerPrice": 100},
    )
    return app


class AccessControlTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.set_env()
        self.registry = MarketDataRegistry()
        self.registry.register(DefaultMt5())
        active = patch("BE.market_data.registry._active", self.registry)
        active.start()
        self.addCleanup(active.stop)
        mt5_instances.attach_registry(self.registry)
        self.addCleanup(mt5_instances.attach_registry, None)
        for instance_id, role in (("a", "both"), ("b", "trade"), ("c", "data")):
            mt5_instances.register_handle(FakeHandle(instance_id, role))
            self.addCleanup(mt5_instances.unregister_handle, instance_id)
        mt5_instances.register_handle(FakeHandle("d", "data"))
        self.addCleanup(mt5_instances.unregister_handle, "d")
        self.client = TestClient(build_app(self.registry))
        self.addCleanup(self.client.close)

    def set_env(self, **values):
        environment = {
            "OPENCHARTS_USERS_DB": os.path.join(self.directory.name, "u.sqlite3"),
            **values,
        }
        patcher = patch.dict(os.environ, environment)
        patcher.start()
        self.addCleanup(patcher.stop)
        runtime_config.reset_access_policy_cache()
        user_access.invalidate_cache()
        self.addCleanup(runtime_config.reset_access_policy_cache)

    def create(self, email="trader@example.test", **permissions):
        return user_access.create_user(email, PASSWORD, **permissions)

    def login(self, email="trader@example.test", password=PASSWORD):
        return self.client.post(
            "/api/auth/login", json={"email": email, "password": password}
        )

    def headers(self, email="trader@example.test"):
        response = self.login(email)
        self.assertEqual(response.status_code, 200, response.text)
        return {"Authorization": "Bearer " + response.json()["accessToken"]}

    def code(self, response):
        return response.json()["detail"]["code"]

    def order(self, **changes):
        return {
            "login": 1,
            "server": "ZoneTrading Paper",
            "requestId": "acl-test-0001",
            "action": "place",
            "symbol": "XAUUSD",
            "side": "BUY",
            "kind": "MARKET",
            "quantity": 0.1,
            **changes,
        }

    # --- registration ---------------------------------------------------------

    def test_registration_defaults_dev_enabled_packaged_disabled(self):
        self.assertEqual(runtime_config.load(environ={}).registration, "enabled")
        packaged = runtime_config.load(
            environ={}, default_data_dir=Path(self.directory.name) / "data"
        )
        self.assertEqual(packaged.registration, "disabled")
        self.assertTrue(packaged.guest_access)
        self.assertEqual(packaged.guest_data_source, "default")
        env = {}
        runtime_config.apply_environment(packaged, env)
        self.assertEqual(env["ZONETRADING_REGISTRATION"], "disabled")
        config = self.client.get("/api/auth/config").json()
        self.assertTrue(config["registrationEnabled"])
        body = {"email": "new@example.test", "password": PASSWORD}
        self.assertEqual(
            self.client.post("/api/auth/register", json=body).status_code, 200
        )

    def test_registration_disabled_refuses_signup_but_login_works(self):
        self.set_env(ZONETRADING_REGISTRATION="disabled")
        config = self.client.get("/api/auth/config").json()
        self.assertEqual(config["registration"], "disabled")
        self.assertFalse(config["registrationEnabled"])
        refused = self.client.post(
            "/api/auth/register",
            json={"email": "new@example.test", "password": PASSWORD},
        )
        self.assertEqual(refused.status_code, 403)
        self.assertEqual(self.code(refused), "registration_disabled")
        self.assertEqual(user_access.user_count(), 0)
        self.create(display_name="Trader One")
        me = self.client.get("/api/auth/access", headers=self.headers()).json()
        self.assertEqual(me["displayName"], "Trader One")
        self.assertTrue(me["authenticated"])

    # --- instances and trading ----------------------------------------------

    def test_instance_list_and_routes_follow_grants(self):
        self.create(trade_instances=["a"], data_source="c")
        headers = self.headers()
        listed = self.client.get("/api/trading/instances", headers=headers).json()
        by_id = {item["id"]: item for item in listed["instances"]}
        self.assertEqual(set(by_id), {"a", "c"})
        self.assertTrue(by_id["a"]["tradeAllowed"])
        self.assertFalse(by_id["c"]["tradeAllowed"])
        self.assertTrue(by_id["c"]["dataAllowed"])
        for path in (
            "/api/trading/instances/b/state",
            "/api/trading/instances/c/state",
        ):
            response = self.client.get(path, headers=headers)
            self.assertEqual(response.status_code, 403, path)
            self.assertEqual(self.code(response), "instance_not_granted")
        refused = self.client.post(
            "/api/trading/instances/b/trade", json=self.order(), headers=headers
        )
        self.assertEqual(self.code(refused), "instance_not_granted")
        paper = self.client.post(
            "/api/trading/instances/a/trade", json=self.order(), headers=headers
        )
        self.assertEqual(paper.status_code, 200, paper.text)
        self.assertEqual(
            self.client.get(
                "/api/trading/instances/a/state", headers=headers
            ).status_code,
            200,
        )

    def test_live_requires_permission_and_grant(self):
        self.create(trade_instances=["a"])
        headers = self.headers()
        self.assertEqual(
            self.client.put(
                "/api/trading/session", json={"mode": "live"}, headers=headers
            ).status_code,
            403,
        )
        user = user_access.list_users()[0]
        user_access.update_user(user.user_id, live_trading=True)
        self.assertTrue(user_access.get_user(user.user_id).live_allowed)
        self.assertEqual(
            self.client.put(
                "/api/trading/session", json={"mode": "live"}, headers=headers
            ).status_code,
            200,
        )
        fake = Mock()
        fake.execute.return_value = {"requestId": "acl-test-0001", "retcode": 10009}
        with patch("BE.mt5_instances.trader", return_value=fake):
            ok = self.client.post(
                "/api/trading/instances/a/trade",
                json=self.order(login=42, server="Demo-Server"),
                headers=headers,
            )
        self.assertEqual(ok.status_code, 200, ok.text)
        # The default terminal is a separate grant ("default").
        with patch("BE.trading_sessions.live_provider") as live:
            refused = self.client.post(
                "/api/trading/trade", json=self.order(), headers=headers
            )
            self.assertEqual(refused.status_code, 403)
            self.assertEqual(refused.json()["detail"]["instanceId"], "default")
            live.return_value.execute.assert_not_called()
            user_access.update_user(user.user_id, trade_instances=["a", "default"])
            live.return_value.execute.return_value = {"retcode": 10009}
            allowed = self.client.post(
                "/api/trading/trade", json=self.order(), headers=headers
            )
            self.assertEqual(allowed.status_code, 200, allowed.text)

    def test_market_data_of_instances_follows_data_source(self):
        self.create(trade_instances=["a"], data_source="c")
        headers = self.headers()
        for symbol in ("mt5-a:EURUSD", "mt5-c:EURUSD"):
            for kind in ("candles", "tick"):
                response = self.client.get(
                    f"/api/market/{kind}/{symbol}?timeframe=1h", headers=headers
                )
                self.assertEqual(response.status_code, 200, (symbol, response.text))
        for request in (
            f"/api/market/candles/mt5-d:EURUSD",
            f"/api/market/tick/mt5-d:EURUSD",
            "/api/market/symbols?source=mt5-d",
            "/api/market/health?source=mt5-d",
        ):
            response = self.client.get(request, headers=headers)
            self.assertEqual(response.status_code, 403, request)
            self.assertEqual(self.code(response), "data_source_not_granted")
        sources = {
            item["id"]
            for item in self.client.get("/api/market/sources", headers=headers).json()
        }
        self.assertEqual(sources, {"mt5", "mt5-a", "mt5-c"})

    # --- locking and sessions -------------------------------------------------

    def test_locked_user_cannot_login_and_sessions_are_revoked(self):
        user = self.create()
        login = self.login().json()
        headers = {"Authorization": "Bearer " + login["accessToken"]}
        self.assertEqual(
            self.client.get("/api/auth/me", headers=headers).status_code, 200
        )
        user_access.set_locked(user.user_id, True)
        response = self.client.get("/api/auth/me", headers=headers)
        self.assertEqual(
            (response.status_code, self.code(response)), (401, "account_locked")
        )
        self.assertEqual(
            self.client.get("/api/workspaces", headers=headers).status_code, 401
        )
        refreshed = self.client.post(
            "/api/auth/refresh", json={"refreshToken": login["refreshToken"]}
        )
        self.assertEqual(refreshed.status_code, 401)
        locked = self.login()
        self.assertEqual(
            (locked.status_code, self.code(locked)), (403, "account_locked")
        )
        self.assertEqual(self.login(password="wrong-password-1").status_code, 401)
        with self.assertRaises(WebSocketDisconnect) as closed:
            with self.client.websocket_connect(
                "/ws/market?access_token=" + login["accessToken"]
            ) as socket:
                socket.receive_json()
        self.assertEqual(closed.exception.code, 4401)
        user_access.set_locked(user.user_id, False)
        self.assertEqual(self.login().status_code, 200)

    def test_open_market_socket_closes_when_account_is_locked(self):
        user = self.create(data_source="c")
        token = self.login().json()["accessToken"]
        with self.client.websocket_connect(
            "/ws/market?access_token=" + token
        ) as socket:
            socket.send_json({"chartSymbols": ["mt5-c:EURUSD", "mt5-d:EURUSD"]})
            self.assertEqual(socket.receive_json()["chartSymbols"], ["mt5-c:EURUSD"])
            user_access.set_locked(user.user_id, True)
            socket.send_json({"chartSymbols": ["mt5-c:EURUSD"]})
            with self.assertRaises(WebSocketDisconnect) as closed:
                socket.receive_json()
        self.assertEqual(closed.exception.code, 4401)

    def test_password_reset_revokes_existing_tokens(self):
        user = self.create()
        old = self.headers()
        user_access.reset_password(user.user_id, "brand-new-pass-2")
        response = self.client.get("/api/auth/me", headers=old)
        self.assertEqual(self.code(response), "session_revoked")
        self.assertEqual(self.login().status_code, 401)
        self.assertEqual(self.login(password="brand-new-pass-2").status_code, 200)

    # --- guests ---------------------------------------------------------------

    def test_guests_are_paper_only_and_read_the_configured_source(self):
        self.assertEqual(
            self.client.get("/api/trading/instances").json(), {"instances": []}
        )
        self.assertEqual(
            self.client.put("/api/trading/session", json={"mode": "live"}).status_code,
            401,
        )
        refused = self.client.get("/api/trading/instances/a/state")
        self.assertEqual(self.code(refused), "instance_not_granted")
        self.assertEqual(
            self.client.get("/api/market/candles/mt5-d:EURUSD").status_code, 403
        )
        guest_sources = {
            item["id"] for item in self.client.get("/api/market/sources").json()
        }
        self.assertEqual(guest_sources, {"mt5"})
        self.set_env(ZONETRADING_GUEST_DATA_SOURCE="d")
        self.assertEqual(
            self.client.get("/api/market/candles/mt5-d:EURUSD").status_code, 200
        )
        access = self.client.get("/api/auth/access").json()
        self.assertEqual(
            (access["authenticated"], access["dataProviderId"]), (False, "mt5-d")
        )
        with self.client.websocket_connect("/ws/market") as socket:
            socket.send_json(
                {
                    "chartSymbols": ["XAUUSD", "mt5-d:EURUSD", "mt5-c:EURUSD"],
                    "chartSymbol": "mt5-a:EURUSD",
                    "watchlistSymbols": ["mt5-c:GBPUSD"],
                }
            )
            echoed = socket.receive_json()
        self.assertEqual(echoed["chartSymbols"], ["XAUUSD", "mt5-d:EURUSD"])
        self.assertIsNone(echoed["chartSymbol"])
        self.assertEqual(echoed["watchlistSymbols"], [])

    def test_guest_access_disabled_requires_sign_in(self):
        self.set_env(ZONETRADING_GUEST_ACCESS="false")
        self.create()
        for path in ("/api/workspaces", "/api/market/sources", "/api/auth/access"):
            response = self.client.get(path)
            self.assertEqual(response.status_code, 401, path)
            self.assertEqual(self.code(response), "guest_access_disabled")
        garbage = {"Authorization": "Bearer not.a.token"}
        self.assertEqual(
            self.client.get("/api/market/sources", headers=garbage).status_code, 401
        )
        self.assertEqual(self.client.get("/api/auth/config").status_code, 200)
        headers = self.headers()
        self.assertEqual(
            self.client.get("/api/market/sources", headers=headers).status_code, 200
        )
        with self.assertRaises(WebSocketDisconnect) as closed:
            with self.client.websocket_connect("/ws/market") as socket:
                socket.receive_json()
        self.assertEqual(closed.exception.code, 4401)

    # --- service --------------------------------------------------------------

    def test_signed_in_market_sockets_work_with_guest_access_disabled(self):
        self.set_env(ZONETRADING_GUEST_ACCESS="false")
        self.create(data_source="c")
        token = self.login().json()["accessToken"]
        for path in ("/ws/market", "/ws/mt5"):
            with self.subTest(path=path):
                with self.assertRaises(WebSocketDisconnect) as closed:
                    with self.client.websocket_connect(path):
                        pass
                self.assertEqual(closed.exception.code, 4401)
                with self.client.websocket_connect(
                    path + "?access_token=" + token
                ) as socket:
                    socket.send_json({"chartSymbols": ["mt5-c:EURUSD", "mt5-d:EURUSD"]})
                    self.assertEqual(
                        socket.receive_json()["chartSymbols"], ["mt5-c:EURUSD"]
                    )

    def test_service_validation_and_delete(self):
        for kwargs, code in (
            ({"email": "bad", "password": PASSWORD}, "invalid_email"),
            ({"email": "x@example.test", "password": "short"}, "password_too_short"),
            (
                {
                    "email": "x@example.test",
                    "password": PASSWORD,
                    "trade_instances": ["A-1"],
                },
                "invalid_instance",
            ),
            (
                {
                    "email": "x@example.test",
                    "password": PASSWORD,
                    "data_source": "../x",
                },
                "invalid_instance",
            ),
        ):
            with self.assertRaises(user_access.UserAdminError) as error:
                user_access.create_user(**kwargs)
            self.assertEqual(error.exception.code, code)
        user = self.create(live_trading=True)
        with self.assertRaises(user_access.UserAdminError) as error:
            self.create(email="TRADER@example.test")
        self.assertEqual(error.exception.code, "email_exists")
        from BE.trading_access import has_live_access

        self.assertTrue(has_live_access(user.email))
        user_access.delete_user(user.user_id)
        self.assertFalse(has_live_access(user.email))
        self.assertEqual(self.login().status_code, 401)
        with self.assertRaises(user_access.UserAdminError):
            user_access.get_user(user.user_id)

    def test_legacy_users_without_policy_keep_defaults(self):
        self.client.post(
            "/api/auth/register",
            json={"email": "legacy@example.test", "password": PASSWORD},
        )
        legacy = user_access.list_users()[0]
        self.assertFalse(legacy.managed)
        self.assertEqual(legacy.trade_instances, ("default",))
        self.assertEqual(legacy.data_source, "default")


class NoAdminOverHttpTests(unittest.TestCase):
    def test_app_installs_policy_and_exposes_no_user_administration(self):
        from BE import app as bridge
        from BE.access_control import AccessControlMiddleware

        self.assertIn(
            AccessControlMiddleware, [item.cls for item in bridge.app.user_middleware]
        )
        for route in bridge.app.routes:
            self.assertNotIn("admin", getattr(route, "path", "").lower())
            if isinstance(route, APIRoute):
                self.assertNotEqual(route.endpoint.__module__, "BE.user_access")
        with tempfile.TemporaryDirectory() as directory:
            with patch.dict(
                os.environ,
                {"OPENCHARTS_USERS_DB": os.path.join(directory, "u.sqlite3")},
            ):
                client = TestClient(bridge.app)
                for method in ("post", "put", "delete"):
                    response = getattr(client, method)("/api/admin/users")
                    self.assertIn(response.status_code, (404, 405))
                client.close()


if __name__ == "__main__":
    unittest.main()
