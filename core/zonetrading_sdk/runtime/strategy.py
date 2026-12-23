"""Same-code StrategyBase actor and PineStrategyAdapter for Backtest, Paper, and Live."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Protocol

from zonetrading_sdk.models import (
    AccountSnapshot,
    CanonicalOrder,
    CanonicalPosition,
    ExecutionReceipt,
    OrderModifyRequest,
    OrderRequest,
    OrderSide,
    OrderType,
    TradeMode,
)
from zonetrading_sdk.runtime.actor import ActorBase, ActorState
from zonetrading_sdk.runtime.clock import Clock
from zonetrading_sdk.runtime.events import (
    BarEvent,
    OrderEvent,
    PositionEvent,
    TickEvent,
    TimerEvent,
)
from zonetrading_sdk.runtime.message_bus import MessageBus


class ExecutionPort(Protocol):
    """Unified execution backend injected into StrategyBase by TradingNode / Backtester."""

    def submit_order(self, req: OrderRequest) -> ExecutionReceipt | None: ...

    def modify_order(
        self, order_id: str, mod: OrderModifyRequest, *, strategy_id: str | None = None
    ) -> ExecutionReceipt | None: ...

    def cancel_order(
        self, order_id: str, *, strategy_id: str | None = None
    ) -> ExecutionReceipt | None: ...

    def close_position(
        self,
        position_id: str | None = None,
        *,
        symbol: str | None = None,
        quantity: float | None = None,
        strategy_id: str | None = None,
    ) -> ExecutionReceipt | None: ...

    def get_positions(self, symbol: str | None = None) -> tuple[CanonicalPosition, ...]: ...

    def get_open_orders(self, symbol: str | None = None) -> tuple[CanonicalOrder, ...]: ...

    def get_account_snapshot(self) -> AccountSnapshot | None: ...


@dataclass(frozen=True)
class StrategyConfig:
    """Declarative strategy identity and market subscription configuration."""

    strategy_id: str
    symbols: tuple[str, ...] = ()
    timeframe: str = "1h"
    strategy_version_id: str | None = None
    deployment_id: str | None = None
    expected_trade_mode: TradeMode = "PAPER"


class StrategyBase(ActorBase):
    """Same-code strategy actor running identically across BACKTEST, PAPER, and LIVE.

    Every order submitted via ``submit_order``, ``modify_order``, ``cancel_order``,
    or ``close_position`` is automatically tagged with ``strategy_id`` (compatible with
    Issue #38 Strategy Registry and Issue #40 ExecutionRouter / Kill Switch).
    """

    def __init__(
        self,
        strategy_id: str,
        *,
        symbols: Sequence[str] = (),
        timeframe: str = "1h",
        strategy_version_id: str | None = None,
        deployment_id: str | None = None,
        expected_trade_mode: TradeMode = "PAPER",
        clock: Clock | None = None,
        message_bus: MessageBus | None = None,
        execution_port: ExecutionPort | None = None,
    ) -> None:
        super().__init__(strategy_id, clock=clock, message_bus=message_bus)
        self._strategy_id: str = self.actor_id
        self._symbols: tuple[str, ...] = tuple(str(s) for s in symbols)
        self._timeframe: str = str(timeframe)
        self._strategy_version_id: str | None = strategy_version_id
        self._deployment_id: str | None = deployment_id
        self._expected_trade_mode: TradeMode = expected_trade_mode
        self._execution_port: ExecutionPort | None = execution_port
        self._order_seq: int = 0
        self._submitted_orders: list[OrderRequest] = []
        self._order_events: list[OrderEvent] = []
        self._position_events: list[PositionEvent] = []

    @property
    def strategy_id(self) -> str:
        return self._strategy_id

    @property
    def symbols(self) -> tuple[str, ...]:
        return self._symbols

    @property
    def timeframe(self) -> str:
        return self._timeframe

    @property
    def strategy_version_id(self) -> str | None:
        return self._strategy_version_id

    @property
    def deployment_id(self) -> str | None:
        return self._deployment_id

    @property
    def expected_trade_mode(self) -> TradeMode:
        return self._expected_trade_mode

    @property
    def submitted_orders(self) -> tuple[OrderRequest, ...]:
        return tuple(self._submitted_orders)

    @property
    def order_events(self) -> tuple[OrderEvent, ...]:
        return tuple(self._order_events)

    @property
    def position_events(self) -> tuple[PositionEvent, ...]:
        return tuple(self._position_events)

    def bind_execution_port(
        self,
        port: ExecutionPort,
        *,
        expected_trade_mode: TradeMode | None = None,
    ) -> None:
        """Bind the runtime ExecutionPort (called by TradingNode or Backtester)."""
        self._execution_port = port
        if expected_trade_mode is not None:
            self._expected_trade_mode = expected_trade_mode

    def _next_client_order_id(self) -> str:
        self._order_seq += 1
        return f"{self._strategy_id}-ord-{self._order_seq:06d}"

    def _register_strategy_subscriptions(self) -> None:
        if self._message_bus is None:
            return
        if self._symbols:
            for sym in self._symbols:
                self.subscribe(f"bars.{sym}.{self._timeframe}", self.on_bar)
                self.subscribe(f"ticks.{sym}", self.on_tick)
        else:
            self.subscribe("bars.*", self.on_bar)
            self.subscribe("ticks.*", self.on_tick)
        self.subscribe(f"orders.{self._strategy_id}", self._handle_order_event)
        self.subscribe(f"positions.{self._strategy_id}", self._handle_position_event)

    def _handle_order_event(self, event: OrderEvent) -> None:
        self._order_events.append(event)
        self.on_order_event(event)

    def _handle_position_event(self, event: PositionEvent) -> None:
        self._position_events.append(event)
        self.on_position_event(event)

    def start(self) -> None:
        """Start strategy, auto-register market/order/position subscriptions, then call ``on_start()``."""
        if self._state == ActorState.INITIALIZED:
            self._transition(ActorState.READY)
        self._transition(ActorState.RUNNING)
        try:
            self._register_strategy_subscriptions()
            self.on_start()
        except Exception as exc:
            self.fault(exc)

    def reset(self) -> None:
        self._order_seq = 0
        self._submitted_orders.clear()
        self._order_events.clear()
        self._position_events.clear()
        super().reset()

    # -- Unified Order & Portfolio Helpers -----------------------------------

    def _require_port(self) -> ExecutionPort:
        if self._execution_port is None:
            raise RuntimeError(
                f"Strategy '{self._strategy_id}' has no ExecutionPort bound."
            )
        return self._execution_port

    def submit_order(
        self,
        symbol: str,
        side: OrderSide,
        quantity: float,
        *,
        order_type: OrderType = "MARKET",
        price: float | None = None,
        stop_loss: float | None = None,
        take_profit: float | None = None,
        reduce_only: bool = False,
        comment: str | None = None,
        client_order_id: str | None = None,
    ) -> ExecutionReceipt | None:
        """Build a strategy-tagged ``OrderRequest`` and dispatch via the bound ``ExecutionPort``."""
        port = self._require_port()
        cid = client_order_id or self._next_client_order_id()
        req = OrderRequest(
            client_order_id=cid,
            symbol=str(symbol),
            side=side,
            order_type=order_type,
            quantity=float(quantity),
            price=float(price) if price is not None else None,
            stop_loss=float(stop_loss) if stop_loss is not None else None,
            take_profit=float(take_profit) if take_profit is not None else None,
            expected_trade_mode=self._expected_trade_mode,
            reduce_only=bool(reduce_only),
            comment=comment,
            strategy_id=self._strategy_id,
            strategy_version_id=self._strategy_version_id,
            deployment_id=self._deployment_id,
        )
        self._submitted_orders.append(req)
        return port.submit_order(req)

    def modify_order(
        self,
        order_id: str,
        *,
        price: float | None = None,
        stop_loss: float | None = None,
        take_profit: float | None = None,
    ) -> ExecutionReceipt | None:
        port = self._require_port()
        fields: set[str] = set()
        if price is not None:
            fields.add("price")
        if stop_loss is not None:
            fields.add("stop_loss")
        if take_profit is not None:
            fields.add("take_profit")
        mod = OrderModifyRequest(
            price=price,
            stop_loss=stop_loss,
            take_profit=take_profit,
            fields_set=frozenset(fields),
        )
        return port.modify_order(order_id, mod, strategy_id=self._strategy_id)

    def cancel_order(self, order_id: str) -> ExecutionReceipt | None:
        port = self._require_port()
        return port.cancel_order(order_id, strategy_id=self._strategy_id)

    def close_position(
        self,
        position_id: str | None = None,
        *,
        symbol: str | None = None,
        quantity: float | None = None,
    ) -> ExecutionReceipt | None:
        port = self._require_port()
        return port.close_position(
            position_id,
            symbol=symbol,
            quantity=quantity,
            strategy_id=self._strategy_id,
        )

    def positions(self, symbol: str | None = None) -> tuple[CanonicalPosition, ...]:
        if self._execution_port is None:
            return ()
        return self._execution_port.get_positions(symbol)

    def open_orders(self, symbol: str | None = None) -> tuple[CanonicalOrder, ...]:
        if self._execution_port is None:
            return ()
        return self._execution_port.get_open_orders(symbol)

    def account(self) -> AccountSnapshot | None:
        if self._execution_port is None:
            return None
        return self._execution_port.get_account_snapshot()

    def schedule_timer(
        self,
        name: str,
        interval_ns: int,
        *,
        start_time_ns: int | None = None,
        stop_time_ns: int | None = None,
    ) -> None:
        self.set_timer(
            name,
            interval_ns,
            self.on_timer,
            start_time_ns=start_time_ns,
            stop_time_ns=stop_time_ns,
        )

    def schedule_alert(self, name: str, alert_time_ns: int) -> None:
        self.set_time_alert(name, alert_time_ns, self.on_timer)

    # -- Standardized Strategy Callbacks -------------------------------------

    def on_bar(self, bar: BarEvent) -> None:
        """Called on each new bar for subscribed symbols."""

    def on_tick(self, tick: TickEvent) -> None:
        """Called on each new trade tick for subscribed symbols."""

    def on_order_event(self, event: OrderEvent) -> None:
        """Called on order lifecycle updates for this strategy."""

    def on_position_event(self, event: PositionEvent) -> None:
        """Called on position lifecycle updates for this strategy."""

    def on_timer(self, event: TimerEvent) -> None:
        """Called when a scheduled timer or time alert fires."""


PineSignalOutput = Mapping[str, Any] | str | None
PineSignalEvaluator = Callable[[Sequence[BarEvent]], PineSignalOutput]


class PineStrategyAdapter(StrategyBase):
    """Wraps a compiled Pine signal evaluator callable into a StrategyBase actor.

    The evaluator receives the chronological bar history for the current symbol
    and returns either:
      - ``None`` / ``"HOLD"`` (no action)
      - ``"BUY"`` / ``"LONG"`` / ``"SELL"`` / ``"SHORT"`` / ``"CLOSE"`` / ``"FLAT"``
      - A dict such as ``{"action": "BUY", "quantity": 1.0, "stop_loss": 95.0, "take_profit": 110.0}``
    """

    def __init__(
        self,
        strategy_id: str,
        evaluator: PineSignalEvaluator,
        *,
        symbols: Sequence[str] = (),
        timeframe: str = "1h",
        default_quantity: float = 1.0,
        max_history: int = 500,
        strategy_version_id: str | None = None,
        deployment_id: str | None = None,
        expected_trade_mode: TradeMode = "PAPER",
        clock: Clock | None = None,
        message_bus: MessageBus | None = None,
        execution_port: ExecutionPort | None = None,
    ) -> None:
        if not callable(evaluator):
            raise TypeError("PineStrategyAdapter evaluator must be callable.")
        super().__init__(
            strategy_id,
            symbols=symbols,
            timeframe=timeframe,
            strategy_version_id=strategy_version_id,
            deployment_id=deployment_id,
            expected_trade_mode=expected_trade_mode,
            clock=clock,
            message_bus=message_bus,
            execution_port=execution_port,
        )
        self._evaluator: PineSignalEvaluator = evaluator
        self._default_quantity: float = float(default_quantity)
        self._max_history: int = max(1, int(max_history))
        self._history: dict[str, list[BarEvent]] = {}

    def on_reset(self) -> None:
        self._history.clear()

    def on_bar(self, bar: BarEvent) -> None:
        hist = self._history.setdefault(bar.symbol, [])
        hist.append(bar)
        if len(hist) > self._max_history:
            del hist[: len(hist) - self._max_history]

        raw_signal = self._evaluator(tuple(hist))
        if raw_signal is None:
            return

        if isinstance(raw_signal, str):
            action = raw_signal.strip().upper()
            payload: Mapping[str, Any] = {"action": action}
        elif isinstance(raw_signal, Mapping):
            action = str(raw_signal.get("action") or raw_signal.get("signal") or "").strip().upper()
            payload = raw_signal
        else:
            return

        if not action or action in ("HOLD", "NONE", "WAIT"):
            return

        qty = float(payload.get("quantity", self._default_quantity))
        stop_loss = payload.get("stop_loss") if "stop_loss" in payload else payload.get("stopLoss")
        take_profit = payload.get("take_profit") if "take_profit" in payload else payload.get("takeProfit")
        order_type: OrderType = str(payload.get("order_type") or payload.get("orderType") or "MARKET").upper()  # type: ignore[assignment]
        price = payload.get("price")

        if action in ("CLOSE", "FLAT", "EXIT"):
            self.close_position(symbol=bar.symbol, quantity=payload.get("quantity"))
            return

        if action in ("BUY", "LONG"):
            self.submit_order(
                symbol=bar.symbol,
                side="BUY",
                quantity=qty,
                order_type=order_type,
                price=float(price) if price is not None else None,
                stop_loss=float(stop_loss) if stop_loss is not None else None,
                take_profit=float(take_profit) if take_profit is not None else None,
                comment=f"pine:{self.strategy_id}",
            )
            return

        if action in ("SELL", "SHORT"):
            self.submit_order(
                symbol=bar.symbol,
                side="SELL",
                quantity=qty,
                order_type=order_type,
                price=float(price) if price is not None else None,
                stop_loss=float(stop_loss) if stop_loss is not None else None,
                take_profit=float(take_profit) if take_profit is not None else None,
                comment=f"pine:{self.strategy_id}",
            )


__all__ = [
    "ExecutionPort",
    "PineSignalEvaluator",
    "PineSignalOutput",
    "PineStrategyAdapter",
    "StrategyBase",
    "StrategyConfig",
]
