"""Unit tests for ZoneTrading SDK fallback engine, feature flags, local vault, and key preflight."""

from __future__ import annotations

import hashlib
import hmac
import io
import json
import os
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

from fastapi import HTTPException

from zonetrading_sdk.errors import (
    AuthExpiredError,
    InvalidQuantityError,
    OrderUnknownError,
    RateLimitedError,
    TradeModeMismatchError,
)
from zonetrading_sdk.fallback import (
    FLAG_BINANCE_ENABLED,
    FLAG_PORTFOLIO_ENABLED,
    FLAG_SDK_ENABLED,
    FLAG_VAULT_ENABLED,
    FLAG_VN_STOCK_ENABLED,
    FallbackGuard,
    clear_flag_overrides,
    feature_flags_snapshot,
    is_binance_enabled,
    is_portfolio_enabled,
    is_sdk_enabled,
    is_vault_enabled,
    is_vn_stock_enabled,
    override_flags,
    set_flag_override,
)
from zonetrading_sdk.vault import (
    CredentialRecord,
    LocalCredentialVault,
    VaultAuthError,
    VaultLockedError,
    WithdrawPermissionForbiddenError,
    mask_api_key,
    validate_key_permissions_payload,
    verify_binance_key_permissions,
)


class _FakeClock:
    def __init__(self, start: float = 1000.0) -> None:
        self.now = float(start)

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += float(seconds)


class TestFeatureFlagsAndFallbackGuard(unittest.TestCase):
    def setUp(self) -> None:
        clear_flag_overrides()

    def tearDown(self) -> None:
        clear_flag_overrides()

    def test_default_feature_flags(self) -> None:
        env_clean = {
            FLAG_SDK_ENABLED: "",
            FLAG_VAULT_ENABLED: "",
            FLAG_BINANCE_ENABLED: "",
            FLAG_VN_STOCK_ENABLED: "",
            FLAG_PORTFOLIO_ENABLED: "",
        }
        with patch.dict(os.environ, env_clean, clear=False):
            self.assertTrue(is_sdk_enabled())
            self.assertFalse(is_vault_enabled())
            self.assertFalse(is_binance_enabled())
            self.assertFalse(is_vn_stock_enabled())
            self.assertFalse(is_portfolio_enabled())
            snap = feature_flags_snapshot()
            self.assertTrue(snap[FLAG_SDK_ENABLED])
            self.assertFalse(snap[FLAG_VAULT_ENABLED])

    def test_sdk_kill_switch_env_values_route_to_legacy(self) -> None:
        guard = FallbackGuard("kill-switch-test")
        for raw_val in ("0", "false", "OFF", "off", "no"):
            with patch.dict(os.environ, {FLAG_SDK_ENABLED: raw_val}, clear=False):
                self.assertFalse(is_sdk_enabled())
                sdk_called = False

                def sdk_fn() -> str:
                    nonlocal sdk_called
                    sdk_called = True
                    return "sdk"

                result = guard.call(sdk_fn, lambda: "legacy")
                self.assertEqual(result, "legacy")
                self.assertFalse(sdk_called)

    def test_runtime_flag_overrides(self) -> None:
        set_flag_override("vault", True)
        self.assertTrue(is_vault_enabled())
        with override_flags(vault=False, binance=True):
            self.assertFalse(is_vault_enabled())
            self.assertTrue(is_binance_enabled())
        self.assertTrue(is_vault_enabled())
        clear_flag_overrides()
        with patch.dict(os.environ, {FLAG_VAULT_ENABLED: ""}, clear=False):
            self.assertFalse(is_vault_enabled())

    def test_circuit_breaker_trips_falls_back_and_recovers_after_cooldown(self) -> None:
        clock = _FakeClock(100.0)
        guard = FallbackGuard(
            "read-guard",
            failure_threshold=3,
            cooldown_seconds=60.0,
            clock=clock,
        )
        sdk_calls = 0
        legacy_calls = 0

        def failing_sdk() -> str:
            nonlocal sdk_calls
            sdk_calls += 1
            raise RuntimeError(f"boom-{sdk_calls}")

        def legacy_fn() -> str:
            nonlocal legacy_calls
            legacy_calls += 1
            return f"legacy-{legacy_calls}"

        # Failures 1, 2, 3 fall back safely and trip the circuit on #3.
        for i in range(1, 4):
            out = guard.call(failing_sdk, legacy_fn, safe_to_fallback=True)
            self.assertEqual(out, f"legacy-{i}")

        st = guard.status()
        self.assertTrue(st["circuitOpen"])
        self.assertEqual(st["consecutiveFailures"], 3)
        self.assertEqual(st["fallbackCount"], 3)
        self.assertEqual(st["cooldownRemainingSec"], 60.0)
        self.assertIn("RuntimeError: boom-3", st["lastError"])

        # While circuit is open, sdk_fn is NOT even invoked.
        out = guard.call(failing_sdk, legacy_fn, safe_to_fallback=True)
        self.assertEqual(out, "legacy-4")
        self.assertEqual(sdk_calls, 3)
        self.assertEqual(guard.status()["fallbackCount"], 4)

        # Advance time partially: still open.
        clock.advance(30.0)
        self.assertTrue(guard.status()["circuitOpen"])
        self.assertAlmostEqual(guard.status()["cooldownRemainingSec"], 30.0, places=2)

        # Advance past cooldown: half-open probe succeeds and closes circuit.
        clock.advance(31.0)
        out = guard.call(lambda: "sdk-recovered", legacy_fn, safe_to_fallback=True)
        self.assertEqual(out, "sdk-recovered")
        st_after = guard.status()
        self.assertFalse(st_after["circuitOpen"])
        self.assertEqual(st_after["consecutiveFailures"], 0)
        self.assertIsNone(st_after["lastError"])

    def test_manual_reset_closes_circuit(self) -> None:
        clock = _FakeClock(50.0)
        guard = FallbackGuard("reset-test", failure_threshold=2, cooldown_seconds=120.0, clock=clock)
        for _ in range(2):
            guard.call(lambda: (_ for _ in ()).throw(KeyError("missing")), lambda: "legacy", safe_to_fallback=True)
        self.assertTrue(guard.status()["circuitOpen"])
        guard.reset()
        self.assertFalse(guard.status()["circuitOpen"])
        self.assertEqual(guard.status()["consecutiveFailures"], 0)
        self.assertEqual(guard.call(lambda: "sdk-ok", lambda: "legacy"), "sdk-ok")

    def test_domain_errors_never_trigger_silent_fallback(self) -> None:
        """OrderUnknownError, InvalidQuantityError, etc. MUST re-raise (zero double-order risk)."""

        guard = FallbackGuard("order-guard", failure_threshold=2)
        legacy_called = False

        def legacy_fn() -> str:
            nonlocal legacy_called
            legacy_called = True
            return "legacy-order"

        domain_errors = [
            OrderUnknownError("timeout after dispatch"),
            InvalidQuantityError("lot step invalid"),
            TradeModeMismatchError("expected DEMO got REAL"),
            AuthExpiredError("session expired"),
            RateLimitedError("too many requests", retry_after=2.0),
            HTTPException(status_code=422, detail="bad request"),
        ]

        for err in domain_errors:
            with self.assertRaises(type(err)):
                guard.call(
                    lambda e=err: (_ for _ in ()).throw(e),
                    legacy_fn,
                    safe_to_fallback=True,
                    allow_post_dispatch_fallback=True,
                )

        self.assertFalse(legacy_called)
        st = guard.status()
        self.assertFalse(st["circuitOpen"])
        self.assertEqual(st["consecutiveFailures"], 0)
        self.assertEqual(st["fallbackCount"], 0)

    def test_post_dispatch_unexpected_error_does_not_fallback_inflight(self) -> None:
        """Default allow_post_dispatch_fallback=False re-raises in-flight crash, then opens circuit."""

        clock = _FakeClock(10.0)
        guard = FallbackGuard("dispatch-guard", failure_threshold=3, cooldown_seconds=60.0, clock=clock)
        legacy_calls = 0

        def legacy_fn() -> str:
            nonlocal legacy_calls
            legacy_calls += 1
            return "legacy-dispatch"

        for _ in range(3):
            with self.assertRaises(ZeroDivisionError):
                guard.call(lambda: 1 / 0, legacy_fn)

        # None of the 3 in-flight crashes called legacy_fn.
        self.assertEqual(legacy_calls, 0)
        self.assertTrue(guard.status()["circuitOpen"])

        # Subsequent call sees open circuit and routes cleanly to legacy before touching sdk_fn.
        self.assertEqual(guard.call(lambda: "should-not-run", legacy_fn), "legacy-dispatch")
        self.assertEqual(legacy_calls, 1)


class TestLocalCredentialVault(unittest.TestCase):
    def setUp(self) -> None:
        clear_flag_overrides()
        set_flag_override("vault", True)

    def tearDown(self) -> None:
        clear_flag_overrides()

    def test_encrypted_round_trip_non_dpapi_and_secret_not_plaintext_on_disk(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            vault_path = Path(tmpdir) / "vault.sqlite"
            vault = LocalCredentialVault(
                vault_path, use_dpapi=False, pbkdf2_iterations=10_000
            )
            record = CredentialRecord(
                provider_id="binance",
                account_id="main-demo",
                api_key="BN_API_KEY_1234567890",
                api_secret="SUPER_SECRET_VALUE_DO_NOT_LEAK",
                passphrase="TOP_SECRET_PASSPHRASE",
                trade_mode="DEMO",
                permissions=("read", "trade"),
                metadata={"label": "Primary Demo"},
            )
            vault.put_credential(record)

            # Verify repr never exposes secret or passphrase.
            rep = repr(record)
            self.assertNotIn("SUPER_SECRET_VALUE_DO_NOT_LEAK", rep)
            self.assertNotIn("TOP_SECRET_PASSPHRASE", rep)

            # Verify raw sqlite file on disk does not contain plaintext secrets.
            raw_bytes = vault_path.read_bytes()
            self.assertNotIn(b"SUPER_SECRET_VALUE_DO_NOT_LEAK", raw_bytes)
            self.assertNotIn(b"TOP_SECRET_PASSPHRASE", raw_bytes)
            self.assertNotIn(b"BN_API_KEY_1234567890", raw_bytes)

            # Re-open from disk and decrypt.
            reopened = LocalCredentialVault(
                vault_path, use_dpapi=False, pbkdf2_iterations=10_000
            )
            loaded = reopened.get_credential("binance", "main-demo")
            self.assertEqual(loaded, record)

            # Masked list_accounts() returns metadata only.
            accounts = reopened.list_accounts()
            self.assertEqual(len(accounts), 1)
            acct = accounts[0]
            self.assertEqual(acct["providerId"], "binance")
            self.assertEqual(acct["accountId"], "main-demo")
            self.assertEqual(acct["apiKeyPreview"], mask_api_key("BN_API_KEY_1234567890"))
            self.assertNotIn("api_secret", acct)
            self.assertNotIn("apiSecret", acct)
            self.assertNotIn("passphrase", acct)
            self.assertNotIn("SUPER_SECRET_VALUE_DO_NOT_LEAK", str(acct))

            # Delete works.
            self.assertTrue(reopened.delete_credential("binance", "main-demo"))
            self.assertIsNone(reopened.get_credential("binance", "main-demo"))

    @unittest.skipUnless(os.name == "nt", "Windows DPAPI test runs on Windows only")
    def test_encrypted_round_trip_windows_dpapi(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            vault_path = Path(tmpdir) / "vault_dpapi.sqlite"
            vault = LocalCredentialVault(
                vault_path, use_dpapi=True, pbkdf2_iterations=10_000
            )
            self.assertTrue(vault.dpapi_enabled)
            record = CredentialRecord(
                provider_id="binance",
                account_id="dpapi-acct",
                api_key="DPAPI_KEY_ABCDEF1234",
                api_secret="DPAPI_SECRET_XYZ987",
                trade_mode="DEMO",
            )
            vault.put_credential(record)
            vault.configure_pin("987654")
            vault.lock()

            reopened = LocalCredentialVault(
                vault_path, use_dpapi=True, pbkdf2_iterations=10_000
            )
            self.assertTrue(reopened.is_locked)
            reopened.unlock("987654")
            loaded = reopened.get_credential("binance", "dpapi-acct")
            self.assertEqual(loaded, record)

    def test_pin_lock_unlock_wrong_pin_and_zeroize(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            vault_path = Path(tmpdir) / "pin_vault.sqlite"
            vault = LocalCredentialVault(
                vault_path, use_dpapi=False, pbkdf2_iterations=10_000
            )
            vault.put_credential(
                provider_id="ssi",
                account_id="vn-001",
                api_key="SSI_KEY_99998888",
                api_secret="SSI_SECRET_ALPHA",
            )
            vault.configure_pin("246810")

            # PIN plaintext must never appear in sqlite file.
            self.assertNotIn(b"246810", vault_path.read_bytes())

            # Hold a reference to the internal key bytearray to verify in-place zeroization.
            key_buf_ref = vault._master_key
            self.assertIsNotNone(key_buf_ref)
            assert key_buf_ref is not None
            self.assertTrue(any(b != 0 for b in key_buf_ref))

            vault.lock()
            self.assertTrue(vault.is_locked)
            self.assertTrue(all(b == 0 for b in key_buf_ref))
            self.assertEqual(len(vault._decrypted_cache), 0)

            # Operations fail while locked.
            with self.assertRaises(VaultLockedError):
                vault.get_credential("ssi", "vn-001")
            with self.assertRaises(VaultLockedError):
                vault.list_accounts()

            # Wrong PIN rejected.
            with self.assertRaises(VaultAuthError):
                vault.unlock("000000")
            self.assertTrue(vault.is_locked)

            # Correct PIN unlocks and decrypts.
            vault.unlock("246810")
            self.assertFalse(vault.is_locked)
            rec = vault.get_credential("ssi", "vn-001")
            self.assertIsNotNone(rec)
            assert rec is not None
            self.assertEqual(rec.api_secret, "SSI_SECRET_ALPHA")

    def test_idle_auto_lock(self) -> None:
        clock = _FakeClock(500.0)
        with tempfile.TemporaryDirectory() as tmpdir:
            vault_path = Path(tmpdir) / "autolock.sqlite"
            vault = LocalCredentialVault(
                vault_path,
                use_dpapi=False,
                auto_lock_seconds=60.0,
                clock=clock,
                pbkdf2_iterations=10_000,
            )
            vault.configure_pin("135790")
            vault.put_credential(
                provider_id="binance",
                account_id="idle-acct",
                api_key="IDLE_KEY_11112222",
                api_secret="IDLE_SECRET",
            )
            key_ref = vault._master_key
            assert key_ref is not None

            # Activity within window keeps vault unlocked.
            clock.advance(45.0)
            self.assertIsNotNone(vault.get_credential("binance", "idle-acct"))

            # Idle beyond auto_lock_seconds triggers auto-lock and zeroizes key.
            clock.advance(61.0)
            with self.assertRaises(VaultLockedError):
                vault.get_credential("binance", "idle-acct")
            self.assertTrue(vault.is_locked)
            self.assertTrue(all(b == 0 for b in key_ref))

    def test_legacy_fallback_when_vault_flag_disabled(self) -> None:
        legacy_record = CredentialRecord(
            provider_id="mt5",
            account_id="legacy-1",
            api_key="LEGACY_KEY",
            api_secret="LEGACY_SECRET",
        )
        legacy_calls: list[tuple[str, str]] = []

        def legacy_reader(provider_id: str, account_id: str) -> CredentialRecord | None:
            legacy_calls.append((provider_id, account_id))
            return legacy_record

        with tempfile.TemporaryDirectory() as tmpdir:
            vault_path = Path(tmpdir) / "legacy_fb.sqlite"
            vault = LocalCredentialVault(
                vault_path,
                use_dpapi=False,
                legacy_reader=legacy_reader,
                pbkdf2_iterations=10_000,
            )
            vault.configure_pin("432100")
            vault.lock()

            # Vault flag OFF -> delegates cleanly to legacy_reader even while vault is locked.
            with override_flags(vault=False):
                rec = vault.get_credential("mt5", "legacy-1")
                self.assertEqual(rec, legacy_record)
                self.assertEqual(legacy_calls, [("mt5", "legacy-1")])

            # Vault flag ON -> uses encrypted vault (raises VaultLockedError because locked).
            with override_flags(vault=True):
                with self.assertRaises(VaultLockedError):
                    vault.get_credential("mt5", "legacy-1")


class TestBinanceKeyPreflight(unittest.TestCase):
    def test_hard_rejects_withdraw_enabled_key(self) -> None:
        captured: dict[str, object] = {}

        def fake_transport(url: str, headers: dict[str, str]) -> dict[str, object]:
            captured["url"] = url
            captured["headers"] = headers
            return {
                "ipRestrict": True,
                "enableReading": True,
                "enableSpotAndMarginTrading": True,
                "enableFutures": False,
                "enableWithdrawals": True,
            }

        with self.assertRaises(WithdrawPermissionForbiddenError) as ctx:
            verify_binance_key_permissions(
                "TEST_API_KEY",
                "TEST_API_SECRET",
                testnet=False,
                transport=fake_transport,
                timestamp_ms=1700000000000,
            )

        self.assertEqual(ctx.exception.status_code, 403)
        self.assertEqual(ctx.exception.code, "WITHDRAW_PERMISSION_FORBIDDEN")

        # Verify request URL, header, and HMAC-SHA256 signature.
        url = str(captured["url"])
        headers = captured["headers"]
        assert isinstance(headers, dict)
        self.assertEqual(headers["X-MBX-APIKEY"], "TEST_API_KEY")
        parsed = urlparse(url)
        self.assertEqual(parsed.netloc, "api.binance.com")
        self.assertEqual(parsed.path, "/sapi/v1/account/apiRestrictions")
        qs = parse_qs(parsed.query)
        expected_sig = hmac.new(
            b"TEST_API_SECRET",
            b"timestamp=1700000000000&recvWindow=5000",
            hashlib.sha256,
        ).hexdigest()
        self.assertEqual(qs["signature"][0], expected_sig)

    def test_accepts_read_only_key(self) -> None:
        def fake_transport(url: str, headers: dict[str, str]) -> dict[str, object]:
            self.assertIn("testnet.binance.vision", url)
            return {
                "ipRestrict": False,
                "enableReading": True,
                "enableSpotAndMarginTrading": False,
                "enableFutures": False,
                "enableWithdrawals": False,
            }

        report = verify_binance_key_permissions(
            "RO_KEY",
            "RO_SECRET",
            testnet=True,
            transport=fake_transport,
        )
        self.assertEqual(report.provider_id, "binance")
        self.assertTrue(report.can_read)
        self.assertFalse(report.can_trade)
        self.assertFalse(report.can_withdraw)
        self.assertFalse(report.ip_restricted)
        self.assertEqual(report.classification, "read_only")

    def test_accepts_trade_enabled_key_without_withdrawals(self) -> None:
        def fake_transport(url: str, headers: dict[str, str]) -> dict[str, object]:
            return {
                "ipRestrict": True,
                "enableReading": True,
                "enableSpotAndMarginTrading": False,
                "enableFutures": True,
                "enableWithdrawals": False,
            }

        report = verify_binance_key_permissions(
            "TR_KEY",
            "TR_SECRET",
            transport=fake_transport,
        )
        self.assertTrue(report.can_read)
        self.assertTrue(report.can_trade)
        self.assertFalse(report.can_withdraw)
        self.assertTrue(report.ip_restricted)
        self.assertEqual(report.classification, "trade_enabled")

    def test_auto_time_sync_on_minus_1021_and_retry_succeeds(self) -> None:
        calls: list[str] = []
        local_sec = 1700000000.0
        server_time_ms = 1700000007500  # +7500ms ahead of local clock

        def fake_transport(url: str, headers: dict[str, str]) -> dict[str, object]:
            calls.append(url)
            if url.endswith("/api/v3/time"):
                return {"serverTime": server_time_ms}
            if len(calls) == 1:
                err_body = json.dumps(
                    {
                        "code": -1021,
                        "msg": "Timestamp for this request is outside of the recvWindow.",
                    }
                ).encode("utf-8")
                raise urllib.error.HTTPError(
                    url,
                    400,
                    "Bad Request",
                    {},
                    io.BytesIO(err_body),
                )
            return {
                "ipRestrict": True,
                "enableReading": True,
                "enableSpotAndMarginTrading": True,
                "enableFutures": False,
                "enableWithdrawals": False,
            }

        report = verify_binance_key_permissions(
            "SYNC_KEY",
            "SYNC_SECRET",
            testnet=False,
            transport=fake_transport,
            clock=lambda: local_sec,
        )

        self.assertEqual(report.classification, "trade_enabled")
        self.assertTrue(report.can_read)
        self.assertTrue(report.can_trade)
        self.assertFalse(report.can_withdraw)

        # Sequence: 1st apiRestrictions (-1021) -> /api/v3/time -> 2nd apiRestrictions (synced)
        self.assertEqual(len(calls), 3)
        self.assertIn("/sapi/v1/account/apiRestrictions?", calls[0])
        self.assertEqual(calls[1], "https://api.binance.com/api/v3/time")
        self.assertIn("/sapi/v1/account/apiRestrictions?", calls[2])

        retry_qs = parse_qs(urlparse(calls[2]).query)
        self.assertEqual(retry_qs["timestamp"][0], str(server_time_ms))
        expected_retry_sig = hmac.new(
            b"SYNC_SECRET",
            f"timestamp={server_time_ms}&recvWindow=5000".encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        self.assertEqual(retry_qs["signature"][0], expected_retry_sig)

    def test_error_detail_for_minus_2015_and_secret_redaction(self) -> None:
        api_key = "LEAK_TEST_KEY_111"
        api_secret = "LEAK_TEST_SECRET_222"

        def fake_transport(url: str, headers: dict[str, str]) -> dict[str, object]:
            err_body = json.dumps(
                {
                    "code": -2015,
                    "msg": f"Invalid API-key, IP, or permissions for key={api_key} secret={api_secret}",
                }
            ).encode("utf-8")
            raise urllib.error.HTTPError(
                url,
                400,
                "Bad Request",
                {},
                io.BytesIO(err_body),
            )

        with self.assertRaises(AuthExpiredError) as ctx:
            verify_binance_key_permissions(
                api_key,
                api_secret,
                transport=fake_transport,
            )

        err_msg = str(ctx.exception)
        self.assertIn("-2015", err_msg)
        self.assertNotIn(api_key, err_msg)
        self.assertNotIn(api_secret, err_msg)
        self.assertIn("[REDACTED]", err_msg)

    def test_generic_validate_key_permissions_payload(self) -> None:
        with self.assertRaises(WithdrawPermissionForbiddenError):
            validate_key_permissions_payload("vn-stock", {"canRead": True, "canWithdraw": True})

        ok = validate_key_permissions_payload(
            "vn-stock",
            {"canRead": True, "canTrade": True, "canWithdraw": False, "ipRestricted": True},
        )
        self.assertEqual(ok.classification, "trade_enabled")
        self.assertFalse(ok.can_withdraw)


if __name__ == "__main__":
    unittest.main()
