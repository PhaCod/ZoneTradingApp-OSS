"""Instance history serialization uses fake records, never a terminal."""

import unittest
from types import SimpleNamespace
from unittest.mock import Mock

from BE.instance_history import read_instance_history


class InstanceHistoryTests(unittest.TestCase):
    def market(self, rows):
        return SimpleNamespace(
            DEAL_ENTRY_OUT=1,
            DEAL_ENTRY_OUT_BY=3,
            DEAL_ENTRY_INOUT=2,
            DEAL_TYPE_SELL=1,
            history_deals_get=Mock(return_value=rows),
        )

    def row(self, ticket, entry=1):
        return SimpleNamespace(
            ticket=ticket,
            entry=entry,
            time=1700000000 + ticket,
            symbol="EURUSD",
            type=1,
            volume=0.1,
            price=1.1,
            commission=-0.2,
            profit=2.0,
        )

    def test_closed_rows_are_sorted_limited_and_keep_the_existing_envelope(self):
        market = self.market([self.row(1), self.row(2, entry=0), self.row(3)])
        rows = read_instance_history(market, 1)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["id"], "3")
        self.assertEqual(rows[0]["side"], "LONG")
        self.assertEqual(rows[0]["realizedPnl"], 2.0)
        self.assertTrue(rows[0]["closedAt"].endswith("Z"))
        market.history_deals_get.assert_called_once()

    def test_exit_rows_take_entry_price_and_time_from_their_opening_deal(self):
        opening = SimpleNamespace(
            ticket=10,
            entry=0,
            time=1700000000,
            symbol="XAUUSD.prop",
            type=0,
            volume=0.5,
            price=2000.0,
            commission=0.0,
            profit=0.0,
            position_id=77,
        )
        closing = SimpleNamespace(
            ticket=11,
            entry=1,
            time=1700003600,
            symbol="XAUUSD.prop",
            type=1,
            volume=0.5,
            price=2010.0,
            commission=-1.0,
            profit=500.0,
            position_id=77,
        )
        [row] = read_instance_history(self.market([closing, opening]))
        self.assertEqual(row["side"], "LONG")
        self.assertEqual(row["entryPrice"], 2000.0)
        self.assertEqual(row["exitPrice"], 2010.0)
        self.assertEqual(row["openedAt"], "2023-11-14T22:13:20Z")
        self.assertEqual(row["closedAt"], "2023-11-14T23:13:20Z")

    def test_empty_history_and_unavailable_history_are_distinct(self):
        self.assertEqual(read_instance_history(self.market([])), [])
        with self.assertRaises(RuntimeError):
            read_instance_history(self.market(None))

    def test_invalid_limits_do_not_read_a_terminal(self):
        market = self.market([])
        for limit in (0, 1001):
            with self.assertRaises(ValueError):
                read_instance_history(market, limit)
        market.history_deals_get.assert_not_called()
