"""Connection failures use fake terminals, never a local MT5 installation."""

import os
import threading
import unittest
from unittest.mock import Mock, patch

from fastapi import HTTPException

from BE import app as bridge
from BE.mt5_connection import BackgroundConnection, DEFAULT_ENABLED_ENV, DESKTOP_ENV
from BE.market_data.mt5_provider import Mt5Provider


class DefaultConnectionTests(unittest.TestCase):
    def test_unconfigured_default_never_touches_mt5_even_on_repeated_requests(self):
        with patch.dict(
            os.environ, {DEFAULT_ENABLED_ENV: "false", DESKTOP_ENV: "1"}
        ), patch.object(bridge, "mt5", Mock()) as terminal:
            for _ in range(5):
                with self.assertRaises(HTTPException) as error:
                    bridge.symbols()
                self.assertEqual(error.exception.status_code, 503)
            self.assertFalse(Mt5Provider(bridge).available())
            terminal.terminal_info.assert_not_called()
            terminal.initialize.assert_not_called()

    def test_desktop_returns_pending_while_slow_initialize_runs_elsewhere(self):
        entered, release, finished = (threading.Event() for _ in range(3))
        threads = []

        def initialize(_path, **_kwargs):
            threads.append(threading.get_ident())
            entered.set()
            release.wait(3)
            return False

        connector = BackgroundConnection()
        original_run = connector._run

        def run(action):
            try:
                original_run(action)
            finally:
                finished.set()

        terminal = Mock(
            terminal_info=Mock(return_value=None),
            initialize=Mock(side_effect=initialize),
            last_error=Mock(return_value=(-10005, "fake timeout")),
        )
        with patch.dict(
            os.environ, {DEFAULT_ENABLED_ENV: "true", DESKTOP_ENV: "1"}
        ), patch.object(bridge, "mt5", terminal), patch.object(
            bridge, "_default_connection", connector
        ), patch.object(
            connector, "_run", run
        ):
            try:
                # This call owns the same non-reentrant lock as real endpoints.
                with self.assertRaises(HTTPException):
                    bridge.symbols()
                self.assertTrue(entered.wait(2))
                # UI/request callers can keep processing while initialize waits.
                for _ in range(5):
                    with self.assertRaises(HTTPException):
                        bridge.ensure_connection()
                terminal.initialize.assert_called_once()
                self.assertNotEqual(threads, [threading.get_ident()])
            finally:
                release.set()
                self.assertTrue(finished.wait(3))
            # A failed terminal is not hammered by polling clients.
            with self.assertRaises(HTTPException):
                bridge.ensure_connection()
            terminal.initialize.assert_called_once()

    def test_legacy_host_keeps_synchronous_explicit_connection(self):
        with patch.dict(
            os.environ, {DEFAULT_ENABLED_ENV: "true", DESKTOP_ENV: "0"}
        ), patch.object(
            bridge,
            "mt5",
            Mock(
                terminal_info=Mock(return_value=None),
                initialize=Mock(return_value=True),
                symbols_get=Mock(return_value=[]),
            ),
        ) as terminal:
            bridge.symbols()
            terminal.initialize.assert_called_once_with(bridge.MT5_PATH)


if __name__ == "__main__":
    unittest.main()
