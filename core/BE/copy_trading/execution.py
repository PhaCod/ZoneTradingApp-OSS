"""One trade leg on one instance, through the existing safety paths.

Live legs call ``InstanceLiveTrading.execute`` (validation, account check,
``order_check``, request-id dedupe, unknown results recorded, no retry). Paper
legs call the existing paper book. Results are normalised to
``ok`` / ``failed`` / ``unknown`` / ``skipped``.
"""

from __future__ import annotations

import logging
from dataclasses import asdict, dataclass, field
from typing import Any

from fastapi import HTTPException

from BE import mt5_instances
from BE.live_trading import TradeInput
from BE.market_data.provider import MarketDataError

logger = logging.getLogger("MT5_Bridge")
PAPER_LOGIN = 1
PAPER_SERVER = "ZoneTrading Paper"


@dataclass
class LegResult:
    instanceId: str
    status: str  # ok | failed | unknown | skipped | pending
    requestId: str = ""
    code: str = ""
    message: str = ""
    ticket: int | None = None
    volume: float | None = None
    price: float | None = None
    symbol: str | None = None
    side: str | None = None
    kind: str | None = None
    latencyMs: int | None = None
    extra: dict[str, Any] = field(default_factory=dict)

    def payload(self) -> dict[str, Any]:
        data = asdict(self)
        extra = data.pop("extra")
        data.update(extra)
        return data


class LegSkip(Exception):
    def __init__(self, code: str, message: str = "") -> None:
        super().__init__(message or code)
        self.code = code
        self.message = message or code


def _detail(error: HTTPException) -> tuple[str, str]:
    detail = error.detail
    if isinstance(detail, dict):
        return str(detail.get("code") or f"http_{error.status_code}"), str(
            detail.get("message") or ""
        )
    return f"http_{error.status_code}", str(detail)


def classify_error(error: BaseException) -> tuple[str, str, str]:
    """(status, code, message) for an exception raised by an execute call."""

    if isinstance(error, HTTPException):
        code, message = _detail(error)
        if error.status_code == 502 and "unknown" in message.lower():
            return "unknown", "result_unknown", message
        return "failed", code, message
    if isinstance(error, MarketDataError):
        return "failed", error.code or "instance_error", str(error)
    # Anything unexpected may have happened after the send: never assume failure.
    return "unknown", "result_unknown", type(error).__name__


def live_gate(principal: Any, instance_id: str) -> dict[str, Any]:
    """Per-leg live checks; returns the worker's account (login/server/equity)."""

    if principal is None or not principal.authenticated:
        raise LegSkip("sign_in_required", "Sign in to trade.")
    if not principal.access.live_allowed:
        raise LegSkip("live_not_allowed", "This account has paper trading only.")
    if not principal.may_trade(instance_id):
        raise LegSkip("instance_not_granted", "This trading account is not assigned.")
    handle = mt5_instances.get_handle(instance_id)
    if handle is None:
        raise LegSkip("unknown_instance", "Unknown MT5 instance.")
    descriptor = handle.descriptor()
    if descriptor.get("role") not in mt5_instances.TRADE_ROLES:
        raise LegSkip("instance_not_tradable", "Instance is data only.")
    if not descriptor.get("connected"):
        raise LegSkip("instance_unavailable", "MT5 instance offline.")
    account = descriptor.get("account") or {}
    if not account.get("login") or not account.get("server"):
        raise LegSkip("instance_unavailable", "MT5 account unknown.")
    return account


def _value(row: Any, name: str, default: Any = None) -> Any:
    if isinstance(row, dict):
        return row.get(name, default)
    return getattr(row, name, default)


def run_live(
    instance_id: str,
    body: TradeInput,
    *,
    comment: str | None = None,
    deviation: int | None = None,
) -> dict[str, Any]:
    """Raises on failure (see :func:`classify_error`); never retries."""

    trader = mt5_instances.trader(instance_id)
    with mt5_instances.order_overrides(comment=comment, deviation=deviation):
        return trader.execute(body)


def leg_from_call(result: LegResult, call, *args: Any, **kwargs: Any) -> LegResult:
    import time

    started = time.monotonic()
    try:
        payload = call(*args, **kwargs)
    except LegSkip as skip:
        result.status, result.code, result.message = "skipped", skip.code, skip.message
    except BaseException as error:  # noqa: BLE001 - reported per leg
        result.status, result.code, result.message = classify_error(error)
        if result.status == "unknown":
            logger.exception(
                "Direct order %s on %s: result unknown",
                result.requestId,
                result.instanceId,
            )
    else:
        result.status = "ok"
        result.code = str(_value(payload, "retcode", "") or "")
        result.message = str(_value(payload, "comment", "") or "")
        try:
            result.ticket = int(_value(payload, "order", 0) or 0) or None
        except (TypeError, ValueError):
            result.ticket = None
        result.volume = _value(payload, "volume", result.volume)
        result.price = _value(payload, "price", result.price)
    result.latencyMs = int((time.monotonic() - started) * 1000)
    return result


def trade_input(**values: Any) -> TradeInput:
    return TradeInput(
        **{key: value for key, value in values.items() if value is not None}
    )
