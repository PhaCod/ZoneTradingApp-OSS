"""What may pass between the host and a user's connector.

Both sides import this file and check it on their own: the host protects the user's
terminal from other requests, and the connector does not have to trust the host.
"""

from __future__ import annotations

import json
import re
import zlib
from typing import Any

SOCKET = "/ws/connector"
TOKEN_HEADER = "x-connector-token"
TOKEN_PREFIX = "zt_conn_"
TRADE = "mt5/trade"

# Close codes of the socket.
REMOVED = 4401
REPLACED = 4409

MAX_REQUEST = 64 * 1024
MAX_ANSWER = 48 * 1024 * 1024
# Compressed; below the 16 MiB a server accepts in one message.
MAX_FRAME = 12 * 1024 * 1024
MAX_CANDLES = 50_000

# Symbols are the broker's own names: no provider prefix, no further path.
_SYMBOL = r"[^/\\:?%]{1,80}"
_READ = re.compile(
    rf"(?:market/(?:symbols|health|(?:candles|tick)/{_SYMBOL})"
    rf"|mt5/(?:state|history|clock|(?:footprint|replay-ticks|replay-tick)/{_SYMBOL}))"
)


def allowed(method: str, path: str) -> bool:
    if ".." in path:
        return False
    if method == "POST":
        return path == TRADE
    return method == "GET" and _READ.fullmatch(path) is not None


def clean_query(pairs: Any) -> list[tuple[str, str]]:
    """Short text pairs; ``source`` would name a terminal the connector does not have."""

    result = []
    for key, value in list(pairs)[:20]:
        key, value = str(key), str(value)
        if key == "source" or len(key) > 40 or len(value) > 200:
            continue
        if key == "limit" and value.isascii() and value.isdigit():
            value = str(min(int(value), MAX_CANDLES))
        result.append((key, value))
    return result


def pack_answer(request_id: int, status: int, body: bytes) -> bytes:
    head = json.dumps({"id": request_id, "status": status}).encode()
    return head + b"\n" + zlib.compress(body, 6)


def unpack_answer(frame: bytes) -> tuple[int, int, bytes]:
    """Raises ``ValueError`` for anything malformed or too large."""

    head, separator, packed = frame.partition(b"\n")
    if not separator or len(head) > 200:
        raise ValueError("Malformed answer")
    values = json.loads(head)
    if not isinstance(values, dict):
        raise ValueError("Malformed answer")
    request_id, status = values.get("id"), values.get("status")
    if type(request_id) is not int or type(status) is not int:
        raise ValueError("Malformed answer")
    if not 200 <= status < 600:
        raise ValueError("Malformed answer")
    reader = zlib.decompressobj()
    try:
        body = reader.decompress(packed, MAX_ANSWER)
    except zlib.error as error:
        raise ValueError("Malformed answer") from error
    if not reader.eof:
        raise ValueError("Answer too large")
    return request_id, status, body


ROLES = ("data", "trade", "both")


def _text(value: Any, limit: int) -> str:
    return "".join(c for c in str(value or "") if c.isprintable())[:limit]


def clean_status(value: Any) -> dict[str, Any]:
    """The terminal's state as the host shows it. It comes from a user's machine."""

    value = value if isinstance(value, dict) else {}
    account = value.get("account")
    if isinstance(account, dict):
        login, mode = account.get("login"), account.get("tradeMode")
        account = {
            "login": login if type(login) is int else 0,
            "server": _text(account.get("server"), 80),
            "company": _text(account.get("company"), 80),
            "currency": _text(account.get("currency"), 8),
            "mode": (
                {0: "demo", 1: "contest", 2: "real"}.get(mode)
                if type(mode) is int
                else None
            ),
            "tradingAllowed": account.get("tradingAllowed") is True,
        }
    else:
        account = None
    return {
        "version": _text(value.get("version"), 20),
        "role": value["role"] if value.get("role") in ROLES else "both",
        "account": account,
        "problem": _text(value.get("problem"), 200) or None,
    }
