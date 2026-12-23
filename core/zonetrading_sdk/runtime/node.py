"""TradingNode: unified BACKTEST, PAPER, and LIVE execution host for StrategyBase."""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from typing import Any, Literal

from zonetrading_sdk.capabilities import PAPER_CAPABILITIES, ExecutionCapabilities
from zonetrading_sdk.errors import (
    CanonicalBrokerError,
    InsufficientMarginError,
    InvalidQuantityError,
    OrderNotFoundError,
)
from zonetrading_sdk.execution.autonomous import DEFAULT_AUTONOMY_MODE
from zonetrading_sdk.models import (
    AccountSnapshot,
    CanonicalOrder,
    CanonicalPosition,
    ExecutionReceipt,
    OrderModifyRequest,
    OrderRequest,
    SymbolSpec,
    TradeMode,
)
from zonetrading_sdk.ohlc.models import CanonicalBar
from zonetrading_sdk.paper.engine import PaperEngine, PaperEngineConfig
from zonetrading_sdk.runtime.actor import ActorState
from zonetrading_sdk.runtime.clock import Clock, LiveClock, TestClock
from zonetrading_sdk.runtime.events import (
    BarEvent,
    OrderEvent,
    PositionEvent,
    RiskEvent,
    TickEvent,
)
from zonetrading_sdk.runtime.message_bus import MessageBus
from zonetrading_sdk.runtime.strategy import ExecutionPort, StrategyBase

TradingNodeMode = Literal["BACKTEST", "PAPER", "LIVE"]


def _default_spec(symbol: str, currency: str = "USD") -> SymbolSpec:
    return SymbolSpec(
        symbol=symbol,
        min_qty=0.0001,
        qty_step=0.0001,
        max_qty=1_000_000_000.0,
        tick_size=0.0001,
        contract_size=1.0,
        quote_currency=currency,
    )


def _bar_to_quote(bar: BarEvent | CanonicalBar) -> dict[str, float]:
    return {
        "close": float(bar.close),
        "high": float(bar.high),
        "low": float(bar.low),
    }


def _dedupe_and_sort_bars(bars: Sequence[CanonicalBar]) -> tuple[CanonicalBar, ...]:
    by_ts: dict[int, CanonicalBar] = {}
    for bar in bars:
        by_ts[int(bar.time_sec)] = bar
    return tuple(by_ts[ts] for ts in sorted(by_ts.keys()))


@dataclass(frozen=True)
class TradingNodeConfig:
    """Configuration for a TradingNode across BACKTEST, PAPER, and LIVE modes."""

    mode: TradingNodeMode = "BACKTEST"
    account_key: str = "paper:default"
    owner_id: str = "default"
    autonomy_mode: str = DEFAULT_AUTONOMY_MODE
    paper_config: PaperEngineConfig = field(default_factory=PaperEngineConfig)
    symbol_specs: Mapping[str, SymbolSpec] = field(default_factory=dict)
    strict_causality: bool = True


@dataclass(frozen=True)
class TradingNodeResult:
    """Deterministic summary produced by ``TradingNode.run_bars(...)``."""

    mode: TradingNodeMode
    symbols: tuple[str, ...]
    bar_count: int
    initial_balance: float
    final_equity: float
    final_balance: float
    total_pnl: float
    orders: tuple[OrderEvent, ...]
    trades: tuple[dict[str, Any], ...]
    rejected_orders: tuple[dict[str, Any], ...]
    equity_curve: tuple[dict[str, Any], ...]


class PaperEngineBrokerAdapter:
    """BrokerConnector adapter backed by a deterministic ``PaperEngine``.

    Allows ``TradingNode(mode="PAPER")`` to route orders through ``ExecutionRouter``
    (Kill Switch, Risk Gate, Idempotency, Rate Limiter) while executing fills on the
    exact same ``PaperEngine`` as ``MultiAssetBacktester``.
    """

    provider_id: str = "paper"

    def __init__(
        self,
        engine: PaperEngine,
        *,
        account_id: str = "paper-sim",
        symbol_specs: Mapping[str, SymbolSpec] | None = None,
    ) -> None:
        self.engine = engine
        self.account_id = account_id
        self._specs: dict[str, SymbolSpec] = dict(symbol_specs or {})
        self._latest_quotes: dict[str, dict[str, float]] = {}
        self._connected = True

    def update_quote(self, symbol: str, quote: dict[str, float], spec: SymbolSpec | None = None) -> None:
        self._latest_quotes[symbol] = dict(quote)
        if spec is not None:
            self._specs[symbol] = spec

    def capabilities(self) -> ExecutionCapabilities:
        return PAPER_CAPABILITIES

    def connect(self) -> None:
        self._connected = True

    def disconnect(self) -> None:
        self._connected = False

    def health(self) -> dict[str, Any]:
        return {
            "ok": self._connected,
            "status": "connected" if self._connected else "disconnected",
            "providerId": self.provider_id,
            "accountId": self.account_id,
            "tradeMode": "PAPER",
        }

    def get_reference_price(self, symbol: str) -> float | None:
        q = self._latest_quotes.get(symbol)
        if not q:
            return None
        return float(q.get("close", q.get("mid", 0.0))) or None

    def get_account_snapshot(self) -> AccountSnapshot:
        return self.engine.snapshot()

    def get_positions(self) -> list[CanonicalPosition]:
        return list(self.engine.positions())

    def get_open_orders(self) -> list[CanonicalOrder]:
        return list(self.engine.open_orders())

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        return self._specs.get(symbol) or _default_spec(symbol, self.engine.config.currency)

    def place_order(self, req: OrderRequest) -> ExecutionReceipt:
        quote = self._latest_quotes.get(req.symbol)
        if quote is None:
            raise CanonicalBrokerError(
                f"No market quote available for symbol '{req.symbol}'.",
                code="NO_MARKET_DATA",
                status_code=422,
            )
        spec = self.get_symbol_spec(req.symbol)
        if req.reduce_only and req.order_type == "MARKET":
            target_side = "LONG" if req.side == "SELL" else "SHORT"
            matching = [
                p for p in self.engine.positions() if p.symbol == req.symbol and p.side == target_side
            ]
            if not matching:
                raise CanonicalBrokerError(
                    f"No open {target_side} position to reduce for {req.symbol}.",
                    code="NO_POSITION_TO_REDUCE",
                    status_code=422,
                )
            remaining = float(req.quantity)
            last_receipt: ExecutionReceipt | None = None
            for pos in matching:
                if remaining <= 1e-12:
                    break
                close_qty = min(pos.quantity, remaining)
                last_receipt = self.engine.close_position(pos.position_id, close_qty, quote, spec)
                remaining -= close_qty
            assert last_receipt is not None
            return last_receipt
        return self.engine.place_order(req, quote, spec)

    def modify_order(self, order_id: str, mod: OrderModifyRequest) -> ExecutionReceipt:
        return self.engine.modify_order(order_id, mod)

    def cancel_order(self, order_id: str) -> ExecutionReceipt:
        return self.engine.cancel_order(order_id)

    def close_position(self, position_id: str, quantity: float | None = None) -> ExecutionReceipt:
        pos = next((p for p in self.engine.positions() if p.position_id == position_id), None)
        if pos is None:
            raise OrderNotFoundError(f"Position '{position_id}' not found.")
        quote = self._latest_quotes.get(pos.symbol)
        if quote is None:
            raise CanonicalBrokerError(
                f"No market quote available for symbol '{pos.symbol}'.",
                code="NO_MARKET_DATA",
                status_code=422,
            )
        spec = self.get_symbol_spec(pos.symbol)
        return self.engine.close_position(position_id, quantity, quote, spec)


class _NodeExecutionPort(ExecutionPort):
    """Internal ExecutionPort delegating strategy order helpers to TradingNode."""

    def __init__(self, node: TradingNode) -> None:
        self._node = node

    def submit_order(self, req: OrderRequest) -> ExecutionReceipt | None:
        return self._node._execute_submit_order(req)

    def modify_order(
        self, order_id: str, mod: OrderModifyRequest, *, strategy_id: str | None = None
    ) -> ExecutionReceipt | None:
        return self._node._execute_modify_order(order_id, mod, strategy_id=strategy_id)

    def cancel_order(
        self, order_id: str, *, strategy_id: str | None = None
    ) -> ExecutionReceipt | None:
        return self._node._execute_cancel_order(order_id, strategy_id=strategy_id)

    def close_position(
        self,
        position_id: str | None = None,
        *,
        symbol: str | None = None,
        quantity: float | None = None,
        strategy_id: str | None = None,
    ) -> ExecutionReceipt | None:
        return self._node._execute_close_position(
            position_id,
            symbol=symbol,
            quantity=quantity,
            strategy_id=strategy_id,
        )

    def get_positions(self, symbol: str | None = None) -> tuple[CanonicalPosition, ...]:
        return self._node.get_positions(symbol)

    def get_open_orders(self, symbol: str | None = None) -> tuple[CanonicalOrder, ...]:
        return self._node.get_open_orders(symbol)

    def get_account_snapshot(self) -> AccountSnapshot | None:
        return self._node.get_account_snapshot()


class TradingNode:
    """Unified execution host running the exact same ``StrategyBase`` across 3 modes:

    - ``BACKTEST``: ``TestClock`` + ``MessageBus`` + deterministic ``PaperEngine``.
    - ``PAPER``: ``LiveClock`` (or injectable replay ``TestClock``) + ``MessageBus`` +
      ``PaperEngine`` / ``PaperConnector`` / ``ExecutionRouter``.
    - ``LIVE``: ``LiveClock`` + ``MessageBus`` + ``ExecutionRouter`` enforcing Issue #40
      ``autonomyMode`` (default ``APPROVAL_REQUIRED``) and Kill Switch.
    """

    def __init__(
        self,
        config: TradingNodeConfig | None = None,
        *,
        mode: TradingNodeMode | None = None,
        clock: Clock | None = None,
        message_bus: MessageBus | None = None,
        router: Any | None = None,
        connector: Any | None = None,
        paper_engine: PaperEngine | None = None,
    ) -> None:
        base_cfg = config or TradingNodeConfig()
        if mode is not None and mode != base_cfg.mode:
            base_cfg = replace(base_cfg, mode=mode)
        self.config: TradingNodeConfig = base_cfg
        self.mode: TradingNodeMode = base_cfg.mode

        if clock is not None:
            self.clock: Clock = clock
        elif self.mode == "BACKTEST":
            self.clock = TestClock(start_time_ns=0)
        else:
            self.clock = LiveClock()

        self.message_bus: MessageBus = message_bus or MessageBus(
            clock=self.clock,
            strict_causality=base_cfg.strict_causality,
        )
        if self.message_bus.clock is None:
            self.message_bus.bind_clock(self.clock)

        self.router: Any | None = router
        self.connector: Any | None = connector

        # Use PaperEngine in BACKTEST, or in PAPER when no external router/connector is supplied
        if paper_engine is not None:
            self.paper_engine: PaperEngine | None = paper_engine
        elif self.mode == "BACKTEST" or (
            self.mode == "PAPER" and router is None and connector is None
        ):
            self.paper_engine = PaperEngine(base_cfg.paper_config)
        else:
            self.paper_engine = None

        self._specs: dict[str, SymbolSpec] = dict(base_cfg.symbol_specs)
        self._latest_bars: dict[str, BarEvent] = {}
        self._strategies: dict[str, StrategyBase] = {}
        self._port = _NodeExecutionPort(self)

        # Deterministic bookkeeping for parity verification
        self._order_events: list[OrderEvent] = []
        self._rejected_orders: list[dict[str, Any]] = []
        self._normalized_trades: list[dict[str, Any]] = []
        self._seen_closed_count: int = 0
        self._pos_opened_at_ms: dict[str, int] = {}
        self._pos_strategy_id: dict[str, str] = {}
        self._order_strategy_id: dict[str, str] = {}
        self._order_created_at_ms: dict[str, int] = {}
        self._prev_funding_bucket: int | None = None
        self._started: bool = False

    @property
    def strategies(self) -> tuple[StrategyBase, ...]:
        return tuple(self._strategies.values())

    @property
    def order_events(self) -> tuple[OrderEvent, ...]:
        return tuple(self._order_events)

    @property
    def rejected_orders(self) -> tuple[dict[str, Any], ...]:
        return tuple(self._rejected_orders)

    @property
    def trades(self) -> tuple[dict[str, Any], ...]:
        return tuple(self._normalized_trades)

    def _expected_trade_mode(self) -> TradeMode:
        return "REAL" if self.mode == "LIVE" else "PAPER"

    def add_strategy(self, strategy: StrategyBase) -> None:
        if strategy.strategy_id in self._strategies:
            raise ValueError(f"Strategy '{strategy.strategy_id}' is already registered.")
        strategy.attach(clock=self.clock, message_bus=self.message_bus)
        strategy.bind_execution_port(
            self._port,
            expected_trade_mode=self._expected_trade_mode(),
        )
        self._strategies[strategy.strategy_id] = strategy

    def start(self) -> None:
        if self._started:
            return
        self._started = True
        for strategy in self._strategies.values():
            if strategy.state in (ActorState.INITIALIZED, ActorState.READY):
                strategy.start()

    def stop(self) -> None:
        if not self._started:
            return
        for strategy in self._strategies.values():
            if strategy.state in (ActorState.READY, ActorState.RUNNING):
                strategy.stop()
        self._started = False

    def get_positions(self, symbol: str | None = None) -> tuple[CanonicalPosition, ...]:
        if self.paper_engine is not None:
            positions = self.paper_engine.positions()
        elif self.connector is not None:
            positions = self.connector.get_positions()
        elif self.router is not None:
            conn = self.router.registry.get(self.config.account_key)
            positions = conn.get_positions() if conn is not None else []
        else:
            positions = []
        if symbol is not None:
            return tuple(p for p in positions if p.symbol == symbol)
        return tuple(positions)

    def get_open_orders(self, symbol: str | None = None) -> tuple[CanonicalOrder, ...]:
        if self.paper_engine is not None:
            orders = self.paper_engine.open_orders()
        elif self.connector is not None:
            orders = self.connector.get_open_orders()
        elif self.router is not None:
            conn = self.router.registry.get(self.config.account_key)
            orders = conn.get_open_orders() if conn is not None else []
        else:
            orders = []
        if symbol is not None:
            return tuple(o for o in orders if o.symbol == symbol)
        return tuple(orders)

    def get_account_snapshot(self) -> AccountSnapshot | None:
        if self.paper_engine is not None:
            return replace(self.paper_engine.snapshot(), as_of_ms=self.clock.timestamp_ms())
        if self.connector is not None:
            return self.connector.get_account_snapshot()
        if self.router is not None:
            conn = self.router.registry.get(self.config.account_key)
            return conn.get_account_snapshot() if conn is not None else None
        return None

    def _harvest_closed_trades(self, sim_ms: int) -> None:
        if self.paper_engine is None:
            return
        all_closed = self.paper_engine.closed_trades()
        ts_ns = self.clock.timestamp_ns()
        while self._seen_closed_count < len(all_closed):
            raw_trade = dict(all_closed[self._seen_closed_count])
            self._seen_closed_count += 1
            pos_id = str(raw_trade.get("positionId", ""))
            raw_trade["openedAtMs"] = self._pos_opened_at_ms.get(pos_id, sim_ms)
            raw_trade["closedAtMs"] = sim_ms
            sid = self._pos_strategy_id.get(pos_id)
            if sid:
                raw_trade["strategyId"] = sid
            self._normalized_trades.append(raw_trade)
            if sid:
                pos_ev = PositionEvent(
                    position_id=pos_id,
                    symbol=str(raw_trade.get("symbol", "")),
                    side="LONG" if raw_trade.get("side") == "LONG" else "SHORT",
                    quantity=0.0,
                    entry_price=float(raw_trade.get("entryPrice", 0.0)),
                    current_price=float(raw_trade.get("exitPrice", 0.0)),
                    unrealized_pnl=0.0,
                    realized_pnl=float(raw_trade.get("netPnl", 0.0)),
                    status="CLOSED",
                    ts_event_ns=ts_ns,
                    ts_init_ns=ts_ns,
                    strategy_id=sid,
                )
                self.message_bus.publish(f"positions.{sid}", pos_ev)

    def _record_rejection(
        self,
        req: OrderRequest,
        *,
        code: str,
        error_type: str,
        reason: str,
    ) -> None:
        now_ns = self.clock.timestamp_ns()
        self._rejected_orders.append(
            {
                "timeSec": now_ns // 1_000_000_000,
                "clientOrderId": req.client_order_id,
                "strategyId": req.strategy_id,
                "symbol": req.symbol,
                "side": req.side,
                "orderType": req.order_type,
                "quantity": float(req.quantity),
                "code": code,
                "errorType": error_type,
                "reason": reason,
            }
        )
        ord_ev = OrderEvent(
            order_id="",
            client_order_id=req.client_order_id,
            symbol=req.symbol,
            side=req.side,
            order_type=req.order_type,
            status="REJECTED",
            quantity=float(req.quantity),
            filled_qty=0.0,
            avg_fill_price=0.0,
            ts_event_ns=now_ns,
            ts_init_ns=now_ns,
            strategy_id=req.strategy_id,
            reason=reason,
        )
        self._order_events.append(ord_ev)
        if req.strategy_id:
            self.message_bus.publish(f"orders.{req.strategy_id}", ord_ev)

    def _publish_risk_event(
        self,
        event_type: str,
        message: str,
        *,
        strategy_id: str | None = None,
        symbol: str | None = None,
        details: Mapping[str, Any] | None = None,
    ) -> None:
        now_ns = self.clock.timestamp_ns()
        ev = RiskEvent(
            account_key=self.config.account_key,
            event_type=event_type,
            severity="CRITICAL",
            message=message,
            ts_event_ns=now_ns,
            ts_init_ns=now_ns,
            strategy_id=strategy_id,
            symbol=symbol,
            details=details,
        )
        self.message_bus.publish(f"risk.{self.config.account_key}", ev)

    def _emit_order_receipt(self, req: OrderRequest, receipt: ExecutionReceipt) -> None:
        now_ns = self.clock.timestamp_ns()
        ev = OrderEvent(
            order_id=receipt.broker_order_id,
            client_order_id=req.client_order_id,
            symbol=req.symbol,
            side=req.side,
            order_type=req.order_type,
            status=receipt.status,
            quantity=float(req.quantity),
            filled_qty=float(receipt.filled_qty),
            avg_fill_price=float(receipt.avg_fill_price),
            ts_event_ns=now_ns,
            ts_init_ns=now_ns,
            strategy_id=req.strategy_id,
            commission=float(receipt.commission),
            reason=receipt.message,
            raw=receipt.raw,
        )
        self._order_events.append(ev)
        if req.strategy_id:
            self.message_bus.publish(f"orders.{req.strategy_id}", ev)

    def _execute_submit_order(self, req: OrderRequest) -> ExecutionReceipt | None:
        if not req.strategy_id:
            raise ValueError("Every strategy order must carry a non-empty strategy_id.")

        # LIVE mode autonomyMode enforcement (#40)
        if self.mode == "LIVE":
            if self.config.autonomy_mode != "AUTONOMOUS_LIVE" and not req.reduce_only:
                reason = (
                    f"LIVE order blocked: autonomy_mode is '{self.config.autonomy_mode}' "
                    "(requires 'AUTONOMOUS_LIVE')."
                )
                self._publish_risk_event(
                    "APPROVAL_REQUIRED",
                    reason,
                    strategy_id=req.strategy_id,
                    symbol=req.symbol,
                )
                self._record_rejection(
                    req,
                    code="APPROVAL_REQUIRED",
                    error_type="CanonicalBrokerError",
                    reason=reason,
                )
                raise CanonicalBrokerError(
                    reason,
                    code="APPROVAL_REQUIRED",
                    status_code=403,
                    extra={"autonomyMode": self.config.autonomy_mode, "strategyId": req.strategy_id},
                )
            if self.router is None:
                raise CanonicalBrokerError(
                    "LIVE TradingNode requires an ExecutionRouter.",
                    code="ROUTER_REQUIRED",
                    status_code=503,
                )

        # Route via ExecutionRouter when attached (LIVE or PAPER with router)
        if self.router is not None:
            try:
                receipt = self.router.submit_order(
                    self.config.owner_id,
                    self.config.account_key,
                    req,
                    actor_type="agent",
                    actor_id=req.strategy_id,
                    bot_id=req.strategy_id,
                    autonomy_mode=self.config.autonomy_mode,
                )
            except CanonicalBrokerError as exc:
                if exc.code in ("kill_switch_active", "circuit_breaker_tripped"):
                    self._publish_risk_event(
                        exc.code.upper(),
                        str(exc),
                        strategy_id=req.strategy_id,
                        symbol=req.symbol,
                    )
                self._record_rejection(
                    req,
                    code=exc.code,
                    error_type=type(exc).__name__,
                    reason=str(exc),
                )
                raise
            if receipt.status == "FILLED" and req.strategy_id:
                self._pos_strategy_id[receipt.broker_order_id] = req.strategy_id
                self._pos_opened_at_ms[receipt.broker_order_id] = self.clock.timestamp_ms()
            elif receipt.status == "PENDING" and req.strategy_id:
                self._order_strategy_id[receipt.broker_order_id] = req.strategy_id
                self._order_created_at_ms[receipt.broker_order_id] = self.clock.timestamp_ms()
            self._emit_order_receipt(req, receipt)
            self._harvest_closed_trades(self.clock.timestamp_ms())
            return receipt

        # Direct PaperConnector (PAPER mode without router)
        if self.connector is not None and self.paper_engine is None:
            receipt = self.connector.place_order(req)
            self._emit_order_receipt(req, receipt)
            return receipt

        # Deterministic PaperEngine path (BACKTEST or standalone PAPER replay)
        assert self.paper_engine is not None
        bar_for_sym = self._latest_bars.get(req.symbol)
        if bar_for_sym is None:
            self._record_rejection(
                req,
                code="NO_MARKET_DATA",
                error_type="CanonicalBrokerError",
                reason=f"No market bar available for symbol '{req.symbol}'.",
            )
            return None

        quote = _bar_to_quote(bar_for_sym)
        spec = self._specs.get(req.symbol) or _default_spec(
            req.symbol, self.paper_engine.config.currency
        )
        sim_ms = self.clock.timestamp_ms()
        try:
            if req.reduce_only and req.order_type == "MARKET":
                receipt = self._execute_paper_reduce_only(req, quote, spec)
            else:
                receipt = self.paper_engine.place_order(req, quote, spec)
                if receipt.status == "FILLED":
                    self._pos_opened_at_ms[receipt.broker_order_id] = sim_ms
                    if req.strategy_id:
                        self._pos_strategy_id[receipt.broker_order_id] = req.strategy_id
                elif receipt.status == "PENDING":
                    self._order_created_at_ms[receipt.broker_order_id] = sim_ms
                    if req.strategy_id:
                        self._order_strategy_id[receipt.broker_order_id] = req.strategy_id
        except (InsufficientMarginError, InvalidQuantityError, CanonicalBrokerError) as exc:
            self._record_rejection(
                req,
                code=getattr(exc, "code", type(exc).__name__),
                error_type=type(exc).__name__,
                reason=str(exc),
            )
            return None

        self._emit_order_receipt(req, receipt)
        self._harvest_closed_trades(sim_ms)
        return receipt

    def _execute_paper_reduce_only(
        self,
        req: OrderRequest,
        quote: dict[str, float],
        spec: SymbolSpec,
    ) -> ExecutionReceipt:
        assert self.paper_engine is not None
        if not math.isfinite(req.quantity) or req.quantity <= 0.0:
            raise InvalidQuantityError(
                f"Reduce-only quantity must be positive, got {req.quantity}."
            )
        target_side = "LONG" if req.side == "SELL" else "SHORT"
        matching = [
            pos
            for pos in self.paper_engine.positions()
            if pos.symbol == req.symbol and pos.side == target_side
        ]
        if not matching:
            raise CanonicalBrokerError(
                f"No open {target_side} position to reduce for {req.symbol}.",
                code="NO_POSITION_TO_REDUCE",
                status_code=422,
            )
        remaining = float(req.quantity)
        last_receipt: ExecutionReceipt | None = None
        for pos in matching:
            if remaining <= 1e-12:
                break
            close_qty = min(pos.quantity, remaining)
            last_receipt = self.paper_engine.close_position(pos.position_id, close_qty, quote, spec)
            remaining -= close_qty
        assert last_receipt is not None
        return last_receipt

    def _execute_modify_order(
        self,
        order_id: str,
        mod: OrderModifyRequest,
        *,
        strategy_id: str | None = None,
    ) -> ExecutionReceipt | None:
        if self.router is not None:
            return self.router.modify_order(
                self.config.owner_id,
                self.config.account_key,
                order_id,
                mod,
                actor_type="agent",
                actor_id=strategy_id or self.config.owner_id,
            )
        if self.connector is not None and self.paper_engine is None:
            return self.connector.modify_order(order_id, mod)
        if self.paper_engine is not None:
            return self.paper_engine.modify_order(order_id, mod)
        return None

    def _execute_cancel_order(
        self,
        order_id: str,
        *,
        strategy_id: str | None = None,
    ) -> ExecutionReceipt | None:
        if self.router is not None:
            return self.router.cancel_order(
                self.config.owner_id,
                self.config.account_key,
                order_id,
                actor_type="agent",
                actor_id=strategy_id or self.config.owner_id,
            )
        if self.connector is not None and self.paper_engine is None:
            return self.connector.cancel_order(order_id)
        if self.paper_engine is not None:
            return self.paper_engine.cancel_order(order_id)
        return None

    def _execute_close_position(
        self,
        position_id: str | None = None,
        *,
        symbol: str | None = None,
        quantity: float | None = None,
        strategy_id: str | None = None,
    ) -> ExecutionReceipt | None:
        positions = self.get_positions(symbol)
        targets = (
            [p for p in positions if p.position_id == position_id]
            if position_id is not None
            else list(positions)
        )
        if not targets:
            return None

        last_receipt: ExecutionReceipt | None = None
        sim_ms = self.clock.timestamp_ms()
        for pos in targets:
            if self.router is not None:
                last_receipt = self.router.close_position(
                    self.config.owner_id,
                    self.config.account_key,
                    pos.position_id,
                    quantity=quantity,
                    actor_type="agent",
                    actor_id=strategy_id or self.config.owner_id,
                )
                close_side = "SELL" if pos.side == "LONG" else "BUY"
                close_req = OrderRequest(
                    client_order_id=f"{strategy_id or 'node'}-cls-{pos.position_id}",
                    symbol=pos.symbol,
                    side=close_side,
                    order_type="MARKET",
                    quantity=float(last_receipt.filled_qty),
                    expected_trade_mode=self._expected_trade_mode(),
                    reduce_only=True,
                    strategy_id=strategy_id or self._pos_strategy_id.get(pos.position_id),
                )
                self._emit_order_receipt(close_req, last_receipt)
                self._harvest_closed_trades(sim_ms)
            elif self.connector is not None and self.paper_engine is None:
                last_receipt = self.connector.close_position(pos.position_id, quantity)
            elif self.paper_engine is not None:
                bar = self._latest_bars.get(pos.symbol)
                if bar is None:
                    continue
                quote = _bar_to_quote(bar)
                spec = self._specs.get(pos.symbol) or _default_spec(
                    pos.symbol, self.paper_engine.config.currency
                )
                last_receipt = self.paper_engine.close_position(
                    pos.position_id, quantity, quote, spec
                )
                close_side = "SELL" if pos.side == "LONG" else "BUY"
                close_req = OrderRequest(
                    client_order_id=f"{strategy_id or 'node'}-cls-{pos.position_id}",
                    symbol=pos.symbol,
                    side=close_side,
                    order_type="MARKET",
                    quantity=float(last_receipt.filled_qty),
                    expected_trade_mode=self._expected_trade_mode(),
                    reduce_only=True,
                    strategy_id=strategy_id or self._pos_strategy_id.get(pos.position_id),
                )
                self._emit_order_receipt(close_req, last_receipt)
                self._harvest_closed_trades(sim_ms)
        return last_receipt

    # -- Market Data Feeding & Replay ----------------------------------------

    def feed_bar(self, bar: BarEvent) -> None:
        """Process a single ``BarEvent`` (advances TestClock if applicable, MTM, publishes)."""
        if isinstance(self.clock, TestClock) and bar.ts_event_ns > self.clock.timestamp_ns():
            self.clock.advance_time(bar.ts_event_ns)

        self._latest_bars[bar.symbol] = bar
        quote = _bar_to_quote(bar)
        spec = self._specs.get(bar.symbol) or _default_spec(
            bar.symbol,
            self.paper_engine.config.currency if self.paper_engine is not None else "USD",
        )
        if isinstance(self.connector, PaperEngineBrokerAdapter):
            self.connector.update_quote(bar.symbol, quote, spec)

        sim_ms = bar.ts_event_ns // 1_000_000
        if self.paper_engine is not None:
            mtm = self.paper_engine.mark_to_market({bar.symbol: quote}, specs={bar.symbol: spec})
            self._handle_mtm_fills(mtm, sim_ms)
            self._harvest_closed_trades(sim_ms)

        self.message_bus.publish(f"bars.{bar.symbol}.{bar.timeframe}", bar)

    def feed_tick(self, tick: TickEvent) -> None:
        """Process a single ``TickEvent``."""
        if isinstance(self.clock, TestClock) and tick.ts_event_ns > self.clock.timestamp_ns():
            self.clock.advance_time(tick.ts_event_ns)
        self.message_bus.publish(f"ticks.{tick.symbol}", tick)

    def _handle_mtm_fills(self, mtm: Mapping[str, Any], sim_ms: int) -> None:
        now_ns = self.clock.timestamp_ns()
        for filled in mtm.get("filledOrders", ()):
            pos_id = str(filled.get("positionId", ""))
            ord_id = str(filled.get("orderId", ""))
            sid = self._order_strategy_id.pop(ord_id, None)
            if pos_id:
                self._pos_opened_at_ms[pos_id] = sim_ms
                if sid:
                    self._pos_strategy_id[pos_id] = sid
            ord_ev = OrderEvent(
                order_id=ord_id or pos_id,
                client_order_id=str(filled.get("clientOrderId") or ord_id),
                symbol=str(filled.get("symbol", "")),
                side="BUY" if filled.get("side") == "BUY" else "SELL",
                order_type=str(filled.get("orderType", "LIMIT")),  # type: ignore[arg-type]
                status="FILLED",
                quantity=float(filled.get("quantity", 0.0)),
                filled_qty=float(filled.get("quantity", 0.0)),
                avg_fill_price=float(filled.get("fillPrice", 0.0)),
                ts_event_ns=now_ns,
                ts_init_ns=now_ns,
                strategy_id=sid,
                commission=float(filled.get("commission", 0.0)),
            )
            self._order_events.append(ord_ev)
            if sid:
                self.message_bus.publish(f"orders.{sid}", ord_ev)

    def run_bars(
        self,
        bars_by_symbol: Mapping[str, Sequence[CanonicalBar]],
        *,
        symbol_specs: Mapping[str, SymbolSpec] | None = None,
    ) -> TradingNodeResult:
        """Deterministically replay multi-symbol bars across registered strategies.

        Uses the exact same chronological timeline, mark-to-market, funding accrual,
        and fill order as ``MultiAssetBacktester.run_strategy`` for 0.0 parity diff.
        """
        symbols = tuple(bars_by_symbol.keys())
        sorted_bars: dict[str, tuple[CanonicalBar, ...]] = {
            sym: _dedupe_and_sort_bars(bars_by_symbol[sym]) for sym in symbols
        }
        currency = self.paper_engine.config.currency if self.paper_engine is not None else "USD"
        if symbol_specs:
            self._specs.update(symbol_specs)
        specs: dict[str, SymbolSpec] = {
            sym: self._specs.get(sym) or _default_spec(sym, currency) for sym in symbols
        }

        timeline = sorted({bar.time_sec for bars in sorted_bars.values() for bar in bars})
        cursors: dict[str, int] = {sym: 0 for sym in symbols}
        equity_curve: list[dict[str, Any]] = []

        self.start()
        try:
            for t in timeline:
                ts_ns = int(t) * 1_000_000_000
                sim_ms = int(t) * 1000
                if isinstance(self.clock, TestClock) and ts_ns > self.clock.timestamp_ns():
                    self.clock.advance_time(ts_ns)

                step_bars: list[BarEvent] = []
                step_quotes: dict[str, dict[str, float]] = {}
                step_specs: dict[str, SymbolSpec] = {}

                for sym in symbols:
                    bars = sorted_bars[sym]
                    idx = cursors[sym]
                    if idx < len(bars) and bars[idx].time_sec == t:
                        cbar = bars[idx]
                        cursors[sym] = idx + 1
                        bev = BarEvent.from_canonical_bar(sym, cbar, ts_init_ns=ts_ns)
                        self._latest_bars[sym] = bev
                        step_bars.append(bev)
                        q = _bar_to_quote(bev)
                        step_quotes[sym] = q
                        step_specs[sym] = specs[sym]
                        if isinstance(self.connector, PaperEngineBrokerAdapter):
                            self.connector.update_quote(sym, q, specs[sym])

                # 1. Mark-to-market all symbols with bars at timestamp t
                if self.paper_engine is not None and step_quotes:
                    mtm = self.paper_engine.mark_to_market(step_quotes, specs=step_specs)
                    self._handle_mtm_fills(mtm, sim_ms)
                    self._harvest_closed_trades(sim_ms)

                # Optional 8-hour funding accrual
                if (
                    self.paper_engine is not None
                    and self.paper_engine.config.funding_rate_8h != 0.0
                ):
                    bucket = int(t) // 28800
                    if self._prev_funding_bucket is not None and bucket > self._prev_funding_bucket:
                        for _ in range(bucket - self._prev_funding_bucket):
                            for sym, bev in self._latest_bars.items():
                                self.paper_engine.apply_funding(sym, float(bev.close))
                    self._prev_funding_bucket = bucket

                # 2. Publish BarEvents in deterministic symbol order
                for bev in step_bars:
                    self.message_bus.publish(f"bars.{bev.symbol}.{bev.timeframe}", bev)

                # 3. Record equity curve snapshot at timestamp t
                snap = self.get_account_snapshot()
                if snap is not None:
                    equity_curve.append(
                        {
                            "timeSec": int(t),
                            "equity": float(snap.equity),
                            "balance": float(snap.balance),
                            "freeMargin": float(snap.free_margin),
                        }
                    )
        finally:
            self.stop()

        final_snap = self.get_account_snapshot()
        init_bal = float(self.config.paper_config.initial_balance)
        final_eq = float(final_snap.equity) if final_snap is not None else init_bal
        final_bal = float(final_snap.balance) if final_snap is not None else init_bal

        return TradingNodeResult(
            mode=self.mode,
            symbols=symbols,
            bar_count=len(timeline),
            initial_balance=init_bal,
            final_equity=final_eq,
            final_balance=final_bal,
            total_pnl=final_eq - init_bal,
            orders=tuple(self._order_events),
            trades=tuple(self._normalized_trades),
            rejected_orders=tuple(self._rejected_orders),
            equity_curve=tuple(equity_curve),
        )


__all__ = [
    "PaperEngineBrokerAdapter",
    "TradingNode",
    "TradingNodeConfig",
    "TradingNodeMode",
    "TradingNodeResult",
]
