"""Live account discovery enriches blank config without reconnecting a worker."""

import tempfile
import time
import unittest
import json
import os
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from unittest.mock import Mock, patch

from zonetrading_server.mt5.instances import Mt5Instance
from zonetrading_server.mt5.manager import WorkerManager
from zonetrading_server.mt5.service import Mt5Service
from zonetrading_server.mt5.secret_store import SecretStore
from zonetrading_server.mt5.worker import WorkerService, WorkerError
from tests import fake_mt5


class ManagedIdentityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.manager = WorkerManager(lambda _: None, register_with_core=False)
        self.service = Mt5Service(
            root / "config.json",
            root,
            manager=self.manager,
            secrets=SecretStore(root, use_dpapi=False),
        )
        self.addCleanup(self.service.shutdown)

    def test_null_login_remains_declared_then_is_persisted_from_connected_status(self):
        instance = Mt5Instance(
            id="blank",
            name="MT5",
            terminalPath="C:/Fake/terminal64.exe",
            login=None,
            server="",
            role="both",
        )
        self.service.save(instance, None)
        handle = self.manager.get(instance.id)
        self.assertIsNone(handle.instance.login)
        with patch.object(handle.windows, "start"), patch.object(
            handle, "stop"
        ) as stop:
            handle._apply_status(
                {"connected": True, "account": {"login": 123, "server": "Fake-Demo"}}
            )
            deadline = time.monotonic() + 2
            while (
                self.service.instances()[0].login is None
                and time.monotonic() < deadline
            ):
                time.sleep(0.01)
            stored = self.service.instances()[0]
            self.assertEqual((stored.login, stored.server), (123, "Fake-Demo"))
            self.assertIs(self.manager.get(instance.id), handle)
            self.assertTrue(handle.state.connected)
            stop.assert_not_called()

    def test_default_and_metadata_update_keeps_existing_worker(self):
        first = self.service.save(
            Mt5Instance(
                id="first",
                name="A",
                terminalPath="C:/Fake/A/terminal64.exe",
                role="both",
                defaultData=True,
            ),
            None,
        )
        self.service.save(
            Mt5Instance(
                id="second",
                name="B",
                terminalPath="C:/Fake/B/terminal64.exe",
                role="both",
            ),
            None,
        )
        handles = self.manager.handles()
        with patch.object(handles[0], "stop") as stop_a, patch.object(
            handles[1], "stop"
        ) as stop_b:
            self.service.save(
                replace(
                    self.service.instances()[1], name="B changed", defaultData=True
                ),
                None,
            )
            self.assertIs(self.manager.get(first.id), handles[0])
            self.assertEqual(
                [item.id for item in self.service.instances() if item.defaultData],
                ["second"],
            )
            stop_a.assert_not_called()
            stop_b.assert_not_called()

    def test_market_rpc_is_read_only_and_returns_worker_data(self):
        runtime = WorkerService(fake_mt5, "fake")
        self.addCleanup(runtime.shutdown)
        runtime.initialize("C:/Fake/terminal64.exe")
        self.assertTrue(runtime.market_read("symbols_get"))
        with self.assertRaises(WorkerError):
            runtime.market_read("order_send", args=[{}])
        with patch.object(runtime.mt5, "copy_rates_range", return_value=[]) as rates:
            runtime.market_read("copy_rates_range", args=["XAUUSD", 1, 1000, 2000])
            self.assertEqual(rates.call_args.args[2].timestamp(), 1000)
            self.assertEqual(rates.call_args.args[3].timestamp(), 2000)

    def test_background_identity_and_settings_writes_preserve_other_config_keys(self):
        from zonetrading_server.settings import load_settings

        settings = load_settings(self.temp.name)
        self.service.save(
            Mt5Instance(id="safe", name="MT5", terminalPath="C:/Fake/terminal64.exe"),
            None,
        )

        def write(number):
            settings.update({f"custom{number}": number})
            self.service.store.save(self.service.instances())

        with ThreadPoolExecutor(max_workers=6) as pool:
            list(pool.map(write, range(24)))
        stored = json.loads(settings.config_path.read_text("utf-8"))
        self.assertTrue(all(stored[f"custom{i}"] == i for i in range(24)))
        self.assertEqual(stored["mt5Instances"][0]["id"], "safe")

    def test_real_ipc_worker_serves_market_alias_after_blank_login_connects(self):
        from fastapi.testclient import TestClient
        from BE import app as bridge, mt5_instances, runtime_config, user_access
        from tests.test_mt5_worker import fake_connection

        root = Path(self.temp.name)
        env = {
            "ZONETRADING_DESKTOP_MT5": "1",
            "ZONETRADING_DEFAULT_MT5_ENABLED": "false",
            "ZONETRADING_GUEST_ACCESS": "true",
            "ZONETRADING_GUEST_DATA_SOURCE": "default",
            "OPENCHARTS_USERS_DB": str(root / "users.sqlite3"),
        }
        manager = WorkerManager(lambda _: None, fake_connection)
        service = Mt5Service(
            root / "ipc.json",
            root,
            manager=manager,
            secrets=SecretStore(root, use_dpapi=False),
        )
        self.addCleanup(service.shutdown)
        self.addCleanup(lambda: mt5_instances.unregister_handle("ipc"))
        service.save(
            Mt5Instance(
                id="ipc",
                name="IPC fake",
                terminalPath="C:/Fake/terminal64.exe",
                role="both",
            ),
            None,
        )
        with patch.dict(os.environ, env), patch.object(
            bridge, "DEFAULT_SYMBOL", "EURUSD"
        ):
            runtime_config.reset_access_policy_cache()
            user_access.invalidate_cache()
            service.start("ipc")
            deadline = time.monotonic() + 5
            while (
                not manager.get("ipc").state.connected and time.monotonic() < deadline
            ):
                time.sleep(0.01)
            self.assertTrue(manager.get("ipc").state.connected)
            client = TestClient(bridge.app)
            try:
                for url in (
                    "/api/mt5/health",
                    "/api/mt5/symbols",
                    "/api/market/health",
                    "/api/mt5/candles/EURUSD?limit=3",
                ):
                    response = client.get(url)
                    self.assertEqual(response.status_code, 200, (url, response.text))
            finally:
                client.close()
            self.assertEqual(service.instances()[0].login, 1001)
        runtime_config.reset_access_policy_cache()
        user_access.invalidate_cache()


if __name__ == "__main__":
    unittest.main()
