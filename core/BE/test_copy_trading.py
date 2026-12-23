"""Retirement migration for legacy copy groups; direct order history is preserved."""

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from BE import mt5_instances, runtime_config, user_access, user_sync
from BE.copy_trading import store
from BE.copy_trading.execution import LegResult, leg_from_call
from BE.copy_trading.fake_broker import CONSTANTS, FakeBroker
from BE.copy_trading.router import build_router
from BE.market_data.registry import MarketDataRegistry
from BE.test_access_control import PASSWORD, build_app
from BE.test_mt5_instances import DefaultMt5


class DirectOrderExecutionTests(unittest.TestCase):
    def test_unexpected_result_logs_traceback_and_remains_unknown(self):
        def fail():
            raise AttributeError("missing result field")

        with self.assertLogs("MT5_Bridge", level="ERROR") as captured:
            result = leg_from_call(
                LegResult(
                    instanceId="ft",
                    status="pending",
                    requestId="direct-order.ft",
                ),
                fail,
            )

        self.assertEqual(result.status, "unknown")
        self.assertEqual(result.code, "result_unknown")
        self.assertEqual(result.message, "AttributeError")
        self.assertIn("Traceback", "\n".join(captured.output))
        self.assertIn(
            "AttributeError: missing result field", "\n".join(captured.output)
        )


class CopyTradingRetirementTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.previous_database = os.environ.get("OPENCHARTS_USERS_DB")
        os.environ["OPENCHARTS_USERS_DB"] = str(
            Path(self.temp_dir.name) / "users.sqlite3"
        )

    def tearDown(self):
        if self.previous_database is None:
            os.environ.pop("OPENCHARTS_USERS_DB", None)
        else:
            os.environ["OPENCHARTS_USERS_DB"] = self.previous_database
        self.temp_dir.cleanup()

    def _create_legacy_tables(self):
        connection = user_sync._connect()
        connection.executescript("""
            CREATE TABLE copy_groups (id TEXT PRIMARY KEY);
            CREATE TABLE copy_links (id TEXT PRIMARY KEY);
            CREATE TABLE copy_events (id INTEGER PRIMARY KEY);
            CREATE TABLE copy_follower_state (id TEXT PRIMARY KEY);
            CREATE TABLE copy_orders (
                group_id TEXT NOT NULL,
                request_id TEXT NOT NULL,
                owner_id TEXT NOT NULL,
                fingerprint TEXT NOT NULL,
                payload TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            """)
        direct_record = {
            "requestId": "direct-123456",
            "mode": "paper",
            "symbol": "mt5-demo:XAUUSD",
            "legs": [],
        }
        connection.executemany(
            """
            INSERT INTO copy_orders
                (group_id, request_id, owner_id, fingerprint, payload, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    "direct-owner",
                    "direct-123456",
                    "user-1",
                    "fingerprint-1",
                    json.dumps(direct_record),
                    "2026-01-01T00:00:00Z",
                ),
                (
                    "group-123456",
                    "group-order",
                    "user-1",
                    "fingerprint-2",
                    "{}",
                    "2026-01-01T00:00:00Z",
                ),
            ],
        )
        connection.commit()
        connection.close()

    def test_migrates_direct_orders_and_drops_only_legacy_copy_tables(self):
        self._create_legacy_tables()

        with store.connection() as connection:
            row = connection.execute("""
                SELECT owner_id, request_id, fingerprint, payload, created_at
                FROM direct_orders
                """).fetchone()
            remaining = {
                item["name"]
                for item in connection.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                )
            }

        self.assertEqual(row["owner_id"], "user-1")
        self.assertEqual(row["request_id"], "direct-123456")
        self.assertEqual(row["fingerprint"], "fingerprint-1")
        self.assertEqual(json.loads(row["payload"])["symbol"], "mt5-demo:XAUUSD")
        self.assertEqual(row["created_at"], "2026-01-01T00:00:00Z")
        self.assertFalse(
            {
                "copy_groups",
                "copy_links",
                "copy_events",
                "copy_follower_state",
                "copy_orders",
            }
            & remaining
        )

        with store.connection() as connection:
            self.assertEqual(
                connection.execute("SELECT COUNT(*) FROM direct_orders").fetchone()[0],
                1,
            )

    def test_unrecognized_order_schema_is_not_dropped(self):
        connection = user_sync._connect()
        connection.execute("CREATE TABLE copy_orders (unexpected TEXT)")
        connection.commit()
        connection.close()

        with self.assertRaisesRegex(RuntimeError, "schema is not recognized"):
            store.initialize()

        connection = user_sync._connect()
        self.assertIsNotNone(
            connection.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='copy_orders'"
            ).fetchone()
        )
        connection.close()

    def test_router_exposes_direct_orders_without_copy_group_routes(self):
        router = build_router(
            live_allowed=lambda _authorization: False,
            current_mode=lambda _owner_id, _allowed: "paper",
            paper_trade=lambda *_args: {},
            market_provider=lambda: None,
        )
        paths = {route.path for route in router.routes}

        self.assertIn("/copy/orders", paths)
        self.assertIn("/copy/routes", paths)
        self.assertFalse(any(path.startswith("/copy/groups") for path in paths))


class CopyCase(unittest.TestCase):
    """Shared fake-broker fixture for direct-trading and mapping tests."""

    instance_ids = ("ma", "fa", "fb")

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        env = patch.dict(
            os.environ,
            {
                "OPENCHARTS_USERS_DB": str(Path(self.directory.name) / "users.sqlite3"),
                "ZONETRADING_BREAKEVEN_FILE": str(
                    Path(self.directory.name) / "be.json"
                ),
            },
        )
        env.start()
        self.addCleanup(env.stop)
        runtime_config.reset_access_policy_cache()
        user_access.invalidate_cache()
        constants = patch("BE.mt5_instances._constants", return_value=CONSTANTS)
        constants.start()
        self.addCleanup(constants.stop)
        self.registry = MarketDataRegistry()
        self.registry.register(DefaultMt5())
        active = patch("BE.market_data.registry._active", self.registry)
        active.start()
        self.addCleanup(active.stop)
        mt5_instances.attach_registry(self.registry)
        self.addCleanup(mt5_instances.attach_registry, None)
        self.brokers = {}
        for index, instance_id in enumerate(self.instance_ids):
            broker = FakeBroker(instance_id, login=1000 + index)
            self.brokers[instance_id] = broker
            mt5_instances.register_handle(broker)
            self.addCleanup(mt5_instances.unregister_handle, instance_id)
        self.client = TestClient(build_app(self.registry))
        self.addCleanup(self.client.close)

    def user(self, email="owner@example.test", live=True, instances=None):
        access = user_access.create_user(
            email,
            PASSWORD,
            trade_instances=list(self.instance_ids if instances is None else instances),
            live_trading=live,
        )
        response = self.client.post(
            "/api/auth/login", json={"email": email, "password": PASSWORD}
        )
        headers = {"Authorization": "Bearer " + response.json()["accessToken"]}
        if live:
            self.assertEqual(
                self.client.put(
                    "/api/trading/session", json={"mode": "live"}, headers=headers
                ).status_code,
                200,
            )
        return access, headers


class DirectOrderSafetyTests(CopyCase):
    def test_direct_order_rejects_mismatched_expected_mode(self):
        _, headers = self.user(live=True)
        response = self.client.post(
            "/api/trading/copy/orders",
            json={
                "requestId": "req-mode-mismatch-1",
                "symbol": "mt5-ma:EURUSD",
                "side": "BUY",
                "kind": "MARKET",
                "quantity": 0.1,
                "expectedMode": "paper",
                "targets": [{"instanceId": "ma", "tradeSymbol": "EURUSD"}],
            },
            headers=headers,
        )
        self.assertEqual(response.status_code, 409)
        detail = response.json()["detail"]
        self.assertEqual(detail["code"], "trading_mode_changed")
        self.assertEqual(detail["expectedMode"], "paper")
        self.assertEqual(detail["currentMode"], "live")
        self.assertEqual(self.brokers["ma"].positions, {})
        self.assertEqual(self.brokers["ma"].orders, {})


if __name__ == "__main__":
    unittest.main()
