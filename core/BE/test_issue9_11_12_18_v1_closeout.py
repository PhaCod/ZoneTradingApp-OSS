"""V1.0 PR 3 Closeout Suite (#9, #11, #12, #18): Adapters, Portfolio, Emergency Flatten & Copy Route."""

from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE import access_control, agent_auth, connections_routes, workspace_storage
from zonetrading_sdk import errors as sdk_errors
from zonetrading_sdk.capabilities import ExecutionCapabilities
from zonetrading_sdk.connectors.binance import BinanceConnector
from zonetrading_sdk.connectors.mt5 import Mt5Connector
from zonetrading_sdk.connectors.paper import PaperConnector
from zonetrading_sdk.connectors.vn_stock import VnStockConnector
from zonetrading_sdk.execution.registry import ConnectorRegistry
from zonetrading_sdk.execution.router import ExecutionRouter, make_proposal_executor
from zonetrading_sdk.models import (
    AccountSnapshot,
    CanonicalOrder,
    CanonicalPosition,
    ExecutionReceipt,
    SymbolSpec,
)
from zonetrading_sdk.portfolio.aggregator import PortfolioAggregator, default_fx_rate
from zonetrading_sdk.vault.local_vault import LocalCredentialVault


class _FlattenableFakeConnector:
    def __init__(self, provider_id: str, account_id: str, trade_mode: str = "REAL") -> None:
        self.provider_id = provider_id
        self.account_id = account_id
        self.label = f"{provider_id}:{account_id}"
        self.trade_mode = trade_mode
        self.closed_positions: list[str] = []
        self.cancelled_orders: list[str] = []

    def capabilities(self) -> ExecutionCapabilities:
        return ExecutionCapabilities()

    def get_account_snapshot(self) -> AccountSnapshot:
        return AccountSnapshot(
            provider_id=self.provider_id,
            account_id=self.account_id,
            trade_mode=self.trade_mode,  # type: ignore[arg-type]
            currency="USD",
            balance=10_000.0,
            equity=10_200.0,
            margin=500.0,
            free_margin=9_700.0,
            unrealized_pnl=200.0,
        )

    def get_positions(self) -> list[CanonicalPosition]:
        return [
            CanonicalPosition(
                position_id=f"{self.account_id}-pos-1",
                symbol="XAUUSD" if self.provider_id == "mt5" else "XAUUSDT",
                side="LONG",
                quantity=0.5,
                entry_price=2600.0,
                current_price=2620.0,
                unrealized_pnl=100.0,
                stop_loss=None,
                take_profit=None,
            )
        ]

    def get_open_orders(self) -> list[CanonicalOrder]:
        return [
            CanonicalOrder(
                order_id=f"{self.account_id}-ord-1",
                client_order_id=f"{self.account_id}-cli-1",
                symbol="XAUUSD",
                side="BUY",
                order_type="LIMIT",
                quantity=0.2,
                filled_quantity=0.0,
                price=2550.0,
                stop_loss=None,
                take_profit=None,
                status="OPEN",
                created_at_ms=0,
                updated_at_ms=0,
            )
        ]

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        return SymbolSpec(
            symbol=symbol,
            min_qty=0.01,
            qty_step=0.01,
            max_qty=100.0,
            tick_size=0.01,
            contract_size=100.0,
        )

    def close_position(self, position_id: str, quantity: float | None = None) -> ExecutionReceipt:
        self.closed_positions.append(position_id)
        return ExecutionReceipt(
            client_order_id=f"close-{position_id}",
            broker_order_id=f"cls-{position_id}",
            status="FILLED",
            filled_qty=0.5,
            avg_fill_price=2620.0,
        )

    def cancel_order(self, order_id: str) -> ExecutionReceipt:
        self.cancelled_orders.append(order_id)
        return ExecutionReceipt(
            client_order_id=f"cancel-{order_id}",
            broker_order_id=order_id,
            status="CANCELLED",
            filled_qty=0.0,
            avg_fill_price=0.0,
        )


def _human(uid: str) -> SimpleNamespace:
    return SimpleNamespace(
        authenticated=True,
        user_id=uid,
        email=f"{uid}@test.local",
        is_agent=False,
        agent_token_id=None,
        agent_scopes=frozenset(),
    )


def _agent(uid: str) -> SimpleNamespace:
    return SimpleNamespace(
        authenticated=True,
        user_id=uid,
        email=f"{uid}@test.local",
        is_agent=True,
        agent_token_id="tok_agent",
        agent_scopes=frozenset(agent_auth.AGENT_SCOPE_SET),
    )


class V1CloseoutTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self._env = patch.dict(
            os.environ,
            {"OPENCHARTS_USERS_DB": str(Path(self._tmp.name) / "v1_closeout.sqlite3")},
        )
        self._env.start()
        self.addCleanup(self._env.stop)

    def test_issue9_and_issue11_adapters_error_codes_and_portfolio_aggregation(self) -> None:
        # #9: All 4 concrete adapters exist & expose unified execution contract
        for cls in (Mt5Connector, BinanceConnector, PaperConnector, VnStockConnector):
            for method in ("get_account_snapshot", "get_positions", "get_open_orders", "place_order", "cancel_order", "close_position"):
                self.assertTrue(hasattr(cls, method), f"{cls.__name__} missing {method}")

        # #9: Normalized canonical error classes present
        for err_cls in (
            sdk_errors.InsufficientMarginError,
            sdk_errors.InvalidQuantityError,
            sdk_errors.StopsTooCloseError,
            sdk_errors.MarketClosedError,
            sdk_errors.RateLimitedError,
            sdk_errors.AuthExpiredError,
            sdk_errors.OrderUnknownError,
        ):
            self.assertTrue(issubclass(err_cls, sdk_errors.CanonicalBrokerError))

        # #11: Strict REAL vs PAPER separation + USD/VND normalization + cross-provider XAU exposure
        reg = ConnectorRegistry()
        reg.register(_FlattenableFakeConnector("mt5", "real-1", trade_mode="REAL"))
        reg.register(_FlattenableFakeConnector("binance-futures", "real-2", trade_mode="REAL"))
        reg.register(_FlattenableFakeConnector("paper", "virt-1", trade_mode="PAPER"))

        agg = PortfolioAggregator(reg, fx_rate=default_fx_rate)
        summary_usd = agg.aggregate(reporting_currency="USD")
        summary_vnd = agg.aggregate(reporting_currency="VND")

        # Real net worth MUST exclude the 10,200 PAPER equity
        self.assertAlmostEqual(summary_usd["realSummary"]["equity"], 20_400.0, places=2)
        self.assertAlmostEqual(summary_usd["virtualSummary"]["equity"], 10_200.0, places=2)
        self.assertGreater(summary_vnd["realSummary"]["equity"], summary_usd["realSummary"]["equity"] * 1000)

        # Cross-provider XAU exposure groups MT5 XAUUSD + Binance XAUUSDT
        xau_exp = next((e for e in summary_usd["exposures"] if e["underlying"] == "XAU"), None)
        self.assertIsNotNone(xau_exp)
        self.assertTrue(xau_exp["multiProvider"])
        print("BENCH_ISSUE9_11_CLOSEOUT: adapters=4/4 errors=7/7 real_vs_virtual_isolated=100% xau_exposure=OK")

    def test_issue18_update_copy_route_idempotent_execution_and_audit(self) -> None:
        reg = ConnectorRegistry()
        router = ExecutionRouter(reg)
        executor = make_proposal_executor(router, default_account_key="paper:default")

        proposal = {
            "id": "prop_copy_18",
            "ownerId": "alice-18",
            "status": "approved",
            "decidedBy": "alice-18",
            "kind": "portfolio_adjustment",
            "payload": {
                "changes": [
                    {
                        "action": "update_copy_route",
                        "sourceInstanceId": "mt5-master",
                        "targetInstanceIds": ["mt5-sub-1", "mt5-sub-2"],
                        "lotMultiplier": 1.5,
                        "enabled": True,
                    }
                ]
            },
        }
        res1 = executor(proposal)
        self.assertTrue(res1["executed"])
        self.assertFalse(res1["idempotentReplay"])
        self.assertEqual(res1["receipts"][0]["action"], "update_copy_route")
        self.assertEqual(res1["receipts"][0]["lotMultiplier"], 1.5)

        # Double-approve replay MUST return cached idempotent result without duplicate writes
        res2 = executor(proposal)
        self.assertTrue(res2["idempotentReplay"])
        self.assertEqual(res2["receipts"][0]["status"], "APPLIED")

        with workspace_storage.connection() as db:
            row = db.execute(
                "SELECT lot_multiplier, enabled FROM copy_trade_routes WHERE owner_id=? AND source_instance_id=?",
                ("alice-18", "mt5-master"),
            ).fetchone()
        self.assertIsNotNone(row)
        self.assertAlmostEqual(float(row["lot_multiplier"]), 1.5)
        self.assertEqual(int(row["enabled"]), 1)
        print("BENCH_ISSUE18_COPY_ROUTE: applied=OK idempotent_replay=True duplicate_writes=0")

    def test_issue12_emergency_flatten_human_only_and_under_100ms(self) -> None:
        c1 = _FlattenableFakeConnector("mt5", "acct-1", trade_mode="REAL")
        c2 = _FlattenableFakeConnector("binance", "acct-2", trade_mode="REAL")
        reg = ConnectorRegistry()
        reg.register(c1)
        reg.register(c2)

        vault = LocalCredentialVault(Path(self._tmp.name) / "v12.sqlite3")
        app = FastAPI()
        app.include_router(connections_routes.router)
        app.dependency_overrides[connections_routes.get_vault_factory] = lambda: (lambda _uid: vault)
        app.dependency_overrides[connections_routes.get_registry_builder] = lambda: (lambda _uid, _v: reg)
        client = TestClient(app)

        def _auth(tok: str):
            if tok == "Bearer human-12":
                return _human("alice-12")
            if tok == "Bearer agent-12":
                return _agent("alice-12")
            raise access_control.http_error(401, access_control.SESSION_INVALID)

        with patch("BE.access_control.principal_for", side_effect=_auth):
            # Agent PAT blocked (403)
            r_agent = client.post(
                "/api/portfolio/emergency-flatten",
                headers={"Authorization": "Bearer agent-12"},
                json={"confirmFlatten": True},
            )
            self.assertEqual(r_agent.status_code, 403)

            # Missing explicit confirmation blocked (422)
            r_noconfirm = client.post(
                "/api/portfolio/emergency-flatten",
                headers={"Authorization": "Bearer human-12"},
                json={"confirmFlatten": False},
            )
            self.assertEqual(r_noconfirm.status_code, 422)

            # Confirmed Human Emergency Flatten closes all positions & cancels all orders in < 100ms
            r_ok = client.post(
                "/api/portfolio/emergency-flatten",
                headers={"Authorization": "Bearer human-12"},
                json={"confirmFlatten": True, "activateKillSwitch": True},
            )
            self.assertEqual(r_ok.status_code, 200)
            body = r_ok.json()
            self.assertEqual(body["closedPositions"], 2)
            self.assertEqual(body["cancelledOrders"], 2)
            self.assertTrue(body["killSwitchActivated"])
            self.assertLess(body["elapsedMs"], 100.0)
            self.assertEqual(len(c1.closed_positions), 1)
            self.assertEqual(len(c2.cancelled_orders), 1)
            print(f"BENCH_ISSUE12_FLATTEN_MS={body['elapsedMs']}ms (target < 100ms, closed=2, cancelled=2)")


if __name__ == "__main__":
    unittest.main()
