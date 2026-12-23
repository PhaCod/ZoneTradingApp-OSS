"""Issue #40: Autonomous Bot Mode, Circuit Breaker, Kill Switch (< 100ms) & Hot-Path (< 20ms) tests."""

from __future__ import annotations

import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE import access_control, agent_auth, agent_risk, execution_routes, workspace_storage
from zonetrading_sdk.capabilities import ExecutionCapabilities
from zonetrading_sdk.errors import CanonicalBrokerError
from zonetrading_sdk.execution.autonomous import AutonomousExecutionGuard
from zonetrading_sdk.execution.registry import ConnectorRegistry
from zonetrading_sdk.execution.router import ExecutionRouter
from zonetrading_sdk.models import (
    AccountSnapshot,
    ExecutionReceipt,
    OrderRequest,
    SymbolSpec,
)


class _FakeAutonomousConnector:
    provider_id = "fake"
    account_id = "live"

    def __init__(self, *, trade_mode: str = "LIVE", reject_next: int = 0) -> None:
        self.trade_mode = trade_mode
        self.reject_next = reject_next
        self.placed: list[OrderRequest] = []
        self._seq = 0

    def capabilities(self) -> ExecutionCapabilities:
        return ExecutionCapabilities(
            supports_short=True,
            supports_limit_orders=True,
            supports_stop_orders=True,
        )

    def get_account_snapshot(self) -> AccountSnapshot:
        return AccountSnapshot(
            provider_id="fake",
            account_id="9001",
            trade_mode=self.trade_mode,
            currency="USD",
            balance=10000.0,
            equity=10000.0,
            margin=0.0,
            free_margin=10000.0,
            unrealized_pnl=0.0,
        )

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        return SymbolSpec(
            symbol=symbol,
            min_qty=0.01,
            max_qty=100.0,
            qty_step=0.01,
            tick_size=0.01,
            contract_size=100.0,
            stops_level=0.0,
        )

    def get_positions(self) -> list[dict]:
        return []

    def get_reference_price(self, symbol: str) -> float:
        return 2600.0

    def place_order(self, req: OrderRequest) -> ExecutionReceipt:
        if self.reject_next > 0:
            self.reject_next -= 1
            raise CanonicalBrokerError("Simulated broker reject", code="BROKER_REJECTED", status_code=422)
        self._seq += 1
        self.placed.append(req)
        return ExecutionReceipt(
            client_order_id=req.client_order_id,
            broker_order_id=f"FAKE-{self._seq}",
            status="FILLED",
            filled_qty=req.quantity,
            avg_fill_price=2600.0,
            latency_ms=1,
        )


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
        agent_token_id="tok_bot_40",
        agent_token_name="HFT-Bot",
        agent_scopes=frozenset(agent_auth.AGENT_SCOPE_SET),
    )


class Issue40AutonomousBotTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self._db_path = Path(self._tmp.name) / "issue40_workspace.sqlite"
        self._env_patch = patch.dict(
            os.environ,
            {"OPENCHARTS_USERS_DB": str(self._db_path)},
        )
        self._env_patch.start()

        self.guard = AutonomousExecutionGuard()
        self.registry = ConnectorRegistry()
        self.fake_live = _FakeAutonomousConnector(trade_mode="LIVE")
        self.registry.register(self.fake_live)
        self.exec_router = ExecutionRouter(
            self.registry,
            rate_per_sec=500.0,
            burst=500.0,
            autonomous_guard=self.guard,
        )
        execution_routes.set_execution_router_provider(lambda: self.exec_router)

        self.app = FastAPI()
        self.app.include_router(execution_routes.router)
        self.client = TestClient(self.app)

    def tearDown(self) -> None:
        execution_routes.set_execution_router_provider(None)
        self._env_patch.stop()
        self._tmp.cleanup()

    def _auth_dispatch(self, token: str):
        if token == "Bearer human-alice":
            return _human_principal("alice-40")
        if token == "Bearer human-bob":
            return _human_principal("bob-40")
        if token == "Bearer agent-alice":
            return _agent_principal("alice-40")
        if token == "Bearer agent-bob":
            return _agent_principal("bob-40")
        raise access_control.http_error(401, access_control.SESSION_INVALID)

    def test_default_off_and_human_only_privilege_enforcement(self) -> None:
        with patch("BE.access_control.principal_for", side_effect=self._auth_dispatch):
            # 1. Default mode is ALWAYS APPROVAL_REQUIRED (OFF)
            r_get = self.client.get(
                "/api/execution/autonomy",
                headers={"Authorization": "Bearer human-alice"},
            )
            self.assertEqual(r_get.status_code, 200)
            self.assertEqual(r_get.json()["autonomyMode"], "APPROVAL_REQUIRED")
            self.assertFalse(r_get.json()["killSwitchActive"])

            # 2. Bot order rejected while OFF
            r_ord = self.client.post(
                "/api/execution/autonomous-orders",
                headers={"Authorization": "Bearer agent-alice"},
                json={
                    "accountKey": "fake:live",
                    "clientOrderId": "ord-off-001",
                    "symbol": "XAUUSD",
                    "side": "BUY",
                    "quantity": 0.1,
                    "stopLoss": 2590.0,
                    "expectedTradeMode": "LIVE",
                    "botId": "scalp-bot",
                },
            )
            self.assertEqual(r_ord.status_code, 403)
            self.assertEqual(r_ord.json()["detail"]["code"], "autonomy_disabled")

            # 3. Agent PAT CANNOT enable AUTONOMOUS_LIVE or toggle Kill Switch (403 human_session_required)
            r_agent_put = self.client.put(
                "/api/execution/autonomy",
                headers={"Authorization": "Bearer agent-alice"},
                json={"autonomyMode": "AUTONOMOUS_LIVE", "confirmLive": True},
            )
            self.assertEqual(r_agent_put.status_code, 403)
            self.assertEqual(r_agent_put.json()["detail"]["code"], "human_session_required")

            r_agent_ks = self.client.post(
                "/api/execution/kill-switch",
                headers={"Authorization": "Bearer agent-alice"},
                json={"active": False},
            )
            self.assertEqual(r_agent_ks.status_code, 403)
            self.assertEqual(r_agent_ks.json()["detail"]["code"], "human_session_required")

            # 4. Human enabling AUTONOMOUS_LIVE without confirmLive=True gets 422
            r_noconfirm = self.client.put(
                "/api/execution/autonomy",
                headers={"Authorization": "Bearer human-alice"},
                json={"autonomyMode": "AUTONOMOUS_LIVE", "confirmLive": False},
            )
            self.assertEqual(r_noconfirm.status_code, 422)
            self.assertEqual(r_noconfirm.json()["detail"]["code"], "live_confirmation_required")

    def test_autonomous_live_hotpath_under_20ms_and_fault_injection_circuit_breaker(self) -> None:
        with patch("BE.access_control.principal_for", side_effect=self._auth_dispatch):
            # Human opts into AUTONOMOUS_LIVE with tight limits
            r_en = self.client.put(
                "/api/execution/autonomy",
                headers={"Authorization": "Bearer human-alice"},
                json={
                    "autonomyMode": "AUTONOMOUS_LIVE",
                    "confirmLive": True,
                    "maxOrdersPerMinute": 55,
                    "maxDailyLoss": 500.0,
                    "maxConsecutiveLosses": 2,
                    "maxConsecutiveRejects": 2,
                },
            )
            self.assertEqual(r_en.status_code, 200)
            self.assertEqual(r_en.json()["autonomyMode"], "AUTONOMOUS_LIVE")

            # Benchmark 50 autonomous orders on FakeConnector -> p95 hot-path < 20ms
            latencies_ms: list[float] = []
            for i in range(50):
                t0 = time.perf_counter()
                req = OrderRequest(
                    client_order_id=f"hft-live-{i:03d}",
                    symbol="XAUUSD",
                    side="BUY",
                    order_type="MARKET",
                    quantity=0.1,
                    stop_loss=2590.0,
                    expected_trade_mode="LIVE",
                )
                receipt = self.exec_router.submit_autonomous_order(
                    "alice-40", "fake:live", req, bot_id="hft-1"
                )
                latencies_ms.append((time.perf_counter() - t0) * 1000.0)
                self.assertEqual(receipt.status, "FILLED")

            latencies_ms.sort()
            p95_ms = latencies_ms[int(len(latencies_ms) * 0.95)]
            print(f"BENCH_ISSUE40_HOTPATH_P95_MS={p95_ms:.2f}ms (target < 20ms, n=50)")
            self.assertLess(p95_ms, 20.0)

            # Anti-Runaway Limiter: lower maxOrdersPerMinute to 2 for bot-runaway
            agent_risk.save_policy("alice-40", {"max_orders_per_minute": 2})
            for j in range(2):
                self.exec_router.submit_autonomous_order(
                    "alice-40",
                    "fake:live",
                    OrderRequest(
                        client_order_id=f"runaway-{j}",
                        symbol="XAUUSD",
                        side="BUY",
                        order_type="MARKET",
                        quantity=0.1,
                        stop_loss=2590.0,
                        expected_trade_mode="LIVE",
                    ),
                    bot_id="bot-runaway",
                )
            with self.assertRaises(CanonicalBrokerError) as ctx_runaway:
                self.exec_router.submit_autonomous_order(
                    "alice-40",
                    "fake:live",
                    OrderRequest(
                        client_order_id="runaway-3",
                        symbol="XAUUSD",
                        side="BUY",
                        order_type="MARKET",
                        quantity=0.1,
                        stop_loss=2590.0,
                        expected_trade_mode="LIVE",
                    ),
                    bot_id="bot-runaway",
                )
            self.assertEqual(ctx_runaway.exception.status_code, 429)
            self.assertEqual(ctx_runaway.exception.code, "runaway_order_limit")

            # Fault-injection Circuit Breaker: 2 consecutive losses -> PAUSED (423)
            self.guard.record_trade_outcome(
                "alice-40", "bot-cb", pnl=-120.0, max_daily_loss=500.0, max_consecutive_losses=2
            )
            st = self.guard.record_trade_outcome(
                "alice-40", "bot-cb", pnl=-130.0, max_daily_loss=500.0, max_consecutive_losses=2
            )
            self.assertTrue(st["paused"])
            with self.assertRaises(CanonicalBrokerError) as ctx_cb:
                self.exec_router.submit_autonomous_order(
                    "alice-40",
                    "fake:live",
                    OrderRequest(
                        client_order_id="cb-blocked-1",
                        symbol="XAUUSD",
                        side="BUY",
                        order_type="MARKET",
                        quantity=0.1,
                        stop_loss=2590.0,
                        expected_trade_mode="LIVE",
                    ),
                    bot_id="bot-cb",
                )
            self.assertEqual(ctx_cb.exception.status_code, 423)
            self.assertEqual(ctx_cb.exception.code, "circuit_breaker_tripped")

            # Emergency reduce_only close order MUST STILL PASS even when Circuit Breaker is tripped
            close_receipt = self.exec_router.submit_autonomous_order(
                "alice-40",
                "fake:live",
                OrderRequest(
                    client_order_id="cb-close-only",
                    symbol="XAUUSD",
                    side="SELL",
                    order_type="MARKET",
                    quantity=0.1,
                    expected_trade_mode="LIVE",
                    reduce_only=True,
                ),
                bot_id="bot-cb",
            )
            self.assertEqual(close_receipt.status, "FILLED")

            # Fault-injection Circuit Breaker: maxDailyLoss tripped on single big loss
            st_dl = self.guard.record_trade_outcome(
                "alice-40", "bot-dl", pnl=-550.0, max_daily_loss=500.0, max_consecutive_losses=5
            )
            self.assertTrue(st_dl["paused"])

            # Fault-injection Circuit Breaker: 2 consecutive broker rejects -> PAUSED
            self.fake_live.reject_next = 2
            agent_risk.save_policy("alice-40", {"max_orders_per_minute": 50})
            for k in range(2):
                with self.assertRaises(CanonicalBrokerError):
                    self.exec_router.submit_autonomous_order(
                        "alice-40",
                        "fake:live",
                        OrderRequest(
                            client_order_id=f"rej-{k}",
                            symbol="XAUUSD",
                            side="BUY",
                            order_type="MARKET",
                            quantity=0.1,
                            stop_loss=2590.0,
                            expected_trade_mode="LIVE",
                        ),
                        bot_id="bot-rej",
                    )
            with self.assertRaises(CanonicalBrokerError) as ctx_rej:
                self.exec_router.submit_autonomous_order(
                    "alice-40",
                    "fake:live",
                    OrderRequest(
                        client_order_id="rej-after-trip",
                        symbol="XAUUSD",
                        side="BUY",
                        order_type="MARKET",
                        quantity=0.1,
                        stop_loss=2590.0,
                        expected_trade_mode="LIVE",
                    ),
                    bot_id="bot-rej",
                )
            self.assertEqual(ctx_rej.exception.code, "circuit_breaker_tripped")
            print("BENCH_ISSUE40_CIRCUIT_BREAKER: runaway=429, consec_loss=423, daily_loss=PAUSED, consec_reject=423, reduce_only=ALLOWED")

    def test_kill_switch_under_100ms_owner_isolation_and_restart_persistence(self) -> None:
        with patch("BE.access_control.principal_for", side_effect=self._auth_dispatch):
            # Enable AUTONOMOUS_LIVE for both alice and bob
            for tok in ("Bearer human-alice", "Bearer human-bob"):
                r = self.client.put(
                    "/api/execution/autonomy",
                    headers={"Authorization": tok},
                    json={"autonomyMode": "AUTONOMOUS_LIVE", "confirmLive": True},
                )
                self.assertEqual(r.status_code, 200)

            # Activate Kill Switch for alice and measure total block latency (< 100ms)
            t0 = time.perf_counter()
            r_ks = self.client.post(
                "/api/execution/kill-switch",
                headers={"Authorization": "Bearer human-alice"},
                json={"active": True, "reason": "flash_crash_halt"},
            )
            self.assertEqual(r_ks.status_code, 200)
            self.assertTrue(r_ks.json()["killSwitchActive"])

            r_blocked = self.client.post(
                "/api/execution/autonomous-orders",
                headers={"Authorization": "Bearer agent-alice"},
                json={
                    "accountKey": "fake:live",
                    "clientOrderId": "ks-alice-blocked",
                    "symbol": "XAUUSD",
                    "side": "BUY",
                    "quantity": 0.1,
                    "stopLoss": 2590.0,
                    "expectedTradeMode": "LIVE",
                    "botId": "alice-bot",
                },
            )
            ks_total_ms = (time.perf_counter() - t0) * 1000.0
            print(f"BENCH_ISSUE40_KILLSWITCH_MS={ks_total_ms:.2f}ms (target < 100ms)")
            self.assertLess(ks_total_ms, 100.0)
            self.assertEqual(r_blocked.status_code, 423)
            self.assertEqual(r_blocked.json()["detail"]["code"], "kill_switch_active")

            # Verify audit log recorded blocked bot order with actor_type="bot"
            with workspace_storage.connection() as db:
                row = db.execute(
                    "SELECT status, retcode, detail FROM order_audit_log WHERE request_id = ?",
                    ("ks-alice-blocked",),
                ).fetchone()
            self.assertIsNotNone(row)
            self.assertEqual(row["status"], "blocked")
            self.assertEqual(row["retcode"], 423)
            detail = json.loads(row["detail"])
            self.assertEqual(detail["actor_type"], "bot")
            self.assertEqual(detail["code"], "kill_switch_active")

            # Owner isolation: Bob is NOT affected by Alice's Kill Switch!
            r_bob = self.client.post(
                "/api/execution/autonomous-orders",
                headers={"Authorization": "Bearer agent-bob"},
                json={
                    "accountKey": "fake:live",
                    "clientOrderId": "ks-bob-ok",
                    "symbol": "XAUUSD",
                    "side": "BUY",
                    "quantity": 0.1,
                    "stopLoss": 2590.0,
                    "expectedTradeMode": "LIVE",
                    "botId": "bob-bot",
                },
            )
            self.assertEqual(r_bob.status_code, 200)
            self.assertEqual(r_bob.json()["status"], "submitted")

            # Simulate server restart: brand-new AutonomousExecutionGuard & ExecutionRouter
            fresh_guard = AutonomousExecutionGuard()
            self.assertTrue(fresh_guard.is_kill_switch_active("alice-40"))
            self.assertFalse(fresh_guard.is_kill_switch_active("bob-40"))

            restarted_router = ExecutionRouter(
                self.registry,
                rate_per_sec=500.0,
                burst=500.0,
                autonomous_guard=fresh_guard,
            )
            with self.assertRaises(CanonicalBrokerError) as ctx_restart:
                restarted_router.submit_autonomous_order(
                    "alice-40",
                    "fake:live",
                    OrderRequest(
                        client_order_id="ks-alice-after-restart",
                        symbol="XAUUSD",
                        side="BUY",
                        order_type="MARKET",
                        quantity=0.1,
                        stop_loss=2590.0,
                        expected_trade_mode="LIVE",
                    ),
                    bot_id="alice-bot",
                )
            self.assertEqual(ctx_restart.exception.status_code, 423)
            self.assertEqual(ctx_restart.exception.code, "kill_switch_active")


if __name__ == "__main__":
    unittest.main()
