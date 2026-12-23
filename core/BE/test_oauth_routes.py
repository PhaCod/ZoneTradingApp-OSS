"""Integration tests for BE.oauth_routes (OpenRouter PKCE & Multi-Broker OAuth)."""

from __future__ import annotations

import base64
import hashlib
import os
from pathlib import Path
import tempfile
import unittest
from typing import Any
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE import (
    access_control,
    agent_chat_routes,
    agent_routes,
    connections_routes,
    oauth_routes,
    runtime_config,
    user_access,
)
from BE.llm import configured_llm
from BE.user_sync import router as auth_router
from zonetrading_sdk.vault.local_vault import LocalCredentialVault

PASSWORD = "correct-horse-99"
FAKE_OPENROUTER_KEY = "sk-or-v1-supersecretkeyvalue9988776655"
FAKE_BINANCE_ACCESS = "bn_oauth_access_token_live_9876543210"
FAKE_BINANCE_REFRESH = "bn_oauth_refresh_secret_1122334455"

OAUTH_ENV_VARS = (
    "ZONETRADING_OAUTH_BINANCE_CLIENT_ID",
    "ZONETRADING_OAUTH_BINANCE_CLIENT_SECRET",
    "ZONETRADING_OAUTH_BINANCE_AUTH_URL",
    "ZONETRADING_OAUTH_BINANCE_TOKEN_URL",
    "ZONETRADING_OAUTH_VN_DNSE_CLIENT_ID",
    "ZONETRADING_OAUTH_VN_DNSE_CLIENT_SECRET",
    "ZONETRADING_OAUTH_VN_DNSE_AUTH_URL",
    "ZONETRADING_OAUTH_VN_DNSE_TOKEN_URL",
    "ZONETRADING_OAUTH_CALLBACK_URL",
)


def _s256_challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


class OAuthRoutesTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)

        clean_env: dict[str, str] = {
            "OPENCHARTS_USERS_DB": os.path.join(self.tmpdir.name, "users.sqlite3"),
            "ZONETRADING_DATA_DIR": self.tmpdir.name,
        }
        for key in OAUTH_ENV_VARS:
            clean_env[key] = ""

        self.env_patch = patch.dict(os.environ, clean_env)
        self.env_patch.start()
        self.addCleanup(self.env_patch.stop)

        runtime_config.reset_access_policy_cache()
        user_access.invalidate_cache()
        connections_routes.clear_vault_cache()
        oauth_routes.clear_oauth_state_store()
        self.addCleanup(runtime_config.reset_access_policy_cache)
        self.addCleanup(connections_routes.clear_vault_cache)
        self.addCleanup(oauth_routes.clear_oauth_state_store)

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
        self.app.include_router(agent_chat_routes.router)
        self.app.include_router(connections_routes.router)
        self.app.include_router(oauth_routes.router)
        access_control.install_access_control(self.app)

        self.app.dependency_overrides[connections_routes.get_vault_factory] = (
            lambda: _test_vault_factory
        )

        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)

        user_a = user_access.create_user(
            "oauth_alice@example.com",
            PASSWORD,
            display_name="Alice",
            trade_instances=("default",),
        )
        self.user_a_id = user_a.user_id
        login_a = self.client.post(
            "/api/auth/login",
            json={"email": "oauth_alice@example.com", "password": PASSWORD},
        )
        self.assertEqual(login_a.status_code, 200, login_a.text)
        self.alice_headers = {"Authorization": f"Bearer {login_a.json()['accessToken']}"}

        user_b = user_access.create_user(
            "oauth_bob@example.com",
            PASSWORD,
            display_name="Bob",
            trade_instances=("default",),
        )
        self.user_b_id = user_b.user_id
        login_b = self.client.post(
            "/api/auth/login",
            json={"email": "oauth_bob@example.com", "password": PASSWORD},
        )
        self.assertEqual(login_b.status_code, 200, login_b.text)
        self.bob_headers = {"Authorization": f"Bearer {login_b.json()['accessToken']}"}

        tok_res = self.client.post(
            "/api/agent/tokens",
            headers=self.alice_headers,
            json={
                "name": "OAuth Denied Agent",
                "scopes": ["read:portfolio", "read:market"],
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
            ("GET", "/api/oauth/providers", None),
            ("GET", "/api/oauth/openrouter/status", None),
            ("GET", "/api/oauth/binance/status", None),
            ("POST", "/api/oauth/openrouter/disconnect", None),
            ("DELETE", "/api/oauth/openrouter", None),
            ("POST", "/api/oauth/binance/disconnect", None),
            ("DELETE", "/api/oauth/binance", None),
            ("POST", "/api/oauth/openrouter/start", {}),
            ("POST", "/api/oauth/openrouter/exchange", {"code": "c", "state": "s"}),
            ("POST", "/api/oauth/binance/start", {}),
            ("POST", "/api/oauth/binance/callback", {"code": "c", "state": "s"}),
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
                detail = res.json().get("detail", {})
                self.assertEqual(detail.get("code"), "human_session_required")

    # ------------------------------------------------------------------
    # 2. Provider discovery
    # ------------------------------------------------------------------

    def test_providers_endpoint_reflects_env_configuration(self) -> None:
        res = self.client.get("/api/oauth/providers", headers=self.alice_headers)
        self.assertEqual(res.status_code, 200, res.text)
        data = res.json()

        by_id = {p["id"]: p for p in data["providers"]}
        self.assertTrue(by_id["openrouter"]["configured"])
        self.assertTrue(by_id["openrouter"]["oauthSupported"])
        self.assertEqual(by_id["openrouter"]["kind"], "llm")
        self.assertEqual(
            by_id["openrouter"]["keyPortalUrl"], "https://openrouter.ai/keys"
        )

        self.assertFalse(by_id["binance"]["configured"])
        self.assertTrue(by_id["binance"]["keyPortalUrl"].startswith("https://"))
        self.assertFalse(by_id["vn-dnse"]["configured"])
        self.assertTrue(by_id["vn-dnse"]["keyPortalUrl"].startswith("https://"))

        portals = data["llmKeyPortals"]
        for key in ("openai", "anthropic", "gemini", "groq", "openrouter"):
            self.assertIn(key, portals)
            self.assertTrue(portals[key].startswith("https://"))

        with patch.dict(
            os.environ,
            {
                "ZONETRADING_OAUTH_BINANCE_CLIENT_ID": "bn-client-123",
                "ZONETRADING_OAUTH_VN_DNSE_CLIENT_ID": "dnse-client-456",
            },
        ):
            res2 = self.client.get("/api/oauth/providers", headers=self.alice_headers)
            self.assertEqual(res2.status_code, 200, res2.text)
            by_id2 = {p["id"]: p for p in res2.json()["providers"]}
            self.assertTrue(by_id2["binance"]["configured"])
            self.assertTrue(by_id2["vn-dnse"]["configured"])

    # ------------------------------------------------------------------
    # 3. OpenRouter PKCE round-trip, replay, cross-user & expiry checks
    # ------------------------------------------------------------------

    def test_openrouter_pkce_full_roundtrip_and_security(self) -> None:
        captured: list[dict[str, Any]] = []

        def fake_transport(
            url: str,
            payload: dict[str, Any],
            headers: dict[str, str],
            timeout: float,
        ) -> dict[str, Any]:
            captured.append(
                {"url": url, "payload": dict(payload), "headers": dict(headers)}
            )
            return {"key": FAKE_OPENROUTER_KEY}

        self.app.dependency_overrides[oauth_routes.get_oauth_transport] = (
            lambda: fake_transport
        )

        # Start flow
        start_res = self.client.post(
            "/api/oauth/openrouter/start",
            headers=self.alice_headers,
            json={
                "callbackUrl": "http://localhost:5173/oauth/callback",
                "returnTo": "/chart?symbol=BTCUSDT",
            },
        )
        self.assertEqual(start_res.status_code, 200, start_res.text)
        start_data = start_res.json()
        self.assertEqual(start_data["provider"], "openrouter")
        self.assertEqual(start_data["expiresInSeconds"], 600)
        self.assertNotIn("code_verifier", start_res.text)
        self.assertNotIn("codeVerifier", start_res.text)

        state = start_data["state"]
        auth_parts = urlsplit(start_data["authorizeUrl"])
        self.assertEqual(auth_parts.scheme, "https")
        self.assertEqual(auth_parts.netloc, "openrouter.ai")
        self.assertEqual(auth_parts.path, "/auth")
        auth_qs = parse_qs(auth_parts.query)
        self.assertEqual(auth_qs["code_challenge_method"], ["S256"])
        code_challenge = auth_qs["code_challenge"][0]

        # Callback URL embedded in authorizeUrl must include state
        cb_url = auth_qs["callback_url"][0]
        cb_qs = parse_qs(urlsplit(cb_url).query)
        self.assertEqual(cb_qs["state"], [state])

        # Cross-user exchange attempt (Bob using Alice's state) MUST be rejected with 400
        cross_res = self.client.post(
            "/api/oauth/openrouter/exchange",
            headers=self.bob_headers,
            json={"code": "or_code_xyz", "state": state},
        )
        self.assertEqual(cross_res.status_code, 400, cross_res.text)
        self.assertEqual(cross_res.json()["detail"]["code"], "oauth_state_invalid")
        self.assertEqual(len(captured), 0)

        # Legitimate exchange by Alice
        ex_res = self.client.post(
            "/api/oauth/openrouter/exchange",
            headers=self.alice_headers,
            json={
                "code": "or_code_xyz",
                "state": state,
                "model": "anthropic/claude-3.5-sonnet",
            },
        )
        self.assertEqual(ex_res.status_code, 200, ex_res.text)
        self.assertNotIn(FAKE_OPENROUTER_KEY, ex_res.text)

        ex_data = ex_res.json()
        self.assertTrue(ex_data["ok"])
        self.assertEqual(ex_data["provider"], "openrouter")
        self.assertEqual(ex_data["returnTo"], "/chart?symbol=BTCUSDT")
        llm_cfg = ex_data["llmConfig"]
        self.assertEqual(llm_cfg["provider"], "openrouter")
        self.assertEqual(llm_cfg["model"], "anthropic/claude-3.5-sonnet")
        self.assertTrue(llm_cfg["hasApiKey"])
        self.assertTrue(llm_cfg["apiKeyPreview"].startswith("sk-"))
        self.assertTrue(llm_cfg["apiKeyPreview"].endswith("6655"))

        # Verify exact PKCE S256 match in mocked transport request
        self.assertEqual(len(captured), 1)
        req = captured[0]
        self.assertEqual(req["url"], "https://openrouter.ai/api/v1/auth/keys")
        self.assertEqual(req["payload"]["code"], "or_code_xyz")
        self.assertEqual(req["payload"]["code_challenge_method"], "S256")
        verifier = req["payload"]["code_verifier"]
        self.assertEqual(_s256_challenge(verifier), code_challenge)
        self.assertNotIn(verifier, ex_res.text)

        # Verify saved in configured_llm and visible via /api/chat/llm-config
        saved = configured_llm.get_user_llm_config_public(str(self.user_a_id))
        self.assertIsNotNone(saved)
        assert saved is not None
        self.assertEqual(saved["provider"], "openrouter")
        self.assertTrue(saved["hasApiKey"])

        chat_cfg_res = self.client.get(
            "/api/chat/llm-config", headers=self.alice_headers
        )
        self.assertEqual(chat_cfg_res.status_code, 200, chat_cfg_res.text)
        self.assertTrue(chat_cfg_res.json()["configured"])
        self.assertEqual(chat_cfg_res.json()["provider"], "openrouter")
        self.assertNotIn(FAKE_OPENROUTER_KEY, chat_cfg_res.text)

        # Replay of the exact same state MUST be rejected with 400
        replay_res = self.client.post(
            "/api/oauth/openrouter/exchange",
            headers=self.alice_headers,
            json={"code": "or_code_xyz", "state": state},
        )
        self.assertEqual(replay_res.status_code, 400, replay_res.text)
        self.assertEqual(replay_res.json()["detail"]["code"], "oauth_state_invalid")

    def test_openrouter_expired_state_rejected(self) -> None:
        now_box = [1_700_000_000.0]
        with patch.object(
            oauth_routes,
            "_state_store",
            oauth_routes._OAuthStateStore(ttl_seconds=600, clock=lambda: now_box[0]),
        ):
            start_res = self.client.post(
                "/api/oauth/openrouter/start",
                headers=self.alice_headers,
                json={"returnTo": "https://evil.example/phish"},
            )
            self.assertEqual(start_res.status_code, 200, start_res.text)
            state = start_res.json()["state"]

            # Advance clock past TTL
            now_box[0] += 601.0
            ex_res = self.client.post(
                "/api/oauth/openrouter/exchange",
                headers=self.alice_headers,
                json={"code": "late_code", "state": state},
            )
            self.assertEqual(ex_res.status_code, 400, ex_res.text)
            self.assertEqual(ex_res.json()["detail"]["code"], "oauth_state_expired")

    # ------------------------------------------------------------------
    # 4. Partner broker OAuth (Binance) unconfigured & configured flows
    # ------------------------------------------------------------------

    def test_binance_unconfigured_returns_400_with_portal_url(self) -> None:
        res = self.client.post(
            "/api/oauth/binance/start",
            headers=self.alice_headers,
            json={"callbackUrl": "http://localhost:5173/oauth/callback"},
        )
        self.assertEqual(res.status_code, 400, res.text)
        detail = res.json()["detail"]
        self.assertEqual(detail["code"], "oauth_provider_not_configured")
        self.assertEqual(
            detail["keyPortalUrl"],
            "https://www.binance.com/en/my/settings/api-management",
        )

    def test_binance_configured_flow_stores_encrypted_credential_in_vault(self) -> None:
        captured: list[dict[str, Any]] = []

        def fake_broker_transport(
            url: str,
            payload: dict[str, Any],
            headers: dict[str, str],
            timeout: float,
        ) -> dict[str, Any]:
            captured.append({"url": url, "payload": dict(payload)})
            return {
                "access_token": FAKE_BINANCE_ACCESS,
                "refresh_token": FAKE_BINANCE_REFRESH,
                "scope": "spot:read,spot:trade",
                "uid": "bn-uid-42",
            }

        self.app.dependency_overrides[oauth_routes.get_oauth_transport] = (
            lambda: fake_broker_transport
        )

        with patch.dict(
            os.environ,
            {
                "ZONETRADING_OAUTH_BINANCE_CLIENT_ID": "bn-client-id-99",
                "ZONETRADING_OAUTH_BINANCE_CLIENT_SECRET": "bn-client-secret-top",
            },
        ):
            start_res = self.client.post(
                "/api/oauth/binance/start",
                headers=self.alice_headers,
                json={
                    "callbackUrl": "http://localhost:5173/oauth/callback",
                    "returnTo": "/connections",
                },
            )
            self.assertEqual(start_res.status_code, 200, start_res.text)
            start_data = start_res.json()
            self.assertEqual(start_data["provider"], "binance")
            self.assertEqual(start_data["expiresInSeconds"], 600)

            auth_qs = parse_qs(urlsplit(start_data["authorizeUrl"]).query)
            self.assertEqual(auth_qs["client_id"], ["bn-client-id-99"])
            self.assertEqual(auth_qs["code_challenge_method"], ["S256"])
            challenge = auth_qs["code_challenge"][0]
            state = start_data["state"]

            # Execute callback
            cb_res = self.client.post(
                "/api/oauth/binance/callback",
                headers=self.alice_headers,
                json={
                    "code": "bn_auth_code_1",
                    "state": state,
                    "accountId": "binance-main",
                    "tradeMode": "DEMO",
                },
            )
            self.assertEqual(cb_res.status_code, 200, cb_res.text)
            # Zero secret leakage in HTTP response
            self.assertNotIn(FAKE_BINANCE_ACCESS, cb_res.text)
            self.assertNotIn(FAKE_BINANCE_REFRESH, cb_res.text)
            self.assertNotIn("bn-client-secret-top", cb_res.text)

            cb_data = cb_res.json()
            self.assertTrue(cb_data["ok"])
            self.assertEqual(cb_data["provider"], "binance")
            self.assertEqual(cb_data["accountId"], "binance-main")
            self.assertEqual(cb_data["returnTo"], "/connections")
            self.assertTrue(cb_data["apiKeyPreview"].startswith("bn_o"))
            self.assertTrue(cb_data["apiKeyPreview"].endswith("3210"))

            # Verify PKCE verifier matched challenge
            self.assertEqual(len(captured), 1)
            verifier = captured[0]["payload"]["code_verifier"]
            self.assertEqual(_s256_challenge(verifier), challenge)
            self.assertNotIn(verifier, cb_res.text)

            # Verify stored encrypted inside LocalCredentialVault for Alice
            vault = self.vaults[f"user:{self.user_a_id}"]
            record = vault.get_credential("binance", "binance-main")
            self.assertIsNotNone(record)
            assert record is not None
            self.assertEqual(record.api_key, FAKE_BINANCE_ACCESS)
            self.assertEqual(record.api_secret, FAKE_BINANCE_REFRESH)
            self.assertEqual(record.trade_mode, "DEMO")
            self.assertEqual(record.metadata.get("authType"), "oauth2")

            # Verify raw SQLite file does NOT contain plaintext tokens
            vault_file = Path(self.tmpdir.name) / f"vault_user_{self.user_a_id}.sqlite3"
            raw_db = vault_file.read_bytes()
            self.assertNotIn(FAKE_BINANCE_ACCESS.encode("utf-8"), raw_db)
            self.assertNotIn(FAKE_BINANCE_REFRESH.encode("utf-8"), raw_db)

    def test_unsupported_provider_returns_404(self) -> None:
        for method, path, body in (
            ("POST", "/api/oauth/unknown-broker/start", {}),
            ("GET", "/api/oauth/unknown-broker/status", None),
            ("POST", "/api/oauth/unknown-broker/disconnect", None),
            ("DELETE", "/api/oauth/unknown-broker", None),
        ):
            with self.subTest(method=method, path=path):
                res = self.client.request(
                    method, path, headers=self.alice_headers, json=body
                )
                self.assertEqual(res.status_code, 404, res.text)
                self.assertEqual(
                    res.json()["detail"]["code"], "oauth_provider_unsupported"
                )

    # ------------------------------------------------------------------
    # 5. Status, Disconnect, Delete & Vault Persistence
    # ------------------------------------------------------------------

    def test_openrouter_status_vault_persistence_and_disconnect(self) -> None:
        def fake_transport(
            url: str,
            payload: dict[str, Any],
            headers: dict[str, str],
            timeout: float,
        ) -> dict[str, Any]:
            return {"key": FAKE_OPENROUTER_KEY}

        self.app.dependency_overrides[oauth_routes.get_oauth_transport] = (
            lambda: fake_transport
        )

        # Initially disconnected
        st0 = self.client.get(
            "/api/oauth/openrouter/status", headers=self.alice_headers
        )
        self.assertEqual(st0.status_code, 200, st0.text)
        self.assertEqual(
            st0.json(),
            {
                "provider": "openrouter",
                "connected": False,
                "configured": True,
                "apiKeyPreview": None,
                "storage": "none",
                "updatedAt": None,
            },
        )

        # Complete PKCE exchange (vault is unlocked by default)
        start_res = self.client.post(
            "/api/oauth/openrouter/start",
            headers=self.alice_headers,
            json={"callbackUrl": "http://localhost:5173/oauth/callback"},
        )
        self.assertEqual(start_res.status_code, 200, start_res.text)
        state = start_res.json()["state"]

        ex_res = self.client.post(
            "/api/oauth/openrouter/exchange",
            headers=self.alice_headers,
            json={"code": "or_code_vault", "state": state},
        )
        self.assertEqual(ex_res.status_code, 200, ex_res.text)
        self.assertNotIn(FAKE_OPENROUTER_KEY, ex_res.text)

        # Vault must contain encrypted credential under oauth-openrouter / owner_id
        vault = self.vaults[f"user:{self.user_a_id}"]
        rec = vault.get_credential("oauth-openrouter", str(self.user_a_id))
        self.assertIsNotNone(rec)
        assert rec is not None
        self.assertEqual(rec.api_key, FAKE_OPENROUTER_KEY)

        vault_file = Path(self.tmpdir.name) / f"vault_user_{self.user_a_id}.sqlite3"
        self.assertNotIn(FAKE_OPENROUTER_KEY.encode("utf-8"), vault_file.read_bytes())

        # Status reports vault storage and masked preview (never plaintext)
        st1 = self.client.get(
            "/api/oauth/openrouter/status", headers=self.alice_headers
        )
        self.assertEqual(st1.status_code, 200, st1.text)
        self.assertNotIn(FAKE_OPENROUTER_KEY, st1.text)
        st1_data = st1.json()
        self.assertEqual(st1_data["provider"], "openrouter")
        self.assertTrue(st1_data["connected"])
        self.assertTrue(st1_data["configured"])
        self.assertEqual(st1_data["storage"], "vault")
        self.assertTrue(st1_data["apiKeyPreview"].startswith("sk-o"))
        self.assertTrue(st1_data["apiKeyPreview"].endswith("6655"))
        self.assertIsNotNone(st1_data["updatedAt"])

        # Disconnect via POST /disconnect clears both vault and configured_llm
        disc_res = self.client.post(
            "/api/oauth/openrouter/disconnect", headers=self.alice_headers
        )
        self.assertEqual(disc_res.status_code, 200, disc_res.text)
        self.assertEqual(
            disc_res.json(), {"provider": "openrouter", "disconnected": True}
        )
        self.assertIsNone(vault.get_credential("oauth-openrouter", str(self.user_a_id)))
        self.assertIsNone(configured_llm.get_user_llm_config_public(str(self.user_a_id)))

        st2 = self.client.get(
            "/api/oauth/openrouter/status", headers=self.alice_headers
        )
        self.assertEqual(st2.status_code, 200, st2.text)
        self.assertFalse(st2.json()["connected"])
        self.assertEqual(st2.json()["storage"], "none")

    def test_openrouter_exchange_succeeds_when_vault_locked_and_delete_alias_works(self) -> None:
        def fake_transport(
            url: str,
            payload: dict[str, Any],
            headers: dict[str, str],
            timeout: float,
        ) -> dict[str, Any]:
            return {"key": FAKE_OPENROUTER_KEY}

        self.app.dependency_overrides[oauth_routes.get_oauth_transport] = (
            lambda: fake_transport
        )

        # Pre-create and lock Alice's vault
        vault_factory = self.app.dependency_overrides[
            connections_routes.get_vault_factory
        ]()
        vault = vault_factory(f"user:{self.user_a_id}")
        vault.configure_pin("1234")
        vault.lock()
        self.assertTrue(vault.is_locked)

        # Exchange must still succeed via configured_llm without breaking
        start_res = self.client.post(
            "/api/oauth/openrouter/start",
            headers=self.alice_headers,
            json={"callbackUrl": "http://localhost:5173/oauth/callback"},
        )
        state = start_res.json()["state"]
        ex_res = self.client.post(
            "/api/oauth/openrouter/exchange",
            headers=self.alice_headers,
            json={"code": "or_code_locked", "state": state},
        )
        self.assertEqual(ex_res.status_code, 200, ex_res.text)
        self.assertNotIn(FAKE_OPENROUTER_KEY, ex_res.text)

        # Status falls back to llm_config when vault is locked
        st = self.client.get(
            "/api/oauth/openrouter/status", headers=self.alice_headers
        )
        self.assertEqual(st.status_code, 200, st.text)
        self.assertNotIn(FAKE_OPENROUTER_KEY, st.text)
        st_data = st.json()
        self.assertTrue(st_data["connected"])
        self.assertEqual(st_data["storage"], "llm_config")
        self.assertTrue(st_data["apiKeyPreview"].startswith("sk-"))

        # DELETE /api/oauth/openrouter alias clears configured_llm
        del_res = self.client.delete(
            "/api/oauth/openrouter", headers=self.alice_headers
        )
        self.assertEqual(del_res.status_code, 200, del_res.text)
        self.assertEqual(
            del_res.json(), {"provider": "openrouter", "disconnected": True}
        )
        st_after = self.client.get(
            "/api/oauth/openrouter/status", headers=self.alice_headers
        )
        self.assertFalse(st_after.json()["connected"])
        self.assertEqual(st_after.json()["storage"], "none")

    def test_broker_status_and_disconnect_flow(self) -> None:
        def fake_broker_transport(
            url: str,
            payload: dict[str, Any],
            headers: dict[str, str],
            timeout: float,
        ) -> dict[str, Any]:
            return {
                "access_token": FAKE_BINANCE_ACCESS,
                "refresh_token": FAKE_BINANCE_REFRESH,
                "uid": "bn-uid-77",
            }

        self.app.dependency_overrides[oauth_routes.get_oauth_transport] = (
            lambda: fake_broker_transport
        )

        # Unconfigured & disconnected
        st0 = self.client.get("/api/oauth/binance/status", headers=self.alice_headers)
        self.assertEqual(st0.status_code, 200, st0.text)
        self.assertFalse(st0.json()["connected"])
        self.assertFalse(st0.json()["configured"])
        self.assertEqual(st0.json()["storage"], "none")

        with patch.dict(
            os.environ,
            {"ZONETRADING_OAUTH_BINANCE_CLIENT_ID": "bn-client-id-77"},
        ):
            start_res = self.client.post(
                "/api/oauth/binance/start",
                headers=self.alice_headers,
                json={"callbackUrl": "http://localhost:5173/oauth/callback"},
            )
            state = start_res.json()["state"]
            cb_res = self.client.post(
                "/api/oauth/binance/callback",
                headers=self.alice_headers,
                json={"code": "bn_code_77", "state": state, "accountId": "bn-77"},
            )
            self.assertEqual(cb_res.status_code, 200, cb_res.text)

            st1 = self.client.get(
                "/api/oauth/binance/status", headers=self.alice_headers
            )
            self.assertEqual(st1.status_code, 200, st1.text)
            self.assertNotIn(FAKE_BINANCE_ACCESS, st1.text)
            self.assertNotIn(FAKE_BINANCE_REFRESH, st1.text)
            st1_data = st1.json()
            self.assertTrue(st1_data["connected"])
            self.assertTrue(st1_data["configured"])
            self.assertEqual(st1_data["storage"], "vault")
            self.assertTrue(st1_data["apiKeyPreview"].endswith("3210"))
            self.assertIsNotNone(st1_data["updatedAt"])

            # Disconnect via DELETE /api/oauth/binance
            del_res = self.client.delete(
                "/api/oauth/binance", headers=self.alice_headers
            )
            self.assertEqual(del_res.status_code, 200, del_res.text)
            self.assertEqual(
                del_res.json(), {"provider": "binance", "disconnected": True}
            )

            st2 = self.client.get(
                "/api/oauth/binance/status", headers=self.alice_headers
            )
            self.assertFalse(st2.json()["connected"])
            self.assertEqual(st2.json()["storage"], "none")


if __name__ == "__main__":
    unittest.main()
