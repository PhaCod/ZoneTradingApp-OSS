"""Installer download failures use deterministic streams, never run an EXE."""

import io
import gc
import socket
import ssl
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from urllib.error import HTTPError, URLError

from zonetrading_server.mt5 import installer
from zonetrading_server.i18n import Translator
from tests import test_install_visibility as visibility_tests


def response(body=b"MZdummy", *, length=None):
    result = Mock()
    result.headers = {"Content-Length": str(len(body) if length is None else length)}
    result.read = io.BytesIO(body).read
    result.__enter__ = Mock(return_value=result)
    result.__exit__ = Mock(return_value=False)
    return result


class InstallerDownloadTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def test_current_official_host_and_legacy_fallback(self):
        self.assertEqual(
            installer.OFFICIAL_INSTALLER_URL,
            "https://download.terminal.free/cdn/web/metaquotes.ltd/mt5/mt5setup.exe",
        )
        opener = Mock(side_effect=[URLError(TimeoutError("fake timeout")), response()])
        path = installer.download(
            installer.OFFICIAL_INSTALLER_URL, self.root, opener=opener
        )
        self.assertEqual(path.read_bytes(), b"MZdummy")
        self.assertEqual(
            [call.args[0].full_url for call in opener.call_args_list],
            list(installer.OFFICIAL_INSTALLER_URLS),
        )
        self.assertTrue(
            all(
                call.kwargs["timeout"] == installer.DOWNLOAD_TIMEOUT
                for call in opener.call_args_list
            )
        )

    def test_custom_broker_url_is_not_substituted_with_metaquotes(self):
        opener = Mock(side_effect=URLError(TimeoutError("fake")))
        with self.assertRaises(installer.InstallerError) as caught:
            installer.download(
                "https://broker.example/setup.exe", self.root, opener=opener
            )
        self.assertEqual(caught.exception.key, "mt5.install.error.timeout")
        opener.assert_called_once()

    def test_network_errors_are_classified_without_exposing_credentials(self):
        for error, key in (
            (URLError(TimeoutError("fake")), "timeout"),
            (URLError(socket.gaierror(-2, "fake")), "dns"),
            (URLError(ssl.SSLCertVerificationError(1, "fake certificate")), "tls"),
            (
                HTTPError("https://user:secret@proxy.example", 407, "Proxy", {}, None),
                "proxy",
            ),
            (HTTPError("https://broker.example", 503, "Unavailable", {}, None), "http"),
            (URLError(ConnectionRefusedError("fake")), "network"),
        ):
            with self.subTest(key=key):
                result = installer.download_error(error)
                self.assertEqual(result.key, "mt5.install.error." + key)
                self.assertNotIn("secret", str(result))
                self.assertNotIn("proxy.example", str(result))
                for language in ("vi", "en"):
                    self.assertNotEqual(
                        Translator(language)(result.key, status=result.status),
                        result.key,
                    )

    def test_failed_or_truncated_replacement_keeps_old_file_and_removes_partials(self):
        downloads = self.root / installer.DOWNLOAD_DIR
        downloads.mkdir()
        old = downloads / "setup.exe"
        old.write_bytes(b"MZold-complete")
        for stream, key in (
            (response(b"MZshort", length=100), "truncated"),
            (response(b"<html>Proxy error</html>"), "format"),
            (response(b""), "empty"),
        ):
            with self.subTest(key=key), self.assertRaises(
                installer.InstallerError
            ) as caught:
                installer.download(
                    "https://broker.example/setup.exe",
                    self.root,
                    opener=lambda *_args, **_kw: stream,
                )
            self.assertEqual(caught.exception.key, "mt5.install.error." + key)
            self.assertEqual(old.read_bytes(), b"MZold-complete")
            self.assertEqual(list(downloads.glob("*.part")), [])

    def test_read_failure_cleans_partial_and_reports_timeout(self):
        stream = response()
        stream.read = Mock(side_effect=[b"MZsome", TimeoutError("fake")])
        with self.assertRaises(installer.InstallerError) as caught:
            installer.download(
                "https://broker.example/setup.exe",
                self.root,
                opener=lambda *_args, **_kw: stream,
            )
        self.assertEqual(caught.exception.key, "mt5.install.error.timeout")
        self.assertEqual(list(self.root.rglob("*.part")), [])
        self.assertEqual(list(self.root.rglob("*.exe")), [])

    def test_cancel_prevents_network_and_fallback_and_removes_partial(self):
        cancel = threading.Event()
        cancel.set()
        opener = Mock()
        with self.assertRaises(installer.InstallerError):
            installer.download(
                installer.OFFICIAL_INSTALLER_URL,
                self.root,
                cancel=cancel,
                opener=opener,
            )
        opener.assert_not_called()
        cancel.clear()
        with self.assertRaises(installer.InstallerError) as caught:
            installer.download(
                installer.OFFICIAL_INSTALLER_URL,
                self.root,
                lambda *_: cancel.set(),
                cancel=cancel,
                opener=Mock(return_value=response()),
            )
        self.assertEqual(caught.exception.key, "mt5.install.error.cancelled")
        self.assertEqual(list(self.root.rglob("*.part")), [])

    def test_redirect_cannot_downgrade_to_http(self):
        import urllib.request

        handler = installer._HTTPSRedirect()
        with self.assertRaises(installer.InstallerError):
            handler.redirect_request(
                urllib.request.Request("https://broker.example/setup.exe"),
                None,
                302,
                "Found",
                {},
                "http://broker.example/setup.exe",
            )

    def test_default_opener_uses_verified_https_and_bounded_ip_preference(self):
        with patch.object(installer.urllib.request, "build_opener") as build:
            build.return_value.open.return_value = response()
            installer.download("https://broker.example/setup.exe", self.root)
            self.assertIsInstance(
                build.call_args.args[0], installer.ProviderHTTPSHandler
            )
            self.assertIsInstance(build.call_args.args[1], installer._HTTPSRedirect)
            # None uses HTTPSConnection's verifying system context. No disabled
            # SSL context or process-global network patch is supplied.
            self.assertIsNone(build.call_args.args[0]._context)

    def test_save_error_is_localized_and_not_retried_as_a_network_failure(self):
        opener = Mock(return_value=response())
        with patch.object(
            installer.tempfile,
            "NamedTemporaryFile",
            side_effect=PermissionError("fake"),
        ), self.assertRaises(installer.InstallerError) as caught:
            installer.download(
                installer.OFFICIAL_INSTALLER_URL, self.root, opener=opener
            )
        self.assertEqual(caught.exception.key, "mt5.install.error.write")
        opener.assert_called_once()

    def test_download_url_filename_cannot_escape_output_directory(self):
        result = installer.download(
            "https://broker.example/C:setup.exe",
            self.root,
            opener=lambda *_a, **_k: response(),
        )
        self.assertEqual(result.parent, self.root / installer.DOWNLOAD_DIR)
        self.assertNotIn(":", result.name)


class InstallNetworkUiTests(unittest.TestCase):
    setUp = visibility_tests.InstallVisibilityTests.setUp
    dialog = visibility_tests.InstallVisibilityTests.dialog

    def tearDown(self):
        self.doCleanups()
        # Tk objects can be cyclic; finalize this UI fixture on the Tk thread,
        # before later worker tests allocate enough objects to trigger GC.
        gc.collect()

    def test_http_and_timeout_errors_show_guidance_and_do_not_run_setup(self):
        dialog, service = self.dialog()
        for failure, text in (
            (installer.InstallerError("mt5.install.error.timeout"), "timed out"),
            (
                installer.InstallerError("mt5.install.error.http", status=503),
                "HTTP 503",
            ),
        ):
            with patch.object(installer, "download", side_effect=failure), patch.object(
                installer, "run_installer"
            ) as run:
                dialog._start()
                self.assertIn(text, dialog.status.cget("text"))
                self.assertNotIn("URLError", dialog.status.cget("text"))
                run.assert_not_called()
                service.save.assert_not_called()
                self.assertNotIn("disabled", dialog.start_button.state())


if __name__ == "__main__":
    unittest.main()
