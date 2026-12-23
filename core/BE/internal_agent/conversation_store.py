"""SQLite-backed owner-isolated conversation & message store for the internal AI agent.

Uses ``BE.workspace_storage.connection()`` so all agent tables live alongside
existing workspace, proposal, risk policy, and paper trading tables.
"""

from __future__ import annotations

import json
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Iterator
from uuid import uuid4

from BE.agent_proposals import redact_secrets
from BE.workspace_storage import connection

DEFAULT_SESSION_TITLE = "New Chat"
MAX_TITLE_LENGTH = 200
VALID_ROLES: frozenset[str] = frozenset({"system", "user", "assistant", "tool"})


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _normalize_title(title: str | None) -> str:
    text = " ".join(str(title or "").split())
    if not text:
        return DEFAULT_SESSION_TITLE
    return text[:MAX_TITLE_LENGTH]


@contextmanager
def _conversation_connection() -> Iterator[Any]:
    with connection() as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS agent_conversations (
                id TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                title TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'active',
                pending_question_json TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_agent_conversations_owner_updated
                ON agent_conversations(owner_id, updated_at DESC);

            CREATE TABLE IF NOT EXISTS agent_messages (
                id TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL,
                owner_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                tool_calls_json TEXT,
                tool_call_id TEXT,
                tool_name TEXT,
                metadata_json TEXT,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_agent_messages_conv_owner
                ON agent_messages(conversation_id, owner_id, created_at ASC);
            """
        )
        cols = {
            row["name"]
            for row in db.execute("PRAGMA table_info(agent_conversations)").fetchall()
        }
        if "status" not in cols:
            db.execute(
                "ALTER TABLE agent_conversations ADD COLUMN status TEXT NOT NULL DEFAULT 'active'"
            )
        if "pending_question_json" not in cols:
            db.execute(
                "ALTER TABLE agent_conversations ADD COLUMN pending_question_json TEXT"
            )
        yield db


def _serialize_session(row: Any) -> dict[str, Any]:
    raw_pending = row["pending_question_json"] if "pending_question_json" in row.keys() else None
    pending_question = json.loads(raw_pending) if raw_pending else None
    status = row["status"] if "status" in row.keys() and row["status"] else "active"
    return {
        "id": row["id"],
        "ownerId": row["owner_id"],
        "title": row["title"],
        "status": status,
        "pendingQuestion": pending_question,
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def _serialize_message(row: Any) -> dict[str, Any]:
    tool_calls = json.loads(row["tool_calls_json"]) if row["tool_calls_json"] else None
    metadata = json.loads(row["metadata_json"]) if row["metadata_json"] else {}
    return {
        "id": row["id"],
        "conversationId": row["conversation_id"],
        "ownerId": row["owner_id"],
        "role": row["role"],
        "content": row["content"],
        "toolCalls": tool_calls,
        "toolCallId": row["tool_call_id"],
        "toolName": row["tool_name"],
        "metadata": metadata,
        "createdAt": row["created_at"],
    }


def create_session(
    owner_id: str,
    title: str | None = None,
    *,
    session_id: str | None = None,
) -> dict[str, Any]:
    """Create a new owner-scoped agent conversation session."""
    if not owner_id:
        raise ValueError("owner_id is required.")
    sid = (session_id or f"conv_{uuid4().hex[:16]}").strip()
    now = _now_iso()
    clean_title = _normalize_title(title)
    with _conversation_connection() as db:
        db.execute(
            """INSERT INTO agent_conversations(id, owner_id, title, status, pending_question_json, created_at, updated_at)
            VALUES(?, ?, ?, 'active', NULL, ?, ?)""",
            (sid, owner_id, clean_title, now, now),
        )
    return {
        "id": sid,
        "ownerId": owner_id,
        "title": clean_title,
        "status": "active",
        "pendingQuestion": None,
        "createdAt": now,
        "updatedAt": now,
    }


def get_session(owner_id: str, session_id: str) -> dict[str, Any] | None:
    """Return a conversation session only if owned by ``owner_id``."""
    with _conversation_connection() as db:
        row = db.execute(
            """SELECT id, owner_id, title, status, pending_question_json, created_at, updated_at
            FROM agent_conversations
            WHERE id=? AND owner_id=?""",
            (session_id, owner_id),
        ).fetchone()
        return _serialize_session(row) if row else None


def list_sessions(
    owner_id: str,
    *,
    limit: int = 50,
    offset: int = 0,
) -> list[dict[str, Any]]:
    """List conversations belonging to ``owner_id``, newest first."""
    safe_limit = max(1, min(200, int(limit)))
    safe_offset = max(0, int(offset))
    with _conversation_connection() as db:
        rows = db.execute(
            """SELECT id, owner_id, title, status, pending_question_json, created_at, updated_at
            FROM agent_conversations
            WHERE owner_id=?
            ORDER BY updated_at DESC, rowid DESC
            LIMIT ? OFFSET ?""",
            (owner_id, safe_limit, safe_offset),
        ).fetchall()
        return [_serialize_session(row) for row in rows]


def set_waiting_for_user(
    owner_id: str,
    session_id: str,
    pending_question: dict[str, Any],
) -> bool:
    """Mark a session as ``waiting_for_user`` with its pending clarification question."""
    now = _now_iso()
    safe_payload = redact_secrets(pending_question)
    with _conversation_connection() as db:
        cur = db.execute(
            """UPDATE agent_conversations
            SET status='waiting_for_user', pending_question_json=?, updated_at=?
            WHERE id=? AND owner_id=?""",
            (json.dumps(safe_payload, ensure_ascii=False), now, session_id, owner_id),
        )
        return cur.rowcount > 0


def clear_waiting_for_user(owner_id: str, session_id: str) -> bool:
    """Return a session to ``active`` and clear its pending clarification question."""
    now = _now_iso()
    with _conversation_connection() as db:
        cur = db.execute(
            """UPDATE agent_conversations
            SET status='active', pending_question_json=NULL, updated_at=?
            WHERE id=? AND owner_id=?""",
            (now, session_id, owner_id),
        )
        return cur.rowcount > 0


def update_session_title(owner_id: str, session_id: str, title: str) -> bool:
    """Update a conversation's title if owned by ``owner_id``."""
    clean_title = _normalize_title(title)
    now = _now_iso()
    with _conversation_connection() as db:
        cur = db.execute(
            """UPDATE agent_conversations
            SET title=?, updated_at=?
            WHERE id=? AND owner_id=?""",
            (clean_title, now, session_id, owner_id),
        )
        return cur.rowcount > 0


def delete_session(owner_id: str, session_id: str) -> bool:
    """Delete a conversation and all of its messages if owned by ``owner_id``."""
    with _conversation_connection() as db:
        cur = db.execute(
            "DELETE FROM agent_conversations WHERE id=? AND owner_id=?",
            (session_id, owner_id),
        )
        if cur.rowcount == 0:
            return False
        db.execute(
            "DELETE FROM agent_messages WHERE conversation_id=? AND owner_id=?",
            (session_id, owner_id),
        )
        return True


def append_message(
    owner_id: str,
    conversation_id: str,
    role: str,
    content: str = "",
    *,
    tool_calls: list[dict[str, Any]] | None = None,
    tool_call_id: str | None = None,
    tool_name: str | None = None,
    metadata: dict[str, Any] | None = None,
    message_id: str | None = None,
) -> dict[str, Any]:
    """Append a message to an owner-verified conversation session."""
    if role not in VALID_ROLES:
        raise ValueError(f"Unsupported message role: {role}")
    mid = (message_id or f"msg_{uuid4().hex[:16]}").strip()
    now = _now_iso()
    safe_content = str(content if content is not None else "")
    safe_tool_calls = redact_secrets(tool_calls) if tool_calls is not None else None
    safe_metadata = redact_secrets(metadata) if metadata is not None else {}
    tool_calls_json = (
        json.dumps(safe_tool_calls, ensure_ascii=False)
        if safe_tool_calls is not None
        else None
    )
    metadata_json = json.dumps(safe_metadata, ensure_ascii=False)

    with _conversation_connection() as db:
        owner_check = db.execute(
            "SELECT 1 FROM agent_conversations WHERE id=? AND owner_id=?",
            (conversation_id, owner_id),
        ).fetchone()
        if not owner_check:
            raise KeyError(
                f"Conversation '{conversation_id}' not found for owner '{owner_id}'."
            )
        db.execute(
            """INSERT INTO agent_messages(
                id, conversation_id, owner_id, role, content,
                tool_calls_json, tool_call_id, tool_name, metadata_json, created_at
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                mid,
                conversation_id,
                owner_id,
                role,
                safe_content,
                tool_calls_json,
                tool_call_id,
                tool_name,
                metadata_json,
                now,
            ),
        )
        db.execute(
            "UPDATE agent_conversations SET updated_at=? WHERE id=? AND owner_id=?",
            (now, conversation_id, owner_id),
        )

    return {
        "id": mid,
        "conversationId": conversation_id,
        "ownerId": owner_id,
        "role": role,
        "content": safe_content,
        "toolCalls": safe_tool_calls,
        "toolCallId": tool_call_id,
        "toolName": tool_name,
        "metadata": safe_metadata,
        "createdAt": now,
    }


def list_messages(
    owner_id: str,
    conversation_id: str,
    *,
    limit: int | None = None,
) -> list[dict[str, Any]]:
    """Return ordered messages for a conversation owned by ``owner_id``."""
    with _conversation_connection() as db:
        owner_check = db.execute(
            "SELECT 1 FROM agent_conversations WHERE id=? AND owner_id=?",
            (conversation_id, owner_id),
        ).fetchone()
        if not owner_check:
            return []
        if limit is not None:
            safe_limit = max(1, int(limit))
            rows = db.execute(
                """SELECT id, conversation_id, owner_id, role, content,
                          tool_calls_json, tool_call_id, tool_name, metadata_json, created_at
                FROM agent_messages
                WHERE conversation_id=? AND owner_id=?
                ORDER BY created_at ASC, rowid ASC
                LIMIT ?""",
                (conversation_id, owner_id, safe_limit),
            ).fetchall()
        else:
            rows = db.execute(
                """SELECT id, conversation_id, owner_id, role, content,
                          tool_calls_json, tool_call_id, tool_name, metadata_json, created_at
                FROM agent_messages
                WHERE conversation_id=? AND owner_id=?
                ORDER BY created_at ASC, rowid ASC""",
                (conversation_id, owner_id),
            ).fetchall()
        return [_serialize_message(row) for row in rows]


def to_llm_messages(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Convert persisted message records into OpenAI-compatible chat message dicts."""
    converted: list[dict[str, Any]] = []
    for rec in records:
        msg: dict[str, Any] = {
            "role": rec["role"],
            "content": rec.get("content", ""),
        }
        if rec.get("toolCalls"):
            msg["tool_calls"] = rec["toolCalls"]
        if rec.get("toolCallId"):
            msg["tool_call_id"] = rec["toolCallId"]
        if rec.get("toolName"):
            msg["name"] = rec["toolName"]
        converted.append(msg)
    return converted


class ConversationStore:
    """Object-oriented facade over the SQLite conversation store functions."""

    def create_session(
        self,
        owner_id: str,
        title: str | None = None,
        *,
        session_id: str | None = None,
    ) -> dict[str, Any]:
        return create_session(owner_id, title=title, session_id=session_id)

    def get_session(self, owner_id: str, session_id: str) -> dict[str, Any] | None:
        return get_session(owner_id, session_id)

    def list_sessions(
        self, owner_id: str, *, limit: int = 50, offset: int = 0
    ) -> list[dict[str, Any]]:
        return list_sessions(owner_id, limit=limit, offset=offset)

    def update_session_title(self, owner_id: str, session_id: str, title: str) -> bool:
        return update_session_title(owner_id, session_id, title)

    def set_waiting_for_user(
        self, owner_id: str, session_id: str, pending_question: dict[str, Any]
    ) -> bool:
        return set_waiting_for_user(owner_id, session_id, pending_question)

    def clear_waiting_for_user(self, owner_id: str, session_id: str) -> bool:
        return clear_waiting_for_user(owner_id, session_id)

    def delete_session(self, owner_id: str, session_id: str) -> bool:
        return delete_session(owner_id, session_id)

    def append_message(
        self,
        owner_id: str,
        conversation_id: str,
        role: str,
        content: str = "",
        *,
        tool_calls: list[dict[str, Any]] | None = None,
        tool_call_id: str | None = None,
        tool_name: str | None = None,
        metadata: dict[str, Any] | None = None,
        message_id: str | None = None,
    ) -> dict[str, Any]:
        return append_message(
            owner_id,
            conversation_id,
            role,
            content,
            tool_calls=tool_calls,
            tool_call_id=tool_call_id,
            tool_name=tool_name,
            metadata=metadata,
            message_id=message_id,
        )

    def list_messages(
        self, owner_id: str, conversation_id: str, *, limit: int | None = None
    ) -> list[dict[str, Any]]:
        return list_messages(owner_id, conversation_id, limit=limit)
