"""Issue #46: Pluggable Trading Protections (Freqtrade-inspired).

Pure Python stdlib, thread-safe via ``threading.Lock()``.
Protections block NEW entries when risk thresholds trigger, while ALWAYS allowing
position-closing orders (``reduce_only=True``).

Included protections:
- ``StoplossGuard``: Global lock for N minutes after K stop-loss exits within lookback window.
- ``CooldownPeriod``: Per-symbol lock for M minutes after closing a trade on that symbol.
- ``LowProfitPairs``: Per-symbol lock when recent trades on that symbol fall below min_profit_pct,
  leaving all other symbols unaffected.
"""

from __future__ import annotations

from dataclasses import dataclass
import threading
import time
from typing import Any, Callable


@dataclass(frozen=True)
class CompletedTradeRecord:
    symbol: str
    closed_at: float  # Unix timestamp seconds
    pnl_pct: float  # e.g. -1.5 for -1.5%
    is_stoploss: bool = False


@dataclass(frozen=True)
class ProtectionLock:
    protection_name: str
    scope: str  # "global" or normalized symbol
    locked_until: float
    reason: str

    def payload(self) -> dict[str, Any]:
        return {
            "protection": self.protection_name,
            "scope": self.scope,
            "lockedUntil": self.locked_until,
            "reason": self.reason,
        }


class BaseProtection:
    name: str = "BaseProtection"

    def evaluate(
        self,
        *,
        symbol: str,
        now: float,
        history: list[CompletedTradeRecord],
    ) -> ProtectionLock | None:
        raise NotImplementedError


class StoplossGuard(BaseProtection):
    """Lock all new entries for ``stop_duration_minutes`` after ``trade_limit`` SL hits
    within ``lookback_minutes``.
    """

    name = "StoplossGuard"

    def __init__(
        self,
        *,
        lookback_minutes: float = 60.0,
        trade_limit: int = 3,
        stop_duration_minutes: float = 30.0,
    ) -> None:
        self.lookback_sec = max(1.0, float(lookback_minutes) * 60.0)
        self.trade_limit = max(1, int(trade_limit))
        self.stop_duration_sec = max(1.0, float(stop_duration_minutes) * 60.0)

    def evaluate(
        self,
        *,
        symbol: str,
        now: float,
        history: list[CompletedTradeRecord],
    ) -> ProtectionLock | None:
        cutoff = now - self.lookback_sec
        sl_trades = [t for t in history if t.is_stoploss and t.closed_at >= cutoff and t.closed_at <= now]
        if len(sl_trades) < self.trade_limit:
            return None
        latest_sl = max(t.closed_at for t in sl_trades)
        locked_until = latest_sl + self.stop_duration_sec
        if now < locked_until:
            return ProtectionLock(
                protection_name=self.name,
                scope="global",
                locked_until=locked_until,
                reason=(
                    f"StoplossGuard triggered: {len(sl_trades)} stop-loss exits "
                    f"within {self.lookback_sec / 60:.0f}m (limit={self.trade_limit})."
                ),
            )
        return None


class CooldownPeriod(BaseProtection):
    """Block new entries on the same symbol for ``cooldown_minutes`` after closing a trade."""

    name = "CooldownPeriod"

    def __init__(self, *, cooldown_minutes: float = 15.0) -> None:
        self.cooldown_sec = max(1.0, float(cooldown_minutes) * 60.0)

    def evaluate(
        self,
        *,
        symbol: str,
        now: float,
        history: list[CompletedTradeRecord],
    ) -> ProtectionLock | None:
        sym = str(symbol or "").strip().upper()
        sym_trades = [t for t in history if t.symbol.upper() == sym and t.closed_at <= now]
        if not sym_trades:
            return None
        latest_close = max(t.closed_at for t in sym_trades)
        locked_until = latest_close + self.cooldown_sec
        if now < locked_until:
            return ProtectionLock(
                protection_name=self.name,
                scope=sym,
                locked_until=locked_until,
                reason=(
                    f"CooldownPeriod active for {sym}: must wait "
                    f"{self.cooldown_sec / 60:.0f}m after last closed trade."
                ),
            )
        return None


class LowProfitPairs(BaseProtection):
    """Lock ONLY symbols whose recent cumulative PnL% is below ``min_profit_pct``."""

    name = "LowProfitPairs"

    def __init__(
        self,
        *,
        lookback_minutes: float = 360.0,
        min_profit_pct: float = -2.0,
        min_trades: int = 2,
        stop_duration_minutes: float = 60.0,
    ) -> None:
        self.lookback_sec = max(1.0, float(lookback_minutes) * 60.0)
        self.min_profit_pct = float(min_profit_pct)
        self.min_trades = max(1, int(min_trades))
        self.stop_duration_sec = max(1.0, float(stop_duration_minutes) * 60.0)

    def evaluate(
        self,
        *,
        symbol: str,
        now: float,
        history: list[CompletedTradeRecord],
    ) -> ProtectionLock | None:
        sym = str(symbol or "").strip().upper()
        cutoff = now - self.lookback_sec
        sym_trades = [
            t
            for t in history
            if t.symbol.upper() == sym and cutoff <= t.closed_at <= now
        ]
        if len(sym_trades) < self.min_trades:
            return None
        total_pnl_pct = sum(t.pnl_pct for t in sym_trades)
        if total_pnl_pct >= self.min_profit_pct:
            return None
        latest_close = max(t.closed_at for t in sym_trades)
        locked_until = latest_close + self.stop_duration_sec
        if now < locked_until:
            return ProtectionLock(
                protection_name=self.name,
                scope=sym,
                locked_until=locked_until,
                reason=(
                    f"LowProfitPairs locked {sym}: cumulative PnL "
                    f"{total_pnl_pct:.2f}% < {self.min_profit_pct:.2f}% "
                    f"over {len(sym_trades)} trades."
                ),
            )
        return None


class ProtectionManager:
    """Thread-safe pluggable protection manager attachable to ExecutionRouter."""

    def __init__(
        self,
        protections: list[BaseProtection] | None = None,
        *,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self._lock = threading.Lock()
        self._protections: list[BaseProtection] = list(protections or [])
        self._history: list[CompletedTradeRecord] = []
        self._clock: Callable[[], float] = clock or time.time

    def record_trade_close(
        self,
        *,
        symbol: str,
        pnl_pct: float,
        is_stoploss: bool = False,
        closed_at: float | None = None,
    ) -> None:
        ts = float(closed_at) if closed_at is not None else float(self._clock())
        rec = CompletedTradeRecord(
            symbol=str(symbol or "").strip().upper(),
            closed_at=ts,
            pnl_pct=float(pnl_pct),
            is_stoploss=bool(is_stoploss),
        )
        with self._lock:
            self._history.append(rec)

    def check_entry(
        self,
        symbol: str,
        *,
        reduce_only: bool = False,
        now: float | None = None,
    ) -> ProtectionLock | None:
        """Return active ``ProtectionLock`` if entry is blocked, or ``None`` if allowed.

        ALWAYS returns ``None`` when ``reduce_only=True`` so closing/risk-reducing
        orders can never be trapped by protections.
        """
        if reduce_only:
            return None
        ts = float(now) if now is not None else float(self._clock())
        with self._lock:
            history_snapshot = list(self._history)
            protections_snapshot = list(self._protections)

        for prot in protections_snapshot:
            lock = prot.evaluate(symbol=symbol, now=ts, history=history_snapshot)
            if lock is not None:
                return lock
        return None
