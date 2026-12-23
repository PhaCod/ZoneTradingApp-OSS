"""Chart app window, launcher commands and update-with-Share-kept."""

import socket
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from tests.test_share import FakeController, FakeSettings, FakeTunnel
from zonetrading_server import updater, window_frame
from zonetrading_server.chart_launcher import ChartWindowLauncher
from zonetrading_server.chart_window import (
    EXIT_RUNTIME_MISSING,
    EXIT_SOFTWARE_RETRY,
    EXIT_UNAVAILABLE,
    SOFTWARE_FLAG,
    needs_software_rendering,
    runtime_files_present,
    ChartApi,
    parse_args,
    run_chart_window,
)
from zonetrading_server.i18n import STRINGS
from zonetrading_server.share import ShareService
from zonetrading_server.single_instance import (
    INSTANCE_PORT,
    InstanceLock,
    notify_existing,
)
from zonetrading_server.window_frame import CaptionlessFrame


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


class InstanceCommandTests(unittest.TestCase):
    def setUp(self):
        self.port = free_port()
        self.events = []
        self.done = threading.Event()

        def record(name):
            def handler():
                self.events.append(name)
                self.done.set()

            return handler

        self.lock = InstanceLock(
            record("show"), port=self.port, commands={"UPDATE": record("update")}
        )
        self.assertTrue(self.lock.acquire())
        self.addCleanup(self.lock.release)

    def test_show_ping_keeps_working_and_update_is_a_command(self):
        self.assertTrue(notify_existing(self.port))
        self.assertTrue(self.done.wait(2))
        self.done.clear()
        self.assertTrue(notify_existing(self.port, command="UPDATE"))
        self.assertTrue(self.done.wait(2))
        self.assertEqual(self.events, ["show", "update"])

    def test_unknown_commands_are_not_acknowledged(self):
        self.assertFalse(notify_existing(self.port, command="QUIT", timeout=0.5))
        self.assertEqual(self.events, [])


class ChartApiTests(unittest.TestCase):
    def test_page_commands_reach_the_launcher_port(self):
        with patch("zonetrading_server.chart_window.notify_existing") as notify:
            api = ChartApi(4321, None)
            api.settings()
            api.update()
        self.assertEqual(
            [call.kwargs["command"] for call in notify.call_args_list],
            ["SHOW", "UPDATE"],
        )
        self.assertEqual(notify.call_args.args, (4321,))

    def test_guide_opens_only_the_existing_pdf(self):
        self.assertFalse(ChartApi(1, Path("missing.pdf")).guide())
        with tempfile.TemporaryDirectory() as folder:
            guide = Path(folder) / "guide.pdf"
            guide.write_bytes(b"%PDF")
            with patch("zonetrading_server.chart_window.os.startfile") as start:
                self.assertTrue(ChartApi(1, guide).guide())
            start.assert_called_once_with(str(guide))

    def test_only_public_actions_are_exposed(self):
        public = [name for name in dir(ChartApi(1, None)) if not name.startswith("_")]
        self.assertEqual(
            sorted(public),
            [
                "desktop",
                "guide",
                "pick_path",
                "settings",
                "update",
                "version",
                "window_begin",
                "window_command",
                "window_layout",
                "window_state",
            ],
        )

    def test_window_arguments(self):
        args = parse_args(
            ["--chart-window", "--url", "http://127.0.0.1:3000/chart", "--storage", "s"]
        )
        self.assertEqual(args.url, "http://127.0.0.1:3000/chart")


class FakeProcess:
    def __init__(self, code=None):
        self.pid = 1234
        self.code = code
        self.terminated = False
        self.finished = threading.Event()

    def poll(self):
        return self.code

    def wait(self):
        self.finished.wait(2)
        return self.code

    def terminate(self):
        self.terminated = True


class ChartLauncherTests(unittest.TestCase):
    def launcher(self, process, opened):
        commands = []

        def popen(command, **_kwargs):
            commands.append(command)
            return process

        launcher = ChartWindowLauncher(
            lambda: "http://127.0.0.1:3000",
            Path(tempfile.gettempdir()) / "zt-chart-test",
            47613,
            fallback=opened.append,
            popen=popen,
            on_unavailable=lambda: opened.append("explained"),
        )
        launcher._unavailable = False
        return launcher, commands

    def test_starts_one_window_and_focuses_it_afterwards(self):
        opened = []
        process = FakeProcess()
        launcher, commands = self.launcher(process, opened)
        with patch("zonetrading_server.chart_launcher.focus_process_window") as focus:
            launcher.open()
            launcher.open()
        self.assertEqual(len(commands), 1)
        self.assertIn("--chart-window", commands[0])
        self.assertIn("http://127.0.0.1:3000/chart", commands[0])
        focus.assert_called_once_with(1234)
        launcher.close()
        self.assertTrue(process.terminated)
        self.assertEqual(opened, [])

    def test_missing_webview2_falls_back_to_the_browser(self):
        opened = []
        process = FakeProcess(code=None)
        launcher, _ = self.launcher(process, opened)
        launcher.open()
        process.code = EXIT_UNAVAILABLE
        process.finished.set()
        for _ in range(50):
            if opened:
                break
            threading.Event().wait(0.02)
        for _ in range(50):
            if "explained" in opened:
                break
            threading.Event().wait(0.02)
        # Browser first, then one explanation offering the WebView2 Runtime.
        self.assertEqual(opened, ["http://127.0.0.1:3000/chart", "explained"])
        launcher.open()
        self.assertEqual(
            opened,
            ["http://127.0.0.1:3000/chart", "explained", "http://127.0.0.1:3000/chart"],
        )

    def test_without_the_webview2_runtime_no_blank_window_is_opened(self):
        # pywebview would quietly fall back to the IE engine and show a black window.
        with tempfile.TemporaryDirectory() as storage, patch(
            "zonetrading_server.chart_window.webview2_available", return_value=False
        ), patch("webview.create_window") as create:
            code = run_chart_window(
                [
                    "--chart-window",
                    "--url",
                    "http://127.0.0.1:3000/chart",
                    "--storage",
                    storage,
                ]
            )
        self.assertEqual(code, EXIT_RUNTIME_MISSING)
        create.assert_not_called()

    def recovering_launcher(self, codes, installed=True):
        """A launcher whose successive chart processes exit with ``codes``."""

        opened, commands, installs = [], [], []
        processes = [FakeProcess(code=code) for code in codes]

        def popen(command, **_kwargs):
            commands.append(command)
            process = processes[len(commands) - 1]
            process.finished.set()
            return process

        def install():
            installs.append(True)
            return installed

        launcher = ChartWindowLauncher(
            lambda: "http://127.0.0.1:3000",
            Path(tempfile.gettempdir()) / "zt-chart-test",
            47613,
            fallback=opened.append,
            popen=popen,
            install_runtime=install,
        )
        launcher._unavailable = False
        launcher.open()
        for _ in range(100):
            if len(commands) == len(codes) and (opened or codes[-1] == 0):
                break
            threading.Event().wait(0.02)
        threading.Event().wait(0.1)
        return opened, commands, installs

    def test_missing_runtime_is_installed_then_the_window_reopens(self):
        opened, commands, installs = self.recovering_launcher([EXIT_RUNTIME_MISSING, 0])
        self.assertEqual(installs, [True])
        self.assertEqual(len(commands), 2)
        self.assertEqual(opened, [])

    def test_failed_runtime_install_uses_the_browser(self):
        opened, commands, installs = self.recovering_launcher(
            [EXIT_RUNTIME_MISSING], installed=False
        )
        self.assertEqual(installs, [True])
        self.assertEqual(opened, ["http://127.0.0.1:3000/chart"])

    def test_a_stalled_page_retries_without_gpu_then_uses_the_browser(self):
        opened, commands, _ = self.recovering_launcher(
            [EXIT_SOFTWARE_RETRY, EXIT_UNAVAILABLE]
        )
        self.assertNotIn(SOFTWARE_FLAG, commands[0])
        self.assertIn(SOFTWARE_FLAG, commands[1])
        self.assertEqual(opened, ["http://127.0.0.1:3000/chart"])

    def test_vm_and_remote_sessions_render_without_gpu(self):
        with patch.dict("os.environ", {"USERNAME": "WDAGUtilityAccount"}):
            self.assertTrue(needs_software_rendering())
        with patch.dict("os.environ", {"USERNAME": "someone"}), patch(
            "zonetrading_server.chart_window.display_adapters",
            return_value=["Microsoft Basic Display Adapter"],
        ), patch("ctypes.windll.user32.GetSystemMetrics", return_value=0):
            self.assertTrue(needs_software_rendering())
        with patch.dict("os.environ", {"USERNAME": "someone"}), patch(
            "zonetrading_server.chart_window.display_adapters",
            return_value=["NVIDIA GeForce GTX 1660 SUPER"],
        ), patch("ctypes.windll.user32.GetSystemMetrics", return_value=0):
            self.assertFalse(needs_software_rendering())

    def test_registered_runtime_without_files_is_missing(self):
        # Windows Sandbox registers the host's runtime without its files.
        with tempfile.TemporaryDirectory() as folder:
            self.assertFalse(runtime_files_present(folder, "141.0.3537.71"))
            exe = Path(folder, "141.0.3537.71", "msedgewebview2.exe")
            exe.parent.mkdir()
            exe.write_bytes(b"")
            self.assertTrue(runtime_files_present(folder, "141.0.3537.71"))
            self.assertFalse(runtime_files_present(folder, "0.0.0.0"))


class UpdateTests(unittest.TestCase):
    def test_script_waits_installs_silently_into_this_folder_and_reopens(self):
        script = updater.update_script(
            Path(r"C:\Downloads\ZoneTradingServer-Setup-0.2.0.exe"),
            Path(r"C:\Apps\ZoneTrading Server"),
            4242,
            Path(r"C:\Data\logs\update-install.log"),
            ["--open-chart"],
        )
        self.assertIn('find " 4242 "', script)
        self.assertIn(
            r'start "" /wait "C:\Downloads\ZoneTradingServer-Setup-0.2.0.exe" '
            r'/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /DIR="C:\Apps\ZoneTrading Server"',
            script,
        )
        self.assertIn(
            r'start "" "C:\Apps\ZoneTrading Server\ZoneTradingServer.exe" '
            "--restarted --open-chart",
            script,
        )
        self.assertLess(script.index("/VERYSILENT"), script.index("--restarted"))

    def test_quotes_and_percent_signs_are_refused(self):
        with self.assertRaises(updater.UpdateError):
            updater.update_script(
                Path(r"C:\100% new\Setup.exe"), Path("C:/a"), 1, Path("C:/l"), []
            )

    def test_only_a_zonetrading_installer_is_accepted(self):
        self.assertFalse(updater.is_zonetrading_installer(Path(sys.executable)))
        self.assertFalse(updater.is_zonetrading_installer(Path("missing.exe")))
        with tempfile.NamedTemporaryFile(suffix=".exe", delete=False) as setup:
            path = Path(setup.name)
        self.addCleanup(path.unlink)
        with patch.object(
            updater,
            "_version_strings",
            return_value={
                "ProductName": "ZoneTrading Server",
                "FileDescription": "ZoneTrading Server Setup",
            },
        ):
            self.assertTrue(updater.is_zonetrading_installer(path))
        with patch.object(
            updater,
            "_version_strings",
            return_value={"ProductName": "ZoneTrading Server", "FileDescription": ""},
        ):
            self.assertFalse(updater.is_zonetrading_installer(path))

    def test_source_runs_cannot_update(self):
        with patch.object(sys, "frozen", False, create=True):
            with self.assertRaises(updater.UpdateError) as raised:
                updater.launch_update(Path("x.exe"), Path("."), Path("."), [])
        self.assertEqual(str(raised.exception), "update.error.source")

    def test_update_strings_exist_in_both_languages(self):
        for key in (
            "update.button",
            "update.confirm",
            "update.confirm.share",
            "update.error.installer",
            "update.error.source",
            "update.error.path",
            "chart.webview2.title",
            "chart.webview2.body",
        ):
            self.assertIn(key, STRINGS["vi"])
            self.assertIn(key, STRINGS["en"])


class WindowFrameTests(unittest.TestCase):
    def test_page_window_controls_are_safe_before_the_frame_exists(self):
        frame = CaptionlessFrame()
        api = ChartApi(INSTANCE_PORT, None, frame)
        self.assertEqual(api.window_state(), {"framed": False, "maximized": False})
        self.assertFalse(api.window_command("close"))
        self.assertFalse(api.window_begin("caption"))

    def test_page_reaches_only_known_commands_and_regions(self):
        frame = CaptionlessFrame()
        frame.hwnd = 1
        posted = []
        frame._post = (
            lambda message, wparam, lparam=0: posted.append((message, wparam)) or True
        )
        with patch.object(CaptionlessFrame, "maximized", False):
            self.assertTrue(frame.command("maximize"))
            self.assertTrue(frame.command("minimize"))
            self.assertFalse(frame.command("format-disk"))
        self.assertEqual(
            posted,
            [
                (window_frame.WM_SYSCOMMAND, window_frame.SC_MAXIMIZE),
                (window_frame.WM_SYSCOMMAND, window_frame.SC_MINIMIZE),
            ],
        )
        self.assertFalse(frame.begin("bottom"))

    def test_setup_closes_the_app_through_quit_and_keeps_the_share(self):
        installer = Path(__file__).resolve().parents[1] / "installer"
        script = (installer / "zonetrading.iss").read_text(encoding="utf-8-sig")
        self.assertIn("CloseApplications=no", script)
        self.assertIn("prepare-update.ps1", script)
        self.assertIn("UpdatePrompt", script)
        self.assertIn("EnsureWebView2", script)
        self.assertIn("MicrosoftEdgeWebview2Setup.exe", script)
        prepare = (installer / "prepare-update.ps1").read_text(encoding="utf-8")
        self.assertIn("ZONETRADING-QUIT", prepare)
        self.assertIn(str(INSTANCE_PORT), prepare)


class KeepShareForUpdateTests(unittest.TestCase):
    def test_update_detaches_the_tunnel_even_without_keep_running(self):
        with tempfile.TemporaryDirectory() as folder:
            config = Path(folder) / "config.json"
            config.write_text('{"guestAccess": true}', "utf-8")
            tunnel = FakeTunnel()
            detached = []
            tunnel.detach = lambda: detached.append(True)
            share = ShareService(
                tunnel,
                FakeController(),
                FakeSettings(config, {}),
                {"ZONETRADING_GUEST_ACCESS": "true"},
            )
            share.enable()
            share.shutdown(keep=True)
            self.assertEqual(detached, [True])
            self.assertNotIn(("stop",), tunnel.calls)


if __name__ == "__main__":
    unittest.main()
