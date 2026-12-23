"""Typed, immutable runtime events with strict causality validation."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal

from zonetrading_sdk.models import OrderSide, OrderStatus, OrderType, PositionSide
from zonetrading_sdk.ohlc.models import CanonicalBar

PositionEventStatus = Literal["OPENED", "UPDATED", "CLOSED"]
RiskSeverity = Literal["INFO", "WARNING", "CRITICAL"]


class LookaheadEventError(ValueError):
    """Raised when an event violates causality (future timestamp relative to init or clock)."""


def validate_event_timestamps(ts_event_ns: int, ts_init_ns: int) -> None:
    """Validate event causality: ``0 <= ts_event_ns <= ts_init_ns``."""

    if not isinstance(ts_event_ns, int) or isinstance(ts_event_ns, bool) or ts_event_ns < 0:
        raise ValueError(f"ts_event_ns must be a non-negative int, got {ts_event_ns!r}.")
    if not isinstance(ts_init_ns, int) or isinstance(ts_init_ns, bool) or ts_init_ns < 0:
        raise ValueError(f"ts_init_ns must be a non-negative int, got {ts_init_ns!r}.")
    if ts_event_ns > ts_init_ns:
        raise LookaheadEventError(
            f"Causality violation: ts_event_ns ({ts_event_ns}) > ts_init_ns ({ts_init_ns})."
        )


class RuntimeEvent:
    """Marker base class for all typed runtime events."""

    ts_event_ns: int
    ts_init_ns: int

    def payload(self) -> dict[str, Any]:  # pragma: no cover - overridden by subclasses
        raise NotImplementedError


@dataclass(frozen=True)
class BarEvent(RuntimeEvent):
    """OHLCV bar market data event."""

    symbol: str
    timeframe: str
    open: float
    high: float
    low: float
    close: float
    volume: float
    ts_event_ns: int
    ts_init_ns: int
    source: str = "unknown"
    closed: bool = True

    def __post_init__(self) -> None:
        validate_event_timestamps(self.ts_event_ns, self.ts_init_ns)

    @property
    def time_sec(self) -> int:
        return self.ts_event_ns // 1_000_000_000

    @classmethod
    def from_canonical_bar(
        cls,
        symbol: str,
        bar: CanonicalBar,
        *,
        ts_init_ns: int | None = None,
    ) -> BarEvent:
        ts_event = int(bar.time_sec) * 1_000_000_000
        ts_init = ts_event if ts_init_ns is None else int(ts_init_ns)
        return cls(
            symbol=symbol,
            timeframe=bar.timeframe,
            open=float(bar.open),
            high=float(bar.high),
            low=float(bar.low),
            close=float(bar.close),
            volume=float(bar.volume),
            ts_event_ns=ts_event,
            ts_init_ns=ts_init,
            source=bar.source,
            closed=bool(bar.closed),
        )

    def to_canonical_bar(self) -> CanonicalBar:
        return CanonicalBar(
            time_sec=self.time_sec,
            open=float(self.open),
            high=float(self.high),
            low=float(self.low),
            close=float(self.close),
            volume=float(self.volume),
            source=self.source,
            timeframe=self.timeframe,
            closed=bool(self.closed),
        )

    def payload(self) -> dict[str, Any]:
        return {
            "type": "BarEvent",
            "symbol": self.symbol,
            "timeframe": self.timeframe,
            "open": float(self.open),
            "high": float(self.high),
            "low": float(self.low),
            "close": float(self.close),
            "volume": float(self.volume),
            "source": self.source,
            "closed": bool(self.closed),
            "tsEventNs": int(self.ts_event_ns),
            "tsInitNs": int(self.ts_init_ns),
        }


@dataclass(frozen=True)
class TickEvent(RuntimeEvent):
    """Trade tick market data event."""

    symbol: str
    price: float
    size: float
    ts_event_ns: int
    ts_init_ns: int
    side: OrderSide | None = None
    source: str = "unknown"

    def __post_init__(self) -> None:
        validate_event_timestamps(self.ts_event_ns, self.ts_init_ns)

    def payload(self) -> dict[str, Any]:
        return {
            "type": "TickEvent",
            "symbol": self.symbol,
            "price": float(self.price),
            "size": float(self.size),
            "side": self.side,
            "source": self.source,
            "tsEventNs": int(self.ts_event_ns),
            "tsInitNs": int(self.ts_init_ns),
        }


@dataclass(frozen=True)
class QuoteEvent(RuntimeEvent):
    """Top-of-book bid/ask quote event."""

    symbol: str
    bid: float
    ask: float
    ts_event_ns: int
    ts_init_ns: int
    bid_size: float = 0.0
    ask_size: float = 0.0
    source: str = "unknown"

    def __post_init__(self) -> None:
        validate_event_timestamps(self.ts_event_ns, self.ts_init_ns)

    @property
    def mid(self) -> float:
        return (float(self.bid) + float(self.ask)) / 2.0

    def payload(self) -> dict[str, Any]:
        return {
            "type": "QuoteEvent",
            "symbol": self.symbol,
            "bid": float(self.bid),
            "ask": float(self.ask),
            "bidSize": float(self.bid_size),
            "askSize": float(self.ask_size),
            "source": self.source,
            "tsEventNs": int(self.ts_event_ns),
            "tsInitNs": int(self.ts_init_ns),
        }


@dataclass(frozen=True)
class OrderEvent(RuntimeEvent):
    """Order lifecycle event (submitted, accepted, filled, cancelled, rejected)."""

    order_id: str
    client_order_id: str
    symbol: str
    side: OrderSide
    order_type: OrderType
    status: OrderStatus
    quantity: float
    filled_qty: float
    avg_fill_price: float
    ts_event_ns: int
    ts_init_ns: int
    strategy_id: str | None = None
    commission: float = 0.0
    reason: str = ""
    raw: Mapping[str, Any] | None = None

    def __post_init__(self) -> None:
        validate_event_timestamps(self.ts_event_ns, self.ts_init_ns)

    def payload(self) -> dict[str, Any]:
        return {
            "type": "OrderEvent",
            "orderId": self.order_id,
            "clientOrderId": self.client_order_id,
            "symbol": self.symbol,
            "side": self.side,
            "orderType": self.order_type,
            "status": self.status,
            "quantity": float(self.quantity),
            "filledQty": float(self.filled_qty),
            "avgFillPrice": float(self.avg_fill_price),
            "strategyId": self.strategy_id,
            "commission": float(self.commission),
            "reason": self.reason,
            "tsEventNs": int(self.ts_event_ns),
            "tsInitNs": int(self.ts_init_ns),
        }


@dataclass(frozen=True)
class PositionEvent(RuntimeEvent):
    """Position lifecycle event (opened, updated, closed)."""

    position_id: str
    symbol: str
    side: PositionSide
    quantity: float
    entry_price: float
    current_price: float
    unrealized_pnl: float
    realized_pnl: float
    status: PositionEventStatus
    ts_event_ns: int
    ts_init_ns: int
    strategy_id: str | None = None
    stop_loss: float | None = None
    take_profit: float | None = None

    def __post_init__(self) -> None:
        validate_event_timestamps(self.ts_event_ns, self.ts_init_ns)

    def payload(self) -> dict[str, Any]:
        return {
            "type": "PositionEvent",
            "positionId": self.position_id,
            "symbol": self.symbol,
            "side": self.side,
            "quantity": float(self.quantity),
            "entryPrice": float(self.entry_price),
            "currentPrice": float(self.current_price),
            "unrealizedPnl": float(self.unrealized_pnl),
            "realizedPnl": float(self.realized_pnl),
            "status": self.status,
            "strategyId": self.strategy_id,
            "stopLoss": self.stop_loss,
            "takeProfit": self.take_profit,
            "tsEventNs": int(self.ts_event_ns),
            "tsInitNs": int(self.ts_init_ns),
        }


@dataclass(frozen=True)
class AccountEvent(RuntimeEvent):
    """Account balance/equity/margin snapshot event."""

    account_key: str
    trade_mode: str
    currency: str
    balance: float
    equity: float
    margin: float
    free_margin: float
    unrealized_pnl: float
    ts_event_ns: int
    ts_init_ns: int

    def __post_init__(self) -> None:
        validate_event_timestamps(self.ts_event_ns, self.ts_init_ns)

    def payload(self) -> dict[str, Any]:
        return {
            "type": "AccountEvent",
            "accountKey": self.account_key,
            "tradeMode": self.trade_mode,
            "currency": self.currency,
            "balance": float(self.balance),
            "equity": float(self.equity),
            "margin": float(self.margin),
            "freeMargin": float(self.free_margin),
            "unrealizedPnl": float(self.unrealized_pnl),
            "tsEventNs": int(self.ts_event_ns),
            "tsInitNs": int(self.ts_init_ns),
        }


@dataclass(frozen=True)
class RiskEvent(RuntimeEvent):
    """Risk gate, kill switch, circuit breaker, or protection event."""

    account_key: str
    event_type: str
    severity: RiskSeverity
    message: str
    ts_event_ns: int
    ts_init_ns: int
    strategy_id: str | None = None
    symbol: str | None = None
    details: Mapping[str, Any] | None = None

    def __post_init__(self) -> None:
        validate_event_timestamps(self.ts_event_ns, self.ts_init_ns)

    def payload(self) -> dict[str, Any]:
        return {
            "type": "RiskEvent",
            "accountKey": self.account_key,
            "eventType": self.event_type,
            "severity": self.severity,
            "message": self.message,
            "strategyId": self.strategy_id,
            "symbol": self.symbol,
            "details": dict(self.details) if self.details is not None else None,
            "tsEventNs": int(self.ts_event_ns),
            "tsInitNs": int(self.ts_init_ns),
        }


@dataclass(frozen=True)
class TimerEvent(RuntimeEvent):
    """Scheduled timer or one-shot time alert event."""

    name: str
    ts_event_ns: int
    ts_init_ns: int
    interval_ns: int | None = None
    count: int = 1

    def __post_init__(self) -> None:
        validate_event_timestamps(self.ts_event_ns, self.ts_init_ns)

    def payload(self) -> dict[str, Any]:
        return {
            "type": "TimerEvent",
            "name": self.name,
            "intervalNs": self.interval_ns,
            "count": int(self.count),
            "tsEventNs": int(self.ts_event_ns),
            "tsInitNs": int(self.ts_init_ns),
        }


__all__ = [
    "AccountEvent",
    "BarEvent",
    "LookaheadEventError",
    "OrderEvent",
    "PositionEvent",
    "PositionEventStatus",
    "QuoteEvent",
    "RiskEvent",
    "RiskSeverity",
    "RuntimeEvent",
    "TickEvent",
    "TimerEvent",
    "validate_event_timestamps",
]
