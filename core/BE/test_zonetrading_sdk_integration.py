"""Integration tests wiring zonetrading_sdk.ExecutionRouter into BE.agent_routes."""

from __future__ import annotations

import os
import tempfile
import unittest
from typing import Any
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE import access_control, agent_routes, runtime_config, user_access
from BE.user_sync import router as auth_router
from BE.workspace_storage import connection as workspace_connection
from zonetrading_sdk import (
    AccountSnapshot,
    CanonicalOrder,
    CanonicalPosition,
    ConnectorRegistry,
    ExecutionCapabilities,
    ExecutionReceipt,
    ExecutionRouter,
    OrderModifyRequest,
    OrderRequest,
    PAPER_CAPABILITIES,
    PaperConnector,
    SymbolSpec,
    make_proposal_executor,
)

PASSWORD = "correct-horse-99"


def _fake_quote_provider(symbol: str) -> tuple[dict[str, float], dict[str, Any]]:
    quotes = {
        "XAUUSD": {"bid": 2650.0, "ask": 2650.5},
        "EURUSD": {"bid": 1.0850, "ask": 1.0852},
    }
    quote = quotes.get(symbol.upper(), {"bid": 100.0, "ask": 100.2})
    instrument = {
        "minLot": 0.01,
        "lotStep": 0.01,
        "maxLot": 100.0,
        "tickSize": 0.01,
        "valuePerPrice": 100.0 if symbol.upper() == "XAUUSD" else 1.0,
    }
    return quote, instrument


class FakeLiveConnector:
    """In-memory DEMO/REAL connector for testing proposal approval without real MT5."""

    def __init__(self, provider_id: str = "fake", account_id: str = "demo1") -> None:
        self.provider_id = provider_id
        self.account_id = account_id
        self.label = "Fake Demo Connector"
        self.calls: list[OrderRequest] = []

    def capabilities(self) -> ExecutionCapabilities:
        return PAPER_CAPABILITIES

    def connect(self) -> None:
        return None

    def disconnect(self) -> None:
        return None

    def health(self) -> dict[str, Any]:
        return {"ok": True, "status": "connected"}

    def get_account_snapshot(self) -> AccountSnapshot:
        return AccountSnapshot(
            provider_id=self.provider_id,
            account_id=self.account_id,
            trade_mode="DEMO",
            currency="USD",
            balance=50000.0,
            equity=50000.0,
            margin=0.0,
            free_margin=50000.0,
            unrealized_pnl=0.0,
        )

    def get_positions(self) -> list[CanonicalPosition]:
        return []

    def get_open_orders(self) -> list[CanonicalOrder]:
        return []

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        return SymbolSpec(
            symbol=symbol,
            min_qty=0.01,
            qty_step=0.01,
            max_qty=100.0,
            tick_size=0.01,
            contract_size=100.0,
        )

    def place_order(self, req: OrderRequest) -> ExecutionReceipt:
        self.calls.append(req)
        return ExecutionReceipt(
            client_order_id=req.client_order_id,
            broker_order_id=f"fake-{len(self.calls)}",
            status="FILLED",
            filled_qty=req.quantity,
            avg_fill_price=2650.5,
            retcode=10009,
            message="Fake demo fill",
        )

    def modify_order(
        self, order_id: str, mod: OrderModifyRequest
    ) -> ExecutionReceipt:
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


class ZoneTradingSdkIntegrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        self.env_patch = patch.dict(
            os.environ,
            {
                "OPENCHARTS_USERS_DB": os.path.join(self.tmpdir.name, "users.sqlite3"),
                "ZONETRADING_DATA_DIR": self.tmpdir.name,
            },
        )
        self.env_patch.start()
        self.addCleanup(self.env_patch.stop)
        runtime_config.reset_access_policy_cache()
        user_access.invalidate_cache()
        self.addCleanup(runtime_config.reset_access_policy_cache)

        self.app = FastAPI()
        self.app.include_router(auth_router)
        self.app.include_router(agent_routes.router)
        access_control.install_access_control(self.app)
        self.app.dependency_overrides[agent_routes.get_paper_quote_provider] = (
            lambda: _fake_quote_provider
        )
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)

        # Create + login human user via user_access
        user = user_access.create_user(
            "sdk_trader@example.com",
            PASSWORD,
            display_name="SDK Trader",
            trade_instances=("default",),
        )
        self.user_id = user.user_id
        login_res = self.client.post(
            "/api/auth/login",
            json={"email": "sdk_trader@example.com", "password": PASSWORD},
        )
        self.assertEqual(login_res.status_code, 200, login_res.text)
        self.human_token = login_res.json()["accessToken"]
        self.human_headers = {"Authorization": f"Bearer {self.human_token}"}

        # Mint an agent PAT with propose:live + read:portfolio
        tok_res = self.client.post(
            "/api/agent/tokens",
            headers=self.human_headers,
            json={
                "name": "SDK Agent",
                "scopes": ["propose:live", "read:portfolio", "trade:paper"],
                "expiresInDays": 7,
            },
        )
        self.assertEqual(tok_res.status_code, 200, tok_res.text)
        self.agent_token = tok_res.json()["token"]
        self.agent_headers = {"Authorization": f"Bearer {self.agent_token}"}

    def test_proposal_approve_respects_allow_live_execution_guard(self) -> None:
        fake_live = FakeLiveConnector()
        sdk_router = agent_routes.build_execution_router_for_owner(
            self.user_id,
            quote_provider=_fake_quote_provider,
            extra_connectors=[fake_live],
        )
        executor = agent_routes.make_sdk_proposal_executor(
            sdk_router, default_account_key="fake:demo1"
        )
        self.app.dependency_overrides[agent_routes.get_proposal_executor] = (
            lambda: executor
        )

        # Default policy has allow_live_execution=False
        prop_res = self.client.post(
            "/api/agent/proposals",
            headers=self.agent_headers,
            json={
                "kind": "live_order",
                "title": "Buy XAUUSD Breakout",
                "rationale": "Strong trend",
                "payload": {
                    "symbol": "XAUUSD",
                    "side": "BUY",
                    "orderKind": "MARKET",
                    "quantity": 0.1,
                    "stopLoss": 2640.0,
                    "takeProfit": 2670.0,
                },
            },
        )
        self.assertEqual(prop_res.status_code, 200, prop_res.text)
        proposal_id = prop_res.json()["id"]

        approve_res = self.client.post(
            f"/api/agent/proposals/{proposal_id}/approve",
            headers=self.human_headers,
            json={"note": "Looks good"},
        )
        self.assertEqual(approve_res.status_code, 200, approve_res.text)
        approved = approve_res.json()
        self.assertEqual(approved["status"], "approved")
        self.assertFalse(approved["executionResult"]["executed"])
        self.assertEqual(approved["executionResult"]["reason"], "live_execution_disabled")
        self.assertEqual(len(fake_live.calls), 0)

    def test_proposal_approve_executes_against_paper_and_fake_with_idempotency_and_audit(self) -> None:
        # Enable allow_live_execution in risk policy
        put_res = self.client.put(
            "/api/agent/risk-policy",
            headers=self.human_headers,
            json={"allow_live_execution": True, "max_lot": 1.0, "require_sl": True},
        )
        self.assertEqual(put_res.status_code, 200, put_res.text)

        fake_live = FakeLiveConnector()
        paper = PaperConnector(
            account_id="default",
            owner_id=f"user:{self.user_id}",
            quote_provider=_fake_quote_provider,
        )
        reg = ConnectorRegistry()
        reg.register(paper)
        reg.register(fake_live)
        sdk_router = ExecutionRouter(reg)
        executor = make_proposal_executor(sdk_router, default_account_key="paper:default")
        self.app.dependency_overrides[agent_routes.get_proposal_executor] = (
            lambda: executor
        )

        # 1. Execute proposal against PaperConnector
        p1 = self.client.post(
            "/api/agent/proposals",
            headers=self.agent_headers,
            json={
                "kind": "live_order",
                "title": "Paper XAUUSD Long",
                "rationale": "Test paper execution via SDK",
                "payload": {
                    "accountKey": "paper:default",
                    "symbol": "XAUUSD",
                    "side": "BUY",
                    "orderKind": "MARKET",
                    "quantity": 0.1,
                    "stopLoss": 2640.0,
                    "takeProfit": 2670.0,
                },
            },
        )
        self.assertEqual(p1.status_code, 200, p1.text)
        prop1_id = p1.json()["id"]

        a1 = self.client.post(
            f"/api/agent/proposals/{prop1_id}/approve",
            headers=self.human_headers,
            json={"note": "Execute paper"},
        )
        self.assertEqual(a1.status_code, 200, a1.text)
        exec1 = a1.json()["executionResult"]
        self.assertTrue(exec1["executed"])
        self.assertEqual(exec1["receipt"]["status"], "FILLED")
        self.assertEqual(len(paper.get_positions()), 1)

        # Double-approve must return 409 proposal_already_decided
        a1_dup = self.client.post(
            f"/api/agent/proposals/{prop1_id}/approve",
            headers=self.human_headers,
            json={"note": "Duplicate click"},
        )
        self.assertEqual(a1_dup.status_code, 409)
        self.assertEqual(len(paper.get_positions()), 1)

        # 2. Execute proposal against FakeLiveConnector + verify executor-level idempotency
        p2 = self.client.post(
            "/api/agent/proposals",
            headers=self.agent_headers,
            json={
                "kind": "live_order",
                "title": "Demo XAUUSD Long",
                "rationale": "Test fake demo connector",
                "payload": {
                    "accountKey": "fake:demo1",
                    "symbol": "XAUUSD",
                    "side": "BUY",
                    "orderKind": "MARKET",
                    "quantity": 0.2,
                    "stopLoss": 2640.0,
                    "takeProfit": 2670.0,
                    "api_key": "sk-should-be-redacted",
                },
            },
        )
        self.assertEqual(p2.status_code, 200, p2.text)
        prop2 = p2.json()

        a2 = self.client.post(
            f"/api/agent/proposals/{prop2['id']}/approve",
            headers=self.human_headers,
            json={"note": "Execute demo"},
        )
        self.assertEqual(a2.status_code, 200, a2.text)
        self.assertTrue(a2.json()["executionResult"]["executed"])
        self.assertEqual(len(fake_live.calls), 1)

        # Direct re-invocation of executor with same proposal snapshot hits SQLite idempotency
        replay = executor(
            {
                "id": prop2["id"],
                "ownerId": self.user_id,
                "kind": "live_order",
                "payload": prop2["payload"],
            }
        )
        self.assertTrue(replay["executed"])
        self.assertEqual(len(fake_live.calls), 1)  # Still 1 call!

        # 3. Verify audit trail in /api/agent/audit & order_audit_log
        audit_res = self.client.get("/api/agent/audit", headers=self.human_headers)
        self.assertEqual(audit_res.status_code, 200, audit_res.text)
        entries = audit_res.json()["entries"]
        sdk_entries = [e for e in entries if e["action"] == "sdk.order.submit"]
        self.assertGreaterEqual(len(sdk_entries), 2)
        raw_audit_text = str(entries)
        self.assertNotIn("sk-should-be-redacted", raw_audit_text)
        self.assertNotIn(self.agent_token, raw_audit_text)

        with workspace_connection() as db:
            rows = db.execute("SELECT * FROM order_audit_log").fetchall()
        self.assertGreaterEqual(len(rows), 2)


if __name__ == "__main__":
    unittest.main()
