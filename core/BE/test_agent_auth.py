"""Unit and middleware tests for BE.agent_auth and access_control PAT hooks."""

from __future__ import annotations

import os
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from fastapi import FastAPI, Header, WebSocket
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from BE import access_control, agent_auth, runtime_config, user_access
from BE.user_sync import router as auth_router
from BE.workspace_storage import connection

PASSWORD = "correct-horse-1"


def _build_test_app() -> FastAPI:
    app = FastAPI()
    app.include_router(auth_router)
    access_control.install_access_control(app)

    @app.get("/api/market/ping")
    def market_ping(authorization: str | None = Header(default=None)):
        principal = access_control.principal_for(authorization, allow_invalid=True)
        return {
            "authenticated": principal.authenticated,
            "isAgent": principal.is_agent,
            "userId": principal.user_id,
        }

    @app.get("/api/agent/test-protected")
    def agent_protected(authorization: str | None = Header(default=None)):
        principal = access_control.principal_for(authorization)
        agent_auth.require_agent_scope(principal, "read:portfolio")
        return {"ok": True, "userId": principal.user_id}

    @app.post("/api/agent/test-human-only")
    def human_only(authorization: str | None = Header(default=None)):
        principal = agent_auth.require_human_principal(authorization)
        return {"ok": True, "userId": principal.user_id}

    @app.websocket("/ws/market")
    async def ws_market(socket: WebSocket):
        await socket.accept()
        try:
            while True:
                await socket.send_json(await socket.receive_json())
        except WebSocketDisconnect:
            pass

    @app.websocket("/ws/mt5/account")
    async def ws_account(socket: WebSocket):
        await socket.accept()
        try:
            await socket.send_json({"connected": True})
            while True:
                await socket.receive_text()
        except WebSocketDisconnect:
            pass

    return app


class AgentAuthTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.set_env()
        self.client = TestClient(_build_test_app())
        self.addCleanup(self.client.close)

    def set_env(self, **values: str) -> None:
        env = {
            "OPENCHARTS_USERS_DB": os.path.join(self.directory.name, "users.sqlite3"),
            **values,
        }
        patcher = patch.dict(os.environ, env)
        patcher.start()
        self.addCleanup(patcher.stop)
        runtime_config.reset_access_policy_cache()
        user_access.invalidate_cache()
        self.addCleanup(runtime_config.reset_access_policy_cache)

    def _create_user(self, email: str = "trader@example.test", **kwargs):
        return user_access.create_user(email, PASSWORD, **kwargs)

    def _login_jwt(self, email: str = "trader@example.test") -> str:
        resp = self.client.post(
            "/api/auth/login", json={"email": email, "password": PASSWORD}
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()["accessToken"]

    def test_create_list_authenticate_and_hash_only_storage(self) -> None:
        user = self._create_user()
        created = agent_auth.create_token(
            user.user_id,
            "Codex CLI",
            list(agent_auth.AGENT_SCOPES),
            expires_in_days=30,
        )
        plaintext = created["token"]
        record = created["record"]
        self.assertTrue(plaintext.startswith(f"zt_pat_{record['id']}_"))
        self.assertEqual(len(record["id"]), 12)
        self.assertEqual(record["prefix"], f"zt_pat_{record['id']}")
        self.assertEqual(record["scopes"], list(agent_auth.AGENT_SCOPES))
        self.assertIsNone(record["lastUsedAt"])
        self.assertIsNone(record["revokedAt"])

        # Secret must NOT be stored in plaintext in SQLite.
        _, _, secret_part = plaintext[len("zt_pat_") :].partition("_")
        with connection() as db:
            row = db.execute(
                "SELECT secret_hash FROM agent_tokens WHERE id=?", (record["id"],)
            ).fetchone()
        self.assertNotEqual(row["secret_hash"], secret_part)
        self.assertNotIn(secret_part, row["secret_hash"])

        # list_tokens returns metadata only (never secret or hash).
        listed = agent_auth.list_tokens(user.user_id)
        self.assertEqual(len(listed), 1)
        self.assertNotIn("secret_hash", listed[0])
        self.assertNotIn("token", listed[0])

        # Authentication succeeds and updates last_used_at.
        authed = agent_auth.authenticate_agent_token(f"Bearer {plaintext}")
        self.assertEqual(authed.owner_id, user.user_id)
        self.assertEqual(authed.token_id, record["id"])
        self.assertIsNotNone(authed.last_used_at)
        self.assertEqual(authed.scopes, agent_auth.AGENT_SCOPE_SET)

        # Tampered secret fails with 401 agent_token_invalid.
        with self.assertRaises(agent_auth.HTTPException) as ctx:
            agent_auth.authenticate_agent_token(f"Bearer {plaintext}tampered")
        self.assertEqual(ctx.exception.status_code, 401)
        self.assertEqual(ctx.exception.detail["code"], "agent_token_invalid")

    def test_invalid_scopes_and_expiry_bounds(self) -> None:
        user = self._create_user()
        for bad_scopes in ([], ["unknown:scope"], ["read:market", "admin:all"]):
            with self.assertRaises(agent_auth.HTTPException) as ctx:
                agent_auth.create_token(user.user_id, "Bad", bad_scopes, 10)
            self.assertEqual(ctx.exception.status_code, 422)
            self.assertEqual(ctx.exception.detail["code"], "invalid_scope")

        for bad_days in (0, -1, 91, True):
            with self.assertRaises(agent_auth.HTTPException) as ctx:
                agent_auth.create_token(user.user_id, "Bad", ["read:market"], bad_days)
            self.assertEqual(ctx.exception.status_code, 422)

    def test_expired_and_revoked_tokens_rejected_even_with_guest_access(self) -> None:
        user = self._create_user()
        created = agent_auth.create_token(
            user.user_id, "Market Bot", ["read:market"], expires_in_days=10
        )
        token = created["token"]
        token_id = created["record"]["id"]
        headers = {"Authorization": f"Bearer {token}"}

        # Valid token works on market route.
        ok = self.client.get("/api/market/ping", headers=headers)
        self.assertEqual(ok.status_code, 200)
        self.assertTrue(ok.json()["isAgent"])

        # Force expiry in DB -> 401 agent_token_expired (even when guest_access=True!).
        past = (datetime.now(timezone.utc) - timedelta(seconds=5)).isoformat()
        with connection() as db:
            db.execute(
                "UPDATE agent_tokens SET expires_at=? WHERE id=?", (past, token_id)
            )
        expired_resp = self.client.get("/api/market/ping", headers=headers)
        self.assertEqual(expired_resp.status_code, 401)
        self.assertEqual(expired_resp.json()["detail"]["code"], "agent_token_expired")
        self.assertEqual(expired_resp.json()["detail"]["tokenId"], token_id)

        # Restore future expiry, then revoke -> 401 agent_token_revoked immediately.
        future = (datetime.now(timezone.utc) + timedelta(days=5)).isoformat()
        with connection() as db:
            db.execute(
                "UPDATE agent_tokens SET expires_at=? WHERE id=?", (future, token_id)
            )
        revoked = agent_auth.revoke_token(user.user_id, token_id)
        self.assertTrue(revoked["revoked"])
        self.assertIsNotNone(revoked["revokedAt"])

        revoked_resp = self.client.get("/api/market/ping", headers=headers)
        self.assertEqual(revoked_resp.status_code, 401)
        self.assertEqual(revoked_resp.json()["detail"]["code"], "agent_token_revoked")
        self.assertEqual(revoked_resp.json()["detail"]["tokenId"], token_id)

    def test_scope_enforcement_and_human_only_boundary(self) -> None:
        user = self._create_user()
        jwt = self._login_jwt()
        created = agent_auth.create_token(
            user.user_id, "ReadOnly", ["read:market"], expires_in_days=7
        )
        pat_headers = {"Authorization": f"Bearer {created['token']}"}
        human_headers = {"Authorization": f"Bearer {jwt}"}

        # Missing read:portfolio -> 403 agent_scope_required.
        denied = self.client.get("/api/agent/test-protected", headers=pat_headers)
        self.assertEqual(denied.status_code, 403)
        self.assertEqual(denied.json()["detail"]["code"], "agent_scope_required")
        self.assertEqual(denied.json()["detail"]["requiredScope"], "read:portfolio")
        self.assertEqual(denied.json()["detail"]["grantedScopes"], ["read:market"])

        # Agent cannot hit human-only endpoint -> 403 human_session_required.
        denied_human = self.client.post(
            "/api/agent/test-human-only", headers=pat_headers
        )
        self.assertEqual(denied_human.status_code, 403)
        self.assertEqual(denied_human.json()["detail"]["code"], "human_session_required")

        # Human JWT passes both.
        self.assertEqual(
            self.client.get("/api/agent/test-protected", headers=human_headers).status_code,
            200,
        )
        self.assertEqual(
            self.client.post("/api/agent/test-human-only", headers=human_headers).status_code,
            200,
        )

    def test_websocket_scope_and_instant_revocation(self) -> None:
        user = self._create_user(trade_instances=["default"])
        no_market = agent_auth.create_token(
            user.user_id, "PortfolioOnly", ["read:portfolio"], expires_in_days=7
        )
        market_tok = agent_auth.create_token(
            user.user_id, "MarketTok", ["read:market"], expires_in_days=7
        )

        # Agent without read:market rejected on /ws/market (4403) and /api/market/ping (403).
        resp = self.client.get(
            "/api/market/ping",
            headers={"Authorization": f"Bearer {no_market['token']}"},
        )
        self.assertEqual(resp.status_code, 403)
        self.assertEqual(resp.json()["detail"]["code"], "agent_scope_required")

        with self.assertRaises(WebSocketDisconnect) as closed:
            with self.client.websocket_connect(
                f"/ws/market?access_token={no_market['token']}"
            ) as ws:
                ws.receive_json()
        self.assertEqual(closed.exception.code, 4403)

        # Agent with read:market connects to /ws/market, then revocation closes it with 4401!
        with self.client.websocket_connect(
            f"/ws/market?access_token={market_tok['token']}"
        ) as ws:
            ws.send_json({"symbols": ["XAUUSD"]})
            self.assertEqual(ws.receive_json()["symbols"], ["XAUUSD"])
            agent_auth.revoke_token(user.user_id, market_tok["record"]["id"])
            ws.send_json({"symbols": ["XAUUSD"]})
            with self.assertRaises(WebSocketDisconnect) as closed:
                ws.receive_json()
        self.assertEqual(closed.exception.code, 4401)

        # /ws/mt5/account requires read:portfolio + trade target.
        with self.assertRaises(WebSocketDisconnect) as closed:
            with self.client.websocket_connect(
                f"/ws/mt5/account?access_token={market_tok['token']}"
            ) as ws:
                ws.receive_json()
        self.assertEqual(closed.exception.code, 4401)  # revoked

        market_only_2 = agent_auth.create_token(
            user.user_id, "Market2", ["read:market"], expires_in_days=7
        )
        with self.assertRaises(WebSocketDisconnect) as closed:
            with self.client.websocket_connect(
                f"/ws/mt5/account?access_token={market_only_2['token']}"
            ) as ws:
                ws.receive_json()
        self.assertEqual(closed.exception.code, 4403)

        # Agent with read:portfolio + default trade target CAN open /ws/mt5/account.
        with self.client.websocket_connect(
            f"/ws/mt5/account?access_token={no_market['token']}"
        ) as ws:
            self.assertEqual(ws.receive_json(), {"connected": True})

    def test_password_reset_revokes_agent_tokens_and_jwt_when_guest_access_off(self) -> None:
        self.set_env(ZONETRADING_GUEST_ACCESS="false")
        user = self._create_user()
        jwt = self._login_jwt()
        pat = agent_auth.create_token(
            user.user_id, "ActiveBot", ["read:market", "read:portfolio"], expires_in_days=7
        )
        jwt_headers = {"Authorization": f"Bearer {jwt}"}
        pat_headers = {"Authorization": f"Bearer {pat['token']}"}

        self.assertEqual(
            self.client.get("/api/auth/me", headers=jwt_headers).status_code, 200
        )
        self.assertEqual(
            self.client.get("/api/market/ping", headers=pat_headers).status_code, 200
        )

        # Password reset revokes both JWT (even with guest_access=false and on WS) and PATs.
        user_access.reset_password(user.user_id, "brand-new-pass-2")

        jwt_resp = self.client.get("/api/auth/me", headers=jwt_headers)
        self.assertEqual(jwt_resp.status_code, 401)
        self.assertEqual(jwt_resp.json()["detail"]["code"], "session_revoked")

        pat_resp = self.client.get("/api/market/ping", headers=pat_headers)
        self.assertEqual(pat_resp.status_code, 401)
        self.assertEqual(pat_resp.json()["detail"]["code"], "agent_token_revoked")

        with self.assertRaises(WebSocketDisconnect) as closed:
            with self.client.websocket_connect(f"/ws/market?access_token={jwt}") as ws:
                ws.receive_json()
        self.assertEqual(closed.exception.code, 4401)

        with self.assertRaises(WebSocketDisconnect) as closed:
            with self.client.websocket_connect(
                f"/ws/market?access_token={pat['token']}"
            ) as ws:
                ws.receive_json()
        self.assertEqual(closed.exception.code, 4401)


if __name__ == "__main__":
    unittest.main()
