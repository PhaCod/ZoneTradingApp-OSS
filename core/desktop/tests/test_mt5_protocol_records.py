"""UTC-normalized native MT5 records must retain their fields across worker IPC."""

import json
import unittest
from types import SimpleNamespace

from BE.broker_clock import UtcMt5
from BE.mt5_instances import to_records
from zonetrading_server.mt5.protocol import to_plain
from zonetrading_server.mt5.worker import WorkerError, WorkerService


class NativeRecord:
    """Native MT5 structseq has _asdict, but unlike namedtuple no _replace."""

    def __init__(self, **values):
        self.__dict__.update(values)

    def _asdict(self):
        return vars(self).copy()


class ProtocolRecordTests(unittest.TestCase):
    def test_normalized_tick_keeps_numeric_bid_ask_and_utc_time(self):
        tick = NativeRecord(
            time=1800007200, time_msc=1800007200123, bid=2600.0, ask=2600.2
        )
        adapter = UtcMt5(SimpleNamespace(), policy="fixed:7200")
        normalized = adapter._record(tick)
        self.assertIsInstance(normalized, SimpleNamespace)
        wire = json.loads(json.dumps(to_plain(normalized)))
        decoded = to_records(wire)
        self.assertEqual(decoded.bid, 2600.0)
        self.assertEqual(decoded.ask, 2600.2)
        self.assertEqual(decoded.time, 1800000000)
        self.assertEqual(decoded.time_msc, 1800000000123)

    def test_positions_orders_and_nested_records_keep_ticket_symbol_and_volume(self):
        adapter = UtcMt5(SimpleNamespace(), policy="UTC")
        position = adapter._record(
            NativeRecord(ticket=123, symbol="XAUUSD", volume=0.01, time=1800000000)
        )
        order = adapter._record(
            NativeRecord(
                ticket=456, symbol="XAUUSD", volume_current=0.01, time_setup=1800000000
            )
        )
        nested = SimpleNamespace(positions=(position,), orders=[order], missing=None)
        decoded = to_records(json.loads(json.dumps(to_plain(nested))))
        self.assertEqual(decoded.positions[0].ticket, 123)
        self.assertEqual(decoded.positions[0].symbol, "XAUUSD")
        self.assertEqual(decoded.positions[0].volume, 0.01)
        self.assertEqual(decoded.orders[0].ticket, 456)
        self.assertEqual(decoded.orders[0].volume_current, 0.01)
        self.assertIsNone(decoded.missing)

    def test_real_native_structseq_shapes_when_package_is_available(self):
        try:
            import MetaTrader5 as mt5
        except ImportError:
            self.skipTest("Native MT5 module is Windows-only")
        adapter = UtcMt5(SimpleNamespace(), policy="UTC")
        for name in ("Tick", "TradePosition", "TradeOrder"):
            with self.subTest(record=name):
                record_type = getattr(mt5, name)
                original = record_type(
                    tuple(0 for _ in range(record_type.n_sequence_fields))
                )
                expected = original._asdict()
                decoded = to_plain(adapter._record(original))
                self.assertIsInstance(decoded, dict)
                self.assertEqual(decoded, expected)

    def test_order_check_preserves_native_error_before_another_rpc_overwrites_it(self):
        service = WorkerService.__new__(WorkerService)
        service.ensure = lambda: True
        service.raw = SimpleNamespace(last_error=lambda: (-2, "Invalid request"))
        service.mt5 = SimpleNamespace(order_check=lambda request: None)
        with self.assertRaises(WorkerError) as error:
            service.mt5_call("order_check", [{"symbol": "TEST"}])
        self.assertEqual(error.exception.code, "order_check_failed")
        self.assertIn("Invalid request", str(error.exception))

    def test_real_native_trade_calls_do_not_receive_empty_keyword_arguments(self):
        try:
            import MetaTrader5 as mt5
        except ImportError:
            self.skipTest("Native MT5 module is Windows-only")
        service = WorkerService.__new__(WorkerService)
        service.ensure = lambda: True
        service.raw = mt5
        service.mt5 = mt5
        # Invalid volume is rejected by the C argument parser, before any IPC
        # or broker call. No initialize and no valid trade request are used.
        request = {"symbol": "TEST", "volume": "invalid"}
        for function in ("order_check", "order_send"):
            with self.subTest(function=function):
                try:
                    result = service.mt5_call(function, [request], {})
                except WorkerError as error:
                    self.assertEqual(function, "order_check")
                    self.assertIn("volume", str(error).lower())
                else:
                    self.assertIsNone(result)
                    self.assertIn("volume", str(mt5.last_error()).lower())

    def test_explicit_native_keyword_arguments_are_preserved(self):
        service = WorkerService.__new__(WorkerService)
        service.ensure = lambda: True
        service.mt5 = SimpleNamespace(positions_get=lambda *, ticket: [ticket])
        self.assertEqual(
            service.mt5_call("positions_get", kwargs={"ticket": 123}), [123]
        )
