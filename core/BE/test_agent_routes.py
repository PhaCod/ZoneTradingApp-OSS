"""Integration tests for BE.agent_routes (/api/agent/*).

Runs against FastAPI TestClient + AccessControlMiddleware + paper_broker +
a deterministic fake market data provider + the real Node.js headless Pine CLI
(``web/src/features/pine/headless/dist/cli.mjs``). Never imports or calls live MT5.
"""

from __future__ import annotations

import math
import os
import tempfile
import unittest
from typing import Any
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE import access_control, agent_auth, agent_routes, runtime_config, user_access
from BE.user_sync import router as auth_router

PASSWORD = "correct-horse-99"

EMA_STRATEGY_SOURCE = """//@version=6
strategy("EMA Cross Test", shorttitle="EMAX", overlay=true, initial_capital=100000)
fast = ta.ema(close, 5)
slow = ta.ema(close, 15)
if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("Long")
"""

INVALID_PINE_SOURCE = """//@version=6
strategy("Broken"
if close >
"""


def _generate_synthetic_candles(
    count: int = 120, start_epoch_sec: int = 1704067200, step_sec: int = 3600
) -> list[dict[str, Any]]:
    """Deterministic oscillating OHLCV series that triggers swings, OBs, and EMA crosses."""

    candles: list[dict[str, Any]] = []
    price = 2050.0
    for idx in range(count):
        wave = math.sin(idx / 6.0) * 18.0 + math.cos(idx / 13.0) * 7.0
        open_p = round(price, 2)
        close_p = round(2050.0 + wave + (idx * 0.12), 2)
        high_p = round(max(open_p, close_p) + 4.5 + (idx % 3), 2)
        low_p = round(min(open_p, close_p) - 4.2 - (idx % 2), 2)
        candles.append(
            {
                "time": start_epoch_sec + idx * step_sec,
                "open": open_p,
                "high": high_p,
                "low": low_p,
                "close": close_p,
                "volume": float(1000 + (idx % 10) * 125),
            }
        )
        price = close_p
    return candles


def _fake_candle_fetcher(
    symbol: str,
    timeframe: str,
    *,
    limit: int = 200,
    before: int | None = None,
    principal: Any = None,
) -> dict[str, Any]:
    all_candles = _generate_synthetic_candles(max(limit, 120))
    if before is not None:
        all_candles = [c for c in all_candles if c["time"] < before]
    selected = all_candles[-limit:]
    return {
        "symbol": symbol,
        "timeframe": timeframe,
        "source": "fake-market",
        "candles": selected,
    }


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


def _build_test_app() -> FastAPI:
    app = FastAPI()
    app.include_router(auth_router)
    app.include_router(agent_routes.router)
    access_control.install_access_control(app)
    app.dependency_overrides[agent_routes.get_candle_fetcher] = lambda: _fake_candle_fetcher
    app.dependency_overrides[agent_routes.get_paper_quote_provider] = (
        lambda: _fake_quote_provider
    )
    return app


class AgentRoutesIntegrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        env = {
            "OPENCHARTS_USERS_DB": os.path.join(self.directory.name, "users.sqlite3"),
        }
        patcher = patch.dict(os.environ, env)
        patcher.start()
        self.addCleanup(patcher.stop)
        runtime_config.reset_access_policy_cache()
        user_access.invalidate_cache()
        self.addCleanup(runtime_config.reset_access_policy_cache)

        self.app = _build_test_app()
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)

        self.user = user_access.create_user(
            "agent-owner@example.test",
            PASSWORD,
            display_name="Alice Trader",
            trade_instances=("default", "acc1"),
        )
        self.human_jwt = self._login_jwt("agent-owner@example.test")

    def _login_jwt(self, email: str) -> str:
        resp = self.client.post(
            "/api/auth/login", json={"email": email, "password": PASSWORD}
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()["accessToken"]

    def _auth_header(self, token: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {token}"}

    def _mint_pat(
        self,
        scopes: list[str],
        name: str = "Integration Agent",
        expires_in_days: int = 30,
    ) -> tuple[str, dict[str, Any]]:
        resp = self.client.post(
            "/api/agent/tokens",
            headers=self._auth_header(self.human_jwt),
            json={"name": name, "scopes": scopes, "expiresInDays": expires_in_days},
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        return data["token"], data["record"]

    def test_full_agent_lifecycle(self) -> None:
        # 1. Human creates a scoped PAT covering the full workflow (without trade:live).
        scopes = [
            "read:market",
            "read:portfolio",
            "run:backtest",
            "write:workspace",
            "trade:paper",
            "propose:live",
        ]
        pat, record = self._mint_pat(scopes, name="Codex Strategy Runner")
        self.assertTrue(pat.startswith(f"zt_pat_{record['id']}_"))

        # List tokens as human: must not leak raw secret or secret_hash.
        list_resp = self.client.get(
            "/api/agent/tokens", headers=self._auth_header(self.human_jwt)
        )
        self.assertEqual(list_resp.status_code, 200, list_resp.text)
        tokens = list_resp.json()["tokens"]
        self.assertEqual(len(tokens), 1)
        self.assertEqual(tokens[0]["id"], record["id"])
        self.assertNotIn("secret", tokens[0])
        self.assertNotIn("secret_hash", tokens[0])

        # 2. whoami with PAT
        who_resp = self.client.get(
            "/api/agent/whoami", headers=self._auth_header(pat)
        )
        self.assertEqual(who_resp.status_code, 200, who_resp.text)
        who = who_resp.json()
        self.assertEqual(who["userId"], self.user.user_id)
        self.assertEqual(who["displayName"], "Alice Trader")
        self.assertEqual(who["tokenId"], record["id"])
        self.assertEqual(who["tokenName"], "Codex Strategy Runner")
        self.assertEqual(set(who["scopes"]), set(scopes))
        self.assertEqual(who["mode"], "paper")
        self.assertFalse(who["liveAllowed"])
        self.assertEqual(who["tradeInstances"], ["default", "acc1"])

        # 3. get_candles
        candles_resp = self.client.get(
            "/api/agent/candles",
            params={"symbol": "XAUUSD", "timeframe": "1h", "limit": 80},
            headers=self._auth_header(pat),
        )
        self.assertEqual(candles_resp.status_code, 200, candles_resp.text)
        candles_data = candles_resp.json()
        self.assertEqual(candles_data["symbol"], "XAUUSD")
        self.assertEqual(candles_data["timeframe"], "1h")
        self.assertEqual(candles_data["source"], "fake-market")
        self.assertEqual(candles_data["count"], 80)
        bars = candles_data["bars"]
        self.assertEqual(len(bars["t"]), 80)
        # UTC epoch seconds (not milliseconds)
        self.assertTrue(all(1_000_000_000 < ts < 10_000_000_000 for ts in bars["t"]))
        self.assertEqual(bars["t"], sorted(bars["t"]))

        # 4. market-facts (real Node cli.mjs + BE.chart_assistant_analysis.verify_facts)
        facts_resp = self.client.post(
            "/api/agent/market-facts",
            headers=self._auth_header(pat),
            json={"symbol": "XAUUSD", "timeframe": "1h", "limit": 120, "paneId": "pane-1"},
        )
        self.assertEqual(facts_resp.status_code, 200, facts_resp.text)
        facts_data = facts_resp.json()
        self.assertEqual(facts_data["symbol"], "XAUUSD")
        self.assertEqual(facts_data["timeframe"], "1h")
        self.assertEqual(facts_data["candleCount"], 120)
        self.assertEqual(facts_data["droppedCount"], 0)
        self.assertIsInstance(facts_data["verifiedFacts"], dict)
        panes = facts_data["verifiedFacts"]["panes"]
        self.assertEqual(len(panes), 1)
        self.assertEqual(panes[0]["paneId"], "pane-1")
        self.assertGreater(len(panes[0]["facts"]), 0)

        # 5. validate_pine (valid and invalid)
        val_ok = self.client.post(
            "/api/agent/pine/validate",
            headers=self._auth_header(pat),
            json={"source": EMA_STRATEGY_SOURCE, "symbol": "XAUUSD", "timeframe": "1h"},
        )
        self.assertEqual(val_ok.status_code, 200, val_ok.text)
        val_ok_data = val_ok.json()
        self.assertTrue(val_ok_data["ok"])
        self.assertEqual(val_ok_data["decl"]["kind"], "strategy")
        self.assertEqual(val_ok_data["diagnostics"]["errors"], [])

        val_bad = self.client.post(
            "/api/agent/pine/validate",
            headers=self._auth_header(pat),
            json={"source": INVALID_PINE_SOURCE},
        )
        self.assertEqual(val_bad.status_code, 200, val_bad.text)
        self.assertFalse(val_bad.json()["ok"])
        self.assertGreater(len(val_bad.json()["diagnostics"]["errors"]), 0)

        # 6. run_backtest (real Node cli.mjs)
        bt_resp = self.client.post(
            "/api/agent/backtest",
            headers=self._auth_header(pat),
            json={
                "source": EMA_STRATEGY_SOURCE,
                "symbol": "XAUUSD",
                "timeframe": "1h",
                "limit": 120,
                "capital": 50000,
                "commission": {"type": "percent", "value": 0.05},
                "slippage": 1,
                "timeoutMs": 5000,
            },
        )
        self.assertEqual(bt_resp.status_code, 200, bt_resp.text)
        bt = bt_resp.json()
        self.assertTrue(bt["ok"])
        self.assertFalse(bt["timedOut"])
        self.assertEqual(bt["metrics"]["initialCapital"], 50000.0)
        self.assertGreater(bt["metrics"]["totalTrades"], 0)
        self.assertEqual(len(bt["equityCurve"]), 120)
        # All timestamps in trades and equityCurve must be UTC epoch seconds
        for trade in bt["trades"]:
            self.assertLess(trade["entryTime"], 10_000_000_000)
            self.assertLess(trade["exitTime"], 10_000_000_000)
        for point in bt["equityCurve"]:
            self.assertLess(point["time"], 10_000_000_000)

        # 7. save_strategy_to_workspace (create + revision bump)
        save_1 = self.client.post(
            "/api/agent/workspace/strategies",
            headers=self._auth_header(pat),
            json={
                "workspaceId": "ws-gold",
                "name": "EMA Cross v1",
                "source": EMA_STRATEGY_SOURCE,
                "inputs": {"fast": 5, "slow": 15},
                "description": "Initial EMA crossover",
            },
        )
        self.assertEqual(save_1.status_code, 200, save_1.text)
        s1 = save_1.json()
        self.assertEqual(s1["workspaceId"], "ws-gold")
        self.assertEqual(s1["revision"], 1)
        self.assertTrue(s1["strategyId"].startswith("strat_"))

        save_2 = self.client.post(
            "/api/agent/workspace/strategies",
            headers=self._auth_header(pat),
            json={
                "workspaceId": "ws-gold",
                "strategyId": s1["strategyId"],
                "name": "EMA Cross v2",
                "source": EMA_STRATEGY_SOURCE,
            },
        )
        self.assertEqual(save_2.status_code, 200, save_2.text)
        self.assertEqual(save_2.json()["revision"], 2)

        # 8. place_paper_order + get paper state
        order_resp = self.client.post(
            "/api/agent/paper/orders",
            headers=self._auth_header(pat),
            json={
                "requestId": "req-paper-buy-001",
                "action": "place",
                "symbol": "XAUUSD",
                "side": "BUY",
                "kind": "MARKET",
                "quantity": 0.25,
                "stopLoss": 2635.0,
                "takeProfit": 2680.0,
            },
        )
        self.assertEqual(order_resp.status_code, 200, order_resp.text)
        order_data = order_resp.json()
        self.assertEqual(order_data["mode"], "paper")
        self.assertEqual(order_data["volume"], 0.25)
        self.assertEqual(len(order_data["positions"]), 1)
        self.assertEqual(order_data["positions"][0]["symbolName"], "XAUUSD")

        paper_state_resp = self.client.get(
            "/api/agent/paper/state", headers=self._auth_header(pat)
        )
        self.assertEqual(paper_state_resp.status_code, 200, paper_state_resp.text)
        paper_state = paper_state_resp.json()
        self.assertEqual(len(paper_state["positions"]), 1)
        self.assertAlmostEqual(paper_state["balance"], 100000.0)

        # 9. portfolio/summary
        summary_resp = self.client.get(
            "/api/agent/portfolio/summary", headers=self._auth_header(pat)
        )
        self.assertEqual(summary_resp.status_code, 200, summary_resp.text)
        summary = summary_resp.json()
        self.assertEqual(summary["mode"], "paper")
        self.assertEqual(len(summary["paper"]["positions"]), 1)
        self.assertEqual(summary["pendingProposalsCount"], 0)
        self.assertEqual(len(summary["liveAccounts"]), 2)
        self.assertEqual(summary["riskPolicy"]["max_lot"], 1.0)
        self.assertFalse(summary["riskPolicy"]["allow_live_execution"])

        # 10. propose_live_order + propose_portfolio_adjustment (update_copy_route)
        live_prop_resp = self.client.post(
            "/api/agent/proposals",
            headers=self._auth_header(pat),
            json={
                "kind": "live_order",
                "title": "Buy 0.20 XAUUSD on H1 OB retest",
                "rationale": "H4 bullish BOS + unmitigated OB",
                "payload": {
                    "targetInstanceId": "default",
                    "symbol": "XAUUSD",
                    "side": "BUY",
                    "orderKind": "LIMIT",
                    "quantity": 0.2,
                    "price": 2642.5,
                    "stopLoss": 2634.0,
                    "takeProfit": 2665.0,
                },
            },
        )
        self.assertEqual(live_prop_resp.status_code, 200, live_prop_resp.text)
        live_prop = live_prop_resp.json()
        self.assertEqual(live_prop["status"], "pending")
        self.assertTrue(live_prop["riskCheck"]["passed"])

        copy_prop_resp = self.client.post(
            "/api/agent/proposals",
            headers=self._auth_header(pat),
            json={
                "kind": "portfolio_adjustment",
                "title": "Reduce copy sizing to 0.5x on secondary accounts",
                "rationale": "Lower risk ahead of CPI",
                "payload": {
                    "targetAccount": "live",
                    "changes": [
                        {
                            "action": "update_copy_route",
                            "sourceInstanceId": "default",
                            "targetInstanceIds": ["acc1"],
                            "lotMultiplier": 0.5,
                            "enabled": True,
                            "note": "Reduce copy sizing to 0.5x",
                        }
                    ],
                },
            },
        )
        self.assertEqual(copy_prop_resp.status_code, 200, copy_prop_resp.text)
        copy_prop = copy_prop_resp.json()
        self.assertEqual(copy_prop["status"], "pending")

        # 11. get_proposal_status + list proposals
        status_resp = self.client.get(
            f"/api/agent/proposals/{live_prop['id']}",
            headers=self._auth_header(pat),
        )
        self.assertEqual(status_resp.status_code, 200, status_resp.text)
        self.assertEqual(status_resp.json()["status"], "pending")

        list_props_resp = self.client.get(
            "/api/agent/proposals",
            params={"status": "pending"},
            headers=self._auth_header(pat),
        )
        self.assertEqual(list_props_resp.status_code, 200, list_props_resp.text)
        self.assertEqual(len(list_props_resp.json()["proposals"]), 2)

        # 12. Human approves live_order (does NOT execute real MT5!) and rejects copy_prop
        approve_resp = self.client.post(
            f"/api/agent/proposals/{live_prop['id']}/approve",
            headers=self._auth_header(self.human_jwt),
            json={"note": "Looks clean"},
        )
        self.assertEqual(approve_resp.status_code, 200, approve_resp.text)
        approved = approve_resp.json()
        self.assertEqual(approved["status"], "approved")
        self.assertEqual(approved["decidedBy"], self.user.user_id)
        self.assertEqual(approved["decisionNote"], "Looks clean")
        self.assertFalse(approved["executionResult"]["executed"])
        self.assertEqual(approved["executionResult"]["reason"], "live_execution_disabled")

        reject_resp = self.client.post(
            f"/api/agent/proposals/{copy_prop['id']}/reject",
            headers=self._auth_header(self.human_jwt),
            json={"note": "Keep current sizing"},
        )
        self.assertEqual(reject_resp.status_code, 200, reject_resp.text)
        rejected = reject_resp.json()
        self.assertEqual(rejected["status"], "rejected")
        self.assertEqual(rejected["decisionNote"], "Keep current sizing")

        # 13. Audit trail check (including actor_type="agent" and zero plaintext PAT)
        audit_resp = self.client.get(
            "/api/agent/audit", headers=self._auth_header(pat)
        )
        self.assertEqual(audit_resp.status_code, 200, audit_resp.text)
        entries = audit_resp.json()["entries"]
        actions = {entry["action"] for entry in entries}
        self.assertTrue(
            {
                "token.create",
                "backtest.run",
                "workspace.strategy.save",
                "paper.order",
                "proposal.create",
                "proposal.approve",
                "proposal.reject",
            }.issubset(actions)
        )
        paper_audits = [e for e in entries if e["action"] == "paper.order"]
        self.assertEqual(len(paper_audits), 1)
        self.assertEqual(paper_audits[0]["actor_type"], "agent")
        self.assertEqual(paper_audits[0]["actor_id"], record["id"])
        # Ensure plaintext PAT never leaked into audit trail
        self.assertNotIn(pat, audit_resp.text)

    def test_security_scopes_human_boundary_revocation_and_risk_gate(self) -> None:
        # 1. Missing scope -> 403 agent_scope_required
        market_only_pat, market_rec = self._mint_pat(["read:market"], name="Market Only")
        forbidden_portfolio = self.client.get(
            "/api/agent/portfolio/summary",
            headers=self._auth_header(market_only_pat),
        )
        self.assertEqual(forbidden_portfolio.status_code, 403)
        self.assertEqual(
            forbidden_portfolio.json()["detail"]["code"], "agent_scope_required"
        )
        self.assertEqual(
            forbidden_portfolio.json()["detail"]["requiredScope"], "read:portfolio"
        )

        forbidden_paper = self.client.post(
            "/api/agent/paper/orders",
            headers=self._auth_header(market_only_pat),
            json={
                "requestId": "req-paper-denied-01",
                "action": "place",
                "symbol": "XAUUSD",
                "side": "BUY",
                "kind": "MARKET",
                "quantity": 0.1,
                "stopLoss": 2630.0,
            },
        )
        self.assertEqual(forbidden_paper.status_code, 403)
        self.assertEqual(
            forbidden_paper.json()["detail"]["code"], "agent_scope_required"
        )

        # 2. Agent trying to mint/list/revoke token, edit risk policy, or approve/reject proposal -> 403 human_session_required
        broad_pat, _ = self._mint_pat(list(agent_auth.AGENT_SCOPES), name="Broad Agent")

        for method, path, payload in (
            ("GET", "/api/agent/tokens", None),
            (
                "POST",
                "/api/agent/tokens",
                {"name": "Escalation", "scopes": ["read:market"], "expiresInDays": 7},
            ),
            ("DELETE", f"/api/agent/tokens/{market_rec['id']}", None),
            ("PUT", "/api/agent/risk-policy", {"max_lot": 50.0}),
        ):
            resp = self.client.request(
                method,
                path,
                headers=self._auth_header(broad_pat),
                json=payload,
            )
            self.assertEqual(resp.status_code, 403, f"{method} {path}: {resp.text}")
            self.assertEqual(
                resp.json()["detail"]["code"],
                "human_session_required",
                f"{method} {path}: {resp.text}",
            )

        # Create a proposal with broad_pat, then try to approve/reject with broad_pat -> 403
        prop = self.client.post(
            "/api/agent/proposals",
            headers=self._auth_header(broad_pat),
            json={
                "kind": "live_order",
                "title": "Test approval boundary",
                "rationale": "Testing",
                "payload": {
                    "symbol": "XAUUSD",
                    "side": "BUY",
                    "orderKind": "MARKET",
                    "quantity": 0.1,
                    "stopLoss": 2630.0,
                },
            },
        ).json()
        for action in ("approve", "reject"):
            resp = self.client.post(
                f"/api/agent/proposals/{prop['id']}/{action}",
                headers=self._auth_header(broad_pat),
                json={"note": "Agent trying to self-approve"},
            )
            self.assertEqual(resp.status_code, 403)
            self.assertEqual(resp.json()["detail"]["code"], "human_session_required")

        # 3. Risk violation (max_lot exceeded) -> 422 agent_risk_rejected
        risk_paper = self.client.post(
            "/api/agent/paper/orders",
            headers=self._auth_header(broad_pat),
            json={
                "requestId": "req-paper-oversize-01",
                "action": "place",
                "symbol": "XAUUSD",
                "side": "BUY",
                "kind": "MARKET",
                "quantity": 5.0,  # exceeds default max_lot=1.0
                "stopLoss": 2630.0,
            },
        )
        self.assertEqual(risk_paper.status_code, 422, risk_paper.text)
        self.assertEqual(risk_paper.json()["detail"]["code"], "agent_risk_rejected")
        self.assertTrue(
            any(
                v["code"] == "max_lot_exceeded"
                for v in risk_paper.json()["detail"]["violations"]
            )
        )

        risk_proposal = self.client.post(
            "/api/agent/proposals",
            headers=self._auth_header(broad_pat),
            json={
                "kind": "live_order",
                "title": "Oversized live order",
                "rationale": "Should be blocked",
                "payload": {
                    "symbol": "XAUUSD",
                    "side": "BUY",
                    "orderKind": "MARKET",
                    "quantity": 2.5,
                    "stopLoss": 2630.0,
                },
            },
        )
        self.assertEqual(risk_proposal.status_code, 422, risk_proposal.text)
        self.assertEqual(risk_proposal.json()["detail"]["code"], "agent_risk_rejected")

        # 4. Human updates Risk Policy via PUT /api/agent/risk-policy
        put_policy = self.client.put(
            "/api/agent/risk-policy",
            headers=self._auth_header(self.human_jwt),
            json={"max_lot": 0.5, "allowed_symbols": ["XAUUSD"], "require_sl": True},
        )
        self.assertEqual(put_policy.status_code, 200, put_policy.text)
        self.assertEqual(put_policy.json()["max_lot"], 0.5)
        self.assertEqual(put_policy.json()["allowed_symbols"], ["XAUUSD"])

        get_policy = self.client.get(
            "/api/agent/risk-policy", headers=self._auth_header(broad_pat)
        )
        self.assertEqual(get_policy.status_code, 200, get_policy.text)
        self.assertEqual(get_policy.json()["max_lot"], 0.5)

        # 5. Revoked token -> 401 agent_token_revoked immediately
        revoke_resp = self.client.delete(
            f"/api/agent/tokens/{market_rec['id']}",
            headers=self._auth_header(self.human_jwt),
        )
        self.assertEqual(revoke_resp.status_code, 200, revoke_resp.text)
        self.assertTrue(revoke_resp.json()["revoked"])

        after_revoke = self.client.get(
            "/api/agent/whoami", headers=self._auth_header(market_only_pat)
        )
        self.assertEqual(after_revoke.status_code, 401, after_revoke.text)
        self.assertEqual(
            after_revoke.json()["detail"]["code"], "agent_token_revoked"
        )

        # 6. Unauthenticated request -> 401
        no_auth = self.client.get("/api/agent/whoami")
        self.assertEqual(no_auth.status_code, 401)

    def test_proposal_approval_with_injected_fake_executor(self) -> None:
        """Explicit fake executor only runs when allow_live_execution=True for live_order."""

        executed_snapshots: list[dict[str, Any]] = []

        def fake_executor(snapshot: dict[str, Any]) -> dict[str, Any]:
            executed_snapshots.append(snapshot)
            return {"executed": True, "broker": "fake-in-memory", "ticket": "FAKE-42"}

        self.app.dependency_overrides[agent_routes.get_proposal_executor] = (
            lambda: fake_executor
        )
        self.addCleanup(
            lambda: self.app.dependency_overrides.pop(
                agent_routes.get_proposal_executor, None
            )
        )

        pat, _ = self._mint_pat(["propose:live", "read:portfolio"], name="Exec Tester")
        prop = self.client.post(
            "/api/agent/proposals",
            headers=self._auth_header(pat),
            json={
                "kind": "live_order",
                "title": "Fake executor test",
                "rationale": "Verify opt-in live gate",
                "payload": {
                    "symbol": "XAUUSD",
                    "side": "BUY",
                    "orderKind": "MARKET",
                    "quantity": 0.1,
                    "stopLoss": 2630.0,
                },
            },
        ).json()

        # Enable allow_live_execution as human
        self.client.put(
            "/api/agent/risk-policy",
            headers=self._auth_header(self.human_jwt),
            json={"allow_live_execution": True},
        )
        approved = self.client.post(
            f"/api/agent/proposals/{prop['id']}/approve",
            headers=self._auth_header(self.human_jwt),
            json={"note": "Execute against fake broker"},
        )
        self.assertEqual(approved.status_code, 200, approved.text)
        self.assertTrue(approved.json()["executionResult"]["executed"])
        self.assertEqual(approved.json()["executionResult"]["ticket"], "FAKE-42")
        self.assertEqual(len(executed_snapshots), 1)

    def test_paper_order_modify_action_updates_position_and_pending_order(self) -> None:
        """action='modify' resolves to modify-position or modify-order and returns 404 when missing."""

        pat, _ = self._mint_pat(["trade:paper"], name="Paper Modifier")

        # 1. Open a market position and modify its SL/TP using action="modify"
        opened = self.client.post(
            "/api/agent/paper/orders",
            headers=self._auth_header(pat),
            json={
                "requestId": "req-paper-mod-open-01",
                "action": "place",
                "symbol": "XAUUSD",
                "side": "BUY",
                "kind": "MARKET",
                "quantity": 0.2,
                "stopLoss": 2635.0,
                "takeProfit": 2675.0,
            },
        )
        self.assertEqual(opened.status_code, 200, opened.text)
        pos_ticket = opened.json()["order"]

        modified_pos = self.client.post(
            "/api/agent/paper/orders",
            headers=self._auth_header(pat),
            json={
                "requestId": "req-paper-mod-pos-01",
                "action": "modify",
                "ticket": pos_ticket,
                "stopLoss": 2640.0,
                "takeProfit": 2690.0,
            },
        )
        self.assertEqual(modified_pos.status_code, 200, modified_pos.text)
        positions = modified_pos.json()["positions"]
        self.assertEqual(len(positions), 1)
        self.assertEqual(positions[0]["stopLoss"], 2640.0)
        self.assertEqual(positions[0]["takeProfit"], 2690.0)

        # 2. Place a pending LIMIT order and modify its SL/TP using action="modify"
        pending = self.client.post(
            "/api/agent/paper/orders",
            headers=self._auth_header(pat),
            json={
                "requestId": "req-paper-mod-lim-01",
                "action": "place",
                "symbol": "XAUUSD",
                "side": "BUY",
                "kind": "LIMIT",
                "quantity": 0.1,
                "price": 2640.0,
                "stopLoss": 2625.0,
                "takeProfit": 2670.0,
            },
        )
        self.assertEqual(pending.status_code, 200, pending.text)
        ord_ticket = pending.json()["order"]

        modified_ord = self.client.post(
            "/api/agent/paper/orders",
            headers=self._auth_header(pat),
            json={
                "requestId": "req-paper-mod-ord-01",
                "action": "modify",
                "ticket": ord_ticket,
                "stopLoss": 2630.0,
                "takeProfit": 2685.0,
            },
        )
        self.assertEqual(modified_ord.status_code, 200, modified_ord.text)
        orders = modified_ord.json()["orders"]
        self.assertEqual(len(orders), 1)
        self.assertEqual(orders[0]["stopLoss"], 2630.0)
        self.assertEqual(orders[0]["takeProfit"], 2685.0)

        # 3. Nonexistent ticket with action="modify" -> clean 404
        missing = self.client.post(
            "/api/agent/paper/orders",
            headers=self._auth_header(pat),
            json={
                "requestId": "req-paper-mod-404-01",
                "action": "modify",
                "symbol": "XAUUSD",
                "ticket": 99999,
                "stopLoss": 2630.0,
            },
        )
        self.assertEqual(missing.status_code, 404, missing.text)


class _RecordingFakeConnector:
    """In-memory FakeConnector for Proposal -> ExecutionRouter integration tests."""

    def __init__(
        self,
        *,
        provider_id: str = "fake",
        account_id: str = "demo1",
        trade_mode: str = "DEMO",
    ) -> None:
        from zonetrading_sdk import PAPER_CAPABILITIES

        self.provider_id = provider_id
        self.account_id = account_id
        self.label = f"Fake {provider_id}:{account_id}"
        self._trade_mode = trade_mode
        self._caps = PAPER_CAPABILITIES
        self.place_calls: list[Any] = []
        self.close_calls: list[tuple[str, float | None]] = []
        self.modify_calls: list[tuple[str, Any]] = []
        self.cancel_calls: list[str] = []

    def capabilities(self) -> Any:
        return self._caps

    def connect(self) -> None:
        return None

    def disconnect(self) -> None:
        return None

    def health(self) -> dict[str, Any]:
        return {"ok": True, "status": "connected", "tradeMode": self._trade_mode}

    def get_account_snapshot(self) -> Any:
        from zonetrading_sdk import AccountSnapshot

        return AccountSnapshot(
            provider_id=self.provider_id,
            account_id=self.account_id,
            trade_mode=self._trade_mode,  # type: ignore[arg-type]
            currency="USD",
            balance=50000.0,
            equity=50000.0,
            margin=0.0,
            free_margin=50000.0,
            unrealized_pnl=0.0,
        )

    def get_positions(self) -> list[Any]:
        return []

    def get_open_orders(self) -> list[Any]:
        return []

    def get_symbol_spec(self, symbol: str) -> Any:
        from zonetrading_sdk import SymbolSpec

        return SymbolSpec(
            symbol=symbol,
            min_qty=0.01,
            qty_step=0.01,
            max_qty=100.0,
            tick_size=0.01,
            contract_size=100.0,
        )

    def place_order(self, req: Any) -> Any:
        from zonetrading_sdk import ExecutionReceipt

        self.place_calls.append(req)
        return ExecutionReceipt(
            client_order_id=req.client_order_id,
            broker_order_id=f"{self.account_id}-{len(self.place_calls)}",
            status="FILLED",
            filled_qty=req.quantity,
            avg_fill_price=req.price or 2650.5,
            retcode=10009,
            message="Fake fill",
        )

    def modify_order(self, order_id: str, mod: Any) -> Any:
        from zonetrading_sdk import ExecutionReceipt

        self.modify_calls.append((order_id, mod))
        return ExecutionReceipt(
            client_order_id=f"mod-{order_id}",
            broker_order_id=order_id,
            status="OPEN",
            filled_qty=0.0,
            avg_fill_price=0.0,
            retcode=10009,
            message="Modified",
        )

    def cancel_order(self, order_id: str) -> Any:
        from zonetrading_sdk import ExecutionReceipt

        self.cancel_calls.append(order_id)
        return ExecutionReceipt(
            client_order_id=f"can-{order_id}",
            broker_order_id=order_id,
            status="CANCELLED",
            filled_qty=0.0,
            avg_fill_price=0.0,
            retcode=10009,
            message="Cancelled",
        )

    def close_position(self, position_id: str, quantity: float | None = None) -> Any:
        from zonetrading_sdk import ExecutionReceipt

        self.close_calls.append((position_id, quantity))
        return ExecutionReceipt(
            client_order_id=f"cls-{position_id}",
            broker_order_id=position_id,
            status="FILLED",
            filled_qty=quantity or 0.1,
            avg_fill_price=2650.0,
            retcode=10009,
            message="Closed",
        )

    def reconcile_order(self, client_order_id: str, symbol: str | None = None) -> Any:
        return None


class ProposalExecutionWiringTests(unittest.TestCase):
    """Integration tests for Proposal -> ExecutionRouter wiring and defense-in-depth guards."""

    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        env = {
            "OPENCHARTS_USERS_DB": os.path.join(self.directory.name, "users.sqlite3"),
            "ZONETRADING_DATA_DIR": self.directory.name,
            "ZONETRADING_SDK_ENABLED": "1",
        }
        patcher = patch.dict(os.environ, env)
        patcher.start()
        self.addCleanup(patcher.stop)
        runtime_config.reset_access_policy_cache()
        user_access.invalidate_cache()
        agent_routes.clear_execution_routers()
        self.addCleanup(runtime_config.reset_access_policy_cache)
        self.addCleanup(agent_routes.clear_execution_routers)

        self.app = _build_test_app()
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)

        self.user = user_access.create_user(
            "proposal-exec@example.test",
            PASSWORD,
            display_name="Bob Executor",
            trade_instances=("default",),
        )
        login = self.client.post(
            "/api/auth/login",
            json={"email": "proposal-exec@example.test", "password": PASSWORD},
        )
        self.assertEqual(login.status_code, 200, login.text)
        self.human_headers = {"Authorization": f"Bearer {login.json()['accessToken']}"}

        tok = self.client.post(
            "/api/agent/tokens",
            headers=self.human_headers,
            json={
                "name": "Proposal Exec Agent",
                "scopes": ["propose:live", "read:portfolio", "trade:paper"],
                "expiresInDays": 7,
            },
        )
        self.assertEqual(tok.status_code, 200, tok.text)
        self.agent_headers = {"Authorization": f"Bearer {tok.json()['token']}"}

    def _enable_live_execution(self) -> None:
        res = self.client.put(
            "/api/agent/risk-policy",
            headers=self.human_headers,
            json={"allow_live_execution": True, "max_lot": 1.0, "require_sl": True},
        )
        self.assertEqual(res.status_code, 200, res.text)

    def _create_live_proposal(
        self, payload: dict[str, Any], title: str = "Test Proposal"
    ) -> dict[str, Any]:
        res = self.client.post(
            "/api/agent/proposals",
            headers=self.agent_headers,
            json={
                "kind": "live_order",
                "title": title,
                "rationale": "Integration test",
                "payload": payload,
            },
        )
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()

    def test_owner_registered_router_full_approve_pipeline_and_audit(self) -> None:
        """Approving a proposal dispatches through owner-registered ExecutionRouter and writes audit logs."""
        from BE.workspace_storage import connection as workspace_connection

        self._enable_live_execution()
        fake_demo = _RecordingFakeConnector(
            provider_id="fake", account_id="demo1", trade_mode="DEMO"
        )
        sdk_router = agent_routes.build_execution_router_for_owner(
            self.user.user_id,
            quote_provider=_fake_quote_provider,
            extra_connectors=[fake_demo],
        )
        agent_routes.register_execution_router_for_owner(
            self.user.user_id, sdk_router, default_account_key="fake:demo1"
        )

        prop = self._create_live_proposal(
            {
                "accountKey": "fake:demo1",
                "expectedTradeMode": "DEMO",
                "symbol": "XAUUSD",
                "side": "BUY",
                "orderKind": "MARKET",
                "quantity": 0.25,
                "stopLoss": 2640.0,
                "takeProfit": 2670.0,
            }
        )

        approved = self.client.post(
            f"/api/agent/proposals/{prop['id']}/approve",
            headers=self.human_headers,
            json={"note": "Approved via owner router"},
        )
        self.assertEqual(approved.status_code, 200, approved.text)
        body = approved.json()
        self.assertEqual(body["status"], "approved")
        self.assertTrue(body["executionResult"]["executed"])
        self.assertFalse(body["executionResult"]["idempotentReplay"])
        self.assertEqual(body["executionResult"]["receipt"]["status"], "FILLED")
        self.assertEqual(
            body["executionResult"]["receipt"]["clientOrderId"], f"prop_{prop['id']}"
        )
        self.assertEqual(len(fake_demo.place_calls), 1)

        # Verify both agent_audit_log and order_audit_log captured the execution
        audit_res = self.client.get("/api/agent/audit", headers=self.human_headers)
        self.assertEqual(audit_res.status_code, 200, audit_res.text)
        actions = {e["action"] for e in audit_res.json()["entries"]}
        self.assertIn("sdk.order.submit", actions)
        self.assertIn("proposal.approve", actions)

        with workspace_connection() as db:
            rows = db.execute(
                "SELECT * FROM order_audit_log WHERE request_id=?",
                (f"prop_{prop['id']}",),
            ).fetchall()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["status"], "ok")
        self.assertEqual(rows[0]["trade_mode"], "DEMO")

    def test_direct_executor_blocks_unapproved_rejected_agent_and_expired_proposals(
        self,
    ) -> None:
        """Defense-in-depth guards in make_proposal_executor block invalid direct invocations."""
        from datetime import datetime, timedelta, timezone
        from fastapi import HTTPException
        from zonetrading_sdk import make_proposal_executor

        self._enable_live_execution()
        fake_demo = _RecordingFakeConnector(
            provider_id="fake", account_id="demo1", trade_mode="DEMO"
        )
        sdk_router = agent_routes.build_execution_router_for_owner(
            self.user.user_id,
            quote_provider=_fake_quote_provider,
            extra_connectors=[fake_demo],
        )
        executor = make_proposal_executor(
            sdk_router,
            owner_id=self.user.user_id,
            default_account_key="fake:demo1",
        )

        # 1. Pending proposal (directly passed as returned by POST /proposals) -> 409
        pending_prop = self._create_live_proposal(
            {
                "accountKey": "fake:demo1",
                "symbol": "XAUUSD",
                "side": "BUY",
                "orderKind": "MARKET",
                "quantity": 0.1,
                "stopLoss": 2640.0,
            },
            title="Pending direct call",
        )
        with self.assertRaises(HTTPException) as ctx_pending:
            executor(pending_prop)
        self.assertEqual(ctx_pending.exception.status_code, 409)
        self.assertEqual(ctx_pending.exception.detail["code"], "proposal_not_approved")

        # 2. Rejected proposal -> 409
        rej_res = self.client.post(
            f"/api/agent/proposals/{pending_prop['id']}/reject",
            headers=self.human_headers,
            json={"note": "No thanks"},
        )
        self.assertEqual(rej_res.status_code, 200, rej_res.text)
        with self.assertRaises(HTTPException) as ctx_rej:
            executor(rej_res.json())
        self.assertEqual(ctx_rej.exception.status_code, 409)
        self.assertEqual(ctx_rej.exception.detail["code"], "proposal_not_approved")

        # 3. Missing decidedBy even with status='approved' -> 409
        future_iso = (datetime.now(timezone.utc) + timedelta(minutes=10)).isoformat()
        with self.assertRaises(HTTPException) as ctx_no_decider:
            executor(
                {
                    "id": "prop_missing_decider",
                    "ownerId": self.user.user_id,
                    "kind": "live_order",
                    "status": "approved",
                    "decidedBy": None,
                    "expiresAt": future_iso,
                    "payload": pending_prop["payload"],
                }
            )
        self.assertEqual(ctx_no_decider.exception.status_code, 409)
        self.assertEqual(
            ctx_no_decider.exception.detail["code"], "proposal_not_approved"
        )

        # 4. Agent actor trying to execute -> 403 human_session_required
        with self.assertRaises(HTTPException) as ctx_agent:
            executor(
                {
                    "id": "prop_agent_actor",
                    "ownerId": self.user.user_id,
                    "kind": "live_order",
                    "status": "approved",
                    "decidedBy": "agent_tok_1",
                    "decidedByActorType": "agent",
                    "expiresAt": future_iso,
                    "payload": pending_prop["payload"],
                }
            )
        self.assertEqual(ctx_agent.exception.status_code, 403)
        self.assertEqual(
            ctx_agent.exception.detail["code"], "human_session_required"
        )

        # 5. Expired proposal -> 409 proposal_expired
        past_iso = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
        with self.assertRaises(HTTPException) as ctx_expired:
            executor(
                {
                    "id": "prop_expired_direct",
                    "ownerId": self.user.user_id,
                    "kind": "live_order",
                    "status": "approved",
                    "decidedBy": self.user.user_id,
                    "decidedByActorType": "human",
                    "expiresAt": past_iso,
                    "payload": pending_prop["payload"],
                }
            )
        self.assertEqual(ctx_expired.exception.status_code, 409)
        self.assertEqual(ctx_expired.exception.detail["code"], "proposal_expired")

        # Zero orders should have reached the connector across all blocked attempts
        self.assertEqual(len(fake_demo.place_calls), 0)

    def test_strict_demo_live_guard_blocks_real_mismatch_and_omitted_mode(self) -> None:
        """REAL connector rejects mismatched expectedTradeMode AND omitted expectedTradeMode with 409."""
        self._enable_live_execution()
        fake_real = _RecordingFakeConnector(
            provider_id="fake", account_id="real1", trade_mode="REAL"
        )
        sdk_router = agent_routes.build_execution_router_for_owner(
            self.user.user_id,
            quote_provider=_fake_quote_provider,
            extra_connectors=[fake_real],
        )
        agent_routes.register_execution_router_for_owner(
            self.user.user_id, sdk_router, default_account_key="fake:real1"
        )

        # 1. expectedTradeMode="DEMO" against REAL connector -> 409 TRADE_MODE_MISMATCH
        p_mismatch = self._create_live_proposal(
            {
                "accountKey": "fake:real1",
                "expectedTradeMode": "DEMO",
                "symbol": "XAUUSD",
                "side": "BUY",
                "orderKind": "MARKET",
                "quantity": 0.1,
                "stopLoss": 2640.0,
            },
            title="Demo mode on REAL account",
        )
        res_mismatch = self.client.post(
            f"/api/agent/proposals/{p_mismatch['id']}/approve",
            headers=self.human_headers,
            json={"note": "Should block mismatch"},
        )
        self.assertEqual(res_mismatch.status_code, 409, res_mismatch.text)
        self.assertEqual(
            res_mismatch.json()["detail"]["code"], "TRADE_MODE_MISMATCH"
        )

        # 2. Omitted expectedTradeMode against REAL connector -> 409 TRADE_MODE_MISMATCH
        p_omitted = self._create_live_proposal(
            {
                "accountKey": "fake:real1",
                "symbol": "XAUUSD",
                "side": "BUY",
                "orderKind": "MARKET",
                "quantity": 0.1,
                "stopLoss": 2640.0,
            },
            title="Omitted mode on REAL account",
        )
        res_omitted = self.client.post(
            f"/api/agent/proposals/{p_omitted['id']}/approve",
            headers=self.human_headers,
            json={"note": "Should block omitted mode"},
        )
        self.assertEqual(res_omitted.status_code, 409, res_omitted.text)
        self.assertEqual(
            res_omitted.json()["detail"]["code"], "TRADE_MODE_MISMATCH"
        )
        self.assertEqual(len(fake_real.place_calls), 0)

        # 3. Explicit expectedTradeMode="REAL" against REAL connector -> succeeds
        p_explicit = self._create_live_proposal(
            {
                "accountKey": "fake:real1",
                "expectedTradeMode": "REAL",
                "symbol": "XAUUSD",
                "side": "BUY",
                "orderKind": "MARKET",
                "quantity": 0.1,
                "stopLoss": 2640.0,
            },
            title="Explicit REAL mode",
        )
        res_ok = self.client.post(
            f"/api/agent/proposals/{p_explicit['id']}/approve",
            headers=self.human_headers,
            json={"note": "Explicit REAL intent"},
        )
        self.assertEqual(res_ok.status_code, 200, res_ok.text)
        self.assertTrue(res_ok.json()["executionResult"]["executed"])
        self.assertEqual(len(fake_real.place_calls), 1)
        self.assertEqual(fake_real.place_calls[0].expected_trade_mode, "REAL")

    def test_persistent_idempotency_prevents_duplicate_orders_on_replay(self) -> None:
        """Re-invoking the executor for an already-executed proposal returns cached receipt with 1 connector call."""
        from zonetrading_sdk import make_proposal_executor

        self._enable_live_execution()
        fake_demo = _RecordingFakeConnector(
            provider_id="fake", account_id="demo1", trade_mode="DEMO"
        )
        sdk_router = agent_routes.build_execution_router_for_owner(
            self.user.user_id,
            quote_provider=_fake_quote_provider,
            extra_connectors=[fake_demo],
        )
        agent_routes.register_execution_router_for_owner(
            self.user.user_id, sdk_router, default_account_key="fake:demo1"
        )

        # 1. live_order replay
        prop = self._create_live_proposal(
            {
                "accountKey": "fake:demo1",
                "expectedTradeMode": "DEMO",
                "symbol": "XAUUSD",
                "side": "BUY",
                "orderKind": "MARKET",
                "quantity": 0.2,
                "stopLoss": 2640.0,
            }
        )
        approved = self.client.post(
            f"/api/agent/proposals/{prop['id']}/approve",
            headers=self.human_headers,
            json={"note": "Execute once"},
        )
        self.assertEqual(approved.status_code, 200, approved.text)
        self.assertEqual(len(fake_demo.place_calls), 1)

        executor = make_proposal_executor(
            sdk_router,
            owner_id=self.user.user_id,
            default_account_key="fake:demo1",
        )
        replay = executor(approved.json())
        self.assertTrue(replay["executed"])
        self.assertTrue(replay["idempotentReplay"])
        self.assertEqual(
            replay["receipt"]["brokerOrderId"],
            approved.json()["executionResult"]["receipt"]["brokerOrderId"],
        )
        self.assertEqual(len(fake_demo.place_calls), 1)

        # 2. portfolio_adjustment multi-leg replay
        adj_res = self.client.post(
            "/api/agent/proposals",
            headers=self.agent_headers,
            json={
                "kind": "portfolio_adjustment",
                "title": "Trim and move SL",
                "rationale": "Lock in profit",
                "payload": {
                    "accountKey": "fake:demo1",
                    "changes": [
                        {
                            "action": "close_partial",
                            "positionId": "pos-101",
                            "quantity": 0.1,
                        },
                        {
                            "action": "modify_sl_tp",
                            "positionId": "pos-101",
                            "stopLoss": 2652.0,
                        },
                    ],
                },
            },
        )
        self.assertEqual(adj_res.status_code, 200, adj_res.text)
        adj_approved = self.client.post(
            f"/api/agent/proposals/{adj_res.json()['id']}/approve",
            headers=self.human_headers,
            json={"note": "Execute adjustment once"},
        )
        self.assertEqual(adj_approved.status_code, 200, adj_approved.text)
        self.assertEqual(len(fake_demo.close_calls), 1)
        self.assertEqual(len(fake_demo.modify_calls), 1)

        adj_replay = executor(adj_approved.json())
        self.assertTrue(adj_replay["executed"])
        self.assertTrue(adj_replay["idempotentReplay"])
        self.assertEqual(len(adj_replay["receipts"]), 2)
        self.assertEqual(len(fake_demo.close_calls), 1)
        self.assertEqual(len(fake_demo.modify_calls), 1)

    def test_sdk_disabled_kill_switch_falls_back_cleanly(self) -> None:
        """ZONETRADING_SDK_ENABLED=0 falls back to None without auto-executing or crashing."""
        self._enable_live_execution()
        fake_demo = _RecordingFakeConnector(
            provider_id="fake", account_id="demo1", trade_mode="DEMO"
        )
        sdk_router = agent_routes.build_execution_router_for_owner(
            self.user.user_id,
            quote_provider=_fake_quote_provider,
            extra_connectors=[fake_demo],
        )
        agent_routes.register_execution_router_for_owner(
            self.user.user_id, sdk_router, default_account_key="fake:demo1"
        )

        prop = self._create_live_proposal(
            {
                "accountKey": "fake:demo1",
                "expectedTradeMode": "DEMO",
                "symbol": "XAUUSD",
                "side": "BUY",
                "orderKind": "MARKET",
                "quantity": 0.1,
                "stopLoss": 2640.0,
            }
        )

        with patch.dict(os.environ, {"ZONETRADING_SDK_ENABLED": "0"}):
            approved = self.client.post(
                f"/api/agent/proposals/{prop['id']}/approve",
                headers=self.human_headers,
                json={"note": "Approve with SDK disabled"},
            )
        self.assertEqual(approved.status_code, 200, approved.text)
        body = approved.json()
        self.assertEqual(body["status"], "approved")
        self.assertFalse(body["executionResult"]["executed"])
        self.assertEqual(body["executionResult"]["reason"], "no_executor_wired")
        self.assertEqual(len(fake_demo.place_calls), 0)


class AgentQuantAndPortfolioHistoryTests(unittest.TestCase):
    """Tests for the 4 scoped Quant & Portfolio History endpoints under /api/agent/*."""

    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        env = {
            "OPENCHARTS_USERS_DB": os.path.join(self.directory.name, "users.sqlite3"),
            "ZONETRADING_DATA_DIR": self.directory.name,
        }
        patcher = patch.dict(os.environ, env)
        patcher.start()
        self.addCleanup(patcher.stop)
        runtime_config.reset_access_policy_cache()
        user_access.invalidate_cache()
        self.addCleanup(runtime_config.reset_access_policy_cache)

        self.app = _build_test_app()
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)

        self.user = user_access.create_user(
            "quant-alice@example.test",
            PASSWORD,
            display_name="Quant Alice",
            trade_instances=("default",),
        )
        self.other_user = user_access.create_user(
            "quant-bob@example.test",
            PASSWORD,
            display_name="Quant Bob",
            trade_instances=("default",),
        )
        login_res = self.client.post(
            "/api/auth/login",
            json={"email": "quant-alice@example.test", "password": PASSWORD},
        )
        self.assertEqual(login_res.status_code, 200, login_res.text)
        self.human_headers = {
            "Authorization": f"Bearer {login_res.json()['accessToken']}"
        }

    def _mint_pat_headers(self, scopes: list[str], name: str = "Quant Agent") -> dict[str, str]:
        resp = self.client.post(
            "/api/agent/tokens",
            headers=self.human_headers,
            json={"name": name, "scopes": scopes, "expiresInDays": 7},
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        return {"Authorization": f"Bearer {resp.json()['token']}"}

    def test_walk_forward_symbol_and_explicit_metrics_and_scope(self) -> None:
        # Missing run:backtest scope -> 403
        market_only = self._mint_pat_headers(["read:market"], name="Market Only")
        denied = self.client.post(
            "/api/agent/quant/walk-forward",
            headers=market_only,
            json={"symbol": "XAUUSD", "timeframe": "1h", "limit": 120},
        )
        self.assertEqual(denied.status_code, 403, denied.text)
        self.assertEqual(denied.json()["detail"]["code"], "agent_scope_required")

        # Valid run:backtest scope with symbol+timeframe
        bt_headers = self._mint_pat_headers(["run:backtest"], name="Backtest Agent")
        res = self.client.post(
            "/api/agent/quant/walk-forward",
            headers=bt_headers,
            json={
                "symbol": "XAUUSD",
                "timeframe": "1h",
                "limit": 120,
                "numWindows": 4,
                "trainRatio": 0.7,
                "strategy": "ema_crossover",
                "strategyParams": {"fast": 5, "slow": 15},
            },
        )
        self.assertEqual(res.status_code, 200, res.text)
        data = res.json()
        self.assertEqual(data["symbol"], "XAUUSD")
        self.assertEqual(data["totalBars"], 120)
        self.assertGreaterEqual(data["numWindows"], 1)
        self.assertEqual(len(data["windows"]), data["numWindows"])
        self.assertIn(data["overfitRisk"]["level"], ("LOW", "MEDIUM", "HIGH"))
        self.assertIsInstance(data["overfitRisk"]["score"], int)
        # Verify strict finite JSON
        import json as _json
        _json.dumps(data, allow_nan=False)

        # Explicit inSampleMetrics / outOfSampleMetrics overfit assessment
        explicit_res = self.client.post(
            "/api/agent/quant/walk-forward",
            headers=bt_headers,
            json={
                "symbol": "XAUUSD",
                "timeframe": "1h",
                "limit": 80,
                "numWindows": 3,
                "trainRatio": 0.7,
                "inSampleMetrics": {"totalTrades": 50, "sharpe": 2.5, "profitFactor": 2.1},
                "outOfSampleMetrics": {"totalTrades": 10, "sharpe": 0.4, "profitFactor": 0.85},
            },
        )
        self.assertEqual(explicit_res.status_code, 200, explicit_res.text)
        exp_data = explicit_res.json()
        self.assertEqual(exp_data["overfitRisk"]["level"], "HIGH")
        self.assertGreaterEqual(exp_data["overfitRisk"]["score"], 60)

    def test_monte_carlo_drawdown_deterministic_and_scope(self) -> None:
        market_only = self._mint_pat_headers(["read:market"], name="No Backtest")
        denied = self.client.post(
            "/api/agent/quant/monte-carlo",
            headers=market_only,
            json={"tradePnls": [100.0, -50.0, 200.0]},
        )
        self.assertEqual(denied.status_code, 403, denied.text)

        bt_headers = self._mint_pat_headers(["run:backtest"], name="MC Agent")
        payload = {
            "tradePnls": [250.0, -180.0, 420.0, -310.0, 150.0, -90.0, 300.0, -220.0],
            "initialCapital": 50000.0,
            "simulations": 500,
            "seed": 123,
        }
        res1 = self.client.post("/api/agent/quant/monte-carlo", headers=bt_headers, json=payload)
        res2 = self.client.post("/api/agent/quant/monte-carlo", headers=bt_headers, json=payload)
        self.assertEqual(res1.status_code, 200, res1.text)
        self.assertEqual(res1.json(), res2.json())

        data = res1.json()
        self.assertEqual(data["simulations"], 500)
        self.assertEqual(data["tradeCount"], 8)
        self.assertLessEqual(data["medianDrawdownPct"], data["p95DrawdownPct"])
        self.assertLessEqual(data["p95DrawdownPct"], data["p99DrawdownPct"])
        self.assertLessEqual(data["p99DrawdownPct"], data["worstDrawdownPct"])
        import json as _json
        _json.dumps(data, allow_nan=False)

    def test_param_sweep_ema_and_rsi_and_budget_caps(self) -> None:
        bt_headers = self._mint_pat_headers(["run:backtest"], name="Sweep Agent")

        # EMA crossover sweep
        ema_res = self.client.post(
            "/api/agent/quant/param-sweep",
            headers=bt_headers,
            json={
                "strategy": "ema_crossover",
                "symbol": "XAUUSD",
                "timeframe": "1h",
                "limit": 120,
                "paramGrid": {"fast": [3, 5, 8], "slow": [12, 18]},
                "scoreKey": "netProfit",
                "maxCombinations": 50,
                "timeoutSec": 5.0,
            },
        )
        self.assertEqual(ema_res.status_code, 200, ema_res.text)
        ema_data = ema_res.json()
        self.assertEqual(ema_data["strategy"], "ema_crossover")
        self.assertEqual(ema_data["evaluatedCount"], 6)
        self.assertFalse(ema_data["timedOut"])
        self.assertFalse(ema_data["truncated"])
        self.assertIsNotNone(ema_data["bestParams"])
        self.assertEqual(len(ema_data["results"]), 6)

        # RSI reversion sweep
        rsi_res = self.client.post(
            "/api/agent/quant/param-sweep",
            headers=bt_headers,
            json={
                "strategy": "rsi_reversion",
                "symbol": "XAUUSD",
                "timeframe": "1h",
                "limit": 120,
                "paramGrid": {"period": [7, 14], "oversold": [30, 35], "overbought": [65, 70]},
                "scoreKey": "sharpe",
                "maxCombinations": 4,
                "timeoutSec": 5.0,
            },
        )
        self.assertEqual(rsi_res.status_code, 200, rsi_res.text)
        rsi_data = rsi_res.json()
        self.assertEqual(rsi_data["evaluatedCount"], 4)
        self.assertTrue(rsi_data["truncated"])
        import json as _json
        _json.dumps(rsi_data, allow_nan=False)

        # Budget cap rejection (>200 combos or >15s timeout -> 422)
        over_cap = self.client.post(
            "/api/agent/quant/param-sweep",
            headers=bt_headers,
            json={
                "strategy": "ema_crossover",
                "symbol": "XAUUSD",
                "paramGrid": {"fast": [5], "slow": [15]},
                "maxCombinations": 500,
            },
        )
        self.assertEqual(over_cap.status_code, 422, over_cap.text)

        over_time = self.client.post(
            "/api/agent/quant/param-sweep",
            headers=bt_headers,
            json={
                "strategy": "ema_crossover",
                "symbol": "XAUUSD",
                "paramGrid": {"fast": [5], "slow": [15]},
                "timeoutSec": 30.0,
            },
        )
        self.assertEqual(over_time.status_code, 422, over_time.text)

    def test_portfolio_history_scope_filtering_and_owner_isolation(self) -> None:
        from zonetrading_sdk.execution.registry import ConnectorRegistry
        from zonetrading_sdk.portfolio.aggregator import PortfolioAggregator

        agg = PortfolioAggregator(ConnectorRegistry())
        alice_owner = f"user:{self.user.user_id}"
        bob_owner = f"user:{self.other_user.user_id}"

        agg.save_snapshot(
            alice_owner,
            {
                "reportingCurrency": "USD",
                "asOfMs": 1_700_000_001_000,
                "realSummary": {"netWorth": 10000.0},
                "virtualSummary": {"netWorth": 100000.0},
            },
        )
        agg.save_snapshot(
            alice_owner,
            {
                "reportingCurrency": "USD",
                "asOfMs": 1_700_000_002_000,
                "realSummary": {"netWorth": 10500.0},
                "virtualSummary": {"netWorth": 0.0},
            },
            account_key="binance:main",
        )
        agg.save_snapshot(
            bob_owner,
            {
                "reportingCurrency": "USD",
                "asOfMs": 1_700_000_003_000,
                "realSummary": {"netWorth": 99999.0},
                "virtualSummary": {"netWorth": 0.0},
            },
        )

        # Missing read:portfolio scope -> 403
        bt_only = self._mint_pat_headers(["run:backtest"], name="No Portfolio")
        denied = self.client.get("/api/agent/portfolio/history", headers=bt_only)
        self.assertEqual(denied.status_code, 403, denied.text)
        self.assertEqual(denied.json()["detail"]["code"], "agent_scope_required")

        # Valid read:portfolio scope -> sees only Alice's 2 snapshots
        pf_headers = self._mint_pat_headers(["read:portfolio"], name="Portfolio Reader")
        res = self.client.get("/api/agent/portfolio/history", headers=pf_headers)
        self.assertEqual(res.status_code, 200, res.text)
        data = res.json()
        self.assertEqual(data["count"], 2)
        self.assertEqual(len(data["snapshots"]), 2)
        self.assertTrue(all(s["ownerId"] == alice_owner for s in data["snapshots"]))

        # Filter by accountKey
        filtered = self.client.get(
            "/api/agent/portfolio/history",
            params={"accountKey": "binance:main", "limit": 10},
            headers=pf_headers,
        )
        self.assertEqual(filtered.status_code, 200, filtered.text)
        f_data = filtered.json()
        self.assertEqual(f_data["count"], 1)
        self.assertEqual(f_data["snapshots"][0]["accountKey"], "binance:main")
        self.assertEqual(f_data["snapshots"][0]["realNetWorth"], 10500.0)


if __name__ == "__main__":
    unittest.main()
