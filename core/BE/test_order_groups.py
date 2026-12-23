"""Grid/cluster group tags with fake MT5 only; no test can reach a broker."""

import os
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import Mock, patch

import MetaTrader5 as constants
from pydantic import ValidationError

from BE.live_trading import LiveTrading, TradeInput
from BE.paper_broker import execute_paper, mark_book, new_book
from BE.priority_lock import PriorityLock


def body(**changes):
    return TradeInput(
        **{
            "requestId": "group-request-1",
            "login": 123,
            "server": "Test",
            "action": "place",
            "symbol": "XAUUSD",
            "side": "BUY",
            "quantity": 0.5,
            **changes,
        }
    )


class LiveGroupTests(unittest.TestCase):
    def setUp(self):
        state_dir = tempfile.TemporaryDirectory()
        self.addCleanup(state_dir.cleanup)
        patcher = patch.object(
            LiveTrading,
            "_break_even_storage_path",
            return_value=Path(state_dir.name) / "triggers.json",
        )
        patcher.start()
        self.addCleanup(patcher.stop)
        # Constants only; every terminal function is a mock.
        self.mt5 = NS(
            **{
                name: getattr(constants, name)
                for name in dir(constants)
                if name.startswith(("TRADE_", "ORDER_", "POSITION_", "SYMBOL_TRADE_"))
            }
        )
        info = NS(
            volume_min=0.01,
            volume_max=100,
            volume_step=0.01,
            trade_tick_size=0.01,
            point=0.01,
            trade_stops_level=0,
            filling_mode=3,
            trade_exemode=constants.SYMBOL_TRADE_EXECUTION_MARKET,
        )
        self.order = NS(
            ticket=77,
            symbol="XAUUSD",
            volume_current=1.0,
            type=constants.ORDER_TYPE_BUY_LIMIT,
            price_open=95.0,
            sl=90.0,
            tp=120.0,
            type_time=0,
            time_expiration=0,
            time_setup=int(time.time()),
            comment="ZoneT g:AB12",
        )
        self.mt5.account_info = Mock(
            return_value=NS(
                login=123, server="Test", trade_allowed=True, trade_expert=True
            )
        )
        self.mt5.terminal_info = Mock(
            return_value=NS(trade_allowed=True, tradeapi_disabled=False)
        )
        self.mt5.symbol_info = Mock(return_value=info)
        self.mt5.symbol_info_tick = Mock(
            return_value=NS(bid=100.0, ask=100.1, time_msc=int(time.time() * 1000))
        )
        self.mt5.positions_get = Mock(side_effect=lambda ticket=None: ())
        self.mt5.orders_get = Mock(
            side_effect=lambda ticket=None: tuple(
                row for row in (self.order,) if ticket is None or row.ticket == ticket
            )
        )
        self.mt5.order_check = Mock(return_value=NS(retcode=0, comment="OK"))
        self.mt5.order_send = Mock(
            return_value=NS(
                retcode=constants.TRADE_RETCODE_DONE,
                order=78,
                deal=0,
                volume=0.5,
                price=95.0,
                comment="Done",
            )
        )
        self.mt5.last_error = Mock(return_value=(0, "OK"))
        db_dir = tempfile.TemporaryDirectory()
        self.addCleanup(db_dir.cleanup)
        db_env = patch.dict(
            os.environ, {"OPENCHARTS_USERS_DB": str(Path(db_dir.name) / "users.sqlite3")}
        )
        db_env.start()
        self.addCleanup(db_env.stop)
        self.trading = LiveTrading(
            self.mt5,
            PriorityLock(),
            lambda: None,
            lambda symbol: symbol,
            lambda info: {"login": info.login, "server": info.server},
            lambda rows: [{"id": str(row.ticket)} for row in rows],
            str,
        )

    def test_group_is_sent_in_the_mt5_comment(self):
        self.trading.execute(body(kind="LIMIT", price=95, group="AB12"))
        request = self.mt5.order_send.call_args.args[0]
        self.assertEqual(request["comment"], "ZoneT g:AB12")
        self.assertLessEqual(len(request["comment"]), 31)

    def test_untagged_orders_keep_the_original_comment(self):
        self.trading.execute(body(kind="LIMIT", price=95))
        self.assertEqual(self.mt5.order_send.call_args.args[0]["comment"], "ZoneT")

    def test_invalid_groups_are_rejected_before_any_broker_call(self):
        for group in ("", "with space", "TOO-LONG-1", "abcdefghi"):
            with self.assertRaises(ValidationError):
                body(group=group)
        self.mt5.order_send.assert_not_called()

    def test_pending_orders_expose_their_comment(self):
        orders = self.trading.orders((123, "Test"))
        self.assertEqual(orders[0]["comment"], "ZoneT g:AB12")


class PaperGroupTests(unittest.TestCase):
    instrument = {"minLot": 0.01, "lotStep": 0.01, "maxLot": 10, "valuePerPrice": 100}

    def paper(self, **changes):
        return body(login=1, server="ZoneTrading Paper", **changes)

    def test_paper_orders_and_filled_positions_keep_the_group(self):
        book = new_book()
        quote = {"bid": 100.0, "ask": 100.1}
        execute_paper(
            book,
            self.paper(kind="LIMIT", price=99, group="G7"),
            quote,
            self.instrument,
        )
        self.assertEqual(book["orders"][0]["comment"], "Paper trade g:G7")
        mark_book(book, {"XAUUSD": {"bid": 98.9, "ask": 99.0}})
        self.assertEqual(book["positions"][0]["comment"], "Paper trade g:G7")
        self.assertEqual(book["positions"][0]["swap"], 0)

    def test_untagged_paper_orders_keep_the_default_comment(self):
        book = new_book()
        execute_paper(
            book,
            self.paper(requestId="group-request-2"),
            {"bid": 100.0, "ask": 100.1},
            self.instrument,
        )
        self.assertEqual(book["positions"][0]["comment"], "Paper trade")


if __name__ == "__main__":
    unittest.main()
