"""Unit & integration tests for Issue #47 Execution Slicing Engine (TWAP, VWAP, Iceberg)."""

from __future__ import annotations

import math
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from BE import agent_risk
from zonetrading_sdk.capabilities import PAPER_CAPABILITIES
from zonetrading_sdk.connectors.paper import PaperConnector
from zonetrading_sdk.errors import InvalidQuantityError
from zonetrading_sdk.execution.autonomous import AutonomousExecutionGuard
from zonetrading_sdk.execution.registry import ConnectorRegistry
from zonetrading_sdk.execution.router import ExecutionRouter
from zonetrading_sdk.execution.slicing import (
    IcebergExecutor,
    SliceScheduleItem,
    SlicingReport,
    TWAPExecutor,
    VWAPExecutor,
)
from zonetrading_sdk.models import (
    AccountSnapshot,
    CanonicalOrder,
    CanonicalPosition,
    ExecutionReceipt,
    OrderModifyRequest,
    OrderRequest,
    SymbolSpec,
)


class _RecordingConnector:
    """In-memory BrokerConnector recording every submitted slice."""

    def __init__(
        self,
        *,
        provider_id: str = "mock",
        account_id: str = "acc-47",
        trade_mode: str = "PAPER",
        spec: SymbolSpec | None = None,
        specs: dict[str, SymbolSpec] | None = None,
        fill_price: float = 100.0,
        on_place: callable | None = None,
    ) -> None:
        self.provider_id = provider_id
        self.account_id = account_id
        self.label = f"Mock {provider_id}:{account_id}"
        self._trade_mode = trade_mode
        self._spec = spec or SymbolSpec(
            symbol="BTCUSDT",
            min_qty=0.01,
            qty_step=0.01,
            max_qty=100.0,
            tick_size=0.01,
            contract_size=1.0,
        )
        self._specs = dict(specs) if specs else {}
        self._fill_price = fill_price
        self._on_place = on_place
        self.place_calls: list[OrderRequest] = []
        self._seq = 0

    def capabilities(self):
        return PAPER_CAPABILITIES

    def connect(self) -> None:
        return None

    def disconnect(self) -> None:
        return None

    def health(self) -> dict:
        return {"ok": True, "status": "connected"}

    def get_account_snapshot(self) -> AccountSnapshot:
        return AccountSnapshot(
            provider_id=self.provider_id,
            account_id=self.account_id,
            trade_mode=self._trade_mode,
            currency="USD",
            balance=1_000_000.0,
            equity=1_000_000.0,
            margin=0.0,
            free_margin=1_000_000.0,
            unrealized_pnl=0.0,
        )

    def get_positions(self) -> list[CanonicalPosition]:
        return []

    def get_open_orders(self) -> list[CanonicalOrder]:
        return []

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        return self._specs.get(symbol, self._spec)

    def place_order(self, req: OrderRequest) -> ExecutionReceipt:
        self._seq += 1
        self.place_calls.append(req)
        if self._on_place is not None:
            self._on_place(self._seq, req)
        return ExecutionReceipt(
            client_order_id=req.client_order_id,
            broker_order_id=f"brk-{self._seq}",
            status="FILLED",
            filled_qty=float(req.quantity),
            avg_fill_price=float(req.price or self._fill_price),
            commission=round(float(req.quantity) * 0.001, 6),
        )

    def modify_order(self, order_id: str, mod: OrderModifyRequest) -> ExecutionReceipt:
        raise NotImplementedError

    def cancel_order(self, order_id: str) -> ExecutionReceipt:
        raise NotImplementedError

    def close_position(
        self, position_id: str, quantity: float | None = None
    ) -> ExecutionReceipt:
        raise NotImplementedError

    def reconcile_order(
        self, client_order_id: str, symbol: str | None = None
    ) -> ExecutionReceipt | None:
        return None


class ExecutionSlicingTests(unittest.TestCase):
    def _setup_router(
        self,
        tmp_dir: str,
        *,
        owner_id: str = "owner-47",
        spec: SymbolSpec | None = None,
        on_place: callable | None = None,
    ) -> tuple[ExecutionRouter, _RecordingConnector, str]:
        db_path = Path(tmp_dir) / "slicing.sqlite3"
        os.environ["OPENCHARTS_USERS_DB"] = str(db_path)
        agent_risk.save_policy(
            owner_id,
            {
                "max_lot": 1000.0,
                "max_open_positions": 50,
                "require_sl": False,
                "max_orders_per_minute": 100,
                "max_orders_per_day": 500,
            },
        )
        reg = ConnectorRegistry()
        conn = _RecordingConnector(spec=spec, on_place=on_place)
        acct_key = reg.register(conn)
        guard = AutonomousExecutionGuard()
        router = ExecutionRouter(
            reg,
            rate_per_sec=1000.0,
            burst=1000.0,
            autonomous_guard=guard,
        )
        return router, conn, acct_key

    def test_twap_equal_slicing_carry_forward_and_schedule(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            with patch.dict(os.environ, {}, clear=False):
                router, conn, acct_key = self._setup_router(
                    td,
                    spec=SymbolSpec(
                        symbol="BTCUSDT",
                        min_qty=0.01,
                        qty_step=0.01,
                        max_qty=10.0,
                        tick_size=0.01,
                        contract_size=1.0,
                    ),
                )
                sleeps: list[float] = []
                twap = TWAPExecutor(
                    router,
                    num_slices=3,
                    duration_seconds=30.0,
                    sleep_fn=sleeps.append,
                )
                report = twap.execute(
                    owner_id="owner-47",
                    account_key=acct_key,
                    symbol="BTCUSDT",
                    side="BUY",
                    target_qty=1.0,
                    client_order_id_prefix="twap_btc",
                )

                self.assertIsInstance(report, SlicingReport)
                self.assertEqual(report.status, "COMPLETED")
                self.assertEqual(report.algorithm, "TWAP")
                self.assertEqual(report.rounded_target_qty, 1.0)
                self.assertAlmostEqual(report.filled_qty, 1.0, places=9)
                self.assertEqual(report.remaining_qty, 0.0)
                self.assertEqual(report.num_slices_planned, 3)
                self.assertEqual(report.num_slices_executed, 3)
                self.assertIsNone(report.aborted_reason)

                # 1.0 / 3 -> 0.33, 0.33, 0.34 (carry forward preserves exact total = 1.0)
                qtys = [c.quantity for c in conn.place_calls]
                self.assertEqual(qtys, [0.33, 0.33, 0.34])
                self.assertAlmostEqual(sum(qtys), 1.0, places=9)
                self.assertEqual(
                    [c.client_order_id for c in conn.place_calls],
                    ["twap_btc_s0", "twap_btc_s1", "twap_btc_s2"],
                )
                # 3 slices over 30s -> 2 sleeps of 15s between slices
                self.assertEqual(sleeps, [15.0, 15.0])

    def test_twap_sub_min_qty_buckets_carry_forward_zero_dust(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            with patch.dict(os.environ, {}, clear=False):
                vn_spec = SymbolSpec(
                    symbol="VNM",
                    min_qty=100.0,
                    qty_step=100.0,
                    max_qty=5000.0,
                    tick_size=10.0,
                    contract_size=1.0,
                    quote_currency="VND",
                )
                router, conn, acct_key = self._setup_router(td, spec=vn_spec)
                sleeps: list[float] = []
                # 350 rounds down to 300 (qty_step=100); 5 slices -> 60/slice (< min_qty=100)
                # Carry forward yields [100, 100, 100] with 0 < min_qty dust!
                twap = TWAPExecutor(
                    router,
                    num_slices=5,
                    interval_seconds=2.0,
                    sleep_fn=sleeps.append,
                )
                report = twap.execute(
                    owner_id="owner-47",
                    account_key=acct_key,
                    symbol="VNM",
                    side="BUY",
                    target_qty=350.0,
                    client_order_id_prefix="twap_vnm",
                )

                self.assertEqual(report.status, "COMPLETED")
                self.assertEqual(report.rounded_target_qty, 300.0)
                self.assertEqual(report.filled_qty, 300.0)
                self.assertEqual(report.remaining_qty, 0.0)
                qtys = [c.quantity for c in conn.place_calls]
                self.assertEqual(qtys, [100.0, 100.0, 100.0])
                self.assertTrue(all(q >= vn_spec.min_qty for q in qtys))
                self.assertEqual(sum(qtys), 300.0)

    def test_vwap_uniform_fallback_and_skewed_profile(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            with patch.dict(os.environ, {}, clear=False):
                spec = SymbolSpec(
                    symbol="ETHUSDT",
                    min_qty=0.01,
                    qty_step=0.01,
                    max_qty=50.0,
                    tick_size=0.01,
                    contract_size=1.0,
                )
                router, conn, acct_key = self._setup_router(td, spec=spec)

                # 1. Uniform fallback when volume_profile=None
                vwap_uniform = VWAPExecutor(router, num_slices=4, sleep_fn=lambda _: None)
                rep_uniform = vwap_uniform.execute(
                    owner_id="owner-47",
                    account_key=acct_key,
                    symbol="ETHUSDT",
                    side="BUY",
                    target_qty=2.0,
                    client_order_id_prefix="vwap_uni",
                )
                self.assertEqual(rep_uniform.status, "COMPLETED")
                self.assertEqual(
                    [c.quantity for c in conn.place_calls],
                    [0.5, 0.5, 0.5, 0.5],
                )

                # 2. Skewed profile (unnormalized weights + dust conservation)
                conn.place_calls.clear()
                vwap_skewed = VWAPExecutor(
                    router,
                    volume_profile=[10.0, 70.0, 20.0],
                    sleep_fn=lambda _: None,
                )
                rep_skewed = vwap_skewed.execute(
                    owner_id="owner-47",
                    account_key=acct_key,
                    symbol="ETHUSDT",
                    side="SELL",
                    target_qty=1.05,
                    client_order_id_prefix="vwap_skew",
                )
                self.assertEqual(rep_skewed.status, "COMPLETED")
                self.assertEqual(rep_skewed.rounded_target_qty, 1.05)
                self.assertAlmostEqual(rep_skewed.filled_qty, 1.05, places=9)
                qtys = [c.quantity for c in conn.place_calls]
                # 10% of 1.05 = 0.105 -> 0.10 (carry 0.005)
                # 70% of 1.05 + 0.005 = 0.74 -> 0.74
                # 20% of 1.05 = 0.21 -> 0.21
                self.assertEqual(qtys, [0.1, 0.74, 0.21])
                self.assertAlmostEqual(sum(qtys), 1.05, places=9)

    def test_iceberg_vn_stock_lot100_and_dust_folding(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            with patch.dict(os.environ, {}, clear=False):
                # Case A: Standard VN-Stock (qty_step=100, min_qty=100)
                vn_spec = SymbolSpec(
                    symbol="HPG",
                    min_qty=100.0,
                    qty_step=100.0,
                    max_qty=1000.0,
                    tick_size=50.0,
                    contract_size=1.0,
                    quote_currency="VND",
                )
                router, conn, acct_key = self._setup_router(td, spec=vn_spec)
                iceberg_vn = IcebergExecutor(
                    router,
                    visible_qty=200.0,
                    interval_seconds=1.0,
                    sleep_fn=lambda _: None,
                )
                # 550 rounds down to 500 -> [200, 200, 100]
                rep_vn = iceberg_vn.execute(
                    owner_id="owner-47",
                    account_key=acct_key,
                    symbol="HPG",
                    side="BUY",
                    target_qty=550.0,
                    client_order_id_prefix="ice_hpg",
                )
                self.assertEqual(rep_vn.status, "COMPLETED")
                self.assertEqual(rep_vn.rounded_target_qty, 500.0)
                self.assertEqual([c.quantity for c in conn.place_calls], [200.0, 200.0, 100.0])

                # Case B: qty_step=10, min_qty=100 -> 450 with visible=200 leaves 50 (< min_qty) dust
                # Dust 50 folds into last slice -> [200, 250] (0 orphan dust!)
                conn.place_calls.clear()
                dust_spec = SymbolSpec(
                    symbol="FPT",
                    min_qty=100.0,
                    qty_step=10.0,
                    max_qty=500.0,
                    tick_size=10.0,
                    contract_size=1.0,
                )
                conn._specs["FPT"] = dust_spec
                rep_fold = iceberg_vn.execute(
                    owner_id="owner-47",
                    account_key=acct_key,
                    symbol="FPT",
                    side="BUY",
                    target_qty=450.0,
                    symbol_spec=dust_spec,
                    client_order_id_prefix="ice_fpt",
                )
                self.assertEqual(rep_fold.status, "COMPLETED")
                self.assertEqual([c.quantity for c in conn.place_calls], [200.0, 250.0])
                self.assertEqual(sum(c.quantity for c in conn.place_calls), 450.0)

                # Case C: Rebalance when last slice is at max_qty (500) and dust is 50 (< min_qty=100)
                # target=1050, visible=500, max_qty=500 -> [500, 450, 100] (all in [100, 500], sum=1050)
                conn.place_calls.clear()
                iceberg_max = IcebergExecutor(router, visible_qty=500.0, sleep_fn=lambda _: None)
                rep_rebal = iceberg_max.execute(
                    owner_id="owner-47",
                    account_key=acct_key,
                    symbol="FPT",
                    side="BUY",
                    target_qty=1050.0,
                    symbol_spec=dust_spec,
                    client_order_id_prefix="ice_rebal",
                )
                self.assertEqual(rep_rebal.status, "COMPLETED")
                qtys_rebal = [c.quantity for c in conn.place_calls]
                self.assertEqual(qtys_rebal, [500.0, 450.0, 100.0])
                self.assertTrue(all(dust_spec.min_qty <= q <= dust_spec.max_qty for q in qtys_rebal))
                self.assertEqual(sum(qtys_rebal), 1050.0)

    def test_invalid_target_qty_raises_upfront(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            with patch.dict(os.environ, {}, clear=False):
                vn_spec = SymbolSpec(
                    symbol="VNM",
                    min_qty=100.0,
                    qty_step=100.0,
                    max_qty=5000.0,
                    tick_size=10.0,
                    contract_size=1.0,
                )
                router, conn, acct_key = self._setup_router(td, spec=vn_spec)
                twap = TWAPExecutor(router, num_slices=3, sleep_fn=lambda _: None)

                for bad_qty in (0.0, -50.0, 99.0, float("nan"), float("inf"), float("-inf")):
                    with self.assertRaises(InvalidQuantityError):
                        twap.execute(
                            owner_id="owner-47",
                            account_key=acct_key,
                            symbol="VNM",
                            side="BUY",
                            target_qty=bad_qty,
                            client_order_id_prefix=f"bad_{bad_qty}",
                        )
                self.assertEqual(len(conn.place_calls), 0)

                with self.assertRaises(InvalidQuantityError):
                    IcebergExecutor(router, visible_qty=0.0)
                with self.assertRaises(InvalidQuantityError):
                    IcebergExecutor(router, visible_qty=math.nan)

    def test_mid_execution_kill_switch_abort_and_reduce_only_bypass(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            with patch.dict(os.environ, {}, clear=False):
                spec = SymbolSpec(
                    symbol="BTCUSDT",
                    min_qty=0.1,
                    qty_step=0.1,
                    max_qty=10.0,
                    tick_size=0.01,
                    contract_size=1.0,
                )
                router_box: list[ExecutionRouter] = []

                def trigger_kill_after_first(seq: int, _req: OrderRequest) -> None:
                    if seq == 1 and router_box:
                        router_box[0].autonomous_guard.set_kill_switch(
                            "owner-47", active=True, reason="Emergency halt"
                        )

                router, conn, acct_key = self._setup_router(
                    td, spec=spec, on_place=trigger_kill_after_first
                )
                router_box.append(router)

                sleeps: list[float] = []
                twap = TWAPExecutor(
                    router,
                    num_slices=4,
                    interval_seconds=5.0,
                    sleep_fn=sleeps.append,
                )

                # 1. Normal entry order aborts cleanly after slice 0 when Kill Switch triggers
                report_abort = twap.execute(
                    owner_id="owner-47",
                    account_key=acct_key,
                    symbol="BTCUSDT",
                    side="BUY",
                    target_qty=0.4,
                    reduce_only=False,
                    client_order_id_prefix="ks_abort",
                )
                self.assertEqual(report_abort.status, "ABORTED")
                self.assertEqual(report_abort.num_slices_planned, 4)
                self.assertEqual(report_abort.num_slices_executed, 1)
                self.assertAlmostEqual(report_abort.filled_qty, 0.1, places=9)
                self.assertAlmostEqual(report_abort.remaining_qty, 0.3, places=9)
                self.assertEqual(report_abort.aborted_error_code, "kill_switch_active")
                self.assertIsNotNone(report_abort.aborted_reason)
                self.assertEqual(len(conn.place_calls), 1)
                # Kill switch was already active before slice 1 -> skipped unnecessary sleep
                self.assertEqual(sleeps, [])

                # 2. reduce_only=True MUST bypass active Kill Switch AND Circuit Breaker
                conn.place_calls.clear()
                router.autonomous_guard.record_trade_outcome(
                    "owner-47",
                    "bot-exit",
                    pnl=-500.0,
                    max_daily_loss=100.0,
                )
                report_reduce = twap.execute(
                    owner_id="owner-47",
                    account_key=acct_key,
                    symbol="BTCUSDT",
                    side="SELL",
                    target_qty=0.4,
                    reduce_only=True,
                    client_order_id_prefix="ks_reduce",
                    bot_id="bot-exit",
                )
                self.assertEqual(report_reduce.status, "COMPLETED")
                self.assertIsNone(report_reduce.aborted_reason)
                self.assertEqual(report_reduce.num_slices_executed, 4)
                self.assertAlmostEqual(report_reduce.filled_qty, 0.4, places=9)
                self.assertEqual(report_reduce.remaining_qty, 0.0)
                self.assertEqual(len(conn.place_calls), 4)

    def test_mid_execution_circuit_breaker_abort(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            with patch.dict(os.environ, {}, clear=False):
                spec = SymbolSpec(
                    symbol="BTCUSDT",
                    min_qty=0.1,
                    qty_step=0.1,
                    max_qty=10.0,
                    tick_size=0.01,
                    contract_size=1.0,
                )
                router_box: list[ExecutionRouter] = []

                def trip_breaker_after_two(seq: int, _req: OrderRequest) -> None:
                    if seq == 2 and router_box:
                        router_box[0].autonomous_guard.record_trade_outcome(
                            "owner-47",
                            "bot-cb",
                            pnl=-1000.0,
                            max_daily_loss=100.0,
                        )

                router, conn, acct_key = self._setup_router(
                    td, spec=spec, on_place=trip_breaker_after_two
                )
                router_box.append(router)

                iceberg = IcebergExecutor(router, visible_qty=0.2, sleep_fn=lambda _: None)
                report = iceberg.execute(
                    owner_id="owner-47",
                    account_key=acct_key,
                    symbol="BTCUSDT",
                    side="BUY",
                    target_qty=0.6,
                    client_order_id_prefix="cb_abort",
                    bot_id="bot-cb",
                )
                self.assertEqual(report.status, "ABORTED")
                self.assertEqual(report.num_slices_planned, 3)
                self.assertEqual(report.num_slices_executed, 2)
                self.assertAlmostEqual(report.filled_qty, 0.4, places=9)
                self.assertAlmostEqual(report.remaining_qty, 0.2, places=9)
                self.assertEqual(report.aborted_error_code, "circuit_breaker_tripped")
                self.assertIn("Circuit breaker tripped", report.aborted_reason or "")

    def test_idempotency_replay_and_resume_after_abort(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            with patch.dict(os.environ, {}, clear=False):
                spec = SymbolSpec(
                    symbol="BTCUSDT",
                    min_qty=0.1,
                    qty_step=0.1,
                    max_qty=10.0,
                    tick_size=0.01,
                    contract_size=1.0,
                )
                router_box: list[ExecutionRouter] = []

                def kill_after_first(seq: int, _req: OrderRequest) -> None:
                    if seq == 1 and router_box:
                        router_box[0].autonomous_guard.set_kill_switch(
                            "owner-47", active=True, reason="Temp pause"
                        )

                router, conn, acct_key = self._setup_router(
                    td, spec=spec, on_place=kill_after_first
                )
                router_box.append(router)

                sleeps: list[float] = []
                twap = TWAPExecutor(
                    router,
                    num_slices=3,
                    interval_seconds=1.0,
                    sleep_fn=sleeps.append,
                )

                # Run 1: executes s0, aborts before s1 due to Kill Switch
                first = twap.execute(
                    owner_id="owner-47",
                    account_key=acct_key,
                    symbol="BTCUSDT",
                    side="BUY",
                    target_qty=0.3,
                    client_order_id_prefix="idem_run",
                )
                self.assertEqual(first.status, "ABORTED")
                self.assertEqual(first.num_slices_executed, 1)
                self.assertEqual(len(conn.place_calls), 1)
                first_brk_id = first.receipts[0].broker_order_id

                # Clear kill switch & circuit breaker, disable hook, then resume with SAME client_order_id_prefix
                router.autonomous_guard.set_kill_switch("owner-47", active=False)
                router.autonomous_guard.reset_circuit_breaker("owner-47")
                conn._on_place = None
                resumed = twap.execute(
                    owner_id="owner-47",
                    account_key=acct_key,
                    symbol="BTCUSDT",
                    side="BUY",
                    target_qty=0.3,
                    client_order_id_prefix="idem_run",
                )
                self.assertEqual(resumed.status, "COMPLETED")
                self.assertEqual(resumed.num_slices_executed, 3)
                self.assertAlmostEqual(resumed.filled_qty, 0.3, places=9)
                # s0 came from idempotency cache; only s1 and s2 hit connector
                self.assertEqual(len(conn.place_calls), 3)
                self.assertEqual(resumed.receipts[0].broker_order_id, first_brk_id)
                self.assertEqual(
                    [c.client_order_id for c in conn.place_calls],
                    ["idem_run_s0", "idem_run_s1", "idem_run_s2"],
                )

                # Full replay again -> 0 new broker calls, 0 extra sleeps!
                sleeps.clear()
                replayed = twap.execute(
                    owner_id="owner-47",
                    account_key=acct_key,
                    symbol="BTCUSDT",
                    side="BUY",
                    target_qty=0.3,
                    client_order_id_prefix="idem_run",
                )
                self.assertEqual(replayed.status, "COMPLETED")
                self.assertEqual(len(conn.place_calls), 3)
                self.assertEqual(sleeps, [])
                self.assertEqual(
                    [r.broker_order_id for r in replayed.receipts],
                    [r.broker_order_id for r in resumed.receipts],
                )

    def test_paper_connector_end_to_end_slicing(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            db_path = Path(td) / "paper_slice.sqlite3"
            with patch.dict(os.environ, {"OPENCHARTS_USERS_DB": str(db_path)}):
                agent_risk.save_policy(
                    "user-paper",
                    {
                        "max_lot": 10.0,
                        "max_open_positions": 20,
                        "require_sl": False,
                    },
                )
                reg = ConnectorRegistry()
                paper = PaperConnector(
                    owner_id="user-paper",
                    in_memory=True,
                    quote_provider=lambda sym: (
                        {"bid": 2650.0, "ask": 2650.5, "last": 2650.2},
                        {
                            "tickSize": 0.01,
                            "contractSize": 100.0,
                            "minLot": 0.01,
                            "lotStep": 0.01,
                            "maxLot": 50.0,
                        },
                    ),
                )
                acct_key = reg.register(paper)
                router = ExecutionRouter(reg, rate_per_sec=1000.0, burst=1000.0)
                vwap = VWAPExecutor(
                    router,
                    volume_profile=[0.2, 0.5, 0.3],
                    sleep_fn=lambda _: None,
                )
                report = vwap.execute(
                    owner_id="user-paper",
                    account_key=acct_key,
                    symbol="XAUUSD",
                    side="BUY",
                    target_qty=0.5,
                    expected_trade_mode="PAPER",
                    client_order_id_prefix="paper_xau_vwap",
                )
                self.assertEqual(report.status, "COMPLETED")
                self.assertAlmostEqual(report.filled_qty, 0.5, places=9)
                self.assertGreater(report.avg_fill_price, 2600.0)
                self.assertEqual(report.num_slices_executed, 3)
                self.assertIsInstance(report.schedule[0], SliceScheduleItem)


if __name__ == "__main__":
    unittest.main()
