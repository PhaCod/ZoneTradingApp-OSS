"""Integration tests for BE.connections_routes (Local Vault, Connections, Unified Portfolio)."""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from typing import Any
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE import access_control, agent_routes, connections_routes, runtime_config, user_access
from BE.user_sync import router as auth_router
from zonetrading_sdk import (
    AccountSnapshot,
    CanonicalOrder,
    CanonicalPosition,
    ConnectorRegistry,
    ExecutionCapabilities,
    ExecutionReceipt,
    OrderModifyRequest,
    OrderRequest,
    PAPER_CAPABILITIES,
    PaperConnector,
    SymbolSpec,
)
from zonetrading_sdk.errors import BrokerUnavailableError
from zonetrading_sdk.fallback import override_flags
from zonetrading_sdk.vault.local_vault import LocalCredentialVault

PASSWORD = "correct-horse-99"
PIN_CODE = "secure-pin-2026"
FAKE_API_KEY = "bnKeyLive1234567890ABCD"
FAKE_API_SECRET = "SUPER_SECRET_NEVER_LEAK_VALUE_987654"
FAKE_PASSPHRASE = "SUPER_SECRET_PASSPHRASE_XYZ"


def _fake_quote_provider(symbol: str) -> tuple[dict[str, float], dict[str, Any]]:
    quotes = {
        "XAUUSD": {"bid": 2650.0, "ask": 2650.5},
        "BTCUSDT": {"bid": 90000.0, "ask": 90010.0},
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


class _StubConnector:
    """In-memory BrokerConnector for deterministic portfolio aggregation tests."""

    def __init__(
        self,
        *,
        provider_id: str,
        account_id: str,
        label: str,
        trade_mode: str,
        currency: str,
        balance: float,
        equity: float,
        positions: list[CanonicalPosition] | None = None,
        fail_with: Exception | None = None,
    ) -> None:
        self.provider_id = provider_id
        self.account_id = account_id
        self.label = label
        self._trade_mode = trade_mode
        self._currency = currency
        self._balance = balance
        self._equity = equity
        self._positions = positions or []
        self._fail_with = fail_with

    def capabilities(self) -> ExecutionCapabilities:
        return PAPER_CAPABILITIES

    def connect(self) -> None:
        return None

    def disconnect(self) -> None:
        return None

    def health(self) -> dict[str, Any]:
        if self._fail_with is not None:
            return {"ok": False, "status": "degraded"}
        return {"ok": True, "status": "connected"}

    def get_account_snapshot(self) -> AccountSnapshot:
        if self._fail_with is not None:
            raise self._fail_with
        return AccountSnapshot(
            provider_id=self.provider_id,
            account_id=self.account_id,
            trade_mode=self._trade_mode,  # type: ignore[arg-type]
            currency=self._currency,
            balance=self._balance,
            equity=self._equity,
            margin=0.0,
            free_margin=self._equity,
            unrealized_pnl=self._equity - self._balance,
        )

    def get_positions(self) -> list[CanonicalPosition]:
        if self._fail_with is not None:
            raise self._fail_with
        return list(self._positions)

    def get_open_orders(self) -> list[CanonicalOrder]:
        return []

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        return SymbolSpec(symbol=symbol, min_qty=0.01, qty_step=0.01, max_qty=100.0)

    def place_order(self, req: OrderRequest) -> ExecutionReceipt:
        raise NotImplementedError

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


class ConnectionsPortfolioRoutesTests(unittest.TestCase):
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
        connections_routes.clear_vault_cache()
        self.addCleanup(runtime_config.reset_access_policy_cache)
        self.addCleanup(connections_routes.clear_vault_cache)

        self.vaults: dict[str, LocalCredentialVault] = {}

        def _test_vault_factory(owner_id: str) -> LocalCredentialVault:
            vault = self.vaults.get(owner_id)
            if vault is None:
                safe = owner_id.replace(":", "_")
                vault = LocalCredentialVault(
                    Path(self.tmpdir.name) / f"vault_{safe}.sqlite3",
                    use_dpapi=False,
                    pbkdf2_iterations=10_000,
                )
                self.vaults[owner_id] = vault
            return vault

        self.app = FastAPI()
        self.app.include_router(auth_router)
        self.app.include_router(agent_routes.router)
        self.app.include_router(connections_routes.router)
        access_control.install_access_control(self.app)

        self.app.dependency_overrides[connections_routes.get_vault_factory] = (
            lambda: _test_vault_factory
        )
        self.app.dependency_overrides[connections_routes.get_paper_quote_provider] = (
            lambda: _fake_quote_provider
        )
        self.app.dependency_overrides[agent_routes.get_paper_quote_provider] = (
            lambda: _fake_quote_provider
        )

        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)

        user = user_access.create_user(
            "vault_trader@example.com",
            PASSWORD,
            display_name="Vault Trader",
            trade_instances=("default",),
        )
        self.user_id = user.user_id
        self.owner_id = f"user:{self.user_id}"

        login_res = self.client.post(
            "/api/auth/login",
            json={"email": "vault_trader@example.com", "password": PASSWORD},
        )
        self.assertEqual(login_res.status_code, 200, login_res.text)
        self.human_token = login_res.json()["accessToken"]
        self.human_headers = {"Authorization": f"Bearer {self.human_token}"}

        tok_res = self.client.post(
            "/api/agent/tokens",
            headers=self.human_headers,
            json={
                "name": "Portfolio Reader Agent",
                "scopes": ["read:portfolio", "trade:paper"],
                "expiresInDays": 7,
            },
        )
        self.assertEqual(tok_res.status_code, 200, tok_res.text)
        self.agent_headers = {"Authorization": f"Bearer {tok_res.json()['token']}"}

    # ------------------------------------------------------------------
    # 1. Human JWT enforcement (guests 401, Agent PATs 403)
    # ------------------------------------------------------------------

    def test_all_endpoints_require_human_jwt(self) -> None:
        endpoints = [
            ("GET", "/api/vault/status", None),
            ("POST", "/api/vault/setup-pin", {"pin": PIN_CODE}),
            ("POST", "/api/vault/unlock", {"pin": PIN_CODE}),
            ("POST", "/api/vault/lock", None),
            ("GET", "/api/connections", None),
            (
                "POST",
                "/api/connections/preflight",
                {"providerId": "vn-dnse", "apiKey": "abc12345"},
            ),
            (
                "POST",
                "/api/connections",
                {
                    "providerId": "vn-dnse",
                    "accountId": "0001",
                    "apiKey": FAKE_API_KEY,
                    "apiSecret": FAKE_API_SECRET,
                    "tradeMode": "REAL",
                },
            ),
            ("DELETE", "/api/connections/vn-dnse/0001", None),
            ("POST", "/api/connections/paper/default/test", None),
            ("GET", "/api/portfolio/summary", None),
            ("GET", "/api/portfolio/history", None),
        ]

        for method, path, body in endpoints:
            with self.subTest(role="guest", method=method, path=path):
                res = self.client.request(method, path, json=body)
                self.assertEqual(res.status_code, 401, res.text)

            with self.subTest(role="agent_pat", method=method, path=path):
                res = self.client.request(
                    method, path, headers=self.agent_headers, json=body
                )
                self.assertEqual(res.status_code, 403, res.text)
                self.assertEqual(res.json()["detail"]["code"], "human_session_required")

    # ------------------------------------------------------------------
    # 2. Vault lifecycle: setup-pin -> lock -> blocked write -> wrong PIN -> unlock
    # ------------------------------------------------------------------

    def test_vault_lifecycle_pin_lock_and_unlock(self) -> None:
        # Initial status: unconfigured, unlocked
        st0 = self.client.get("/api/vault/status", headers=self.human_headers)
        self.assertEqual(st0.status_code, 200, st0.text)
        data0 = st0.json()
        self.assertFalse(data0["configured"])
        self.assertFalse(data0["locked"])
        self.assertTrue(data0["sdkEnabled"])
        self.assertIn("autoLockSeconds", data0)
        self.assertIn("dpapiEnabled", data0)

        # Short PIN rejected by validation
        bad_setup = self.client.post(
            "/api/vault/setup-pin",
            headers=self.human_headers,
            json={"pin": "123"},
        )
        self.assertEqual(bad_setup.status_code, 422)

        # Setup PIN -> configured=True, locked=False
        st1 = self.client.post(
            "/api/vault/setup-pin",
            headers=self.human_headers,
            json={"pin": PIN_CODE},
        )
        self.assertEqual(st1.status_code, 200, st1.text)
        self.assertTrue(st1.json()["configured"])
        self.assertFalse(st1.json()["locked"])
        self.assertNotIn(PIN_CODE, st1.text)

        # Create a connection while unlocked so we can verify locked metadata view
        create_ok = self.client.post(
            "/api/connections",
            headers=self.human_headers,
            json={
                "providerId": "vn-dnse",
                "accountId": "0001234",
                "label": "DNSE Main",
                "apiKey": FAKE_API_KEY,
                "apiSecret": FAKE_API_SECRET,
                "tradeMode": "REAL",
            },
        )
        self.assertEqual(create_ok.status_code, 200, create_ok.text)

        # Lock vault
        st2 = self.client.post("/api/vault/lock", headers=self.human_headers)
        self.assertEqual(st2.status_code, 200, st2.text)
        self.assertTrue(st2.json()["locked"])

        # GET /api/connections while locked shows safe metadata + status="Vault Locked"
        list_locked = self.client.get("/api/connections", headers=self.human_headers)
        self.assertEqual(list_locked.status_code, 200, list_locked.text)
        list_data = list_locked.json()
        self.assertTrue(list_data["vaultLocked"])
        self.assertNotIn(FAKE_API_SECRET, list_locked.text)
        by_key = {
            f"{c['providerId']}:{c['accountId']}": c for c in list_data["connections"]
        }
        self.assertEqual(by_key["paper:default"]["status"], "Connected")
        self.assertEqual(by_key["vn-dnse:0001234"]["status"], "Vault Locked")
        self.assertEqual(by_key["vn-dnse:0001234"]["label"], "DNSE Main")

        # Write blocked while locked -> 401 vault_locked
        blocked = self.client.post(
            "/api/connections",
            headers=self.human_headers,
            json={
                "providerId": "vn-ssi",
                "accountId": "0009999",
                "apiKey": FAKE_API_KEY,
                "apiSecret": FAKE_API_SECRET,
                "tradeMode": "REAL",
            },
        )
        self.assertEqual(blocked.status_code, 401, blocked.text)
        self.assertEqual(blocked.json()["detail"]["code"], "vault_locked")

        # Wrong PIN -> 401 vault_auth_failed
        wrong = self.client.post(
            "/api/vault/unlock",
            headers=self.human_headers,
            json={"pin": "wrong-pin-999"},
        )
        self.assertEqual(wrong.status_code, 401, wrong.text)
        self.assertEqual(wrong.json()["detail"]["code"], "vault_auth_failed")

        # Correct PIN -> unlocks
        unlocked = self.client.post(
            "/api/vault/unlock",
            headers=self.human_headers,
            json={"pin": PIN_CODE},
        )
        self.assertEqual(unlocked.status_code, 200, unlocked.text)
        self.assertFalse(unlocked.json()["locked"])

        # Write now succeeds
        create2 = self.client.post(
            "/api/connections",
            headers=self.human_headers,
            json={
                "providerId": "vn-ssi",
                "accountId": "0009999",
                "apiKey": FAKE_API_KEY,
                "apiSecret": FAKE_API_SECRET,
                "tradeMode": "REAL",
            },
        )
        self.assertEqual(create2.status_code, 200, create2.text)
        self.assertEqual(create2.json()["connection"]["status"], "Connected")

    # ------------------------------------------------------------------
    # 3. Preflight: hard-blocks enableWithdrawals, accepts read_only & trade_enabled
    # ------------------------------------------------------------------

    def test_preflight_blocks_withdraw_and_classifies_keys(self) -> None:
        # 3a. Binance with enableWithdrawals=True via injectable transport -> 403
        def _withdraw_transport(url: str, headers: dict[str, str]) -> dict[str, Any]:
            self.assertIn("/sapi/v1/account/apiRestrictions", url)
            self.assertEqual(headers["X-MBX-APIKEY"], FAKE_API_KEY)
            return {
                "ipRestrict": True,
                "enableReading": True,
                "enableFutures": True,
                "enableWithdrawals": True,
            }

        self.app.dependency_overrides[connections_routes.get_preflight_transport] = (
            lambda: _withdraw_transport
        )
        res_block = self.client.post(
            "/api/connections/preflight",
            headers=self.human_headers,
            json={
                "providerId": "binance-futures",
                "apiKey": FAKE_API_KEY,
                "apiSecret": FAKE_API_SECRET,
                "testnet": True,
            },
        )
        self.assertEqual(res_block.status_code, 403, res_block.text)
        self.assertEqual(
            res_block.json()["detail"]["code"], "WITHDRAW_PERMISSION_FORBIDDEN"
        )

        # 3b. Binance read_only via transport
        self.app.dependency_overrides[connections_routes.get_preflight_transport] = (
            lambda: lambda url, headers: {
                "ipRestrict": False,
                "enableReading": True,
                "enableSpotAndMarginTrading": False,
                "enableFutures": False,
                "enableWithdrawals": False,
            }
        )
        res_ro = self.client.post(
            "/api/connections/preflight",
            headers=self.human_headers,
            json={
                "providerId": "binance",
                "apiKey": FAKE_API_KEY,
                "apiSecret": FAKE_API_SECRET,
                "testnet": False,
            },
        )
        self.assertEqual(res_ro.status_code, 200, res_ro.text)
        self.assertEqual(
            res_ro.json(),
            {
                "ok": True,
                "providerId": "binance",
                "classification": "read_only",
                "canRead": True,
                "canTrade": False,
                "canWithdraw": False,
                "ipRestricted": False,
            },
        )

        # 3c. Binance trade_enabled via permissionsPayload
        res_trade = self.client.post(
            "/api/connections/preflight",
            headers=self.human_headers,
            json={
                "providerId": "binance-futures",
                "apiKey": FAKE_API_KEY,
                "apiSecret": FAKE_API_SECRET,
                "permissionsPayload": {
                    "enableReading": True,
                    "enableFutures": True,
                    "enableWithdrawals": False,
                    "ipRestrict": True,
                },
            },
        )
        self.assertEqual(res_trade.status_code, 200, res_trade.text)
        self.assertEqual(res_trade.json()["classification"], "trade_enabled")
        self.assertTrue(res_trade.json()["canTrade"])
        self.assertTrue(res_trade.json()["ipRestricted"])
        self.assertFalse(res_trade.json()["canWithdraw"])

        # 3d. VN broker with canWithdraw=True -> 403
        res_vn_block = self.client.post(
            "/api/connections/preflight",
            headers=self.human_headers,
            json={
                "providerId": "vn-dnse",
                "apiKey": "dnse-token",
                "permissionsPayload": {
                    "canRead": True,
                    "canTrade": True,
                    "canWithdraw": True,
                },
            },
        )
        self.assertEqual(res_vn_block.status_code, 403, res_vn_block.text)
        self.assertEqual(
            res_vn_block.json()["detail"]["code"], "WITHDRAW_PERMISSION_FORBIDDEN"
        )

        # 3e. POST /api/connections with skipPreflight=True still rejects withdraw metadata
        res_skip_block = self.client.post(
            "/api/connections",
            headers=self.human_headers,
            json={
                "providerId": "binance",
                "accountId": "bad-acc",
                "apiKey": FAKE_API_KEY,
                "apiSecret": FAKE_API_SECRET,
                "tradeMode": "DEMO",
                "skipPreflight": True,
                "metadata": {"canWithdraw": True},
            },
        )
        self.assertEqual(res_skip_block.status_code, 403, res_skip_block.text)
        self.assertEqual(
            res_skip_block.json()["detail"]["code"], "WITHDRAW_PERMISSION_FORBIDDEN"
        )

    # ------------------------------------------------------------------
    # 4. Connections CRUD + Test + Zero Secret Leakage
    # ------------------------------------------------------------------

    def test_connections_crud_test_and_no_secret_leakage(self) -> None:
        self.app.dependency_overrides[connections_routes.get_preflight_transport] = (
            lambda: lambda url, headers: {
                "enableReading": True,
                "enableFutures": True,
                "enableWithdrawals": False,
                "ipRestrict": True,
            }
        )

        # Create Binance Futures DEMO connection
        create_res = self.client.post(
            "/api/connections",
            headers=self.human_headers,
            json={
                "providerId": "binance-futures",
                "accountId": "fut-demo-1",
                "label": "Binance Futures Testnet",
                "apiKey": FAKE_API_KEY,
                "apiSecret": FAKE_API_SECRET,
                "passphrase": FAKE_PASSPHRASE,
                "tradeMode": "DEMO",
            },
        )
        self.assertEqual(create_res.status_code, 200, create_res.text)
        self.assertNotIn(FAKE_API_SECRET, create_res.text)
        self.assertNotIn(FAKE_PASSPHRASE, create_res.text)
        self.assertNotIn(FAKE_API_KEY, create_res.text)
        conn = create_res.json()["connection"]
        self.assertEqual(conn["providerId"], "binance-futures")
        self.assertEqual(conn["accountId"], "fut-demo-1")
        self.assertEqual(conn["apiKeyPreview"], "bnKe...ABCD")
        self.assertEqual(conn["permissions"], ["read", "trade"])
        self.assertTrue(conn["capabilities"]["supportsShort"])

        # List connections -> never leaks secrets
        list_res = self.client.get("/api/connections", headers=self.human_headers)
        self.assertEqual(list_res.status_code, 200, list_res.text)
        self.assertNotIn(FAKE_API_SECRET, list_res.text)
        self.assertNotIn(FAKE_PASSPHRASE, list_res.text)
        self.assertNotIn(FAKE_API_KEY, list_res.text)
        keys = [
            f"{c['providerId']}:{c['accountId']}"
            for c in list_res.json()["connections"]
        ]
        self.assertIn("paper:default", keys)
        self.assertIn("binance-futures:fut-demo-1", keys)

        # Test paper:default connection
        test_paper = self.client.post(
            "/api/connections/paper/default/test", headers=self.human_headers
        )
        self.assertEqual(test_paper.status_code, 200, test_paper.text)
        self.assertTrue(test_paper.json()["ok"])
        self.assertEqual(test_paper.json()["status"], "Connected")

        # Test binance-futures connection with injectable mock transport
        def _binance_ok_transport(
            method: str, url: str, headers: dict[str, str], timeout: float
        ) -> tuple[int, dict[str, str], str]:
            body = json.dumps(
                {
                    "totalWalletBalance": "2500.0",
                    "totalMarginBalance": "2550.0",
                    "totalInitialMargin": "100.0",
                    "availableBalance": "2450.0",
                    "totalUnrealizedProfit": "50.0",
                    "canTrade": True,
                }
            )
            return 200, {}, body

        self.app.dependency_overrides[connections_routes.get_binance_transport] = (
            lambda: _binance_ok_transport
        )
        test_bn = self.client.post(
            "/api/connections/binance-futures/fut-demo-1/test",
            headers=self.human_headers,
        )
        self.assertEqual(test_bn.status_code, 200, test_bn.text)
        self.assertTrue(test_bn.json()["ok"])
        self.assertEqual(test_bn.json()["status"], "Connected")
        self.assertEqual(test_bn.json()["detail"]["equity"], 2550.0)
        self.assertNotIn(FAKE_API_SECRET, test_bn.text)

        # Test degraded error path (never leaks secret even if broker echoes it)
        def _binance_fail_transport(
            method: str, url: str, headers: dict[str, str], timeout: float
        ) -> tuple[int, dict[str, str], str]:
            return 401, {}, json.dumps({"code": -2015, "msg": f"Invalid key {FAKE_API_SECRET}"})

        self.app.dependency_overrides[connections_routes.get_binance_transport] = (
            lambda: _binance_fail_transport
        )
        test_fail = self.client.post(
            "/api/connections/binance-futures/fut-demo-1/test",
            headers=self.human_headers,
        )
        self.assertEqual(test_fail.status_code, 200, test_fail.text)
        self.assertFalse(test_fail.json()["ok"])
        self.assertEqual(test_fail.json()["status"], "Degraded")
        self.assertNotIn(FAKE_API_SECRET, test_fail.text)

        # Delete connection
        del_res = self.client.delete(
            "/api/connections/binance-futures/fut-demo-1",
            headers=self.human_headers,
        )
        self.assertEqual(del_res.status_code, 200, del_res.text)
        self.assertEqual(
            del_res.json(),
            {
                "deleted": True,
                "providerId": "binance-futures",
                "accountId": "fut-demo-1",
            },
        )

        # Confirm removed
        list_after = self.client.get("/api/connections", headers=self.human_headers)
        keys_after = [
            f"{c['providerId']}:{c['accountId']}"
            for c in list_after.json()["connections"]
        ]
        self.assertNotIn("binance-futures:fut-demo-1", keys_after)

    # ------------------------------------------------------------------
    # 5. Unified Portfolio: USD & VND, REAL vs VIRTUAL, exposure, degraded, history, fallback
    # ------------------------------------------------------------------

    def test_portfolio_summary_history_and_sdk_disabled_fallback(self) -> None:
        def _build_rich_registry(
            owner_id: str, vault: LocalCredentialVault
        ) -> ConnectorRegistry:
            reg = ConnectorRegistry()
            # Virtual #1: Paper (100,000 USD)
            reg.register(
                PaperConnector(
                    account_id="default",
                    owner_id=owner_id,
                    quote_provider=_fake_quote_provider,
                )
            )
            # Virtual #2: Demo Binance (5,000 USD)
            reg.register(
                _StubConnector(
                    provider_id="binance-futures",
                    account_id="demo-1",
                    label="Binance Demo",
                    trade_mode="DEMO",
                    currency="USDT",
                    balance=5000.0,
                    equity=5000.0,
                )
            )
            # Real #1: Binance REAL (10,000 USDT, LONG 2 XAUUSDT @ 2650)
            reg.register(
                _StubConnector(
                    provider_id="binance-futures",
                    account_id="real-1",
                    label="Binance Real",
                    trade_mode="REAL",
                    currency="USDT",
                    balance=10000.0,
                    equity=10200.0,
                    positions=[
                        CanonicalPosition(
                            position_id="p1",
                            symbol="XAUUSDT",
                            side="LONG",
                            quantity=2.0,
                            entry_price=2600.0,
                            current_price=2650.0,
                            stop_loss=None,
                            take_profit=None,
                            unrealized_pnl=100.0,
                        )
                    ],
                )
            )
            # Real #2: MT5 REAL (250,000,000 VND = 10,000 USD, LONG 1 XAUUSDm @ 2650)
            reg.register(
                _StubConnector(
                    provider_id="mt5",
                    account_id="real-mt5",
                    label="MT5 Real",
                    trade_mode="REAL",
                    currency="VND",
                    balance=250_000_000.0,
                    equity=250_000_000.0,
                    positions=[
                        CanonicalPosition(
                            position_id="p2",
                            symbol="XAUUSDm",
                            side="LONG",
                            quantity=1.0,
                            entry_price=2600.0,
                            current_price=2650.0,
                            stop_loss=None,
                            take_profit=None,
                            unrealized_pnl=50.0,
                        )
                    ],
                )
            )
            # Degraded broker
            reg.register(
                _StubConnector(
                    provider_id="vn-dnse",
                    account_id="broken-1",
                    label="DNSE Offline",
                    trade_mode="REAL",
                    currency="VND",
                    balance=0.0,
                    equity=0.0,
                    fail_with=BrokerUnavailableError("DNSE gateway timeout"),
                )
            )
            return reg

        self.app.dependency_overrides[connections_routes.get_registry_builder] = (
            lambda: _build_rich_registry
        )
        self.app.dependency_overrides[connections_routes.get_fx_rate_provider] = (
            lambda: connections_routes.default_fx_rate
        )

        # USD summary
        res_usd = self.client.get(
            "/api/portfolio/summary?currency=USD", headers=self.human_headers
        )
        self.assertEqual(res_usd.status_code, 200, res_usd.text)
        usd = res_usd.json()
        self.assertEqual(usd["reportingCurrency"], "USD")
        self.assertIn("fxSource", usd)
        self.assertIn("fxUpdatedAt", usd)
        self.assertFalse(usd["fallbackMode"])
        # Strict REAL vs VIRTUAL separation:
        # REAL = 10,200 + 10,000 = 20,200 USD (2 accounts)
        self.assertAlmostEqual(usd["realSummary"]["netWorth"], 20200.0, places=2)
        self.assertEqual(usd["realSummary"]["accountCount"], 2)
        # VIRTUAL = 100,000 (paper) + 5,000 (demo) = 105,000 USD (2 accounts)
        self.assertAlmostEqual(usd["virtualSummary"]["netWorth"], 105000.0, places=2)
        self.assertEqual(usd["virtualSummary"]["accountCount"], 2)
        # Degraded accounts isolated
        self.assertEqual(len(usd["degradedAccounts"]), 1)
        self.assertEqual(usd["degradedAccounts"][0]["providerId"], "vn-dnse")
        # Cross-provider exposure detects XAU across binance-futures & mt5
        xau_exp = [
            item
            for item in usd["crossProviderExposure"]
            if item["underlying"] == "XAU"
        ]
        self.assertEqual(len(xau_exp), 1)
        self.assertTrue(xau_exp[0]["multiProvider"])
        self.assertEqual(xau_exp[0]["providers"], ["binance-futures", "mt5"])

        # VND summary (1 USD = 25,000 VND)
        res_vnd = self.client.get(
            "/api/portfolio/summary?currency=VND", headers=self.human_headers
        )
        self.assertEqual(res_vnd.status_code, 200, res_vnd.text)
        vnd = res_vnd.json()
        self.assertEqual(vnd["reportingCurrency"], "VND")
        self.assertAlmostEqual(
            vnd["realSummary"]["netWorth"], 20200.0 * 25_000.0, places=1
        )
        self.assertAlmostEqual(
            vnd["virtualSummary"]["netWorth"], 105000.0 * 25_000.0, places=1
        )

        # History endpoint returns both persisted snapshots
        hist_res = self.client.get(
            "/api/portfolio/history?limit=10", headers=self.human_headers
        )
        self.assertEqual(hist_res.status_code, 200, hist_res.text)
        snapshots = hist_res.json()["snapshots"]
        self.assertGreaterEqual(len(snapshots), 2)
        self.assertEqual(snapshots[0]["reportingCurrency"], "VND")
        self.assertEqual(snapshots[1]["reportingCurrency"], "USD")

        # ZONETRADING_SDK_ENABLED=0 safe legacy Paper book fallback
        with override_flags(sdk=False):
            fb_res = self.client.get(
                "/api/portfolio/summary?currency=USD", headers=self.human_headers
            )
            self.assertEqual(fb_res.status_code, 200, fb_res.text)
            fb = fb_res.json()
            self.assertTrue(fb["fallbackMode"])
            self.assertEqual(fb["reportingCurrency"], "USD")
            self.assertEqual(fb["realSummary"]["netWorth"], 0.0)
            self.assertEqual(fb["realSummary"]["accountCount"], 0)
            self.assertEqual(fb["virtualSummary"]["accountCount"], 1)
            self.assertAlmostEqual(fb["virtualSummary"]["netWorth"], 100000.0, places=2)
            self.assertEqual(fb["degradedAccounts"], [])
            self.assertEqual(fb["crossProviderExposure"], [])


if __name__ == "__main__":
    unittest.main()
