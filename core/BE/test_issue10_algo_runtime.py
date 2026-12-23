"""Issue #10: Isolated AlgoRuntime, Unified ExecutionRouter & <500ms Reconciliation tests."""

from __future__ import annotations

import json
import os
import sqlite3
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE import access_control, agent_auth, agent_risk, execution_routes
from BE.algo_runtime import (
    AlgoRuntime,
    CircuitBreakerConfig,
    CrossProviderReconciler,
    DeploymentCircuitBreaker,
    DeploymentConfig,
)
from BE.algo_runtime.routes import router as algo_runtime_router
from BE.algo_runtime.routes import set_algo_runtime_provider
from BE.algo_runtime.worker import IsolatedStrategyWorker, WorkerTimeoutError
from BE.events_routes import get_event_feed_store, reset_event_feed_stores
from BE.trading_sessions import router as trading_router
from BE.agent_routes import router as agent_router
from BE.user_sync import router as auth_router
from BE.user_access import create_user, invalidate_cache
from BE import runtime_config
from BE.workspace_storage import connection as workspace_connection
from zonetrading_sdk.capabilities import ExecutionCapabilities
from zonetrading_sdk.connectors.paper import PaperConnector
from zonetrading_sdk.errors import CanonicalBrokerError
from zonetrading_sdk.events_feed import (
    EventFeedStore,
    MarketEvent,
    NewsBlackoutConfig,
    NewsBlackoutFilter,
)
from zonetrading_sdk.execution.autonomous import AutonomousExecutionGuard
from zonetrading_sdk.execution.registry import ConnectorRegistry
from zonetrading_sdk.execution.router import ExecutionRouter, _init_sdk_tables
from zonetrading_sdk.models import (
    AccountSnapshot,
    CanonicalOrder,
    CanonicalPosition,
    ExecutionReceipt,
    OrderModifyRequest,
    OrderRequest,
    SymbolSpec,
)


# --- Top-level picklable strategy callables for multiprocessing 'spawn' -----


def _ipc_signal_strategy(tick: dict[str, Any], state: dict[str, Any]) -> list[dict[str, Any]]:
    """Verifies child worker environment isolation (no broker/JWT secrets) and emits OrderIntent."""
    assert "BINANCE_API_SECRET" not in os.environ
    assert "OPENCHARTS_JWT_SECRET" not in os.environ
    state["seen"] = state.get("seen", 0) + 1
    return [
        {
            "symbol": str(tick.get("symbol") or "XAUUSD"),
            "side": str(tick.get("side") or "BUY"),
            "orderType": "MARKET",
            "quantity": float(tick.get("quantity") or 0.1),
            "stopLoss": tick.get("stopLoss"),
            "takeProfit": tick.get("takeProfit"),
            "reduceOnly": bool(tick.get("reduceOnly", False)),
            "reason": f"child_pid={os.getpid()}:seq={state['seen']}",
        }
    ]


def _hanging_strategy(tick: dict[str, Any], state: dict[str, Any]) -> list[dict[str, Any]]:
    time.sleep(5.0)
    return []


def _failing_strategy(tick: dict[str, Any], state: dict[str, Any]) -> list[dict[str, Any]]:
    raise RuntimeError("simulated strategy division by zero")


def _memory_hog_strategy(tick: dict[str, Any], state: dict[str, Any]) -> list[dict[str, Any]]:
    # Allocate ~24 MB so a 16 MB watchdog catches it cleanly
    state["blob"] = bytearray(24 * 1024 * 1024)
    return []


def _fake_quote_provider(symbol: str) -> tuple[dict[str, float], dict[str, Any]]:
    return (
        {"bid": 2650.0, "ask": 2650.5},
        {
            "minLot": 0.01,
            "lotStep": 0.01,
            "maxLot": 100.0,
            "tickSize": 0.01,
            "valuePerPrice": 100.0,
        },
    )


class _FakeBrokerConnector:
    def __init__(
        self,
        *,
        provider_id: str = "fake",
        account_id: str = "live",
        trade_mode: str = "LIVE",
    ) -> None:
        self.provider_id = provider_id
        self.account_id = account_id
        self.label = f"Fake {trade_mode}"
        self.trade_mode = trade_mode
        self.placed: list[OrderRequest] = []
        self.positions: list[CanonicalPosition] = []
        self.open_orders: list[CanonicalOrder] = []
        self.reconcile_map: dict[str, ExecutionReceipt] = {}
        self._seq = 0

    def capabilities(self) -> ExecutionCapabilities:
        return ExecutionCapabilities(
            supports_short=True,
            supports_limit_orders=True,
            supports_stop_orders=True,
            supports_user_stream_ws=True,
        )

    def connect(self) -> None:
        return None

    def disconnect(self) -> None:
        return None

    def health(self) -> dict[str, Any]:
        return {"ok": True, "status": "connected"}

    def get_account_snapshot(self) -> AccountSnapshot:
        return AccountSnapshot(
            provider_id=self.provider_id,
            account_id="9010",
            trade_mode=self.trade_mode,  # type: ignore[arg-type]
            currency="USD",
            balance=50000.0,
            equity=50000.0,
            margin=0.0,
            free_margin=50000.0,
            unrealized_pnl=0.0,
        )

    def get_positions(self) -> list[CanonicalPosition]:
        return list(self.positions)

    def get_open_orders(self) -> list[CanonicalOrder]:
        return list(self.open_orders)

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        return SymbolSpec(
            symbol=symbol,
            min_qty=0.01,
            max_qty=100.0,
            qty_step=0.01,
            tick_size=0.01,
            contract_size=100.0,
        )

    def get_reference_price(self, symbol: str) -> float:
        return 2650.0

    def place_order(self, req: OrderRequest) -> ExecutionReceipt:
        self._seq += 1
        self.placed.append(req)
        return ExecutionReceipt(
            client_order_id=req.client_order_id,
            broker_order_id=f"BRK-{self._seq}",
            status="FILLED",
            filled_qty=req.quantity,
            avg_fill_price=2650.5,
            latency_ms=1,
        )

    def modify_order(self, order_id: str, mod: OrderModifyRequest) -> ExecutionReceipt:
        raise NotImplementedError

    def cancel_order(self, order_id: str) -> ExecutionReceipt:
        raise NotImplementedError

    def close_position(self, position_id: str, quantity: float | None = None) -> ExecutionReceipt:
        raise NotImplementedError

    def reconcile_order(
        self, client_order_id: str, symbol: str | None = None
    ) -> ExecutionReceipt | None:
        return self.reconcile_map.get(client_order_id)


def _human_principal(user_id: str) -> SimpleNamespace:
    return SimpleNamespace(
        authenticated=True,
        user_id=user_id,
        email=f"{user_id}@test.local",
        is_agent=False,
        agent_token_id=None,
        agent_token_name=None,
        agent_scopes=frozenset(),
    )


def _agent_principal(user_id: str) -> SimpleNamespace:
    return SimpleNamespace(
        authenticated=True,
        user_id=user_id,
        email=f"{user_id}@test.local",
        is_agent=True,
        agent_token_id="tok_agent_10",
        agent_token_name="Algo-Bot",
        agent_scopes=frozenset(agent_auth.AGENT_SCOPE_SET),
    )


class Issue10AlgoRuntimeTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self._db_path = Path(self._tmp.name) / "issue10_workspace.sqlite3"
        self._events_db_path = Path(self._tmp.name) / "issue10_events.sqlite3"
        self._env_patch = patch.dict(
            os.environ,
            {
                "OPENCHARTS_USERS_DB": str(self._db_path),
                "ZONETRADING_EVENTS_DB": str(self._events_db_path),
                "BINANCE_API_SECRET": "super-secret-must-not-leak-to-worker",
                "OPENCHARTS_JWT_SECRET": "jwt-secret-must-not-leak-to-worker",
            },
        )
        self._env_patch.start()
        self.addCleanup(self._env_patch.stop)
        reset_event_feed_stores()
        self.addCleanup(reset_event_feed_stores)

        self.guard = AutonomousExecutionGuard()
        self.registry = ConnectorRegistry()
        self.paper_alice = PaperConnector(
            account_id="default",
            owner_id="user:alice-10",
            quote_provider=_fake_quote_provider,
        )
        self.fake_live = _FakeBrokerConnector(
            provider_id="fake", account_id="live", trade_mode="LIVE"
        )
        self.registry.register(self.paper_alice)
        self.registry.register(self.fake_live)
        self.exec_router = ExecutionRouter(
            self.registry,
            rate_per_sec=500.0,
            burst=500.0,
            autonomous_guard=self.guard,
        )
        execution_routes.set_execution_router_provider(lambda: self.exec_router)
        self.addCleanup(lambda: execution_routes.set_execution_router_provider(None))

        self.fake_now = 1000.0
        self.runtime = AlgoRuntime(clock=lambda: self.fake_now)
        set_algo_runtime_provider(lambda: self.runtime)
        self.addCleanup(self.runtime.stop_all)
        self.addCleanup(lambda: set_algo_runtime_provider(None))

        self.app = FastAPI()
        self.app.include_router(execution_routes.router)
        self.app.include_router(algo_runtime_router)
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)

    def _auth_dispatch(self, token: str) -> SimpleNamespace:
        if token == "Bearer human-alice":
            return _human_principal("alice-10")
        if token == "Bearer human-bob":
            return _human_principal("bob-10")
        if token == "Bearer agent-alice":
            return _agent_principal("alice-10")
        raise access_control.http_error(401, access_control.SESSION_INVALID)

    def test_three_runtime_modes_ipc_boundary_and_live_controlled_gate(self) -> None:
        # 1. BACKTEST mode: isolated worker generates intents, simulated only (0 broker orders)
        bt_result = self.runtime.run_backtest_bars(
            DeploymentConfig(
                owner_id="alice-10",
                mode="BACKTEST",
                account_key="fake:live",
                strategy=_ipc_signal_strategy,
            ),
            bars=[
                {"symbol": "XAUUSD", "side": "BUY", "close": 2640.0, "quantity": 0.1},
                {"symbol": "XAUUSD", "side": "SELL", "close": 2660.0, "quantity": 0.1, "reduceOnly": True},
            ],
        )
        self.assertEqual(bt_result["ticks"], 2)
        self.assertEqual(len(bt_result["simulatedTrades"]), 2)
        self.assertEqual(len(self.fake_live.placed), 0)
        # Verify child ran in separate OS PID without secrets
        self.assertNotIn(f"child_pid={os.getpid()}:", bt_result["simulatedTrades"][0]["reason"])

        # Verify worker.py itself never imports ExecutionRouter / execution_routes or uses RLIMIT_AS
        import ast
        import inspect
        from BE.algo_runtime import worker as worker_mod

        tree = ast.parse(inspect.getsource(worker_mod))
        imported = []
        attrs = []
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imported.extend(alias.name for alias in node.names)
            elif isinstance(node, ast.ImportFrom) and node.module:
                imported.append(node.module)
            elif isinstance(node, ast.Attribute):
                attrs.append(node.attr)
        self.assertFalse(any("execution" in m or "router" in m for m in imported))
        self.assertNotIn("RLIMIT_AS", attrs)

        # 2. PAPER_FORWARD mode: expected_trade_mode="PAPER" -> PaperConnector via ExecutionRouter
        dep_paper = self.runtime.start_deployment(
            DeploymentConfig(
                owner_id="alice-10",
                mode="PAPER_FORWARD",
                account_key="paper:default",
                strategy=_ipc_signal_strategy,
            )
        )
        self.assertEqual(dep_paper["expectedTradeMode"], "PAPER")
        self.assertTrue(dep_paper["workerAlive"])
        self.assertNotEqual(dep_paper["workerPid"], os.getpid())

        step_paper = self.runtime.step_tick(
            dep_paper["deploymentId"],
            {"symbol": "XAUUSD", "side": "BUY", "quantity": 0.2, "stopLoss": 2630.0},
            owner_id="alice-10",
        )
        self.assertEqual(len(step_paper["dispatched"]), 1)
        self.assertEqual(step_paper["dispatched"][0]["status"], "FILLED")
        self.assertEqual(len(self.paper_alice.get_positions()), 1)

        # Pointing PAPER_FORWARD at a LIVE account must fail TradeModeMismatchError (409)
        dep_bad_mode = self.runtime.start_deployment(
            DeploymentConfig(
                owner_id="alice-10",
                mode="PAPER_FORWARD",
                account_key="fake:live",
                strategy=_ipc_signal_strategy,
            )
        )
        step_bad = self.runtime.step_tick(
            dep_bad_mode["deploymentId"],
            {"symbol": "XAUUSD", "side": "BUY", "quantity": 0.1, "stopLoss": 2630.0},
            owner_id="alice-10",
        )
        self.assertEqual(len(step_bad["dispatched"]), 0)
        self.assertEqual(step_bad["blocked"][0]["code"], "TRADE_MODE_MISMATCH")

        # 3. LIVE_CONTROLLED mode: blocked (403) until AUTONOMOUS_LIVE & allow_live_execution=True
        with self.assertRaises(CanonicalBrokerError) as ctx_403:
            self.runtime.start_deployment(
                DeploymentConfig(
                    owner_id="alice-10",
                    mode="LIVE_CONTROLLED",
                    account_key="fake:live",
                    strategy=_ipc_signal_strategy,
                )
            )
        self.assertEqual(ctx_403.exception.status_code, 403)
        self.assertEqual(ctx_403.exception.code, "live_controlled_forbidden")

        # Enable AUTONOMOUS_LIVE + allow_live_execution=True
        agent_risk.save_policy(
            "alice-10",
            {"autonomy_mode": "AUTONOMOUS_LIVE", "allow_live_execution": True},
        )
        dep_live = self.runtime.start_deployment(
            DeploymentConfig(
                owner_id="alice-10",
                mode="LIVE_CONTROLLED",
                account_key="fake:live",
                strategy=_ipc_signal_strategy,
            )
        )
        step_live = self.runtime.step_tick(
            dep_live["deploymentId"],
            {"symbol": "XAUUSD", "side": "BUY", "quantity": 0.15, "stopLoss": 2635.0},
            owner_id="alice-10",
        )
        self.assertEqual(len(step_live["dispatched"]), 1)
        self.assertEqual(len(self.fake_live.placed), 1)
        self.assertEqual(self.fake_live.placed[0].expected_trade_mode, "LIVE")

    def test_worker_timeout_memory_watchdog_and_circuit_breaker_stale_feed(self) -> None:
        # 1. Worker timeout (terminate -> kill) + consecutive errors auto-halt
        dep_hang = self.runtime.start_deployment(
            DeploymentConfig(
                owner_id="alice-10",
                mode="BACKTEST",
                account_key="fake:live",
                strategy=_hanging_strategy,
                tick_timeout_sec=0.15,
                max_consecutive_errors=2,
            )
        )
        with self.assertRaises(CanonicalBrokerError) as ctx1:
            self.runtime.step_tick(dep_hang["deploymentId"], {"close": 100.0}, owner_id="alice-10")
        self.assertEqual(ctx1.exception.code, "worker_timeout")
        self.assertFalse(ctx1.exception.extra["halted"])

        # Direct worker timeout test verifying child PID is killed cleanly
        w = IsolatedStrategyWorker(_hanging_strategy, tick_timeout_sec=0.15)
        w.start()
        pid = w.pid
        self.assertIsNotNone(pid)
        with self.assertRaises(WorkerTimeoutError):
            w.execute_tick({"close": 100.0})
        self.assertFalse(w.is_alive())

        # 2. Consecutive strategy errors trip circuit breaker
        dep_err = self.runtime.start_deployment(
            DeploymentConfig(
                owner_id="alice-10",
                mode="BACKTEST",
                account_key="fake:live",
                strategy=_failing_strategy,
                max_consecutive_errors=2,
            )
        )
        with self.assertRaises(CanonicalBrokerError) as e1:
            self.runtime.step_tick(dep_err["deploymentId"], {"close": 100.0}, owner_id="alice-10")
        self.assertFalse(e1.exception.extra["halted"])
        with self.assertRaises(CanonicalBrokerError) as e2:
            self.runtime.step_tick(dep_err["deploymentId"], {"close": 100.0}, owner_id="alice-10")
        self.assertTrue(e2.exception.extra["halted"])
        summary_err = self.runtime.get_deployment(dep_err["deploymentId"], owner_id="alice-10")
        self.assertEqual(summary_err["status"], "HALTED")
        self.assertEqual(summary_err["circuitBreaker"]["haltCode"], "consecutive_errors")

        # 3. Stale-feed protection trips circuit breaker when now - last_feed_ts > max_stale_feed_sec
        dep_stale = self.runtime.start_deployment(
            DeploymentConfig(
                owner_id="alice-10",
                mode="BACKTEST",
                account_key="fake:live",
                strategy=_ipc_signal_strategy,
                max_stale_feed_sec=5.0,
            )
        )
        self.fake_now += 6.5
        with self.assertRaises(CanonicalBrokerError) as e_stale:
            self.runtime.step_tick(
                dep_stale["deploymentId"],
                {"symbol": "XAUUSD", "side": "BUY", "quantity": 0.1},
                owner_id="alice-10",
            )
        self.assertEqual(e_stale.exception.code, "stale_feed")
        self.assertEqual(e_stale.exception.status_code, 423)

        # 4. RSS memory watchdog kills worker exceeding max_memory_mb
        dep_mem = self.runtime.start_deployment(
            DeploymentConfig(
                owner_id="alice-10",
                mode="BACKTEST",
                account_key="fake:live",
                strategy=_memory_hog_strategy,
                max_memory_mb=16.0,
            )
        )
        with self.assertRaises(CanonicalBrokerError) as e_mem:
            self.runtime.step_tick(dep_mem["deploymentId"], {"close": 100.0}, owner_id="alice-10")
        self.assertEqual(e_mem.exception.code, "worker_memory_limit")
        self.assertEqual(
            self.runtime.get_deployment(dep_mem["deploymentId"], owner_id="alice-10")["status"],
            "HALTED",
        )

    def test_agent_risk_migration_and_news_blackout_with_reduce_only_bypass(self) -> None:
        # 1. Verify legacy table without news_blackout_* columns migrates cleanly via _ensure_risk_columns
        with workspace_connection() as db:
            db.execute("DROP TABLE IF EXISTS agent_risk_policies")
            db.execute(
                """CREATE TABLE agent_risk_policies (
                    owner_id TEXT PRIMARY KEY,
                    max_lot REAL NOT NULL DEFAULT 1.0,
                    max_daily_drawdown_pct REAL NOT NULL DEFAULT 3.0,
                    max_open_positions INTEGER NOT NULL DEFAULT 5,
                    allowed_symbols TEXT NOT NULL DEFAULT '[]',
                    require_sl INTEGER NOT NULL DEFAULT 1,
                    allow_live_execution INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL
                )"""
            )
        pol_default = agent_risk.get_policy("legacy-user")
        self.assertFalse(pol_default.news_blackout_enabled)
        self.assertEqual(pol_default.news_blackout_minutes_before, 15)
        self.assertEqual(pol_default.news_blackout_minutes_after, 15)
        # to_dict() preserves exact 6 keys; to_full_dict() includes news_blackout_*
        self.assertEqual(
            set(pol_default.to_dict().keys()),
            {"max_lot", "max_daily_drawdown_pct", "max_open_positions", "allowed_symbols", "require_sl", "allow_live_execution"},
        )
        self.assertIn("news_blackout_enabled", pol_default.to_full_dict())
        self.assertIn("news_blackout_minutes_before", pol_default.to_full_dict())
        self.assertIn("news_blackout_minutes_after", pol_default.to_full_dict())

        # 2. Seed HIGH impact USD macro event at now + 120s (inside 15m blackout window)
        store = get_event_feed_store()
        now_sec = int(time.time())
        store.upsert(
            MarketEvent(
                event_id="fomc-test-1",
                kind="macro",
                title="US FOMC Rate Decision",
                impact="HIGH",
                currency_or_symbol="USD",
                scheduled_at_sec=now_sec + 120,
                source="mock_ff",
            )
        )

        # 3. Direct ExecutionRouter(news_blackout=...) blocks new entry with 423 NEWS_BLACKOUT_ACTIVE
        blackout = NewsBlackoutFilter(
            store,
            NewsBlackoutConfig(enabled=True, minutes_before=15, minutes_after=15),
        )
        bo_router = ExecutionRouter(
            self.registry,
            rate_per_sec=500.0,
            burst=500.0,
            autonomous_guard=self.guard,
            news_blackout=blackout,
        )
        with self.assertRaises(CanonicalBrokerError) as ctx_bo:
            bo_router.submit_order(
                "alice-10",
                "paper:default",
                OrderRequest(
                    client_order_id="bo-entry-001",
                    symbol="XAUUSD",
                    side="BUY",
                    quantity=0.1,
                    stop_loss=2630.0,
                    expected_trade_mode="PAPER",
                ),
            )
        self.assertEqual(ctx_bo.exception.code, "NEWS_BLACKOUT_ACTIVE")
        self.assertEqual(ctx_bo.exception.status_code, 423)

        # 4. reduce_only=True MUST bypass NewsBlackoutFilter
        close_rec = bo_router.submit_order(
            "alice-10",
            "paper:default",
            OrderRequest(
                client_order_id="bo-reduce-001",
                symbol="XAUUSD",
                side="SELL",
                quantity=0.1,
                expected_trade_mode="PAPER",
                reduce_only=True,
            ),
        )
        self.assertEqual(close_rec.status, "FILLED")

        # 5. AlgoRuntime + execution_routes policy wiring blocks entry and allows reduce_only
        with patch("BE.access_control.principal_for", side_effect=self._auth_dispatch):
            r_put = self.client.put(
                "/api/execution/autonomy",
                headers={"Authorization": "Bearer human-alice"},
                json={
                    "autonomyMode": "AUTONOMOUS_LIVE",
                    "confirmLive": True,
                    "newsBlackoutEnabled": True,
                    "newsBlackoutMinutesBefore": 20,
                    "newsBlackoutMinutesAfter": 10,
                },
            )
            self.assertEqual(r_put.status_code, 200)
            self.assertTrue(r_put.json()["newsBlackoutEnabled"])
            self.assertEqual(r_put.json()["newsBlackoutMinutesBefore"], 20)
            self.assertEqual(r_put.json()["newsBlackoutMinutesAfter"], 10)

        dep_bo = self.runtime.start_deployment(
            DeploymentConfig(
                owner_id="alice-10",
                mode="LIVE_CONTROLLED",
                account_key="fake:live",
                strategy=_ipc_signal_strategy,
            )
        )
        step_entry = self.runtime.step_tick(
            dep_bo["deploymentId"],
            {"symbol": "XAUUSD", "side": "BUY", "quantity": 0.1, "stopLoss": 2630.0},
            owner_id="alice-10",
        )
        self.assertEqual(len(step_entry["dispatched"]), 0)
        self.assertEqual(step_entry["blocked"][0]["code"], "NEWS_BLACKOUT_ACTIVE")

        step_reduce = self.runtime.step_tick(
            dep_bo["deploymentId"],
            {"symbol": "XAUUSD", "side": "SELL", "quantity": 0.1, "reduceOnly": True},
            owner_id="alice-10",
        )
        self.assertEqual(len(step_reduce["dispatched"]), 1)
        self.assertEqual(step_reduce["dispatched"][0]["status"], "FILLED")

    def test_reconciliation_binance_ws_sequence_gap_mt5_snapshot_under_500ms(self) -> None:
        reconciler = self.runtime.reconciler

        # Seed an UNKNOWN idempotency record in SQLite to prove BEGIN IMMEDIATE UNKNOWN -> COMPLETED
        with workspace_connection() as db:
            _init_sdk_tables(db)
            db.execute(
                """INSERT INTO execution_idempotency(
                    owner_id, account_key, client_order_id, fingerprint, status,
                    receipt_json, error_code, error_message, status_code, updated_at
                ) VALUES(?, ?, ?, ?, 'UNKNOWN', NULL, 'ORDER_UNKNOWN', 'timeout', 502, ?)""",
                ("alice-10", "binance-futures:default", "algo_unk_1", "fp_unk_1", time.time()),
            )

        # 1. Binance Futures WS ORDER_TRADE_UPDATE entry fill -> UNKNOWN -> COMPLETED + open position (< 500ms)
        t0 = time.perf_counter()
        ws_open = reconciler.handle_binance_ws_frame(
            "alice-10",
            "binance-futures:default",
            {
                "e": "ORDER_TRADE_UPDATE",
                "E": 1700000001000,
                "seq": 1,
                "o": {
                    "s": "BTCUSDT",
                    "c": "algo_unk_1",
                    "i": 99001,
                    "S": "BUY",
                    "o": "MARKET",
                    "ot": "MARKET",
                    "x": "TRADE",
                    "X": "FILLED",
                    "q": "0.5",
                    "z": "0.5",
                    "l": "0.5",
                    "L": "65000.0",
                    "ap": "65000.0",
                    "rp": "0.0",
                    "t": 1001,
                    "ps": "LONG",
                    "R": False,
                },
            },
        )
        ws_open_ms = (time.perf_counter() - t0) * 1000.0
        self.assertTrue(ws_open["applied"])
        self.assertTrue(ws_open["idempotencyUpdated"])
        self.assertLess(ws_open_ms, 500.0)
        self.assertLess(ws_open["latencyMs"], 500.0)

        with workspace_connection() as db:
            row = db.execute(
                """SELECT status, receipt_json FROM execution_idempotency
                WHERE owner_id=? AND account_key=? AND client_order_id=?""",
                ("alice-10", "binance-futures:default", "algo_unk_1"),
            ).fetchone()
        self.assertEqual(row["status"], "COMPLETED")
        self.assertEqual(json.loads(row["receipt_json"])["brokerOrderId"], "99001")

        # 2. Stale/duplicate WS frame (seq <= 1) is ignored safely
        ws_dup = reconciler.handle_binance_ws_frame(
            "alice-10",
            "binance-futures:default",
            {"e": "ORDER_TRADE_UPDATE", "seq": 1, "o": {"s": "BTCUSDT", "c": "algo_unk_1", "i": 99001}},
        )
        self.assertFalse(ws_dup["applied"])
        self.assertTrue(ws_dup["staleOrDuplicate"])

        # 3. Sequence gap (1 -> 4) triggers REST snapshot fallback + SL hit closes position (< 500ms)
        binance_conn = _FakeBrokerConnector(
            provider_id="binance-futures", account_id="default", trade_mode="DEMO"
        )
        binance_conn.positions = [
            CanonicalPosition(
                position_id="BTCUSDT:LONG",
                symbol="BTCUSDT",
                side="LONG",
                quantity=0.5,
                entry_price=65000.0,
                current_price=64500.0,
                stop_loss=64000.0,
                take_profit=67000.0,
                unrealized_pnl=-250.0,
            )
        ]
        t_gap = time.perf_counter()
        ws_sl_hit = reconciler.handle_binance_ws_frame(
            "alice-10",
            "binance-futures:default",
            {
                "e": "ORDER_TRADE_UPDATE",
                "E": 1700000002000,
                "seq": 4,
                "o": {
                    "s": "BTCUSDT",
                    "c": "sl_exit_99002",
                    "i": 99002,
                    "S": "SELL",
                    "o": "MARKET",
                    "ot": "STOP_MARKET",
                    "x": "TRADE",
                    "X": "FILLED",
                    "q": "0.5",
                    "z": "0.5",
                    "l": "0.5",
                    "L": "64000.0",
                    "ap": "64000.0",
                    "rp": "-500.0",
                    "t": 1002,
                    "ps": "LONG",
                    "R": True,
                },
            },
            connector=binance_conn,
        )
        gap_ms = (time.perf_counter() - t_gap) * 1000.0
        self.assertTrue(ws_sl_hit["sequenceGapDetected"])
        self.assertIsNotNone(ws_sl_hit["fallbackSnapshot"])
        self.assertLess(gap_ms, 500.0)

        state = reconciler.get_state("alice-10", account_key="binance-futures:default")
        btc_pos = next(p for p in state["positions"] if p["symbol"] == "BTCUSDT")
        self.assertEqual(btc_pos["status"], "CLOSED")
        self.assertEqual(btc_pos["closeReason"], "SL_HIT")
        self.assertEqual(btc_pos["realizedPnl"], -500.0)

        # 4. MT5 Snapshot diffing: external open -> UNKNOWN recovery -> external close (< 500ms)
        mt5_conn = _FakeBrokerConnector(provider_id="mt5", account_id="123", trade_mode="DEMO")
        mt5_conn.positions = [
            CanonicalPosition(
                position_id="7701",
                symbol="XAUUSD",
                side="LONG",
                quantity=0.25,
                entry_price=2640.0,
                current_price=2650.0,
                stop_loss=2620.0,
                take_profit=2680.0,
                unrealized_pnl=250.0,
            )
        ]
        mt5_conn.reconcile_map["mt5_unk_1"] = ExecutionReceipt(
            client_order_id="mt5_unk_1",
            broker_order_id="7701",
            status="FILLED",
            filled_qty=0.25,
            avg_fill_price=2640.0,
        )
        with workspace_connection() as db:
            db.execute(
                """INSERT INTO execution_idempotency(
                    owner_id, account_key, client_order_id, fingerprint, status,
                    receipt_json, error_code, error_message, status_code, updated_at
                ) VALUES(?, ?, ?, ?, 'UNKNOWN', NULL, 'ORDER_UNKNOWN', 'ipc timeout', 502, ?)""",
                ("alice-10", "mt5:123", "mt5_unk_1", "fp_mt5_1", time.time()),
            )

        t_snap = time.perf_counter()
        snap1 = reconciler.reconcile_snapshot("alice-10", "mt5:123", connector=mt5_conn)
        snap1_ms = (time.perf_counter() - t_snap) * 1000.0
        self.assertEqual(snap1["reconciledUnknown"], 1)
        self.assertEqual(snap1["positionsOpened"], 1)
        self.assertLess(snap1_ms, 500.0)

        # Simulate external TP/SL close on MT5 (position disappears from broker snapshot)
        mt5_conn.positions = []
        t_snap2 = time.perf_counter()
        snap2 = reconciler.reconcile_snapshot("alice-10", "mt5:123", connector=mt5_conn)
        snap2_ms = (time.perf_counter() - t_snap2) * 1000.0
        self.assertEqual(snap2["positionsClosed"], 1)
        self.assertLess(snap2_ms, 500.0)
        mt5_state = reconciler.get_state("alice-10", account_key="mt5:123")
        self.assertEqual(mt5_state["positions"][0]["status"], "CLOSED")
        print(
            f"BENCH_ISSUE10_RECONCILE_MS: ws_fill={ws_open_ms:.2f}ms "
            f"ws_gap_fallback={gap_ms:.2f}ms mt5_snap_open={snap1_ms:.2f}ms "
            f"mt5_snap_close={snap2_ms:.2f}ms (target < 500ms)"
        )

    def test_runtime_routes_human_jwt_only_and_owner_isolation(self) -> None:
        with patch("BE.access_control.principal_for", side_effect=self._auth_dispatch):
            # Agent PAT MUST receive 403 human_session_required for deployment start/stop/halt
            r_agent_start = self.client.post(
                "/api/runtime/deployments",
                headers={"Authorization": "Bearer agent-alice"},
                json={"mode": "PAPER_FORWARD", "accountKey": "paper:default"},
            )
            self.assertEqual(r_agent_start.status_code, 403)
            self.assertEqual(r_agent_start.json()["detail"]["code"], "human_session_required")

            # Human JWT starts PAPER_FORWARD deployment
            r_start = self.client.post(
                "/api/runtime/deployments",
                headers={"Authorization": "Bearer human-alice"},
                json={
                    "mode": "PAPER_FORWARD",
                    "accountKey": "paper:default",
                    "strategy": "signal_passthrough",
                },
            )
            self.assertEqual(r_start.status_code, 200, r_start.text)
            dep_id = r_start.json()["deployment"]["deploymentId"]

            # Agent PAT cannot stop or halt
            r_agent_stop = self.client.post(
                f"/api/runtime/deployments/{dep_id}/stop",
                headers={"Authorization": "Bearer agent-alice"},
            )
            self.assertEqual(r_agent_stop.status_code, 403)
            self.assertEqual(r_agent_stop.json()["detail"]["code"], "human_session_required")

            # Owner isolation: Bob gets 404
            r_bob = self.client.get(
                f"/api/runtime/deployments/{dep_id}",
                headers={"Authorization": "Bearer human-bob"},
            )
            self.assertEqual(r_bob.status_code, 404)

            # Human steps a tick through ExecutionRouter
            r_tick = self.client.post(
                f"/api/runtime/deployments/{dep_id}/tick",
                headers={"Authorization": "Bearer human-alice"},
                json={
                    "tick": {
                        "signal": {
                            "symbol": "XAUUSD",
                            "side": "BUY",
                            "orderType": "MARKET",
                            "quantity": 0.1,
                            "stopLoss": 2630.0,
                        }
                    }
                },
            )
            self.assertEqual(r_tick.status_code, 200, r_tick.text)
            self.assertEqual(len(r_tick.json()["dispatched"]), 1)

            # Stop deployment cleanly
            r_stop = self.client.post(
                f"/api/runtime/deployments/{dep_id}/stop",
                headers={"Authorization": "Bearer human-alice"},
            )
            self.assertEqual(r_stop.status_code, 200)
            self.assertEqual(r_stop.json()["deployment"]["status"], "STOPPED")

    def test_opt_in_unified_router_hook_on_trading_sessions_and_agent_routes(self) -> None:
        runtime_config.reset_access_policy_cache()
        invalidate_cache()
        user = create_user("unified-10@example.test", "correct-horse-99", display_name="Unified")
        app = FastAPI()
        app.include_router(auth_router)
        app.include_router(trading_router)
        app.include_router(agent_router)
        from BE import trading_sessions, agent_routes

        app.dependency_overrides[trading_sessions.market_provider] = lambda: _fake_quote_provider
        app.dependency_overrides[agent_routes.get_paper_quote_provider] = lambda: _fake_quote_provider

        with TestClient(app) as client, patch.dict(os.environ, {"ZONETRADING_UNIFIED_ROUTER": "1"}):
            login = client.post(
                "/api/auth/login",
                json={"email": "unified-10@example.test", "password": "correct-horse-99"},
            )
            self.assertEqual(login.status_code, 200)
            headers = {"Authorization": f"Bearer {login.json()['accessToken']}"}

            # Seed HIGH impact USD event and enable user news blackout
            store = get_event_feed_store()
            store.upsert(
                MarketEvent(
                    event_id="cpi-unified-1",
                    kind="macro",
                    title="US CPI",
                    impact="HIGH",
                    currency_or_symbol="USD",
                    scheduled_at_sec=int(time.time()) + 60,
                    source="mock",
                )
            )
            agent_risk.save_policy(user.user_id, {"news_blackout_enabled": True})

            # Blocked by NewsBlackoutFilter via unified router hook on /trading/trade
            r_ts = client.post(
                "/trading/trade",
                headers=headers,
                json={
                    "login": 1,
                    "server": "ZoneTrading Paper",
                    "requestId": "unified-ts-001",
                    "action": "place",
                    "symbol": "XAUUSD",
                    "side": "BUY",
                    "kind": "MARKET",
                    "quantity": 0.1,
                    "stopLoss": 2630.0,
                },
            )
            self.assertEqual(r_ts.status_code, 423)
            self.assertEqual(r_ts.json()["detail"]["code"], "NEWS_BLACKOUT_ACTIVE")

            # Blocked by NewsBlackoutFilter via unified router hook on /api/agent/paper/orders
            r_ag = client.post(
                "/api/agent/paper/orders",
                headers=headers,
                json={
                    "requestId": "unified-ag-001",
                    "action": "place",
                    "symbol": "XAUUSD",
                    "side": "BUY",
                    "kind": "MARKET",
                    "quantity": 0.1,
                    "stopLoss": 2630.0,
                },
            )
            self.assertEqual(r_ag.status_code, 423)
            self.assertEqual(r_ag.json()["detail"]["code"], "NEWS_BLACKOUT_ACTIVE")

            # Disable blackout -> both routes succeed via ExecutionRouter and write idempotency
            agent_risk.save_policy(user.user_id, {"news_blackout_enabled": False})
            r_ts_ok = client.post(
                "/trading/trade",
                headers=headers,
                json={
                    "login": 1,
                    "server": "ZoneTrading Paper",
                    "requestId": "unified-ts-002",
                    "action": "place",
                    "symbol": "XAUUSD",
                    "side": "BUY",
                    "kind": "MARKET",
                    "quantity": 0.1,
                    "stopLoss": 2630.0,
                },
            )
            self.assertEqual(r_ts_ok.status_code, 200, r_ts_ok.text)
            r_ag_ok = client.post(
                "/api/agent/paper/orders",
                headers=headers,
                json={
                    "requestId": "unified-ag-002",
                    "action": "place",
                    "symbol": "XAUUSD",
                    "side": "BUY",
                    "kind": "MARKET",
                    "quantity": 0.1,
                    "stopLoss": 2630.0,
                },
            )
            self.assertEqual(r_ag_ok.status_code, 200, r_ag_ok.text)

    def test_strategy_allowlist_blocks_arbitrary_module_imports(self) -> None:
        from BE.algo_runtime.worker import _resolve_strategy_callable, validate_strategy_spec

        # Allowed built-ins & allowlisted module prefix
        self.assertEqual(validate_strategy_spec("signal_passthrough"), "signal_passthrough")
        self.assertEqual(validate_strategy_spec("ema_crossover"), "ema_crossover")
        self.assertEqual(
            validate_strategy_spec("BE.algo_runtime.worker:validate_strategy_spec"),
            "BE.algo_runtime.worker:validate_strategy_spec",
        )

        # Disallowed arbitrary modules, dunder/private attrs, and unknown built-ins
        malicious_payloads = [
            "os:system",
            "subprocess:Popen",
            "builtins:eval",
            "importlib:import_module",
            "sys:exit",
            "BE.algo_runtime.worker:_sanitize_child_environment",
            "BE.algo_runtime.worker:__builtins__",
            "BE.algo_runtime..os:system",
            "zonetrading_sdk.os:system.__class__",
            "not_a_real_builtin",
        ]
        for payload in malicious_payloads:
            with self.assertRaises(ValueError, msg=f"Expected ValueError for {payload!r}"):
                validate_strategy_spec(payload)
            with self.assertRaises(ValueError, msg=f"Expected _resolve to reject {payload!r}"):
                _resolve_strategy_callable(payload, {})

        # HTTP endpoint rejects malicious strategy with 422 before spawning worker
        with patch("BE.access_control.principal_for", side_effect=self._auth_dispatch):
            for payload in ("os:system", "subprocess:Popen", "builtins:eval", "BE.algo_runtime.worker:__builtins__"):
                resp = self.client.post(
                    "/api/runtime/deployments",
                    headers={"Authorization": "Bearer human-alice"},
                    json={
                        "mode": "PAPER_FORWARD",
                        "accountKey": "paper:default",
                        "strategy": payload,
                    },
                )
                self.assertEqual(resp.status_code, 422, f"Expected 422 for {payload!r}, got {resp.status_code}: {resp.text}")

    def test_real_be_app_mounts_algo_runtime_router(self) -> None:
        from BE.app import app as real_app

        route_paths = {getattr(route, "path", "") for route in real_app.routes}
        self.assertIn("/api/runtime/deployments", route_paths)

        real_client = TestClient(real_app)
        with patch("BE.access_control.principal_for", side_effect=self._auth_dispatch):
            resp = real_client.get(
                "/api/runtime/deployments",
                headers={"Authorization": "Bearer human-alice"},
            )
            self.assertEqual(resp.status_code, 200, resp.text)
            body = resp.json()
            self.assertIn("deployments", body)
            self.assertIn("count", body)

            bad = real_client.post(
                "/api/runtime/deployments",
                headers={"Authorization": "Bearer human-alice"},
                json={
                    "mode": "PAPER_FORWARD",
                    "accountKey": "paper:default",
                    "strategy": "os:system",
                },
            )
            self.assertEqual(bad.status_code, 422, bad.text)


if __name__ == "__main__":
    unittest.main()
