import unittest
from datetime import timezone
from unittest.mock import patch

from BE.replay_ticks import adjacent_tick, serialize_ticks
from BE.app import (
    _replay_tick_cache,
    _ws_chart_poll_ms,
    _ws_last_chart_poll,
    candles,
    due_chart_clients,
    normalize_chart_poll_ms,
    read_replay_ticks,
    replay_adjacent_tick,
    replay_ticks,
)
from fastapi import HTTPException


def row(time_ms, bid=100):
    return {"time_msc": time_ms, "bid": bid, "ask": bid + 1, "last": 0, "volume": 0}


class ReplayTicksTests(unittest.TestCase):
    def setUp(self):
        _replay_tick_cache.clear()
        _ws_chart_poll_ms.clear()
        _ws_last_chart_poll.clear()

    def test_chart_poll_rate_is_bounded_and_legacy_clients_keep_default(self):
        self.assertEqual(normalize_chart_poll_ms(250), 250)
        self.assertEqual(normalize_chart_poll_ms(10), 100)
        self.assertEqual(normalize_chart_poll_ms(10_000), 1_000)
        self.assertEqual(normalize_chart_poll_ms(True), 100)
        self.assertEqual(normalize_chart_poll_ms(None), 100)

    def test_chart_poll_fetches_only_symbols_for_connections_due_to_update(self):
        mobile, desktop = object(), object()
        _ws_chart_poll_ms.update({mobile: 250, desktop: 100})
        _ws_last_chart_poll.update({mobile: 10, desktop: 10})
        clients = [
            (mobile, ({"EURUSD"}, set())),
            (desktop, ({"XAUUSD"}, set())),
        ]

        due, symbols = due_chart_clients(clients, 10.11)
        self.assertEqual([client for client, _ in due], [desktop])
        self.assertEqual(symbols, {"XAUUSD"})

        due, symbols = due_chart_clients(clients, 10.25)
        self.assertEqual({client for client, _ in due}, {mobile, desktop})
        self.assertEqual(symbols, {"EURUSD", "XAUUSD"})

    def test_retains_ticks_at_same_millisecond_and_excludes_end(self):
        ticks = serialize_ticks([row(1000), row(1000, 102), row(1001), row(1002)], 1000, 1002)
        self.assertEqual([(t["timeMs"], t["sequence"]) for t in ticks], [(1000, 0), (1000, 1), (1001, 0)])
        self.assertEqual(adjacent_tick(ticks, 1000, 1, 0)["bid"], 102)
        self.assertEqual(adjacent_tick(ticks, 1000, -1, 1)["bid"], 100)
        self.assertEqual(adjacent_tick(ticks, 1000, 1, None)["timeMs"], 1001)

    def test_empty_sessions_and_invalid_quotes_are_not_synthesized(self):
        self.assertEqual(serialize_ticks([row(1000, 0)], 0, 2000), [])
        self.assertIsNone(adjacent_tick([], 1000, 1, None))

    @patch("BE.app.mt5.copy_ticks_range", return_value=[row(999), row(1000), row(1001), row(1002)])
    def test_reads_exact_utc_windows(self, copy_range):
        self.assertEqual(len(read_replay_ticks("XAUUSD", 1000, 1002)), 2)
        args = copy_range.call_args.args
        self.assertEqual(args[1].tzinfo, timezone.utc)
        self.assertAlmostEqual(args[1].timestamp(), 1.0)
        self.assertAlmostEqual(args[2].timestamp(), 2.0)

    @patch("BE.app.mt5.copy_ticks_range", return_value=None)
    def test_mt5_failure_is_an_error(self, _copy_range):
        with self.assertRaises(HTTPException) as error:
            read_replay_ticks("XAUUSD", 1000, 2000)
        self.assertEqual(error.exception.status_code, 503)

    def test_rejects_unbounded_windows(self):
        with self.assertRaises(HTTPException):
            replay_ticks("XAUUSD", 0, 60_001)

    @patch("BE.app.resolve_symbol", return_value="XAUUSDc")
    @patch("BE.app.mt5.copy_ticks_from", return_value=[row(1000), row(1000, 102), row(2000)])
    def test_next_tick_keeps_same_millisecond_sequence(self, _copy_from, _resolve):
        result = replay_adjacent_tick("XAUUSD", 1000, 1, 0, 0, 5000)
        self.assertEqual(result["tick"]["bid"], 102)

    @patch("BE.app.resolve_symbol", return_value="XAUUSDc")
    @patch("BE.app.read_replay_ticks", side_effect=[[], [], [{"timeMs": 1000, "sequence": 0}]])
    def test_previous_tick_crosses_empty_market_sessions(self, read_ticks, _resolve):
        result = replay_adjacent_tick("XAUUSD", 10_000_000, -1, None, 0, 20_000_000)
        self.assertEqual(result["tick"]["timeMs"], 1000)
        self.assertEqual(read_ticks.call_count, 3)

    @patch("BE.app.resolve_symbol", return_value="XAUUSDc")
    @patch("BE.app.read_replay_ticks", return_value=[{"timeMs": 1000}])
    def test_warm_minute_bypasses_mt5_and_history_lock(self, read_ticks, resolve):
        first = replay_ticks("XAUUSD", 0, 60_000)
        with patch("BE.app._mt5_lock") as lock:
            second = replay_ticks("XAUUSD", 0, 60_000)
            lock.__enter__.assert_not_called()
        self.assertIs(first, second)
        read_ticks.assert_called_once()
        resolve.assert_called_once()

    @patch("BE.app.resolve_symbol", return_value="XAUUSDc")
    @patch("BE.app.read_replay_ticks", return_value=[{"timeMs": 1000}])
    @patch("BE.app.time.time", return_value=0)
    @patch("BE.app.time.monotonic", return_value=10)
    def test_current_minutes_expire_quickly(self, monotonic, _time, read_ticks, _resolve):
        replay_ticks("XAUUSD", 0, 60_000)
        monotonic.return_value = 12
        replay_ticks("XAUUSD", 0, 60_000)
        self.assertEqual(read_ticks.call_count, 2)

    @patch("BE.app.REPLAY_CACHE_MINUTES", 2)
    @patch("BE.app.resolve_symbol", return_value="XAUUSDc")
    @patch("BE.app.read_replay_ticks", return_value=[{"timeMs": 1000}])
    def test_minute_cache_is_bounded(self, _read_ticks, _resolve):
        for start in (0, 60_000, 120_000):
            replay_ticks("XAUUSD", start, start + 60_000)
        self.assertEqual(len(_replay_tick_cache), 2)
        self.assertNotIn(("XAUUSD", 0, 60_000), _replay_tick_cache)

    @patch("BE.app.resolve_symbol", return_value="XAUUSDc")
    @patch("BE.app.mt5.copy_ticks_from")
    def test_small_navigation_batch_grows_only_for_a_dense_second(self, copy_ticks, _resolve):
        copy_ticks.side_effect = [[row(1000)] * 256, [row(1000)] * 256 + [row(1001, 102)]]
        result = replay_adjacent_tick("XAUUSD", 1000, 1, 255, 0, 5000)
        self.assertEqual(result["tick"]["timeMs"], 1001)
        self.assertEqual([call.args[2] for call in copy_ticks.call_args_list], [256, 512])

    @patch("BE.app.resolve_symbol", return_value="XAUUSDc")
    @patch("BE.app.fetch_rates_range_with_retry", return_value=[{
        "time": 1, "open": 100, "high": 102, "low": 99, "close": 101, "tick_volume": 5,
    }])
    def test_small_valid_m1_range_does_not_fetch_extra_days(self, copy_rates, _resolve):
        result = candles("XAUUSD", "1m", 100, 1000, 61_000)
        self.assertEqual(len(result["candles"]), 1)
        copy_rates.assert_called_once()

    @patch("BE.app.resolve_symbol", return_value="XAUUSDc")
    @patch("BE.app.read_replay_ticks", return_value=[])
    @patch("BE.app._mt5_lock")
    def test_near_tick_window_has_priority_over_background(self, lock, _read_ticks, _resolve):
        replay_ticks("XAUUSD", 0, 5000)
        lock.foreground.assert_called_once()
        lock.__enter__.assert_not_called()
        lock.reset_mock()
        replay_ticks("XAUUSD", 5000, 10_000, priority="background")
        lock.foreground.assert_not_called()
        lock.__enter__.assert_called_once()


if __name__ == "__main__":
    unittest.main()
