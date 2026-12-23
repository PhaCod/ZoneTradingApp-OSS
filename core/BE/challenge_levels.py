"""Per-account prop-firm challenge rules and read-only MT5 account metrics.

Mounted under ``/api/trading/challenge`` by ``BE.trading_sessions``:

- ``GET/PUT /{instanceId}/rules``: owner-scoped, revisioned rules stored per
  signed-in user and broker account identity (``login@server``).
- ``GET /{instanceId}/metrics``: balance/equity plus daily and maximum loss
  floors, profit target and remaining room, computed from MT5 deal history
  since the configured daily reset.

Every route requires live access and the existing trade grant for the selected
terminal (``default`` or an app-managed instance). Nothing here sends, modifies
or closes orders: the instance worker exposes only a bounded deal read.
"""

from __future__ import annotations

import threading
import time
from datetime import datetime, timedelta, timezone
from math import isfinite
from typing import Any, Callable, Literal

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, Field, field_validator

from BE import user_sync
from BE.challenge_metrics import PRESET_IDS, compute_metrics, read_deals, zone

DOCUMENT_KIND = "challenge-rules"
TRAILING_HISTORY_DAYS = 365
DEALS_CACHE_SECONDS = 3.0


class ChallengeRules(BaseModel):
    preset: str = Field(default="custom", max_length=40)
    initialBalance: float = Field(gt=0, le=1e10, allow_inf_nan=False)
    dailyLossPercent: float = Field(gt=0, le=100, allow_inf_nan=False)
    maxLossPercent: float = Field(gt=0, le=100, allow_inf_nan=False)
    maxLossMode: Literal["static", "trailing"] = "static"
    profitTargetPercent: float | None = Field(
        default=None, gt=0, le=1000, allow_inf_nan=False
    )
    dailyResetTimeZone: str = Field(
        default="Europe/Prague", min_length=1, max_length=64
    )
    dailyBasis: Literal["balance", "max"] = "balance"

    @field_validator("preset")
    @classmethod
    def known_preset(cls, value: str) -> str:
        if value not in PRESET_IDS:
            raise ValueError("Unknown challenge preset")
        return value

    @field_validator("dailyResetTimeZone")
    @classmethod
    def known_zone(cls, value: str) -> str:
        zone(value)
        return value


class RulesInput(BaseModel):
    revision: int = Field(ge=0)
    rules: ChallengeRules | None = None


def _error(status: int, code: str, message: str, **extra: Any) -> HTTPException:
    return HTTPException(status, {"code": code, "message": message, **extra})


class Target:
    """Authorized read access to one terminal's account and deal history."""

    def __init__(
        self,
        instance_id: str,
        snapshot: Callable[[], dict[str, Any]],
        deals: Callable[[int, int], list[dict[str, Any]]],
    ) -> None:
        self.instance_id = instance_id
        self.snapshot = snapshot
        self.deals = deals


def _default_target(authorization: str | None) -> Target:
    from BE.trading_sessions import live_provider, require_live_default

    require_live_default(authorization)
    trading = live_provider()

    def deals(start: int, end: int) -> list[dict[str, Any]]:
        with trading.lock.background():
            trading.ensure()
            try:
                return read_deals(trading.mt5, start, end)
            except (RuntimeError, ValueError) as error:
                raise _error(503, "challenge_history_unavailable", str(error))

    return Target("default", trading.snapshot, deals)


def _instance_target(instance_id: str, authorization: str | None) -> Target:
    from BE import mt5_instances
    from BE.market_data.provider import MarketDataError

    if not mt5_instances.valid_instance_id(instance_id):
        raise _error(404, "unknown_instance", "Unknown MT5 instance.")
    trading = mt5_instances.authorized_live_target(instance_id, authorization)
    handle = mt5_instances.get_handle(instance_id)

    def deals(start: int, end: int) -> list[dict[str, Any]]:
        try:
            rows = handle.call("deals", {"fromSec": start, "toSec": end}, timeout=20)
        except MarketDataError as error:
            if error.code == "unknown_method":
                raise _error(
                    503,
                    "challenge_history_unsupported",
                    "Update ZoneTrading Server to read this account's deal history.",
                )
            raise HTTPException(503, error.detail()) from error
        if not isinstance(rows, list):
            raise _error(503, "challenge_history_unavailable", "Invalid deal history.")
        return rows

    return Target(instance_id, trading.snapshot, deals)


def resolve_target(instance_id: str, authorization: str | None) -> Target:
    if instance_id == "default":
        return _default_target(authorization)
    return _instance_target(instance_id, authorization)


def _user_id(authorization: str | None) -> str:
    return str(user_sync._current_user(authorization)["id"])


def _identity(account: dict[str, Any]) -> tuple[int, str]:
    try:
        login, server = int(account["login"]), str(account["server"]).strip()
    except (KeyError, TypeError, ValueError):
        login, server = 0, ""
    if login <= 0 or not server:
        raise _error(503, "account_unavailable", "MT5 account identity unavailable.")
    return login, server


def _key(login: int, server: str) -> str:
    return f"{login}@{server}"


def _read(user_id: str, key: str) -> dict[str, Any]:
    connection = user_sync._connect()
    try:
        document = user_sync._read_doc(connection, user_id, DOCUMENT_KIND, key)
    finally:
        connection.close()
    if not isinstance(document, dict):
        return {"revision": 0, "rules": None}
    return document


def _write(user_id: str, key: str, body: RulesInput) -> dict[str, Any]:
    connection = user_sync._connect()
    try:
        connection.execute("BEGIN IMMEDIATE")
        current = user_sync._read_doc(connection, user_id, DOCUMENT_KIND, key)
        revision = int(current.get("revision", 0)) if isinstance(current, dict) else 0
        if body.revision != revision:
            raise _error(
                409,
                "challenge_revision_conflict",
                "Account levels changed elsewhere. Reload before saving.",
                revision=revision,
            )
        updated = {
            "revision": revision + 1,
            "rules": body.rules.model_dump() if body.rules else None,
        }
        user_sync._write_doc(connection, user_id, DOCUMENT_KIND, key, updated)
        connection.commit()
        return updated
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


# -- observed start-of-day equity (max(balance, equity) basis) --------------------
_observed_lock = threading.Lock()


def _observed_equity(key: str, reset_epoch: int, equity: float) -> tuple[float, str]:
    """First equity Core saw for this account after ``reset_epoch`` (persisted)."""

    connection = user_sync._connect()
    try:
        with _observed_lock:
            connection.execute("""CREATE TABLE IF NOT EXISTS challenge_day_start (
                account_key TEXT NOT NULL, reset_epoch INTEGER NOT NULL,
                equity REAL NOT NULL, observed_at TEXT NOT NULL,
                PRIMARY KEY(account_key, reset_epoch))""")
            connection.execute(
                "INSERT OR IGNORE INTO challenge_day_start VALUES(?,?,?,?)",
                (key, reset_epoch, equity, datetime.now(timezone.utc).isoformat()),
            )
            connection.execute(
                "DELETE FROM challenge_day_start WHERE account_key=? AND reset_epoch<?",
                (key, reset_epoch - 7 * 86_400),
            )
            connection.commit()
            row = connection.execute(
                "SELECT equity, observed_at FROM challenge_day_start "
                "WHERE account_key=? AND reset_epoch=?",
                (key, reset_epoch),
            ).fetchone()
    finally:
        connection.close()
    return float(row["equity"]), str(row["observed_at"])


# -- deal cache: repeated chart/panel polls share one bounded broker read --------
_deal_cache: dict[tuple[str, str, int], tuple[float, list[dict[str, Any]]]] = {}
_deal_lock = threading.Lock()


def _cached_deals(target: Target, key: str, start: int, end: int):
    cache_key = (target.instance_id, key, start)
    with _deal_lock:
        cached = _deal_cache.get(cache_key)
        if cached and time.monotonic() - cached[0] < DEALS_CACHE_SECONDS:
            return cached[1]
    rows = target.deals(start, end)
    with _deal_lock:
        if len(_deal_cache) > 64:
            _deal_cache.clear()
        _deal_cache[cache_key] = (time.monotonic(), rows)
    return rows


def _account_fields(account: dict[str, Any]) -> tuple[float, float]:
    balance, equity = account.get("balance"), account.get("equity")
    if not all(
        isinstance(value, (int, float)) and isfinite(value)
        for value in (balance, equity)
    ):
        raise _error(503, "account_unavailable", "MT5 balance/equity unavailable.")
    return float(balance), float(equity)


def metrics_for(
    target: Target, user_id: str, now: datetime | None = None
) -> dict[str, Any]:
    from BE.challenge_metrics import reset_window

    now = now or datetime.now(timezone.utc)
    account = target.snapshot()["account"]
    login, server = _identity(account)
    key = _key(login, server)
    balance, equity = _account_fields(account)
    document = _read(user_id, key)
    payload: dict[str, Any] = {
        "instanceId": target.instance_id,
        "login": login,
        "server": server,
        "currency": account.get("currency"),
        "asOf": int(now.timestamp() * 1000),
        "balance": round(balance, 2),
        "equity": round(equity, 2),
        "revision": document.get("revision", 0),
        "rules": document.get("rules"),
        "configured": bool(document.get("rules")),
    }
    rules = document.get("rules")
    if not rules:
        return payload
    reset_at, _ = reset_window(now, rules["dailyResetTimeZone"])
    history_start = (
        reset_at - timedelta(days=TRAILING_HISTORY_DAYS)
        if rules.get("maxLossMode") == "trailing"
        else reset_at - timedelta(days=1)
    )
    # The end sits past now so broker-clock rounding cannot hide recent deals.
    end = int(now.timestamp()) + 86_400
    deals = _cached_deals(target, key, int(history_start.timestamp()), end)
    observed, observed_at = None, None
    if rules.get("dailyBasis") == "max":
        observed, observed_at = _observed_equity(key, int(reset_at.timestamp()), equity)
    payload.update(compute_metrics(rules, balance, equity, deals, now, observed))
    payload["dayStartEquityObservedAt"] = observed_at
    return payload


def build_router(
    resolve: Callable[[str, str | None], Target] | None = None,
) -> APIRouter:
    router = APIRouter(prefix="/challenge", tags=["trading"])

    def target(instance_id: str, authorization: str | None) -> Target:
        return (resolve or resolve_target)(instance_id, authorization)

    def rules_payload(found: Target, user_id: str) -> dict[str, Any]:
        login, server = _identity(found.snapshot()["account"])
        document = _read(user_id, _key(login, server))
        return {
            "instanceId": found.instance_id,
            "login": login,
            "server": server,
            "revision": document.get("revision", 0),
            "rules": document.get("rules"),
        }

    @router.get("/{instance_id}/rules")
    def get_rules(instance_id: str, authorization: str | None = Header(default=None)):
        found = target(instance_id, authorization)
        return rules_payload(found, _user_id(authorization))

    @router.put("/{instance_id}/rules")
    def put_rules(
        instance_id: str,
        body: RulesInput,
        authorization: str | None = Header(default=None),
    ):
        found = target(instance_id, authorization)
        user_id = _user_id(authorization)
        login, server = _identity(found.snapshot()["account"])
        saved = _write(user_id, _key(login, server), body)
        return {"instanceId": instance_id, "login": login, "server": server, **saved}

    @router.get("/{instance_id}/metrics")
    def metrics(instance_id: str, authorization: str | None = Header(default=None)):
        found = target(instance_id, authorization)
        return metrics_for(found, _user_id(authorization))

    return router


__all__ = ["ChallengeRules", "RulesInput", "Target", "build_router", "metrics_for"]
