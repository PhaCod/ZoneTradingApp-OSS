"""Server-side per-user Risk Policy & Risk Gate for AI Agent orders and proposals.

Per Contract Section 3.1:
- Stored per user in SQLite ``agent_risk_policies`` via ``workspace_storage.connection()``.
- Defaults:
  - ``max_lot = 1.0``
  - ``max_daily_drawdown_pct = 3.0``
  - ``max_open_positions = 5``
  - ``allowed_symbols = []`` (empty = any tradable symbol allowed)
  - ``require_sl = True``
  - ``allow_live_execution = False``
- Hard enforcement runs server-side on paper orders, live/portfolio proposals,
  and again at proposal approval time.
"""

from __future__ import annotations

import json
import math
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Iterator

from fastapi import HTTPException

from BE.workspace_storage import connection

DEFAULT_MAX_LOT = 1.0
DEFAULT_MAX_DAILY_DRAWDOWN_PCT = 3.0
DEFAULT_MAX_OPEN_POSITIONS = 5
DEFAULT_REQUIRE_SL = True
DEFAULT_ALLOW_LIVE_EXECUTION = False
DEFAULT_AUTONOMY_MODE = "APPROVAL_REQUIRED"
DEFAULT_MAX_ORDERS_PER_MINUTE = 20
DEFAULT_MAX_ORDERS_PER_DAY = 200
DEFAULT_MAX_DAILY_LOSS = 0.0
DEFAULT_MAX_CONSECUTIVE_LOSSES = 3
DEFAULT_MAX_CONSECUTIVE_REJECTS = 3
DEFAULT_MAX_NOTIONAL_EXPOSURE = 0.0
DEFAULT_NEWS_BLACKOUT_ENABLED = False
DEFAULT_NEWS_BLACKOUT_MINUTES_BEFORE = 15
DEFAULT_NEWS_BLACKOUT_MINUTES_AFTER = 15
MAX_NEWS_BLACKOUT_MINUTES = 1440
VALID_AUTONOMY_MODES: frozenset[str] = frozenset(
    {"APPROVAL_REQUIRED", "AUTONOMOUS_PAPER", "AUTONOMOUS_LIVE"}
)

MAX_ALLOWED_LOT = 1000.0
MAX_ALLOWED_OPEN_POSITIONS = 500
MAX_COPY_LOT_MULTIPLIER = 10.0

ALLOWED_ADJUSTMENT_ACTIONS: frozenset[str] = frozenset(
    {
        "close_partial",
        "close_full",
        "modify_sl_tp",
        "cancel_order",
        "update_copy_route",
    }
)


@dataclass(frozen=True)
class RiskPolicy:
    max_lot: float = DEFAULT_MAX_LOT
    max_daily_drawdown_pct: float = DEFAULT_MAX_DAILY_DRAWDOWN_PCT
    max_open_positions: int = DEFAULT_MAX_OPEN_POSITIONS
    allowed_symbols: tuple[str, ...] = field(default_factory=tuple)
    require_sl: bool = DEFAULT_REQUIRE_SL
    allow_live_execution: bool = DEFAULT_ALLOW_LIVE_EXECUTION
    autonomy_mode: str = DEFAULT_AUTONOMY_MODE
    max_orders_per_minute: int = DEFAULT_MAX_ORDERS_PER_MINUTE
    max_orders_per_day: int = DEFAULT_MAX_ORDERS_PER_DAY
    max_daily_loss: float = DEFAULT_MAX_DAILY_LOSS
    max_consecutive_losses: int = DEFAULT_MAX_CONSECUTIVE_LOSSES
    max_consecutive_rejects: int = DEFAULT_MAX_CONSECUTIVE_REJECTS
    max_notional_exposure: float = DEFAULT_MAX_NOTIONAL_EXPOSURE
    news_blackout_enabled: bool = DEFAULT_NEWS_BLACKOUT_ENABLED
    news_blackout_minutes_before: int = DEFAULT_NEWS_BLACKOUT_MINUTES_BEFORE
    news_blackout_minutes_after: int = DEFAULT_NEWS_BLACKOUT_MINUTES_AFTER

    def to_dict(self) -> dict[str, Any]:
        return {
            "max_lot": self.max_lot,
            "max_daily_drawdown_pct": self.max_daily_drawdown_pct,
            "max_open_positions": self.max_open_positions,
            "allowed_symbols": list(self.allowed_symbols),
            "require_sl": self.require_sl,
            "allow_live_execution": self.allow_live_execution,
        }

    def to_full_dict(self) -> dict[str, Any]:
        return {
            **self.to_dict(),
            "autonomy_mode": self.autonomy_mode,
            "max_orders_per_minute": self.max_orders_per_minute,
            "max_orders_per_day": self.max_orders_per_day,
            "max_daily_loss": self.max_daily_loss,
            "max_consecutive_losses": self.max_consecutive_losses,
            "max_consecutive_rejects": self.max_consecutive_rejects,
            "max_notional_exposure": self.max_notional_exposure,
            "news_blackout_enabled": self.news_blackout_enabled,
            "news_blackout_minutes_before": self.news_blackout_minutes_before,
            "news_blackout_minutes_after": self.news_blackout_minutes_after,
        }


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _policy_error(message: str, field_name: str | None = None) -> HTTPException:
    detail: dict[str, Any] = {"code": "invalid_risk_policy", "message": message}
    if field_name:
        detail["field"] = field_name
    return HTTPException(422, detail)


def _is_finite_number(value: Any) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(float(value))
    )


def normalize_symbol(symbol: Any) -> str:
    if not isinstance(symbol, str):
        return ""
    return symbol.strip().upper()


def _normalize_allowed_symbols(values: Any) -> tuple[str, ...]:
    if values is None:
        return ()
    if isinstance(values, str) or not isinstance(values, (list, tuple, set)):
        raise _policy_error("allowed_symbols must be a list of symbol strings.", "allowed_symbols")
    seen: list[str] = []
    for item in values:
        if not isinstance(item, str):
            raise _policy_error("Each allowed symbol must be a string.", "allowed_symbols")
        norm = normalize_symbol(item)
        if norm and norm not in seen:
            seen.append(norm)
    return tuple(seen)


def _validate_policy(data: dict[str, Any], base: RiskPolicy | None = None) -> RiskPolicy:
    current = base or RiskPolicy()

    max_lot = data.get("max_lot", current.max_lot)
    if not _is_finite_number(max_lot) or float(max_lot) <= 0 or float(max_lot) > MAX_ALLOWED_LOT:
        raise _policy_error(
            f"max_lot must be a finite number in (0, {MAX_ALLOWED_LOT}].", "max_lot"
        )

    max_dd = data.get("max_daily_drawdown_pct", current.max_daily_drawdown_pct)
    if not _is_finite_number(max_dd) or float(max_dd) <= 0 or float(max_dd) > 100.0:
        raise _policy_error(
            "max_daily_drawdown_pct must be a finite number in (0, 100].",
            "max_daily_drawdown_pct",
        )

    max_pos = data.get("max_open_positions", current.max_open_positions)
    if (
        isinstance(max_pos, bool)
        or not isinstance(max_pos, int)
        or max_pos < 0
        or max_pos > MAX_ALLOWED_OPEN_POSITIONS
    ):
        raise _policy_error(
            f"max_open_positions must be an integer in [0, {MAX_ALLOWED_OPEN_POSITIONS}].",
            "max_open_positions",
        )

    allowed_symbols = (
        _normalize_allowed_symbols(data["allowed_symbols"])
        if "allowed_symbols" in data
        else current.allowed_symbols
    )

    require_sl = data.get("require_sl", current.require_sl)
    if not isinstance(require_sl, bool):
        raise _policy_error("require_sl must be a boolean.", "require_sl")

    allow_live = data.get("allow_live_execution", current.allow_live_execution)
    if not isinstance(allow_live, bool):
        raise _policy_error("allow_live_execution must be a boolean.", "allow_live_execution")

    autonomy_mode = str(data.get("autonomy_mode", current.autonomy_mode) or DEFAULT_AUTONOMY_MODE).strip().upper()
    if autonomy_mode not in VALID_AUTONOMY_MODES:
        raise _policy_error(
            f"autonomy_mode must be one of {sorted(VALID_AUTONOMY_MODES)}.",
            "autonomy_mode",
        )

    max_opm = data.get("max_orders_per_minute", current.max_orders_per_minute)
    if isinstance(max_opm, bool) or not isinstance(max_opm, int) or max_opm < 1 or max_opm > 1000:
        raise _policy_error("max_orders_per_minute must be an integer in [1, 1000].", "max_orders_per_minute")

    max_opd = data.get("max_orders_per_day", current.max_orders_per_day)
    if isinstance(max_opd, bool) or not isinstance(max_opd, int) or max_opd < 1 or max_opd > 100_000:
        raise _policy_error("max_orders_per_day must be an integer in [1, 100000].", "max_orders_per_day")

    max_daily_loss = data.get("max_daily_loss", current.max_daily_loss)
    if not _is_finite_number(max_daily_loss) or float(max_daily_loss) < 0:
        raise _policy_error("max_daily_loss must be a non-negative finite number.", "max_daily_loss")

    max_consec_losses = data.get("max_consecutive_losses", current.max_consecutive_losses)
    if isinstance(max_consec_losses, bool) or not isinstance(max_consec_losses, int) or max_consec_losses < 0 or max_consec_losses > 100:
        raise _policy_error("max_consecutive_losses must be an integer in [0, 100].", "max_consecutive_losses")

    max_consec_rejects = data.get("max_consecutive_rejects", current.max_consecutive_rejects)
    if isinstance(max_consec_rejects, bool) or not isinstance(max_consec_rejects, int) or max_consec_rejects < 0 or max_consec_rejects > 100:
        raise _policy_error("max_consecutive_rejects must be an integer in [0, 100].", "max_consecutive_rejects")

    max_notional = data.get("max_notional_exposure", current.max_notional_exposure)
    if not _is_finite_number(max_notional) or float(max_notional) < 0:
        raise _policy_error("max_notional_exposure must be a non-negative finite number.", "max_notional_exposure")

    news_blackout_enabled = data.get(
        "news_blackout_enabled",
        data.get("newsBlackoutEnabled", current.news_blackout_enabled),
    )
    if not isinstance(news_blackout_enabled, bool):
        raise _policy_error("news_blackout_enabled must be a boolean.", "news_blackout_enabled")

    news_blackout_before = data.get(
        "news_blackout_minutes_before",
        data.get("newsBlackoutMinutesBefore", current.news_blackout_minutes_before),
    )
    if (
        isinstance(news_blackout_before, bool)
        or not isinstance(news_blackout_before, int)
        or news_blackout_before < 0
        or news_blackout_before > MAX_NEWS_BLACKOUT_MINUTES
    ):
        raise _policy_error(
            f"news_blackout_minutes_before must be an integer in [0, {MAX_NEWS_BLACKOUT_MINUTES}].",
            "news_blackout_minutes_before",
        )

    news_blackout_after = data.get(
        "news_blackout_minutes_after",
        data.get("newsBlackoutMinutesAfter", current.news_blackout_minutes_after),
    )
    if (
        isinstance(news_blackout_after, bool)
        or not isinstance(news_blackout_after, int)
        or news_blackout_after < 0
        or news_blackout_after > MAX_NEWS_BLACKOUT_MINUTES
    ):
        raise _policy_error(
            f"news_blackout_minutes_after must be an integer in [0, {MAX_NEWS_BLACKOUT_MINUTES}].",
            "news_blackout_minutes_after",
        )

    return RiskPolicy(
        max_lot=float(max_lot),
        max_daily_drawdown_pct=float(max_dd),
        max_open_positions=int(max_pos),
        allowed_symbols=allowed_symbols,
        require_sl=require_sl,
        allow_live_execution=allow_live,
        autonomy_mode=autonomy_mode,
        max_orders_per_minute=int(max_opm),
        max_orders_per_day=int(max_opd),
        max_daily_loss=float(max_daily_loss),
        max_consecutive_losses=int(max_consec_losses),
        max_consecutive_rejects=int(max_consec_rejects),
        max_notional_exposure=float(max_notional),
        news_blackout_enabled=news_blackout_enabled,
        news_blackout_minutes_before=int(news_blackout_before),
        news_blackout_minutes_after=int(news_blackout_after),
    )


def _ensure_risk_columns(db: Any) -> None:
    cols = {row["name"] for row in db.execute("PRAGMA table_info(agent_risk_policies)").fetchall()}
    migrations = (
        ("autonomy_mode", "TEXT NOT NULL DEFAULT 'APPROVAL_REQUIRED'"),
        ("max_orders_per_minute", "INTEGER NOT NULL DEFAULT 20"),
        ("max_orders_per_day", "INTEGER NOT NULL DEFAULT 200"),
        ("max_daily_loss", "REAL NOT NULL DEFAULT 0.0"),
        ("max_consecutive_losses", "INTEGER NOT NULL DEFAULT 3"),
        ("max_consecutive_rejects", "INTEGER NOT NULL DEFAULT 3"),
        ("max_notional_exposure", "REAL NOT NULL DEFAULT 0.0"),
        ("news_blackout_enabled", "INTEGER NOT NULL DEFAULT 0"),
        ("news_blackout_minutes_before", "INTEGER NOT NULL DEFAULT 15"),
        ("news_blackout_minutes_after", "INTEGER NOT NULL DEFAULT 15"),
    )
    for col_name, col_def in migrations:
        if col_name not in cols:
            db.execute(f"ALTER TABLE agent_risk_policies ADD COLUMN {col_name} {col_def}")


@contextmanager
def _risk_connection() -> Iterator[Any]:
    with connection() as db:
        db.execute(
            """CREATE TABLE IF NOT EXISTS agent_risk_policies (
                owner_id TEXT PRIMARY KEY,
                max_lot REAL NOT NULL DEFAULT 1.0,
                max_daily_drawdown_pct REAL NOT NULL DEFAULT 3.0,
                max_open_positions INTEGER NOT NULL DEFAULT 5,
                allowed_symbols TEXT NOT NULL DEFAULT '[]',
                require_sl INTEGER NOT NULL DEFAULT 1,
                allow_live_execution INTEGER NOT NULL DEFAULT 0,
                autonomy_mode TEXT NOT NULL DEFAULT 'APPROVAL_REQUIRED',
                max_orders_per_minute INTEGER NOT NULL DEFAULT 20,
                max_orders_per_day INTEGER NOT NULL DEFAULT 200,
                max_daily_loss REAL NOT NULL DEFAULT 0.0,
                max_consecutive_losses INTEGER NOT NULL DEFAULT 3,
                max_consecutive_rejects INTEGER NOT NULL DEFAULT 3,
                max_notional_exposure REAL NOT NULL DEFAULT 0.0,
                news_blackout_enabled INTEGER NOT NULL DEFAULT 0,
                news_blackout_minutes_before INTEGER NOT NULL DEFAULT 15,
                news_blackout_minutes_after INTEGER NOT NULL DEFAULT 15,
                updated_at TEXT NOT NULL
            )"""
        )
        _ensure_risk_columns(db)
        yield db


def _from_row(row: Any) -> RiskPolicy:
    try:
        symbols_raw = json.loads(row["allowed_symbols"])
        symbols = tuple(
            normalize_symbol(item)
            for item in symbols_raw
            if isinstance(item, str) and normalize_symbol(item)
        )
    except (TypeError, ValueError):
        symbols = ()
    keys = row.keys() if hasattr(row, "keys") else ()
    return RiskPolicy(
        max_lot=float(row["max_lot"]),
        max_daily_drawdown_pct=float(row["max_daily_drawdown_pct"]),
        max_open_positions=int(row["max_open_positions"]),
        allowed_symbols=symbols,
        require_sl=bool(row["require_sl"]),
        allow_live_execution=bool(row["allow_live_execution"]),
        autonomy_mode=str(row["autonomy_mode"]) if "autonomy_mode" in keys else DEFAULT_AUTONOMY_MODE,
        max_orders_per_minute=int(row["max_orders_per_minute"]) if "max_orders_per_minute" in keys else DEFAULT_MAX_ORDERS_PER_MINUTE,
        max_orders_per_day=int(row["max_orders_per_day"]) if "max_orders_per_day" in keys else DEFAULT_MAX_ORDERS_PER_DAY,
        max_daily_loss=float(row["max_daily_loss"]) if "max_daily_loss" in keys else DEFAULT_MAX_DAILY_LOSS,
        max_consecutive_losses=int(row["max_consecutive_losses"]) if "max_consecutive_losses" in keys else DEFAULT_MAX_CONSECUTIVE_LOSSES,
        max_consecutive_rejects=int(row["max_consecutive_rejects"]) if "max_consecutive_rejects" in keys else DEFAULT_MAX_CONSECUTIVE_REJECTS,
        max_notional_exposure=float(row["max_notional_exposure"]) if "max_notional_exposure" in keys else DEFAULT_MAX_NOTIONAL_EXPOSURE,
        news_blackout_enabled=bool(row["news_blackout_enabled"]) if "news_blackout_enabled" in keys else DEFAULT_NEWS_BLACKOUT_ENABLED,
        news_blackout_minutes_before=int(row["news_blackout_minutes_before"]) if "news_blackout_minutes_before" in keys else DEFAULT_NEWS_BLACKOUT_MINUTES_BEFORE,
        news_blackout_minutes_after=int(row["news_blackout_minutes_after"]) if "news_blackout_minutes_after" in keys else DEFAULT_NEWS_BLACKOUT_MINUTES_AFTER,
    )


def get_policy(owner_id: str) -> RiskPolicy:
    """Return the user's RiskPolicy (or safe defaults if not yet customized)."""

    with _risk_connection() as db:
        row = db.execute(
            "SELECT * FROM agent_risk_policies WHERE owner_id=?", (owner_id,)
        ).fetchone()
    return _from_row(row) if row is not None else RiskPolicy()


def save_policy(owner_id: str, policy_input: RiskPolicy | dict[str, Any]) -> RiskPolicy:
    """Validate and persist the user's RiskPolicy."""

    current = get_policy(owner_id)
    if isinstance(policy_input, RiskPolicy):
        validated = _validate_policy(policy_input.to_full_dict(), base=current)
    elif isinstance(policy_input, dict):
        validated = _validate_policy(policy_input, base=current)
    else:
        raise _policy_error("Risk policy must be an object.")

    with _risk_connection() as db:
        db.execute(
            """INSERT INTO agent_risk_policies(
                owner_id, max_lot, max_daily_drawdown_pct, max_open_positions,
                allowed_symbols, require_sl, allow_live_execution,
                autonomy_mode, max_orders_per_minute, max_orders_per_day,
                max_daily_loss, max_consecutive_losses, max_consecutive_rejects,
                max_notional_exposure, news_blackout_enabled,
                news_blackout_minutes_before, news_blackout_minutes_after, updated_at
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(owner_id) DO UPDATE SET
                max_lot=excluded.max_lot,
                max_daily_drawdown_pct=excluded.max_daily_drawdown_pct,
                max_open_positions=excluded.max_open_positions,
                allowed_symbols=excluded.allowed_symbols,
                require_sl=excluded.require_sl,
                allow_live_execution=excluded.allow_live_execution,
                autonomy_mode=excluded.autonomy_mode,
                max_orders_per_minute=excluded.max_orders_per_minute,
                max_orders_per_day=excluded.max_orders_per_day,
                max_daily_loss=excluded.max_daily_loss,
                max_consecutive_losses=excluded.max_consecutive_losses,
                max_consecutive_rejects=excluded.max_consecutive_rejects,
                max_notional_exposure=excluded.max_notional_exposure,
                news_blackout_enabled=excluded.news_blackout_enabled,
                news_blackout_minutes_before=excluded.news_blackout_minutes_before,
                news_blackout_minutes_after=excluded.news_blackout_minutes_after,
                updated_at=excluded.updated_at""",
            (
                owner_id,
                validated.max_lot,
                validated.max_daily_drawdown_pct,
                validated.max_open_positions,
                json.dumps(list(validated.allowed_symbols)),
                int(validated.require_sl),
                int(validated.allow_live_execution),
                validated.autonomy_mode,
                validated.max_orders_per_minute,
                validated.max_orders_per_day,
                validated.max_daily_loss,
                validated.max_consecutive_losses,
                validated.max_consecutive_rejects,
                validated.max_notional_exposure,
                int(validated.news_blackout_enabled),
                validated.news_blackout_minutes_before,
                validated.news_blackout_minutes_after,
                _now_iso(),
            ),
        )
    return validated


def _violation(code: str, field_name: str, message: str, **extra: Any) -> dict[str, Any]:
    return {"code": code, "field": field_name, "message": message, **extra}


def _warning(code: str, field_name: str, message: str, **extra: Any) -> dict[str, Any]:
    return {"code": code, "field": field_name, "message": message, **extra}


def _check_symbol_allowed(
    policy: RiskPolicy,
    symbol: Any,
    violations: list[dict[str, Any]],
    *,
    required: bool = True,
    field_name: str = "symbol",
) -> None:
    norm = normalize_symbol(symbol)
    if not norm:
        if required:
            violations.append(
                _violation("missing_symbol", field_name, "Order symbol is required.")
            )
        return
    if policy.allowed_symbols and norm not in {
        normalize_symbol(item) for item in policy.allowed_symbols
    }:
        violations.append(
            _violation(
                "symbol_not_allowed",
                field_name,
                f"Symbol '{norm}' is not in allowed_symbols.",
                symbol=norm,
                allowedSymbols=list(policy.allowed_symbols),
            )
        )


def _evaluate_entry_order_common(
    policy: RiskPolicy,
    order: dict[str, Any],
    *,
    open_positions_count: int = 0,
    daily_drawdown_pct: float = 0.0,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    violations: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []

    _check_symbol_allowed(policy, order.get("symbol"), violations, required=True)

    qty = order.get("quantity")
    if not _is_finite_number(qty) or float(qty) <= 0:
        violations.append(
            _violation(
                "invalid_quantity",
                "quantity",
                "Order quantity must be a positive number.",
            )
        )
    elif float(qty) > policy.max_lot:
        violations.append(
            _violation(
                "max_lot_exceeded",
                "quantity",
                f"Quantity {qty} exceeds max_lot ({policy.max_lot}).",
                quantity=float(qty),
                maxLot=policy.max_lot,
            )
        )

    sl = order.get("stopLoss")
    if policy.require_sl:
        if not _is_finite_number(sl) or float(sl) <= 0:
            violations.append(
                _violation(
                    "stop_loss_required",
                    "stopLoss",
                    "A positive stopLoss is required by Risk Policy.",
                )
            )
    elif sl is not None and (not _is_finite_number(sl) or float(sl) <= 0):
        violations.append(
            _violation(
                "invalid_stop_loss",
                "stopLoss",
                "stopLoss must be a positive number when provided.",
            )
        )

    tp = order.get("takeProfit")
    if tp is None:
        warnings.append(
            _warning(
                "missing_take_profit",
                "takeProfit",
                "No takeProfit specified on order.",
            )
        )
    elif not _is_finite_number(tp) or float(tp) <= 0:
        violations.append(
            _violation(
                "invalid_take_profit",
                "takeProfit",
                "takeProfit must be a positive number when provided.",
            )
        )

    if open_positions_count >= policy.max_open_positions:
        violations.append(
            _violation(
                "max_open_positions_exceeded",
                "openPositions",
                f"Open positions ({open_positions_count}) reached max_open_positions ({policy.max_open_positions}).",
                openPositions=open_positions_count,
                maxOpenPositions=policy.max_open_positions,
            )
        )

    if daily_drawdown_pct >= policy.max_daily_drawdown_pct:
        violations.append(
            _violation(
                "max_daily_drawdown_exceeded",
                "dailyDrawdownPct",
                f"Daily drawdown ({daily_drawdown_pct:.2f}%) reached limit ({policy.max_daily_drawdown_pct:.2f}%).",
                dailyDrawdownPct=daily_drawdown_pct,
                maxDailyDrawdownPct=policy.max_daily_drawdown_pct,
            )
        )
    elif daily_drawdown_pct >= policy.max_daily_drawdown_pct * 0.8:
        warnings.append(
            _warning(
                "approaching_daily_drawdown",
                "dailyDrawdownPct",
                f"Daily drawdown ({daily_drawdown_pct:.2f}%) is approaching limit ({policy.max_daily_drawdown_pct:.2f}%).",
            )
        )

    return violations, warnings


def evaluate_live_order(
    policy: RiskPolicy,
    order: dict[str, Any],
    *,
    open_positions_count: int = 0,
    daily_drawdown_pct: float = 0.0,
    for_execution: bool = False,
) -> dict[str, Any]:
    """Evaluate a live order proposal (or execution) against ``policy``."""

    if not isinstance(order, dict):
        return {
            "passed": False,
            "violations": [
                _violation("invalid_payload", "payload", "Order payload must be an object.")
            ],
            "warnings": [],
        }

    violations, warnings = _evaluate_entry_order_common(
        policy,
        order,
        open_positions_count=open_positions_count,
        daily_drawdown_pct=daily_drawdown_pct,
    )

    side = str(order.get("side") or "").strip().upper()
    if side not in {"BUY", "SELL"}:
        violations.append(
            _violation("invalid_side", "side", "Order side must be BUY or SELL.")
        )

    order_kind = str(order.get("orderKind") or order.get("kind") or "").strip().upper()
    if order_kind not in {"MARKET", "LIMIT", "STOP"}:
        violations.append(
            _violation(
                "invalid_order_kind",
                "orderKind",
                "orderKind must be MARKET, LIMIT, or STOP.",
            )
        )
    elif order_kind in {"LIMIT", "STOP"}:
        price = order.get("price")
        if not _is_finite_number(price) or float(price) <= 0:
            violations.append(
                _violation(
                    "price_required",
                    "price",
                    f"A positive price is required for {order_kind} orders.",
                )
            )

    if not policy.allow_live_execution:
        if for_execution:
            violations.append(
                _violation(
                    "live_execution_disabled",
                    "allow_live_execution",
                    "Live execution is disabled in Risk Policy.",
                )
            )
        else:
            warnings.append(
                _warning(
                    "live_execution_disabled",
                    "allow_live_execution",
                    "Live execution is disabled in Risk Policy; approval will not send a live MT5 order.",
                )
            )

    return {
        "passed": len(violations) == 0,
        "violations": violations,
        "warnings": warnings,
    }


def evaluate_portfolio_adjustment(
    policy: RiskPolicy,
    payload: dict[str, Any],
    *,
    open_positions_count: int = 0,
    daily_drawdown_pct: float = 0.0,
) -> dict[str, Any]:
    """Evaluate a portfolio adjustment proposal against ``policy``."""

    violations: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []

    if not isinstance(payload, dict):
        return {
            "passed": False,
            "violations": [
                _violation("invalid_payload", "payload", "Payload must be an object.")
            ],
            "warnings": [],
        }

    changes = payload.get("changes")
    if not isinstance(changes, list) or len(changes) == 0:
        violations.append(
            _violation(
                "empty_changes",
                "changes",
                "Portfolio adjustment must include at least one change.",
            )
        )
        return {"passed": False, "violations": violations, "warnings": warnings}

    for idx, change in enumerate(changes):
        prefix = f"changes[{idx}]"
        if not isinstance(change, dict):
            violations.append(
                _violation("invalid_change", prefix, "Each change must be an object.")
            )
            continue

        action = str(change.get("action") or "").strip()
        if action not in ALLOWED_ADJUSTMENT_ACTIONS:
            violations.append(
                _violation(
                    "unsupported_action",
                    f"{prefix}.action",
                    f"Unsupported adjustment action '{action}'.",
                    allowedActions=sorted(ALLOWED_ADJUSTMENT_ACTIONS),
                )
            )
            continue

        if action == "update_copy_route":
            source_id = str(change.get("sourceInstanceId") or "").strip()
            if not source_id:
                violations.append(
                    _violation(
                        "missing_source_instance",
                        f"{prefix}.sourceInstanceId",
                        "sourceInstanceId is required for update_copy_route.",
                    )
                )
            targets = change.get("targetInstanceIds")
            enabled = change.get("enabled", True)
            if not isinstance(targets, list) or any(
                not isinstance(t, str) or not t.strip() for t in targets
            ):
                violations.append(
                    _violation(
                        "invalid_target_instances",
                        f"{prefix}.targetInstanceIds",
                        "targetInstanceIds must be a list of non-empty instance IDs.",
                    )
                )
            elif enabled and len(targets) == 0:
                violations.append(
                    _violation(
                        "empty_target_instances",
                        f"{prefix}.targetInstanceIds",
                        "Enabled copy route requires at least one target instance.",
                    )
                )

            mult = change.get("lotMultiplier")
            if mult is not None:
                if (
                    not _is_finite_number(mult)
                    or float(mult) <= 0
                    or float(mult) > MAX_COPY_LOT_MULTIPLIER
                ):
                    violations.append(
                        _violation(
                            "invalid_lot_multiplier",
                            f"{prefix}.lotMultiplier",
                            f"lotMultiplier must be in (0, {MAX_COPY_LOT_MULTIPLIER}].",
                        )
                    )
                elif float(mult) > 1.0:
                    warnings.append(
                        _warning(
                            "elevated_lot_multiplier",
                            f"{prefix}.lotMultiplier",
                            f"Copy route lotMultiplier ({mult}x) exceeds 1.0x.",
                        )
                    )
            if enabled and daily_drawdown_pct >= policy.max_daily_drawdown_pct:
                violations.append(
                    _violation(
                        "max_daily_drawdown_exceeded",
                        "dailyDrawdownPct",
                        "Cannot enable copy route while daily drawdown limit is breached.",
                    )
                )
            continue

        # Position / order management actions: close_partial, close_full, modify_sl_tp, cancel_order
        if change.get("symbol") is not None:
            _check_symbol_allowed(
                policy,
                change.get("symbol"),
                violations,
                required=False,
                field_name=f"{prefix}.symbol",
            )

        if action == "close_partial":
            qty = change.get("quantity")
            if not _is_finite_number(qty) or float(qty) <= 0:
                violations.append(
                    _violation(
                        "invalid_quantity",
                        f"{prefix}.quantity",
                        "close_partial requires a positive quantity.",
                    )
                )
            elif float(qty) > policy.max_lot:
                violations.append(
                    _violation(
                        "max_lot_exceeded",
                        f"{prefix}.quantity",
                        f"Quantity {qty} exceeds max_lot ({policy.max_lot}).",
                    )
                )

        if action == "modify_sl_tp" and policy.require_sl:
            if "stopLoss" in change:
                sl = change.get("stopLoss")
                if not _is_finite_number(sl) or float(sl) <= 0:
                    violations.append(
                        _violation(
                            "stop_loss_required",
                            f"{prefix}.stopLoss",
                            "Cannot remove or zero stopLoss while require_sl is enabled.",
                        )
                    )

    if daily_drawdown_pct >= policy.max_daily_drawdown_pct:
        warnings.append(
            _warning(
                "daily_drawdown_breached",
                "dailyDrawdownPct",
                f"Account daily drawdown ({daily_drawdown_pct:.2f}%) is at or above limit ({policy.max_daily_drawdown_pct:.2f}%).",
            )
        )

    return {
        "passed": len(violations) == 0,
        "violations": violations,
        "warnings": warnings,
    }


def evaluate_paper_order(
    policy: RiskPolicy,
    order: dict[str, Any],
    *,
    open_positions_count: int = 0,
    daily_drawdown_pct: float = 0.0,
) -> dict[str, Any]:
    """Evaluate a paper broker order against ``policy``."""

    if not isinstance(order, dict):
        return {
            "passed": False,
            "violations": [
                _violation("invalid_payload", "payload", "Order payload must be an object.")
            ],
            "warnings": [],
        }

    action = str(order.get("action") or "place").strip().lower()
    if action in {"close", "cancel"}:
        violations: list[dict[str, Any]] = []
        if order.get("symbol") is not None:
            _check_symbol_allowed(policy, order.get("symbol"), violations, required=False)
        return {"passed": len(violations) == 0, "violations": violations, "warnings": []}

    if action == "modify":
        violations = []
        if order.get("symbol") is not None:
            _check_symbol_allowed(policy, order.get("symbol"), violations, required=False)
        if policy.require_sl and "stopLoss" in order:
            sl = order.get("stopLoss")
            if not _is_finite_number(sl) or float(sl) <= 0:
                violations.append(
                    _violation(
                        "stop_loss_required",
                        "stopLoss",
                        "Cannot clear stopLoss while require_sl is enabled.",
                    )
                )
        return {"passed": len(violations) == 0, "violations": violations, "warnings": []}

    # Default: placing a new paper order
    violations, warnings = _evaluate_entry_order_common(
        policy,
        order,
        open_positions_count=open_positions_count,
        daily_drawdown_pct=daily_drawdown_pct,
    )
    return {
        "passed": len(violations) == 0,
        "violations": violations,
        "warnings": warnings,
    }
