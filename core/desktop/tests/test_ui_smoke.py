"""Every tab builds in both languages (temp data dir, no tray, no server start)."""

import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from zonetrading_server.environment import ensure_core_importable

ensure_core_importable()


class MainWindowSmokeTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        root = Path(self.directory.name).resolve()
        self.env = mock.patch.dict(
            os.environ,
            {
                "APPDATA": str(root),
                "OPENCHARTS_USERS_DB": str(root / "ZoneTrading" / "u.sqlite3"),
                "ZONETRADING_NEWS_ARCHIVE_DIR": str(root / "ZoneTrading" / "news"),
            },
        )
        self.env.start()
        import threading

        self.hook = threading.excepthook

    def tearDown(self):
        import threading

        threading.excepthook = self.hook
        self.env.stop()
        self.directory.cleanup()

    def test_tabs_build_and_language_switch(self):
        import tkinter as tk

        from zonetrading_server.data_tools import BackupScheduler
        from zonetrading_server.log_setup import RecentLogBuffer
        from zonetrading_server.mt5.service import Mt5Service
        from zonetrading_server.server import ServerController
        from zonetrading_server.settings import load_settings
        from zonetrading_server.share import ShareService
        from zonetrading_server.tunnel import TunnelController
        from zonetrading_server.ui import app
        from zonetrading_server.users import UserService

        settings = load_settings(str(Path(os.environ["APPDATA"]) / "ZoneTrading"))
        controller = ServerController("127.0.0.1", 3999)
        mt5 = Mt5Service(settings.config_path, settings.runtime.data_dir)
        users = UserService(settings.config_path, mt5.instances)
        share = ShareService(TunnelController(lambda: None), controller, settings)
        backups = BackupScheduler(settings, settings.runtime.data_dir)
        fake_tray = mock.MagicMock(available=False)
        try:
            with mock.patch.object(
                app.MainWindow, "_create_tray", lambda self: fake_tray
            ):
                try:
                    window = app.MainWindow(
                        settings,
                        controller,
                        RecentLogBuffer(),
                        mt5,
                        users,
                        share,
                        backups,
                    )
                except tk.TclError as error:  # pragma: no cover - no display
                    self.skipTest(f"Tk unavailable: {error}")
                window.root.withdraw()
                window.root.update()
                count = len(window.notebook.tabs())
                self.assertGreaterEqual(count, 7)
                window.set_language("en")
                window.root.update()
                titles = [
                    window.notebook.tab(tab, "text") for tab in window.notebook.tabs()
                ]
                self.assertIn("Share / Tunnel", titles)
                self.assertIn("Data / Backup", titles)
                window.root.destroy()
        finally:
            mt5.shutdown()


if __name__ == "__main__":
    unittest.main()
