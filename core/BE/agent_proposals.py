"""Human-in-the-loop Proposal lifecycle and append-only Audit Trail for AI Agents.

Implements Contract Sections 3.2, 3.3, and 3.4:
- SQLite tables ``agent_proposals`` and ``agent_audit_log`` (via
  ``BE.workspace_storage.connection()``).
- Proposals support ``kind="live_order"`` and ``kind="portfolio_adjustment"``
  (including ``update_copy_route``).
- Risk Gate runs on creation (422 ``agent_risk_rejected`` on hard violation) and
  again on human approval.
- Pending proposals auto-expire when ``expiresAt <= now``; attempting to approve
  or reject an expired proposal returns ``409 proposal_expired``.
- Only human sessions may approve or reject proposals (``403 human_session_required``
  if called by an agent).
- All audit entries redact secret-looking keys and token values before storage.
"""

from __future__ import annotations

import json
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Iterator
from uuid import uuid4

from fastapi import HTTPException

from BE import agent_auth, agent_risk
from BE.workspace_storage import connection

PROPOSAL_KINDS: frozenset[str] = frozenset({"live_order", "portfolio_adjustment"})
PROPOSAL_STATUSES: frozenset[str] = frozenset(
    {"pending", "approved", "rejected", "expired"}
)
ACTOR_TYPES: frozenset[str] = frozenset({"agent", "human"})

DEFAULT_EXPIRES_IN_MINUTES = 15
MIN_EXPIRES_IN_MINUTES = 1
MAX_EXPIRES_IN_MINUTES = 1440  # 24h
MAX_TITLE_LENGTH = 200
MAX_RATIONALE_LENGTH = 4000
MAX_NOTE_LENGTH = 1000

PROPOSAL_NOT_FOUND = "proposal_not_found"
PROPOSAL_EXPIRED = "proposal_expired"
PROPOSAL_ALREADY_DECIDED = "proposal_already_decided"
INVALID_PROPOSAL = "invalid_proposal"

_SAFE_AUDIT_KEYS: frozenset[str] = frozenset(
    {
        "tokenid",
        "token_id",
        "tokenname",
        "token_name",
        "tokencount",
        "token_count",
        "max_tokens",
        "maxtokens",
    }
)

_SENSITIVE_KEY_PARTS: tuple[str, ...] = (
    "secret",
    "password",
    "passwd",
    "api_key",
    "apikey",
    "authorization",
    "private_key",
    "credential",
    "cookie",
    "token",
    "bearer",
    "jwt",
    "key_material",
    "access_key",
)

_SENSITIVE_VALUE_PREFIXES: tuple[str, ...] = (
    "zt_pat_",
    "Bearer ",
    "bearer ",
    "gsk_",
    "sk-",
)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat()


def _parse_iso(value: str) -> datetime:
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def redact_secrets(value: Any) -> Any:
    """Recursively redact secret-looking keys and token-like values."""

    if isinstance(value, dict):
        cleaned: dict[str, Any] = {}
        for key, item in value.items():
            key_str = str(key)
            key_lower = key_str.lower()
            if key_lower not in _SAFE_AUDIT_KEYS and any(
                part in key_lower for part in _SENSITIVE_KEY_PARTS
            ):
                cleaned[key_str] = "[REDACTED]"
            else:
                cleaned[key_str] = redact_secrets(item)
        return cleaned
    if isinstance(value, list):
        return [redact_secrets(item) for item in value]
    if isinstance(value, tuple):
        return [redact_secrets(item) for item in value]
    if isinstance(value, str):
        stripped = value.strip()
        if any(stripped.startswith(prefix) for prefix in _SENSITIVE_VALUE_PREFIXES):
            return "[REDACTED]"
        if "zt_pat_" in stripped:
            return "[REDACTED]"
        return value
    return value


@contextmanager
def _proposal_connection() -> Iterator[Any]:
    with connection() as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS agent_proposals (
                id TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                token_id TEXT,
                kind TEXT NOT NULL,
                status TEXT NOT NULL,
                title TEXT NOT NULL,
                rationale TEXT NOT NULL,
                payload TEXT NOT NULL,
                risk_check TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                created_at TEXT NOT NULL,
                decided_at TEXT,
                decided_by TEXT,
                decision_note TEXT,
                execution_result TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_agent_proposals_owner_status
                ON agent_proposals(owner_id, status, created_at DESC);

            CREATE TABLE IF NOT EXISTS agent_audit_log (
                id TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                actor_type TEXT NOT NULL,
                actor_id TEXT NOT NULL,
                action TEXT NOT NULL,
                resource_id TEXT,
                status TEXT NOT NULL,
                request_summary TEXT NOT NULL,
                response_summary TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_agent_audit_owner_created
                ON agent_audit_log(owner_id, created_at DESC);
            """
        )
        yield db


def _serialize_proposal(row: Any, *, status_override: str | None = None) -> dict[str, Any]:
    return {
        "id": row["id"],
        "ownerId": row["owner_id"],
        "tokenId": row["token_id"],
        "kind": row["kind"],
        "status": status_override or row["status"],
        "title": row["title"],
        "rationale": row["rationale"],
        "payload": json.loads(row["payload"]),
        "riskCheck": json.loads(row["risk_check"]),
        "expiresAt": row["expires_at"],
        "createdAt": row["created_at"],
        "decidedAt": row["decided_at"],
        "decidedBy": row["decided_by"],
        "decisionNote": row["decision_note"],
        "executionResult": (
            json.loads(row["execution_result"]) if row["execution_result"] else None
        ),
    }


def _serialize_audit(row: Any) -> dict[str, Any]:
    return {
        "id": row["id"],
        "ownerId": row["owner_id"],
        "actor_type": row["actor_type"],
        "actor_id": row["actor_id"],
        "action": row["action"],
        "resourceId": row["resource_id"],
        "status": row["status"],
        "requestSummary": json.loads(row["request_summary"]),
        "responseSummary": json.loads(row["response_summary"]),
        "createdAt": row["created_at"],
    }


def _write_audit_row(
    db: Any,
    owner_id: str,
    *,
    actor_type: str,
    actor_id: str,
    action: str,
    status: str = "ok",
    resource_id: str | None = None,
    request_summary: dict[str, Any] | None = None,
    response_summary: dict[str, Any] | None = None,
) -> dict[str, Any]:
    if actor_type not in ACTOR_TYPES:
        raise HTTPException(
            422,
            {
                "code": "invalid_actor_type",
                "message": "actor_type must be 'agent' or 'human'.",
            },
        )
    audit_id = f"aud_{uuid4().hex[:16]}"
    created_at = _iso(_now())
    clean_req = redact_secrets(request_summary or {})
    clean_res = redact_secrets(response_summary or {})
    db.execute(
        """INSERT INTO agent_audit_log(
            id, owner_id, actor_type, actor_id, action, resource_id,
            status, request_summary, response_summary, created_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            audit_id,
            owner_id,
            actor_type,
            str(actor_id),
            str(action),
            resource_id,
            str(status),
            json.dumps(clean_req, allow_nan=False),
            json.dumps(clean_res, allow_nan=False),
            created_at,
        ),
    )
    return {
        "id": audit_id,
        "ownerId": owner_id,
        "actor_type": actor_type,
        "actor_id": str(actor_id),
        "action": str(action),
        "resourceId": resource_id,
        "status": str(status),
        "requestSummary": clean_req,
        "responseSummary": clean_res,
        "createdAt": created_at,
    }


def record_audit(
    owner_id: str,
    *,
    actor_type: str,
    actor_id: str,
    action: str,
    status: str = "ok",
    resource_id: str | None = None,
    request_summary: dict[str, Any] | None = None,
    response_summary: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Append an audit log entry for ``owner_id`` with secret redaction."""

    with _proposal_connection() as db:
        return _write_audit_row(
            db,
            owner_id,
            actor_type=actor_type,
            actor_id=actor_id,
            action=action,
            status=status,
            resource_id=resource_id,
            request_summary=request_summary,
            response_summary=response_summary,
        )


def list_audit(
    owner_id: str,
    *,
    limit: int = 100,
    offset: int = 0,
    action: str | None = None,
    actor_type: str | None = None,
) -> list[dict[str, Any]]:
    """List append-only audit rows for ``owner_id`` (newest first)."""

    safe_limit = max(1, min(int(limit), 500))
    safe_offset = max(0, int(offset))
    clauses = ["owner_id=?"]
    params: list[Any] = [owner_id]
    if action:
        clauses.append("action=?")
        params.append(action)
    if actor_type:
        clauses.append("actor_type=?")
        params.append(actor_type)
    where = " AND ".join(clauses)
    params.extend([safe_limit, safe_offset])
    with _proposal_connection() as db:
        rows = db.execute(
            f"SELECT * FROM agent_audit_log WHERE {where} ORDER BY created_at DESC LIMIT ? OFFSET ?",
            params,
        ).fetchall()
    return [_serialize_audit(row) for row in rows]


def _evaluate_proposal_risk(
    policy: agent_risk.RiskPolicy,
    kind: str,
    payload: dict[str, Any],
    *,
    open_positions_count: int = 0,
    daily_drawdown_pct: float = 0.0,
) -> dict[str, Any]:
    if kind == "live_order":
        return agent_risk.evaluate_live_order(
            policy,
            payload,
            open_positions_count=open_positions_count,
            daily_drawdown_pct=daily_drawdown_pct,
            for_execution=False,
        )
    return agent_risk.evaluate_portfolio_adjustment(
        policy,
        payload,
        open_positions_count=open_positions_count,
        daily_drawdown_pct=daily_drawdown_pct,
    )


def _expire_pending_rows(db: Any, owner_id: str, now: datetime) -> None:
    rows = db.execute(
        "SELECT id, expires_at FROM agent_proposals WHERE owner_id=? AND status='pending'",
        (owner_id,),
    ).fetchall()
    expired_ids = [
        row["id"] for row in rows if _parse_iso(row["expires_at"]) <= now
    ]
    for proposal_id in expired_ids:
        db.execute(
            "UPDATE agent_proposals SET status='expired' WHERE id=? AND status='pending'",
            (proposal_id,),
        )


def _expire_single_if_needed(db: Any, row: Any, now: datetime) -> str:
    status = str(row["status"])
    if status == "pending" and _parse_iso(row["expires_at"]) <= now:
        db.execute(
            "UPDATE agent_proposals SET status='expired' WHERE id=? AND status='pending'",
            (row["id"],),
        )
        return "expired"
    return status


def create_proposal(
    owner_id: str,
    *,
    kind: str,
    title: str,
    rationale: str,
    payload: dict[str, Any],
    token_id: str | None = None,
    actor_type: str | None = None,
    expires_in_minutes: int = DEFAULT_EXPIRES_IN_MINUTES,
    open_positions_count: int = 0,
    daily_drawdown_pct: float = 0.0,
) -> dict[str, Any]:
    """Create a pending proposal after running the server-side Risk Gate."""

    if kind not in PROPOSAL_KINDS:
        raise HTTPException(
            422,
            {
                "code": INVALID_PROPOSAL,
                "message": f"Unsupported proposal kind '{kind}'.",
            },
        )
    clean_title = " ".join(str(title or "").split())
    if not clean_title or len(clean_title) > MAX_TITLE_LENGTH:
        raise HTTPException(
            422,
            {
                "code": INVALID_PROPOSAL,
                "message": f"title must be 1..{MAX_TITLE_LENGTH} characters.",
            },
        )
    clean_rationale = str(rationale or "").strip()
    if len(clean_rationale) > MAX_RATIONALE_LENGTH:
        raise HTTPException(
            422,
            {
                "code": INVALID_PROPOSAL,
                "message": f"rationale exceeds {MAX_RATIONALE_LENGTH} characters.",
            },
        )
    if not isinstance(payload, dict):
        raise HTTPException(
            422,
            {
                "code": INVALID_PROPOSAL,
                "message": "payload must be a JSON object.",
            },
        )
    if (
        isinstance(expires_in_minutes, bool)
        or not isinstance(expires_in_minutes, int)
        or not (MIN_EXPIRES_IN_MINUTES <= expires_in_minutes <= MAX_EXPIRES_IN_MINUTES)
    ):
        raise HTTPException(
            422,
            {
                "code": INVALID_PROPOSAL,
                "message": f"expiresInMinutes must be between {MIN_EXPIRES_IN_MINUTES} and {MAX_EXPIRES_IN_MINUTES}.",
            },
        )

    policy = agent_risk.get_policy(owner_id)
    risk_check = _evaluate_proposal_risk(
        policy,
        kind,
        payload,
        open_positions_count=open_positions_count,
        daily_drawdown_pct=daily_drawdown_pct,
    )

    resolved_actor_type = actor_type or ("agent" if token_id else "human")
    resolved_actor_id = token_id or owner_id
    req_summary = {
        "kind": kind,
        "title": clean_title,
        "symbol": payload.get("symbol"),
        "quantity": payload.get("quantity"),
    }

    if not risk_check["passed"]:
        record_audit(
            owner_id,
            actor_type=resolved_actor_type,
            actor_id=resolved_actor_id,
            action="proposal.create",
            status="rejected",
            request_summary=req_summary,
            response_summary={
                "code": agent_auth.AGENT_RISK_REJECTED,
                "violations": risk_check["violations"],
            },
        )
        raise agent_auth.agent_http_error(
            422,
            agent_auth.AGENT_RISK_REJECTED,
            "Proposal rejected by Risk Gate.",
            violations=risk_check["violations"],
        )

    proposal_id = f"prop_{uuid4().hex[:16]}"
    now = _now()
    created_at = _iso(now)
    expires_at = _iso(now + timedelta(minutes=expires_in_minutes))

    with _proposal_connection() as db:
        db.execute(
            """INSERT INTO agent_proposals(
                id, owner_id, token_id, kind, status, title, rationale,
                payload, risk_check, expires_at, created_at,
                decided_at, decided_by, decision_note, execution_result
            ) VALUES(?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL)""",
            (
                proposal_id,
                owner_id,
                token_id,
                kind,
                clean_title,
                clean_rationale,
                json.dumps(payload, allow_nan=False),
                json.dumps(risk_check, allow_nan=False),
                expires_at,
                created_at,
            ),
        )
        _write_audit_row(
            db,
            owner_id,
            actor_type=resolved_actor_type,
            actor_id=resolved_actor_id,
            action="proposal.create",
            resource_id=proposal_id,
            status="ok",
            request_summary=req_summary,
            response_summary={
                "proposalStatus": "pending",
                "riskPassed": True,
                "warningCount": len(risk_check["warnings"]),
            },
        )
        row = db.execute(
            "SELECT * FROM agent_proposals WHERE id=?", (proposal_id,)
        ).fetchone()
    return _serialize_proposal(row)


def list_proposals(
    owner_id: str,
    *,
    status: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> list[dict[str, Any]]:
    """List proposals for ``owner_id`` after auto-expiring overdue pending rows."""

    if status is not None and status not in PROPOSAL_STATUSES:
        raise HTTPException(
            422,
            {
                "code": INVALID_PROPOSAL,
                "message": f"Invalid proposal status filter '{status}'.",
            },
        )
    safe_limit = max(1, min(int(limit), 200))
    safe_offset = max(0, int(offset))
    now = _now()
    with _proposal_connection() as db:
        _expire_pending_rows(db, owner_id, now)
        if status:
            rows = db.execute(
                """SELECT * FROM agent_proposals
                WHERE owner_id=? AND status=?
                ORDER BY created_at DESC LIMIT ? OFFSET ?""",
                (owner_id, status, safe_limit, safe_offset),
            ).fetchall()
        else:
            rows = db.execute(
                """SELECT * FROM agent_proposals
                WHERE owner_id=?
                ORDER BY created_at DESC LIMIT ? OFFSET ?""",
                (owner_id, safe_limit, safe_offset),
            ).fetchall()
    return [_serialize_proposal(row) for row in rows]


def get_proposal(owner_id: str, proposal_id: str) -> dict[str, Any]:
    """Fetch a single proposal, auto-expiring it if ``expiresAt <= now``."""

    now = _now()
    with _proposal_connection() as db:
        row = db.execute(
            "SELECT * FROM agent_proposals WHERE owner_id=? AND id=?",
            (owner_id, proposal_id),
        ).fetchone()
        if row is None:
            raise HTTPException(
                404,
                {
                    "code": PROPOSAL_NOT_FOUND,
                    "message": "Proposal not found.",
                    "proposalId": proposal_id,
                },
            )
        effective_status = _expire_single_if_needed(db, row, now)
        return _serialize_proposal(row, status_override=effective_status)


def approve_proposal(
    owner_id: str,
    proposal_id: str,
    *,
    decided_by: str,
    note: str | None = None,
    is_agent: bool = False,
    open_positions_count: int = 0,
    daily_drawdown_pct: float = 0.0,
    executor: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Approve a pending proposal (human session only; re-runs Risk Gate)."""

    if is_agent:
        raise agent_auth.agent_http_error(403, agent_auth.HUMAN_SESSION_REQUIRED)

    clean_note = str(note).strip()[:MAX_NOTE_LENGTH] if note is not None else None
    now = _now()

    with _proposal_connection() as db:
        row = db.execute(
            "SELECT * FROM agent_proposals WHERE owner_id=? AND id=?",
            (owner_id, proposal_id),
        ).fetchone()
        if row is None:
            raise HTTPException(
                404,
                {
                    "code": PROPOSAL_NOT_FOUND,
                    "message": "Proposal not found.",
                    "proposalId": proposal_id,
                },
            )
        effective_status = _expire_single_if_needed(db, row, now)
        if effective_status == "expired":
            db.commit()
            raise HTTPException(
                409,
                {
                    "code": PROPOSAL_EXPIRED,
                    "message": "Proposal has expired and cannot be approved.",
                    "proposalId": proposal_id,
                },
            )
        if effective_status != "pending":
            raise HTTPException(
                409,
                {
                    "code": PROPOSAL_ALREADY_DECIDED,
                    "message": f"Proposal is already {effective_status}.",
                    "proposalId": proposal_id,
                    "status": effective_status,
                },
            )

        payload = json.loads(row["payload"])
        kind = str(row["kind"])

    # Re-run Risk Gate against current policy before committing approval.
    policy = agent_risk.get_policy(owner_id)
    risk_check = _evaluate_proposal_risk(
        policy,
        kind,
        payload,
        open_positions_count=open_positions_count,
        daily_drawdown_pct=daily_drawdown_pct,
    )
    if not risk_check["passed"]:
        record_audit(
            owner_id,
            actor_type="human",
            actor_id=decided_by,
            action="proposal.approve",
            resource_id=proposal_id,
            status="rejected",
            request_summary={"note": clean_note},
            response_summary={
                "code": agent_auth.AGENT_RISK_REJECTED,
                "violations": risk_check["violations"],
            },
        )
        raise agent_auth.agent_http_error(
            422,
            agent_auth.AGENT_RISK_REJECTED,
            "Proposal rejected by Risk Gate on approval.",
            violations=risk_check["violations"],
        )

    execution_result: dict[str, Any]
    if executor is not None and (kind != "live_order" or policy.allow_live_execution):
        proposal_snapshot = {
            "id": proposal_id,
            "ownerId": owner_id,
            "kind": kind,
            "payload": payload,
            "riskCheck": risk_check,
        }
        execution_result = executor(proposal_snapshot)
    else:
        reason = (
            "live_execution_disabled"
            if (kind == "live_order" and not policy.allow_live_execution)
            else "no_executor_wired"
        )
        execution_result = {"executed": False, "reason": reason}

    decided_at = _iso(_now())
    with _proposal_connection() as db:
        updated = db.execute(
            """UPDATE agent_proposals
            SET status='approved', decided_at=?, decided_by=?, decision_note=?,
                risk_check=?, execution_result=?
            WHERE owner_id=? AND id=? AND status='pending'""",
            (
                decided_at,
                decided_by,
                clean_note,
                json.dumps(risk_check, allow_nan=False),
                json.dumps(execution_result, allow_nan=False),
                owner_id,
                proposal_id,
            ),
        )
        if updated.rowcount == 0:
            raise HTTPException(
                409,
                {
                    "code": PROPOSAL_ALREADY_DECIDED,
                    "message": "Proposal state changed concurrently.",
                    "proposalId": proposal_id,
                },
            )
        _write_audit_row(
            db,
            owner_id,
            actor_type="human",
            actor_id=decided_by,
            action="proposal.approve",
            resource_id=proposal_id,
            status="ok",
            request_summary={"note": clean_note},
            response_summary={
                "proposalStatus": "approved",
                "executed": bool(execution_result.get("executed")),
            },
        )
        row = db.execute(
            "SELECT * FROM agent_proposals WHERE owner_id=? AND id=?",
            (owner_id, proposal_id),
        ).fetchone()
    return _serialize_proposal(row)


def reject_proposal(
    owner_id: str,
    proposal_id: str,
    *,
    decided_by: str,
    note: str | None = None,
    is_agent: bool = False,
) -> dict[str, Any]:
    """Reject a pending proposal (human session only)."""

    if is_agent:
        raise agent_auth.agent_http_error(403, agent_auth.HUMAN_SESSION_REQUIRED)

    clean_note = str(note).strip()[:MAX_NOTE_LENGTH] if note is not None else None
    now = _now()
    decided_at = _iso(now)

    with _proposal_connection() as db:
        row = db.execute(
            "SELECT * FROM agent_proposals WHERE owner_id=? AND id=?",
            (owner_id, proposal_id),
        ).fetchone()
        if row is None:
            raise HTTPException(
                404,
                {
                    "code": PROPOSAL_NOT_FOUND,
                    "message": "Proposal not found.",
                    "proposalId": proposal_id,
                },
            )
        effective_status = _expire_single_if_needed(db, row, now)
        if effective_status == "expired":
            db.commit()
            raise HTTPException(
                409,
                {
                    "code": PROPOSAL_EXPIRED,
                    "message": "Proposal has expired.",
                    "proposalId": proposal_id,
                },
            )
        if effective_status != "pending":
            raise HTTPException(
                409,
                {
                    "code": PROPOSAL_ALREADY_DECIDED,
                    "message": f"Proposal is already {effective_status}.",
                    "proposalId": proposal_id,
                    "status": effective_status,
                },
            )

        db.execute(
            """UPDATE agent_proposals
            SET status='rejected', decided_at=?, decided_by=?, decision_note=?
            WHERE owner_id=? AND id=? AND status='pending'""",
            (decided_at, decided_by, clean_note, owner_id, proposal_id),
        )
        _write_audit_row(
            db,
            owner_id,
            actor_type="human",
            actor_id=decided_by,
            action="proposal.reject",
            resource_id=proposal_id,
            status="ok",
            request_summary={"note": clean_note},
            response_summary={"proposalStatus": "rejected"},
        )
        row = db.execute(
            "SELECT * FROM agent_proposals WHERE owner_id=? AND id=?",
            (owner_id, proposal_id),
        ).fetchone()
    return _serialize_proposal(row)
