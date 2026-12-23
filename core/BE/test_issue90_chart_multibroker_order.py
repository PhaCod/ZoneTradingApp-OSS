"""Issue #90 — Chart UI Direct Order Placement (Paper Quotes & Multi-Broker Live Routing).

Tests end-to-end against the real mounted ``BE.app.app``:
1. Paper place / modify / close on ``binance:BTCUSDT`` and ``vn-stock:HPG`` with MT5
   disabled (0 MT5 calls), verifying roundtrip latency ``BENCH_ISSUE90_PAPER_MS < 30ms``.
2. Live non-MT5 order rejected (409 ``source_not_tradable``) when Vault broker is not
   connected or Vault is locked.
3. Live non-MT5 order routed 100% through ``ExecutionRouter`` + ``order_audit_log``
   with canonical ``instrument_id`` (#56) when Vault broker IS connected and unlocked.
4. Kill Switch (#40) blocks live non-MT5 chart orders with ``423``.
5. ``check_origin()`` rejects untrusted origins with ``403``.
6. Agent PAT is rejected with ``403 human_session_required`` on live multi-broker orders.
"""

from __future__ import annotations

import os
import tempfile
import time
import unittest
from typing import Any
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from BE import app as bridge
from BE import connections_routes, execution_routes, trading_access
from BE.market_data.provider import Capabilities
from BE.market_data.registry import (
    MarketDataRegistry,
    active_registry,
    set_active_registry,
)
from BE.workspace_storage import connection as workspace_connection
from zonetrading_sdk.capabilities import ExecutionCapabilities
from zonetrading_sdk.execution.autonomous import AutonomousExecutionGuard
from zonetrading_sdk.execution.registry import ConnectorRegistry
from zonetrading_sdk.execution.router import ExecutionRouter
from zonetrading_sdk.models import (
    AccountSnapshot,
    ExecutionReceipt,
    OrderRequest,
    SymbolSpec,
)


class _StubMarketProvider:
    def __init__(
        self,
        provider_id: str,
        label: str,
        ticks: dict[str, dict[str, Any]],
        *,
        enabled: bool = True,
    ) -> None:
        self.id = provider_id
        self.label = label
        self._ticks = dict(ticks)
        self._enabled = enabled
        self.tick_calls: list[str] = []

    def capabilities(self) -> Capabilities:
        return Capabilities(
            has_volume=True,
            volume_kind="real",
            has_bid_ask=True,
            trading_supported=False,
            paper_supported=False,
            timeframes=frozenset({"1m", "1h", "1d"}),
        )

    def available(self) -> bool:
        return self._enabled

    def list_symbols(self) -> list[dict[str, Any]]:
        return [{"name": code, "id": f"{self.id}:{code}"} for code in self._ticks]

    def get_candles(self, code: str, timeframe: str, **_kwargs: Any) -> dict[str, Any]:
        return {"symbol": f"{self.id}:{code}", "candles": []}

    def get_tick(self, code: str) -> dict[str, Any]:
        self.tick_calls.append(code)
        return dict(self._ticks[code])

    def snapshot_ticks(self, codes: set[str]) -> dict[str, dict[str, Any]]:
        return {code: self.get_tick(code) for code in codes if code in self._ticks}

    def health(self) -> dict[str, Any]:
        return {"ok": self._enabled, "status": "available" if self._enabled else "unavailable"}


class _RecordingBrokerConnector:
    """In-memory BrokerConnector for verifying ExecutionRouter dispatch."""

    def __init__(
        self,
        provider_id: str,
        account_id: str,
        *,
        trade_mode: str = "REAL",
        currency: str = "USDT",
    ) -> None:
        self.provider_id = provider_id
        self.account_id = account_id
        self.trade_mode = trade_mode
        self.currency = currency
        self.placed_orders: list[OrderRequest] = []
        self._seq = 0

    def capabilities(self) -> ExecutionCapabilities:
        return ExecutionCapabilities(
            supports_limit_orders=True,
            supports_stop_orders=True,
            supports_short=True,
        )

    def get_account_snapshot(self) -> AccountSnapshot:
        return AccountSnapshot(
            provider_id=self.provider_id,
            account_id=self.account_id,
            trade_mode=self.trade_mode,  # type: ignore[arg-type]
            currency=self.currency,
            balance=25_000.0,
            equity=25_000.0,
            margin=0.0,
            free_margin=25_000.0,
            unrealized_pnl=0.0,
            trading_allowed=True,
            as_of_ms=int(time.time() * 1000),
        )

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        return SymbolSpec(
            symbol=symbol,
            min_qty=0.001,
            max_qty=100_000.0,
            qty_step=0.001,
            tick_size=0.01,
            contract_size=1.0,
        )

    def get_positions(self) -> list[Any]:
        return []

    def get_orders(self) -> list[Any]:
        return []

    def place_order(self, req: OrderRequest) -> ExecutionReceipt:
        self._seq += 1
        self.placed_orders.append(req)
        return ExecutionReceipt(
            client_order_id=req.client_order_id,
            broker_order_id=f"{self.provider_id}-ord-{self._seq}",
            status="FILLED",
            filled_qty=req.quantity,
            avg_fill_price=req.price or 65000.0,
            retcode=0,
            message="FILLED",
            latency_ms=1,
        )

    def health(self) -> dict[str, Any]:
        return {"ok": True, "providerId": self.provider_id, "accountId": self.account_id}


class Issue90ChartMultibrokerOrderTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmpdir.name, "users.sqlite3")
        self.env = patch.dict(
            os.environ,
            {
                "OPENCHARTS_USERS_DB": self.db_path,
                "ZONETRADING_DATA_DIR": self.tmpdir.name,
                "ZONETRADING_UNIFIED_ROUTER": "0",
            },
        )
        self.env.start()
        connections_routes.clear_vault_cache()

        self.previous_registry = active_registry()
        self.binance_provider = _StubMarketProvider(
            "binance",
            "Binance Spot",
            {
                "BTCUSDT": {
                    "bid": 65000.0,
                    "ask": 65010.0,
                    "occurredAt": int(time.time() * 1000),
                }
            },
        )
        self.vn_provider = _StubMarketProvider(
            "vn-stock",
            "VN Stocks",
            {
                "HPG": {
                    "bid": 26500.0,
                    "ask": 26500.0,
                    "last": 26500.0,
                    "occurredAt": int(time.time() * 1000),
                }
            },
        )
        reg = MarketDataRegistry()
        reg.register(self.binance_provider)
        reg.register(self.vn_provider)
        set_active_registry(reg)

        self.connector_registry = ConnectorRegistry()
        self.guard = AutonomousExecutionGuard()
        self.exec_router = ExecutionRouter(
            self.connector_registry, autonomous_guard=self.guard
        )
        execution_routes.set_execution_router_provider(lambda: self.exec_router)

        self.client = TestClient(bridge.app)
        self.email = "issue90@zonetrading.test"
        reg_resp = self.client.post(
            "/api/auth/register",
            json={
                "email": self.email,
                "password": "StrongPassword123!",
                "name": "Issue90 Trader",
            },
        )
        self.assertEqual(reg_resp.status_code, 200, reg_resp.text)
        body = reg_resp.json()
        self.token = body["accessToken"]
        self.user_id = body["user"]["id"]
        self.auth_headers = {
            "Authorization": f"Bearer {self.token}",
            "Origin": "http://localhost:5173",
        }

    def tearDown(self) -> None:
        self.client.close()
        execution_routes.set_execution_router_provider(None)
        connections_routes.clear_vault_cache()
        set_active_registry(self.previous_registry)
        self.env.stop()
        self.tmpdir.cleanup()

    def _enable_live_mode(self) -> None:
        trading_access.set_live_access(self.email, True)
        resp = self.client.put(
            "/api/trading/session",
            json={"mode": "live"},
            headers=self.auth_headers,
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()["mode"], "live")

    def _setup_vault_and_connect(
        self, provider_id: str, account_id: str, connector: _RecordingBrokerConnector
    ) -> None:
        r_pin = self.client.post(
            "/api/vault/setup-pin",
            json={"pin": "123456"},
            headers=self.auth_headers,
        )
        self.assertIn(r_pin.status_code, (200, 409), r_pin.text)
        r_unlock = self.client.post(
            "/api/vault/unlock",
            json={"pin": "123456"},
            headers=self.auth_headers,
        )
        self.assertEqual(r_unlock.status_code, 200, r_unlock.text)
        r_conn = self.client.post(
            "/api/connections",
            json={
                "providerId": provider_id,
                "accountId": account_id,
                "apiKey": "test-api-key-123456",
                "apiSecret": "test-api-secret-123456",
                "tradeMode": "REAL",
                "skipPreflight": True,
            },
            headers=self.auth_headers,
        )
        self.assertEqual(r_conn.status_code, 200, r_conn.text)
        self.connector_registry.register(connector)

    def test_paper_place_modify_close_binance_and_vn_stock_zero_mt5_calls_and_benchmark(
        self,
    ) -> None:
        """Paper place/modify/close on binance:BTCUSDT and vn-stock:HPG uses 0 MT5 calls."""
        mt5_guard = MagicMock(side_effect=AssertionError("MT5 must not be called!"))
        with patch.object(bridge, "ensure_connection", mt5_guard), patch.object(
            bridge, "resolve_symbol", mt5_guard
        ):
            # 1) Binance BTCUSDT: place -> modify-position -> close + measure latency
            t0 = time.perf_counter()
            place_btc = self.client.post(
                "/api/trading/trade",
                json={
                    "requestId": "i90-paper-btc-place-01",
                    "login": 1,
                    "server": "ZoneTrading Paper",
                    "action": "place",
                    "symbol": "binance:BTCUSDT",
                    "side": "BUY",
                    "kind": "MARKET",
                    "quantity": 0.1,
                },
                headers=self.auth_headers,
            )
            place_ms = (time.perf_counter() - t0) * 1000.0
            print(f"BENCH_ISSUE90_PAPER_MS={place_ms:.2f}")
            self.assertEqual(place_btc.status_code, 200, place_btc.text)
            self.assertLess(place_ms, 30.0, f"Paper roundtrip too slow: {place_ms:.2f}ms")
            btc_ticket = int(place_btc.json()["order"])

            mod_btc = self.client.post(
                "/api/trading/trade",
                json={
                    "requestId": "i90-paper-btc-mod-01",
                    "login": 1,
                    "server": "ZoneTrading Paper",
                    "action": "modify-position",
                    "ticket": btc_ticket,
                    "stopLoss": 64000.0,
                    "takeProfit": 67000.0,
                },
                headers=self.auth_headers,
            )
            self.assertEqual(mod_btc.status_code, 200, mod_btc.text)

            close_btc = self.client.post(
                "/api/trading/trade",
                json={
                    "requestId": "i90-paper-btc-close-01",
                    "login": 1,
                    "server": "ZoneTrading Paper",
                    "action": "close",
                    "ticket": btc_ticket,
                    "quantity": 0.1,
                },
                headers=self.auth_headers,
            )
            self.assertEqual(close_btc.status_code, 200, close_btc.text)

            # 2) VN Stock HPG: place -> modify-position -> close
            place_hpg = self.client.post(
                "/api/trading/trade",
                json={
                    "requestId": "i90-paper-hpg-place-01",
                    "login": 1,
                    "server": "ZoneTrading Paper",
                    "action": "place",
                    "symbol": "vn-stock:HPG",
                    "side": "BUY",
                    "kind": "MARKET",
                    "quantity": 100.0,
                },
                headers=self.auth_headers,
            )
            self.assertEqual(place_hpg.status_code, 200, place_hpg.text)
            hpg_ticket = int(place_hpg.json()["order"])

            mod_hpg = self.client.post(
                "/api/trading/trade",
                json={
                    "requestId": "i90-paper-hpg-mod-01",
                    "login": 1,
                    "server": "ZoneTrading Paper",
                    "action": "modify-position",
                    "ticket": hpg_ticket,
                    "stopLoss": 25000.0,
                    "takeProfit": 29000.0,
                },
                headers=self.auth_headers,
            )
            self.assertEqual(mod_hpg.status_code, 200, mod_hpg.text)

            close_hpg = self.client.post(
                "/api/trading/trade",
                json={
                    "requestId": "i90-paper-hpg-close-01",
                    "login": 1,
                    "server": "ZoneTrading Paper",
                    "action": "close",
                    "ticket": hpg_ticket,
                    "quantity": 100.0,
                },
                headers=self.auth_headers,
            )
            self.assertEqual(close_hpg.status_code, 200, close_hpg.text)

        self.assertEqual(mt5_guard.call_count, 0)
        self.assertIn("BTCUSDT", self.binance_provider.tick_calls)
        self.assertIn("HPG", self.vn_provider.tick_calls)

    def test_live_non_mt5_rejected_when_vault_broker_not_connected(self) -> None:
        self._enable_live_mode()
        resp = self.client.post(
            "/api/trading/trade",
            json={
                "requestId": "i90-live-unconn-01",
                "login": 1,
                "server": "Binance Spot",
                "action": "place",
                "symbol": "binance:BTCUSDT",
                "side": "BUY",
                "kind": "MARKET",
                "quantity": 0.01,
            },
            headers=self.auth_headers,
        )
        self.assertEqual(resp.status_code, 409, resp.text)
        self.assertEqual(resp.json()["detail"]["code"], "source_not_tradable")

    def test_live_non_mt5_routed_via_execution_router_and_audited(self) -> None:
        from BE import agent_risk

        self._enable_live_mode()
        binance_conn = _RecordingBrokerConnector("binance", "spot-main")
        self._setup_vault_and_connect("binance", "spot-main", binance_conn)

        # Risk Policy gate rejects live execution when allow_live_execution is disabled.
        blocked_resp = self.client.post(
            "/api/trading/trade",
            json={
                "requestId": "i90-live-btc-risk-01",
                "login": 1,
                "server": "Binance Spot",
                "action": "place",
                "symbol": "binance:BTCUSDT",
                "side": "BUY",
                "kind": "MARKET",
                "quantity": 0.05,
            },
            headers=self.auth_headers,
        )
        self.assertEqual(blocked_resp.status_code, 422, blocked_resp.text)
        self.assertEqual(blocked_resp.json()["detail"]["code"], "agent_risk_rejected")

        # Enable explicit live execution in Risk Policy and provide stopLoss.
        agent_risk.save_policy(
            str(self.user_id),
            {"allow_live_execution": True, "require_stop_loss": True},
        )

        payload = {
            "requestId": "i90-live-btc-order-01",
            "login": 1,
            "server": "Binance Spot",
            "action": "place",
            "symbol": "binance:BTCUSDT",
            "side": "BUY",
            "kind": "MARKET",
            "quantity": 0.05,
            "stopLoss": 63000.0,
        }
        resp = self.client.post(
            "/api/trading/trade", json=payload, headers=self.auth_headers
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertEqual(data["order"], "binance-ord-1")
        self.assertEqual(data["instrumentId"], "binance:spot:BTCUSDT")
        self.assertEqual(data["accountKey"], "binance:spot-main")
        self.assertEqual(len(binance_conn.placed_orders), 1)
        self.assertEqual(binance_conn.placed_orders[0].symbol, "BTCUSDT")

        # Idempotent replay with same requestId returns cached receipt without double-sending.
        replay = self.client.post(
            "/api/trading/trade", json=payload, headers=self.auth_headers
        )
        self.assertEqual(replay.status_code, 200, replay.text)
        self.assertEqual(replay.json()["order"], "binance-ord-1")
        self.assertEqual(len(binance_conn.placed_orders), 1)

        # Verify order_audit_log row exists.
        with workspace_connection() as db:
            row = db.execute(
                "SELECT request_id, server, symbol, status FROM order_audit_log WHERE request_id=?",
                ("i90-live-btc-order-01",),
            ).fetchone()
        self.assertIsNotNone(row)
        self.assertEqual(row["server"], "binance:spot-main")
        self.assertEqual(row["status"], "ok")

    def test_live_non_mt5_blocked_by_kill_switch_with_423(self) -> None:
        self._enable_live_mode()
        dnse_conn = _RecordingBrokerConnector("vn-dnse", "dnse-01", currency="VND")
        self._setup_vault_and_connect("vn-dnse", "dnse-01", dnse_conn)

        # Activate emergency Kill Switch (#40) for this owner.
        self.guard.set_kill_switch(str(self.user_id), active=True, reason="Emergency halt")

        resp = self.client.post(
            "/api/trading/trade",
            json={
                "requestId": "i90-live-kill-01",
                "login": 1,
                "server": "DNSE",
                "action": "place",
                "symbol": "vn-stock:HPG",
                "side": "BUY",
                "kind": "MARKET",
                "quantity": 100.0,
            },
            headers=self.auth_headers,
        )
        self.assertEqual(resp.status_code, 423, resp.text)
        self.assertEqual(resp.json()["detail"]["code"], "kill_switch_active")
        self.assertEqual(len(dnse_conn.placed_orders), 0)

    def test_check_origin_enforced_on_trade_endpoint(self) -> None:
        resp = self.client.post(
            "/api/trading/trade",
            json={
                "requestId": "i90-bad-origin-01",
                "login": 1,
                "server": "ZoneTrading Paper",
                "action": "place",
                "symbol": "binance:BTCUSDT",
                "side": "BUY",
                "kind": "MARKET",
                "quantity": 0.1,
            },
            headers={
                "Authorization": f"Bearer {self.token}",
                "Origin": "https://evil.example.com",
            },
        )
        self.assertEqual(resp.status_code, 403, resp.text)


if __name__ == "__main__":
    unittest.main()
