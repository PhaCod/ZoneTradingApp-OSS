"""Test the raw Win32 command received by a harmless child, never MT5 setup."""

import json
import gc
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from zonetrading_server.mt5 import installer
from tests import test_install_visibility as visibility_tests


class InstallerCommandTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.setup = self.root / "Installer files" / "mt5setup.exe"
        self.setup.parent.mkdir()
        self.setup.write_bytes(b"dummy executable never launched")

    def test_windows_syntax_quotes_only_the_destination_after_colon(self):
        for folder in ("MT5-2", "Dữ liệu MT5 thứ 2", "MT5 & literal %PATH%"):
            target = self.root / folder
            command = installer.windows_installer_command(self.setup, target)
            self.assertEqual(
                command,
                subprocess.list2cmdline([str(self.setup)]) + f' /path:"{target}"',
            )
            self.assertNotEqual(
                command,
                subprocess.list2cmdline([str(self.setup), f"/path:{target}"]),
            )

    def test_dangerous_target_or_existing_install_is_rejected_before_launch(self):
        run = Mock()
        for value in ('bad"path', "bad\npath"):
            with self.assertRaises(installer.InstallerError):
                installer.run_installer(self.setup, run, target=self.root / value)
        existing = self.root / "Existing MT5"
        existing.mkdir()
        old = existing / "terminal64.exe"
        old.write_bytes(b"keep-old-terminal")
        with self.assertRaises(installer.InstallerError):
            installer.run_installer(self.setup, run, target=existing)
        run.assert_not_called()
        self.assertEqual(old.read_bytes(), b"keep-old-terminal")

    def test_launch_log_records_requested_destination_and_missing_result(self):
        target = self.root / "MT5-2"
        with patch.object(installer, "logger") as logger:
            installer.run_installer(
                self.setup,
                lambda args, **_: subprocess.CompletedProcess(args, 0),
                target=target,
            )
        calls = logger.info.call_args_list
        self.assertEqual(calls[0].args[2], str(target))
        self.assertIn("terminal_present=%s", calls[-1].args[0])
        self.assertFalse(calls[-1].args[-1])

    @unittest.skipUnless(os.name == "nt", "Actual GetCommandLineW boundary")
    def test_tab_installer_command_reaches_child_with_exact_vendor_syntax(self):
        helper = self.root / "capture command.py"
        output = self.root / "received.json"
        helper.write_text(
            """import ctypes,json,os,sys
api=ctypes.WinDLL("kernel32")
api.GetCommandLineW.restype=ctypes.c_wchar_p
with open(sys.argv[1],"w",encoding="utf-8") as stream:
 json.dump({"raw":api.GetCommandLineW(),"argv":sys.argv[2:],"cwd":os.getcwd()},stream,ensure_ascii=False)
""",
            encoding="utf-8",
        )
        before = self.root / "Default MT5" / "terminal64.exe"
        before.parent.mkdir()
        before.write_bytes(b"do-not-touch")
        for folder in ("MT5-2", "Dữ liệu MT5 thứ 2", "MT5 & literal %PATH%"):
            target = self.root / folder

            def harmless_runner(command, **kwargs):
                self.assertIsInstance(command, str)
                prefix = subprocess.list2cmdline([str(self.setup)])
                self.assertTrue(command.startswith(prefix))
                params = command[len(prefix) :]
                child = (
                    subprocess.list2cmdline([sys.executable, str(helper), str(output)])
                    + params
                )
                return subprocess.run(child, **kwargs)

            self.assertEqual(
                installer.run_installer(self.setup, harmless_runner, target=target), 0
            )
            received = json.loads(output.read_text("utf-8"))
            self.assertTrue(received["raw"].endswith(f' /path:"{target}"'))
            self.assertEqual(received["argv"], [f"/path:{target}"])
            self.assertNotIn("/auto", received["argv"])
            self.assertEqual(received["cwd"], str(target))
            self.assertEqual(before.read_bytes(), b"do-not-touch")


@unittest.skipUnless(os.name == "nt", "Tab-to-CreateProcess integration")
class InstallTabCommandTests(unittest.TestCase):
    setUp = visibility_tests.InstallVisibilityTests.setUp
    dialog = visibility_tests.InstallVisibilityTests.dialog

    def tearDown(self):
        self.doCleanups()
        gc.collect()

    def test_all_tab_sources_pass_selected_folder_to_external_process_and_keep_old_install(
        self,
    ):
        default = self.folder / "Default MT5"
        default.mkdir()
        old = default / "terminal64.exe"
        old.write_bytes(b"old-terminal-must-not-change")
        setup = self.folder / "downloaded setup.exe"
        setup.write_bytes(b"dummy executable never launched")
        helper = self.folder / "fake installer.py"
        helper.write_text(
            """import ctypes,pathlib,re,sys
api=ctypes.WinDLL("kernel32")
api.GetCommandLineW.restype=ctypes.c_wchar_p
match=re.search(r'/path:"([^"]+)"',api.GetCommandLineW())
target=pathlib.Path(match[1] if match else sys.argv[1])
assert target.resolve().is_relative_to(pathlib.Path(sys.argv[2]).resolve())
target.mkdir(parents=True,exist_ok=True)
(target/"terminal64.exe").write_bytes(b"MZfake-terminal")
""",
            encoding="utf-8",
        )
        real_run = installer.run_installer
        for source in ("official", "url", "file"):
            with self.subTest(source=source):
                dialog, service = self.dialog()
                target = (
                    Path(dialog.target.get())
                    if source == "official"
                    else self.folder / ("MT5 mới " + source)
                )
                dialog.target.set(str(target))
                dialog.target_mode.set("portable" if source == "official" else "custom")
                dialog.source.set(source)
                dialog.url.set("https://broker.example/setup.exe")
                dialog.file.set(str(setup))

                def harmless_runner(command, **kwargs):
                    prefix = subprocess.list2cmdline([str(setup)])
                    self.assertTrue(command.startswith(prefix))
                    child = (
                        subprocess.list2cmdline(
                            [
                                sys.executable,
                                str(helper),
                                str(default),
                                str(self.folder),
                            ]
                        )
                        + command[len(prefix) :]
                    )
                    return subprocess.run(child, **kwargs)

                def controlled_run(path, *, target):
                    return real_run(path, harmless_runner, target=target)

                with patch.object(
                    installer, "download", return_value=setup
                ), patch.object(
                    installer, "run_installer", side_effect=controlled_run
                ), patch.object(
                    installer.discovery, "program_folders", return_value=[self.folder]
                ):
                    dialog._start()
                self.assertEqual(dialog.candidates, [target / "terminal64.exe"])
                self.assertNotIn("disabled", dialog.add_button.state())
                self.assertEqual(old.read_bytes(), b"old-terminal-must-not-change")
                service.start.assert_not_called()
                service.stop.assert_not_called()
                dialog.destroy()


if __name__ == "__main__":
    unittest.main()
