"""Visibility tests use fake Win32 calls or only windows owned by this test process."""

import ctypes
import os
import sys
import tempfile
import time
import tkinter as tk
from tkinter import ttk
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from zonetrading_server.mt5 import processes, terminal_windows as windows
from zonetrading_server.mt5.instances import InstanceStore, Mt5Instance
from zonetrading_server.mt5.manager import WorkerHandle
from zonetrading_server.mt5.service import Mt5Service
from zonetrading_server.mt5.installer import start_terminal
from zonetrading_server.i18n import Translator
from zonetrading_server.ui.tabs.mt5_tab import Mt5Tab


class TerminalWindowTests(unittest.TestCase):
    def test_connected_missing_window_is_reported_to_the_ui(self):
        handle = SimpleNamespace(
            instance=Mt5Instance(
                id="a", name="A", terminalPath="C:/MT5/terminal64.exe"
            ),
            windows=Mock(),
            state=SimpleNamespace(
                account={"login": 222, "server": "Broker-Demo"}, connected=True
            ),
        )
        handle.windows.show.return_value = 0
        handle.windows.current_pids.return_value = set()
        service = object.__new__(Mt5Service)
        service.manager = Mock()
        service.manager.get.return_value = handle
        for action in (service.show_terminal, service.hide_terminal):
            with self.assertRaises(windows.TerminalWindowError) as caught:
                action("a")
            self.assertEqual(caught.exception.key, "mt5.window.not_found")
        # The button handler must display this error instead of a success label.
        tab = SimpleNamespace(
            _selected=lambda: handle.instance,
            t=Translator("en"),
            detail=Mock(),
            context=SimpleNamespace(
                mt5=service,
                run_async=lambda action: action(),
                on_ui=lambda action: action(),
            ),
        )
        with patch("zonetrading_server.ui.tabs.mt5_tab.messagebox.showerror") as report:
            Mt5Tab._terminal_visibility(tab, False)
            report.assert_called_once_with(
                tab.t("tab.mt5"), tab.t("mt5.window.not_found"), parent=tab
            )
            tab.detail.configure.assert_not_called()

    def test_new_install_leaves_other_hidden_instances_alone(self):
        """Installing another MT5 must not show or un-hide existing terminals."""

        old = windows.TerminalWindows("C:/Broker/terminal64.exe", True)
        other = windows.TerminalWindows("C:/Other/terminal64.exe", True)
        with patch.object(old, "_apply", return_value=1) as old_apply, patch.object(
            other, "_apply", return_value=1
        ) as other_apply, patch.object(old, "current_pids", return_value={10}):
            with windows.interactive_setup():
                self.assertTrue(windows.setup_active())
                self.assertFalse(windows.setup_active(old.path))
                self.assertTrue(old.hidden)
                old.reset_for_start(True)
                self.assertTrue(old.hidden)
                old.hide()  # still allowed: setup is for another terminal
            self.assertFalse(windows.setup_active())
            old_apply.assert_called_once_with(False, explicit=True)
            other_apply.assert_not_called()
            self.assertTrue(other.hidden)

    def test_setup_for_one_path_suspends_only_that_controller(self):
        mine = windows.TerminalWindows("C:/Broker/terminal64.exe", True)
        other = windows.TerminalWindows("C:/Other/terminal64.exe", True)
        with patch.object(mine, "_apply", return_value=1) as mine_apply, patch.object(
            other, "_apply", return_value=1
        ) as other_apply:
            with windows.interactive_setup("C:/Broker/terminal64.exe"):
                self.assertTrue(windows.setup_active(mine.path))
                self.assertFalse(windows.setup_active(other.path))
                self.assertFalse(mine.hidden)
                with self.assertRaises(windows.TerminalWindowError) as caught:
                    mine.hide()
                self.assertEqual(caught.exception.key, "mt5.window.setup_active")
            mine_apply.assert_called_once_with(True)
            other_apply.assert_not_called()
            self.assertTrue(other.hidden)
            self.assertFalse(mine.hidden)  # never re-hidden after the flow
            mine.reset_for_start(True)
            self.assertTrue(mine.hidden)

    def test_show_without_a_path_touches_no_terminal(self):
        controller = windows.TerminalWindows("C:/Broker/terminal64.exe", True)
        with patch.object(controller, "_apply", return_value=1) as apply:
            windows.allow_interactive_terminal()
            windows.allow_interactive_terminal("C:/Elsewhere/terminal64.exe")
        apply.assert_not_called()
        self.assertTrue(controller.hidden)

    def test_only_a_connected_authenticated_worker_can_arm_auto_hide(self):
        instance = Mt5Instance(
            id="a", name="A", terminalPath="C:/MT5/terminal64.exe", startHidden=True
        )
        handle = WorkerHandle(instance, lambda _instance: None)
        with patch.object(handle.windows, "start") as arm:
            handle._apply_status({"connected": False, "account": {"login": 42}})
            handle._apply_status({"connected": True, "account": None})
            arm.assert_not_called()
            handle._apply_status({"connected": True, "account": {"login": 42}})
            arm.assert_called_once_with(False)

    def test_monitor_never_captures_new_pid_or_rehides_reopened_window(self):
        controller = windows.TerminalWindows("C:/Broker/terminal64.exe", True)
        api = Mock()
        api.GetWindowThreadProcessId.side_effect = lambda hwnd, pointer: setattr(
            pointer._obj, "value", 10 if hwnd == 101 else 20
        )
        api.ShowWindowAsync.return_value = True
        with patch.object(windows, "_user32", return_value=api), patch.object(
            windows, "exact_pids", return_value={10}
        ), patch.object(
            windows, "terminal_windows", return_value=[(101, 10, True, False)]
        ), patch.object(
            controller, "_start_monitor"
        ):
            controller.start(False)
        api.ShowWindowAsync.assert_called_once_with(101, 0)
        # Installing another terminal reuses the same executable path but a new PID.
        with patch.object(windows, "_user32", return_value=api), patch.object(
            windows, "exact_pids", return_value={10, 20}
        ), patch.object(
            windows,
            "terminal_windows",
            return_value=[
                (101, 10, True, False),
                (202, 20, True, False),
                (203, 10, True, True),
            ],
        ):
            controller._apply(False)
        # Neither the reopened main window, login dialog, nor the new PID is hidden.
        api.ShowWindowAsync.assert_called_once_with(101, 0)

    def test_start_hidden_sets_startup_info_without_console_or_credentials(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "terminal64.exe"
            path.write_bytes(b"test executable - never launched")
            launch = Mock()
            start_terminal(path, True, launch, hidden=True)
            self.assertEqual(launch.call_args.args[0], [str(path), "/portable"])
            startup = launch.call_args.kwargs["startupinfo"]
            self.assertEqual(startup.wShowWindow, 0)
            self.assertTrue(startup.dwFlags & 1)
            self.assertNotIn("creationflags", launch.call_args.kwargs)

    def test_exact_path_matching_excludes_nearby_terminal_and_worker(self):
        with patch.object(
            processes,
            "running_executables",
            return_value={
                10: "C:/Broker/terminal64.exe",
                11: "C:/Broker/other.exe",
                12: "C:/Broker Copy/terminal64.exe",
            },
        ):
            self.assertEqual(windows.exact_pids("C:/Broker/terminal64.exe"), {10})

    def test_hide_and_show_touch_only_current_pid_and_keep_helper_windows_hidden(self):
        api = Mock()
        api.GetWindowThreadProcessId.side_effect = lambda _hwnd, pointer: setattr(
            pointer._obj, "value", 10
        )
        api.ShowWindowAsync.return_value = True
        api.GetWindowTextLengthW.return_value = 0
        controller = windows.TerminalWindows("C:/Broker/terminal64.exe")
        with patch.object(windows, "_user32", return_value=api), patch.object(
            windows, "exact_pids", return_value={10}
        ), patch.object(
            windows,
            "terminal_windows",
            return_value=[
                (101, 10, True, False),
                (102, 10, False, True),
                (103, 10, False, True),
            ],
        ), patch.object(
            controller, "_start_monitor"
        ):
            self.assertEqual(controller.hide(), 1)
            self.assertTrue(controller.hidden)
            self.assertEqual(api.ShowWindowAsync.call_args_list[0].args, (101, 0))
            self.assertEqual(controller.show(), 1)
            self.assertFalse(controller.hidden)
            self.assertEqual(api.ShowWindowAsync.call_args_list[-1].args, (101, 9))
            api.SetForegroundWindow.assert_called_once_with(101)

    def test_reused_window_handle_is_not_touched(self):
        api = Mock()
        api.GetWindowThreadProcessId.side_effect = lambda _hwnd, pointer: setattr(
            pointer._obj, "value", 99
        )
        controller = windows.TerminalWindows("C:/Broker/terminal64.exe")
        with patch.object(windows, "_user32", return_value=api), patch.object(
            windows, "terminal_windows", return_value=[(101, 10, True, False)]
        ):
            self.assertEqual(controller.show(), 0)
        api.ShowWindowAsync.assert_not_called()

    def test_auto_hide_waits_while_login_or_setup_dialog_is_visible(self):
        controller = windows.TerminalWindows("C:/Broker/terminal64.exe", True)
        controller._pids = {10}
        api = Mock()
        api.GetWindowThreadProcessId.side_effect = lambda _hwnd, pointer: setattr(
            pointer._obj, "value", 10
        )
        api.ShowWindowAsync.return_value = True
        with patch.object(windows, "_user32", return_value=api), patch.object(
            windows, "exact_pids", return_value={10}
        ), patch.object(
            windows,
            "terminal_windows",
            return_value=[(101, 10, True, False), (102, 10, True, True)],
        ):
            self.assertEqual(controller._apply(False), 0)
        api.ShowWindowAsync.assert_not_called()
        with patch.object(windows, "_user32", return_value=api), patch.object(
            windows, "exact_pids", return_value={10}
        ), patch.object(
            windows, "terminal_windows", return_value=[(101, 10, True, False)]
        ):
            self.assertEqual(controller._apply(False), 1)
        api.ShowWindowAsync.assert_called_once_with(101, 0)

    def test_explicit_hide_also_hides_an_indicator_alert_popup(self):
        controller = windows.TerminalWindows("C:/Broker/terminal64.exe", False)
        api = Mock()
        api.GetWindowThreadProcessId.side_effect = lambda _hwnd, pointer: setattr(
            pointer._obj, "value", 10
        )
        api.ShowWindowAsync.return_value = True
        with patch.object(windows, "_user32", return_value=api), patch.object(
            windows, "exact_pids", return_value={10}
        ), patch.object(
            windows,
            "terminal_windows",
            return_value=[(101, 10, True, False), (102, 10, True, True)],
        ), patch.object(
            controller, "_start_monitor"
        ):
            self.assertEqual(controller.hide(), 2)
        api.ShowWindowAsync.assert_any_call(101, 0)
        api.ShowWindowAsync.assert_any_call(102, 0)

    def test_hidden_start_does_not_launch_a_second_terminal(self):
        controller = windows.TerminalWindows("C:/Broker/terminal64.exe", True)
        with patch.object(controller, "_start_monitor"), patch.object(
            controller, "_apply"
        ) as apply, patch.object(windows, "exact_pids", return_value={10}):
            controller.start(True)
            apply.assert_called_once_with(False)
            self.assertEqual(controller._pids, {10})
        with patch.object(controller, "_start_monitor"), patch.object(
            windows, "exact_pids", return_value=set()
        ), patch.object(controller, "_apply"):
            controller.start(True)
            self.assertEqual(controller._pids, {10})

    def test_stopping_restores_owned_hidden_windows(self):
        controller = windows.TerminalWindows("C:/Broker/terminal64.exe", True)
        controller._hidden_windows.add((101, 10))
        with patch.object(controller, "_apply") as apply:
            controller.stop()
        apply.assert_called_once_with(True)

    def test_saved_preference_is_additive_and_old_config_stays_visible(self):
        old = {"id": "a", "name": "A", "terminalPath": "C:/MT5/terminal64.exe"}
        self.assertFalse(Mt5Instance.from_json(old).startHidden)
        with tempfile.TemporaryDirectory() as directory:
            store = InstanceStore(Path(directory) / "config.json")
            instance = Mt5Instance.from_json({**old, "startHidden": True})
            store.upsert(instance)
            self.assertTrue(store.load()[0].startHidden)

    def test_service_restores_existing_window_without_relaunch_or_worker_calls(self):
        handle = SimpleNamespace(
            instance=Mt5Instance(
                id="a", name="A", terminalPath="C:/MT5/terminal64.exe"
            ),
            windows=Mock(),
            state=SimpleNamespace(account=None, connected=False),
        )
        handle.windows.show.return_value = 1
        service = object.__new__(Mt5Service)
        service.manager = Mock()
        service.manager.get.return_value = handle
        with patch("zonetrading_server.mt5.service.installer.start_terminal") as launch:
            service.show_terminal("a")
            launch.assert_not_called()
        handle.windows.show.assert_called_once()
        service.manager.start.assert_not_called()
        service.manager.stop.assert_not_called()

    def test_service_waits_for_existing_window_and_never_relaunches(self):
        handle = SimpleNamespace(
            instance=Mt5Instance(
                id="a", name="A", terminalPath="C:/MT5/terminal64.exe"
            ),
            windows=Mock(),
            state=SimpleNamespace(account=None, connected=False),
        )
        handle.windows.show.return_value = 0
        service = object.__new__(Mt5Service)
        service.manager = Mock()
        service.manager.get.return_value = handle
        handle.windows.current_pids.return_value = {10}
        with patch("zonetrading_server.mt5.service.installer.start_terminal") as launch:
            with self.assertRaises(windows.TerminalWindowError) as caught:
                service.show_terminal("a")
            self.assertEqual(caught.exception.key, "mt5.window.not_ready")
            launch.assert_not_called()

    def test_hide_does_not_start_stopped_terminal(self):
        service = object.__new__(Mt5Service)
        service.manager = Mock()
        service.manager.get.return_value.windows.current_pids.return_value = set()
        with self.assertRaises(windows.TerminalWindowError):
            service.hide_terminal("a")
        service.manager.get.return_value.windows.hide.assert_not_called()

    def test_show_launches_only_when_no_existing_process_is_present(self):
        service = object.__new__(Mt5Service)
        service.manager = Mock()
        handle = service.manager.get.return_value
        handle.instance.terminalPath = "C:/MT5/terminal64.exe"
        handle.instance.portable = True
        handle.state = SimpleNamespace(account=None, connected=False)
        handle.windows.show.return_value = 0
        handle.windows.current_pids.return_value = set()
        with patch("zonetrading_server.mt5.service.installer.start_terminal") as launch:
            service.show_terminal("a")
            launch.assert_called_once_with(Path(handle.instance.terminalPath), True)

    def test_explicit_show_survives_worker_reconnect(self):
        controller = windows.TerminalWindows("C:/MT5/terminal64.exe", True)
        with patch.object(controller, "_apply", return_value=1) as apply:
            controller.show()
            controller.start(False)
            controller.start(False)
            apply.assert_called_once_with(True)
            self.assertFalse(controller.hidden)

    def test_hidden_start_is_not_an_mt5_api_parameter(self):
        instance = Mt5Instance(
            id="a", name="A", terminalPath="C:/MT5/terminal64.exe", startHidden=True
        )
        handle = WorkerHandle(instance, lambda _instance: None)
        self.assertEqual(
            handle._initialize_params(),
            {"path": instance.terminalPath, "portable": False},
        )
        self.assertTrue(handle.windows.hidden)

    def test_visibility_buttons_call_the_selected_instance_in_both_languages(self):
        try:
            root = tk.Tk()
        except tk.TclError as error:
            self.skipTest(str(error))
        root.withdraw()
        instance = Mt5Instance(
            id="selected", name="Test", terminalPath="C:/MT5/terminal64.exe"
        )
        handle = SimpleNamespace(
            instance=instance,
            state=SimpleNamespace(
                status="stopped", account=None, ping=None, error_code=""
            ),
        )
        try:
            for language in ("vi", "en"):
                service = Mock()
                service.instances.return_value = [instance]
                service.manager.get.return_value = handle
                context = SimpleNamespace(
                    mt5=service,
                    translate=Translator(language),
                    on_ui=lambda action: action(),
                    run_async=lambda action: action(),
                )
                book = ttk.Notebook(root)
                tab = Mt5Tab(book, context)
                tab.tree.selection_set(instance.id)
                tab._open_terminal()
                tab._hide_terminal()
                service.show_terminal.assert_called_once_with("selected")
                service.hide_terminal.assert_called_once_with("selected")
                service.start.assert_not_called()
                service.stop.assert_not_called()
                self.assertEqual(
                    tab.detail.cget("text"), context.translate("mt5.window.hidden")
                )
                book.destroy()
        finally:
            root.destroy()

    @unittest.skipUnless(os.name == "nt", "Native Windows window test")
    def test_native_hide_restore_and_pid_lookup_without_a_broker(self):
        try:
            root = tk.Tk()
        except tk.TclError as error:
            self.skipTest(str(error))
        root.title("ZoneTrading visibility test - no broker")
        root.geometry("320x100")
        controller = windows.TerminalWindows(sys.executable)
        try:
            root.update()
            test_class = next(
                w.class_name
                for w in windows.window_identity.enumerate_windows()
                if w.pid == os.getpid()
                and not w.owned
                and w.class_name.startswith("Tk")
            )
            executable = processes.running_executables().get(os.getpid())
            self.assertIsNotNone(executable)
            controller.path = executable
            self.assertIn(os.getpid(), windows.exact_pids(executable))
            # Only this test process's disposable Tk window is controlled.
            with patch.object(
                windows, "exact_pids", return_value={os.getpid()}
            ), patch.object(
                windows.window_identity, "MAIN_CLASS", test_class
            ), patch.object(
                processes, "running_executables", return_value={os.getpid(): executable}
            ):
                self.assertGreater(controller.hide(), 0)
                root.update()
                self.assertFalse(
                    any(
                        visible
                        for _, pid, visible, _ in windows.terminal_windows(executable)
                        if pid == os.getpid()
                    )
                )
                self.assertGreater(controller.show(), 0)
                root.update()
                self.assertTrue(
                    any(
                        visible
                        for _, pid, visible, _ in windows.terminal_windows(executable)
                        if pid == os.getpid()
                    )
                )
                controller.stop()
        finally:
            controller.stop()
            root.destroy()


if __name__ == "__main__":
    unittest.main()
