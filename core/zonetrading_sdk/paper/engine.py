"""Standalone, zero-dependency paper execution & margin simulation engine."""

from __future__ import annotations

import math
import time
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Literal

from zonetrading_sdk.errors import (
    CanonicalBrokerError,
    InsufficientMarginError,
    InvalidQuantityError,
    OrderNotFoundError,
    StopsTooCloseError,
)
from zonetrading_sdk.models import (
    AccountSnapshot,
    CanonicalOrder,
    CanonicalPosition,
    ExecutionReceipt,
    OrderModifyRequest,
    OrderRequest,
    OrderSide,
    OrderType,
    PositionSide,
    SymbolSpec,
)
from zonetrading_sdk.paper.latency import LatencyModel
from zonetrading_sdk.paper.orderbook_sim import (
    FeeSchedule,
    LiquiditySide,
    OrderBookL2,
    OrderBookL2Simulator,
)

CommissionType = Literal["percent", "cash_per_lot", "cash_per_order"]


@dataclass(frozen=True)
class PaperEngineConfig:
    """Configuration for realistic paper trading simulation."""

    initial_balance: float = 100000.0
    leverage: float = 100.0
    stop_out_margin_level_pct: float = 50.0
    commission_type: CommissionType = "percent"
    commission_value: float = 0.0
    slippage_ticks: float = 0.0
    slippage_bps: float = 0.0
    default_spread_bps: float = 0.0
    funding_rate_8h: float = 0.0
    currency: str = "USD"
    provider_id: str = "paper"
    account_id: str = "paper-sim"
    latency_model: LatencyModel | None = None
    orderbook_sim: OrderBookL2Simulator | None = None
    fee_schedule: FeeSchedule | None = None


@dataclass
class _OpenPosition:
    position_id: str
    symbol: str
    side: PositionSide
    quantity: float
    entry_price: float
    current_price: float
    stop_loss: float | None
    take_profit: float | None
    contract_size: float
    tick_size: float
    margin: float
    open_commission: float
    swap: float
    opened_at_ms: int
    unrealized_pnl: float = 0.0
    mfe: float = 0.0
    mae: float = 0.0


@dataclass
class _PendingOrder:
    order_id: str
    client_order_id: str | None
    symbol: str
    side: OrderSide
    order_type: OrderType
    quantity: float
    price: float
    stop_loss: float | None
    take_profit: float | None
    spec: SymbolSpec
    created_at_ms: int
    updated_at_ms: int
    filled_quantity: float = 0.0
    activate_ts_ns: int | None = None
    position_id: str | None = None

    @property
    def remaining_quantity(self) -> float:
        return max(0.0, self.quantity - self.filled_quantity)


def _now_ms() -> int:
    return int(time.time() * 1000)


def _is_step_aligned(qty: float, step: float) -> bool:
    if step <= 0.0:
        return True
    d_qty = Decimal(str(qty))
    d_step = Decimal(str(step))
    remainder = d_qty % d_step
    tol = Decimal("1e-9")
    return remainder <= tol or (d_step - remainder) <= tol


def _normalize_quote(
    quote: Any, default_spread_bps: float
) -> dict[str, float | None]:
    """Normalize tick or bar quote into bid/ask/mid (+ optional high/low)."""

    bid: float | None = None
    ask: float | None = None
    high: float | None = None
    low: float | None = None

    if isinstance(quote, OrderBookL2):
        quote = quote.to_quote()

    if isinstance(quote, (int, float)):
        mid = float(quote)
        if not math.isfinite(mid) or mid <= 0.0:
            raise CanonicalBrokerError(
                f"Invalid quote price: {quote}",
                code="INVALID_QUOTE",
                status_code=422,
            )
        half = mid * (max(0.0, default_spread_bps) / 10000.0) / 2.0
        bid = mid - half
        ask = mid + half
    elif isinstance(quote, dict):
        if (
            isinstance(quote.get("orderbook"), OrderBookL2)
            and quote.get("bid") is None
            and quote.get("ask") is None
            and quote.get("mid") is None
            and quote.get("price") is None
            and quote.get("close") is None
        ):
            book_q = quote["orderbook"].to_quote()
            raw_bid = book_q.get("bid")
            raw_ask = book_q.get("ask")
            raw_mid = book_q.get("mid")
        else:
            raw_bid = quote.get("bid")
            raw_ask = quote.get("ask")
            raw_mid = (
                quote.get("mid")
                if quote.get("mid") is not None
                else (
                    quote.get("price")
                    if quote.get("price") is not None
                    else quote.get("close")
                )
            )
        if raw_bid is not None and raw_ask is not None:
            bid = float(raw_bid)
            ask = float(raw_ask)
            if abs(ask - bid) <= 1e-12 and default_spread_bps > 0.0:
                mid = (bid + ask) / 2.0
                half = mid * (default_spread_bps / 10000.0) / 2.0
                bid = mid - half
                ask = mid + half
        elif raw_mid is not None:
            mid = float(raw_mid)
            half = mid * (max(0.0, default_spread_bps) / 10000.0) / 2.0
            bid = mid - half
            ask = mid + half
        else:
            raise CanonicalBrokerError(
                "Quote must contain bid/ask or price/close/mid.",
                code="INVALID_QUOTE",
                status_code=422,
            )
        if quote.get("high") is not None:
            high = float(quote["high"])
        if quote.get("low") is not None:
            low = float(quote["low"])
    else:
        raise CanonicalBrokerError(
            f"Unsupported quote type: {type(quote).__name__}",
            code="INVALID_QUOTE",
            status_code=422,
        )

    if (
        bid is None
        or ask is None
        or not math.isfinite(bid)
        or not math.isfinite(ask)
        or bid <= 0.0
        or ask <= 0.0
        or ask < bid
    ):
        raise CanonicalBrokerError(
            f"Invalid quote bid/ask: bid={bid}, ask={ask}",
            code="INVALID_QUOTE",
            status_code=422,
        )

    return {
        "bid": bid,
        "ask": ask,
        "mid": (bid + ask) / 2.0,
        "high": high,
        "low": low,
    }


class PaperEngine:
    """Self-contained simulation engine with realistic fills, margin, stop-out, and funding."""

    def __init__(self, config: PaperEngineConfig | None = None) -> None:
        cfg = config or PaperEngineConfig()
        if cfg.initial_balance < 0.0 or not math.isfinite(cfg.initial_balance):
            raise ValueError("initial_balance must be a finite non-negative number.")
        if cfg.leverage <= 0.0 or not math.isfinite(cfg.leverage):
            raise ValueError("leverage must be a finite positive number.")
        if cfg.commission_type not in ("percent", "cash_per_lot", "cash_per_order"):
            raise ValueError(f"Unsupported commission_type: {cfg.commission_type}")

        self.config = cfg
        self._balance: float = float(cfg.initial_balance)
        self._next_id: int = 1
        self._positions: dict[str, _OpenPosition] = {}
        self._orders: dict[str, _PendingOrder] = {}
        self._closed_trades: list[dict[str, Any]] = []
        self._specs: dict[str, SymbolSpec] = {}
        self._last_quotes: dict[str, dict[str, float | None]] = {}

    def _alloc_id(self, prefix: str) -> str:
        ident = f"{prefix}-{self._next_id}"
        self._next_id += 1
        return ident

    def _compute_slippage(self, base_price: float, spec: SymbolSpec) -> float:
        tick_slip = max(0.0, self.config.slippage_ticks) * max(0.0, spec.tick_size)
        bps_slip = abs(base_price) * (max(0.0, self.config.slippage_bps) / 10000.0)
        return tick_slip + bps_slip

    def _compute_commission(
        self, qty: float, fill_price: float, spec: SymbolSpec
    ) -> float:
        val = max(0.0, self.config.commission_value)
        if val <= 0.0:
            return 0.0
        if self.config.commission_type == "percent":
            notional = qty * fill_price * spec.contract_size
            return notional * (val / 100.0)
        if self.config.commission_type == "cash_per_lot":
            return qty * val
        return val  # cash_per_order

    def _compute_commission_breakdown(
        self,
        qty: float,
        fill_price: float,
        spec: SymbolSpec,
        *,
        side: OrderSide,
        liquidity: LiquiditySide = "TAKER",
    ) -> tuple[float, float, float]:
        """Return ``(total_fee, commission, tax)`` using FeeSchedule when configured."""
        if self.config.fee_schedule is not None:
            bd = self.config.fee_schedule.compute_fee_breakdown(
                side=side,
                quantity=qty,
                price=fill_price,
                liquidity=liquidity,
                contract_size=spec.contract_size,
            )
            return bd.total, bd.commission, bd.tax
        comm = self._compute_commission(qty, fill_price, spec)
        return comm, comm, 0.0

    def _extract_ts_ns(
        self, explicit_ts_ns: int | None, quote_or_quotes: Any = None
    ) -> int | None:
        if explicit_ts_ns is not None:
            return int(explicit_ts_ns)
        if isinstance(quote_or_quotes, OrderBookL2):
            return quote_or_quotes.ts_ns
        if isinstance(quote_or_quotes, dict):
            if "ts_ns" in quote_or_quotes and quote_or_quotes["ts_ns"] is not None:
                return int(quote_or_quotes["ts_ns"])
            if isinstance(quote_or_quotes.get("orderbook"), OrderBookL2):
                return quote_or_quotes["orderbook"].ts_ns
            # Check if this is a symbol -> quote mapping (from mark_to_market)
            found: list[int] = []
            for v in quote_or_quotes.values():
                if isinstance(v, OrderBookL2):
                    found.append(v.ts_ns)
                elif isinstance(v, dict):
                    if v.get("ts_ns") is not None:
                        found.append(int(v["ts_ns"]))
                    elif isinstance(v.get("orderbook"), OrderBookL2):
                        found.append(v["orderbook"].ts_ns)
            if found:
                return max(found)
        if self.config.latency_model is not None and self.config.latency_model.clock is not None:
            return self.config.latency_model.clock.timestamp_ns()
        return None

    @staticmethod
    def _extract_volume(raw_quote: Any) -> float | None:
        if isinstance(raw_quote, dict) and raw_quote.get("volume") is not None:
            return float(raw_quote["volume"])
        return None

    def _sync_orderbook(self, raw_quote: Any) -> None:
        if self.config.orderbook_sim is None:
            return
        if isinstance(raw_quote, OrderBookL2):
            self.config.orderbook_sim.update_book(raw_quote)
        elif isinstance(raw_quote, dict) and isinstance(raw_quote.get("orderbook"), OrderBookL2):
            self.config.orderbook_sim.update_book(raw_quote["orderbook"])

    def _required_margin(
        self, qty: float, price: float, contract_size: float
    ) -> float:
        notional = qty * price * contract_size
        return notional / self.config.leverage

    def _used_margin(self) -> float:
        return sum(pos.margin for pos in self._positions.values())

    def _unrealized_pnl(self) -> float:
        return sum(pos.unrealized_pnl for pos in self._positions.values())

    def _equity(self) -> float:
        return self._balance + self._unrealized_pnl()

    def _free_margin(self) -> float:
        return self._equity() - self._used_margin()

    def _margin_level_pct(self) -> float | None:
        used = self._used_margin()
        if used <= 1e-12:
            return None
        return (self._equity() / used) * 100.0

    def _validate_open_qty(self, qty: float, spec: SymbolSpec) -> None:
        if not math.isfinite(qty) or qty <= 0.0:
            raise InvalidQuantityError(f"Quantity must be positive, got {qty}.")
        if qty < spec.min_qty - 1e-12:
            raise InvalidQuantityError(
                f"Quantity {qty} is below min_qty {spec.min_qty} for {spec.symbol}."
            )
        if spec.max_qty > 0.0 and qty > spec.max_qty + 1e-12:
            raise InvalidQuantityError(
                f"Quantity {qty} exceeds max_qty {spec.max_qty} for {spec.symbol}."
            )
        if not _is_step_aligned(qty, spec.qty_step):
            raise InvalidQuantityError(
                f"Quantity {qty} is not aligned to qty_step {spec.qty_step} for {spec.symbol}."
            )

    def _validate_brackets(
        self,
        side: OrderSide | PositionSide,
        ref_price: float,
        stop_loss: float | None,
        take_profit: float | None,
        spec: SymbolSpec,
    ) -> None:
        min_dist = max(0.0, spec.stops_level) * max(0.0, spec.tick_size)
        is_long = side in ("BUY", "LONG")
        if stop_loss is not None:
            if not math.isfinite(stop_loss) or stop_loss <= 0.0:
                raise StopsTooCloseError(f"Invalid stop_loss: {stop_loss}")
            if is_long and (ref_price - stop_loss) <= max(1e-12, min_dist - 1e-12):
                raise StopsTooCloseError(
                    f"LONG stop_loss {stop_loss} must be below {ref_price} by at least {min_dist}."
                )
            if not is_long and (stop_loss - ref_price) <= max(1e-12, min_dist - 1e-12):
                raise StopsTooCloseError(
                    f"SHORT stop_loss {stop_loss} must be above {ref_price} by at least {min_dist}."
                )
        if take_profit is not None:
            if not math.isfinite(take_profit) or take_profit <= 0.0:
                raise StopsTooCloseError(f"Invalid take_profit: {take_profit}")
            if is_long and (take_profit - ref_price) <= max(1e-12, min_dist - 1e-12):
                raise StopsTooCloseError(
                    f"LONG take_profit {take_profit} must be above {ref_price} by at least {min_dist}."
                )
            if not is_long and (ref_price - take_profit) <= max(1e-12, min_dist - 1e-12):
                raise StopsTooCloseError(
                    f"SHORT take_profit {take_profit} must be below {ref_price} by at least {min_dist}."
                )

    def _update_position_mark(
        self, pos: _OpenPosition, norm_quote: dict[str, float | None]
    ) -> None:
        mark = float(norm_quote["bid"] if pos.side == "LONG" else norm_quote["ask"])
        pos.current_price = mark
        direction = 1.0 if pos.side == "LONG" else -1.0
        pnl = (mark - pos.entry_price) * direction * pos.quantity * pos.contract_size
        pos.unrealized_pnl = pnl

        # Update MFE / MAE using bar high/low when present, else mark price.
        favorable_price = mark
        adverse_price = mark
        if pos.side == "LONG":
            if norm_quote["high"] is not None:
                favorable_price = max(mark, float(norm_quote["high"]))
            if norm_quote["low"] is not None:
                adverse_price = min(mark, float(norm_quote["low"]))
        else:
            if norm_quote["low"] is not None:
                favorable_price = min(mark, float(norm_quote["low"]))
            if norm_quote["high"] is not None:
                adverse_price = max(mark, float(norm_quote["high"]))

        fav_pnl = (
            (favorable_price - pos.entry_price)
            * direction
            * pos.quantity
            * pos.contract_size
        )
        adv_pnl = (
            (adverse_price - pos.entry_price)
            * direction
            * pos.quantity
            * pos.contract_size
        )
        if fav_pnl > pos.mfe:
            pos.mfe = fav_pnl
        if adv_pnl < 0.0 and abs(adv_pnl) > pos.mae:
            pos.mae = abs(adv_pnl)

    def _open_position_from_fill(
        self,
        *,
        symbol: str,
        side: OrderSide,
        quantity: float,
        fill_price: float,
        stop_loss: float | None,
        take_profit: float | None,
        spec: SymbolSpec,
        norm_quote: dict[str, float | None],
        liquidity: LiquiditySide = "TAKER",
        existing_position_id: str | None = None,
    ) -> tuple[_OpenPosition, float]:
        req_margin = self._required_margin(quantity, fill_price, spec.contract_size)
        commission, _, _ = self._compute_commission_breakdown(
            quantity, fill_price, spec, side=side, liquidity=liquidity
        )
        free_margin = self._free_margin()
        if req_margin > free_margin + 1e-9:
            raise InsufficientMarginError(
                f"Insufficient margin for {symbol} {side} {quantity}: "
                f"required={req_margin:.2f}, free={free_margin:.2f}.",
                extra={"requiredMargin": req_margin, "freeMargin": free_margin},
            )

        self._balance -= commission
        if existing_position_id is not None and existing_position_id in self._positions:
            pos = self._positions[existing_position_id]
            new_qty = pos.quantity + float(quantity)
            pos.entry_price = (
                (pos.entry_price * pos.quantity + fill_price * float(quantity)) / new_qty
            )
            pos.quantity = new_qty
            pos.margin += req_margin
            pos.open_commission += commission
            self._update_position_mark(pos, norm_quote)
            return pos, commission

        pos_id = self._alloc_id("pos")
        pos_side: PositionSide = "LONG" if side == "BUY" else "SHORT"
        pos = _OpenPosition(
            position_id=pos_id,
            symbol=symbol,
            side=pos_side,
            quantity=float(quantity),
            entry_price=fill_price,
            current_price=fill_price,
            stop_loss=stop_loss,
            take_profit=take_profit,
            contract_size=spec.contract_size,
            tick_size=spec.tick_size,
            margin=req_margin,
            open_commission=commission,
            swap=0.0,
            opened_at_ms=_now_ms(),
        )
        self._update_position_mark(pos, norm_quote)
        self._positions[pos_id] = pos
        return pos, commission

    def place_order(
        self,
        req: OrderRequest,
        quote: Any,
        spec: SymbolSpec,
        *,
        ts_ns: int | None = None,
    ) -> ExecutionReceipt:
        """Place a MARKET, LIMIT, or STOP order with realistic spread, slippage, commission, and margin checks."""

        self._specs[req.symbol] = spec
        self._sync_orderbook(quote)
        norm_quote = _normalize_quote(quote, self.config.default_spread_bps)
        self._last_quotes[req.symbol] = norm_quote

        self._validate_open_qty(req.quantity, spec)

        # Opt-in latency model: compute effective activation timestamp on insert.
        activate_ts_ns: int | None = None
        submit_ts_ns: int | None = None
        if self.config.latency_model is not None:
            submit_ts_ns = self._extract_ts_ns(ts_ns, quote)
            if submit_ts_ns is not None:
                eff_ts = self.config.latency_model.compute_effective_ts_ns(
                    submit_ts_ns, "insert"
                )
                if eff_ts > submit_ts_ns:
                    activate_ts_ns = eff_ts

        if req.order_type == "MARKET":
            base = float(norm_quote["ask"] if req.side == "BUY" else norm_quote["bid"])

            # In-flight MARKET order waits until activate_ts_ns
            if activate_ts_ns is not None:
                est_margin = self._required_margin(req.quantity, base, spec.contract_size)
                if est_margin > self._free_margin() + 1e-9:
                    raise InsufficientMarginError(
                        f"Insufficient margin for {req.symbol} {req.side} {req.quantity}: "
                        f"required={est_margin:.2f}, free={self._free_margin():.2f}.",
                        extra={"requiredMargin": est_margin, "freeMargin": self._free_margin()},
                    )
                now = _now_ms()
                order_id = self._alloc_id("ord")
                self._orders[order_id] = _PendingOrder(
                    order_id=order_id,
                    client_order_id=req.client_order_id,
                    symbol=req.symbol,
                    side=req.side,
                    order_type="MARKET",
                    quantity=float(req.quantity),
                    price=base,
                    stop_loss=req.stop_loss,
                    take_profit=req.take_profit,
                    spec=spec,
                    created_at_ms=now,
                    updated_at_ms=now,
                    activate_ts_ns=activate_ts_ns,
                )
                return ExecutionReceipt(
                    client_order_id=req.client_order_id,
                    broker_order_id=order_id,
                    status="PENDING",
                    filled_qty=0.0,
                    avg_fill_price=0.0,
                    commission=0.0,
                    retcode=0,
                    message="Paper MARKET order in-flight",
                    raw={
                        "orderId": order_id,
                        "submitTsNs": submit_ts_ns,
                        "effectiveTsNs": activate_ts_ns,
                        "inFlight": True,
                    },
                )

            # Opt-in L2 Orderbook depth walking for MARKET orders
            if (
                self.config.orderbook_sim is not None
                and self.config.orderbook_sim.get_book(req.symbol) is not None
            ):
                match = self.config.orderbook_sim.match_market_order(
                    req.symbol,
                    req.side,
                    req.quantity,
                    fee_schedule=self.config.fee_schedule,
                    contract_size=spec.contract_size,
                )
                if match.filled_qty <= 1e-12 or match.vwap_price is None:
                    return ExecutionReceipt(
                        client_order_id=req.client_order_id,
                        broker_order_id=self._alloc_id("rej"),
                        status="REJECTED",
                        filled_qty=0.0,
                        avg_fill_price=0.0,
                        commission=0.0,
                        retcode=1,
                        message="Insufficient L2 orderbook liquidity",
                        raw={"unfilledQty": match.unfilled_qty, "liquidity": "TAKER"},
                    )
                fill_price = match.vwap_price
                self._validate_brackets(
                    req.side, fill_price, req.stop_loss, req.take_profit, spec
                )
                pos, commission = self._open_position_from_fill(
                    symbol=req.symbol,
                    side=req.side,
                    quantity=match.filled_qty,
                    fill_price=fill_price,
                    stop_loss=req.stop_loss,
                    take_profit=req.take_profit,
                    spec=spec,
                    norm_quote=norm_quote,
                    liquidity="TAKER",
                )
                _, comm_only, tax = self._compute_commission_breakdown(
                    match.filled_qty, fill_price, spec, side=req.side, liquidity="TAKER"
                )
                return ExecutionReceipt(
                    client_order_id=req.client_order_id,
                    broker_order_id=pos.position_id,
                    status="PARTIAL" if match.is_partial else "FILLED",
                    filled_qty=match.filled_qty,
                    avg_fill_price=fill_price,
                    commission=commission,
                    retcode=0,
                    message="Paper L2 MARKET order filled",
                    raw={
                        "positionId": pos.position_id,
                        "margin": pos.margin,
                        "liquidity": "TAKER",
                        "unfilledQty": match.unfilled_qty,
                        "commission": comm_only,
                        "tax": tax,
                        "slices": [
                            {"price": s.price, "quantity": s.quantity} for s in match.slices
                        ],
                    },
                )

            slip = self._compute_slippage(base, spec)
            fill_price = base + slip if req.side == "BUY" else max(1e-12, base - slip)
            self._validate_brackets(
                req.side, fill_price, req.stop_loss, req.take_profit, spec
            )
            pos, commission = self._open_position_from_fill(
                symbol=req.symbol,
                side=req.side,
                quantity=req.quantity,
                fill_price=fill_price,
                stop_loss=req.stop_loss,
                take_profit=req.take_profit,
                spec=spec,
                norm_quote=norm_quote,
                liquidity="TAKER",
            )
            raw_payload: dict[str, Any] = {
                "positionId": pos.position_id,
                "margin": pos.margin,
            }
            if self.config.fee_schedule is not None:
                _, comm_only, tax = self._compute_commission_breakdown(
                    pos.quantity, fill_price, spec, side=req.side, liquidity="TAKER"
                )
                raw_payload["liquidity"] = "TAKER"
                raw_payload["commission"] = comm_only
                raw_payload["tax"] = tax
            return ExecutionReceipt(
                client_order_id=req.client_order_id,
                broker_order_id=pos.position_id,
                status="FILLED",
                filled_qty=pos.quantity,
                avg_fill_price=fill_price,
                commission=commission,
                retcode=0,
                message="Paper MARKET order filled",
                raw=raw_payload,
            )

        # Pending LIMIT or STOP order
        if req.price is None or not math.isfinite(req.price) or req.price <= 0.0:
            raise CanonicalBrokerError(
                f"{req.order_type} order requires a valid positive price.",
                code="INVALID_PRICE",
                status_code=422,
            )
        target_price = float(req.price)
        self._validate_brackets(
            req.side, target_price, req.stop_loss, req.take_profit, spec
        )

        # Pre-check margin against current free margin
        est_margin = self._required_margin(req.quantity, target_price, spec.contract_size)
        if est_margin > self._free_margin() + 1e-9:
            raise InsufficientMarginError(
                f"Insufficient margin for pending {req.order_type} order: "
                f"required={est_margin:.2f}, free={self._free_margin():.2f}."
            )

        # Opt-in immediate crossing LIMIT order against L2 book (TAKER) when not in-flight
        if (
            req.order_type == "LIMIT"
            and activate_ts_ns is None
            and self.config.orderbook_sim is not None
            and self.config.orderbook_sim.get_book(req.symbol) is not None
        ):
            match = self.config.orderbook_sim.match_limit_order(
                req.symbol,
                req.side,
                req.quantity,
                target_price,
                is_resting=False,
                fee_schedule=self.config.fee_schedule,
                contract_size=spec.contract_size,
            )
            if match.filled_qty > 1e-12 and match.vwap_price is not None:
                pos, commission = self._open_position_from_fill(
                    symbol=req.symbol,
                    side=req.side,
                    quantity=match.filled_qty,
                    fill_price=match.vwap_price,
                    stop_loss=req.stop_loss,
                    take_profit=req.take_profit,
                    spec=spec,
                    norm_quote=norm_quote,
                    liquidity="TAKER",
                )
                _, comm_only, tax = self._compute_commission_breakdown(
                    match.filled_qty,
                    match.vwap_price,
                    spec,
                    side=req.side,
                    liquidity="TAKER",
                )
                if match.is_complete:
                    return ExecutionReceipt(
                        client_order_id=req.client_order_id,
                        broker_order_id=pos.position_id,
                        status="FILLED",
                        filled_qty=match.filled_qty,
                        avg_fill_price=match.vwap_price,
                        commission=commission,
                        retcode=0,
                        message="Paper crossing LIMIT order filled as TAKER",
                        raw={
                            "positionId": pos.position_id,
                            "margin": pos.margin,
                            "liquidity": "TAKER",
                            "commission": comm_only,
                            "tax": tax,
                        },
                    )
                # Partial taker fill; rest remaining quantity on book as MAKER
                now = _now_ms()
                order_id = self._alloc_id("ord")
                self._orders[order_id] = _PendingOrder(
                    order_id=order_id,
                    client_order_id=req.client_order_id,
                    symbol=req.symbol,
                    side=req.side,
                    order_type=req.order_type,
                    quantity=float(req.quantity),
                    price=target_price,
                    stop_loss=req.stop_loss,
                    take_profit=req.take_profit,
                    spec=spec,
                    created_at_ms=now,
                    updated_at_ms=now,
                    filled_quantity=match.filled_qty,
                    position_id=pos.position_id,
                )
                return ExecutionReceipt(
                    client_order_id=req.client_order_id,
                    broker_order_id=order_id,
                    status="PARTIAL",
                    filled_qty=match.filled_qty,
                    avg_fill_price=match.vwap_price,
                    commission=commission,
                    retcode=0,
                    message="Paper crossing LIMIT order partially filled as TAKER",
                    raw={
                        "orderId": order_id,
                        "positionId": pos.position_id,
                        "liquidity": "TAKER",
                        "remainingQty": match.unfilled_qty,
                        "commission": comm_only,
                        "tax": tax,
                    },
                )

        now = _now_ms()
        order_id = self._alloc_id("ord")
        order = _PendingOrder(
            order_id=order_id,
            client_order_id=req.client_order_id,
            symbol=req.symbol,
            side=req.side,
            order_type=req.order_type,
            quantity=float(req.quantity),
            price=target_price,
            stop_loss=req.stop_loss,
            take_profit=req.take_profit,
            spec=spec,
            created_at_ms=now,
            updated_at_ms=now,
            activate_ts_ns=activate_ts_ns,
        )
        self._orders[order_id] = order
        pending_raw: dict[str, Any] = {"orderId": order_id}
        if activate_ts_ns is not None:
            pending_raw["submitTsNs"] = submit_ts_ns
            pending_raw["effectiveTsNs"] = activate_ts_ns
            pending_raw["inFlight"] = True
        return ExecutionReceipt(
            client_order_id=req.client_order_id,
            broker_order_id=order_id,
            status="PENDING",
            filled_qty=0.0,
            avg_fill_price=target_price,
            commission=0.0,
            retcode=0,
            message=f"Paper {req.order_type} order placed",
            raw=pending_raw,
        )

    def _apply_modify_order(
        self,
        order_id: str,
        mod: OrderModifyRequest,
        quote: Any = None,
        spec: SymbolSpec | None = None,
    ) -> ExecutionReceipt:
        if order_id in self._positions:
            pos = self._positions[order_id]
            eff_spec = spec or self._specs.get(pos.symbol) or SymbolSpec(
                symbol=pos.symbol,
                min_qty=0.01,
                qty_step=0.01,
                max_qty=1000000.0,
                tick_size=pos.tick_size,
                contract_size=pos.contract_size,
            )
            new_sl = mod.stop_loss if mod.has_field("stop_loss") else pos.stop_loss
            new_tp = mod.take_profit if mod.has_field("take_profit") else pos.take_profit
            ref_price = pos.current_price
            if quote is not None:
                nq = _normalize_quote(quote, self.config.default_spread_bps)
                ref_price = float(nq["bid"] if pos.side == "LONG" else nq["ask"])
            self._validate_brackets(pos.side, ref_price, new_sl, new_tp, eff_spec)
            pos.stop_loss = new_sl
            pos.take_profit = new_tp
            return ExecutionReceipt(
                client_order_id=f"mod-{order_id}",
                broker_order_id=order_id,
                status="OPEN",
                filled_qty=0.0,
                avg_fill_price=pos.entry_price,
                commission=0.0,
                retcode=0,
                message="Paper position modified",
            )

        if order_id in self._orders:
            order = self._orders[order_id]
            eff_spec = spec or order.spec
            new_price = (
                float(mod.price)
                if (mod.has_field("price") and mod.price is not None)
                else order.price
            )
            if not math.isfinite(new_price) or new_price <= 0.0:
                raise CanonicalBrokerError(
                    f"Invalid modified price: {new_price}",
                    code="INVALID_PRICE",
                    status_code=422,
                )
            new_sl = mod.stop_loss if mod.has_field("stop_loss") else order.stop_loss
            new_tp = mod.take_profit if mod.has_field("take_profit") else order.take_profit
            self._validate_brackets(order.side, new_price, new_sl, new_tp, eff_spec)
            order.price = new_price
            order.stop_loss = new_sl
            order.take_profit = new_tp
            order.updated_at_ms = _now_ms()
            return ExecutionReceipt(
                client_order_id=order.client_order_id or f"mod-{order_id}",
                broker_order_id=order_id,
                status="PENDING",
                filled_qty=0.0,
                avg_fill_price=order.price,
                commission=0.0,
                retcode=0,
                message="Paper pending order modified",
            )

        raise OrderNotFoundError(f"Paper order or position '{order_id}' not found.")

    def modify_order(
        self,
        order_id: str,
        mod: OrderModifyRequest,
        quote: Any = None,
        spec: SymbolSpec | None = None,
        *,
        ts_ns: int | None = None,
    ) -> ExecutionReceipt:
        """Modify an open position's SL/TP or a pending order's price/SL/TP."""

        if self.config.latency_model is not None and (
            self.config.latency_model.modify_latency_ms > 0.0
            or self.config.latency_model.jitter_ms > 0.0
        ):
            submit_ts_ns = self._extract_ts_ns(ts_ns, quote)
            if submit_ts_ns is not None:
                if order_id not in self._positions and order_id not in self._orders:
                    raise OrderNotFoundError(
                        f"Paper order or position '{order_id}' not found."
                    )
                in_flight = self.config.latency_model.schedule(
                    order_id,
                    "modify",
                    submit_ts_ns,
                    payload={"mod": mod, "quote": quote, "spec": spec},
                )
                if in_flight.effective_ts_ns > submit_ts_ns:
                    return ExecutionReceipt(
                        client_order_id=f"mod-{order_id}",
                        broker_order_id=order_id,
                        status="PENDING",
                        filled_qty=0.0,
                        avg_fill_price=0.0,
                        commission=0.0,
                        retcode=0,
                        message="Paper order modify in-flight",
                        raw={
                            "orderId": order_id,
                            "submitTsNs": submit_ts_ns,
                            "effectiveTsNs": in_flight.effective_ts_ns,
                            "inFlight": True,
                        },
                    )
                self.config.latency_model.pop_ready(submit_ts_ns)

        return self._apply_modify_order(order_id, mod, quote=quote, spec=spec)

    def cancel_order(
        self, order_id: str, *, ts_ns: int | None = None
    ) -> ExecutionReceipt:
        """Cancel an open pending order."""

        if self.config.latency_model is not None and (
            self.config.latency_model.cancel_latency_ms > 0.0
            or self.config.latency_model.jitter_ms > 0.0
        ):
            submit_ts_ns = self._extract_ts_ns(ts_ns, None)
            if submit_ts_ns is not None:
                order = self._orders.get(order_id)
                if order is None:
                    raise OrderNotFoundError(f"Paper pending order '{order_id}' not found.")
                in_flight = self.config.latency_model.schedule(
                    order_id, "cancel", submit_ts_ns
                )
                if in_flight.effective_ts_ns > submit_ts_ns:
                    return ExecutionReceipt(
                        client_order_id=order.client_order_id or f"can-{order_id}",
                        broker_order_id=order_id,
                        status="PENDING",
                        filled_qty=0.0,
                        avg_fill_price=0.0,
                        commission=0.0,
                        retcode=0,
                        message="Paper order cancel in-flight",
                        raw={
                            "orderId": order_id,
                            "submitTsNs": submit_ts_ns,
                            "effectiveTsNs": in_flight.effective_ts_ns,
                            "inFlight": True,
                        },
                    )
                self.config.latency_model.pop_ready(submit_ts_ns)

        order = self._orders.pop(order_id, None)
        if order is None:
            raise OrderNotFoundError(f"Paper pending order '{order_id}' not found.")
        return ExecutionReceipt(
            client_order_id=order.client_order_id or f"can-{order_id}",
            broker_order_id=order_id,
            status="CANCELLED",
            filled_qty=0.0,
            avg_fill_price=0.0,
            commission=0.0,
            retcode=0,
            message="Paper pending order cancelled",
        )

    def _execute_close(
        self,
        pos: _OpenPosition,
        close_qty: float,
        exit_price: float,
        spec: SymbolSpec,
        *,
        exit_reason: str = "MANUAL",
    ) -> tuple[ExecutionReceipt, dict[str, Any]]:
        ratio = close_qty / pos.quantity if pos.quantity > 0 else 1.0
        direction = 1.0 if pos.side == "LONG" else -1.0
        gross_pnl = (
            (exit_price - pos.entry_price)
            * direction
            * close_qty
            * pos.contract_size
        )
        close_side: OrderSide = "SELL" if pos.side == "LONG" else "BUY"
        close_liquidity: LiquiditySide = "MAKER" if exit_reason == "TAKE_PROFIT" else "TAKER"
        close_commission, _, close_tax = self._compute_commission_breakdown(
            close_qty, exit_price, spec, side=close_side, liquidity=close_liquidity
        )
        allocated_open_comm = pos.open_commission * ratio
        allocated_swap = pos.swap * ratio
        total_commission = allocated_open_comm + close_commission
        # Open commission and swap were already applied to self._balance when incurred.
        self._balance += gross_pnl - close_commission
        net_pnl = gross_pnl - total_commission + allocated_swap

        trade_record: dict[str, Any] = {
            "positionId": pos.position_id,
            "symbol": pos.symbol,
            "side": pos.side,
            "quantity": close_qty,
            "entryPrice": pos.entry_price,
            "exitPrice": exit_price,
            "grossPnl": gross_pnl,
            "commission": total_commission,
            "swap": allocated_swap,
            "netPnl": net_pnl,
            "pnl": net_pnl,
            "mfe": pos.mfe * ratio,
            "mae": pos.mae * ratio,
            "exitReason": exit_reason,
            "openedAtMs": pos.opened_at_ms,
            "closedAtMs": _now_ms(),
        }
        if self.config.fee_schedule is not None or self.config.orderbook_sim is not None:
            trade_record["tax"] = close_tax
            trade_record["liquidity"] = close_liquidity
        self._closed_trades.append(trade_record)

        remaining = pos.quantity - close_qty
        is_partial = remaining > 1e-9
        if is_partial:
            pos.quantity = remaining
            pos.margin = pos.margin * (1.0 - ratio)
            pos.open_commission = pos.open_commission * (1.0 - ratio)
            pos.swap = pos.swap * (1.0 - ratio)
            pos.mfe = pos.mfe * (1.0 - ratio)
            pos.mae = pos.mae * (1.0 - ratio)
            if pos.symbol in self._last_quotes:
                self._update_position_mark(pos, self._last_quotes[pos.symbol])
        else:
            self._positions.pop(pos.position_id, None)

        receipt = ExecutionReceipt(
            client_order_id=f"cls-{pos.position_id}",
            broker_order_id=pos.position_id,
            status="PARTIAL" if is_partial else "FILLED",
            filled_qty=close_qty,
            avg_fill_price=exit_price,
            commission=close_commission,
            retcode=0,
            message=f"Paper position closed ({exit_reason})",
            raw=trade_record,
        )
        return receipt, trade_record

    def close_position(
        self,
        position_id: str,
        quantity: float | None,
        quote: Any,
        spec: SymbolSpec,
    ) -> ExecutionReceipt:
        """Close all or part of an open position, rejecting dust remainders (< min_qty)."""

        pos = self._positions.get(position_id)
        if pos is None:
            raise OrderNotFoundError(f"Paper position '{position_id}' not found.")

        self._specs[pos.symbol] = spec
        norm_quote = _normalize_quote(quote, self.config.default_spread_bps)
        self._last_quotes[pos.symbol] = norm_quote

        close_qty = pos.quantity if quantity is None else float(quantity)
        if not math.isfinite(close_qty) or close_qty <= 0.0:
            raise InvalidQuantityError(f"Close quantity must be positive, got {close_qty}.")
        if close_qty > pos.quantity + 1e-9:
            raise InvalidQuantityError(
                f"Close quantity {close_qty} exceeds open position quantity {pos.quantity}."
            )
        if close_qty > pos.quantity:
            close_qty = pos.quantity

        remaining = pos.quantity - close_qty
        is_full_close = remaining <= 1e-9
        if not is_full_close:
            if close_qty < spec.min_qty - 1e-12:
                raise InvalidQuantityError(
                    f"Partial close quantity {close_qty} is below min_qty {spec.min_qty}."
                )
            if not _is_step_aligned(close_qty, spec.qty_step):
                raise InvalidQuantityError(
                    f"Partial close quantity {close_qty} is not aligned to qty_step {spec.qty_step}."
                )
            # Dust guard: reject partial close if 0 < remaining < spec.min_qty
            if remaining < spec.min_qty - 1e-12:
                raise InvalidQuantityError(
                    f"Partial close leaves dust quantity {remaining:.8g} below min_qty {spec.min_qty} for {spec.symbol}.",
                    extra={"remaining": remaining, "minQty": spec.min_qty},
                )

        # Adverse exit price: LONG exits at bid - slip, SHORT exits at ask + slip
        base = float(norm_quote["bid"] if pos.side == "LONG" else norm_quote["ask"])
        slip = self._compute_slippage(base, spec)
        exit_price = max(1e-12, base - slip) if pos.side == "LONG" else base + slip
        receipt, _ = self._execute_close(
            pos, close_qty, exit_price, spec, exit_reason="MANUAL"
        )
        return receipt

    def mark_to_market(
        self,
        quotes: dict[str, Any],
        specs: dict[str, SymbolSpec] | None = None,
        *,
        ts_ns: int | None = None,
    ) -> dict[str, Any]:
        """Mark positions to market, trigger LIMIT/STOP orders, SL/TP, and margin stop-out."""

        if specs:
            self._specs.update(specs)

        norm_quotes: dict[str, dict[str, float | None]] = {}
        for symbol, raw_q in quotes.items():
            self._sync_orderbook(raw_q)
            nq = _normalize_quote(raw_q, self.config.default_spread_bps)
            norm_quotes[symbol] = nq
            self._last_quotes[symbol] = nq

        now_ts_ns = self._extract_ts_ns(ts_ns, quotes)

        # 0. Apply any ready in-flight modify/cancel actions before evaluating fills
        if self.config.latency_model is not None and now_ts_ns is not None:
            for act in self.config.latency_model.pop_ready(now_ts_ns):
                if act.action == "cancel":
                    self._orders.pop(act.order_id, None)
                elif act.action == "modify" and isinstance(act.payload, dict):
                    try:
                        self._apply_modify_order(
                            act.order_id,
                            act.payload["mod"],
                            quote=act.payload.get("quote"),
                            spec=act.payload.get("spec"),
                        )
                    except (OrderNotFoundError, CanonicalBrokerError):
                        continue

        filled_orders: list[dict[str, Any]] = []
        rejected_orders: list[dict[str, Any]] = []
        closed_positions: list[dict[str, Any]] = []
        stopped_out: list[dict[str, Any]] = []

        # 1. Trigger pending LIMIT / STOP (and activated in-flight MARKET) orders
        for order_id in list(self._orders.keys()):
            order = self._orders.get(order_id)
            if order is None or order.symbol not in norm_quotes:
                continue

            # Enforce LatencyModel: in-flight orders cannot activate or fill before activate_ts_ns
            if order.activate_ts_ns is not None:
                if now_ts_ns is None or now_ts_ns < order.activate_ts_ns:
                    continue
                order.activate_ts_ns = None

            nq = norm_quotes[order.symbol]
            bid = float(nq["bid"])
            ask = float(nq["ask"])
            low = nq["low"]
            high = nq["high"]
            spec = (specs or {}).get(order.symbol) or self._specs.get(order.symbol) or order.spec

            # Activated in-flight MARKET order
            if order.order_type == "MARKET":
                self._orders.pop(order_id, None)
                if (
                    self.config.orderbook_sim is not None
                    and self.config.orderbook_sim.get_book(order.symbol) is not None
                ):
                    match = self.config.orderbook_sim.match_market_order(
                        order.symbol,
                        order.side,
                        order.remaining_quantity,
                        fee_schedule=self.config.fee_schedule,
                        contract_size=spec.contract_size,
                    )
                    if match.filled_qty <= 1e-12 or match.vwap_price is None:
                        continue
                    fill_price = match.vwap_price
                    fill_qty = match.filled_qty
                else:
                    base = ask if order.side == "BUY" else bid
                    slip = self._compute_slippage(base, spec)
                    fill_price = base + slip if order.side == "BUY" else max(1e-12, base - slip)
                    fill_qty = order.remaining_quantity
                try:
                    pos, commission = self._open_position_from_fill(
                        symbol=order.symbol,
                        side=order.side,
                        quantity=fill_qty,
                        fill_price=fill_price,
                        stop_loss=order.stop_loss,
                        take_profit=order.take_profit,
                        spec=spec,
                        norm_quote=nq,
                        liquidity="TAKER",
                    )
                    _, comm_only, tax = self._compute_commission_breakdown(
                        fill_qty, fill_price, spec, side=order.side, liquidity="TAKER"
                    )
                    filled_orders.append(
                        {
                            "orderId": order_id,
                            "positionId": pos.position_id,
                            "symbol": order.symbol,
                            "side": order.side,
                            "fillPrice": fill_price,
                            "filledQty": fill_qty,
                            "remainingQty": max(0.0, order.remaining_quantity - fill_qty),
                            "isPartial": fill_qty + 1e-12 < order.remaining_quantity,
                            "liquidity": "TAKER",
                            "commission": commission,
                            "tax": tax,
                        }
                    )
                except InsufficientMarginError as exc:
                    rejected_orders.append(
                        {
                            "orderId": order_id,
                            "clientOrderId": order.client_order_id,
                            "symbol": order.symbol,
                            "side": order.side,
                            "orderType": order.order_type,
                            "quantity": order.remaining_quantity,
                            "price": fill_price,
                            "code": getattr(exc, "code", "INSUFFICIENT_MARGIN"),
                            "errorType": type(exc).__name__,
                            "reason": str(exc),
                        }
                    )
                    continue
                continue

            # Opt-in OrderBookL2Simulator partial-fill & maker path for resting LIMIT orders
            if order.order_type == "LIMIT" and self.config.orderbook_sim is not None:
                raw_q = quotes.get(order.symbol)
                traded_vol = self._extract_volume(raw_q)
                if traded_vol is not None or self.config.orderbook_sim.get_book(order.symbol) is None:
                    if order.side == "BUY":
                        trade_px = min(ask, low) if low is not None else ask
                    else:
                        trade_px = max(bid, high) if high is not None else bid
                    match = self.config.orderbook_sim.match_limit_order(
                        order.symbol,
                        order.side,
                        order.remaining_quantity,
                        order.price,
                        is_resting=True,
                        traded_volume=traded_vol,
                        trade_price=trade_px,
                        fee_schedule=self.config.fee_schedule,
                        contract_size=spec.contract_size,
                        ts_ns=now_ts_ns,
                    )
                else:
                    match = self.config.orderbook_sim.match_limit_order(
                        order.symbol,
                        order.side,
                        order.remaining_quantity,
                        order.price,
                        is_resting=True,
                        fee_schedule=self.config.fee_schedule,
                        contract_size=spec.contract_size,
                        ts_ns=now_ts_ns,
                    )

                if match.filled_qty <= 1e-12 or match.vwap_price is None:
                    continue

                try:
                    pos, commission = self._open_position_from_fill(
                        symbol=order.symbol,
                        side=order.side,
                        quantity=match.filled_qty,
                        fill_price=match.vwap_price,
                        stop_loss=order.stop_loss,
                        take_profit=order.take_profit,
                        spec=spec,
                        norm_quote=nq,
                        liquidity="MAKER",
                        existing_position_id=order.position_id,
                    )
                except InsufficientMarginError as exc:
                    self._orders.pop(order_id, None)
                    rejected_orders.append(
                        {
                            "orderId": order_id,
                            "clientOrderId": order.client_order_id,
                            "symbol": order.symbol,
                            "side": order.side,
                            "orderType": order.order_type,
                            "quantity": order.remaining_quantity,
                            "price": match.vwap_price,
                            "code": getattr(exc, "code", "INSUFFICIENT_MARGIN"),
                            "errorType": type(exc).__name__,
                            "reason": str(exc),
                        }
                    )
                    continue

                order.position_id = pos.position_id
                order.filled_quantity += match.filled_qty
                order.updated_at_ms = _now_ms()
                rem_after = order.remaining_quantity
                is_partial = rem_after > 1e-12
                if not is_partial:
                    self._orders.pop(order_id, None)

                _, _, tax = self._compute_commission_breakdown(
                    match.filled_qty,
                    match.vwap_price,
                    spec,
                    side=order.side,
                    liquidity="MAKER",
                )
                filled_orders.append(
                    {
                        "orderId": order_id,
                        "positionId": pos.position_id,
                        "symbol": order.symbol,
                        "side": order.side,
                        "fillPrice": match.vwap_price,
                        "filledQty": match.filled_qty,
                        "remainingQty": 0.0 if not is_partial else rem_after,
                        "isPartial": is_partial,
                        "liquidity": "MAKER",
                        "commission": commission,
                        "tax": tax,
                    }
                )
                continue

            triggered = False
            if order.order_type == "LIMIT":
                if order.side == "BUY":
                    triggered = ask <= order.price or (low is not None and low <= order.price)
                else:
                    triggered = bid >= order.price or (high is not None and high >= order.price)
            elif order.order_type == "STOP":
                if order.side == "BUY":
                    triggered = ask >= order.price or (high is not None and high >= order.price)
                else:
                    triggered = bid <= order.price or (low is not None and low <= order.price)

            if not triggered:
                continue

            self._orders.pop(order_id, None)
            slip = self._compute_slippage(order.price, spec)
            liquidity: LiquiditySide = "MAKER" if order.order_type == "LIMIT" else "TAKER"
            if order.order_type == "LIMIT":
                # Limit fills at limit price (or better if market gapped favorably)
                fill_price = (
                    min(order.price, ask) if order.side == "BUY" else max(order.price, bid)
                )
            else:
                # Stop triggers into market with adverse slippage
                base = max(order.price, ask) if order.side == "BUY" else min(order.price, bid)
                fill_price = base + slip if order.side == "BUY" else max(1e-12, base - slip)

            try:
                pos, commission = self._open_position_from_fill(
                    symbol=order.symbol,
                    side=order.side,
                    quantity=order.quantity,
                    fill_price=fill_price,
                    stop_loss=order.stop_loss,
                    take_profit=order.take_profit,
                    spec=spec,
                    norm_quote=nq,
                    liquidity=liquidity,
                )
                fill_event: dict[str, Any] = {
                    "orderId": order_id,
                    "positionId": pos.position_id,
                    "symbol": order.symbol,
                    "side": order.side,
                    "fillPrice": fill_price,
                    "commission": commission,
                }
                if self.config.fee_schedule is not None:
                    _, _, tax = self._compute_commission_breakdown(
                        order.quantity, fill_price, spec, side=order.side, liquidity=liquidity
                    )
                    fill_event["liquidity"] = liquidity
                    fill_event["tax"] = tax
                filled_orders.append(fill_event)
            except InsufficientMarginError as exc:
                # Pending order could not fill due to margin; cancel and record rejection.
                rejected_orders.append(
                    {
                        "orderId": order_id,
                        "clientOrderId": order.client_order_id,
                        "symbol": order.symbol,
                        "side": order.side,
                        "orderType": order.order_type,
                        "quantity": order.quantity,
                        "price": fill_price,
                        "code": getattr(exc, "code", "INSUFFICIENT_MARGIN"),
                        "errorType": type(exc).__name__,
                        "reason": str(exc),
                    }
                )
                continue

        # 2. Mark all open positions & check SL/TP
        for pos_id in list(self._positions.keys()):
            pos = self._positions.get(pos_id)
            if pos is None or pos.symbol not in norm_quotes:
                continue
            nq = norm_quotes[pos.symbol]
            self._update_position_mark(pos, nq)

            bid = float(nq["bid"])
            ask = float(nq["ask"])
            low = nq["low"]
            high = nq["high"]
            spec = (specs or {}).get(pos.symbol) or self._specs.get(pos.symbol) or SymbolSpec(
                symbol=pos.symbol,
                min_qty=0.01,
                qty_step=0.01,
                max_qty=1000000.0,
                tick_size=pos.tick_size,
                contract_size=pos.contract_size,
            )

            hit_reason: str | None = None
            raw_exit: float | None = None
            if pos.side == "LONG":
                if pos.stop_loss is not None and (
                    bid <= pos.stop_loss or (low is not None and low <= pos.stop_loss)
                ):
                    hit_reason = "STOP_LOSS"
                    raw_exit = min(bid, pos.stop_loss)
                elif pos.take_profit is not None and (
                    bid >= pos.take_profit or (high is not None and high >= pos.take_profit)
                ):
                    hit_reason = "TAKE_PROFIT"
                    raw_exit = max(bid, pos.take_profit)
            else:
                if pos.stop_loss is not None and (
                    ask >= pos.stop_loss or (high is not None and high >= pos.stop_loss)
                ):
                    hit_reason = "STOP_LOSS"
                    raw_exit = max(ask, pos.stop_loss)
                elif pos.take_profit is not None and (
                    ask <= pos.take_profit or (low is not None and low <= pos.take_profit)
                ):
                    hit_reason = "TAKE_PROFIT"
                    raw_exit = min(ask, pos.take_profit)

            if hit_reason is not None and raw_exit is not None:
                slip = self._compute_slippage(raw_exit, spec) if hit_reason == "STOP_LOSS" else 0.0
                exit_price = (
                    max(1e-12, raw_exit - slip)
                    if pos.side == "LONG"
                    else raw_exit + slip
                )
                _, trade = self._execute_close(
                    pos, pos.quantity, exit_price, spec, exit_reason=hit_reason
                )
                closed_positions.append(trade)

        # 3. Margin Stop-Out check: liquidate worst-PnL positions until margin_level >= threshold
        while self._positions:
            ml = self._margin_level_pct()
            if ml is None or ml >= self.config.stop_out_margin_level_pct:
                break
            worst_pos = min(
                self._positions.values(), key=lambda p: p.unrealized_pnl
            )
            nq = norm_quotes.get(worst_pos.symbol) or self._last_quotes.get(worst_pos.symbol)
            if nq is not None:
                base = float(nq["bid"] if worst_pos.side == "LONG" else nq["ask"])
            else:
                base = worst_pos.current_price
            spec = (
                (specs or {}).get(worst_pos.symbol)
                or self._specs.get(worst_pos.symbol)
                or SymbolSpec(
                    symbol=worst_pos.symbol,
                    min_qty=0.01,
                    qty_step=0.01,
                    max_qty=1000000.0,
                    tick_size=worst_pos.tick_size,
                    contract_size=worst_pos.contract_size,
                )
            )
            slip = self._compute_slippage(base, spec)
            exit_price = (
                max(1e-12, base - slip) if worst_pos.side == "LONG" else base + slip
            )
            _, trade = self._execute_close(
                worst_pos, worst_pos.quantity, exit_price, spec, exit_reason="STOP_OUT"
            )
            stopped_out.append(trade)

        return {
            "filledOrders": filled_orders,
            "rejectedOrders": rejected_orders,
            "closedPositions": closed_positions,
            "stoppedOutPositions": stopped_out,
            "snapshot": self.snapshot(),
        }

    def apply_funding(
        self,
        symbol: str,
        mark_price: float,
        funding_rate: float | None = None,
    ) -> float:
        """Apply periodic crypto perpetual funding to open positions on ``symbol``.

        Positive ``funding_rate`` means LONG pays SHORT; negative means SHORT pays LONG.
        Returns the total net cash flow applied to account balance.
        """

        rate = self.config.funding_rate_8h if funding_rate is None else float(funding_rate)
        if not math.isfinite(mark_price) or mark_price <= 0.0 or not math.isfinite(rate) or rate == 0.0:
            return 0.0

        total_cash_flow = 0.0
        for pos in self._positions.values():
            if pos.symbol != symbol:
                continue
            notional = pos.quantity * float(mark_price) * pos.contract_size
            # Positive rate: LONG pays (-), SHORT receives (+)
            payment = -notional * rate if pos.side == "LONG" else notional * rate
            pos.swap += payment
            self._balance += payment
            total_cash_flow += payment
        return total_cash_flow

    def snapshot(self) -> AccountSnapshot:
        """Return canonical AccountSnapshot of the current simulated account."""

        used_margin = self._used_margin()
        unrealized = self._unrealized_pnl()
        equity = self._balance + unrealized
        free_margin = equity - used_margin
        return AccountSnapshot(
            provider_id=self.config.provider_id,
            account_id=self.config.account_id,
            trade_mode="PAPER",
            currency=self.config.currency,
            balance=self._balance,
            equity=equity,
            margin=used_margin,
            free_margin=free_margin,
            unrealized_pnl=unrealized,
            leverage=int(round(self.config.leverage)),
            trading_allowed=True,
            as_of_ms=_now_ms(),
        )

    def positions(self) -> list[CanonicalPosition]:
        """Return all currently open canonical positions."""

        return [
            CanonicalPosition(
                position_id=pos.position_id,
                symbol=pos.symbol,
                side=pos.side,
                quantity=pos.quantity,
                entry_price=pos.entry_price,
                current_price=pos.current_price,
                stop_loss=pos.stop_loss,
                take_profit=pos.take_profit,
                unrealized_pnl=pos.unrealized_pnl,
                commission=pos.open_commission,
                swap=pos.swap,
                opened_at_ms=pos.opened_at_ms,
            )
            for pos in self._positions.values()
        ]

    def open_orders(self) -> list[CanonicalOrder]:
        """Return all currently open pending canonical orders."""

        return [
            CanonicalOrder(
                order_id=o.order_id,
                client_order_id=o.client_order_id,
                symbol=o.symbol,
                side=o.side,
                order_type=o.order_type,
                quantity=o.quantity,
                filled_quantity=o.filled_quantity,
                price=o.price,
                stop_loss=o.stop_loss,
                take_profit=o.take_profit,
                status="PARTIAL" if o.filled_quantity > 1e-12 else "PENDING",
                created_at_ms=o.created_at_ms,
                updated_at_ms=o.updated_at_ms,
            )
            for o in self._orders.values()
        ]

    def closed_trades(self) -> list[dict[str, Any]]:
        """Return copies of all closed trade records."""

        return [dict(t) for t in self._closed_trades]
