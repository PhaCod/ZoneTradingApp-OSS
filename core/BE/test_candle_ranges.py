import unittest
from unittest.mock import patch
from fastapi import HTTPException
from BE.app import candles


def rate(timestamp):
    return {"time": timestamp, "open": 100, "high": 102, "low": 99, "close": 101, "tick_volume": 5}


class CandleRangeTests(unittest.TestCase):
    @patch("BE.app.resolve_symbol", return_value="XAUUSD")
    @patch("BE.app.fetch_rates_range_with_retry", return_value=[rate(0), rate(60), rate(120), rate(180)])
    def test_strict_range_is_exclusive_and_not_truncated_by_the_latest_limit(self, fetch, _resolve):
        result = candles("XAUUSD", "1m", 1, 60_000, 180_000, strict=True)
        self.assertEqual([bar["time"] for bar in result["candles"]], [60, 120])
        fetch.assert_called_once()

    @patch("BE.app.resolve_symbol", return_value="XAUUSD")
    @patch("BE.app.fetch_rates_range_with_retry", return_value=[])
    def test_strict_closed_ranges_do_not_substitute_bars_from_another_date(self, fetch, _resolve):
        for tf in ("1m", "30s"):
            with self.subTest(timeframe=tf):
                fetch.reset_mock()
                result = candles("XAUUSD", tf, 500, 86_400_000, 86_460_000, strict=True)
                self.assertEqual(result["candles"], [])
                fetch.assert_called_once()

    @patch("BE.app.resolve_symbol", return_value="XAUUSD")
    @patch("BE.app.mt5.last_error", return_value=(4401, "History is synchronizing"))
    @patch("BE.app.fetch_rates_range_with_retry", return_value=None)
    def test_terminal_failure_is_retryable_not_a_successfully_loaded_empty_range(self, _fetch, _error, _resolve):
        with self.assertRaises(HTTPException) as error:
            candles("XAUUSD", "1m", 500, 60_000, 120_000, strict=True)
        self.assertEqual(error.exception.status_code, 503)
        self.assertIn("synchronizing", error.exception.detail)

    @patch("BE.app.resolve_symbol", return_value="XAUUSD")
    @patch("BE.app.fetch_rates_range_with_retry", return_value=[rate(0)])
    @patch("BE.app.aggregate_h1_to_h4", return_value=[{"time": 0, "open": 100, "high": 102, "low": 99, "close": 101, "volume": 5}])
    def test_strict_h4_does_not_keep_an_outside_aggregate_when_the_requested_range_is_empty(self, _aggregate, _fetch, _resolve):
        self.assertEqual(candles("XAUUSD", "4h", 500, 50_000_000, 60_000_000, strict=True)["candles"], [])


if __name__ == "__main__":
    unittest.main()
