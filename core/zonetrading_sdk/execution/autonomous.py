"""Issue #40: Opt-in Autonomous Bot Mode Guard, Anti-Runaway Limiter, Circuit Breaker & Kill Switch.

Design principles:
- Default OFF (``APPROVAL_REQUIRED``) for every new account/user.
- Thread-safe via ``threading.Lock()`` and monotonic clock for hot-path (< 1ms overhead).
- Owner-isolated persistent Kill Switch backed by SQLite (WAL mode) so ``active=True``
  survives server/guard restarts and never leaks across ``owner_id``.
- Emergency position-closing orders (``reduce_only=True``) are ALWAYS allowed even when
  Kill Switch or Circuit Breaker is active.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
import threading
import time
from typing import Any, Callable

from BE.workspace_storage import connection as workspace_connection
from zonetrading_sdk.errors import CanonicalBrokerError

AUTONOMY_MODES: tuple[str, ...] = (
    "APPROVAL_REQUIRED",
    "AUTONOMOUS_PAPER",
    "AUTONOMOUS_LIVE",
)
DEFAULT_AUTONOMY_MODE = "APPROVAL_REQUIRED"


def _init_autonomous_tables(db: Any) -> None:
    try:
        db.execute("PRAGMA journal_mode=WAL")
    except Exception:
        pass
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS execution_kill_switch (
            owner_id TEXT PRIMARY KEY,
            active INTEGER NOT NULL DEFAULT 0,
            reason TEXT NOT NULL DEFAULT '',
            updated_at REAL NOT NULL
        )
        """
    )


@dataclass
class BotBreakerState:
    paused: bool = False
    pause_reason: str = ""
    tripped_at: float | None = None
    daily_loss: float = 0.0
    consecutive_losses: int = 0
    consecutive_rejects: int = 0
    minute_orders: deque[float] = field(default_factory=deque)
    day_orders: deque[float] = field(default_factory=deque)

    def prune(self, now: float) -> None:
        while self.minute_orders and now - self.minute_orders[0] >= 60.0:
            self.minute_orders.popleft()
        while self.day_orders and now - self.day_orders[0] >= 86400.0:
            self.day_orders.popleft()

    def to_dict(self, now: float) -> dict[str, Any]:
        self.prune(now)
        return {
            "paused": self.paused,
            "pauseReason": self.pause_reason,
            "trippedAt": self.tripped_at,
            "dailyLoss": round(self.daily_loss, 4),
            "consecutiveLosses": self.consecutive_losses,
            "consecutiveRejects": self.consecutive_rejects,
            "ordersLastMinute": len(self.minute_orders),
            "ordersLastDay": len(self.day_orders),
        }


class AutonomousExecutionGuard:
    """Thread-safe Kill Switch, Anti-Runaway Limiter, and Auto Circuit Breaker."""

    def __init__(
        self,
        *,
        db_factory: Callable[[], Any] | None = None,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self._db_factory = db_factory or workspace_connection
        self._clock = clock or time.monotonic
        self._lock = threading.Lock()
        # owner_id -> (active, reason, updated_at)
        self._kill_cache: dict[str, tuple[bool, str, float]] = {}
        # (owner_id, bot_id) -> BotBreakerState
        self._bots: dict[tuple[str, str], BotBreakerState] = {}

    def _load_kill_switch_locked(self, owner_id: str) -> tuple[bool, str, float]:
        cached = self._kill_cache.get(owner_id)
        if cached is not None:
            return cached
        active = False
        reason = ""
        updated_at = 0.0
        with self._db_factory() as db:
            _init_autonomous_tables(db)
            row = db.execute(
                "SELECT active, reason, updated_at FROM execution_kill_switch WHERE owner_id = ?",
                (owner_id,),
            ).fetchone()
            if row is not None:
                active = bool(row["active"])
                reason = str(row["reason"] or "")
                updated_at = float(row["updated_at"] or 0.0)
        state = (active, reason, updated_at)
        self._kill_cache[owner_id] = state
        return state

    def is_kill_switch_active(self, owner_id: str) -> bool:
        with self._lock:
            return self._load_kill_switch_locked(owner_id)[0]

    def set_kill_switch(
        self,
        owner_id: str,
        *,
        active: bool,
        reason: str = "",
    ) -> dict[str, Any]:
        now_wall = time.time()
        reason_clean = str(reason or ("Emergency kill switch activated" if active else "")).strip()
        with self._lock:
            # Update in-memory cache immediately so concurrent threads are blocked in < 1ms
            self._kill_cache[owner_id] = (bool(active), reason_clean, now_wall)
            if active:
                for (oid, _bid), bot in self._bots.items():
                    if oid == owner_id:
                        bot.paused = True
                        bot.pause_reason = reason_clean or "kill_switch_active"
                        bot.tripped_at = now_wall
        # Persist to SQLite WAL so state survives server/guard restarts
        with self._db_factory() as db:
            _init_autonomous_tables(db)
            db.execute(
                """
                INSERT INTO execution_kill_switch(owner_id, active, reason, updated_at)
                VALUES(?, ?, ?, ?)
                ON CONFLICT(owner_id) DO UPDATE SET
                    active = excluded.active,
                    reason = excluded.reason,
                    updated_at = excluded.updated_at
                """,
                (owner_id, int(bool(active)), reason_clean, now_wall),
            )
        return {
            "ownerId": owner_id,
            "killSwitchActive": bool(active),
            "reason": reason_clean,
            "updatedAt": now_wall,
        }

    def reset_circuit_breaker(self, owner_id: str, bot_id: str | None = None) -> int:
        cleared = 0
        with self._lock:
            for (oid, bid), bot in list(self._bots.items()):
                if oid != owner_id:
                    continue
                if bot_id is not None and bid != bot_id:
                    continue
                bot.paused = False
                bot.pause_reason = ""
                bot.tripped_at = None
                bot.daily_loss = 0.0
                bot.consecutive_losses = 0
                bot.consecutive_rejects = 0
                cleared += 1
        return cleared

    def record_trade_outcome(
        self,
        owner_id: str,
        bot_id: str,
        *,
        pnl: float,
        max_daily_loss: float = 0.0,
        max_consecutive_losses: int = 3,
    ) -> dict[str, Any]:
        now_wall = time.time()
        with self._lock:
            bot = self._bots.setdefault((owner_id, bot_id), BotBreakerState())
            if pnl < 0:
                bot.daily_loss += abs(float(pnl))
                bot.consecutive_losses += 1
            else:
                bot.consecutive_losses = 0
            bot.consecutive_rejects = 0

            if max_daily_loss > 0 and bot.daily_loss >= max_daily_loss:
                bot.paused = True
                bot.pause_reason = (
                    f"Circuit breaker tripped: daily loss {bot.daily_loss:.2f} "
                    f">= max_daily_loss {max_daily_loss:.2f}."
                )
                bot.tripped_at = now_wall
            elif max_consecutive_losses > 0 and bot.consecutive_losses >= max_consecutive_losses:
                bot.paused = True
                bot.pause_reason = (
                    f"Circuit breaker tripped: {bot.consecutive_losses} consecutive losses "
                    f"(limit={max_consecutive_losses})."
                )
                bot.tripped_at = now_wall
            return bot.to_dict(self._clock())

    def record_broker_reject(
        self,
        owner_id: str,
        bot_id: str,
        *,
        reason: str = "",
        max_consecutive_rejects: int = 3,
    ) -> dict[str, Any]:
        now_wall = time.time()
        with self._lock:
            bot = self._bots.setdefault((owner_id, bot_id), BotBreakerState())
            bot.consecutive_rejects += 1
            if max_consecutive_rejects > 0 and bot.consecutive_rejects >= max_consecutive_rejects:
                bot.paused = True
                bot.pause_reason = (
                    f"Circuit breaker tripped: {bot.consecutive_rejects} consecutive broker rejects "
                    f"(last: {reason or 'rejected'})."
                )
                bot.tripped_at = now_wall
            return bot.to_dict(self._clock())

    def check_pre_trade(
        self,
        owner_id: str,
        bot_id: str,
        *,
        max_orders_per_minute: int = 20,
        max_orders_per_day: int = 200,
        max_daily_drawdown_pct: float = 3.0,
        daily_drawdown_pct: float = 0.0,
        reduce_only: bool = False,
    ) -> None:
        """Enforce Kill Switch, Circuit Breaker, and Anti-Runaway Limiter on new bot entries."""
        if reduce_only:
            return
        now = self._clock()
        with self._lock:
            ks_active, ks_reason, _ = self._load_kill_switch_locked(owner_id)
            if ks_active:
                raise CanonicalBrokerError(
                    ks_reason or "Emergency kill switch is active; all new bot orders are blocked.",
                    code="kill_switch_active",
                    status_code=423,
                    extra={"ownerId": owner_id, "botId": bot_id},
                )

            bot = self._bots.setdefault((owner_id, bot_id), BotBreakerState())
            bot.prune(now)

            if max_daily_drawdown_pct > 0 and daily_drawdown_pct >= max_daily_drawdown_pct:
                bot.paused = True
                bot.pause_reason = (
                    f"Circuit breaker tripped: daily drawdown {daily_drawdown_pct:.2f}% "
                    f">= {max_daily_drawdown_pct:.2f}%."
                )
                bot.tripped_at = time.time()

            if bot.paused:
                raise CanonicalBrokerError(
                    bot.pause_reason or "Bot is PAUSED by Auto Circuit Breaker.",
                    code="circuit_breaker_tripped",
                    status_code=423,
                    extra={
                        "ownerId": owner_id,
                        "botId": bot_id,
                        "pauseReason": bot.pause_reason,
                    },
                )

            if max_orders_per_minute > 0 and len(bot.minute_orders) >= max_orders_per_minute:
                raise CanonicalBrokerError(
                    f"Anti-runaway limit exceeded: {len(bot.minute_orders)}/{max_orders_per_minute} orders in 1 minute.",
                    code="runaway_order_limit",
                    status_code=429,
                    extra={
                        "botId": bot_id,
                        "window": "1m",
                        "limit": max_orders_per_minute,
                    },
                )

            if max_orders_per_day > 0 and len(bot.day_orders) >= max_orders_per_day:
                raise CanonicalBrokerError(
                    f"Anti-runaway daily limit exceeded: {len(bot.day_orders)}/{max_orders_per_day} orders in 24h.",
                    code="runaway_order_limit",
                    status_code=429,
                    extra={
                        "botId": bot_id,
                        "window": "24h",
                        "limit": max_orders_per_day,
                    },
                )

            bot.minute_orders.append(now)
            bot.day_orders.append(now)

    def get_status(self, owner_id: str) -> dict[str, Any]:
        now = self._clock()
        with self._lock:
            ks_active, ks_reason, ks_updated = self._load_kill_switch_locked(owner_id)
            bots_payload = {
                bid: bot.to_dict(now)
                for (oid, bid), bot in self._bots.items()
                if oid == owner_id
            }
        return {
            "killSwitchActive": ks_active,
            "killSwitchReason": ks_reason,
            "killSwitchUpdatedAt": ks_updated,
            "bots": bots_payload,
        }


_DEFAULT_GUARD = AutonomousExecutionGuard()


def default_autonomous_guard() -> AutonomousExecutionGuard:
    return _DEFAULT_GUARD
