"""Pure prop-firm challenge calculations over MT5 account rows.

No web framework or storage imports: the desktop MT5 worker reuses
:func:`read_deals`, and Core's challenge routes call :func:`compute_metrics`.
Everything here is read-only; no MT5 trade function is ever referenced.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from math import isfinite
from typing import Any, Iterable, Mapping
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

MAX_DEAL_ROWS = 50_000
MAX_DEAL_SPAN_SECONDS = 400 * 86_400
# MT5 DEAL_TYPE_CREDIT changes credit, never balance.
CREDIT_DEAL_TYPE = 3

PRESETS: dict[str, dict[str, Any]] = {
    "ftmo-2step-phase1": {
        "dailyLossPercent": 5.0,
        "maxLossPercent": 10.0,
        "maxLossMode": "static",
        "profitTargetPercent": 10.0,
        "dailyResetTimeZone": "Europe/Prague",
        "dailyBasis": "balance",
    },
    "ftmo-2step-phase2": {
        "dailyLossPercent": 5.0,
        "maxLossPercent": 10.0,
        "maxLossMode": "static",
        "profitTargetPercent": 5.0,
        "dailyResetTimeZone": "Europe/Prague",
        "dailyBasis": "balance",
    },
    "ftmo-funded": {
        "dailyLossPercent": 5.0,
        "maxLossPercent": 10.0,
        "maxLossMode": "static",
        "profitTargetPercent": None,
        "dailyResetTimeZone": "Europe/Prague",
        "dailyBasis": "balance",
    },
}
PRESET_IDS = frozenset({*PRESETS, "custom"})


def zone(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError) as error:
        raise ValueError(f"Unknown time zone: {name}") from error


def reset_window(now: datetime, time_zone: str) -> tuple[datetime, datetime]:
    """Local midnight at or before ``now`` and the next one, both in UTC."""

    local_zone = zone(time_zone)
    local = now.astimezone(local_zone)
    start = datetime(local.year, local.month, local.day, tzinfo=local_zone)
    following = start.date() + timedelta(days=1)
    end = datetime(following.year, following.month, following.day, tzinfo=local_zone)
    return start.astimezone(timezone.utc), end.astimezone(timezone.utc)


def _value(row: Any, name: str) -> Any:
    if isinstance(row, Mapping):
        return row.get(name)
    return getattr(row, name, None)


def _number(value: Any) -> float:
    try:
        number = float(value or 0)
    except (TypeError, ValueError):
        return 0.0
    return number if isfinite(number) else 0.0


def normalize_deal(row: Any) -> dict[str, Any]:
    return {
        "ticket": int(_number(_value(row, "ticket"))),
        "time": int(_number(_value(row, "time"))),
        "type": int(_number(_value(row, "type"))),
        "entry": int(_number(_value(row, "entry"))),
        "profit": _number(_value(row, "profit")),
        "swap": _number(_value(row, "swap")),
        "commission": _number(_value(row, "commission")),
        "fee": _number(_value(row, "fee")),
    }


def read_deals(mt5: Any, from_seconds: int, to_seconds: int) -> list[dict[str, Any]]:
    """Bounded read-only ``history_deals_get`` returning plain UTC deal rows."""

    from_seconds, to_seconds = int(from_seconds), int(to_seconds)
    if from_seconds < 0 or to_seconds <= from_seconds:
        raise ValueError("Deal history range is invalid")
    if to_seconds - from_seconds > MAX_DEAL_SPAN_SECONDS:
        raise ValueError("Deal history range is too long")
    rows = mt5.history_deals_get(
        datetime.fromtimestamp(from_seconds, timezone.utc),
        datetime.fromtimestamp(to_seconds, timezone.utc),
    )
    if rows is None:
        raise RuntimeError("MT5 deal history unavailable")
    if len(rows) > MAX_DEAL_ROWS:
        raise RuntimeError("MT5 deal history is too large")
    return [normalize_deal(row) for row in rows]


def deal_net(deal: Mapping[str, Any]) -> float:
    """Balance change of one deal; credit deals never move the balance."""

    if int(deal.get("type", 0)) == CREDIT_DEAL_TYPE:
        return 0.0
    return sum(
        _number(deal.get(key)) for key in ("profit", "swap", "commission", "fee")
    )


def high_water_balance(
    balance: float, deals: Iterable[Mapping[str, Any]], initial_balance: float
) -> float:
    """Highest closed balance, rebuilt backwards from the current balance."""

    peak = max(balance, initial_balance)
    running = balance
    for deal in sorted(
        deals, key=lambda item: (item["time"], item["ticket"]), reverse=True
    ):
        running -= deal_net(deal)
        peak = max(peak, running)
    return peak


def _round(value: float | None) -> float | None:
    return None if value is None else round(value, 2)


def compute_metrics(
    rules: Mapping[str, Any],
    balance: float,
    equity: float,
    deals: Iterable[Mapping[str, Any]],
    now: datetime,
    observed_day_equity: float | None = None,
) -> dict[str, Any]:
    """Thresholds and remaining room for one account; all amounts in its currency."""

    deals = list(deals)
    reset_at, next_reset = reset_window(now, str(rules["dailyResetTimeZone"]))
    initial = float(rules["initialBalance"])
    today = [deal for deal in deals if deal["time"] >= reset_at.timestamp()]
    day_start_balance = balance - sum(deal_net(deal) for deal in today)
    basis = day_start_balance
    if rules.get("dailyBasis") == "max" and observed_day_equity is not None:
        basis = max(day_start_balance, observed_day_equity)
    daily_floor = basis - initial * float(rules["dailyLossPercent"]) / 100
    max_amount = initial * float(rules["maxLossPercent"]) / 100
    high_water = None
    if rules.get("maxLossMode") == "trailing":
        high_water = high_water_balance(balance, deals, initial)
        max_floor = high_water - max_amount
    else:
        max_floor = initial - max_amount
    target_percent = rules.get("profitTargetPercent")
    target = initial * (1 + float(target_percent) / 100) if target_percent else None
    progress = None
    if target is not None and target > initial:
        progress = max(0.0, min(1.0, (equity - initial) / (target - initial)))
    return {
        "resetAt": reset_at.isoformat().replace("+00:00", "Z"),
        "nextResetAt": next_reset.isoformat().replace("+00:00", "Z"),
        "dayStartBalance": _round(day_start_balance),
        "dayStartEquity": _round(observed_day_equity),
        "dailyBasisAmount": _round(basis),
        "dealsSinceReset": len(today),
        "dailyLossFloor": _round(daily_floor),
        "dailyLossRemaining": _round(equity - daily_floor),
        "dailyLossBreached": equity <= daily_floor,
        "maxLossFloor": _round(max_floor),
        "maxLossRemaining": _round(equity - max_floor),
        "maxLossBreached": equity <= max_floor,
        "highWaterBalance": _round(high_water),
        "profitTargetEquity": _round(target),
        "profitTargetRemaining": _round(None if target is None else target - equity),
        "profitTargetReached": target is not None and equity >= target,
        "targetProgress": None if progress is None else round(progress, 4),
    }


__all__ = [
    "PRESETS",
    "PRESET_IDS",
    "compute_metrics",
    "deal_net",
    "high_water_balance",
    "normalize_deal",
    "read_deals",
    "reset_window",
    "zone",
]
