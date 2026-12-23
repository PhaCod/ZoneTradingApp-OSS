"""Account dialog: "Find broker with MT5" and "Refresh servers" (mocked terminal)."""

import tempfile
import tkinter as tk
import unittest
from pathlib import Path
from unittest import mock

from zonetrading_server.i18n import STRINGS, Translator
from zonetrading_server.mt5 import brokers
from zonetrading_server.mt5.instances import Mt5Instance


def touch(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x")
    return path


class FakeService:
    def __init__(self, data_dir: Path) -> None:
        self.data_dir = data_dir

    def instances(self):
        return []


class FakeContext:
    def __init__(self, data_dir: Path) -> None:
        self.translate = Translator("en")
        self.mt5 = FakeService(data_dir)

    def on_ui(self, callback):
        callback()

    def run_async(self, action):
        action()


class BrokerSearchTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root_dir = Path(self.directory.name).resolve()
        self.data = self.root_dir / "Roaming" / "MetaQuotes" / "Terminal" / ("A" * 32)
        (self.data / "Bases" / "FTMO-Demo").mkdir(parents=True)
        self.terminal = touch(
            self.root_dir / "Program Files" / "MT5" / "terminal64.exe"
        )
        self.env = {
            "APPDATA": str(self.root_dir / "Roaming"),
            "ProgramFiles": str(self.root_dir / "Program Files"),
        }
        real = brokers.load_catalog
        self.patch = mock.patch.object(
            brokers,
            "load_catalog",
            lambda data_dir, instances=(): real(data_dir, instances, self.env),
        )
        self.patch.start()
        try:
            self.tk = tk.Tk()
        except tk.TclError as error:  # pragma: no cover - no display
            self.patch.stop()
            self.skipTest(f"Tk unavailable: {error}")
        self.tk.withdraw()

    def tearDown(self):
        self.patch.stop()
        self.tk.destroy()
        self.directory.cleanup()

    def dialog(self, path=""):
        from zonetrading_server.ui.tabs.mt5_dialogs import InstanceDialog

        instance = Mt5Instance(id="a1", name="A", terminalPath=path, portable=True)
        return InstanceDialog(self.tk, FakeContext(self.root_dir / "zt"), instance)

    def test_refresh_picks_up_servers_the_terminal_just_downloaded(self):
        dialog = self.dialog(str(self.terminal))
        self.assertEqual(dialog.catalog.local_servers(), ["FTMO-Demo"])
        (self.data / "Bases" / "Exness-MT5Real20").mkdir()
        dialog.server.set("Exness-MT5Real20")
        dialog._refresh_servers()
        self.assertEqual(
            dialog.catalog.local_servers(), ["Exness-MT5Real20", "FTMO-Demo"]
        )
        self.assertIn("2", dialog.feedback.cget("text"))
        self.assertEqual(dialog.broker.get(), "Exness")
        self.assertTrue(
            any("Exness-MT5Real20" in value for value in dialog.server_box["values"])
        )
        dialog.destroy()

    def test_hidden_start_checkbox_roundtrips_in_account_dialog(self):
        dialog = self.dialog(str(self.terminal))
        self.assertFalse(dialog.start_hidden.get())
        dialog.start_hidden.set(True)
        collected, password = dialog._collect()
        self.assertTrue(collected.startHidden)
        self.assertTrue(collected.portable)
        self.assertIsNone(password)
        dialog.destroy()

    def test_find_with_mt5_starts_the_terminal_portable_and_explains(self):
        dialog = self.dialog(str(self.terminal))
        with mock.patch(
            "zonetrading_server.mt5.installer.start_terminal"
        ) as start, mock.patch(
            "zonetrading_server.ui.tabs.mt5_dialogs.messagebox"
        ) as box:
            dialog._find_broker_with_mt5()
        start.assert_called_once_with(self.terminal, True)
        box.showinfo.assert_called_once()
        self.assertIn("Refresh servers", box.showinfo.call_args.args[1])
        dialog.destroy()

    def test_find_with_mt5_asks_for_a_terminal_when_none_is_set(self):
        dialog = self.dialog("")
        with mock.patch(
            "zonetrading_server.ui.tabs.mt5_dialogs.filedialog.askopenfilename",
            return_value="",
        ), mock.patch("zonetrading_server.mt5.installer.start_terminal") as start:
            dialog._find_broker_with_mt5()
        start.assert_not_called()
        dialog.destroy()

    def test_strings(self):
        for language in ("vi", "en"):
            for key in (
                "mt5.broker.find_with_mt5",
                "mt5.broker.refresh_servers",
                "mt5.broker.find_started",
                "mt5.broker.refreshed",
            ):
                self.assertIn(key, STRINGS[language])
        self.assertIn("Tìm broker bằng MT5", STRINGS["vi"]["mt5.broker.hint"])


if __name__ == "__main__":
    unittest.main()
