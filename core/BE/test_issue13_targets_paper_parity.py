"""Issue #13 tests: SQLite persistence for Partial TP/BE, Market/Pending/Hedging fixes & Paper Broker parity."""

from __future__ import annotations

import os
import sqlite3
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import Mock, patch

import MetaTrader5 as constants
from fastapi import HTTPException

from BE.live_trading import LiveTrading, PartialTargetInput, TradeInput
from BE.paper_broker import execute_paper, mark_book, new_book
from BE.priority_lock import PriorityLock


class Issue13LiveTargetsPersistenceTests(unittest.TestCase):
    def setUp(self):
        self.state_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.state_dir.cleanup)
        self.db_path = Path(self.state_dir.name) / "issue13_users.sqlite3"
        self.json_path = Path(self.state_dir.name) / "be_triggers.json"
        self.patch_json = patch.object(
            LiveTrading, "_break_even_storage_path", return_value=self.json_path
        )
        self.patch_json.start()
        self.addCleanup(self.patch_json.stop)
        self.patch_db = patch.dict(
            os.environ, {"OPENCHARTS_USERS_DB": str(self.db_path)}
        )
        self.patch_db.start()
        self.addCleanup(self.patch_db.stop)

        self.mt5 = NS(
            **{
                name: getattr(constants, name)
                for name in dir(constants)
                if name.startswith(("TRADE_", "ORDER_", "POSITION_", "SYMBOL_TRADE_"))
            }
        )
        self.account = NS(login=123, server="Test", trade_allowed=True, trade_expert=True)
        self.info = NS(
            volume_min=0.05,
            volume_max=100.0,
            volume_step=0.01,
            trade_tick_size=0.05,
            point=0.01,
            trade_stops_level=0,
            filling_mode=3,
            trade_exemode=constants.SYMBOL_TRADE_EXECUTION_MARKET,
        )
        self.now = int(time.time())
        self.positions = []
        self.orders = []
        self.quote = NS(bid=100.0, ask=100.1, time_msc=int(time.time() * 1000))

        self.mt5.account_info = Mock(side_effect=lambda: self.account)
        self.mt5.terminal_info = Mock(
            return_value=NS(trade_allowed=True, tradeapi_disabled=False)
        )
        self.mt5.symbol_info = Mock(return_value=self.info)
        self.mt5.symbol_info_tick = Mock(side_effect=lambda _s: self.quote)
        self.mt5.positions_get = Mock(
            side_effect=lambda ticket=None, symbol=None: tuple(
                row
                for row in self.positions
                if (ticket is None or row.ticket == ticket)
                and (symbol is None or row.symbol == symbol)
            )
        )
        self.mt5.orders_get = Mock(
            side_effect=lambda ticket=None, symbol=None: tuple(
                row
                for row in self.orders
                if (ticket is None or row.ticket == ticket)
                and (symbol is None or row.symbol == symbol)
            )
        )
        self.mt5.order_check = Mock(return_value=NS(retcode=0, comment="OK"))
        self.mt5.order_send = Mock(
            return_value=NS(
                retcode=constants.TRADE_RETCODE_DONE,
                order=501,
                deal=601,
                volume=1.0,
                price=100.1,
                comment="Done",
            )
        )
        self.mt5.last_error = Mock(return_value=(0, "OK"))
        self.trading = self._new_trading()

    def _new_trading(self) -> LiveTrading:
        return LiveTrading(
            self.mt5,
            PriorityLock(),
            lambda: None,
            lambda s: s,
            lambda info: {"login": info.login, "server": info.server},
            lambda rows: [{"id": str(p.ticket)} for p in rows],
            lambda stamp: str(stamp),
        )

    def _body(self, **changes) -> TradeInput:
        return TradeInput(
            **{
                "requestId": f"req-{time.time_ns()}",
                "login": 123,
                "server": "Test",
                "action": "place",
                "symbol": "XAUUSD",
                "side": "BUY",
                "quantity": 1.0,
                **changes,
            }
        )

    def _db_count(self, table: str) -> int:
        with sqlite3.connect(self.db_path) as db:
            return int(db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0])

    def test_market_order_attaches_targets_persists_across_restart_and_executes(self):
        targets = [
            PartialTargetInput(id="tp1", price=105.0, quantity=0.4),
            PartialTargetInput(id="tp2", price=110.0, quantity=0.6),
        ]
        res = self.trading.execute(
            self._body(requestId="mkt-tp-1", kind="MARKET", takeProfit=120.0, targets=targets)
        )
        self.assertEqual(res["order"], "501")
        key = (123, "Test", 501)
        self.assertIn(key, self.trading.targets)
        self.assertEqual(len(self.trading.targets[key]), 2)
        self.assertTrue(all(t["status"] == "active" and t["requestId"] for t in self.trading.targets[key]))
        self.assertEqual(self._db_count("live_partial_targets"), 1)

        # Simulate server restart: new LiveTrading instance loads targets from SQLite
        restarted = self._new_trading()
        self.assertIn(key, restarted.targets)
        self.assertEqual([t["id"] for t in restarted.targets[key]], ["tp1", "tp2"])

        # Open position exists and price crosses tp1 (105.0)
        self.positions = [
            NS(
                ticket=501,
                symbol="XAUUSD",
                volume=1.0,
                type=constants.POSITION_TYPE_BUY,
                sl=90.0,
                tp=120.0,
                price_open=100.1,
                time=self.now,
                time_msc=self.now * 1000,
            )
        ]
        self.quote = NS(bid=105.5, ask=105.6, time_msc=int(time.time() * 1000))
        self.mt5.order_send.reset_mock()
        restarted.check_targets()
        self.mt5.order_send.assert_called_once()
        sent = self.mt5.order_send.call_args.args[0]
        self.assertEqual(sent["position"], 501)
        self.assertAlmostEqual(sent["volume"], 0.4)

        # After tp1 executes, only tp2 remains in RAM and SQLite
        restarted_after = self._new_trading()
        self.assertEqual([t["id"] for t in restarted_after.targets[key]], ["tp2"])

        # External close clears RAM and SQLite
        self.positions = []
        restarted_after.check_targets()
        self.assertNotIn(key, restarted_after.targets)
        self.assertEqual(self._db_count("live_partial_targets"), 0)

    def test_pending_order_set_targets_persists_and_cancel_cleans_sqlite(self):
        order = NS(
            ticket=777,
            symbol="XAUUSD",
            volume_current=1.0,
            type=constants.ORDER_TYPE_BUY_LIMIT,
            price_open=95.0,
            sl=90.0,
            tp=120.0,
            type_time=0,
            time_expiration=0,
            time_setup=self.now,
        )
        self.orders = [order]
        res = self.trading.execute(
            self._body(
                requestId="pending-set-tp-1",
                action="set-targets",
                ticket=777,
                targets=[PartialTargetInput(id="ptp1", price=105.0, quantity=0.5)],
            )
        )
        self.assertEqual(res["retcode"], 0)
        key = (123, "Test", 777)
        self.assertIn(key, self.trading.pending_targets)
        self.assertEqual(self.trading.pending_targets[key]["targets"][0]["status"], "pending")
        self.assertEqual(self._db_count("live_pending_targets"), 1)

        # Restart retains pending targets
        restarted = self._new_trading()
        self.assertIn(key, restarted.pending_targets)
        self.assertEqual(restarted.pending_targets[key]["targets"][0]["id"], "ptp1")

        # Cancel order deletes pending targets from SQLite
        restarted.execute(self._body(requestId="cancel-777", action="cancel", ticket=777))
        self.assertNotIn(key, restarted.pending_targets)
        self.assertEqual(self._db_count("live_pending_targets"), 0)

    def test_hedging_same_ticket_promotion_and_no_stealing_from_existing_position(self):
        # Position A already open on same symbol, side, and volume
        pos_a = NS(
            ticket=101,
            symbol="XAUUSD",
            volume=1.0,
            type=constants.POSITION_TYPE_BUY,
            sl=90.0,
            tp=120.0,
            price_open=99.0,
            time=self.now - 100,
            time_msc=(self.now - 100) * 1000,
        )
        pending_b = NS(
            ticket=202,
            symbol="XAUUSD",
            volume_current=1.0,
            type=constants.ORDER_TYPE_BUY_LIMIT,
            price_open=95.0,
            sl=90.0,
            tp=120.0,
            type_time=0,
            time_expiration=0,
            time_setup=self.now,
        )
        self.positions = [pos_a]
        self.orders = [pending_b]
        self.trading.execute(
            self._body(
                requestId="hedge-set-tp-202",
                action="set-targets",
                ticket=202,
                targets=[PartialTargetInput(id="b-tp1", price=105.0, quantity=0.5)],
            )
        )

        # While pending_b is still pending, snapshot must NOT steal targets onto pos_a
        snap_before = self.trading._snapshot()
        self.assertEqual(snap_before["positions"][0]["partialTakeProfits"], [])
        self.assertIn((123, "Test", 202), self.trading.pending_targets)

        # Now pending_b fills and keeps the SAME ticket 202 (MT5 Hedging behavior)
        pos_b = NS(
            ticket=202,
            symbol="XAUUSD",
            volume=1.0,
            type=constants.POSITION_TYPE_BUY,
            sl=90.0,
            tp=120.0,
            price_open=95.0,
            time=self.now + 2,
            time_msc=(self.now + 2) * 1000,
        )
        self.orders = []
        self.positions = [pos_a, pos_b]
        snap_after = self.trading._snapshot()
        by_id = {p["id"]: p for p in snap_after["positions"]}
        self.assertEqual(by_id["101"]["partialTakeProfits"], [])
        self.assertEqual(len(by_id["202"]["partialTakeProfits"]), 1)
        self.assertEqual(by_id["202"]["partialTakeProfits"][0]["id"], "b-tp1")
        self.assertEqual(by_id["202"]["partialTakeProfits"][0]["status"], "active")
        self.assertNotIn((123, "Test", 202), self.trading.pending_targets)
        self.assertEqual(self._db_count("live_pending_targets"), 0)
        self.assertEqual(self._db_count("live_partial_targets"), 1)

    def test_break_even_persists_in_sqlite_even_if_json_deleted(self):
        pos = NS(
            ticket=99,
            symbol="XAUUSD",
            volume=1.0,
            type=constants.POSITION_TYPE_BUY,
            sl=90.0,
            tp=120.0,
            price_open=95.0,
            time=self.now,
            time_msc=self.now * 1000,
        )
        self.positions = [pos]
        self.trading.execute(
            self._body(
                requestId="be-sqlite-1",
                action="set-be-trigger",
                ticket=99,
                breakEvenTrigger=101.0,
            )
        )
        self.assertEqual(self._db_count("live_break_even_triggers"), 1)
        # Remove legacy JSON file to prove SQLite restores BE triggers independently
        if self.json_path.exists():
            self.json_path.unlink()
        restarted = self._new_trading()
        self.assertIn((123, "Test", 99), restarted.break_even_triggers)
        self.assertEqual(restarted.break_even_triggers[(123, "Test", 99)]["price"], 101.0)


class Issue13PaperBrokerParityTests(unittest.TestCase):
    def setUp(self):
        self.book = new_book()
        self.quote = {"bid": 100.0, "ask": 100.1}
        self.instrument = {
            "minLot": 0.05,
            "lotStep": 0.01,
            "maxLot": 10.0,
            "tickSize": 0.05,
            "valuePerPrice": 100.0,
        }

    def _trade(self, **changes) -> TradeInput:
        return TradeInput(
            **{
                "requestId": f"paper-{time.time_ns()}",
                "login": 1,
                "server": "ZoneTrading Paper",
                "action": "place",
                "symbol": "XAUUSD",
                "side": "BUY",
                "kind": "MARKET",
                "quantity": 0.10,
                **changes,
            }
        )

    def test_min_lot_remainder_guard_on_partial_close_and_targets(self):
        res = execute_paper(self.book, self._trade(quantity=0.10), self.quote, self.instrument)
        ticket = int(res["order"])
        # Closing 0.07 leaves 0.03 < minLot (0.05) -> rejected 422
        with self.assertRaises(HTTPException) as err:
            execute_paper(
                self.book,
                self._trade(action="close", ticket=ticket, quantity=0.07),
                self.quote,
                self.instrument,
            )
        self.assertEqual(err.exception.status_code, 422)

        # Partial TP leaving 0.03 < minLot -> rejected 422
        with self.assertRaises(HTTPException) as err2:
            execute_paper(
                self.book,
                self._trade(
                    action="set-targets",
                    ticket=ticket,
                    targets=[PartialTargetInput(id="t1", price=105.0, quantity=0.07)],
                ),
                self.quote,
                self.instrument,
            )
        self.assertEqual(err2.exception.status_code, 422)

        # Closing 0.05 leaves 0.05 == minLot -> succeeds
        execute_paper(
            self.book,
            self._trade(action="close", ticket=ticket, quantity=0.05),
            self.quote,
            self.instrument,
        )
        self.assertAlmostEqual(self.book["positions"][0]["quantity"], 0.05)

    def test_tick_size_validation_for_pending_brackets_be_and_targets(self):
        # Off-tick pending entry (tickSize=0.05 -> 95.03 invalid)
        with self.assertRaises(HTTPException):
            execute_paper(
                self.book,
                self._trade(kind="LIMIT", price=95.03),
                self.quote,
                self.instrument,
            )
        # Off-tick SL
        with self.assertRaises(HTTPException):
            execute_paper(
                self.book,
                self._trade(stopLoss=95.02),
                self.quote,
                self.instrument,
            )
        # Off-tick partial TP
        with self.assertRaises(HTTPException):
            execute_paper(
                self.book,
                self._trade(
                    targets=[PartialTargetInput(id="t1", price=105.03, quantity=0.05)]
                ),
                self.quote,
                self.instrument,
            )
        # On-tick order with on-tick SL/TP/BE/partial TP succeeds
        res = execute_paper(
            self.book,
            self._trade(
                stopLoss=95.0,
                takeProfit=120.0,
                breakEvenTrigger=102.5,
                targets=[PartialTargetInput(id="t1", price=105.0, quantity=0.05)],
            ),
            self.quote,
            self.instrument,
        )
        self.assertEqual(res["retcode"], 10009)

    def test_optional_commission_slippage_and_margin_modeling(self):
        modeled_inst = {
            **self.instrument,
            "commissionPerLot": 7.0,
            "slippage": 0.05,
            "leverage": 100.0,
        }
        res = execute_paper(
            self.book,
            self._trade(quantity=0.20),
            self.quote,
            modeled_inst,
        )
        pos = self.book["positions"][0]
        # BUY fills at ask (100.1) + slippage (0.05) = 100.15
        self.assertAlmostEqual(pos["entryPrice"], 100.15)
        # margin = (100.15 * 0.20 * 100) / 100 = 20.03
        self.assertAlmostEqual(pos["margin"], 20.03)

        # Partial close 0.10 at bid=105.0 -> exit_price = 104.95
        execute_paper(
            self.book,
            self._trade(action="close", ticket=int(res["order"]), quantity=0.10),
            {"bid": 105.0, "ask": 105.1},
            modeled_inst,
        )
        trade = self.book["history"][0]
        self.assertAlmostEqual(trade["exitPrice"], 104.95)
        expected_pnl = (104.95 - 100.15) * 0.10 * 100.0  # 48.0
        expected_comm = 7.0 * 0.10  # 0.7
        self.assertAlmostEqual(trade["realizedPnl"], expected_pnl)
        self.assertAlmostEqual(trade["commission"], expected_comm)
        self.assertAlmostEqual(self.book["balance"], 100000.0 + expected_pnl - expected_comm)
        # Remaining margin scaled proportionally to 0.10 lot
        self.assertAlmostEqual(self.book["positions"][0]["margin"], 10.015)

        # Mark book triggers BE cleanly
        pos["breakEvenTrigger"] = 103.0
        mark_book(self.book, {"XAUUSD": {"bid": 104.0, "ask": 104.1}})
        self.assertAlmostEqual(pos["stopLoss"], 100.15)
        self.assertEqual(pos["breakEvenTriggerStatus"], "done")


if __name__ == "__main__":
    unittest.main()
