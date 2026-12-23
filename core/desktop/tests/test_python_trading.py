"""Allow Python trading: [Experts] settings, restart, Algo Trading and journal."""

import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from zonetrading_server.mt5 import (
    algo_trading,
    bridge_launch,
    service as service_module,
)
from zonetrading_server.mt5.instances import Mt5Instance
from zonetrading_server.mt5.python_journal import PythonTradingJournal
from zonetrading_server.mt5.secret_store import SecretStore
from zonetrading_server.mt5.service import Mt5Service

COMMON = (
    "[Common]\r\nLogin=1\r\n[Experts]\r\nAllowDllImport=0\r\nEnabled=1\r\n"
    "Account=1\r\nProfile=1\r\nChart=0\r\nApi=1\r\n"
)


class FakeHandle:
    def __init__(self, instance, connected=True, algo=False):
        self.instance = instance
        self.id = instance.id
        self.running = True
        self.state = SimpleNamespace(connected=connected, trade_allowed=algo)
        self.calls = []

    def stop(self):
        self.calls.append("stop")
        self.running = False

    def start(self, password=None):
        self.calls.append("start")
        self.running = True


class FakeManager:
    def __init__(self):
        self.handles = {}

    def sync(self, _instances):
        return None

    def subscribe(self, _listener):
        return None

    def get(self, instance_id):
        return self.handles.get(instance_id)

    def stop_all(self):
        return None


class PythonTradingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        install = root / "MT5"
        (install / "Config").mkdir(parents=True)
        self.ini = install / "Config" / "common.ini"
        self.ini.write_bytes(COMMON.encode("utf-16"))
        self.manager = FakeManager()
        self.service = Mt5Service(
            root / "config.json",
            root,
            manager=self.manager,
            secrets=SecretStore(root, use_dpapi=False),
        )
        self.instance = Mt5Instance(
            id="abc",
            name="Demo",
            terminalPath=str(install / "terminal64.exe"),
            portable=True,
        )
        self.handle = FakeHandle(self.instance)
        self.manager.handles["abc"] = self.handle
        patcher = patch.object(Mt5Service, "instances", lambda _self: [self.instance])
        patcher.start()
        self.addCleanup(patcher.stop)

    def experts(self):
        return algo_trading.read_experts(self.instance.terminalPath, True)

    def test_allow_restarts_saves_settings_and_switches_algo_on(self):
        toggled = {"ok": True, "state": True, "method": "command"}
        with patch.object(service_module, "exact_pids", return_value={7}), patch.object(
            service_module.os, "name", "nt"
        ), patch.object(
            bridge_launch, "close_terminal", return_value=True
        ) as close, patch.object(
            Mt5Service, "toggle_algo", return_value=toggled
        ) as toggle:
            result = self.service.python_trading("abc", True)
        close.assert_called_once()
        toggle.assert_called_once_with("abc", True)
        self.assertEqual(self.handle.calls, ["stop", "start"])
        values = self.experts()
        self.assertEqual(
            (
                values["enabled"],
                values["allowlivetrading"],
                values["api"],
                values["account"],
            ),
            ("1", "1", "0", "0"),
        )
        self.assertEqual(values["allowdllimport"], "0")  # untouched
        self.assertTrue(result["allowed"])
        self.assertTrue(result["algo"])
        self.assertEqual(self.service.python_trading_state("abc"), True)
        # A backup of the original settings is kept.
        self.assertEqual(len(list(self.ini.parent.glob("common.ini.zonetrading-*"))), 1)
        actions = [entry["action"] for entry in self.service.python_journal("abc")]
        self.assertEqual(
            actions[::-1],
            [
                "request_on",
                "terminal_closed",
                "config_saved",
                "terminal_started",
                "algo_command",
            ],
        )

    def test_settings_already_allowed_do_not_restart(self):
        self.ini.write_bytes(
            COMMON.replace("Api=1", "Api=0")
            .replace("Account=1", "Account=0\r\nAllowLiveTrading=1")
            .encode("utf-16")
        )
        with patch.object(bridge_launch, "close_terminal") as close, patch.object(
            Mt5Service,
            "toggle_algo",
            return_value={"ok": True, "state": True, "method": None},
        ):
            result = self.service.python_trading("abc", True)
        close.assert_not_called()
        self.assertEqual(self.handle.calls, [])
        self.assertFalse(result["restarted"])

    def test_terminal_that_does_not_close_keeps_its_settings(self):
        with patch.object(service_module, "exact_pids", return_value={7}), patch.object(
            service_module.os, "name", "nt"
        ), patch.object(bridge_launch, "close_terminal", return_value=False):
            with self.assertRaises(algo_trading.AlgoTradingError) as caught:
                self.service.python_trading("abc", True)
        self.assertEqual(caught.exception.key, "mt5.python.close_failed")
        self.assertEqual(self.experts()["api"], "1")
        entry = self.service.python_journal("abc")[0]
        self.assertEqual((entry["action"], entry["ok"]), ("terminal_closed", False))

    def test_block_sets_only_the_api_option(self):
        self.handle.running = False
        with patch.object(service_module, "exact_pids", return_value=set()):
            self.service.python_trading("abc", False)
        values = self.experts()
        self.assertEqual((values["api"], values["enabled"]), ("1", "1"))
        self.assertEqual(self.service.python_trading_state("abc"), False)


class JournalTests(unittest.TestCase):
    def test_observed_algo_changes_and_trim(self):
        with tempfile.TemporaryDirectory() as folder:
            journal = PythonTradingJournal(Path(folder), limit=3)
            journal.observe_algo("a", "A", True, True)
            journal.observe_algo("a", "A", True, True)
            journal.observe_algo("a", "A", True, False)
            journal.observe_algo("a", "A", False, None)
            journal.observe_algo("a", "A", True, True)  # reconnect: no change seen
            self.assertEqual([e["action"] for e in journal.entries("a")], ["algo_off"])
            for index in range(10):
                journal.add("b", "B", f"step{index}")
            self.assertLessEqual(len(journal._lines()), 6)
            self.assertEqual(journal.entries("b", 1)[0]["action"], "step9")
            self.assertEqual(journal.entries("missing"), [])


if __name__ == "__main__":
    unittest.main()
