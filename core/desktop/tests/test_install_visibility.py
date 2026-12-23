"""Installation/login regressions: temp folders, dummy installers and no MT5."""

import subprocess
import os
import tempfile
import tkinter as tk
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from zonetrading_server.i18n import Translator
from zonetrading_server.mt5 import installer, terminal_windows
from zonetrading_server.mt5.instances import Mt5Instance
from zonetrading_server.ui.tabs.mt5_dialogs import InstallDialog


class InstallVisibilityTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.folder = Path(self.directory.name)
        self.no_host_folders = patch.object(
            installer.discovery, "program_folders", return_value=[self.folder]
        )
        self.no_host_folders.start()
        self.addCleanup(self.no_host_folders.stop)
        self.no_registry = patch.object(
            installer.discovery, "read_uninstall_entries", return_value=[]
        )
        self.no_registry.start()
        self.addCleanup(self.no_registry.stop)
        self.no_data = patch.object(
            installer.discovery, "scan_data_folders", return_value=[]
        )
        self.no_data.start()
        self.addCleanup(self.no_data.stop)
        self.no_processes = patch.object(
            installer.processes, "running_executables", return_value={}
        )
        self.no_processes.start()
        self.addCleanup(self.no_processes.stop)

    def terminal(self, name):
        path = self.folder / name / "terminal64.exe"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"dummy executable never launched")
        return path

    def test_reinstall_of_existing_folder_is_never_reported_as_a_new_terminal(self):
        old = self.terminal("Old MT5")
        before = installer.known_terminals([self.folder])
        self.assertEqual(
            installer.detect_new_terminals(before, [self.folder], old.parent), []
        )
        new = self.terminal("New MT5")
        self.assertEqual(
            installer.detect_new_terminals(before, [self.folder], old.parent), [new]
        )

    def test_discovery_finds_hidden_new_executable_outside_program_files(self):
        old = self.terminal("Old MT5")
        before = installer.known_terminals([old.parent])
        new = self.terminal("Custom/Broker Two")
        entry = {"DisplayName": "MetaTrader 5", "InstallLocation": str(new.parent)}
        with patch.object(
            installer.discovery, "read_uninstall_entries", return_value=[entry]
        ):
            self.assertEqual(
                installer.detect_new_terminals(before, [old.parent], None), [new]
            )

    def test_installer_keeps_existing_hidden_terminals_hidden(self):
        setup = self.folder / "setup.exe"
        setup.write_bytes(b"dummy")
        controller = terminal_windows.TerminalWindows("C:/MT5/terminal64.exe", True)
        with patch.object(controller, "_apply", return_value=1) as apply:

            def runner(args, **kwargs):
                self.assertTrue(terminal_windows.setup_active())
                self.assertTrue(controller.hidden)
                return subprocess.CompletedProcess(args, 0)

            self.assertEqual(installer.run_installer(setup, runner), 0)
            self.assertTrue(controller.hidden)
            apply.assert_not_called()

    def test_open_for_login_disables_the_existing_monitor_without_hidden_flags(self):
        terminal = self.terminal("Broker")
        controller = terminal_windows.TerminalWindows(str(terminal), True)
        with patch.object(controller, "_apply", return_value=1):
            launch = Mock()
            installer.start_terminal(terminal, True, launch)
            self.assertFalse(controller.hidden)
            self.assertNotIn("startupinfo", launch.call_args.kwargs)

    def dialog(self):
        try:
            self.root = tk.Tk()
        except tk.TclError as error:
            self.skipTest(str(error))
        self.root.withdraw()
        self.addCleanup(self.root.destroy)
        service = Mock()
        service.data_dir = self.folder / "App"
        service.instances.return_value = []
        context = SimpleNamespace(
            mt5=service,
            translate=Translator("en"),
            on_ui=lambda callback: callback(),
            run_async=lambda callback: callback(),
        )
        dialog = InstallDialog(self.root, context, lambda: None)
        self.addCleanup(lambda: dialog.winfo_exists() and dialog.destroy())
        return dialog, service

    def test_install_dialog_guard_lasts_through_login_and_rescan(self):
        dialog, service = self.dialog()
        self.assertTrue(terminal_windows.setup_active())
        old = self.terminal("Old")
        dialog._scan_roots = [self.folder]
        dialog._before = installer.known_terminals([self.folder])
        new = self.terminal("New")
        dialog._rescan()
        self.assertEqual(dialog.candidates, [new])
        self.assertTrue(terminal_windows.setup_active())
        service.instances.return_value = [
            Mt5Instance(id="already", name="Already", terminalPath=str(new))
        ]
        dialog._add()
        service.save.assert_not_called()
        self.assertIn("already added", dialog.status.cget("text"))
        dialog.destroy()
        self.assertFalse(terminal_windows.setup_active())

    def test_second_install_uses_distinct_folder_and_does_not_replace_first_instance(
        self,
    ):
        dialog, service = self.dialog()
        old = self.terminal("Old")
        service.instances.return_value = [
            Mt5Instance(id="first", name="First", terminalPath=str(old))
        ]
        service.new_id.return_value = "second"
        before = installer.known_terminals([self.folder])
        new = self.terminal("New")
        dialog._show_found(
            installer.detect_new_terminals(before, [self.folder], new.parent)
        )
        result = Mt5Instance(id="second", name="Second", terminalPath=str(new))
        child = SimpleNamespace(result=(result, None))
        with patch(
            "zonetrading_server.ui.tabs.mt5_dialogs.InstanceDialog", return_value=child
        ), patch.object(dialog, "wait_window"):
            dialog._add()
        service.save.assert_called_once_with(result, None)
        self.assertNotEqual(result.terminalPath, str(old))
        self.assertFalse(result.startHidden)

    def test_install_flow_detects_reused_folder_then_rescans_when_second_copy_finishes(
        self,
    ):
        dialog, service = self.dialog()
        old = self.terminal("Original")
        service.instances.return_value = [
            Mt5Instance(id="first", name="First", terminalPath=str(old))
        ]
        setup = self.folder / "setup.exe"
        setup.write_bytes(b"dummy installer")
        dialog.source.set("file")
        dialog.file.set(str(setup))
        dialog.target.set(str(self.folder / "Second"))

        def run_installer(_setup, *, target):
            self.assertEqual(target, self.folder / "Second")
            self.assertTrue(terminal_windows.setup_active())
            dialog._rescan()
            self.assertIn("disabled", dialog.start_button.state())
            return 0

        with patch.object(
            installer.discovery, "program_folders", return_value=[self.folder]
        ), patch.object(installer, "run_installer", side_effect=run_installer):
            dialog._start()
        self.assertEqual(dialog.candidates, [])
        self.assertIn(dialog.target.get(), dialog.status.cget("text"))
        self.assertIn("disabled", dialog.add_button.state())
        service.save.assert_not_called()
        second = self.terminal("Second")
        dialog._rescan()
        self.assertEqual(dialog.candidates, [second])
        self.assertNotIn("disabled", dialog.add_button.state())
        self.assertTrue(terminal_windows.setup_active())

    def test_installer_preserves_vendor_quoted_unicode_path_without_a_shell(self):
        setup = self.folder / "setup.exe"
        setup.write_bytes(b"dummy installer")
        target = self.folder / "Dữ liệu riêng" / "MT5 thứ 2"

        def runner(args, **kwargs):
            if os.name == "nt":
                self.assertEqual(
                    args,
                    subprocess.list2cmdline([str(setup)]) + f' /path:"{target}"',
                )
                self.assertNotIn(f'"/path:{target}"', args)
            else:
                self.assertEqual(args, [str(setup), f"/path:{target}"])
            self.assertFalse(kwargs["shell"])
            self.assertEqual(kwargs["cwd"], str(target))
            self.assertTrue(terminal_windows.setup_active())
            return subprocess.CompletedProcess(args, 0)

        self.assertEqual(installer.run_installer(setup, runner, target=target), 0)

    def test_installer_refuses_populated_target_without_launching_or_touching_data(
        self,
    ):
        setup = self.folder / "setup.exe"
        setup.write_bytes(b"dummy installer")
        target = self.folder / "Existing"
        target.mkdir()
        original = target / "accounts.dat"
        original.write_bytes(b"preserve-original")
        launch = Mock()
        with self.assertRaises(installer.InstallerError) as caught:
            installer.run_installer(setup, launch, target=target)
        self.assertEqual(caught.exception.key, "mt5.install.error.target_not_empty")
        launch.assert_not_called()
        self.assertEqual(original.read_bytes(), b"preserve-original")

    def test_installer_rejects_unsafe_destination_before_launch(self):
        setup = self.folder / "setup.exe"
        setup.write_bytes(b"dummy installer")
        launch = Mock()
        for target in (
            Path("relative/MT5"),
            Path(self.folder.anchor),
            self.folder / 'bad"path',
        ):
            with self.subTest(target=str(target)), self.assertRaises(
                installer.InstallerError
            ):
                installer.run_installer(setup, launch, target=target)
        launch.assert_not_called()

    def test_auto_install_only_accepts_the_requested_destination(self):
        dialog, service = self.dialog()
        setup = self.folder / "setup.exe"
        setup.write_bytes(b"dummy installer")
        target = self.folder / "Chosen"
        dialog.source.set("file")
        dialog.file.set(str(setup))
        dialog.target.set(str(target))

        def ignored_target(_setup, *, target):
            self.terminal("Ignored default")
            return 0

        with patch.object(
            installer.discovery, "program_folders", return_value=[self.folder]
        ), patch.object(installer, "run_installer", side_effect=ignored_target):
            dialog._start()
        self.assertEqual(dialog.candidates, [])
        service.save.assert_not_called()
        self.assertIn(str(target), dialog.status.cget("text"))
        wanted = self.terminal("Chosen")
        dialog._rescan()
        self.assertEqual(dialog.candidates, [wanted])

    def test_auto_install_adds_the_exact_target_after_success(self):
        dialog, service = self.dialog()
        setup = self.folder / "setup.exe"
        setup.write_bytes(b"dummy installer")
        target = self.folder / "Chosen MT5 2"
        dialog.source.set("file")
        dialog.file.set(str(setup))
        dialog.target.set(str(target))

        def install(_setup, *, target):
            (target / "terminal64.exe").write_bytes(b"new terminal")
            return 0

        with patch.object(
            installer.discovery, "program_folders", return_value=[self.folder]
        ), patch.object(installer, "run_installer", side_effect=install) as launch:
            dialog._start()
        launch.assert_called_once_with(setup, target=target)
        self.assertEqual(dialog.candidates, [target / "terminal64.exe"])
        self.assertNotIn("disabled", dialog.add_button.state())

    def test_failed_auto_install_does_not_offer_unverified_target(self):
        dialog, service = self.dialog()
        setup = self.folder / "setup.exe"
        setup.write_bytes(b"dummy installer")
        dialog.source.set("file")
        dialog.file.set(str(setup))
        with patch.object(installer, "run_installer", return_value=1):
            dialog._start()
        self.assertEqual(dialog.candidates, [])
        self.assertIn("did not finish successfully", dialog.status.cget("text"))
        service.save.assert_not_called()
