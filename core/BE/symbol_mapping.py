"""Symbol mapping between a chart's data source and an MT5 trade instance.

Example: a chart on data source ``mt5-ic`` shows ``BTCUSD`` while the trade
instance ``ex`` names the same market ``BTCUSDm``.

Rules are stored per trade instance (edited in the desktop app) with optional
per-user overrides (edited through the web API for granted instances). A rule
set is ``{"pairs": {"BTCUSD": "BTCUSDm"}, "prefix": "", "suffix": "m"}``.

Resolution order for a data symbol (case-insensitive):

1. user exact pair, 2. instance exact pair, 3. user prefix/suffix,
4. instance prefix/suffix, 5. identity, 6. a *unique* auto-suggestion from the
trade instance's symbol list. An ambiguous suggestion is never used: the caller
gets ``symbol_mapping_ambiguous`` with candidates and must confirm a pair.

The resolved symbol must exist on the trade instance (``symbol_info``) before
any order is sent.
"""

from __future__ import annotations

import json
import re
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Iterable, Iterator

from fastapi import HTTPException

from BE import user_sync

INSTANCE_SCOPE = "instance"
MAX_PAIRS = 500
SYMBOL = re.compile(r"^[A-Za-z0-9._#+\-/!$&@ ]{1,64}$")
AFFIX = re.compile(r"^[A-Za-z0-9._#+\-!$&@]{0,16}$")
# Broker suffixes/prefixes recognised by the auto-suggester (case-insensitive).
KNOWN_SUFFIXES = frozenset(
    {
        "m",
        ".m",
        "_m",
        "c",
        ".c",
        "_c",
        "r",
        ".r",
        "z",
        ".z",
        "i",
        ".i",
        "_i",
        "x",
        ".x",
        "e",
        ".e",
        "+",
        ".",
        "#",
        "!",
        "pro",
        ".pro",
        "raw",
        ".raw",
        "ecn",
        ".ecn",
        "-ecn",
        "std",
        ".std",
        ".s",
        ".b",
        ".sb",
        "_sb",
        "mini",
        ".mini",
        "micro",
        ".micro",
        ".cash",
        "cash",
        ".a",
        "-a",
        ".v",
        "-v",
    }
)
KNOWN_PREFIXES = frozenset({"#", ".", "_", "m", "x", "!"})
# Any short word after/before a separator is a broker affix too ("XAUUSD.prop",
# "EURUSD-ecn2", "fx.EURUSD"); unseparated letters ("USDJPYfoo") are not.
SEPARATED_SUFFIX = re.compile(r"^[._\-#!+~][a-z0-9]{1,10}$")
SEPARATED_PREFIX = re.compile(r"^[a-z0-9]{1,10}[._\-#!+~]$")
PRICE_WARNING_PERCENT = 0.1


class MappingError(HTTPException):
    def __init__(self, status: int, code: str, message: str, **extra: Any) -> None:
        super().__init__(status, {"code": code, "message": message, **extra})
        self.code = code


@contextmanager
def _connection() -> Iterator[Any]:
    db = user_sync._connect()
    db.execute("""CREATE TABLE IF NOT EXISTS symbol_mappings (
        scope TEXT NOT NULL,
        instance_id TEXT NOT NULL,
        payload TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(scope, instance_id)
    )""")
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def empty_rules() -> dict[str, Any]:
    return {"pairs": {}, "prefix": "", "suffix": ""}


def normalize_rules(raw: Any) -> dict[str, Any]:
    """Validated rule set; raises ``invalid_symbol_mapping`` (422)."""

    def invalid(field: str) -> MappingError:
        return MappingError(
            422, "invalid_symbol_mapping", "Invalid symbol mapping.", field=field
        )

    if raw is None:
        return empty_rules()
    if not isinstance(raw, dict):
        raise invalid("rules")
    pairs_raw = raw.get("pairs") or {}
    if not isinstance(pairs_raw, dict) or len(pairs_raw) > MAX_PAIRS:
        raise invalid("pairs")
    pairs: dict[str, str] = {}
    seen: set[str] = set()
    for source, target in pairs_raw.items():
        source = str(source).strip()
        target = str(target or "").strip()
        if not SYMBOL.match(source) or not SYMBOL.match(target):
            raise invalid("pairs")
        if source.casefold() in seen:
            raise invalid("pairs")
        seen.add(source.casefold())
        pairs[source] = target
    prefix = str(raw.get("prefix") or "")
    suffix = str(raw.get("suffix") or "")
    if not AFFIX.match(prefix):
        raise invalid("prefix")
    if not AFFIX.match(suffix):
        raise invalid("suffix")
    return {"pairs": pairs, "prefix": prefix, "suffix": suffix}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _scope(user_id: str | None) -> str:
    return f"user:{user_id}" if user_id else INSTANCE_SCOPE


def load_rules(instance_id: str, user_id: str | None = None) -> dict[str, Any]:
    with _connection() as db:
        row = db.execute(
            "SELECT payload FROM symbol_mappings WHERE scope=? AND instance_id=?",
            (_scope(user_id), instance_id),
        ).fetchone()
    if row is None:
        return empty_rules()
    try:
        return normalize_rules(json.loads(row["payload"]))
    except (ValueError, HTTPException):
        return empty_rules()


def save_rules(
    instance_id: str, rules: Any, user_id: str | None = None
) -> dict[str, Any]:
    """Instance rules (``user_id=None``, desktop app) or a user's override."""

    clean = normalize_rules(rules)
    with _connection() as db:
        if not clean["pairs"] and not clean["prefix"] and not clean["suffix"]:
            db.execute(
                "DELETE FROM symbol_mappings WHERE scope=? AND instance_id=?",
                (_scope(user_id), instance_id),
            )
        else:
            db.execute(
                """INSERT INTO symbol_mappings(scope, instance_id, payload, updated_at)
                VALUES(?,?,?,?) ON CONFLICT(scope, instance_id) DO UPDATE SET
                payload=excluded.payload, updated_at=excluded.updated_at""",
                (_scope(user_id), instance_id, json.dumps(clean), _now()),
            )
    return clean


def add_pair(
    instance_id: str, data_symbol: str, trade_symbol: str, user_id: str | None
) -> dict[str, Any]:
    """Confirm one exact pair (e.g. after an ambiguous suggestion)."""

    rules = load_rules(instance_id, user_id)
    pairs = {
        key: value
        for key, value in rules["pairs"].items()
        if key.casefold() != data_symbol.strip().casefold()
    }
    pairs[data_symbol.strip()] = trade_symbol.strip()
    return save_rules(instance_id, {**rules, "pairs": pairs}, user_id)


def _pair(rules: dict[str, Any], code: str) -> str | None:
    wanted = code.casefold()
    for key, value in rules.get("pairs", {}).items():
        if key.casefold() == wanted:
            return value
    return None


def _affixed(rules: dict[str, Any], code: str) -> str | None:
    prefix, suffix = rules.get("prefix") or "", rules.get("suffix") or ""
    if not prefix and not suffix:
        return None
    return f"{prefix}{code}{suffix}"


def apply_rules(
    code: str,
    instance_rules: dict[str, Any],
    user_rules: dict[str, Any] | None = None,
) -> tuple[str, str]:
    """(trade symbol, rule name) without consulting the trade instance."""

    user_rules = user_rules or empty_rules()
    for rules, name in ((user_rules, "user-pair"), (instance_rules, "pair")):
        target = _pair(rules, code)
        if target:
            return target, name
    for rules, name in ((user_rules, "user-affix"), (instance_rules, "affix")):
        target = _affixed(rules, code)
        if target:
            return target, name
    return code, "identity"


_LEADING_SEPARATED_PREFIX = re.compile(r"^[a-z0-9]{1,4}[._\-#!+~]")
_TRAILING_SEPARATED_SUFFIX = re.compile(r"[._\-#!+~][a-z0-9]{1,10}$")
_SORTED_PLAIN_SUFFIXES = tuple(
    sorted(
        (s for s in KNOWN_SUFFIXES if s and s[0].isalnum()),
        key=len,
        reverse=True,
    )
)


def normalize_base_symbol(symbol: str) -> str:
    """Strip provider prefix and common broker prefix/suffix to recover the base symbol."""

    _, raw = split_symbol(symbol.strip())
    if not raw:
        return ""
    lowered = raw.casefold()
    # Strip trailing separated suffix first (e.g. "XAUUSD.raw", "GBPUSD-ecn2")
    # so "XAUUSD." is never mistaken for a leading prefix.
    m_suf = _TRAILING_SEPARATED_SUFFIX.search(lowered)
    if m_suf and m_suf.start() >= 4:
        raw = raw[: m_suf.start()]
        lowered = raw.casefold()
    elif raw[-1] in {"+", ".", "#", "!"} and len(raw) >= 4:
        raw = raw[:-1]
        lowered = raw.casefold()
    # Strip leading separated prefix (e.g. "fx.EURUSD") or symbol-punct prefix ("#US30").
    m_pre = _LEADING_SEPARATED_PREFIX.match(lowered)
    if m_pre and len(raw) - m_pre.end() >= 4:
        raw = raw[m_pre.end() :]
        lowered = raw.casefold()
    elif raw[0] in {"#", ".", "_", "!"} and len(raw) >= 4:
        raw = raw[1:]
        lowered = raw.casefold()
    # Finally strip unseparated known broker suffix (e.g. "EURUSDm", "US30m").
    if not m_suf:
        for suf in _SORTED_PLAIN_SUFFIXES:
            if lowered.endswith(suf):
                stem = raw[: -len(suf)]
                if len(stem) >= 6 or (len(stem) >= 4 and stem[-1].isdigit()):
                    raw = stem
                    break
    return raw


def _match_candidates(base: str, trade_symbols: Iterable[str]) -> tuple[list[str], list[dict[str, str]]]:
    exact: list[str] = []
    candidates: list[dict[str, str]] = []
    for symbol in trade_symbols:
        folded = symbol.casefold()
        if folded == base:
            exact.append(symbol)
            continue
        index = folded.find(base)
        if index < 0:
            continue
        prefix, suffix = folded[:index], folded[index + len(base) :]
        if (
            not prefix or prefix in KNOWN_PREFIXES or SEPARATED_PREFIX.match(prefix)
        ) and (
            not suffix or suffix in KNOWN_SUFFIXES or SEPARATED_SUFFIX.match(suffix)
        ):
            candidates.append(
                {
                    "symbol": symbol,
                    "prefix": symbol[:index],
                    "suffix": symbol[index + len(base) :],
                }
            )
    return exact, candidates


def suggest(code: str, trade_symbols: Iterable[str]) -> dict[str, Any]:
    """Candidates on the trade instance for a data symbol (case-insensitive).

    ``status``: ``exact`` (same name ignoring case), ``unique`` (one known
    affix variant), ``ambiguous`` (several; confirmation required) or ``none``.
    """

    base = code.strip().casefold()
    if not base:
        return {"status": "none", "symbol": None, "candidates": []}
    symbols_list = list(trade_symbols)
    exact, candidates = _match_candidates(base, symbols_list)
    if not exact and not candidates:
        normalized = normalize_base_symbol(code).casefold()
        if normalized and normalized != base:
            exact, candidates = _match_candidates(normalized, symbols_list)
    if len(exact) == 1:
        return {
            "status": "exact",
            "symbol": exact[0],
            "candidates": [{"symbol": exact[0], "prefix": "", "suffix": ""}]
            + candidates,
        }
    everything = [{"symbol": item, "prefix": "", "suffix": ""} for item in exact]
    everything += candidates
    if len(everything) == 1:
        return {
            "status": "unique",
            "symbol": everything[0]["symbol"],
            "candidates": everything,
        }
    if everything:
        return {"status": "ambiguous", "symbol": None, "candidates": everything}
    return {"status": "none", "symbol": None, "candidates": []}


# --- Trade-instance access (through Core's InstanceHandle) --------------------


def trade_symbols(handle: Any) -> list[str]:
    rows = handle.call("symbols", timeout=60) or []
    names = []
    for row in rows:
        name = row.get("name") if isinstance(row, dict) else getattr(row, "name", None)
        if isinstance(name, str):
            names.append(name)
    return names


def symbol_exists(handle: Any, symbol: str) -> bool:
    from BE.market_data.provider import MarketDataError

    try:
        info = handle.call(
            "mt5", {"fn": "symbol_info", "args": [symbol], "kwargs": {}}, timeout=10
        )
    except MarketDataError as error:
        raise MappingError(
            503,
            "instance_unavailable",
            "The trading account is offline.",
        ) from error
    return info is not None


def resolve(
    handle: Any,
    code: str,
    user_id: str | None,
    *,
    validate: bool = True,
    override: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Map ``code`` (a data symbol without provider prefix) for ``handle``.

    ``override`` (a copy group's follower map) wins over the user's and the
    instance's rules. Raises ``symbol_mapping_ambiguous`` (409) or
    ``mapped_symbol_missing`` (422).
    """

    instance_rules = load_rules(handle.id)
    user_rules = load_rules(handle.id, user_id) if user_id else empty_rules()
    target, rule = None, "identity"
    if override:
        clean = normalize_rules(override)
        target = _pair(clean, code) or _affixed(clean, code)
        rule = "group" if target else "identity"
    if target is None:
        target, rule = apply_rules(code, instance_rules, user_rules)
    result = {"dataSymbol": code, "tradeSymbol": target, "rule": rule}
    if not validate:
        return result
    if symbol_exists(handle, target):
        return result
    if rule == "identity":
        suggestion = suggest(code, trade_symbols(handle))
        if suggestion["status"] in ("exact", "unique"):
            return {**result, "tradeSymbol": suggestion["symbol"], "rule": "suggested"}
        if suggestion["status"] == "ambiguous":
            raise MappingError(
                409,
                "symbol_mapping_ambiguous",
                "Several symbols match on the trading account. Confirm one mapping.",
                instanceId=handle.id,
                dataSymbol=code,
                candidates=suggestion["candidates"],
            )
    raise MappingError(
        422,
        "mapped_symbol_missing",
        "The mapped symbol does not exist on the trading account.",
        instanceId=handle.id,
        dataSymbol=code,
        tradeSymbol=target,
    )


def split_symbol(symbol: str) -> tuple[str | None, str]:
    """``provider:CODE`` -> (provider, code); bare -> (None, code)."""

    if ":" in symbol:
        provider, code = symbol.split(":", 1)
        return provider, code
    return None, symbol


def price_difference(
    data_tick: dict[str, Any] | None,
    trade_tick: dict[str, Any] | None,
    warn_percent: float = PRICE_WARNING_PERCENT,
) -> dict[str, Any]:
    """Offset (trade mid - data mid) and spreads of two quotes."""

    def side(tick: dict[str, Any] | None) -> dict[str, Any] | None:
        if not isinstance(tick, dict):
            return None
        try:
            bid, ask = float(tick.get("bid") or 0), float(tick.get("ask") or 0)
        except (TypeError, ValueError):
            return None
        if bid <= 0 or ask < bid:
            return None
        return {"bid": bid, "ask": ask, "spread": ask - bid, "mid": (bid + ask) / 2}

    data, trade = side(data_tick), side(trade_tick)
    if data is None or trade is None:
        return {"data": data, "trade": trade, "available": False, "warning": False}
    offset = trade["mid"] - data["mid"]
    percent = offset / data["mid"] * 100 if data["mid"] else 0.0
    return {
        "data": data,
        "trade": trade,
        "available": True,
        "offset": offset,
        "offsetPercent": percent,
        "spreadDifference": trade["spread"] - data["spread"],
        "warning": abs(percent) >= warn_percent,
        "warnPercent": warn_percent,
    }
