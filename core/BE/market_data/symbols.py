"""Market symbol id grammar.

A symbol id is either a bare MT5 broker name (``XAUUSD``, ``US30.cash``,
``EURUSD#``) or ``<provider>:<code>`` where ``<provider>`` is a registered,
non-MT5 provider id. Only registered prefixes are parsed, so a broker name that
happens to contain ``:`` stays an MT5 symbol. MT5 ids are always formatted bare,
which keeps every saved workspace, drawing, template and watchlist valid.
"""

from __future__ import annotations

import re
from collections.abc import Collection

MT5_SOURCE = "mt5"
_PREFIXED = re.compile(r"^([a-z][a-z0-9-]{1,23}):(.+)$")
_PROVIDER_ID = re.compile(r"^[a-z][a-z0-9-]{1,23}$")


def valid_provider_id(value: str) -> bool:
    return bool(_PROVIDER_ID.match(value))


def parse_symbol_id(raw: str, registered: Collection[str] = ()) -> tuple[str, str]:
    """Return ``(provider_id, code)``; bare or unregistered prefixes are MT5."""

    match = _PREFIXED.match(raw)
    if match and match.group(1) != MT5_SOURCE and match.group(1) in registered:
        return match.group(1), match.group(2)
    return MT5_SOURCE, raw


def format_symbol_id(provider_id: str, code: str) -> str:
    if provider_id == MT5_SOURCE:
        return code
    if not valid_provider_id(provider_id):
        raise ValueError(f"Invalid market provider id: {provider_id!r}")
    return f"{provider_id}:{code}"


_CANONICAL_ID_RE = re.compile(
    r"^([a-z][a-z0-9_-]{1,23}):([a-z][a-z0-9_-]{1,23}):([^\s:]+)$"
)


def canonical_instrument_id(provider: str, market: str, symbol: str) -> str:
    """Build canonical 3-part instrument_id ``{provider}:{market}:{symbol}`` (Issue #56)."""
    p = str(provider or "").strip().lower()
    m = str(market or "").strip().lower()
    s = str(symbol or "").strip()
    if not p or not m or not s:
        raise ValueError("provider, market, and symbol must all be non-empty.")
    return f"{p}:{m}:{s}"


def parse_instrument_id(raw: str) -> tuple[str, str, str] | None:
    """Parse ``{provider}:{market}:{symbol}``; returns None if ``raw`` is not 3-part canonical."""
    match = _CANONICAL_ID_RE.match(str(raw or "").strip())
    if not match:
        return None
    return match.group(1), match.group(2), match.group(3)
