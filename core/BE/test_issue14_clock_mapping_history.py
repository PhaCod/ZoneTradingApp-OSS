"""Issue #14 tests & benchmark matrix: Multi-Timezone BrokerClock (negative UTC & US/EU DST),
multi-broker Symbol Mapping normalization, and Trade History accounting.
"""

from __future__ import annotations

from datetime import datetime, timezone
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

import numpy as np

from BE.broker_clock import BrokerClock, UtcMt5
from BE.instance_history import read_instance_history
from BE.symbol_mapping import normalize_base_symbol, suggest


def _stamp(iso: str) -> float:
    return datetime.fromisoformat(iso).timestamp()


class Issue14BrokerClockTests(unittest.TestCase):
    def test_observe_supports_negative_and_positive_utc_offsets_and_ignores_stale_quotes(self):
        now = _stamp("2026-06-15T14:00:00+00:00")
        cases = [
            ("US-West-Broker", -8 * 3600),
            ("US-East-Broker", -5 * 3600),
            ("US-EDT-Broker", -4 * 3600),
            ("UTC-Broker", 0),
            ("EU-Broker", 2 * 3600),
            ("VN-Broker", 7 * 3600),
        ]
        for identity, expected_offset in cases:
            with self.subTest(identity=identity, offset=expected_offset):
                clock = BrokerClock("auto")
                clock.observe(now + expected_offset + 0.2, now, identity)
                self.assertEqual(clock.mode, f"fixed:{expected_offset}")
                self.assertEqual(clock.offset(now), expected_offset)
                self.assertAlmostEqual(clock.to_utc(now + expected_offset + 0.2), now + 0.2, places=6)
                self.assertAlmostEqual(clock.to_utc(clock.to_server(now)), now, places=6)

        # Stale weekend quote (-48h) must NOT be misclassified as a negative UTC offset
        stale_clock = BrokerClock("auto")
        stale_clock.observe(now - 2 * 86400, now, "SomeBroker")
        self.assertEqual(stale_clock.mode, "UTC")

    def test_us_and_eu_dst_transitions_roundtrip_with_zero_drift(self):
        # US DST 2026: spring-forward Mar 8, fall-back Nov 1
        us_cases = [
            ("America/New_York", "2026-03-07T12:00:00+00:00", -5),
            ("America/New_York", "2026-03-09T12:00:00+00:00", -4),
            ("America/New_York", "2026-10-31T12:00:00+00:00", -4),
            ("America/New_York", "2026-11-02T12:00:00+00:00", -5),
            ("ny-close", "2026-03-07T12:00:00+00:00", 2),
            ("ny-close", "2026-03-09T12:00:00+00:00", 3),
            ("ny-close", "2026-11-02T12:00:00+00:00", 2),
        ]
        # EU DST 2026: spring-forward Mar 29, fall-back Oct 25
        eu_cases = [
            ("Europe/London", "2026-03-28T12:00:00+00:00", 0),
            ("Europe/London", "2026-03-30T12:00:00+00:00", 1),
            ("Europe/London", "2026-10-24T12:00:00+00:00", 1),
            ("Europe/London", "2026-10-26T12:00:00+00:00", 0),
            ("eu-close", "2026-03-28T12:00:00+00:00", 2),
            ("eu-close", "2026-03-30T12:00:00+00:00", 3),
            ("eu-close", "2026-10-24T12:00:00+00:00", 3),
            ("eu-close", "2026-10-26T12:00:00+00:00", 2),
        ]
        for policy, iso, expected_hours in us_cases + eu_cases:
            with self.subTest(policy=policy, date=iso):
                clock = BrokerClock(policy)
                utc = _stamp(iso)
                self.assertEqual(clock.offset(utc), expected_hours * 3600)
                self.assertEqual(clock.to_utc(clock.to_server(utc)), utc)

    def test_utc_mt5_shifts_numpy_rows_for_negative_offset_broker(self):
        utc = _stamp("2026-01-15T15:00:00+00:00")
        raw_est = int(utc - 5 * 3600)
        terminal = Mock()
        terminal.symbol_info_tick.return_value = None
        terminal.copy_rates_range.return_value = np.array(
            [(raw_est, 100.0)], dtype=[("time", "i8"), ("open", "f8")]
        )
        adapter = UtcMt5(terminal, policy="fixed:-18000")
        start = datetime.fromtimestamp(utc, timezone.utc)
        end = datetime.fromtimestamp(utc + 60, timezone.utc)
        rows = adapter.copy_rates_range("XAUUSD", 1, start, end)
        self.assertEqual(int(rows[0]["time"]), int(utc))
        self.assertEqual(int(terminal.copy_rates_range.call_args.args[2].timestamp()), raw_est)


class Issue14SymbolMappingNormalizationTests(unittest.TestCase):
    def test_normalize_base_symbol_strips_provider_and_broker_affixes(self):
        cases = [
            ("XAUUSD.raw", "XAUUSD"),
            ("mt5:XAUUSD.pro", "XAUUSD"),
            ("EURUSDm", "EURUSD"),
            ("BTCUSDc", "BTCUSD"),
            ("#US30", "US30"),
            ("US30m", "US30"),
            ("fx.EURUSD", "EURUSD"),
            ("GBPUSD-ecn2", "GBPUSD"),
            ("EURUSD", "EURUSD"),
            ("USDJPYfoo", "USDJPYfoo"),
        ]
        for raw, expected in cases:
            with self.subTest(raw=raw):
                self.assertEqual(normalize_base_symbol(raw), expected)

    def test_cross_broker_suggest_resolves_unique_and_keeps_ambiguous_safe(self):
        # Data broker uses XAUUSD.raw, trade broker uses XAUUSD.pro -> unique match
        res = suggest("XAUUSD.raw", ["XAUUSD.pro", "EURUSD.pro"])
        self.assertEqual(res["status"], "unique")
        self.assertEqual(res["symbol"], "XAUUSD.pro")

        # Data broker uses EURUSDm, trade broker uses fx.EURUSD -> unique match
        res2 = suggest("EURUSDm", ["fx.EURUSD", "fx.GBPUSD"])
        self.assertEqual(res2["status"], "unique")
        self.assertEqual(res2["symbol"], "fx.EURUSD")

        # Multiple variants on trade broker -> must remain ambiguous
        amb = suggest("XAUUSD.raw", ["XAUUSD.pro", "XAUUSDc"])
        self.assertEqual(amb["status"], "ambiguous")
        self.assertIsNone(amb["symbol"])


class Issue14TradeHistoryAccountingTests(unittest.TestCase):
    def test_scaled_in_vwap_and_proportional_commission_swap_fee_net_pnl(self):
        market = SimpleNamespace(
            DEAL_ENTRY_IN=0,
            DEAL_ENTRY_OUT=1,
            DEAL_ENTRY_INOUT=2,
            DEAL_ENTRY_OUT_BY=3,
            DEAL_TYPE_SELL=1,
            history_deals_get=Mock(
                return_value=[
                    # Scale-in entry 1: 0.4 lot @ 2000.0, open comm -2.0
                    SimpleNamespace(
                        ticket=1, entry=0, time=1700000000, symbol="XAUUSD", type=0,
                        volume=0.4, price=2000.0, commission=-2.0, swap=0.0, fee=0.0, profit=0.0,
                        position_id=900,
                    ),
                    # Scale-in entry 2: 0.6 lot @ 2010.0, open comm -3.0 -> VWAP = 2006.0, total open comm = -5.0
                    SimpleNamespace(
                        ticket=2, entry=0, time=1700000600, symbol="XAUUSD", type=0,
                        volume=0.6, price=2010.0, commission=-3.0, swap=0.0, fee=0.0, profit=0.0,
                        position_id=900,
                    ),
                    # Partial close 1: 0.5 lot @ 2020.0 -> alloc open comm = -2.5, close comm = -2.5 -> total = -5.0
                    SimpleNamespace(
                        ticket=3, entry=1, time=1700003600, symbol="XAUUSD", type=1,
                        volume=0.5, price=2020.0, commission=-2.5, swap=-1.2, fee=-0.3, profit=700.0,
                        position_id=900,
                    ),
                    # Partial close 2: 0.5 lot @ 2030.0 -> alloc open comm = -2.5, close comm = -2.5 -> total = -5.0
                    SimpleNamespace(
                        ticket=4, entry=1, time=1700007200, symbol="XAUUSD", type=1,
                        volume=0.5, price=2030.0, commission=-2.5, swap=-1.8, fee=-0.2, profit=1200.0,
                        position_id=900,
                    ),
                ]
            ),
        )
        rows = read_instance_history(market, limit=10)
        self.assertEqual(len(rows), 2)
        # Sorted newest first: ticket 4 then ticket 3
        c2, c1 = rows[0], rows[1]
        self.assertEqual(c1["entryPrice"], 2006.0)
        self.assertEqual(c2["entryPrice"], 2006.0)
        self.assertEqual(c1["commission"], -5.0)
        self.assertEqual(c2["commission"], -5.0)
        self.assertEqual(c1["swap"], -1.2)
        self.assertEqual(c1["fee"], -0.3)
        self.assertEqual(c1["netPnl"], 693.5)
        self.assertEqual(c2["swap"], -1.8)
        self.assertEqual(c2["fee"], -0.2)
        self.assertEqual(c2["netPnl"], 1193.0)


if __name__ == "__main__":
    unittest.main()
