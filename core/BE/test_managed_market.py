"""Desktop market aliases follow live workers, without implicit trading grants."""

import os
import tempfile
import time
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from BE import app as bridge, mt5_instances, runtime_config, user_access
from BE.managed_market import selected_handle


class MarketHandle:
    def __init__(self, instance_id="abc", connected=True, default=False, role="both"):
        self.id, self.connected, self.default, self.role = (
            instance_id,
            connected,
            default,
            role,
        )
        self.calls = []

    def descriptor(self):
        return {
            "id": self.id,
            "name": "Fake MT5",
            "role": self.role,
            "connected": self.connected,
            "defaultData": self.default,
            "account": {"login": 123, "server": "Fake-Demo"},
        }

    def call(self, method, params=None, timeout=None):
        self.calls.append((method, params))
        if method == "resolve":
            return params["symbol"]
        if method == "symbols":
            return [{"name": "XAUUSD", "visible": True, "point": 0.01}]
        if method == "tick_candles":
            bucket = params["start_ms"] // 1000
            return [
                {
                    "time": bucket,
                    "open": 1.0,
                    "high": 2.0,
                    "low": 0.5,
                    "close": 1.5,
                    "volume": 4,
                }
            ]
        if method == "market_read":
            fn = params["fn"]
            if fn == "symbols_get":
                return [{"name": "XAUUSD", "visible": True, "point": 0.01}]
            if fn == "terminal_info":
                return {"name": "Worker MT5", "path": "C:/MT5", "connected": True}
            if fn == "symbol_info_tick":
                return {
                    "bid": 100.0,
                    "ask": 101.0,
                    "last": 100.0,
                    "time": int(time.time()),
                    "time_msc": int(time.time() * 1000),
                }
            if fn == "copy_rates_from_pos":
                return [
                    {
                        "time": 1700000000,
                        "open": 1.0,
                        "high": 2.0,
                        "low": 0.5,
                        "close": 1.5,
                        "tick_volume": 5,
                    }
                ]
            if fn == "last_error":
                return [1, "OK"]
        raise AssertionError((method, params))


class ManagedMarketTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.env = patch.dict(
            os.environ,
            {
                "ZONETRADING_DESKTOP_MT5": "1",
                "ZONETRADING_DEFAULT_MT5_ENABLED": "false",
                "ZONETRADING_GUEST_ACCESS": "true",
                "ZONETRADING_GUEST_DATA_SOURCE": "default",
                "OPENCHARTS_USERS_DB": os.path.join(
                    self.directory.name, "users.sqlite3"
                ),
            },
        )
        self.env.start()
        runtime_config.reset_access_policy_cache()
        user_access.invalidate_cache()
        self.prior = mt5_instances.handles()
        for handle in self.prior:
            mt5_instances.unregister_handle(handle.id)
        self.client = TestClient(bridge.app)

    def tearDown(self):
        self.client.close()
        for handle in mt5_instances.handles():
            mt5_instances.unregister_handle(handle.id)
        for handle in self.prior:
            mt5_instances.register_handle(handle)
        self.env.stop()
        runtime_config.reset_access_policy_cache()
        user_access.invalidate_cache()
        self.directory.cleanup()

    def test_connected_worker_serves_legacy_and_neutral_market_routes(self):
        handle = MarketHandle()
        mt5_instances.register_handle(handle)
        with patch.object(
            bridge._native_mt5.raw,
            "initialize",
            side_effect=AssertionError("native default must not initialize"),
        ):
            for url in (
                "/api/mt5/health",
                "/api/mt5/symbols",
                "/api/market/health",
                "/api/market/symbols?source=mt5",
                "/api/mt5/tick/XAUUSD",
                "/api/mt5/candles/XAUUSD?limit=1",
            ):
                response = self.client.get(url)
                self.assertEqual(response.status_code, 200, (url, response.text))
            sources = self.client.get("/api/market/sources").json()
            self.assertEqual(
                next(item for item in sources if item["id"] == "mt5")["status"],
                "available",
            )
            instances = self.client.get("/api/trading/instances").json()["instances"]
            self.assertEqual([item["id"] for item in instances], [handle.id])
            self.assertFalse(instances[0]["tradeAllowed"])
            self.assertTrue(instances[0]["dataAllowed"])

    def test_second_candles_are_aggregated_by_the_worker(self):
        handle = MarketHandle()
        mt5_instances.register_handle(handle)
        response = self.client.get("/api/mt5/candles/XAUUSD?timeframe=30s&limit=5")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(response.json())
        methods = [method for method, _ in handle.calls]
        self.assertIn("tick_candles", methods)
        reads = [params["fn"] for method, params in handle.calls if method == "market_read"]
        self.assertNotIn("copy_ticks_range", reads)

    def test_connect_remove_and_default_selection_apply_without_restart(self):
        self.assertEqual(self.client.get("/api/mt5/health").status_code, 503)
        handle = MarketHandle(connected=False)
        mt5_instances.register_handle(handle)
        self.assertIsNone(selected_handle())
        handle.connected = True
        mt5_instances.notify_status_changed()
        self.assertEqual(self.client.get("/api/mt5/health").status_code, 200)
        second = MarketHandle("other")
        mt5_instances.register_handle(second)
        self.assertIsNone(selected_handle())  # no arbitrary choice among two
        self.assertEqual(self.client.get("/api/mt5/health").status_code, 503)
        second.default = True
        self.assertIs(selected_handle(), second)
        second.connected = False
        self.assertIsNone(selected_handle())  # explicit default does not fall back
        mt5_instances.unregister_handle(second.id)
        self.assertIs(selected_handle(), handle)
        mt5_instances.unregister_handle(handle.id)
        self.assertEqual(self.client.get("/api/mt5/health").status_code, 503)

    def test_other_named_grant_cannot_read_alias_or_acquire_trade_permission(self):
        mt5_instances.register_handle(MarketHandle())
        user_access.create_user(
            "reader@example.test",
            "long-password-123",
            data_source="other",
            data_sources=["other"],
            trade_instances=[],
        )
        token = self.client.post(
            "/api/auth/login",
            json={"email": "reader@example.test", "password": "long-password-123"},
        ).json()["accessToken"]
        headers = {"Authorization": "Bearer " + token}
        self.assertEqual(
            self.client.get("/api/mt5/symbols", headers=headers).status_code, 403
        )
        self.assertEqual(
            self.client.get(
                "/api/trading/instances/abc/state", headers=headers
            ).status_code,
            403,
        )
        with self.client.websocket_connect("/ws/market", headers=headers) as socket:
            socket.send_json({"chartSymbols": ["XAUUSD"]})
            # Test the same policy without waiting for a market heartbeat.
            from BE.access_control import _filter_subscription, principal_for
            import json

            self.assertEqual(
                json.loads(
                    _filter_subscription(
                        '{"chartSymbols":["XAUUSD"]}',
                        principal_for(headers["Authorization"]),
                    )
                )["chartSymbols"],
                [],
            )

    def test_data_only_selection_never_uses_trade_only_terminal(self):
        mt5_instances.register_handle(MarketHandle(role="trade"))
        self.assertIsNone(selected_handle())


if __name__ == "__main__":
    unittest.main()
