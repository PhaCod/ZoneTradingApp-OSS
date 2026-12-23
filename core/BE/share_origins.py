"""Exact, in-memory origins owned by active desktop Share sessions.

These are registered by the local tunnel lifecycle, never inferred from Host,
Origin or forwarded headers supplied by a remote request. Registration does not
grant authentication, account access or permission to trade.
"""

from __future__ import annotations

import re
import threading
from urllib.parse import urlsplit

_lock = threading.RLock()
_origins: dict[object, str] = {}
_QUICK_HOST = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.trycloudflare\.com\Z")


def _origin(value: str | None) -> str | None:
    try:
        parsed = urlsplit(value or "")
        host = (parsed.hostname or "").lower()
        if (
            parsed.scheme.lower() != "https"
            or not _QUICK_HOST.fullmatch(host)
            or parsed.username is not None
            or parsed.password is not None
            or parsed.port not in (None, 443)
            or parsed.path not in ("", "/")
            or parsed.query
            or parsed.fragment
        ):
            return None
        return f"https://{host}"
    except (ValueError, TypeError):
        return None


def set_share_origin(owner: object, url: str | None) -> None:
    origin = _origin(url)
    with _lock:
        if origin is None:
            _origins.pop(owner, None)
        else:
            _origins[owner] = origin


def is_active_share_origin(value: str | None) -> bool:
    origin = _origin(value)
    with _lock:
        return origin is not None and origin in _origins.values()
