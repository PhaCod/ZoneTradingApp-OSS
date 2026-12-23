"""Native-shaped positional initialize and fail-closed worker identity checks."""

import os
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from tests import fake_mt5
from tests.test_mt5_worker import instance
from zonetrading_server.mt5 import manager
from zonetrading_server.mt5.worker import WorkerError, WorkerService


class WorkerIdentityTests(unittest.TestCase):
    def test_batch_subscribes_secondary_symbol_before_reading_even_a_stale_tick(self):
        self.worker = WorkerService(fake_mt5, "test")
        self.worker.initialize(os.path.abspath(__file__))
        self.addCleanup(self.worker.shutdown)
        original = fake_mt5.symbol_info("EURUSD")
        with patch.object(
            fake_mt5, "symbol_info", return_value=original._replace(visible=False)
        ), patch.object(fake_mt5, "symbol_select", return_value=True) as select:
            self.assertIn("EURUSD", self.worker.ticks(["EURUSD"]))
            self.assertIn("EURUSD", self.worker.ticks(["EURUSD"]))
            select.assert_called_once_with("EURUSD", True)
            self.worker.initialize(os.path.abspath(__file__))
            self.worker.ticks(["EURUSD"])
            self.assertEqual(select.call_count, 2)

    def setUp(self):
        self.worker = WorkerService(fake_mt5, "test")
        self.addCleanup(self.worker.shutdown)
        self.path = os.path.abspath(__file__)

    def test_clock_follows_a_renamed_default_symbol(self):
        renamed = fake_mt5.SymbolInfo(
            "XAUUSD.prop", False, 2, 0.01, "Gold", "Metals\\XAUUSD.prop"
        )
        euro = fake_mt5.symbol_info("EURUSD")
        with patch.object(
            fake_mt5, "symbols_get", return_value=(euro, renamed)
        ), patch.object(fake_mt5, "symbol_select", return_value=True) as select:
            self.worker.initialize(self.path)
        self.assertEqual(self.worker.mt5.default_symbol, "XAUUSD.prop")
        select.assert_called_with("XAUUSD.prop", True)

    def test_clock_uses_a_market_watch_symbol_without_gold(self):
        with patch.object(
            fake_mt5, "symbols_get", return_value=(fake_mt5.symbol_info("EURUSD"),)
        ), patch.object(fake_mt5, "symbol_select", return_value=True):
            self.worker.initialize(self.path)
        self.assertEqual(self.worker.mt5.default_symbol, "EURUSD")

    def test_clock_keeps_the_default_symbol_when_it_exists(self):
        with patch.dict(os.environ, {"MT5_SYMBOL": "EURUSD"}):
            self.worker.initialize(self.path)
        self.assertEqual(self.worker.mt5.default_symbol, "EURUSD")

    def test_initialize_and_reconnect_both_pass_executable_positionally(self):
        with patch.object(
            fake_mt5, "initialize", wraps=fake_mt5.initialize
        ) as initialize:
            self.worker.initialize(self.path, portable=True)
            fake_mt5.shutdown()
            self.worker.ensure()
        self.assertEqual(initialize.call_count, 2)
        for call in initialize.call_args_list:
            self.assertEqual(call.args, (self.path,))
            self.assertNotIn("path", call.kwargs)
            self.assertTrue(call.kwargs["portable"])

    def test_wrong_terminal_cannot_read_trade_or_retry_against_default(self):
        native_initialize = fake_mt5.initialize

        def wrong_terminal(path, **options):
            return native_initialize("C:/Wrong MT5/terminal64.exe", **options)

        with patch.object(
            fake_mt5, "initialize", side_effect=wrong_terminal
        ) as initialize:
            with self.assertRaises(WorkerError) as error:
                self.worker.initialize(self.path)
            self.assertEqual(error.exception.code, "terminal_mismatch")
            self.assertIsNone(self.worker.options)
            with self.assertRaises(WorkerError):
                self.worker.mt5_call("order_check", args=[{}])
            self.assertEqual(initialize.call_count, 1)
        self.assertIsNone(fake_mt5.terminal_info())

    def test_poll_detects_a_changed_terminal_and_same_login_on_another_server(self):
        for change in ("terminal", "server"):
            self.worker.initialize(
                self.path,
                login=1001,
                password=fake_mt5.GOOD_PASSWORD,
                server="Fake-Demo",
            )
            if change == "terminal":
                fake_mt5._state["path"] = "C:/Other MT5"
                with self.assertRaises(WorkerError) as error:
                    self.worker.status()
                self.assertEqual(error.exception.code, "terminal_mismatch")
            else:
                account = fake_mt5.account_info()._replace(server="Other-Demo")
                with patch.object(fake_mt5, "account_info", return_value=account):
                    with self.assertRaises(WorkerError) as error:
                        self.worker.ensure()
                self.assertEqual(error.exception.code, "auth_failed")
            self.assertIsNone(self.worker.options)

    def test_supervisor_never_restarts_a_worker_bound_to_the_wrong_terminal(self):
        attempts = []

        def fail(_instance):
            attempts.append(1)
            raise manager.remote_error("terminal_mismatch", "wrong terminal")

        handle = manager.WorkerHandle(instance(), lambda _instance: None, fail)
        self.addCleanup(handle.stop)
        handle.start()
        deadline = time.monotonic() + 3
        while handle.running and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertEqual(handle.state.status, manager.ERROR)
        self.assertEqual(handle.state.restarts, 0)
        self.assertEqual(len(attempts), 1)

    def test_portable_cannot_use_an_existing_terminals_data_folder(self):
        self.worker.initialize(self.path, portable=True)
        terminal = SimpleNamespace(**fake_mt5.terminal_info()._asdict())
        terminal.data_path = "C:/Other MT5 private data"
        with patch.object(fake_mt5, "terminal_info", return_value=terminal):
            with self.assertRaises(WorkerError) as error:
                self.worker.ensure()
        self.assertEqual(error.exception.code, "terminal_mismatch")
        self.assertIsNone(self.worker.options)


if __name__ == "__main__":
    unittest.main()
