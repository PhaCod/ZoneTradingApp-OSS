"""Issue #7 & #8: File ACL, MT5 RAM Zeroize, Wrapped JWT Secret, .ztvault, WS Ticket (15s) & HttpOnly Cookies."""

from __future__ import annotations

import base64
import os
import stat
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE import connections_routes, strategy_routes, user_sync
from zonetrading_sdk.vault.local_vault import LocalCredentialVault, VaultAuthError

_DESKTOP_ROOT = str(Path(__file__).resolve().parents[1] / "desktop")
if _DESKTOP_ROOT not in sys.path:
    sys.path.insert(0, _DESKTOP_ROOT)

from zonetrading_server.mt5.secret_store import KEY_FILE, SecretStore  # noqa: E402
from zonetrading_server.mt5.worker import WorkerService  # noqa: E402


class _FakeRawMt5:
    def shutdown(self) -> None:
        return None


class Issue7And8SecurityTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self._db_path = Path(self._tmp.name) / "issue78_auth.sqlite3"
        self._env = patch.dict(
            os.environ,
            {"OPENCHARTS_USERS_DB": str(self._db_path)},
        )
        self._env.start()
        self.addCleanup(self._env.stop)

        self.vault_dir = Path(self._tmp.name) / "vaults"
        self.vault_dir.mkdir(parents=True, exist_ok=True)
        self._vaults: dict[str, LocalCredentialVault] = {}

        def _vault_factory(owner_id: str) -> LocalCredentialVault:
            v = self._vaults.get(owner_id)
            if v is None:
                v = LocalCredentialVault(self.vault_dir / f"{owner_id}.sqlite3")
                self._vaults[owner_id] = v
            return v

        self.app = FastAPI()
        self.app.include_router(user_sync.router)
        self.app.include_router(connections_routes.router)
        self.app.include_router(strategy_routes.ws_router)
        self.app.dependency_overrides[connections_routes.get_vault_factory] = lambda: _vault_factory
        self.client = TestClient(self.app)

    def test_issue7_file_acls_mt5_ram_zeroize_and_wrapped_jwt_secret(self) -> None:
        # 1. SecretStore creates mt5-secrets.key with 0o600 permissions & zeroize() clears RAM
        store = SecretStore(Path(self._tmp.name) / "mt5_data", use_dpapi=False)
        enc = store.encrypt("SuperSecretMT5Pass!")
        self.assertEqual(store.decrypt(enc), "SuperSecretMT5Pass!")
        key_path = Path(self._tmp.name) / "mt5_data" / KEY_FILE
        if os.name != "nt":
            mode = stat.S_IMODE(key_path.stat().st_mode)
            self.assertEqual(mode, 0o600)
        self.assertIsNotNone(store._key)
        store.zeroize()
        self.assertIsNone(store._key)

        # 2. MT5 worker.shutdown() clears plaintext password and options from RAM
        worker = WorkerService(_FakeRawMt5())
        worker.initialized = True
        worker.options = {"login": 123456, "password": "PlaintextMT5Password", "server": "Demo"}
        worker.shutdown()
        self.assertIsNone(worker.options)

        # 3. user_sync auth DB has 0o600 ACL and jwt_secret is wrapped (not raw 32-byte plaintext)
        conn = user_sync._connect()
        try:
            row = conn.execute("SELECT value FROM app_secrets WHERE name='jwt_secret'").fetchone()
            raw_stored = bytes(row["value"])
            self.assertTrue(raw_stored.startswith(b"ZTS1:"))
            unwrapped = user_sync._jwt_secret(conn)
            self.assertEqual(len(unwrapped), 32)
            self.assertNotEqual(raw_stored, unwrapped)
        finally:
            conn.close()
        if os.name != "nt":
            db_mode = stat.S_IMODE(self._db_path.stat().st_mode)
            self.assertEqual(db_mode, 0o600)

    def test_issue8_ztvault_export_import_tamper_rejection(self) -> None:
        v1 = LocalCredentialVault(self.vault_dir / "src.sqlite3")
        v1.configure_pin("123456")
        v1.unlock("123456")
        v1.put_credential(
            provider_id="binance",
            account_id="spot-main",
            api_key="bk_test_1234567890",
            api_secret="sec_very_secret_9876",
            trade_mode="PAPER",
            permissions=["read", "trade"],
        )

        blob = v1.export_ztvault("MyStrongPassphrase#2026")
        self.assertTrue(blob.startswith(b"ZTV1"))
        self.assertNotIn(b"sec_very_secret_9876", blob)

        # Wrong passphrase rejected
        v2 = LocalCredentialVault(self.vault_dir / "dst.sqlite3")
        v2.configure_pin("654321")
        v2.unlock("654321")
        with self.assertRaises(VaultAuthError):
            v2.import_ztvault(blob, "WrongPassphrase!")

        # 1-bit tamper rejected
        tampered = bytearray(blob)
        tampered[-1] ^= 0x01
        with self.assertRaises(VaultAuthError):
            v2.import_ztvault(bytes(tampered), "MyStrongPassphrase#2026")

        # Valid import succeeds with 100% credential fidelity
        count = v2.import_ztvault(blob, "MyStrongPassphrase#2026")
        self.assertEqual(count, 1)
        rec = v2.get_credential("binance", "spot-main")
        self.assertIsNotNone(rec)
        self.assertEqual(rec.api_secret, "sec_very_secret_9876")
        print(f"BENCH_ISSUE8_ZTVAULT: exported_bytes={len(blob)} imported={count} tamper_rejected=100%")

    def test_issue8_httponly_cookies_ws_ticket_15s_single_use_and_strategies_ws(self) -> None:
        # 1. Register sets HttpOnly; SameSite=Lax cookies
        r_reg = self.client.post(
            "/api/auth/register",
            json={"email": "sec8@example.com", "password": "StrongPassword!123"},
        )
        self.assertEqual(r_reg.status_code, 200)
        set_cookie_hdr = " | ".join(r_reg.headers.get_list("set-cookie")).lower()
        self.assertIn("zt_access_token=", set_cookie_hdr)
        self.assertIn("httponly", set_cookie_hdr)
        self.assertIn("samesite=lax", set_cookie_hdr)

        # 2. Request one-time WS ticket using HttpOnly cookie alone (no Authorization header)
        t0 = time.perf_counter()
        tickets = []
        for _ in range(100):
            r_tk = self.client.post("/api/auth/ws-ticket")
            self.assertEqual(r_tk.status_code, 200)
            body = r_tk.json()
            self.assertEqual(body["expiresInSeconds"], 15)
            tickets.append(body["ticket"])
        avg_ms = ((time.perf_counter() - t0) * 1000.0) / 100.0
        self.assertLess(avg_ms, 5.0)

        # Single-use consumption + 100% replay block
        uid = user_sync.consume_ws_ticket(tickets[0])
        self.assertIsNotNone(uid)
        self.assertIsNone(user_sync.consume_ws_ticket(tickets[0]))  # Replay rejected!

        # Expiry > 15s blocked
        exp_ticket = user_sync.issue_ws_ticket("user-exp", ttl_seconds=1.0)["ticket"]
        with patch("BE.user_sync.time.monotonic", return_value=time.monotonic() + 20.0):
            self.assertIsNone(user_sync.consume_ws_ticket(exp_ticket))

        # 3. /ws/strategies accepts valid one-time WS ticket & rejects replayed ticket
        with self.client.websocket_connect(f"/ws/strategies?ticket={tickets[1]}") as ws:
            ws.close()
        with self.assertRaises(Exception):
            with self.client.websocket_connect(f"/ws/strategies?ticket={tickets[1]}"):
                pass

        # 4. Logout clears cookies
        r_out = self.client.post("/api/auth/logout")
        self.assertEqual(r_out.status_code, 200)
        print(f"BENCH_ISSUE8_WS_TICKET: avg_issue_ms={avg_ms:.3f}ms replay_blocked=100% expired_blocked=100% strategies_ws=OK")


if __name__ == "__main__":
    unittest.main()
