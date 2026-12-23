"""App-managed MT5 instances: isolated DB and fake handles, never a broker."""

import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from BE import mt5_instances, runtime_config, user_access
from BE.market_data.provider import Capabilities
from BE.market_data.registry import MarketDataRegistry
from BE.trading_access import set_live_access
from BE.trading_sessions import market_provider
from BE.user_sync import router as auth_router
from BE.workspaces import router as workspace_router


class FakeHandle:
    def __init__(self, instance_id="abc", role="data", connected=True):
        self.id = instance_id
        self.role = role
        self.connected = connected
        self.calls = []
        self.fail = None

    def descriptor(self):
        return {
            "id": self.id,
            "name": f"Fake {self.id}",
            "role": self.role,
            "status": "connected" if self.connected else "stopped",
            "connected": self.connected,
            "account": {
                "login": 42,
                "server": "Demo-Server",
                "company": "Demo",
                "currency": "USD",
                "balance": 1000.0,
                "password": "must-not-leak",
            },
        }

    def call(self, method, params=None, timeout=None):
        self.calls.append((method, params))
        if self.fail is not None:
            raise self.fail
        if method == "candles":
            return {
                "symbol": params["symbol"],
                "timeframe": params["label"],
                "candles": [],
            }
        if method == "tick":
            return {"symbol": params["symbol"], "bid": 1.0, "ask": 1.1, "occurredAt": 1}
        if method == "history":
            return []
        return None


class DefaultMt5:
    id = "mt5"
    label = "MetaTrader 5"

    def capabilities(self):
        return Capabilities(trading_supported=True, paper_supported=True)

    def available(self):
        return True


class Mt5InstanceTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.env = patch.dict(
            os.environ,
            {"OPENCHARTS_USERS_DB": os.path.join(self.directory.name, "a.sqlite3")},
        )
        self.env.start()
        self.registry = MarketDataRegistry()
        self.registry.register(DefaultMt5())
        self.active = patch("BE.market_data.registry._active", self.registry)
        self.active.start()
        mt5_instances.attach_registry(self.registry)
        app = FastAPI()
        app.include_router(auth_router)
        app.include_router(workspace_router)
        app.dependency_overrides[market_provider] = lambda: lambda symbol: (
            {"bid": 100.0, "ask": 100.1},
            {"minLot": 0.01, "lotStep": 0.01, "maxLot": 10, "valuePerPrice": 100},
        )
        self.client = TestClient(app)

    def tearDown(self):
        for handle in mt5_instances.handles():
            mt5_instances.unregister_handle(handle.id)
        mt5_instances.attach_registry(None)
        self.client.close()
        self.active.stop()
        self.env.stop()
        self.directory.cleanup()

    def account(self, email="inst@example.test", live=False, instances=()):
        response = self.client.post(
            "/api/auth/register", json={"email": email, "password": "password12345"}
        )
        headers = {"Authorization": "Bearer " + response.json()["accessToken"]}
        if instances:
            # Instance routes are per-user grants (desktop user administration).
            user_access.update_user(
                response.json()["user"]["id"], trade_instances=instances
            )
        if live:
            set_live_access(email, True)
            self.assertEqual(
                self.client.put(
                    "/api/trading/session", json={"mode": "live"}, headers=headers
                ).status_code,
                200,
            )
        return headers

    def order(self, **changes):
        return {
            "login": 1,
            "server": "ZoneTrading Paper",
            "requestId": "inst-test-0001",
            "action": "place",
            "symbol": "XAUUSD",
            "side": "BUY",
            "kind": "MARKET",
            "quantity": 0.1,
            **changes,
        }

    def test_no_instances_changes_nothing(self):
        self.assertEqual([p.id for p in self.registry.providers()], ["mt5"])
        self.assertEqual(
            self.client.get("/api/trading/instances").json(), {"instances": []}
        )
        self.assertEqual(
            self.registry.parse("mt5-abc:EURUSD"), ("mt5", "mt5-abc:EURUSD")
        )

    def test_active_tunnel_origin_can_trade_only_an_assigned_live_instance(self):
        from BE.share_origins import set_share_origin

        origin_owner = object()
        origin = "https://active-test-share.trycloudflare.com"
        self.addCleanup(set_share_origin, origin_owner, None)
        set_share_origin(origin_owner, origin)
        headers = {**self.account(live=True, instances=("abc",)), "Origin": origin}
        mt5_instances.register_handle(FakeHandle("abc", "both"))
        target = Mock()
        target.execute.return_value = {"retcode": 10009}
        body = self.order(symbol="mt5-abc:EURUSD", login=42, server="Demo-Server")
        with (
            patch("BE.mt5_instances.trader", return_value=target),
            patch("BE.trading_sessions.live_provider") as default,
        ):
            response = self.client.post(
                "/api/trading/instances/abc/trade", json=body, headers=headers
            )
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(target.execute.call_args.args[0].symbol, "EURUSD")
            blocked = self.client.post(
                "/api/trading/instances/abc/trade",
                json=body,
                headers={**headers, "Origin": "https://unrelated.trycloudflare.com"},
            )
            self.assertEqual(blocked.status_code, 403)
            unassigned = {
                **self.account(email="other@example.test", live=True),
                "Origin": origin,
            }
            blocked = self.client.post(
                "/api/trading/instances/abc/trade", json=body, headers=unassigned
            )
            self.assertEqual(blocked.status_code, 403)
            set_share_origin(origin_owner, None)
            blocked = self.client.post(
                "/api/trading/instances/abc/trade", json=body, headers=headers
            )
            self.assertEqual(blocked.status_code, 403)
            target.execute.assert_called_once()
            default.assert_not_called()

    def test_id_grammar(self):
        self.assertEqual(mt5_instances.provider_id("abc123"), "mt5-abc123")
        for bad in ("", "ABC", "a-b", "x" * 17, "../x"):
            self.assertFalse(mt5_instances.valid_instance_id(bad))
            with self.assertRaises(ValueError):
                mt5_instances.provider_id(bad)

    def test_data_instance_becomes_provider_and_is_removed(self):
        handle = FakeHandle("abc", "data")
        mt5_instances.register_handle(handle)
        self.assertEqual(self.registry.parse("mt5-abc:EURUSD"), ("mt5-abc", "EURUSD"))
        provider = self.registry.get("mt5-abc")
        self.assertFalse(provider.capabilities().trading_supported)
        self.assertFalse(provider.capabilities().paper_supported)
        payload = provider.get_candles(
            "EURUSD", "1h", limit=5, from_ms=None, to_ms=None, strict=False
        )
        self.assertEqual(payload["timeframe"], "1h")
        self.assertEqual(handle.calls[-1][1]["timeframe"], "H1")
        with self.assertRaises(Exception):
            provider.get_candles(
                "EURUSD", "5s", limit=5, from_ms=None, to_ms=None, strict=False
            )
        handle.role = "trade"
        mt5_instances.register_handle(handle)
        self.assertIsNone(self.registry.get("mt5-abc"))
        handle.role = "both"
        mt5_instances.register_handle(handle)
        self.assertIsNotNone(self.registry.get("mt5-abc"))
        mt5_instances.unregister_handle("abc")
        self.assertIsNone(self.registry.get("mt5-abc"))
        with self.assertRaises(ValueError):
            self.registry.unregister("mt5")

    def test_listing_has_no_secrets_and_account_only_with_live_access(self):
        mt5_instances.register_handle(FakeHandle("abc", "both"))
        self.assertEqual(
            self.client.get("/api/trading/instances").json(), {"instances": []}
        )
        guest_source = patch.dict(os.environ, {"ZONETRADING_GUEST_DATA_SOURCE": "abc"})
        guest_source.start()
        self.addCleanup(guest_source.stop)
        self.addCleanup(runtime_config.reset_access_policy_cache)
        runtime_config.reset_access_policy_cache()
        public = self.client.get("/api/trading/instances").json()["instances"][0]
        self.assertEqual(public["providerId"], "mt5-abc")
        self.assertEqual(public["symbolPrefix"], "mt5-abc:")
        self.assertTrue(public["dataSource"] and public["tradeTarget"])
        self.assertNotIn("account", public)
        headers = self.account(live=True, instances=("abc",))
        detailed = self.client.get("/api/trading/instances", headers=headers).json()
        account = detailed["instances"][0]["account"]
        self.assertEqual(account["login"], 42)
        self.assertNotIn("must-not-leak", str(detailed))

    def test_paper_mode_routes_to_paper_book(self):
        handle = FakeHandle("abc", "trade")
        mt5_instances.register_handle(handle)
        headers = self.account(instances=("abc", "zzz"))
        response = self.client.post(
            "/api/trading/instances/abc/trade", json=self.order(), headers=headers
        )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(handle.calls, [])
        self.assertEqual(
            self.client.post(
                "/api/trading/instances/zzz/trade", json=self.order(), headers=headers
            ).status_code,
            404,
        )

    def test_live_mode_requires_trade_role_and_strips_own_prefix(self):
        headers = self.account(live=True, instances=("dat", "trd"))
        mt5_instances.register_handle(FakeHandle("dat", "data"))
        refused = self.client.post(
            "/api/trading/instances/dat/trade", json=self.order(), headers=headers
        )
        self.assertEqual(refused.status_code, 409)
        mt5_instances.register_handle(FakeHandle("trd", "trade"))
        fake_trader = Mock()
        fake_trader.execute.return_value = {
            "requestId": "inst-test-0001",
            "retcode": 10009,
        }
        with patch("BE.mt5_instances.trader", return_value=fake_trader):
            ok = self.client.post(
                "/api/trading/instances/trd/trade",
                json=self.order(
                    symbol="mt5-trd:EURUSD", login=42, server="Demo-Server"
                ),
                headers=headers,
            )
            self.assertEqual(ok.status_code, 200, ok.text)
            self.assertEqual(fake_trader.execute.call_args[0][0].symbol, "EURUSD")
            other = self.client.post(
                "/api/trading/instances/trd/trade",
                json=self.order(symbol="mt5-dat:EURUSD", requestId="inst-test-0002"),
                headers=headers,
            )
            # A granted data source is mapped (BE.symbol_mapping); the fake
            # instance has no such symbol, so nothing is sent.
            self.assertEqual(other.status_code, 422)
            self.assertEqual(other.json()["detail"]["code"], "mapped_symbol_missing")
        self.assertEqual(fake_trader.execute.call_count, 1)

    def test_default_trade_route_still_refuses_instance_symbols_live(self):
        headers = self.account(live=True)
        mt5_instances.register_handle(FakeHandle("abc", "both"))
        with patch("BE.trading_sessions.live_provider") as live:
            response = self.client.post(
                "/api/trading/trade",
                json=self.order(symbol="mt5-abc:EURUSD"),
                headers=headers,
            )
        self.assertEqual(response.status_code, 409)
        live.return_value.execute.assert_not_called()

    def test_web_gateway_uses_the_only_assigned_instance_without_default_grant(self):
        headers = self.account(live=True, instances=("abc",))
        mt5_instances.register_handle(FakeHandle("abc", "both"))
        bound = Mock()
        bound.snapshot.return_value = {
            "eventType": "TradingSnapshot",
            "account": {"login": 42, "server": "Demo-Server"},
            "positions": [],
            "orders": [],
        }
        bound.execute.return_value = {"retcode": 10009}
        with (
            patch("BE.mt5_instances.trader", return_value=bound),
            patch("BE.trading_sessions.live_provider") as default,
        ):
            response = self.client.get("/api/trading/state", headers=headers)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()["instanceId"], "abc")
            routed = self.client.post(
                "/api/trading/instances/abc/trade",
                json=self.order(
                    symbol="mt5-abc:EURUSD", login=42, server="Demo-Server"
                ),
                headers=headers,
            )
            self.assertEqual(routed.status_code, 200, routed.text)
            self.assertEqual(bound.execute.call_args[0][0].symbol, "EURUSD")
            self.assertEqual(
                self.client.post(
                    "/api/trading/trade", json=self.order(), headers=headers
                ).status_code,
                403,
            )
            default.assert_not_called()
        bound.execute.assert_called_once()

    def test_assigned_gateway_never_falls_back_for_offline_or_data_only_instances(self):
        headers = self.account(live=True, instances=("abc",))
        handle = FakeHandle("abc", "both", connected=False)
        mt5_instances.register_handle(handle)
        with patch("BE.trading_sessions.live_provider") as default:
            self.assertEqual(
                self.client.get("/api/trading/state", headers=headers).status_code, 503
            )
            handle.connected = True
            handle.role = "data"
            self.assertEqual(
                self.client.get("/api/trading/state", headers=headers).status_code, 409
            )
            default.assert_not_called()
        self.assertEqual(handle.calls, [])

    def test_gateway_refuses_ambiguous_assignments_without_guessing_a_terminal(self):
        headers = self.account(live=True, instances=("abc", "def"))
        for target in ("abc", "def"):
            mt5_instances.register_handle(FakeHandle(target, "both"))
        with patch("BE.mt5_instances.trader") as bound:
            response = self.client.get("/api/trading/state", headers=headers)
            self.assertEqual(response.status_code, 409)
            self.assertEqual(response.json()["detail"]["code"], "trade_target_required")
            bound.assert_not_called()

    def test_history_reads_the_assigned_worker_and_revocation_blocks_old_target(self):
        headers = self.account(live=True, instances=("abc",))
        handle = FakeHandle("abc", "both")
        mt5_instances.register_handle(handle)
        with (
            patch("BE.mt5_instances.trader"),
            patch("BE.trading_sessions.live_provider") as default,
        ):
            for path in ("/api/trading/history", "/api/trading/instances/abc/history"):
                response = self.client.get(path, headers=headers)
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json(), [])
            default.assert_not_called()
        self.assertEqual([method for method, _ in handle.calls], ["history", "history"])
        access = user_access.access_for_email("inst@example.test")
        user_access.update_user(access.user_id, trade_instances=())
        with patch("BE.mt5_instances.trader") as bound:
            response = self.client.post(
                "/api/trading/instances/abc/trade", json=self.order(), headers=headers
            )
            self.assertEqual(response.status_code, 403)
            self.assertEqual(
                self.client.get(
                    "/api/trading/instances/abc/history", headers=headers
                ).status_code,
                403,
            )
            bound.assert_not_called()

    def test_remote_mt5_errors_and_constants(self):
        import MetaTrader5

        handle = FakeHandle()
        remote = mt5_instances.RemoteMt5(handle)
        self.assertEqual(remote.ORDER_TYPE_BUY, MetaTrader5.ORDER_TYPE_BUY)
        with self.assertRaises(AttributeError):
            remote.copy_ticks_range
        handle.fail = mt5_instances.remote_error("ipc_timeout", "late")
        with self.assertRaises(HTTPException) as caught:
            remote.account_info()
        self.assertEqual(caught.exception.status_code, 503)
        # order_send failures propagate so LiveTrading records "result unknown".
        with self.assertRaises(mt5_instances.InstanceUnavailable):
            remote.order_send({})
        self.assertEqual(
            sum(1 for call in handle.calls if call[1]["fn"] == "order_send"), 1
        )
        handle.fail = None
        record = mt5_instances.to_records({"retcode": 1, "request": {"volume": 0.1}})
        self.assertEqual(record.request.volume, 0.1)
        self.assertEqual(record._asdict()["retcode"], 1)

    def test_break_even_file_is_per_instance(self):
        path = mt5_instances.InstanceLiveTrading._break_even_storage_path(
            SimpleNamespace(instance_id="abc")
        )
        self.assertEqual(path.name, "breakeven-triggers-abc.json")


if __name__ == "__main__":
    unittest.main()
