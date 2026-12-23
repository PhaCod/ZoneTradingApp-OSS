"""Portable creation must not execute setup or copy another account's data."""

import gc
import os
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from zonetrading_server.mt5 import installer
from tests import test_install_visibility as visibility_tests


class PortableCopyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = self.root / "Existing MT5"
        self.source.mkdir()
        self.terminal = self.source / "terminal64.exe"
        self.terminal.write_bytes(b"MZ-terminal-program")
        (self.source / "metaeditor64.exe").write_bytes(b"MZ-editor")
        for folder in ("Config", "MQL5", "Profiles", "Bases"):
            (self.source / folder).mkdir()
            (self.source / folder / "private.dat").write_bytes(b"private")
        (self.source / "accounts.dat").write_bytes(b"private")
        (self.source / "uninstall.exe").write_bytes(b"MZ-setup")

    def test_only_programs_are_copied_without_links_or_processes(self):
        before = {p: p.read_bytes() for p in self.source.rglob("*") if p.is_file()}
        target = self.root / "MT5 mới"
        with patch.object(installer.subprocess, "run") as run, patch.object(
            installer.subprocess, "Popen"
        ) as popen:
            result = installer.create_portable(self.terminal, target)
        self.assertEqual(result, target / "terminal64.exe")
        self.assertEqual(
            {p.name for p in target.iterdir()}, {"terminal64.exe", "metaeditor64.exe"}
        )
        self.assertEqual(result.read_bytes(), self.terminal.read_bytes())
        self.assertFalse(os.path.samefile(result, self.terminal))
        result.write_bytes(b"new-instance-update")
        self.assertEqual({p: p.read_bytes() for p in before}, before)
        run.assert_not_called()
        popen.assert_not_called()

    def test_cancelled_or_incomplete_copy_is_not_discoverable_and_can_retry(self):
        target = self.root / "MT5-2"
        cancel = threading.Event()

        def fail_after_writing(reader, writer, _length):
            writer.write(b"partial")
            self.assertFalse((target / "terminal64.exe").exists())
            raise OSError("disk full")

        with patch.object(
            installer.shutil, "copyfileobj", side_effect=fail_after_writing
        ):
            with self.assertRaises(OSError):
                installer.create_portable(self.terminal, target)
        self.assertEqual(list(target.iterdir()), [])
        cancel.set()
        with self.assertRaises(installer.InstallerError):
            installer.create_portable(self.terminal, target, cancel)
        self.assertEqual(list(target.iterdir()), [])
        installer.create_portable(self.terminal, target)
        self.assertTrue((target / "terminal64.exe").is_file())

    def test_existing_target_is_never_modified(self):
        with self.assertRaises(installer.InstallerError):
            installer.create_portable(self.terminal, self.source)
        self.assertEqual(self.terminal.read_bytes(), b"MZ-terminal-program")


class PortableTabTests(unittest.TestCase):
    setUp = visibility_tests.InstallVisibilityTests.setUp
    dialog = visibility_tests.InstallVisibilityTests.dialog

    def tearDown(self):
        self.doCleanups()
        gc.collect()

    def test_default_tab_flow_skips_download_setup_and_existing_terminal_controls(self):
        dialog, service = self.dialog()
        source = self.folder / "Old MT5" / "terminal64.exe"
        source.parent.mkdir()
        source.write_bytes(b"MZ-existing-terminal")
        target = self.folder / "Custom new MT5"
        dialog.target.set(str(target))
        dialog.target_mode.set("custom")
        with patch.object(
            installer, "portable_source", return_value=source
        ), patch.object(installer, "download") as download, patch.object(
            installer, "run_installer"
        ) as run:
            dialog._start()
        self.assertEqual(dialog.candidates, [target / "terminal64.exe"])
        self.assertTrue(dialog._portable_choice(dialog.candidates[0]))
        self.assertNotIn("disabled", dialog.add_button.state())
        download.assert_not_called()
        run.assert_not_called()
        service.start.assert_not_called()
        service.stop.assert_not_called()
        self.assertEqual(source.read_bytes(), b"MZ-existing-terminal")


if __name__ == "__main__":
    unittest.main()
