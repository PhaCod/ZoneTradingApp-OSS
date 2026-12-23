"""Unit tests for BE.agent_proposals (lifecycle, expiry, audit redaction) and trade_journal actor fields."""

from __future__ import annotations

import os
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import Mock, patch

from fastapi import HTTPException
from pydantic import ValidationError

from BE import agent_proposals, agent_risk, trade_journal
from BE.workspace_storage import connection


class AgentProposalTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        patcher = patch.dict(
            os.environ,
            {"OPENCHARTS_USERS_DB": os.path.join(self.directory.name, "prop.sqlite3")},
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    def _live_order_payload(self, **overrides):
        return {
            "targetInstanceId": "default",
            "symbol": "XAUUSD",
            "side": "BUY",
            "orderKind": "LIMIT",
            "quantity": 0.2,
            "price": 2642.5,
            "stopLoss": 2634.0,
            "takeProfit": 2665.0,
            **overrides,
        }

    def test_create_list_get_and_risk_rejection(self) -> None:
        proposal = agent_proposals.create_proposal(
            "user-1",
            kind="live_order",
            title="Buy 0.20 XAUUSD on H1 OB",
            rationale="H4 bullish BOS + H1 OB",
            payload=self._live_order_payload(),
            token_id="tok_abc123",
        )
        self.assertTrue(proposal["id"].startswith("prop_"))
        self.assertEqual(proposal["status"], "pending")
        self.assertEqual(proposal["tokenId"], "tok_abc123")
        self.assertTrue(proposal["riskCheck"]["passed"])

        fetched = agent_proposals.get_proposal("user-1", proposal["id"])
        self.assertEqual(fetched["id"], proposal["id"])

        # Owner isolation.
        with self.assertRaises(HTTPException) as ctx:
            agent_proposals.get_proposal("user-2", proposal["id"])
        self.assertEqual(ctx.exception.status_code, 404)

        # Hard risk violation -> 422 agent_risk_rejected.
        with self.assertRaises(HTTPException) as ctx:
            agent_proposals.create_proposal(
                "user-1",
                kind="live_order",
                title="Oversized order",
                rationale="Too big",
                payload=self._live_order_payload(quantity=5.0, stopLoss=None),
                token_id="tok_abc123",
            )
        self.assertEqual(ctx.exception.status_code, 422)
        self.assertEqual(ctx.exception.detail["code"], "agent_risk_rejected")
        self.assertGreaterEqual(len(ctx.exception.detail["violations"]), 2)

        # Portfolio adjustment with update_copy_route works.
        adj = agent_proposals.create_proposal(
            "user-1",
            kind="portfolio_adjustment",
            title="Reduce copy route sizing",
            rationale="High volatility event",
            payload={
                "targetAccount": "live",
                "changes": [
                    {
                        "action": "update_copy_route",
                        "sourceInstanceId": "default",
                        "targetInstanceIds": ["acc1", "acc2"],
                        "lotMultiplier": 0.5,
                        "enabled": True,
                    }
                ],
            },
            token_id="tok_abc123",
        )
        self.assertEqual(adj["kind"], "portfolio_adjustment")
        listed = agent_proposals.list_proposals("user-1", status="pending")
        self.assertEqual(len(listed), 2)

    def test_approve_reject_human_only_and_risk_recheck(self) -> None:
        proposal = agent_proposals.create_proposal(
            "user-1",
            kind="live_order",
            title="Buy XAUUSD",
            rationale="Setup",
            payload=self._live_order_payload(quantity=0.5),
            token_id="tok_1",
        )

        # Agent cannot approve or reject.
        with self.assertRaises(HTTPException) as ctx:
            agent_proposals.approve_proposal(
                "user-1", proposal["id"], decided_by="tok_1", is_agent=True
            )
        self.assertEqual(ctx.exception.status_code, 403)
        self.assertEqual(ctx.exception.detail["code"], "human_session_required")

        with self.assertRaises(HTTPException) as ctx:
            agent_proposals.reject_proposal(
                "user-1", proposal["id"], decided_by="tok_1", is_agent=True
            )
        self.assertEqual(ctx.exception.status_code, 403)
        self.assertEqual(ctx.exception.detail["code"], "human_session_required")

        # Tightening Risk Policy before approval causes Risk Gate re-check to reject.
        agent_risk.save_policy("user-1", {"max_lot": 0.25})
        with self.assertRaises(HTTPException) as ctx:
            agent_proposals.approve_proposal(
                "user-1", proposal["id"], decided_by="user-1", note="Trying"
            )
        self.assertEqual(ctx.exception.status_code, 422)
        self.assertEqual(ctx.exception.detail["code"], "agent_risk_rejected")

        # Restore max_lot; allow_live_execution is still False -> executor MUST NOT be called.
        agent_risk.save_policy("user-1", {"max_lot": 1.0, "allow_live_execution": False})
        executor = Mock(return_value={"executed": True})
        approved = agent_proposals.approve_proposal(
            "user-1",
            proposal["id"],
            decided_by="user-1",
            note="Looks good",
            executor=executor,
        )
        self.assertEqual(approved["status"], "approved")
        self.assertEqual(approved["decidedBy"], "user-1")
        self.assertEqual(approved["decisionNote"], "Looks good")
        self.assertFalse(approved["executionResult"]["executed"])
        executor.assert_not_called()

        # Cannot approve twice.
        with self.assertRaises(HTTPException) as ctx:
            agent_proposals.approve_proposal("user-1", proposal["id"], decided_by="user-1")
        self.assertEqual(ctx.exception.status_code, 409)
        self.assertEqual(ctx.exception.detail["code"], "proposal_already_decided")

    def test_auto_expiry_and_reject_expired(self) -> None:
        proposal = agent_proposals.create_proposal(
            "user-1",
            kind="live_order",
            title="Expiring setup",
            rationale="Short window",
            payload=self._live_order_payload(),
            token_id="tok_1",
        )
        past = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
        with connection() as db:
            db.execute(
                "UPDATE agent_proposals SET expires_at=? WHERE id=?",
                (past, proposal["id"]),
            )

        # Attempting to approve an expired proposal returns 409 proposal_expired.
        with self.assertRaises(HTTPException) as ctx:
            agent_proposals.approve_proposal("user-1", proposal["id"], decided_by="user-1")
        self.assertEqual(ctx.exception.status_code, 409)
        self.assertEqual(ctx.exception.detail["code"], "proposal_expired")

        # Reading it shows status="expired".
        fetched = agent_proposals.get_proposal("user-1", proposal["id"])
        self.assertEqual(fetched["status"], "expired")

    def test_audit_log_redacts_secrets(self) -> None:
        entry = agent_proposals.record_audit(
            "user-1",
            actor_type="agent",
            actor_id="tok_abc123",
            action="test.action",
            resource_id="res_1",
            request_summary={
                "tokenId": "tok_abc123",
                "authorization": "Bearer zt_pat_abc_supersecret",
                "mt5_password": "my-live-password",
                "nested": {"GROQ_API_KEY": "gsk_12345", "raw": "zt_pat_123_xyz"},
            },
            response_summary={"jwt_secret": "topsecret", "ok": True},
        )
        self.assertEqual(entry["requestSummary"]["tokenId"], "tok_abc123")
        self.assertEqual(entry["requestSummary"]["authorization"], "[REDACTED]")
        self.assertEqual(entry["requestSummary"]["mt5_password"], "[REDACTED]")
        self.assertEqual(entry["requestSummary"]["nested"]["GROQ_API_KEY"], "[REDACTED]")
        self.assertEqual(entry["requestSummary"]["nested"]["raw"], "[REDACTED]")
        self.assertEqual(entry["responseSummary"]["jwt_secret"], "[REDACTED]")
        self.assertTrue(entry["responseSummary"]["ok"])

        rows = agent_proposals.list_audit("user-1", actor_type="agent")
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["id"], entry["id"])

    def test_trade_journal_actor_fields(self) -> None:
        human_entry = trade_journal.JournalWrite(accountId="paper-1", symbolName="XAUUSD")
        self.assertEqual(human_entry.actor_type, "human")
        self.assertIsNone(human_entry.actor_id)

        agent_entry = trade_journal.JournalWrite(
            accountId="paper-1",
            symbolName="XAUUSD",
            actor_type="agent",
            actor_id="tok_abc123",
        )
        self.assertEqual(agent_entry.actor_type, "agent")
        self.assertEqual(agent_entry.actor_id, "tok_abc123")

        with self.assertRaises(ValidationError):
            trade_journal.JournalWrite(accountId="paper-1", actor_type="bot")


if __name__ == "__main__":
    unittest.main()
