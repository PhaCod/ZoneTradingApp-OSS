"""The app panel channel: secured RPC, launcher operations and MT5 window tiling."""

import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from zonetrading_server import host_rpc
from zonetrading_server.environment import ensure_core_importable
from zonetrading_server.host_api import Jobs
from zonetrading_server.host_rpc import HostRpcServer, RpcError
from zonetrading_server.window_layout import (
    MT5_CLASS,
    Rect,
    is_managed_window,
    shown_window,
    split,
)

ensure_core_importable()


class TileTests(unittest.TestCase):
    area = Rect(0, 0, 1920, 1040)

    def test_shown_window_takes_the_left_half_and_the_panel_the_right(self):
        window, panel = split(self.area)
        self.assertEqual(window, Rect(0, 0, 960, 1040))
        self.assertEqual(panel, Rect(960, 0, 960, 1040))

    def test_newest_or_activated_window_is_the_shown_one(self):
        # z-order topmost first: of two new windows the topmost is shown.
        self.assertEqual(shown_window([], [7, 5]), [5, 7])
        # A window opened later becomes shown; the others keep their order.
        self.assertEqual(shown_window([5, 7], [9, 7, 5]), [5, 7, 9])
        # Closing the shown one falls back to the previously shown window.
        self.assertEqual(shown_window([5, 7, 9], [7, 5]), [5, 7])
        self.assertEqual(shown_window([5], []), [])

    def test_panel_fraction_is_relative_to_the_work_area(self):
        area = Rect(100, 40, 1000, 800)
        _, panel = split(area)
        self.assertEqual(panel.fraction(area), {"x": 0.5, "y": 0.0, "w": 0.5, "h": 1.0})

    def test_only_terminals_and_metatrader_setup_windows_are_managed(self):
        self.assertTrue(is_managed_window(MT5_CLASS, "", ""))
        self.assertTrue(
            is_managed_window("#32770", "MetaTrader 5 Setup", r"C:\t\mt5setup.exe")
        )
        self.assertFalse(is_managed_window("#32770", "Login", r"C:\MT5\terminal64.exe"))
        self.assertFalse(is_managed_window("Chrome", "MetaTrader 5", r"C:\chrome.exe"))
        self.assertFalse(is_managed_window("#32770", "Setup", r"C:\other\setup.exe"))


@unittest.skipUnless(sys.platform == "win32", "Win32 window placement")
class ArrangerTests(unittest.TestCase):
    """Real SetWindowPos on the test's own windows (never the user's terminals)."""

    def test_new_window_is_placed_once_into_its_zone(self):
        import ctypes
        import tkinter as tk
        from ctypes import wintypes

        from zonetrading_server import window_layout

        try:
            root = tk.Tk()
        except tk.TclError as error:  # pragma: no cover - no display
            self.skipTest(f"Tk unavailable: {error}")
        self.addCleanup(root.destroy)
        root.geometry("300x200+40+40")
        other = tk.Toplevel(root)
        other.geometry("300x200+80+80")
        root.update()
        chart = int(root.wm_frame(), 16)
        target = int(other.wm_frame(), 16)
        arranger = window_layout.WindowArranger(lambda: chart, lambda: True)
        arranger._heartbeat = time.monotonic()
        with mock.patch.object(
            window_layout, "managed_windows", lambda _chart: [target]
        ):
            arranger.tick()
            for _ in range(50):
                root.update()
                time.sleep(0.02)
            area = window_layout.work_area(chart)
            outer = wintypes.RECT()
            ctypes.windll.user32.GetWindowRect(
                wintypes.HWND(target), ctypes.byref(outer)
            )
            zone = window_layout.split(area)[0]
            # Within the invisible resize border of the zone's left half.
            self.assertLessEqual(abs(outer.left - zone.x), 16)
            self.assertLessEqual(abs(outer.right - (zone.x + zone.w)), 16)
            state = arranger.state(True)
            self.assertEqual(state["count"], 1)
            self.assertEqual(state["panel"]["x"], 0.5)
            # Moved by the user afterwards: the same set is not placed again.
            other.geometry("300x200+120+120")
            root.update()
            arranger.tick()
            root.update()
            self.assertEqual(other.winfo_rootx() < area.x + 200, True)
        # Another MT5 window opens: it becomes the shown one, the first stays put.
        newer = tk.Toplevel(root)
        newer.geometry("300x200+300+300")
        root.update()
        newest = int(newer.wm_frame(), 16)
        with mock.patch.object(
            window_layout, "managed_windows", lambda _chart: [newest, target]
        ):
            arranger.tick()
            for _ in range(50):
                root.update()
                time.sleep(0.02)
            ctypes.windll.user32.GetWindowRect(
                wintypes.HWND(newest), ctypes.byref(outer)
            )
            self.assertLessEqual(abs(outer.left - zone.x), 16)
            self.assertLessEqual(abs(outer.right - (zone.x + zone.w)), 16)
            self.assertEqual(arranger._recent, [target, newest])
            self.assertEqual(
                (other.winfo_rootx(), other.winfo_width())
                != (newer.winfo_rootx(), newer.winfo_width()),
                True,
            )


class RpcTests(unittest.TestCase):
    def setUp(self):
        self.server = HostRpcServer(
            {
                "echo": lambda params: params,
                "fail": self._fail,
                "boom": lambda params: 1 / 0,
            }
        )
        self.server.start()
        self.address = (self.server.port, self.server.token)

    def tearDown(self):
        self.server.stop()

    @staticmethod
    def _fail(params):
        raise RpcError("host.error.value", detail=1)

    def test_calls_need_the_per_run_secret(self):
        reply = host_rpc.call((self.server.port, "wrong"), "echo", {"a": 1})
        self.assertEqual(reply, {"ok": False, "error": "host.error.denied"})
        self.assertEqual(
            host_rpc.call(self.address, "echo", {"a": 1}),
            {"ok": True, "result": {"a": 1}},
        )

    def test_errors_are_keys_never_tracebacks(self):
        self.assertEqual(
            host_rpc.call(self.address, "fail"),
            {"ok": False, "error": "host.error.value", "values": {"detail": 1}},
        )
        with self.assertLogs("zonetrading_server", "ERROR"):
            reply = host_rpc.call(self.address, "boom")
        self.assertEqual(reply["error"], "host.error.failed")
        self.assertEqual(reply["values"], {"error": "ZeroDivisionError"})
        self.assertEqual(
            host_rpc.call(self.address, "missing")["error"], "host.error.unknown"
        )

    def test_unreachable_launcher_is_an_error_reply(self):
        self.server.stop()
        time.sleep(0.05)
        reply = host_rpc.call(self.address, "echo", timeout=1)
        self.assertEqual(reply["error"], "host.error.unavailable")

    def test_address_travels_only_through_the_environment(self):
        with mock.patch.dict(os.environ, {host_rpc.ENV_NAME: self.server.address}):
            self.assertEqual(host_rpc.address_from_environment(), self.address)
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertIsNone(host_rpc.address_from_environment())


class ChartProcessTests(unittest.TestCase):
    def test_only_the_chart_child_receives_the_channel(self):
        import tempfile as temp

        from tests.test_app_window_update import FakeProcess
        from zonetrading_server.chart_launcher import ChartWindowLauncher

        seen, commands = [], []

        def popen(command, **kwargs):
            commands.append(command)
            seen.append(kwargs.get("env") or {})
            return FakeProcess(code=None)

        launcher = ChartWindowLauncher(
            lambda: "http://127.0.0.1:3000",
            Path(temp.gettempdir()) / "zt-chart-test",
            47613,
            popen=popen,
            host_address=lambda: "4567:secret",
        )
        launcher._unavailable = False
        launcher.open()
        self.assertEqual(seen[0].get(host_rpc.ENV_NAME), "4567:secret")
        self.assertNotIn("secret", " ".join(commands[0]))  # never on the command line
        launcher.close()

    def test_page_without_channel_gets_an_error_reply(self):
        from zonetrading_server.chart_window import ChartApi

        with mock.patch.dict(os.environ, {}, clear=True):
            api = ChartApi(1, None)
        self.assertEqual(api.desktop("snapshot")["error"], "host.error.unavailable")
        self.assertIsNone(api.pick_path("open"))
        self.assertEqual(api.window_layout(False)["managed"], False)


class JobTests(unittest.TestCase):
    def wait(self, jobs, job_id):
        for _ in range(200):
            job = jobs.get(job_id)
            if job.state != "running":
                return job
            time.sleep(0.01)
        self.fail("job did not finish")

    def test_jobs_report_results_and_keyed_errors(self):
        jobs = Jobs()
        done = self.wait(jobs, jobs.start(lambda job: 42)["job"])
        self.assertEqual((done.state, done.result), ("done", 42))

        def failing(job):
            raise RpcError("mt5.algo.failed", state="—")

        failed = self.wait(jobs, jobs.start(failing)["job"])
        self.assertEqual(failed.state, "error")
        self.assertEqual(
            failed.error, {"key": "mt5.algo.failed", "values": {"state": "—"}}
        )
        with self.assertRaises(RpcError):
            jobs.get("unknown")


class HostApiTests(unittest.TestCase):
    """The launcher window wired with real services in a temporary data folder."""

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

        self.hook = threading.excepthook
        settings = load_settings(str(root / "ZoneTrading"))
        controller = ServerController("127.0.0.1", 3998)
        self.mt5 = Mt5Service(settings.config_path, settings.runtime.data_dir)
        users = UserService(settings.config_path, self.mt5.instances)
        share = ShareService(TunnelController(lambda: None), controller, settings)
        backups = BackupScheduler(settings, settings.runtime.data_dir)
        fake_tray = mock.MagicMock(available=False)
        patcher = mock.patch.object(app.MainWindow, "_create_tray", lambda s: fake_tray)
        patcher.start()
        self.addCleanup(patcher.stop)
        try:
            self.window = app.MainWindow(
                settings, controller, RecentLogBuffer(), self.mt5, users, share, backups
            )
        except tk.TclError as error:  # pragma: no cover - no display
            self.skipTest(f"Tk unavailable: {error}")
        self.address = (self.window.rpc.port, self.window.rpc.token)

    def tearDown(self):
        import threading

        window = getattr(self, "window", None)
        if window is not None:
            window.rpc.stop()
            window.root.destroy()
        self.mt5.shutdown()
        threading.excepthook = self.hook
        self.env.stop()
        self.directory.cleanup()

    def call(self, method, params=None):
        reply = host_rpc.call(self.address, method, params or {})
        self.assertTrue(reply.get("ok"), reply)
        return reply["result"]

    def test_the_launcher_window_is_hidden_behind_the_panel(self):
        if not self.window.webview_mode:
            self.skipTest("the panel is Windows-only")
        self.assertEqual(self.window.root.state(), "withdrawn")
        self.window.show()
        self.assertEqual(self.call("snapshot")["panelRequests"], 1)

    def test_snapshot_strings_and_language(self):
        snapshot = self.call("snapshot")
        self.assertEqual(snapshot["server"]["state"], "stopped")
        self.assertIn("pendingPasswords", snapshot)
        strings = self.call("i18n")
        self.assertIn("tab.mt5", strings["strings"])
        english = self.call("set_language", {"language": "en"})
        self.assertEqual(english["strings"]["tab.users"], "Users")
        reply = host_rpc.call(self.address, "set_language", {"language": "xx"})
        self.assertEqual(reply["error"], "host.error.value")

    def test_host_account_session_without_a_password(self):
        self.assertIsNone(self.call("host_session"))
        form = {
            "email": "owner@example.com",
            "password": "correct-horse-1",
            "confirm": "correct-horse-1",
            "trade": ["default"],
        }
        self.call("user_create", form)
        second = {**form, "email": "second@example.com"}
        self.call("user_create", second)
        users = self.call("users")
        self.assertEqual(
            [u["email"] for u in users["users"]][:1], ["owner@example.com"]
        )
        session = self.call("host_session")
        self.assertEqual(session["user"]["email"], "owner@example.com")
        self.assertTrue(session["accessToken"] and session["refreshToken"])
        chosen = next(u for u in users["users"] if u["email"] == "second@example.com")
        self.call("host_account", {"id": chosen["id"]})
        self.assertEqual(
            self.call("host_session")["user"]["email"], "second@example.com"
        )
        self.call("user_lock", {"id": chosen["id"], "locked": True})
        self.assertEqual(
            self.call("host_session")["user"]["email"], "owner@example.com"
        )

    def test_user_errors_are_translated_text(self):
        reply = host_rpc.call(
            self.address,
            "user_create",
            {"email": "bad", "password": "x", "confirm": "y"},
        )
        self.assertEqual(reply["error"], "host.text")
        self.assertTrue(reply["values"]["text"])

    def test_settings_round_trip(self):
        values = self.call("settings")
        self.assertTrue(values["arrange"])
        values.update(arrange=False, logLevel="WARNING", models=["a"], groqKey="")
        result = self.call("settings_save", values)
        self.assertFalse(result["restartApp"])
        self.assertFalse(self.call("settings")["arrange"])
        self.assertFalse(self.call("snapshot")["arrange"])
        reply = host_rpc.call(self.address, "settings_save", {**values, "port": 80})
        self.assertEqual(reply["error"], "settings.bad_port")

    def test_mt5_listing_drafts_and_validation(self):
        self.assertEqual(self.call("mt5_list"), {"available": True, "items": []})
        draft = self.call("mt5_new")
        self.assertNotIn("passwordSecret", draft)
        self.assertFalse(draft["passwordKept"])
        reply = host_rpc.call(
            self.address, "mt5_save", {"instance": {**draft, "login": "12a"}}
        )
        self.assertEqual(reply["error"], "mt5.error.login")
        defaults = self.call("install_defaults", {"name": "Demo"})
        self.assertTrue(defaults["url"].startswith("https://"))
        self.assertIn("names", self.call("brokers"))

    def test_data_share_and_logs(self):
        data = self.call("data")
        self.assertIn("schedule", data)
        reply = host_rpc.call(self.address, "backup_schedule", {"time": "25:99"})
        self.assertEqual(reply["error"], "data.schedule.bad_time")
        self.assertTrue(self.call("export_name", {"kind": "journal"}).endswith(".csv"))
        share = self.call("share")
        self.assertEqual(share["state"], "stopped")
        self.assertIn("lines", self.call("logs", {"level": "ERROR"}))
        reply = host_rpc.call(self.address, "open_url", {"url": "file:///c:/x"})
        self.assertEqual(reply["error"], "host.error.value")


if __name__ == "__main__":
    unittest.main()


class OfflinePageTests(unittest.TestCase):
    def test_page_is_built_in_and_escapes_strings(self):
        from zonetrading_server.chart_offline import offline_page

        page = offline_page({"host.offline.title": "</script><b>x"})
        self.assertTrue(page.startswith("<!DOCTYPE html>"))
        self.assertNotIn("</script><b>", page)
        self.assertIn("server_start", page)
        # Only the page's own keys travel into it.
        self.assertNotIn("secret", offline_page({"other.key": "secret"}))

    def test_reachability_uses_the_server_port(self):
        import socket

        from zonetrading_server.chart_offline import server_reachable

        listener = socket.socket()
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        port = listener.getsockname()[1]
        self.assertTrue(server_reachable(f"http://127.0.0.1:{port}/chart"))
        listener.close()
        self.assertFalse(server_reachable(f"http://127.0.0.1:{port}/chart"))

    def test_watch_switches_between_offline_page_and_app(self):
        import threading

        from zonetrading_server import chart_window

        class Window:
            def __init__(self):
                self.events = mock.Mock()
                self.events.shown = threading.Event()
                self.events.shown.set()
                self.loaded = []

            def load_html(self, html):
                self.loaded.append("offline")

            def load_url(self, url):
                self.loaded.append(url)

        window = Window()
        api = mock.Mock()
        api._server_url.return_value = "http://127.0.0.1:3010/chart"
        api._strings.return_value = {}
        states = iter([False, False, True, True])
        closed = threading.Event()

        def reachable(_url):
            try:
                return next(states)
            except StopIteration:
                closed.set()
                return True

        with mock.patch.object(
            chart_window, "server_reachable", reachable
        ), mock.patch.object(chart_window, "SERVER_POLL_SECONDS", 0.01):
            chart_window.watch_server(
                window, api, "http://127.0.0.1:3000/chart", False, closed
            )
        # Down once -> offline page (not reloaded while still down), back -> app.
        self.assertEqual(window.loaded, ["offline", "http://127.0.0.1:3010/chart"])


class CrashTests(unittest.TestCase):
    def test_unexpected_exit_of_the_shown_window_is_reported(self):
        from tests.test_app_window_update import FakeProcess
        from zonetrading_server.chart_launcher import ChartWindowLauncher

        crashed, closed = [], []
        launcher = ChartWindowLauncher(
            lambda: "http://127.0.0.1:3000",
            Path(tempfile.gettempdir()) / "zt-chart-test",
            47613,
            on_crashed=lambda: crashed.append(True),
            on_closed=lambda: closed.append(True),
        )
        process = FakeProcess(code=1)
        process.finished.set()
        launcher._process = process
        launcher._watch(process, "http://127.0.0.1:3000/chart")
        self.assertEqual((crashed, closed), ([True], []))
        # A normal close is not a crash.
        process = FakeProcess(code=0)
        process.finished.set()
        launcher._process = process
        launcher._watch(process, "http://127.0.0.1:3000/chart")
        self.assertEqual((crashed, closed), ([True], [True]))


class InstallerLanguageTests(unittest.TestCase):
    def test_setup_language_applies_until_one_is_chosen(self):
        from zonetrading_server import settings as settings_module

        with mock.patch.object(settings_module, "installer_language", lambda: "en"):
            chosen = settings_module.Settings(Path("x"), mock.Mock(), {})
            self.assertEqual(chosen.launcher["language"], "en")
            chosen = settings_module.Settings(
                Path("x"), mock.Mock(), {"launcher": {"language": "vi"}}
            )
            self.assertEqual(chosen.launcher["language"], "vi")

    def test_setup_run_is_adopted_once(self):
        from zonetrading_server import settings as settings_module

        target = mock.Mock()
        target.launcher = {"language": "vi"}
        with mock.patch.object(
            settings_module, "installer_language", lambda: "en"
        ), mock.patch.object(settings_module, "_installer_value", lambda _n: "2026"):
            self.assertTrue(settings_module.apply_installer_language(target))
            target.update.assert_called_once_with(language="en", installerRun="2026")
            target.launcher = {"language": "vi", "installerRun": "2026"}
            self.assertFalse(settings_module.apply_installer_language(target))
        with mock.patch.object(
            settings_module, "installer_language", lambda: "en"
        ), mock.patch.object(settings_module, "_installer_value", lambda _n: None):
            self.assertFalse(settings_module.apply_installer_language(target))

    @unittest.skipUnless(sys.platform == "win32", "registry")
    def test_registry_value_is_validated(self):
        from zonetrading_server import settings as settings_module

        key = mock.MagicMock()
        with mock.patch("winreg.OpenKey", return_value=key), mock.patch(
            "winreg.QueryValueEx", return_value=("en", 1)
        ):
            self.assertEqual(settings_module.installer_language(), "en")
        with mock.patch("winreg.OpenKey", return_value=key), mock.patch(
            "winreg.QueryValueEx", return_value=("fr", 1)
        ):
            self.assertIsNone(settings_module.installer_language())
        with mock.patch("winreg.OpenKey", side_effect=OSError):
            self.assertIsNone(settings_module.installer_language())
