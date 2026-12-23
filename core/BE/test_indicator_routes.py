"""FastAPI TestClient integration tests for BE.indicator_routes (/api/indicators/custom)."""

from __future__ import annotations

import os
import tempfile
import unittest
from typing import Any
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE import access_control, agent_auth, indicator_routes, runtime_config, user_access
from BE.user_sync import router as auth_router

PASSWORD = "correct-horse-99"


def _build_test_app() -> FastAPI:
    app = FastAPI()
    app.include_router(auth_router)
    app.include_router(indicator_routes.router)
    access_control.install_access_control(app)
    return app


class IndicatorRoutesIntegrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        patcher = patch.dict(
            os.environ,
            {"OPENCHARTS_USERS_DB": os.path.join(self.directory.name, "users.sqlite3")},
        )
        patcher.start()
        self.addCleanup(patcher.stop)

        runtime_config.reset_access_policy_cache()
        user_access.invalidate_cache()
        self.addCleanup(runtime_config.reset_access_policy_cache)

        self.app = _build_test_app()
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)

        self.alice = user_access.create_user(
            "alice-ind@example.test",
            PASSWORD,
            display_name="Alice",
        )
        self.bob = user_access.create_user(
            "bob-ind@example.test",
            PASSWORD,
            display_name="Bob",
        )
        self.alice_jwt = self._login_jwt("alice-ind@example.test")
        self.bob_jwt = self._login_jwt("bob-ind@example.test")

    def _login_jwt(self, email: str) -> str:
        resp = self.client.post(
            "/api/auth/login", json={"email": email, "password": PASSWORD}
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()["accessToken"]

    def _headers(self, token: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {token}"}

    def _mint_pat(self, owner_id: str, scopes: list[str], name: str = "Agent") -> str:
        created = agent_auth.create_token(owner_id, name=name, scopes=scopes)
        return str(created["token"])

    def test_unauthenticated_rejected(self) -> None:
        resp = self.client.get("/api/indicators/custom")
        self.assertEqual(resp.status_code, 401)
        resp_post = self.client.post(
            "/api/indicators/custom",
            json={
                "name": "EMA 20",
                "kind": "formula",
                "definition": {"op": "ema", "source": "close", "args": {"length": 20}},
            },
        )
        self.assertEqual(resp_post.status_code, 401)

    def test_human_jwt_crud_and_validation(self) -> None:
        # Initial GET returns empty custom list + built-in SDK indicators
        get_resp = self.client.get(
            "/api/indicators/custom", headers=self._headers(self.alice_jwt)
        )
        self.assertEqual(get_resp.status_code, 200, get_resp.text)
        payload = get_resp.json()
        self.assertEqual(payload["indicators"], [])
        builtin_names = {b["name"] for b in payload["builtins"]}
        self.assertIn("ema_ribbon", builtin_names)
        self.assertIn("rsi_standard", builtin_names)
        self.assertIn("supertrend_default", builtin_names)

        # POST formula indicator
        post_resp = self.client.post(
            "/api/indicators/custom",
            headers=self._headers(self.alice_jwt),
            json={
                "name": "Alice EMA 21",
                "title": "EMA 21",
                "kind": "formula",
                "overlay": True,
                "params": {"length": 21},
                "definition": {"op": "ema", "source": "close", "args": {"length": 21}},
            },
        )
        self.assertEqual(post_resp.status_code, 200, post_resp.text)
        created = post_resp.json()["indicator"]
        ind_id = created["id"]
        self.assertEqual(created["name"], "Alice EMA 21")

        # POST invalid op -> 422
        bad_resp = self.client.post(
            "/api/indicators/custom",
            headers=self._headers(self.alice_jwt),
            json={
                "name": "Evil",
                "kind": "formula",
                "definition": {"op": "exec", "args": {}},
            },
        )
        self.assertEqual(bad_resp.status_code, 422)

        # DELETE indicator
        del_resp = self.client.delete(
            f"/api/indicators/custom/{ind_id}",
            headers=self._headers(self.alice_jwt),
        )
        self.assertEqual(del_resp.status_code, 200, del_resp.text)
        self.assertEqual(del_resp.json(), {"deleted": True, "id": ind_id})

        # DELETE again -> 404
        del_again = self.client.delete(
            f"/api/indicators/custom/{ind_id}",
            headers=self._headers(self.alice_jwt),
        )
        self.assertEqual(del_again.status_code, 404)

    def test_agent_pat_scope_enforcement(self) -> None:
        read_market_pat = self._mint_pat(
            self.alice.user_id, ["read:market"], name="Market Reader"
        )
        run_backtest_pat = self._mint_pat(
            self.alice.user_id, ["run:backtest"], name="Backtester"
        )
        portfolio_only_pat = self._mint_pat(
            self.alice.user_id, ["read:portfolio"], name="Portfolio Only"
        )
        write_workspace_pat = self._mint_pat(
            self.alice.user_id, ["write:workspace"], name="Workspace Writer"
        )

        # read:market and run:backtest can GET
        self.assertEqual(
            self.client.get(
                "/api/indicators/custom", headers=self._headers(read_market_pat)
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.get(
                "/api/indicators/custom", headers=self._headers(run_backtest_pat)
            ).status_code,
            200,
        )

        # read:portfolio cannot GET -> 403
        deny_get = self.client.get(
            "/api/indicators/custom", headers=self._headers(portfolio_only_pat)
        )
        self.assertEqual(deny_get.status_code, 403)
        self.assertEqual(deny_get.json()["detail"]["code"], "agent_scope_required")

        # read:market cannot POST -> 403
        deny_post = self.client.post(
            "/api/indicators/custom",
            headers=self._headers(read_market_pat),
            json={
                "name": "Blocked Indicator",
                "kind": "formula",
                "definition": {"op": "sma", "args": {"length": 10}},
            },
        )
        self.assertEqual(deny_post.status_code, 403)
        self.assertEqual(deny_post.json()["detail"]["code"], "agent_scope_required")

        # write:workspace CAN POST and DELETE
        ok_post = self.client.post(
            "/api/indicators/custom",
            headers=self._headers(write_workspace_pat),
            json={
                "name": "Agent Pine Indicator",
                "kind": "pine",
                "overlay": False,
                "definition": {"source": "//@version=6\nindicator('Test')\nplot(close)"},
            },
        )
        self.assertEqual(ok_post.status_code, 200, ok_post.text)
        ind_id = ok_post.json()["indicator"]["id"]

        # read:market cannot DELETE -> 403
        deny_del = self.client.delete(
            f"/api/indicators/custom/{ind_id}",
            headers=self._headers(read_market_pat),
        )
        self.assertEqual(deny_del.status_code, 403)

        # write:workspace CAN DELETE -> 200
        ok_del = self.client.delete(
            f"/api/indicators/custom/{ind_id}",
            headers=self._headers(write_workspace_pat),
        )
        self.assertEqual(ok_del.status_code, 200)

    def test_owner_isolation_between_users(self) -> None:
        create_resp = self.client.post(
            "/api/indicators/custom",
            headers=self._headers(self.alice_jwt),
            json={
                "name": "Alice Secret Alpha",
                "kind": "formula",
                "definition": {"op": "rsi", "source": "close", "args": {"length": 14}},
            },
        )
        self.assertEqual(create_resp.status_code, 200)
        alice_id = create_resp.json()["indicator"]["id"]

        # Bob's GET does not include Alice's indicator
        bob_get = self.client.get(
            "/api/indicators/custom", headers=self._headers(self.bob_jwt)
        )
        self.assertEqual(bob_get.status_code, 200)
        self.assertEqual(bob_get.json()["indicators"], [])

        # Bob cannot DELETE Alice's indicator (404)
        bob_del = self.client.delete(
            f"/api/indicators/custom/{alice_id}",
            headers=self._headers(self.bob_jwt),
        )
        self.assertEqual(bob_del.status_code, 404)

        # Alice still has her indicator
        alice_get = self.client.get(
            "/api/indicators/custom", headers=self._headers(self.alice_jwt)
        )
        self.assertEqual(len(alice_get.json()["indicators"]), 1)


if __name__ == "__main__":
    unittest.main()
