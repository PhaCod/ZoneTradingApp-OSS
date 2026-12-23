"""First-run MT5 opt-in and responsive Tk while a worker cannot initialize."""

import queue
import tempfile
import threading
import tkinter as tk
import unittest
from types import SimpleNamespace
from unittest.mock import Mock

from zonetrading_server.environment import configure_desktop_mt5, ensure_core_importable

ensure_core_importable()

from BE.mt5_connection import DEFAULT_ENABLED_ENV, DESKTOP_ENV
from zonetrading_server.i18n import Translator
from zonetrading_server.settings import load_settings
from zonetrading_server.ui.app import UiContext
from zonetrading_server.ui.tabs.mt5_dialogs import save_instance


class ConnectionStartupTests(unittest.TestCase):
    def test_fresh_desktop_config_disables_implicit_default(self):
        with tempfile.TemporaryDirectory() as directory:
            settings = load_settings(directory)
            env = {}
            configure_desktop_mt5(settings.runtime.mt5_path, env)
            self.assertEqual(env[DEFAULT_ENABLED_ENV], "false")
            self.assertEqual(env[DESKTOP_ENV], "1")

    def test_explicit_legacy_path_remains_enabled(self):
        env = {}
        configure_desktop_mt5("C:/Broker/terminal64.exe", env)
        self.assertEqual(env[DEFAULT_ENABLED_ENV], "true")

    def test_save_keeps_tk_responsive_while_waiting_for_worker(self):
        try:
            root = tk.Tk()
        except tk.TclError as error:
            self.skipTest(str(error))
        self.addCleanup(root.destroy)
        root.withdraw()
        calls = queue.Queue()
        entered, release = threading.Event(), threading.Event()
        heartbeat = []
        identities = []
        instance = object()

        def save(*_args):
            identities.append(threading.get_ident())
            entered.set()
            if not release.wait(3):
                raise TimeoutError("Tk did not process its timer")
            return instance

        context = SimpleNamespace(
            mt5=SimpleNamespace(save=save),
            translate=Translator("en"),
            on_ui=calls.put,
            report_error=Mock(),
            errors=None,
        )
        context.run_async = lambda action: UiContext.run_async(context, action)

        def drain():
            while not calls.empty():
                calls.get_nowait()()
            root.after(10, drain)

        def tick():
            heartbeat.append(entered.is_set())
            release.set()

        root.after(10, drain)
        root.after(100, tick)
        self.assertIs(save_instance(root, context, (instance, None)), instance)
        self.assertEqual(heartbeat, [True])
        self.assertNotEqual(identities, [threading.get_ident()])
        context.report_error.assert_not_called()


if __name__ == "__main__":
    unittest.main()
