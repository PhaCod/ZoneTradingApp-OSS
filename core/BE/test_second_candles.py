import unittest
from unittest.mock import patch

from fastapi import HTTPException
from BE.app import candles, _second_candle_cache, read_second_candle_block
from BE.second_candles import aggregate_tick_candles


def tick(ms, bid):
    return {"time_msc": ms, "bid": bid}


class SecondCandlesTests(unittest.TestCase):
    def setUp(self):
        _second_candle_cache.clear()

    def test_aggregates_real_ticks_at_exact_boundaries_without_filling_gaps(self):
        result = aggregate_tick_candles([
            tick(1000, 10), tick(1000, 12), tick(29999, 9), tick(30000, 11),
            tick(60000, 0), tick(60001, float("nan")), tick(90000, 13), tick(120000, 99),
        ], 30, 0, 120000)
        self.assertEqual(result, [
            {"time": 0, "open": 10, "high": 12, "low": 9, "close": 9, "volume": 3},
            {"time": 30, "open": 11, "high": 11, "low": 11, "close": 11, "volume": 1},
            {"time": 90, "open": 13, "high": 13, "low": 13, "close": 13, "volume": 1},
        ])

    def test_all_second_intervals_align_to_epoch(self):
        for seconds in (1, 5, 15, 30):
            bars = aggregate_tick_candles([tick(65001, 10), tick(65999, 11)], seconds, 65000, 66000)
            self.assertEqual(bars[0]["time"], 65 // seconds * seconds)
            self.assertEqual(bars[0]["close"], 11)
        self.assertEqual(aggregate_tick_candles([], 30, 0, 60000), [])

    @patch("BE.app.resolve_symbol", return_value="EURUSD")
    @patch("BE.app.fetch_rates_range_with_retry", return_value=[{"time": 0}, {"time": 60}])
    @patch("BE.app.mt5.copy_ticks_range", return_value=[tick(1000, 10), tick(29999, 12), tick(30000, 11), tick(59999, 13), tick(60000, 14), tick(90000, 999)])
    def test_range_excludes_future_ticks_even_when_terminal_includes_the_end(self, copy_ticks, _rates, _resolve):
        payload = candles("EURUSD", "30s", 1, 30000, 90000)
        self.assertEqual([bar["time"] for bar in payload["candles"]], [30, 60])
        self.assertEqual([bar["close"] for bar in payload["candles"]], [13, 14])
        self.assertEqual(copy_ticks.call_count, 1)
        # Range requests remain complete even when limit is smaller: history
        # loaders must not mark unreturned intervals as already downloaded.
        self.assertEqual(len(payload["candles"]), 2)

    @patch("BE.app.resolve_symbol", return_value="EURUSD")
    @patch("BE.app.fetch_rates_with_retry", return_value=[{"time": 0}, {"time": 60}])
    @patch("BE.app.mt5.copy_ticks_range", return_value=[tick(1000, 10), tick(30000, 11), tick(60000, 12), tick(90000, 13)])
    def test_latest_returns_the_requested_count_in_chronological_order(self, _copy, _rates, _resolve):
        payload = candles("EURUSD", "30s", 2, None, None)
        self.assertEqual([bar["time"] for bar in payload["candles"]], [60, 90])
        self.assertTrue(payload["candles"][0]["timestamp"].endswith("+00:00"))

    @patch("BE.app.resolve_symbol", return_value="EURUSD")
    @patch("BE.app.fetch_rates_range_with_retry", return_value=[{"time": 0}, {"time": 259200}])
    @patch("BE.app.mt5.copy_ticks_range", side_effect=[[tick(1000, 10)], [tick(259200001, 11)]])
    def test_skips_empty_weekend_blocks(self, copy_ticks, _rates, _resolve):
        bars = candles("EURUSD", "30s", 100, 0, 259260000)["candles"]
        self.assertEqual([bar["time"] for bar in bars], [0, 259200])
        self.assertEqual(copy_ticks.call_count, 2)

    @patch("BE.app.resolve_symbol", return_value="EURUSD")
    @patch("BE.app.fetch_rates_range_with_retry", side_effect=[[], [{"time": 0}]])
    @patch("BE.app.mt5.copy_ticks_range", return_value=[tick(1000, 10), tick(30000, 11)])
    def test_scrolling_a_closed_session_can_find_preceding_real_candles(self, _copy, _rates, _resolve):
        bars = candles("EURUSD", "30s", 100, 86400000, 86460000)["candles"]
        self.assertEqual([bar["time"] for bar in bars], [0, 30])

    @patch("BE.app.mt5.copy_ticks_range", return_value=[tick(1000, 10)])
    def test_completed_blocks_are_shared_between_charts_without_another_terminal_call(self, copy_ticks):
        first = read_second_candle_block("EURUSD", 30, 0, 60000)
        second = read_second_candle_block("EURUSD", 30, 0, 60000)
        self.assertEqual(first, second)
        self.assertEqual(copy_ticks.call_count, 1)

    @patch("BE.app.resolve_symbol", return_value="EURUSD")
    @patch("BE.app.fetch_rates_range_with_retry", return_value=[{"time": 3000}, {"time": 3060}])
    @patch("BE.app.mt5.copy_ticks_range", return_value=[tick(3000001, 10), tick(3060001, 11)])
    def test_strict_indicator_range_does_not_download_ticks_from_the_start_of_the_hour(self, copy_ticks, _rates, _resolve):
        candles("EURUSD", "30s", 11, 3000000, 3300000, True)
        self.assertEqual(copy_ticks.call_args.args[1].timestamp(), 3000)
        self.assertEqual(copy_ticks.call_args.args[2].timestamp(), 3300)

    @patch("BE.app.resolve_symbol", return_value="EURUSD")
    @patch("BE.app.fetch_rates_with_retry", return_value=[{"time": 0}])
    @patch("BE.app.mt5.copy_ticks_range", return_value=None)
    def test_missing_tick_history_is_reported_as_an_error(self, _copy, _rates, _resolve):
        with self.assertRaises(HTTPException) as error:
            candles("EURUSD", "30s", 100, None, None)
        self.assertEqual(error.exception.status_code, 503)

    def test_rejects_incomplete_ranges(self):
        for start, end in ((0, None), (None, 1000), (1000, 1000)):
            with self.assertRaises(HTTPException) as error:
                candles("EURUSD", "30s", 100, start, end)
            self.assertEqual(error.exception.status_code, 400)


if __name__ == "__main__":
    unittest.main()
