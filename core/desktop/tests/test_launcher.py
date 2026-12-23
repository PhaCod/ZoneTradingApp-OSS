"""Launcher unit tests: python -m unittest discover -s desktop/tests -t desktop"""

import socket
import tempfile
import unittest
from pathlib import Path

from zonetrading_server.i18n import STRINGS, Translator
from zonetrading_server.log_setup import mask_secrets
from zonetrading_server.server import port_available, suggest_free_port
from zonetrading_server.settings import load_settings


class LauncherTests(unittest.TestCase):
    def test_masks_secrets_in_log_lines(self):
        line = mask_secrets(
            "apiKey=gsk_abcdefghijklmnop password: hunter2 Authorization: Bearer abc.def"
        )
        for secret in ("gsk_abcdefghijklmnop", "hunter2", "abc.def"):
            self.assertNotIn(secret, line)

    def test_masks_websocket_session_query_in_uvicorn_logs(self):
        line = mask_secrets(
            "WebSocket /ws/market?access_token=test-socket-session HTTP/1.1"
        )
        self.assertNotIn("test-socket-session", line)
        self.assertIn("access_token=***", line)

    def test_busy_port_suggests_another(self):
        with socket.socket() as busy:
            busy.bind(("127.0.0.1", 0))
            busy.listen(1)
            port = busy.getsockname()[1]
            self.assertFalse(port_available("127.0.0.1", port))
            suggestion = suggest_free_port("127.0.0.1", port)
            self.assertIsNotNone(suggestion)
            self.assertNotEqual(suggestion, port)

    def test_first_run_creates_config_and_cli_port_is_not_saved(self):
        with tempfile.TemporaryDirectory() as directory:
            settings = load_settings(directory, port=4555)
            self.assertEqual(settings.runtime.port, 4555)
            self.assertEqual(settings.raw["port"], 3000)
            self.assertEqual(settings.launcher["language"], "vi")
            self.assertEqual(settings.runtime.users_db.parent, Path(directory))
            settings.update(language="en")
            self.assertEqual(load_settings(directory).launcher["language"], "en")

    def test_dictionaries_share_keys(self):
        self.assertEqual(set(STRINGS["vi"]), set(STRINGS["en"]))
        self.assertEqual(
            Translator("xx")("button.start"), STRINGS["vi"]["button.start"]
        )


if __name__ == "__main__":
    unittest.main()
