"""Unit tests for Issue #42: Same-Code StrategyBase & TradingNode Parity."""

from __future__ import annotations

import math
import os
import tempfile
import unittest
from collections.abc import Sequence

from zonetrading_sdk.backtest.multi_asset import (
    MultiAssetBacktester,
    MultiAssetBacktestRequest,
)
from zonetrading_sdk.errors import CanonicalBrokerError
from zonetrading_sdk.execution.autonomous import AutonomousExecutionGuard
from zonetrading_sdk.execution.registry import ConnectorRegistry
from zonetrading_sdk.execution.router import ExecutionRouter
from zonetrading_sdk.models import AccountSnapshot, SymbolSpec
from zonetrading_sdk.ohlc.models import CanonicalBar
from zonetrading_sdk.paper.engine import PaperEngine, PaperEngineConfig
from zonetrading_sdk.runtime import (
    BarEvent,
    PaperEngineBrokerAdapter,
    PineStrategyAdapter,
    RiskEvent,
    StrategyBase,
    TestClock,
    TradingNode,
    TradingNodeConfig,
)


def _generate_trending_oscillating_bars(
    *,
    count: int = 80,
    start_sec: int = 1_700_000_000,
    step_sec: int = 3600,
    base_price: float = 100.0,
    timeframe: str = "1h",
) -> list[CanonicalBar]:
    """Generate deterministic bars with clear bull/bear EMA crossover regimes."""
    bars: list[CanonicalBar] = []
    price = float(base_price)
    for i in range(count):
        # Smooth multi-cycle wave so fast/slow EMA crosses multiple times
        wave = 0.018 * math.sin(i * 0.28) + 0.002 * math.cos(i * 0.11)
        open_p = price
        close_p = max(10.0, round(price * (1.0 + wave), 4))
        high_p = round(max(open_p, close_p) * 1.006, 4)
        low_p = round(min(open_p, close_p) * 0.994, 4)
        bars.append(
            CanonicalBar(
                time_sec=start_sec + i * step_sec,
                open=round(open_p, 4),
                high=high_p,
                low=low_p,
                close=close_p,
                volume=1000.0 + i * 25.0,
                source="synthetic",
                timeframe=timeframe,
                closed=True,
            )
        )
        price = close_p
    return bars


class EmaCrossoverStrategy(StrategyBase):
    """Same-code EMA crossover strategy with SL/TP and explicit close on bear cross."""

    def __init__(
        self,
        strategy_id: str = "ema_cross_v1",
        *,
        symbol: str = "BTCUSDT",
        timeframe: str = "1h",
        fast_period: int = 5,
        slow_period: int = 12,
        qty: float = 2.0,
    ) -> None:
        super().__init__(
            strategy_id,
            symbols=(symbol,),
            timeframe=timeframe,
            strategy_version_id="ver-1",
            deployment_id="dep-1",
        )
        self.symbol = symbol
        self.fast_period = fast_period
        self.slow_period = slow_period
        self.qty = qty
        self._fast_ema: float | None = None
        self._slow_ema: float | None = None
        self._prev_diff: float | None = None
        self.bars_seen: int = 0

    def on_bar(self, bar: BarEvent) -> None:
        self.bars_seen += 1
        price = float(bar.close)
        k_fast = 2.0 / (self.fast_period + 1)
        k_slow = 2.0 / (self.slow_period + 1)

        if self._fast_ema is None or self._slow_ema is None:
            self._fast_ema = price
            self._slow_ema = price
            self._prev_diff = 0.0
            return

        self._fast_ema = price * k_fast + self._fast_ema * (1.0 - k_fast)
        self._slow_ema = price * k_slow + self._slow_ema * (1.0 - k_slow)
        diff = self._fast_ema - self._slow_ema

        open_pos = self.positions(self.symbol)
        if self._prev_diff is not None:
            # Bullish crossover -> open LONG with SL/TP
            if self._prev_diff <= 0.0 < diff and not open_pos:
                self.submit_order(
                    symbol=self.symbol,
                    side="BUY",
                    quantity=self.qty,
                    order_type="MARKET",
                    stop_loss=round(price * 0.96, 4),
                    take_profit=round(price * 1.08, 4),
                )
            # Bearish crossover -> close open LONG
            elif self._prev_diff >= 0.0 > diff and open_pos:
                self.close_position(symbol=self.symbol)

        self._prev_diff = diff


class TestStrategyParity(unittest.TestCase):
    def test_backtest_to_paper_zero_diff_parity(self) -> None:
        bars = _generate_trending_oscillating_bars(count=80, timeframe="1h")
        bars_by_symbol = {"BTCUSDT": bars}
        spec = SymbolSpec(
            symbol="BTCUSDT",
            min_qty=0.01,
            qty_step=0.01,
            max_qty=1000.0,
            tick_size=0.0001,
            contract_size=1.0,
            quote_currency="USD",
        )
        specs = {"BTCUSDT": spec}

        paper_cfg = PaperEngineConfig(
            initial_balance=100_000.0,
            leverage=5.0,
            commission_type="percent",
            commission_value=0.05,
            slippage_bps=1.0,
            default_spread_bps=2.0,
            currency="USD",
        )

        # 1. Run on MultiAssetBacktester (accepting StrategyBase directly)
        bt_strat = EmaCrossoverStrategy("ema_cross_v1", symbol="BTCUSDT", timeframe="1h")
        bt_req = MultiAssetBacktestRequest(
            bars_by_symbol=bars_by_symbol,
            symbol_specs=specs,
            initial_balance=paper_cfg.initial_balance,
            leverage=paper_cfg.leverage,
            commission_type=paper_cfg.commission_type,
            commission_value=paper_cfg.commission_value,
            slippage_bps=paper_cfg.slippage_bps,
            default_spread_bps=paper_cfg.default_spread_bps,
            currency=paper_cfg.currency,
        )
        bt_result = MultiAssetBacktester().run(bt_req, bt_strat)

        # 2. Run the EXACT SAME StrategyBase class on TradingNode(mode="PAPER") replaying identical bars
        paper_strat = EmaCrossoverStrategy("ema_cross_v1", symbol="BTCUSDT", timeframe="1h")
        paper_node = TradingNode(
            TradingNodeConfig(
                mode="PAPER",
                paper_config=paper_cfg,
                symbol_specs=specs,
            ),
            clock=TestClock(start_time_ns=0),
        )
        paper_node.add_strategy(paper_strat)
        paper_result = paper_node.run_bars(bars_by_symbol, symbol_specs=specs)

        # Sanity: strategy actually traded multiple times
        self.assertGreater(len(bt_result.orders), 2)
        self.assertGreater(len(bt_result.trades), 0)

        # Exact order list parity
        paper_order_payloads = tuple(o.payload() for o in paper_result.orders)
        self.assertEqual(len(bt_result.orders), len(paper_order_payloads))

        max_fill_diff = 0.0
        for bt_ord, pp_ord in zip(bt_result.orders, paper_order_payloads):
            self.assertEqual(bt_ord["clientOrderId"], pp_ord["clientOrderId"])
            self.assertEqual(bt_ord["strategyId"], "ema_cross_v1")
            self.assertEqual(pp_ord["strategyId"], "ema_cross_v1")
            self.assertEqual(bt_ord["symbol"], pp_ord["symbol"])
            self.assertEqual(bt_ord["side"], pp_ord["side"])
            self.assertEqual(bt_ord["status"], pp_ord["status"])
            self.assertEqual(bt_ord["filledQty"], pp_ord["filledQty"])
            fill_diff = abs(float(bt_ord["avgFillPrice"]) - float(pp_ord["avgFillPrice"]))
            max_fill_diff = max(max_fill_diff, fill_diff)
            self.assertEqual(fill_diff, 0.0)

        # Exact trade & final PnL parity (0.0 difference)
        self.assertEqual(len(bt_result.trades), len(paper_result.trades))
        bt_pnl = bt_result.final_equity - paper_cfg.initial_balance
        paper_pnl = paper_result.total_pnl
        pnl_diff = abs(bt_pnl - paper_pnl)
        eq_diff = abs(bt_result.final_equity - paper_result.final_equity)
        bal_diff = abs(bt_result.final_balance - paper_result.final_balance)

        self.assertEqual(pnl_diff, 0.0)
        self.assertEqual(eq_diff, 0.0)
        self.assertEqual(bal_diff, 0.0)
        self.assertEqual(max_fill_diff, 0.0)

        # 100% of submitted orders carry strategy_id
        self.assertTrue(all(o.strategy_id == "ema_cross_v1" for o in bt_strat.submitted_orders))
        self.assertTrue(all(o.strategy_id == "ema_cross_v1" for o in paper_strat.submitted_orders))

        print(
            f"BENCH_ISSUE42_PARITY_DIFF={max(pnl_diff, eq_diff, max_fill_diff):.1f} "
            f"orders={len(bt_result.orders)} trades={len(bt_result.trades)} pnl={bt_pnl:.4f}"
        )

    def test_router_kill_switch_and_live_autonomy_mode_enforcement(self) -> None:
        from contextlib import contextmanager
        import sqlite3
        from uuid import uuid4

        with tempfile.TemporaryDirectory() as tmpdir:
            guard_db_path = os.path.join(tmpdir, "guard.db")

            @contextmanager
            def _guard_db():
                conn = sqlite3.connect(guard_db_path)
                conn.row_factory = sqlite3.Row
                try:
                    yield conn
                    conn.commit()
                finally:
                    conn.close()

            owner_id = f"test-owner-42-{uuid4().hex[:8]}"
            paper_engine = PaperEngine(PaperEngineConfig(initial_balance=100_000.0, leverage=5.0))
            spec = SymbolSpec(
                symbol="BTCUSDT",
                min_qty=0.01,
                qty_step=0.01,
                max_qty=1000.0,
                tick_size=0.01,
                contract_size=1.0,
            )
            adapter = PaperEngineBrokerAdapter(
                paper_engine,
                account_id=f"sim-42-{uuid4().hex[:6]}",
                symbol_specs={"BTCUSDT": spec},
            )
            registry = ConnectorRegistry()
            account_key = registry.register(adapter)
            guard = AutonomousExecutionGuard(db_factory=_guard_db)
            router = ExecutionRouter(registry, autonomous_guard=guard)

            # 1. PAPER mode via ExecutionRouter works when Kill Switch is OFF
            clock = TestClock(start_time_ns=1_700_000_000 * 1_000_000_000)
            node = TradingNode(
                TradingNodeConfig(
                    mode="PAPER",
                    account_key=account_key,
                    owner_id=owner_id,
                    autonomy_mode="AUTONOMOUS_PAPER",
                    symbol_specs={"BTCUSDT": spec},
                ),
                clock=clock,
                router=router,
                connector=adapter,
                paper_engine=paper_engine,
            )
            risk_events: list[RiskEvent] = []
            node.message_bus.subscribe(f"risk.{account_key}", risk_events.append)

            strat = StrategyBase("bot_router_1", symbols=("BTCUSDT",), timeframe="1h")
            node.add_strategy(strat)
            node.start()

            bar = BarEvent(
                symbol="BTCUSDT",
                timeframe="1h",
                open=100.0,
                high=101.0,
                low=99.0,
                close=100.0,
                volume=100.0,
                ts_event_ns=clock.timestamp_ns(),
                ts_init_ns=clock.timestamp_ns(),
            )
            node.feed_bar(bar)

            receipt = strat.submit_order(
                "BTCUSDT", "BUY", 0.1, stop_loss=95.0, take_profit=110.0
            )
            self.assertIsNotNone(receipt)
            self.assertEqual(receipt.status, "FILLED")  # type: ignore[union-attr]
            self.assertEqual(strat.submitted_orders[-1].strategy_id, "bot_router_1")

            # 2. Activate Kill Switch -> next bot order MUST be blocked with kill_switch_active
            guard.set_kill_switch(owner_id, active=True, reason="Emergency halt")
            with self.assertRaises(CanonicalBrokerError) as ctx_err:
                strat.submit_order(
                    "BTCUSDT", "BUY", 0.1, stop_loss=95.0, take_profit=110.0
                )
            self.assertEqual(ctx_err.exception.code, "kill_switch_active")
            self.assertEqual(ctx_err.exception.status_code, 423)
            self.assertTrue(any(e.event_type == "KILL_SWITCH_ACTIVE" for e in risk_events))
            node.stop()

            # 3. LIVE mode defaults to APPROVAL_REQUIRED -> blocks autonomous live orders
            live_node = TradingNode(
                TradingNodeConfig(
                    mode="LIVE",
                    account_key=account_key,
                    owner_id=owner_id,
                    autonomy_mode="APPROVAL_REQUIRED",
                ),
                clock=TestClock(start_time_ns=1_700_000_000 * 1_000_000_000),
                router=router,
            )
            live_risk: list[RiskEvent] = []
            live_node.message_bus.subscribe(f"risk.{account_key}", live_risk.append)
            live_strat = StrategyBase("live_bot_1", symbols=("BTCUSDT",), timeframe="1h")
            live_node.add_strategy(live_strat)
            live_node.start()
            with self.assertRaises(CanonicalBrokerError) as live_err:
                live_strat.submit_order("BTCUSDT", "BUY", 0.1)
            self.assertEqual(live_err.exception.code, "APPROVAL_REQUIRED")
            self.assertEqual(live_err.exception.status_code, 403)
            self.assertEqual(live_risk[-1].event_type, "APPROVAL_REQUIRED")
            live_node.stop()

    def test_pine_strategy_adapter_runs_and_matches_parity(self) -> None:
        bars = _generate_trending_oscillating_bars(count=40, timeframe="1h")
        bars_by_symbol = {"ETHUSDT": bars}

        def pine_signal_eval(history: Sequence[BarEvent]) -> dict[str, object] | None:
            if len(history) < 3:
                return None
            c0, c1, c2 = history[-3].close, history[-2].close, history[-1].close
            if c2 > c1 > c0 and len(history) % 5 == 0:
                return {"action": "BUY", "quantity": 1.5}
            if c2 < c1 < c0 and len(history) % 4 == 0:
                return {"action": "CLOSE"}
            return None

        paper_cfg = PaperEngineConfig(initial_balance=50_000.0, leverage=2.0, commission_value=0.05)

        pine_bt = PineStrategyAdapter(
            "pine_momentum_1",
            pine_signal_eval,
            symbols=("ETHUSDT",),
            timeframe="1h",
        )
        bt_res = MultiAssetBacktester().run_strategy(
            MultiAssetBacktestRequest(
                bars_by_symbol=bars_by_symbol,
                initial_balance=paper_cfg.initial_balance,
                leverage=paper_cfg.leverage,
                commission_type=paper_cfg.commission_type,
                commission_value=paper_cfg.commission_value,
            ),
            pine_bt,
        )

        pine_paper = PineStrategyAdapter(
            "pine_momentum_1",
            pine_signal_eval,
            symbols=("ETHUSDT",),
            timeframe="1h",
        )
        node = TradingNode(
            TradingNodeConfig(mode="PAPER", paper_config=paper_cfg),
            clock=TestClock(start_time_ns=0),
        )
        node.add_strategy(pine_paper)
        paper_res = node.run_bars(bars_by_symbol)

        self.assertGreater(len(pine_bt.submitted_orders), 0)
        self.assertTrue(all(o.strategy_id == "pine_momentum_1" for o in pine_bt.submitted_orders))
        self.assertEqual(len(bt_res.orders), len(paper_res.orders))
        self.assertEqual(abs(bt_res.final_equity - paper_res.final_equity), 0.0)


if __name__ == "__main__":
    unittest.main()
