"""Launcher <-> worker IPC: JSON messages over ``multiprocessing.connection``.

The launcher listens on ``127.0.0.1`` (ephemeral port) with a random per-worker
authkey (HMAC challenge in both directions). Payloads are JSON, never pickles,
so neither side unpickles data from the other.

Request:  ``{"id": n, "method": str, "params": {...}}``
Response: ``{"id": n, "ok": true, "result": ...}`` or
          ``{"id": n, "ok": false, "error": {"code": str, "message": str}}``
"""

from __future__ import annotations

import datetime as _dt
import json
import math
from types import SimpleNamespace
from typing import Any

AUTHKEY_ENV = "ZONETRADING_WORKER_AUTHKEY"
WORKER_FLAG = "--mt5-worker"
MAX_MESSAGE = 64 * 1024 * 1024


def to_plain(value: Any) -> Any:
    """MT5 namedtuples, numpy arrays/scalars and datetimes to JSON values."""

    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if hasattr(value, "_asdict"):
        return {key: to_plain(item) for key, item in value._asdict().items()}
    # UtcMt5 normalizes native MT5 structseq records to SimpleNamespace:
    # they expose _asdict but do not implement namedtuple's _replace. Preserve
    # those normalized fields instead of sending repr(namespace(...)) to Core.
    if isinstance(value, SimpleNamespace):
        return {key: to_plain(item) for key, item in vars(value).items()}
    if isinstance(value, dict):
        return {str(key): to_plain(item) for key, item in value.items()}
    dtype = getattr(value, "dtype", None)
    if dtype is not None and getattr(dtype, "names", None):
        names = dtype.names
        return [{name: to_plain(row[name]) for name in names} for row in value]
    if hasattr(value, "tolist"):
        return to_plain(value.tolist())
    if isinstance(value, (list, tuple, set, frozenset)):
        return [to_plain(item) for item in value]
    if isinstance(value, _dt.datetime):
        return value.timestamp()
    if isinstance(value, bytes):
        return value.decode("utf-8", "replace")
    return str(value)


def send(connection, message: dict[str, Any]) -> None:
    connection.send_bytes(
        json.dumps(to_plain(message), separators=(",", ":"), allow_nan=False).encode(
            "utf-8"
        )
    )


def send_reply(connection, message: dict[str, Any]) -> None:
    """Send a reply; an oversized result becomes an error the launcher can read.

    A message above MAX_MESSAGE would make the launcher's receive fail and drop
    the whole worker connection.
    """
    payload = json.dumps(
        to_plain(message), separators=(",", ":"), allow_nan=False
    ).encode("utf-8")
    if len(payload) > MAX_MESSAGE:
        payload = json.dumps(
            error_response(
                message.get("id"),
                "result_too_large",
                "MT5 result is too large; request a shorter range.",
            ),
            separators=(",", ":"),
        ).encode("utf-8")
    connection.send_bytes(payload)


def receive(connection) -> dict[str, Any]:
    message = json.loads(connection.recv_bytes(MAX_MESSAGE).decode("utf-8"))
    if not isinstance(message, dict):
        raise ValueError("Invalid IPC message")
    return message


def error_response(request_id: Any, code: str, message: str) -> dict[str, Any]:
    return {"id": request_id, "ok": False, "error": {"code": code, "message": message}}
