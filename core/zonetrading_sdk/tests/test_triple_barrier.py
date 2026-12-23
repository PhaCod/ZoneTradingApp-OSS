"""Issue #84 unit & simulation tests: Triple-Barrier Position Executor.

Verifies:
- LONG & SHORT PROFIT_TAKE, STOP_LOSS, and TIME_LIMIT barriers (both pct and explicit price)
- Trailing stop activation threshold and favorable-only HWM/LWM ratchet
- SQLite WAL persistence across executor restart (retaining HWM/LWM, trailing state, and closed exits)
- Exact determinism across backtest, paper, and live execution modes
- Protective exit succeeding with ``reduce_only=True`` through ``ExecutionRouter``
  even when Kill Switch (#40) and Trading Protections (#46) are active and blocking new entries
"""

from __future__ import annotations

import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from BE import agent_risk
from zonetrading_sdk.connectors.paper import PaperConnector
from zonetrading_sdk.errors import CanonicalBrokerError
from zonetrading_sdk.execution.autonomous import AutonomousExecutionGuard
from zonetrading_sdk.execution.protections import (
    CooldownPeriod,
    ProtectionManager,
    StoplossGuard,
)
from zonetrading_sdk.execution.registry import ConnectorRegistry
from zonetrading_sdk.execution.router import ExecutionRouter
from zonetrading_sdk.execution.triple_barrier import (
    TripleBarrierConfig,
    TripleBarrierExecutor,
    evaluate_barriers,
)
from zonetrading_sdk.models import OrderRequest


class TestTripleBarrierCore(unittest.TestCase):
    def test_long_and_short_tp_sl_and_time_limit_barriers(self) -> None:
        t0 = 1_700_000_000.0
        exe = TripleBarrierExecutor(mode="backtest")
        try:
            # 1. LONG take profit (pct: +2% => 102.0)
            p_long_tp = exe.register_position(
                symbol="BTCUSDT",
                side="LONG",
                entry_price=100.0,
                qty=1.0,
                opened_at_sec=t0,
                config=TripleBarrierConfig(
                    take_profit_pct=0.02, stop_loss_pct=0.01, time_limit_sec=600.0
                ),
            )
            self.assertEqual(exe.on_price("BTCUSDT", 101.5, t0 + 10.0), [])
            exits = exe.on_price("BTCUSDT", 102.0, t0 + 20.0)
            self.assertEqual(len(exits), 1)
            self.assertEqual(exits[0].position_id, p_long_tp.position_id)
            self.assertEqual(exits[0].reason, "PROFIT_TAKE")
            self.assertAlmostEqual(exits[0].exit_price, 102.0)
            self.assertAlmostEqual(exits[0].realized_pnl, 2.0)
            self.assertAlmostEqual(exits[0].realized_pnl_pct, 2.0)

            # 2. LONG stop loss (explicit price: 98.5)
            p_long_sl = exe.register_position(
                symbol="ETHUSDT",
                side="LONG",
                entry_price=100.0,
                qty=2.0,
                opened_at_sec=t0,
                config=TripleBarrierConfig(
                    take_profit_price=105.0, stop_loss_price=98.5, time_limit_sec=600.0
                ),
            )
            exits = exe.on_price("ETHUSDT", 98.4, t0 + 15.0)
            self.assertEqual(len(exits), 1)
            self.assertEqual(exits[0].position_id, p_long_sl.position_id)
            self.assertEqual(exits[0].reason, "STOP_LOSS")
            self.assertAlmostEqual(exits[0].exit_price, 98.5)
            self.assertAlmostEqual(exits[0].realized_pnl, -3.0)

            # 3. SHORT take profit (-3% => 97.0)
            p_short_tp = exe.register_position(
                symbol="SOLUSDT",
                side="SHORT",
                entry_price=100.0,
                qty=3.0,
                opened_at_sec=t0,
                config=TripleBarrierConfig(take_profit_pct=0.03, stop_loss_pct=0.02),
            )
            exits = exe.on_price("SOLUSDT", 96.8, t0 + 30.0)
            self.assertEqual(len(exits), 1)
            self.assertEqual(exits[0].position_id, p_short_tp.position_id)
            self.assertEqual(exits[0].reason, "PROFIT_TAKE")
            self.assertAlmostEqual(exits[0].exit_price, 97.0)
            self.assertAlmostEqual(exits[0].realized_pnl, 9.0)
            self.assertAlmostEqual(exits[0].realized_pnl_pct, 3.0)

            # 4. SHORT stop loss (+2% => 102.0)
            p_short_sl = exe.register_position(
                symbol="XRPUSDT",
                side="SHORT",
                entry_price=100.0,
                qty=1.0,
                opened_at_sec=t0,
                config=TripleBarrierConfig(take_profit_pct=0.03, stop_loss_pct=0.02),
            )
            exits = exe.on_price("XRPUSDT", 102.5, t0 + 30.0)
            self.assertEqual(len(exits), 1)
            self.assertEqual(exits[0].position_id, p_short_sl.position_id)
            self.assertEqual(exits[0].reason, "STOP_LOSS")
            self.assertAlmostEqual(exits[0].exit_price, 102.0)
            self.assertAlmostEqual(exits[0].realized_pnl, -2.0)

            # 5. Vertical TIME_LIMIT barrier
            p_time = exe.register_position(
                symbol="EURUSD",
                side="LONG",
                entry_price=1.1000,
                qty=1000.0,
                opened_at_sec=t0,
                config=TripleBarrierConfig(
                    take_profit_pct=0.05, stop_loss_pct=0.05, time_limit_sec=300.0
                ),
            )
            self.assertEqual(exe.on_price("EURUSD", 1.1050, t0 + 299.0), [])
            exits = exe.on_price("EURUSD", 1.1050, t0 + 300.0)
            self.assertEqual(len(exits), 1)
            self.assertEqual(exits[0].position_id, p_time.position_id)
            self.assertEqual(exits[0].reason, "TIME_LIMIT")
            self.assertAlmostEqual(exits[0].exit_price, 1.1050)
            self.assertGreater(exits[0].realized_pnl, 0.0)
        finally:
            exe.close()

    def test_trailing_stop_activation_and_ratchet_long_and_short(self) -> None:
        t0 = 1_700_000_000.0
        exe = TripleBarrierExecutor(mode="backtest")
        try:
            # LONG: activates at +2% (>=102), trails by 1% from HWM
            p_long = exe.register_position(
                symbol="BTCUSDT",
                side="LONG",
                entry_price=100.0,
                qty=1.0,
                opened_at_sec=t0,
                config=TripleBarrierConfig(
                    stop_loss_pct=0.05,
                    trailing_stop_pct=0.01,
                    trailing_activation_pct=0.02,
                ),
            )
            # Move to 101.5 (+1.5%) -> NOT activated yet; pullback to 100.2 does NOT trigger trailing
            self.assertEqual(exe.on_price("BTCUSDT", 101.5, t0 + 10.0), [])
            self.assertFalse(exe.get_position(p_long.position_id).trailing_active)
            self.assertEqual(exe.on_price("BTCUSDT", 100.2, t0 + 20.0), [])

            # Rally to 105.0 (+5%) -> activates trailing, HWM=105.0, trail=103.95
            self.assertEqual(exe.on_price("BTCUSDT", 105.0, t0 + 30.0), [])
            pos_now = exe.get_position(p_long.position_id)
            self.assertTrue(pos_now.trailing_active)
            self.assertAlmostEqual(pos_now.high_water_mark, 105.0)
            self.assertAlmostEqual(pos_now.effective_trailing_stop_price(), 103.95)

            # Pullback to 104.2 (above 103.95) -> HWM stays ratcheted at 105.0
            self.assertEqual(exe.on_price("BTCUSDT", 104.2, t0 + 40.0), [])
            self.assertAlmostEqual(exe.get_position(p_long.position_id).high_water_mark, 105.0)

            # Drop to 103.90 (<= 103.95) -> TRAILING_STOP triggers at 103.95
            exits = exe.on_price("BTCUSDT", 103.90, t0 + 50.0)
            self.assertEqual(len(exits), 1)
            self.assertEqual(exits[0].reason, "TRAILING_STOP")
            self.assertAlmostEqual(exits[0].exit_price, 103.95)
            self.assertAlmostEqual(exits[0].realized_pnl, 3.95)

            # SHORT: activates at -2% (<=98), trails by 1% above LWM
            p_short = exe.register_position(
                symbol="ETHUSDT",
                side="SHORT",
                entry_price=100.0,
                qty=1.0,
                opened_at_sec=t0,
                config=TripleBarrierConfig(
                    stop_loss_pct=0.05,
                    trailing_stop_pct=0.01,
                    trailing_activation_pct=0.02,
                ),
            )
            self.assertEqual(exe.on_price("ETHUSDT", 95.0, t0 + 10.0), [])
            pos_s = exe.get_position(p_short.position_id)
            self.assertTrue(pos_s.trailing_active)
            self.assertAlmostEqual(pos_s.low_water_mark, 95.0)
            self.assertAlmostEqual(pos_s.effective_trailing_stop_price(), 95.95)

            exits_s = exe.on_price("ETHUSDT", 96.0, t0 + 20.0)
            self.assertEqual(len(exits_s), 1)
            self.assertEqual(exits_s[0].reason, "TRAILING_STOP")
            self.assertAlmostEqual(exits_s[0].exit_price, 95.95)
            self.assertAlmostEqual(exits_s[0].realized_pnl, 4.05)
        finally:
            exe.close()


class TestSQLiteWALPersistenceAndDeterminism(unittest.TestCase):
    def test_sqlite_wal_restart_persistence(self) -> None:
        t0 = 1_700_000_000.0
        with tempfile.TemporaryDirectory() as td:
            db_path = Path(td) / "triple_barrier.sqlite3"

            # Session 1: open position and advance price to activate trailing & update HWM
            exe1 = TripleBarrierExecutor(db_path=db_path, mode="backtest")
            pos = exe1.register_position(
                position_id="pos-persist-1",
                symbol="XAUUSD",
                side="LONG",
                entry_price=2000.0,
                qty=0.5,
                opened_at_sec=t0,
                config=TripleBarrierConfig(
                    take_profit_pct=0.05,
                    stop_loss_pct=0.02,
                    trailing_stop_pct=0.01,
                    trailing_activation_pct=0.015,
                    time_limit_sec=3600.0,
                ),
            )
            self.assertEqual(exe1.on_price("XAUUSD", 2040.0, t0 + 60.0), [])
            exe1.close()

            # Verify WAL journal mode is enabled on disk
            conn = sqlite3.connect(str(db_path))
            journal_mode = conn.execute("PRAGMA journal_mode").fetchone()[0]
            conn.close()
            self.assertEqual(str(journal_mode).lower(), "wal")

            # Session 2: restart executor on same SQLite DB -> restores HWM=2040 & trailing_active=True
            exe2 = TripleBarrierExecutor(db_path=db_path, mode="backtest")
            try:
                restored = exe2.get_position(pos.position_id)
                self.assertIsNotNone(restored)
                self.assertEqual(restored.status, "OPEN")
                self.assertAlmostEqual(restored.high_water_mark, 2040.0)
                self.assertTrue(restored.trailing_active)

                # Trail price is 2040 * 0.99 = 2019.6 -> tick at 2019.0 triggers TRAILING_STOP
                exits = exe2.on_price("XAUUSD", 2019.0, t0 + 120.0)
                self.assertEqual(len(exits), 1)
                self.assertEqual(exits[0].reason, "TRAILING_STOP")
                self.assertAlmostEqual(exits[0].exit_price, 2019.6)
            finally:
                exe2.close()

            # Session 3: verify CLOSED state & PnL persisted across another restart
            exe3 = TripleBarrierExecutor(db_path=db_path, mode="backtest")
            try:
                closed = exe3.get_position(pos.position_id)
                self.assertEqual(closed.status, "CLOSED")
                self.assertEqual(closed.exit_reason, "TRAILING_STOP")
                self.assertAlmostEqual(closed.exit_price, 2019.6)
                self.assertAlmostEqual(closed.realized_pnl, (2019.6 - 2000.0) * 0.5)
            finally:
                exe3.close()

    def test_backtest_paper_live_barrier_determinism(self) -> None:
        t0 = 1_700_000_000.0
        ticks = [
            (t0 + 10.0, 100.5),
            (t0 + 20.0, 102.5),  # activates trailing
            (t0 + 30.0, 104.0),  # HWM -> 104.0, trail -> 102.96
            (t0 + 40.0, 103.5),
            (t0 + 50.0, 102.9),  # triggers TRAILING_STOP at 102.96
        ]
        cfg = TripleBarrierConfig(
            take_profit_pct=0.10,
            stop_loss_pct=0.03,
            trailing_stop_pct=0.01,
            trailing_activation_pct=0.02,
            time_limit_sec=600.0,
        )

        outcomes: dict[str, tuple[str, float, float]] = {}
        for mode in ("backtest", "paper", "live"):
            exe = TripleBarrierExecutor(mode=mode)  # type: ignore[arg-type]
            try:
                exe.register_position(
                    position_id=f"det-{mode}",
                    symbol="BTCUSDT",
                    side="LONG",
                    entry_price=100.0,
                    qty=1.0,
                    opened_at_sec=t0,
                    config=cfg,
                )
                hit = None
                for ts, px in ticks:
                    res = exe.on_price("BTCUSDT", px, ts)
                    if res:
                        hit = res[0]
                        break
                self.assertIsNotNone(hit)
                outcomes[mode] = (hit.reason, hit.trigger_price, hit.closed_at_sec)
            finally:
                exe.close()

        self.assertEqual(outcomes["backtest"], outcomes["paper"])
        self.assertEqual(outcomes["paper"], outcomes["live"])
        self.assertEqual(outcomes["backtest"], ("TRAILING_STOP", 102.96, t0 + 50.0))


class TestProtectiveExitBypassesKillSwitchAndProtections(unittest.TestCase):
    def test_reduce_only_exit_succeeds_under_kill_switch_and_protections(self) -> None:
        t0 = 1_700_000_000.0
        now_box = [t0]
        price_box = [2650.0]

        with tempfile.TemporaryDirectory() as td:
            users_db = Path(td) / "users.sqlite3"
            tb_db = Path(td) / "tb84.sqlite3"

            with patch.dict(os.environ, {"OPENCHARTS_USERS_DB": str(users_db)}):
                owner_id = "user-84"
                agent_risk.save_policy(owner_id, {"max_open_positions": 5})

                # Configure Trading Protections (#46) + Autonomous Guard / Kill Switch (#40)
                pm = ProtectionManager(
                    [
                        StoplossGuard(
                            lookback_minutes=60, trade_limit=1, stop_duration_minutes=60
                        ),
                        CooldownPeriod(cooldown_minutes=30),
                    ],
                    clock=lambda: now_box[0],
                )
                guard = AutonomousExecutionGuard(clock=lambda: now_box[0])

                reg = ConnectorRegistry()
                paper = PaperConnector(
                    owner_id=owner_id,
                    in_memory=True,
                    quote_provider=lambda sym: (
                        {
                            "bid": price_box[0],
                            "ask": price_box[0] + 0.2,
                            "last": price_box[0] + 0.1,
                        },
                        {
                            "tickSize": 0.01,
                            "contractSize": 100.0,
                            "minLot": 0.01,
                            "lotStep": 0.01,
                        },
                    ),
                )
                acct_key = reg.register(paper)
                router = ExecutionRouter(
                    reg, protections=pm, autonomous_guard=guard
                )

                # Step 1: Open initial LONG position via ExecutionRouter
                open_req = OrderRequest(
                    client_order_id="open-xau-84",
                    symbol="XAUUSD",
                    side="BUY",
                    order_type="MARKET",
                    quantity=0.1,
                    stop_loss=2600.0,
                    expected_trade_mode="PAPER",
                )
                open_rcpt = router.submit_order(
                    owner_id, acct_key, open_req, actor_type="bot", bot_id="bot-84"
                )
                self.assertEqual(open_rcpt.status, "FILLED")

                # Register the open position with TripleBarrierExecutor wired to ExecutionRouter
                exe = TripleBarrierExecutor(
                    db_path=tb_db,
                    router=router,
                    mode="paper",
                    clock=lambda: now_box[0],
                )
                try:
                    exe.register_position(
                        position_id="pos-xau-84",
                        symbol="XAUUSD",
                        side="LONG",
                        entry_price=open_rcpt.avg_fill_price,
                        qty=0.1,
                        opened_at_sec=t0,
                        config=TripleBarrierConfig(
                            take_profit_pct=0.02,
                            stop_loss_pct=0.01,
                            time_limit_sec=3600.0,
                        ),
                        owner_id=owner_id,
                        account_key=acct_key,
                        trade_mode="PAPER",
                        actor_type="bot",
                        bot_id="bot-84",
                    )

                    # Step 2: Activate BOTH Kill Switch (#40) AND StoplossGuard (#46)
                    now_box[0] = t0 + 5.0
                    guard.set_kill_switch(
                        owner_id, active=True, reason="Emergency drawdown halt"
                    )
                    pm.record_trade_close(
                        symbol="XAUUSD", pnl_pct=-1.5, is_stoploss=True, closed_at=now_box[0]
                    )

                    # Confirm NEW bot entries are strictly blocked by Kill Switch (HTTP 423)
                    blocked_req = OrderRequest(
                        client_order_id="blocked-new-entry-84",
                        symbol="XAUUSD",
                        side="BUY",
                        order_type="MARKET",
                        quantity=0.1,
                        stop_loss=2600.0,
                        expected_trade_mode="PAPER",
                        reduce_only=False,
                    )
                    with self.assertRaises(CanonicalBrokerError) as ctx:
                        router.submit_order(
                            owner_id,
                            acct_key,
                            blocked_req,
                            actor_type="bot",
                            bot_id="bot-84",
                        )
                    self.assertEqual(ctx.exception.code, "kill_switch_active")
                    self.assertEqual(ctx.exception.status_code, 423)

                    # Confirm Protections (#46) also independently block new entries
                    self.assertIsNotNone(pm.check_entry("XAUUSD", reduce_only=False))
                    self.assertIsNone(pm.check_entry("XAUUSD", reduce_only=True))

                    # Step 3: Price drops below 1% stop-loss -> TripleBarrierExecutor MUST close
                    # with reduce_only=True through ExecutionRouter despite Kill Switch & Protections!
                    price_box[0] = 2620.0
                    now_box[0] = t0 + 60.0
                    exits = exe.on_price("XAUUSD", 2620.0, now_sec=now_box[0])
                    self.assertEqual(len(exits), 1)
                    exit_res = exits[0]
                    self.assertEqual(exit_res.reason, "STOP_LOSS")
                    self.assertTrue(exit_res.reduce_only)
                    self.assertIsNotNone(exit_res.receipt)
                    self.assertEqual(exit_res.receipt.status, "FILLED")
                    self.assertAlmostEqual(exit_res.receipt.filled_qty, 0.1)
                    self.assertEqual(exe.get_position("pos-xau-84").status, "CLOSED")
                    # Net exposure on PaperConnector is now 0.0 (initial BUY 0.1 + protective SELL 0.1)
                    net_qty = sum(
                        p.quantity if p.side == "LONG" else -p.quantity
                        for p in paper.get_positions()
                        if p.symbol == "XAUUSD"
                    )
                    self.assertAlmostEqual(net_qty, 0.0, places=9)
                finally:
                    exe.close()


if __name__ == "__main__":
    unittest.main()
