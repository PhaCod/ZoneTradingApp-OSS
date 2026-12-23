"""Second candles are aggregated in the worker so only candles cross the IPC."""

import os
import unittest
from unittest.mock import patch

from tests import fake_mt5
from zonetrading_server.mt5.worker import WorkerError, WorkerService

TICKS = [
    {"time_msc": 1_700_000_000_100, "bid": 10.0},
    {"time_msc": 1_700_000_010_000, "bid": 12.0},
    {"time_msc": 1_700_000_029_999, "bid": 9.0},
    {"time_msc": 1_700_000_030_000, "bid": 11.0},
    {"time_msc": 1_700_000_090_000, "bid": 50.0},
]


class WorkerTickCandleTests(unittest.TestCase):
    def setUp(self):
        self.worker = WorkerService(fake_mt5, "test")
        self.addCleanup(self.worker.shutdown)
        self.worker.initialize(os.path.abspath(__file__))
        patcher = patch.object(fake_mt5, "COPY_TICKS_ALL", -1, create=True)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_worker_returns_bounded_candles_instead_of_ticks(self):
        with patch.object(
            self.worker.mt5, "copy_ticks_range", return_value=TICKS, create=True
        ) as read:
            candles = self.worker.handle(
                {
                    "id": 1,
                    "method": "tick_candles",
                    "params": {
                        "symbol": "EURUSD",
                        "seconds": 30,
                        "start_ms": 1_700_000_000_000,
                        "end_ms": 1_700_000_060_000,
                    },
                }
            )["result"]
        self.assertEqual(read.call_args.args[0], "EURUSD")
        self.assertEqual(
            candles,
            [
                {
                    "time": 1_699_999_980,
                    "open": 10.0,
                    "high": 10.0,
                    "low": 10.0,
                    "close": 10.0,
                    "volume": 1,
                },
                {
                    "time": 1_700_000_010,
                    "open": 12.0,
                    "high": 12.0,
                    "low": 9.0,
                    "close": 11.0,
                    "volume": 3,
                },
            ],
        )

    def test_missing_tick_history_is_a_worker_error(self):
        with patch.object(
            self.worker.mt5, "copy_ticks_range", return_value=None, create=True
        ):
            with self.assertRaises(WorkerError):
                self.worker.tick_candles("EURUSD", 30, 0, 60_000)


if __name__ == "__main__":
    unittest.main()
