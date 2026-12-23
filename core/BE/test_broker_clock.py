from collections import namedtuple
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch
import numpy as np
from BE.broker_clock import BrokerClock, UtcMt5


def stamp(iso):
    return datetime.fromisoformat(iso).timestamp()


class BrokerClockTests(TestCase):
    def test_icmarkets_raw_epoch_three_hours_ahead_is_utc_after_conversion(self):
        now = stamp("2026-10-26T16:43:00+00:00")
        clock = BrokerClock()
        clock.observe(now + 10800 + 0.25, now, "ICMarketsSC-Demo")
        self.assertEqual(clock.mode, "ny-close")
        self.assertEqual(clock.to_utc(now + 10800 + 0.25), now + 0.25)

    def test_historical_dst_and_query_bounds_are_inverse_including_us_europe_transition_weeks(self):
        clock = BrokerClock("ny-close")
        for iso, hours in [("2026-01-15T12:00:00+00:00", 2), ("2026-03-10T12:00:00+00:00", 3), ("2026-10-26T12:00:00+00:00", 3), ("2026-11-10T12:00:00+00:00", 2)]:
            with self.subTest(date=iso):
                utc = stamp(iso)
                self.assertEqual(clock.offset(utc), hours * 3600)
                self.assertEqual(clock.to_utc(clock.to_server(utc)), utc)

    def test_normal_utc_is_not_shifted_and_weekend_quotes_do_not_imply_negative_offsets(self):
        now = stamp("2026-10-26T12:00:00+00:00")
        clock = BrokerClock()
        clock.observe(now - 1, now, "AlreadyUTC")
        self.assertEqual(clock.to_utc(now), now)
        clock.observe(now - 2 * 86400, now, "Other")
        self.assertEqual(clock.mode, "UTC")
        clock.observe(now - 2 * 86400, now, "ICMarketsSC-Demo")
        self.assertEqual(clock.mode, "ny-close")

    def test_adapter_converts_rows_request_bounds_live_ticks_and_deal_times_consistently(self):
        utc = stamp("2026-10-26T12:00:00+00:00")
        raw = utc + 10800
        Tick = namedtuple("Tick", "time time_msc bid ask last volume")
        terminal = Mock()
        terminal.symbol_info_tick.return_value = Tick(int(raw), int(raw * 1000 + 123), 100, 101, 0, 1)
        terminal.account_info.return_value = SimpleNamespace(company="IC Markets", server="ICMarketsSC-Demo")
        terminal.copy_rates_range.return_value = np.array([(int(raw), 100)], dtype=[("time", "i8"), ("open", "f8")])
        terminal.copy_ticks_range.return_value = np.array([(int(raw), int(raw * 1000 + 123), 100)], dtype=[("time", "i8"), ("time_msc", "i8"), ("bid", "f8")])
        terminal.history_deals_get.return_value = (Tick(int(raw), int(raw * 1000), 100, 101, 0, 1),)
        adapter = UtcMt5(terminal, policy="ny-close")
        start = datetime.fromtimestamp(utc, timezone.utc)
        end = datetime.fromtimestamp(utc + 60, timezone.utc)
        with patch("BE.broker_clock.time.time", return_value=utc):
            self.assertEqual(adapter.symbol_info_tick("XAUUSD").time_msc, int(utc * 1000 + 123))
            self.assertEqual(int(adapter.copy_rates_range("XAUUSD", 1, start, end)[0]["time"]), int(utc))
            self.assertEqual(terminal.copy_rates_range.call_args.args[2].timestamp(), raw)
            self.assertEqual(int(adapter.copy_ticks_range("XAUUSD", start, end, 0)[0]["time_msc"]), int(utc * 1000 + 123))
            self.assertEqual(adapter.history_deals_get(start, end)[0].time, int(utc))
