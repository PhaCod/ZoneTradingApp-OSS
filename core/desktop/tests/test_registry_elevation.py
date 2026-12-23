"""Elevation request, result file and never-silent error reporting (all mocked).

No UAC prompt is shown and the real registry is never opened.
"""

import json
import logging
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from tests.test_mt5_registry_brokers import NATIVE, Fixture
from zonetrading_server.i18n import STRINGS
from zonetrading_server.mt5 import registry_cleanup
from zonetrading_server.mt5.registry_cleanup import (
    CleanupCancelled,
    CleanupFailed,
    CleanupRefused,
)


def split_windows(command_line: str) -> list[str]:
    """Parse like the helper's C runtime (CommandLineToArgvW on Windows)."""

    if os.name != "nt":  # pragma: no cover
        import shlex

        return shlex.split(command_line)
    import ctypes
    from ctypes import wintypes

    shell32 = ctypes.WinDLL("shell32")
    shell32.CommandLineToArgvW.restype = ctypes.POINTER(wintypes.LPWSTR)
    shell32.CommandLineToArgvW.argtypes = [
        wintypes.LPCWSTR,
        ctypes.POINTER(ctypes.c_int),
    ]
    count = ctypes.c_int()
    argv = shell32.CommandLineToArgvW("prog.exe " + command_line, ctypes.byref(count))
    try:
        return [argv[index] for index in range(1, count.value)]
    finally:
        ctypes.windll.kernel32.LocalFree(argv)


class ElevationRequestTests(unittest.TestCase):
    def test_key_with_spaces_roundtrips_and_frozen_uses_the_exe(self):
        key = f"HKLM\\{NATIVE}\\MetaTrader 5"
        with mock.patch.object(sys, "frozen", True, create=True), mock.patch.object(
            sys, "executable", r"C:\Program Files\ZoneTrading\ZoneTradingServer.exe"
        ):
            request = registry_cleanup.build_elevation_request(
                key, r"C:\Temp dir\r.json", hwnd=1234
            )
        self.assertEqual(request.verb, "runas")
        self.assertTrue(request.file.endswith("ZoneTradingServer.exe"))
        self.assertIsNone(request.directory)
        self.assertEqual(request.hwnd, 1234)
        self.assertEqual(
            split_windows(request.parameters),
            [
                registry_cleanup.HELPER_FLAG,
                key,
                registry_cleanup.RESULT_FLAG,
                r"C:\Temp dir\r.json",
            ],
        )

    def test_source_mode_runs_the_module_and_dry_run_flag(self):
        key = f"HKLM\\{NATIVE}\\MetaTrader 5 - 4"
        request = registry_cleanup.build_elevation_request(key, "r.json", dry_run=True)
        argv = split_windows(request.parameters)
        self.assertEqual(argv[:3], ["-m", "zonetrading_server", "--clean-registry-key"])
        self.assertEqual(argv[3], key)
        self.assertEqual(argv[-1], registry_cleanup.DRY_RUN_FLAG)
        self.assertTrue(request.directory)


class ResultFileTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.fx = Fixture(Path(self.directory.name).resolve())
        self.reg = self.fx.registry
        self.requests = []

    def tearDown(self):
        self.directory.cleanup()

    def launcher(self, request):
        """Stands in for ShellExecuteEx: parse the arguments, run the helper."""

        self.requests.append(request)
        argv = split_windows(request.parameters)
        return registry_cleanup.helper_main(argv, access=self.reg)

    def test_helper_writes_result_and_ui_reads_reason(self):
        outcome = registry_cleanup.run_elevated(
            self.fx.stale_key, 99, launcher=self.launcher
        )
        self.assertEqual(outcome, registry_cleanup.HelperOutcome(0, "deleted"))
        self.assertEqual(self.reg.deleted, [self.fx.stale_key])
        # The temp result file is removed afterwards.
        result_path = split_windows(self.requests[0].parameters)[-1]
        self.assertFalse(Path(result_path).exists())
        # A refused key reports the helper's exact reason.
        outcome = registry_cleanup.run_elevated(
            self.fx.other_key, launcher=self.launcher
        )
        self.assertEqual(outcome.code, registry_cleanup.EXIT_REFUSED)
        self.assertEqual(outcome.reason, "not_metatrader")

    def test_dry_run_verifies_without_deleting(self):
        outcome = registry_cleanup.run_elevated(
            self.fx.stale_key, dry_run=True, launcher=self.launcher
        )
        self.assertEqual(outcome, registry_cleanup.HelperOutcome(0, "dry_run"))
        self.assertEqual(self.reg.deleted, [])

    def test_exit_code_is_used_when_the_result_file_is_missing(self):
        outcome = registry_cleanup.run_elevated(
            self.fx.stale_key, launcher=lambda _request: registry_cleanup.EXIT_DENIED
        )
        self.assertEqual(outcome, registry_cleanup.HelperOutcome(4))
        outcome = registry_cleanup.run_elevated(
            self.fx.stale_key,
            launcher=lambda _request: registry_cleanup.ERROR_CANCELLED,
        )
        self.assertEqual(outcome.reason, "cancelled")

    def test_clean_reports_helper_reason_and_unexpected_errors(self):
        def elevate(full):
            return registry_cleanup.HelperOutcome(2, "install_present")

        with self.assertRaises(CleanupRefused) as caught:
            registry_cleanup.clean_registry_key(
                self.fx.stale_key,
                access=self.reg,
                admin=False,
                wine=False,
                elevate=elevate,
            )
        self.assertEqual(caught.exception.reason, "install_present")

        def broken(full):
            raise OSError("ShellExecuteExW not available")

        with self.assertLogs("zonetrading_server", logging.INFO) as logs:
            with self.assertRaises(CleanupFailed) as caught:
                registry_cleanup.clean_registry_key(
                    self.fx.stale_key,
                    access=self.reg,
                    admin=False,
                    wine=False,
                    elevate=broken,
                )
        self.assertEqual(caught.exception.reason, "elevation_failed")
        self.assertIn("requested", "\n".join(logs.output))
        with self.assertRaises(CleanupCancelled):
            registry_cleanup.clean_registry_key(
                self.fx.stale_key,
                access=self.reg,
                admin=False,
                wine=False,
                elevate=lambda _full: registry_cleanup.HelperOutcome(1223, "cancelled"),
            )
        self.assertEqual(self.reg.deleted, [])

    def test_hwnd_reaches_the_shell_execute_request(self):
        seen = []

        def fake_run_elevated(full, hwnd=None, **_kwargs):
            seen.append(hwnd)
            return registry_cleanup.HelperOutcome(0, "deleted")

        with mock.patch.object(registry_cleanup, "run_elevated", fake_run_elevated):
            registry_cleanup.clean_registry_key(
                self.fx.stale_key, access=self.reg, admin=False, wine=False, hwnd=777
            )
        self.assertEqual(seen, [777])

    def test_helper_main_writes_file_for_missing_argument(self):
        path = Path(self.directory.name) / "out.json"
        code = registry_cleanup.helper_main(
            [registry_cleanup.HELPER_FLAG, registry_cleanup.RESULT_FLAG, str(path)],
            access=self.reg,
        )
        self.assertEqual(code, registry_cleanup.EXIT_REFUSED)
        self.assertEqual(json.loads(path.read_text("utf-8"))["code"], 2)


class FakeRoot:
    def __init__(self):
        self.report_callback_exception = None

    def focus_get(self):
        return None

    def winfo_toplevel(self):
        return self


class ErrorReporterTests(unittest.TestCase):
    def setUp(self):
        from zonetrading_server.i18n import Translator
        from zonetrading_server.ui.errors import ErrorReporter

        self.root = FakeRoot()
        self.queued = []
        self.reporter = ErrorReporter(
            self.root, lambda: Translator("en"), self.queued.append
        )
        self.previous_hook = threading.excepthook
        self.reporter.install()

    def tearDown(self):
        threading.excepthook = self.previous_hook

    def test_tk_callback_exceptions_are_logged_and_shown(self):
        self.assertEqual(
            self.root.report_callback_exception,
            self.reporter.report_callback_exception,
        )
        with mock.patch(
            "zonetrading_server.ui.errors.messagebox"
        ) as box, self.assertLogs("zonetrading_server", logging.ERROR) as logs:
            try:
                raise KeyError("token=abcdef123456")
            except KeyError as error:
                self.root.report_callback_exception(
                    KeyError, error, error.__traceback__
                )
        box.showerror.assert_called_once()
        title, message = box.showerror.call_args.args
        self.assertEqual(title, "Error")
        self.assertIn("KeyError", message)
        self.assertNotIn("abcdef123456", message)
        self.assertIn("Traceback", "\n".join(logs.output))

    def test_background_failures_are_marshalled_to_the_ui(self):
        def fail():
            raise RuntimeError("boom")

        with self.assertLogs("zonetrading_server", logging.ERROR):
            thread = threading.Thread(target=self.reporter.guard(fail))
            thread.start()
            thread.join()
        self.assertEqual(len(self.queued), 1)
        with mock.patch("zonetrading_server.ui.errors.messagebox") as box:
            self.queued[0]()
        self.assertIn("boom", box.showerror.call_args.args[1])

    def test_strings_exist(self):
        for language in ("vi", "en"):
            for key in (
                "error.title",
                "error.unexpected",
                "mt5.registry.failed_title",
                "mt5.registry.detail",
            ):
                self.assertIn(key, STRINGS[language])


@unittest.skipUnless(os.name == "nt", "Windows argv parsing")
class HelperProcessDryRunTests(unittest.TestCase):
    def test_helper_process_parses_a_key_with_spaces(self):
        """Run the real helper entry point (not elevated) with --dry-run.

        The key does not exist in this fake form, so the real registry is only
        read; nothing can be deleted in dry-run mode anyway.
        """

        directory = tempfile.mkdtemp()
        result = Path(directory) / "result file.json"
        key = f"HKCU\\{NATIVE}\\ZoneTrading Test Missing Key 5"
        request = registry_cleanup.build_elevation_request(key, result, dry_run=True)
        completed = subprocess.run(
            f'"{request.file}" {request.parameters}',
            cwd=request.directory,
            timeout=120,
            check=False,
        )
        self.assertEqual(completed.returncode, registry_cleanup.EXIT_NOT_FOUND)
        written = json.loads(result.read_text("utf-8"))
        self.assertEqual(written["key"], key)
        self.assertEqual(written["reason"], "key_not_found")


if __name__ == "__main__":
    unittest.main()


class TranslatorPlaceholderTests(unittest.TestCase):
    def test_every_placeholder_can_be_passed_including_key(self):
        """Root cause of the silent click: t("...", key=...) raised TypeError."""

        import string

        from zonetrading_server.i18n import Translator

        for language, strings in STRINGS.items():
            t = Translator(language)
            for name, text in strings.items():
                fields = {
                    field for _, field, _, _ in string.Formatter().parse(text) if field
                }
                values = {field: "X" for field in fields}
                self.assertIsInstance(t(name, **values), str, name)
        self.assertIn("HKLM\A B", Translator("vi")("mt5.registry.done", key="HKLM\A B"))
