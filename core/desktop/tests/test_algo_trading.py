"""Algo Trading toggle (mocked window messages) and the startup config edit."""

import tempfile
import unittest
from datetime import datetime
from pathlib import Path

from zonetrading_server.mt5 import algo_trading
from zonetrading_server.mt5.algo_trading import (
    ALGO_TRADING_COMMAND,
    WM_COMMAND,
    WM_KEYDOWN,
    AlgoTradingError,
)

PATH = "C:/MT5/ic/terminal64.exe"


class FakeTerminal:
    """One terminal process; the posted command flips its state when it works."""

    def __init__(self, state=False, responds_to=("command",), pids=(42,)):
        self.state = state
        self.responds_to = responds_to
        self.pids = set(pids)
        self.posts = []

    def windows(self, path):
        assert path == PATH
        rows = [(100 + pid, pid, True, False) for pid in self.pids]
        rows.append((900, next(iter(self.pids), 0), True, True))  # owned dialog
        return rows if self.pids else []

    def post(self, hwnd, message, wparam, lparam):
        self.posts.append((hwnd, message, wparam))
        if message == WM_COMMAND and wparam == ALGO_TRADING_COMMAND:
            if "command" in self.responds_to:
                self.state = not self.state
        if message == WM_KEYDOWN and wparam == algo_trading.VK_E:
            if "hotkey" in self.responds_to:
                self.state = not self.state
        return True

    def toggle(self, want, **extra):
        return algo_trading.toggle(
            PATH,
            want,
            lambda: self.state,
            lister=self.windows,
            poster=self.post,
            pid_check=lambda path: set(self.pids),
            has_caption=lambda hwnd: hwnd < 900,
            sleep=lambda seconds: None,
            **extra,
        )


class ToggleTests(unittest.TestCase):
    def test_command_toggles_only_the_matched_main_window(self):
        terminal = FakeTerminal(state=False)
        result = terminal.toggle(True)
        self.assertTrue(result["ok"])
        self.assertEqual(result["method"], "command")
        self.assertTrue(terminal.state)
        self.assertEqual({hwnd for hwnd, _, _ in terminal.posts}, {142})

    def test_already_in_state_posts_nothing(self):
        terminal = FakeTerminal(state=True)
        self.assertFalse(terminal.toggle(True)["changed"])
        self.assertEqual(terminal.posts, [])

    def test_falls_back_to_hotkey_then_reports_failure(self):
        terminal = FakeTerminal(state=False, responds_to=("hotkey",))
        result = terminal.toggle(True)
        self.assertTrue(result["ok"])
        self.assertEqual(result["method"], "hotkey")
        stuck = FakeTerminal(state=False, responds_to=())
        result = stuck.toggle(True)
        self.assertFalse(result["ok"])
        self.assertEqual(
            [a["method"] for a in result["attempts"]], ["command", "hotkey"]
        )
        self.assertFalse(stuck.state)

    def test_refuses_ambiguous_missing_or_unknown_state(self):
        with self.assertRaises(AlgoTradingError) as error:
            FakeTerminal(pids=(1, 2)).toggle(True)
        self.assertEqual(error.exception.key, "mt5.algo.ambiguous")
        with self.assertRaises(AlgoTradingError) as error:
            FakeTerminal(pids=()).toggle(True)
        self.assertEqual(error.exception.key, "mt5.algo.not_running")
        terminal = FakeTerminal()
        with self.assertRaises(AlgoTradingError) as error:
            algo_trading.toggle(
                PATH, True, lambda: None, lister=terminal.windows, poster=terminal.post
            )
        self.assertEqual(error.exception.key, "mt5.algo.not_connected")
        self.assertEqual(terminal.posts, [])

    def test_process_change_before_posting_is_refused(self):
        terminal = FakeTerminal()
        with self.assertRaises(AlgoTradingError):
            algo_trading.toggle(
                PATH,
                True,
                lambda: terminal.state,
                lister=terminal.windows,
                poster=terminal.post,
                pid_check=lambda path: {7},
                has_caption=lambda hwnd: True,
                sleep=lambda seconds: None,
            )
        self.assertEqual(terminal.posts, [])


class StartupConfigTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def test_set_experts_updates_or_adds_keys(self):
        text = "[Common]\r\nLogin=1\r\n[Experts]\r\nEnabled=0\r\nAllowDllImport=0\r\n"
        updated = algo_trading.set_experts(text, True)
        self.assertIn("Enabled=1", updated)
        self.assertIn("AllowLiveTrading=1", updated)
        self.assertIn("AllowDllImport=0", updated)
        self.assertIn("\r\n", updated)
        self.assertIn(
            "[Experts]\nEnabled=0\nAllowLiveTrading=0",
            algo_trading.set_experts("", False).replace("\r\n", "\n"),
        )

    def test_portable_config_is_backed_up_and_keeps_utf16(self):
        install = self.root / "mt5"
        (install / "Config").mkdir(parents=True)
        ini = install / "Config" / "common.ini"
        ini.write_bytes("[Experts]\r\nEnabled=0\r\n".encode("utf-16"))
        result = algo_trading.set_startup(
            str(install / "terminal64.exe"),
            True,
            True,
            now=lambda: datetime(2026, 12, 5, 10, 0, 0),
        )
        self.assertTrue(ini.read_bytes().startswith(b"\xff\xfe"))
        self.assertIn("Enabled=1", ini.read_bytes().decode("utf-16"))
        backup = Path(result["backup"])
        self.assertEqual(backup.name, "common.ini.zonetrading-20261205-100000.bak")
        self.assertIn("Enabled=0", backup.read_bytes().decode("utf-16"))
        self.assertTrue(
            algo_trading.read_startup(str(install / "terminal64.exe"), True)
        )

    def test_data_folder_is_matched_by_origin_only(self):
        data_root = self.root / "Terminal"
        install = self.root / "Programs" / "IC"
        install.mkdir(parents=True)
        mine = data_root / ("A" * 32)
        other = data_root / ("B" * 32)
        for folder, origin in ((mine, install), (other, self.root / "Other")):
            (folder / "config").mkdir(parents=True)
            (folder / "origin.txt").write_bytes(str(origin).encode("utf-16"))
            (folder / "config" / "common.ini").write_text("[Experts]\nEnabled=0\n")
        result = algo_trading.set_startup(
            str(install / "terminal64.exe"), False, True, data_root=data_root
        )
        self.assertEqual(Path(result["path"]).parent.parent, mine)
        self.assertIn("Enabled=1", (mine / "config" / "common.ini").read_text())
        self.assertIn("Enabled=0", (other / "config" / "common.ini").read_text())
        with self.assertRaises(AlgoTradingError):
            algo_trading.common_ini_path(
                str(self.root / "None" / "terminal64.exe"), False, data_root
            )


if __name__ == "__main__":
    unittest.main()
