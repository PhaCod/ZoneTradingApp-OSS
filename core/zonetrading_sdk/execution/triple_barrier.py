"""Issue #84: Triple-Barrier Position Executor (pure Python stdlib + SQLite WAL).

Implements Lopez de Prado triple-barrier position management:
- Upper barrier: ``PROFIT_TAKE`` (percentage or explicit price)
- Lower barrier: ``STOP_LOSS`` (percentage or explicit price) + ratcheting ``TRAILING_STOP``
- Vertical barrier: ``TIME_LIMIT`` (elapsed seconds since open)

Design guarantees:
- Deterministic pure-function barrier evaluation identical across ``backtest``,
  ``paper``, and ``live`` execution modes.
- SQLite WAL persistence so open positions, watermarks, trailing activation state,
  and exit receipts survive process restarts seamlessly.
- Automatic exit order submission routed through ``ExecutionRouter.submit_order``
  with ``reduce_only=True`` so Trading Protections (#46), Autonomous Guard / Kill
  Switch (#40), News Blackout, and Risk Gate NEVER block protective exits.
"""

from __future__ import annotations

import json
import math
import sqlite3
import threading
import time
import uuid
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from zonetrading_sdk.models import ExecutionReceipt, OrderRequest, PositionSide, TradeMode

BarrierTrigger = Literal[
    "PROFIT_TAKE",
    "STOP_LOSS",
    "TRAILING_STOP",
    "TIME_LIMIT",
    "MANUAL",
]
PositionStatus = Literal["OPEN", "CLOSING", "CLOSED", "FAILED"]
ExecutionMode = Literal["backtest", "paper", "live"]

_VALID_SIDES = ("LONG", "SHORT")
_VALID_MODES = ("backtest", "paper", "live")
_VALID_STATUSES = ("OPEN", "CLOSING", "CLOSED", "FAILED")


def _require_pos_finite(name: str, value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite positive number (got {value!r}).")
    out = float(value)
    if not math.isfinite(out) or out <= 0.0:
        raise ValueError(f"{name} must be finite and > 0 (got {value!r}).")
    return out


def _require_nonneg_finite(name: str, value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite non-negative number (got {value!r}).")
    out = float(value)
    if not math.isfinite(out) or out < 0.0:
        raise ValueError(f"{name} must be finite and >= 0 (got {value!r}).")
    return out


def _opt_pos_finite(name: str, value: Any) -> float | None:
    if value is None:
        return None
    return _require_pos_finite(name, value)


@dataclass(frozen=True)
class TripleBarrierConfig:
    """Configuration for upper (TP), lower (SL / trailing), and vertical (time) barriers."""

    take_profit_pct: float | None = None
    take_profit_price: float | None = None
    stop_loss_pct: float | None = None
    stop_loss_price: float | None = None
    time_limit_sec: float | None = None
    trailing_stop_pct: float | None = None
    trailing_activation_pct: float = 0.0

    def __post_init__(self) -> None:
        tp_pct = _opt_pos_finite("take_profit_pct", self.take_profit_pct)
        tp_px = _opt_pos_finite("take_profit_price", self.take_profit_price)
        sl_pct = _opt_pos_finite("stop_loss_pct", self.stop_loss_pct)
        sl_px = _opt_pos_finite("stop_loss_price", self.stop_loss_price)
        tl_sec = _opt_pos_finite("time_limit_sec", self.time_limit_sec)
        tr_pct = _opt_pos_finite("trailing_stop_pct", self.trailing_stop_pct)
        tr_act = _require_nonneg_finite(
            "trailing_activation_pct", self.trailing_activation_pct
        )

        if (
            tp_pct is None
            and tp_px is None
            and sl_pct is None
            and sl_px is None
            and tl_sec is None
            and tr_pct is None
        ):
            raise ValueError(
                "TripleBarrierConfig requires at least one barrier "
                "(take_profit, stop_loss, trailing_stop, or time_limit_sec)."
            )

        object.__setattr__(self, "take_profit_pct", tp_pct)
        object.__setattr__(self, "take_profit_price", tp_px)
        object.__setattr__(self, "stop_loss_pct", sl_pct)
        object.__setattr__(self, "stop_loss_price", sl_px)
        object.__setattr__(self, "time_limit_sec", tl_sec)
        object.__setattr__(self, "trailing_stop_pct", tr_pct)
        object.__setattr__(self, "trailing_activation_pct", tr_act)

    def to_dict(self) -> dict[str, Any]:
        return {
            "take_profit_pct": self.take_profit_pct,
            "take_profit_price": self.take_profit_price,
            "stop_loss_pct": self.stop_loss_pct,
            "stop_loss_price": self.stop_loss_price,
            "time_limit_sec": self.time_limit_sec,
            "trailing_stop_pct": self.trailing_stop_pct,
            "trailing_activation_pct": self.trailing_activation_pct,
        }

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> TripleBarrierConfig:
        return cls(
            take_profit_pct=data.get("take_profit_pct"),
            take_profit_price=data.get("take_profit_price"),
            stop_loss_pct=data.get("stop_loss_pct"),
            stop_loss_price=data.get("stop_loss_price"),
            time_limit_sec=data.get("time_limit_sec"),
            trailing_stop_pct=data.get("trailing_stop_pct"),
            trailing_activation_pct=float(data.get("trailing_activation_pct", 0.0)),
        )


@dataclass
class TripleBarrierPosition:
    """Tracked position managed by triple-barrier exit rules."""

    position_id: str
    symbol: str
    side: PositionSide
    entry_price: float
    qty: float
    opened_at_sec: float
    config: TripleBarrierConfig
    high_water_mark: float | None = None
    low_water_mark: float | None = None
    trailing_active: bool = False
    status: PositionStatus = "OPEN"
    owner_id: str = ""
    account_key: str = ""
    trade_mode: TradeMode = "PAPER"
    execution_mode: ExecutionMode = "paper"
    strategy_id: str | None = None
    actor_type: str = "bot"
    actor_id: str | None = None
    bot_id: str | None = None
    exit_reason: BarrierTrigger | None = None
    exit_price: float | None = None
    closed_at_sec: float | None = None
    exit_client_order_id: str | None = None
    exit_broker_order_id: str | None = None
    realized_pnl: float | None = None
    realized_pnl_pct: float | None = None
    metadata: dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self.position_id = str(self.position_id or "").strip()
        if not self.position_id:
            raise ValueError("position_id must be non-empty.")
        self.symbol = str(self.symbol or "").strip()
        if not self.symbol:
            raise ValueError("symbol must be non-empty.")
        side_up = str(self.side or "").strip().upper()
        if side_up not in _VALID_SIDES:
            raise ValueError(f"side must be 'LONG' or 'SHORT' (got {self.side!r}).")
        self.side = side_up  # type: ignore[assignment]
        self.entry_price = _require_pos_finite("entry_price", self.entry_price)
        self.qty = _require_pos_finite("qty", self.qty)
        self.opened_at_sec = float(self.opened_at_sec)
        if not math.isfinite(self.opened_at_sec):
            raise ValueError("opened_at_sec must be finite.")
        if self.high_water_mark is None:
            self.high_water_mark = self.entry_price
        else:
            self.high_water_mark = _require_pos_finite(
                "high_water_mark", self.high_water_mark
            )
        if self.low_water_mark is None:
            self.low_water_mark = self.entry_price
        else:
            self.low_water_mark = _require_pos_finite(
                "low_water_mark", self.low_water_mark
            )
        if self.execution_mode not in _VALID_MODES:
            raise ValueError(
                f"execution_mode must be one of {_VALID_MODES} (got {self.execution_mode!r})."
            )
        if self.status not in _VALID_STATUSES:
            raise ValueError(
                f"status must be one of {_VALID_STATUSES} (got {self.status!r})."
            )
        self.trailing_active = bool(self.trailing_active)
        self.metadata = dict(self.metadata) if self.metadata is not None else {}

    def effective_take_profit_price(self) -> float | None:
        if self.config.take_profit_price is not None:
            return self.config.take_profit_price
        if self.config.take_profit_pct is not None:
            if self.side == "LONG":
                return self.entry_price * (1.0 + self.config.take_profit_pct)
            return self.entry_price * (1.0 - self.config.take_profit_pct)
        return None

    def effective_stop_loss_price(self) -> float | None:
        if self.config.stop_loss_price is not None:
            return self.config.stop_loss_price
        if self.config.stop_loss_pct is not None:
            if self.side == "LONG":
                return self.entry_price * (1.0 - self.config.stop_loss_pct)
            return self.entry_price * (1.0 + self.config.stop_loss_pct)
        return None

    def effective_trailing_stop_price(
        self,
        *,
        high_water_mark: float | None = None,
        low_water_mark: float | None = None,
        trailing_active: bool | None = None,
    ) -> float | None:
        if self.config.trailing_stop_pct is None:
            return None
        active = self.trailing_active if trailing_active is None else trailing_active
        if not active:
            return None
        if self.side == "LONG":
            hwm = self.high_water_mark if high_water_mark is None else high_water_mark
            assert hwm is not None
            return hwm * (1.0 - self.config.trailing_stop_pct)
        lwm = self.low_water_mark if low_water_mark is None else low_water_mark
        assert lwm is not None
        return lwm * (1.0 + self.config.trailing_stop_pct)

    def effective_deadline_sec(self) -> float | None:
        if self.config.time_limit_sec is None:
            return None
        return self.opened_at_sec + self.config.time_limit_sec

    def close_order_side(self) -> Literal["BUY", "SELL"]:
        return "SELL" if self.side == "LONG" else "BUY"

    def compute_pnl(self, exit_price: float) -> tuple[float, float]:
        direction = 1.0 if self.side == "LONG" else -1.0
        pnl = direction * (exit_price - self.entry_price) * self.qty
        pnl_pct = direction * ((exit_price - self.entry_price) / self.entry_price) * 100.0
        return pnl, pnl_pct


@dataclass(frozen=True)
class BarrierEvaluation:
    """Deterministic result of evaluating a position's triple barriers at a tick/bar."""

    triggered: bool
    reason: BarrierTrigger | None
    trigger_price: float | None
    new_high_water_mark: float
    new_low_water_mark: float
    trailing_active: bool
    evaluated_at_sec: float


@dataclass(frozen=True)
class BarrierExitResult:
    """Outcome emitted when a triple-barrier exit triggers and executes."""

    position_id: str
    symbol: str
    side: PositionSide
    reason: BarrierTrigger
    trigger_price: float
    exit_price: float
    qty: float
    realized_pnl: float
    realized_pnl_pct: float
    closed_at_sec: float
    execution_mode: ExecutionMode
    reduce_only: bool = True
    receipt: ExecutionReceipt | None = None


def evaluate_barriers(
    position: TripleBarrierPosition,
    price: float,
    now_sec: float,
    *,
    high: float | None = None,
    low: float | None = None,
) -> BarrierEvaluation:
    """Pure, deterministic triple-barrier evaluator identical across backtest/paper/live.

    Priority order (conservative / risk-first):
    1. ``STOP_LOSS``
    2. ``TRAILING_STOP`` (once activated; ratchets strictly in the favorable direction)
    3. ``PROFIT_TAKE``
    4. ``TIME_LIMIT``
    """
    px = _require_pos_finite("price", price)
    now = float(now_sec)
    if not math.isfinite(now):
        raise ValueError("now_sec must be finite.")

    obs_high = max(px, _require_pos_finite("high", high)) if high is not None else px
    obs_low = min(px, _require_pos_finite("low", low)) if low is not None else px

    prev_hwm = float(position.high_water_mark or position.entry_price)
    prev_lwm = float(position.low_water_mark or position.entry_price)
    new_hwm = max(prev_hwm, obs_high)
    new_lwm = min(prev_lwm, obs_low)

    # Check trailing stop activation (one-way latch)
    trailing_active = bool(position.trailing_active)
    if position.config.trailing_stop_pct is not None and not trailing_active:
        if position.side == "LONG":
            favorable_move = (new_hwm - position.entry_price) / position.entry_price
        else:
            favorable_move = (position.entry_price - new_lwm) / position.entry_price
        if favorable_move >= position.config.trailing_activation_pct - 1e-12:
            trailing_active = True

    sl_price = position.effective_stop_loss_price()
    tp_price = position.effective_take_profit_price()
    trail_price = position.effective_trailing_stop_price(
        high_water_mark=new_hwm,
        low_water_mark=new_lwm,
        trailing_active=trailing_active,
    )
    deadline = position.effective_deadline_sec()

    # 1. STOP_LOSS (highest priority for capital preservation)
    if sl_price is not None:
        if position.side == "LONG" and obs_low <= sl_price + 1e-12:
            return BarrierEvaluation(
                triggered=True,
                reason="STOP_LOSS",
                trigger_price=sl_price,
                new_high_water_mark=new_hwm,
                new_low_water_mark=new_lwm,
                trailing_active=trailing_active,
                evaluated_at_sec=now,
            )
        if position.side == "SHORT" and obs_high >= sl_price - 1e-12:
            return BarrierEvaluation(
                triggered=True,
                reason="STOP_LOSS",
                trigger_price=sl_price,
                new_high_water_mark=new_hwm,
                new_low_water_mark=new_lwm,
                trailing_active=trailing_active,
                evaluated_at_sec=now,
            )

    # 2. TRAILING_STOP
    if trail_price is not None:
        if position.side == "LONG" and obs_low <= trail_price + 1e-12:
            return BarrierEvaluation(
                triggered=True,
                reason="TRAILING_STOP",
                trigger_price=trail_price,
                new_high_water_mark=new_hwm,
                new_low_water_mark=new_lwm,
                trailing_active=trailing_active,
                evaluated_at_sec=now,
            )
        if position.side == "SHORT" and obs_high >= trail_price - 1e-12:
            return BarrierEvaluation(
                triggered=True,
                reason="TRAILING_STOP",
                trigger_price=trail_price,
                new_high_water_mark=new_hwm,
                new_low_water_mark=new_lwm,
                trailing_active=trailing_active,
                evaluated_at_sec=now,
            )

    # 3. PROFIT_TAKE
    if tp_price is not None:
        if position.side == "LONG" and obs_high >= tp_price - 1e-12:
            return BarrierEvaluation(
                triggered=True,
                reason="PROFIT_TAKE",
                trigger_price=tp_price,
                new_high_water_mark=new_hwm,
                new_low_water_mark=new_lwm,
                trailing_active=trailing_active,
                evaluated_at_sec=now,
            )
        if position.side == "SHORT" and obs_low <= tp_price + 1e-12:
            return BarrierEvaluation(
                triggered=True,
                reason="PROFIT_TAKE",
                trigger_price=tp_price,
                new_high_water_mark=new_hwm,
                new_low_water_mark=new_lwm,
                trailing_active=trailing_active,
                evaluated_at_sec=now,
            )

    # 4. TIME_LIMIT (vertical barrier)
    if deadline is not None and now >= deadline - 1e-12:
        return BarrierEvaluation(
            triggered=True,
            reason="TIME_LIMIT",
            trigger_price=px,
            new_high_water_mark=new_hwm,
            new_low_water_mark=new_lwm,
            trailing_active=trailing_active,
            evaluated_at_sec=now,
        )

    return BarrierEvaluation(
        triggered=False,
        reason=None,
        trigger_price=None,
        new_high_water_mark=new_hwm,
        new_low_water_mark=new_lwm,
        trailing_active=trailing_active,
        evaluated_at_sec=now,
    )


_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS triple_barrier_positions (
    position_id TEXT PRIMARY KEY,
    symbol TEXT NOT NULL,
    side TEXT NOT NULL,
    entry_price REAL NOT NULL,
    qty REAL NOT NULL,
    opened_at_sec REAL NOT NULL,
    config_json TEXT NOT NULL,
    high_water_mark REAL NOT NULL,
    low_water_mark REAL NOT NULL,
    trailing_active INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    owner_id TEXT NOT NULL DEFAULT '',
    account_key TEXT NOT NULL DEFAULT '',
    trade_mode TEXT NOT NULL DEFAULT 'PAPER',
    execution_mode TEXT NOT NULL DEFAULT 'paper',
    strategy_id TEXT,
    actor_type TEXT NOT NULL DEFAULT 'bot',
    actor_id TEXT,
    bot_id TEXT,
    exit_reason TEXT,
    exit_price REAL,
    closed_at_sec REAL,
    exit_client_order_id TEXT,
    exit_broker_order_id TEXT,
    realized_pnl REAL,
    realized_pnl_pct REAL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    updated_at_sec REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tb_status_symbol
ON triple_barrier_positions(status, symbol);
"""


class TripleBarrierExecutor:
    """SQLite WAL-persisted triple-barrier position manager & protective exit executor."""

    def __init__(
        self,
        *,
        db_path: str | Path | None = None,
        router: Any | None = None,
        mode: ExecutionMode = "paper",
        clock: Callable[[], float] | None = None,
    ) -> None:
        if mode not in _VALID_MODES:
            raise ValueError(f"mode must be one of {_VALID_MODES} (got {mode!r}).")
        self.mode: ExecutionMode = mode
        self.router = router
        self._clock: Callable[[], float] = clock or time.time
        self._lock = threading.RLock()
        self._db_target = str(db_path) if db_path is not None else ":memory:"
        if db_path is not None:
            Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(self._db_target, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_db()
        self._positions: dict[str, TripleBarrierPosition] = {}
        self._load_all_from_db()

    def _init_db(self) -> None:
        with self._lock:
            if self._db_target != ":memory:":
                self._conn.execute("PRAGMA journal_mode=WAL")
                self._conn.execute("PRAGMA synchronous=NORMAL")
            self._conn.executescript(_SCHEMA_SQL)
            self._conn.commit()

    def _row_to_position(self, row: sqlite3.Row) -> TripleBarrierPosition:
        cfg = TripleBarrierConfig.from_dict(json.loads(row["config_json"]))
        meta = json.loads(row["metadata_json"]) if row["metadata_json"] else {}
        return TripleBarrierPosition(
            position_id=row["position_id"],
            symbol=row["symbol"],
            side=row["side"],
            entry_price=float(row["entry_price"]),
            qty=float(row["qty"]),
            opened_at_sec=float(row["opened_at_sec"]),
            config=cfg,
            high_water_mark=float(row["high_water_mark"]),
            low_water_mark=float(row["low_water_mark"]),
            trailing_active=bool(row["trailing_active"]),
            status=row["status"],
            owner_id=row["owner_id"],
            account_key=row["account_key"],
            trade_mode=row["trade_mode"],
            execution_mode=row["execution_mode"],
            strategy_id=row["strategy_id"],
            actor_type=row["actor_type"],
            actor_id=row["actor_id"],
            bot_id=row["bot_id"],
            exit_reason=row["exit_reason"],
            exit_price=float(row["exit_price"]) if row["exit_price"] is not None else None,
            closed_at_sec=(
                float(row["closed_at_sec"]) if row["closed_at_sec"] is not None else None
            ),
            exit_client_order_id=row["exit_client_order_id"],
            exit_broker_order_id=row["exit_broker_order_id"],
            realized_pnl=(
                float(row["realized_pnl"]) if row["realized_pnl"] is not None else None
            ),
            realized_pnl_pct=(
                float(row["realized_pnl_pct"])
                if row["realized_pnl_pct"] is not None
                else None
            ),
            metadata=meta,
        )

    def _load_all_from_db(self) -> None:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM triple_barrier_positions ORDER BY opened_at_sec ASC, position_id ASC"
            ).fetchall()
            self._positions = {
                row["position_id"]: self._row_to_position(row) for row in rows
            }

    def _persist_position_locked(self, pos: TripleBarrierPosition) -> None:
        now_ts = float(self._clock())
        self._conn.execute(
            """
            INSERT INTO triple_barrier_positions (
                position_id, symbol, side, entry_price, qty, opened_at_sec,
                config_json, high_water_mark, low_water_mark, trailing_active,
                status, owner_id, account_key, trade_mode, execution_mode,
                strategy_id, actor_type, actor_id, bot_id,
                exit_reason, exit_price, closed_at_sec,
                exit_client_order_id, exit_broker_order_id,
                realized_pnl, realized_pnl_pct, metadata_json, updated_at_sec
            ) VALUES (
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            )
            ON CONFLICT(position_id) DO UPDATE SET
                high_water_mark = excluded.high_water_mark,
                low_water_mark = excluded.low_water_mark,
                trailing_active = excluded.trailing_active,
                status = excluded.status,
                exit_reason = excluded.exit_reason,
                exit_price = excluded.exit_price,
                closed_at_sec = excluded.closed_at_sec,
                exit_client_order_id = excluded.exit_client_order_id,
                exit_broker_order_id = excluded.exit_broker_order_id,
                realized_pnl = excluded.realized_pnl,
                realized_pnl_pct = excluded.realized_pnl_pct,
                metadata_json = excluded.metadata_json,
                updated_at_sec = excluded.updated_at_sec
            """,
            (
                pos.position_id,
                pos.symbol,
                pos.side,
                pos.entry_price,
                pos.qty,
                pos.opened_at_sec,
                json.dumps(pos.config.to_dict(), sort_keys=True),
                float(pos.high_water_mark or pos.entry_price),
                float(pos.low_water_mark or pos.entry_price),
                int(bool(pos.trailing_active)),
                pos.status,
                pos.owner_id,
                pos.account_key,
                pos.trade_mode,
                pos.execution_mode,
                pos.strategy_id,
                pos.actor_type,
                pos.actor_id,
                pos.bot_id,
                pos.exit_reason,
                pos.exit_price,
                pos.closed_at_sec,
                pos.exit_client_order_id,
                pos.exit_broker_order_id,
                pos.realized_pnl,
                pos.realized_pnl_pct,
                json.dumps(pos.metadata, sort_keys=True),
                now_ts,
            ),
        )
        self._conn.commit()

    def register_position(
        self,
        *,
        symbol: str,
        side: PositionSide,
        entry_price: float,
        qty: float,
        config: TripleBarrierConfig,
        opened_at_sec: float | None = None,
        position_id: str | None = None,
        owner_id: str = "",
        account_key: str = "",
        trade_mode: TradeMode = "PAPER",
        strategy_id: str | None = None,
        actor_type: str = "bot",
        actor_id: str | None = None,
        bot_id: str | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> TripleBarrierPosition:
        """Register and persist a new open position under triple-barrier management."""
        pid = position_id or f"tb-{uuid.uuid4().hex[:12]}"
        opened = float(self._clock()) if opened_at_sec is None else float(opened_at_sec)
        pos = TripleBarrierPosition(
            position_id=pid,
            symbol=symbol,
            side=side,
            entry_price=entry_price,
            qty=qty,
            opened_at_sec=opened,
            config=config,
            high_water_mark=entry_price,
            low_water_mark=entry_price,
            trailing_active=False,
            status="OPEN",
            owner_id=owner_id,
            account_key=account_key,
            trade_mode=trade_mode,
            execution_mode=self.mode,
            strategy_id=strategy_id,
            actor_type=actor_type,
            actor_id=actor_id,
            bot_id=bot_id,
            metadata=dict(metadata) if metadata else {},
        )
        with self._lock:
            if pid in self._positions:
                raise ValueError(f"Position '{pid}' is already registered.")
            self._positions[pid] = pos
            self._persist_position_locked(pos)
        return pos

    def get_position(self, position_id: str) -> TripleBarrierPosition | None:
        with self._lock:
            return self._positions.get(position_id)

    def list_positions(
        self,
        *,
        status: PositionStatus | None = None,
        symbol: str | None = None,
    ) -> list[TripleBarrierPosition]:
        sym_filter = symbol.strip() if symbol is not None else None
        with self._lock:
            out = list(self._positions.values())
        if status is not None:
            out = [p for p in out if p.status == status]
        if sym_filter is not None:
            out = [p for p in out if p.symbol == sym_filter]
        return out

    def _execute_exit(
        self,
        pos: TripleBarrierPosition,
        evaluation: BarrierEvaluation,
        market_price: float,
    ) -> BarrierExitResult:
        assert evaluation.reason is not None
        trigger_px = (
            evaluation.trigger_price
            if evaluation.trigger_price is not None
            else market_price
        )
        client_order_id = f"tb-exit-{pos.position_id}-{evaluation.reason.lower()}"

        receipt: ExecutionReceipt | None = None
        fill_price = trigger_px

        if self.mode in ("paper", "live") and self.router is not None:
            exit_req = OrderRequest(
                client_order_id=client_order_id,
                symbol=pos.symbol,
                side=pos.close_order_side(),
                order_type="MARKET",
                quantity=pos.qty,
                expected_trade_mode=pos.trade_mode,
                reduce_only=True,
                comment=f"triple_barrier:{evaluation.reason}",
                strategy_id=pos.strategy_id,
            )
            receipt = self.router.submit_order(
                pos.owner_id,
                pos.account_key,
                exit_req,
                actor_type=pos.actor_type,
                actor_id=pos.actor_id,
                bot_id=pos.bot_id,
            )
            if receipt.avg_fill_price > 0.0 and math.isfinite(receipt.avg_fill_price):
                fill_price = float(receipt.avg_fill_price)
            else:
                fill_price = market_price

        pnl, pnl_pct = pos.compute_pnl(fill_price)
        pos.status = "CLOSED"
        pos.exit_reason = evaluation.reason
        pos.exit_price = fill_price
        pos.closed_at_sec = evaluation.evaluated_at_sec
        pos.exit_client_order_id = client_order_id
        pos.exit_broker_order_id = receipt.broker_order_id if receipt is not None else None
        pos.realized_pnl = pnl
        pos.realized_pnl_pct = pnl_pct
        self._persist_position_locked(pos)

        return BarrierExitResult(
            position_id=pos.position_id,
            symbol=pos.symbol,
            side=pos.side,
            reason=evaluation.reason,
            trigger_price=trigger_px,
            exit_price=fill_price,
            qty=pos.qty,
            realized_pnl=pnl,
            realized_pnl_pct=pnl_pct,
            closed_at_sec=evaluation.evaluated_at_sec,
            execution_mode=self.mode,
            reduce_only=True,
            receipt=receipt,
        )

    def on_price(
        self,
        symbol: str,
        price: float,
        now_sec: float | None = None,
        *,
        high: float | None = None,
        low: float | None = None,
    ) -> list[BarrierExitResult]:
        """Evaluate all OPEN positions for ``symbol`` on a tick or OHLC bar."""
        sym = str(symbol or "").strip()
        px = _require_pos_finite("price", price)
        now = float(self._clock()) if now_sec is None else float(now_sec)
        exits: list[BarrierExitResult] = []

        with self._lock:
            open_positions = [
                p
                for p in self._positions.values()
                if p.status == "OPEN" and p.symbol == sym
            ]
            for pos in open_positions:
                ev = evaluate_barriers(pos, px, now, high=high, low=low)
                state_changed = (
                    ev.new_high_water_mark != pos.high_water_mark
                    or ev.new_low_water_mark != pos.low_water_mark
                    or ev.trailing_active != pos.trailing_active
                )
                pos.high_water_mark = ev.new_high_water_mark
                pos.low_water_mark = ev.new_low_water_mark
                pos.trailing_active = ev.trailing_active

                if ev.triggered:
                    exits.append(self._execute_exit(pos, ev, px))
                elif state_changed:
                    self._persist_position_locked(pos)
        return exits

    on_tick = on_price

    def check_time_barriers(
        self,
        now_sec: float,
        *,
        prices_by_symbol: Mapping[str, float] | None = None,
    ) -> list[BarrierExitResult]:
        """Sweep all OPEN positions and close any whose vertical time barrier expired."""
        now = float(now_sec)
        exits: list[BarrierExitResult] = []
        prices = prices_by_symbol or {}

        with self._lock:
            open_positions = [
                p for p in self._positions.values() if p.status == "OPEN"
            ]
            for pos in open_positions:
                deadline = pos.effective_deadline_sec()
                if deadline is None or now < deadline - 1e-12:
                    continue
                px = float(prices.get(pos.symbol, pos.entry_price))
                ev = BarrierEvaluation(
                    triggered=True,
                    reason="TIME_LIMIT",
                    trigger_price=px,
                    new_high_water_mark=float(pos.high_water_mark or pos.entry_price),
                    new_low_water_mark=float(pos.low_water_mark or pos.entry_price),
                    trailing_active=bool(pos.trailing_active),
                    evaluated_at_sec=now,
                )
                exits.append(self._execute_exit(pos, ev, px))
        return exits

    def close(self) -> None:
        with self._lock:
            self._conn.close()
