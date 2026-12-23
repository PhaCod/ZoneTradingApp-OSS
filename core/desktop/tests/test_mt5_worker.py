"""Worker IPC smoke tests against tests.fake_mt5 (no terminal, no broker, no orders)."""

import os
import time
import unittest
from unittest.mock import patch

from zonetrading_server.mt5 import manager as manager_module
from zonetrading_server.mt5.instances import Mt5Instance
from zonetrading_server.mt5.manager import (
    CONNECTED,
    ERROR,
    WorkerConnection,
    WorkerHandle,
    check_credentials,
)
from zonetrading_server.mt5.worker import (
    MODULE_ENV,
    REMOTE_FUNCTIONS,
    classify_initialize_error,
)
from tests import fake_mt5

FAKE_ENV = {MODULE_ENV: "tests.fake_mt5"}


def fake_connection(instance_id):
    return WorkerConnection(instance_id, env=FAKE_ENV)


def instance(**changes):
    values = dict(
        id="wrk1",
        name="Worker test",
        terminalPath=os.path.abspath(__file__),  # an existing file
        login=1001,
        server="Fake-Demo",
    )
    values.update(changes)
    return Mt5Instance(**values)


class WorkerProcessTests(unittest.TestCase):
    def test_worker_serves_requests_and_shuts_down(self):
        connection = fake_connection("wrk1")
        try:
            hello = connection.call("hello", None, 20)
            self.assertEqual(hello["package"], "fake")
            status = connection.call(
                "initialize",
                {
                    "path": os.path.abspath(__file__),
                    "login": 1001,
                    "password": fake_mt5.GOOD_PASSWORD,
                    "server": "Fake-Demo",
                },
                20,
            )
            self.assertTrue(status["connected"])
            self.assertEqual(status["account"]["login"], 1001)
            self.assertNotIn("password", str(status))
            candles = connection.call(
                "candles",
                {"symbol": "EURUSD", "timeframe": "H1", "label": "1h", "limit": 2},
                20,
            )
            self.assertEqual(len(candles["candles"]), 2)
            self.assertEqual(candles["timeframe"], "1h")
            tick = connection.call("tick", {"symbol": "EURUSD"}, 20)
            self.assertEqual(tick["occurredAt"], tick["timeMsc"])
            account = connection.call("mt5", {"fn": "account_info"}, 20)
            self.assertEqual(account["company"], "Fake Broker")
            self.assertEqual(connection.call("history", {"limit": 100}, 20), [])
            self.assertEqual(
                connection.call("deals", {"fromSec": 1, "toSec": 86_400}, 20), []
            )
            with self.assertRaises(Exception) as reversed_range:
                connection.call("deals", {"fromSec": 10, "toSec": 5}, 20)
            self.assertEqual(reversed_range.exception.code, "invalid_params")
            with self.assertRaises(Exception) as forbidden:
                connection.call("mt5", {"fn": "copy_ticks_range"}, 20)
            self.assertEqual(forbidden.exception.code, "forbidden")
            with self.assertRaises(Exception) as missing:
                connection.call("tick", {"symbol": "NOPE"}, 20)
            self.assertEqual(missing.exception.code, "symbol_not_found")
        finally:
            connection.close()
        self.assertIsNotNone(connection.process.poll())

    def test_wrong_credentials_report_clear_errors(self):
        bad = check_credentials(instance(), "wrong", fake_connection)
        self.assertFalse(bad["ok"])
        self.assertEqual(bad["code"], "auth_failed")
        missing = check_credentials(
            instance(server="Missing-Server"), "x", fake_connection
        )
        self.assertEqual(missing["code"], "server_not_found")
        good = check_credentials(instance(), fake_mt5.GOOD_PASSWORD, fake_connection)
        self.assertTrue(good["ok"], good)
        self.assertEqual(good["status"]["account"]["server"], "Fake-Demo")

    def test_handle_connects_and_never_retries_auth_errors(self):
        handle = WorkerHandle(
            instance(), lambda _item: fake_mt5.GOOD_PASSWORD, fake_connection
        )
        handle.start()
        try:
            deadline = time.monotonic() + 30
            while handle.state.status != CONNECTED and time.monotonic() < deadline:
                time.sleep(0.1)
            self.assertEqual(handle.state.status, CONNECTED)
            self.assertEqual(handle.descriptor()["account"]["login"], 1001)
            self.assertEqual(handle.call("ensure"), True)
        finally:
            handle.stop()
        self.assertEqual(handle.state.status, "stopped")
        bad = WorkerHandle(instance(), lambda _item: "wrong", fake_connection)
        bad.start()
        deadline = time.monotonic() + 30
        while bad.running and time.monotonic() < deadline:
            time.sleep(0.1)
        self.assertEqual(bad.state.status, ERROR)
        self.assertEqual(bad.state.error_code, "auth_failed")
        self.assertEqual(bad.state.restarts, 0)
        bad.stop()

    def test_unresponsive_worker_is_restarted_with_backoff(self):
        attempts = []

        def failing(_instance_id):
            attempts.append(1)
            raise manager_module.remote_error("ipc_failed", "boom")

        with patch.object(manager_module, "BACKOFF_START", 0.05):
            handle = WorkerHandle(instance(), lambda _item: "x", failing)
            handle.start()
            deadline = time.monotonic() + 5
            while len(attempts) < 3 and time.monotonic() < deadline:
                time.sleep(0.05)
            handle.stop()
        self.assertGreaterEqual(len(attempts), 3)
        self.assertEqual(handle.state.status, "stopped")


class WorkerUnitTests(unittest.TestCase):
    def test_allowlist_matches_core(self):
        from BE.mt5_instances import REMOTE_FUNCTIONS as CORE

        self.assertEqual(REMOTE_FUNCTIONS, CORE)

    def test_classify_initialize_errors(self):
        path = os.path.abspath(__file__)
        self.assertEqual(
            classify_initialize_error((-6, "Authorization failed"), path, True)[0],
            "auth_failed",
        )
        self.assertEqual(
            classify_initialize_error((-2, "Server not found"), path, True)[0],
            "server_not_found",
        )
        self.assertEqual(
            classify_initialize_error((-10003, "IPC init"), "Z:/missing.exe", False)[0],
            "terminal_not_found",
        )
        self.assertEqual(
            classify_initialize_error((-10005, "IPC timeout"), path, False)[0],
            "terminal_start_failed",
        )


if __name__ == "__main__":
    unittest.main()
