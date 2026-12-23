"""L2 Orderbook Depth & Maker/Taker Matching Engine Simulator."""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Literal

from zonetrading_sdk.models import OrderSide

LiquiditySide = Literal["MAKER", "TAKER"]
_QTY_EPS = 1e-12


@dataclass(frozen=True)
class FeeBreakdown:
    """Detailed commission and tax breakdown for a simulated fill."""

    notional: float
    commission: float
    tax: float
    total: float
    liquidity: LiquiditySide


@dataclass(frozen=True)
class FeeSchedule:
    """Maker/taker fee schedule with optional sell-side transaction tax.

    Rates are expressed in basis points (1 bps = 0.01% = 0.0001).
    ``maker_fee_bps`` may be negative to represent maker rebates.
    ``sell_tax_bps`` applies exclusively to ``SELL`` executions (e.g. 10.0 bps
    = 0.1% securities transfer tax for VN-Stock sells).
    """

    maker_fee_bps: float = 0.0
    taker_fee_bps: float = 0.0
    sell_tax_bps: float = 0.0

    def __post_init__(self) -> None:
        for name, val in (
            ("maker_fee_bps", self.maker_fee_bps),
            ("taker_fee_bps", self.taker_fee_bps),
            ("sell_tax_bps", self.sell_tax_bps),
        ):
            if not math.isfinite(val):
                raise ValueError(f"{name} must be finite, got {val!r}.")
        if self.sell_tax_bps < 0.0:
            raise ValueError(f"sell_tax_bps must be non-negative, got {self.sell_tax_bps!r}.")

    @classmethod
    def vn_stock(
        cls,
        *,
        maker_fee_bps: float = 15.0,
        taker_fee_bps: float = 15.0,
        sell_tax_bps: float = 10.0,
    ) -> FeeSchedule:
        """Preset fee schedule for Vietnamese equities (default 0.15% brokerage + 0.1% sell tax)."""
        return cls(
            maker_fee_bps=maker_fee_bps,
            taker_fee_bps=taker_fee_bps,
            sell_tax_bps=sell_tax_bps,
        )

    def compute_fee_breakdown(
        self,
        *,
        side: OrderSide,
        quantity: float,
        price: float,
        liquidity: LiquiditySide,
        contract_size: float = 1.0,
    ) -> FeeBreakdown:
        """Compute exact commission, sell tax, and total fee for a fill."""
        notional = abs(float(quantity)) * float(price) * float(contract_size)
        fee_bps = self.maker_fee_bps if liquidity == "MAKER" else self.taker_fee_bps
        commission = notional * (fee_bps / 10_000.0)
        tax = notional * (self.sell_tax_bps / 10_000.0) if side == "SELL" else 0.0
        return FeeBreakdown(
            notional=notional,
            commission=commission,
            tax=tax,
            total=commission + tax,
            liquidity=liquidity,
        )

    def compute_fee(
        self,
        *,
        side: OrderSide,
        quantity: float,
        price: float,
        liquidity: LiquiditySide,
        contract_size: float = 1.0,
    ) -> float:
        """Compute total fee (commission + applicable sell tax) for a fill."""
        return self.compute_fee_breakdown(
            side=side,
            quantity=quantity,
            price=price,
            liquidity=liquidity,
            contract_size=contract_size,
        ).total


@dataclass
class OrderBookL2:
    """Level-2 orderbook depth snapshot for a single symbol.

    ``bids`` are normalized in descending price order (best bid first).
    ``asks`` are normalized in ascending price order (best ask first).
    """

    symbol: str
    bids: list[tuple[float, float]] = field(default_factory=list)
    asks: list[tuple[float, float]] = field(default_factory=list)
    ts_ns: int = 0

    def __post_init__(self) -> None:
        self.bids = self._normalize_levels(self.bids, descending=True)
        self.asks = self._normalize_levels(self.asks, descending=False)
        self.ts_ns = int(self.ts_ns)

    @staticmethod
    def _normalize_levels(
        levels: list[tuple[float, float]], *, descending: bool
    ) -> list[tuple[float, float]]:
        aggregated: dict[float, float] = {}
        for raw_price, raw_size in levels:
            price = float(raw_price)
            size = float(raw_size)
            if not math.isfinite(price) or price <= 0.0:
                raise ValueError(f"Orderbook level price must be finite and positive, got {raw_price!r}.")
            if not math.isfinite(size) or size < 0.0:
                raise ValueError(f"Orderbook level size must be finite and non-negative, got {raw_size!r}.")
            if size <= _QTY_EPS:
                continue
            aggregated[price] = aggregated.get(price, 0.0) + size
        return sorted(aggregated.items(), key=lambda kv: kv[0], reverse=descending)

    @property
    def best_bid(self) -> float | None:
        return self.bids[0][0] if self.bids else None

    @property
    def best_ask(self) -> float | None:
        return self.asks[0][0] if self.asks else None

    @property
    def best_bid_size(self) -> float:
        return self.bids[0][1] if self.bids else 0.0

    @property
    def best_ask_size(self) -> float:
        return self.asks[0][1] if self.asks else 0.0

    @property
    def mid_price(self) -> float | None:
        if self.best_bid is not None and self.best_ask is not None:
            return (self.best_bid + self.best_ask) / 2.0
        return self.best_bid if self.best_bid is not None else self.best_ask

    @property
    def spread(self) -> float | None:
        if self.best_bid is not None and self.best_ask is not None:
            return self.best_ask - self.best_bid
        return None

    def total_bid_depth(self) -> float:
        return sum(size for _, size in self.bids)

    def total_ask_depth(self) -> float:
        return sum(size for _, size in self.asks)

    def copy(self) -> OrderBookL2:
        return OrderBookL2(
            symbol=self.symbol,
            bids=list(self.bids),
            asks=list(self.asks),
            ts_ns=self.ts_ns,
        )

    def to_quote(self) -> dict[str, float | int]:
        """Convert top-of-book to a quote dictionary compatible with PaperEngine."""
        bid = self.best_bid
        ask = self.best_ask
        if bid is None and ask is None:
            raise ValueError(f"OrderBookL2 for {self.symbol} has no bid or ask levels.")
        if bid is None:
            bid = ask
        if ask is None:
            ask = bid
        assert bid is not None and ask is not None
        return {
            "bid": bid,
            "ask": ask,
            "mid": (bid + ask) / 2.0,
            "ts_ns": self.ts_ns,
        }


@dataclass(frozen=True)
class FillSlice:
    """Single price-level fill produced while walking an L2 book or matching a tick."""

    price: float
    quantity: float
    liquidity: LiquiditySide


@dataclass(frozen=True)
class MatchResult:
    """Outcome of matching a market or limit order against L2 depth or traded volume."""

    symbol: str
    side: OrderSide
    requested_qty: float
    filled_qty: float
    unfilled_qty: float
    vwap_price: float | None
    liquidity: LiquiditySide
    slices: tuple[FillSlice, ...]
    commission: float = 0.0
    tax: float = 0.0
    total_fee: float = 0.0
    ts_ns: int = 0

    @property
    def is_complete(self) -> bool:
        return self.unfilled_qty <= _QTY_EPS

    @property
    def is_partial(self) -> bool:
        return self.filled_qty > _QTY_EPS and self.unfilled_qty > _QTY_EPS


class OrderBookL2Simulator:
    """Simulates L2 orderbook matching with depth walking, partial fills, and maker/taker fees."""

    def __init__(
        self,
        *,
        fee_schedule: FeeSchedule | None = None,
        consume_liquidity: bool = True,
    ) -> None:
        self.fee_schedule: FeeSchedule | None = fee_schedule
        self.consume_liquidity: bool = bool(consume_liquidity)
        self._books: dict[str, OrderBookL2] = {}

    def update_book(self, book: OrderBookL2) -> None:
        """Store a fresh copy of ``book`` for ``book.symbol``."""
        self._books[book.symbol] = book.copy()

    def get_book(self, symbol: str) -> OrderBookL2 | None:
        """Return the current internal L2 book for ``symbol``, if any."""
        return self._books.get(symbol)

    def _resolve_book(self, symbol: str, book: OrderBookL2 | None) -> OrderBookL2 | None:
        if book is not None:
            return book
        return self._books.get(symbol)

    def _finalize_result(
        self,
        *,
        symbol: str,
        side: OrderSide,
        requested_qty: float,
        slices: list[FillSlice],
        liquidity: LiquiditySide,
        fee_schedule: FeeSchedule | None,
        contract_size: float,
        ts_ns: int,
    ) -> MatchResult:
        filled_qty = sum(s.quantity for s in slices)
        if filled_qty <= _QTY_EPS:
            return MatchResult(
                symbol=symbol,
                side=side,
                requested_qty=requested_qty,
                filled_qty=0.0,
                unfilled_qty=requested_qty,
                vwap_price=None,
                liquidity=liquidity,
                slices=(),
                commission=0.0,
                tax=0.0,
                total_fee=0.0,
                ts_ns=ts_ns,
            )

        notional_sum = sum(s.price * s.quantity for s in slices)
        vwap = notional_sum / filled_qty
        unfilled = max(0.0, requested_qty - filled_qty)
        if unfilled <= _QTY_EPS:
            unfilled = 0.0
            filled_qty = requested_qty

        sched = fee_schedule if fee_schedule is not None else self.fee_schedule
        commission = 0.0
        tax = 0.0
        total_fee = 0.0
        if sched is not None:
            bd = sched.compute_fee_breakdown(
                side=side,
                quantity=filled_qty,
                price=vwap,
                liquidity=liquidity,
                contract_size=contract_size,
            )
            commission = bd.commission
            tax = bd.tax
            total_fee = bd.total

        return MatchResult(
            symbol=symbol,
            side=side,
            requested_qty=requested_qty,
            filled_qty=filled_qty,
            unfilled_qty=unfilled,
            vwap_price=vwap,
            liquidity=liquidity,
            slices=tuple(slices),
            commission=commission,
            tax=tax,
            total_fee=total_fee,
            ts_ns=ts_ns,
        )

    def _walk_levels(
        self,
        levels: list[tuple[float, float]],
        *,
        side: OrderSide,
        quantity: float,
        limit_price: float | None,
        liquidity: LiquiditySide,
        consume: bool,
    ) -> list[FillSlice]:
        remaining = float(quantity)
        slices: list[FillSlice] = []
        new_levels: list[tuple[float, float]] = []

        for lvl_price, lvl_size in levels:
            if remaining <= _QTY_EPS:
                new_levels.append((lvl_price, lvl_size))
                continue

            price_ok = True
            if limit_price is not None:
                if side == "BUY":
                    price_ok = lvl_price <= limit_price + _QTY_EPS
                else:
                    price_ok = lvl_price >= limit_price - _QTY_EPS

            if not price_ok:
                new_levels.append((lvl_price, lvl_size))
                continue

            take = min(remaining, lvl_size)
            if take > _QTY_EPS:
                slices.append(FillSlice(price=lvl_price, quantity=take, liquidity=liquidity))
                remaining -= take
                leftover = lvl_size - take
                if leftover > _QTY_EPS:
                    new_levels.append((lvl_price, leftover))
            else:
                new_levels.append((lvl_price, lvl_size))

        if consume:
            levels[:] = new_levels
        return slices

    def match_market_order(
        self,
        symbol: str,
        side: OrderSide,
        quantity: float,
        *,
        book: OrderBookL2 | None = None,
        fee_schedule: FeeSchedule | None = None,
        contract_size: float = 1.0,
        consume: bool | None = None,
    ) -> MatchResult:
        """Walk L2 depth to fill a MARKET order as TAKER, returning exact VWAP and unfilled qty."""
        qty = float(quantity)
        if not math.isfinite(qty) or qty <= 0.0:
            raise ValueError(f"Order quantity must be finite and positive, got {quantity!r}.")

        target_book = self._resolve_book(symbol, book)
        if target_book is None:
            return MatchResult(
                symbol=symbol,
                side=side,
                requested_qty=qty,
                filled_qty=0.0,
                unfilled_qty=qty,
                vwap_price=None,
                liquidity="TAKER",
                slices=(),
                ts_ns=0,
            )

        # Never mutate a caller-supplied standalone book unless explicitly requested.
        should_consume = (
            self.consume_liquidity if (consume is None and book is None) else bool(consume)
        )
        levels = target_book.asks if side == "BUY" else target_book.bids
        slices = self._walk_levels(
            levels,
            side=side,
            quantity=qty,
            limit_price=None,
            liquidity="TAKER",
            consume=should_consume,
        )
        return self._finalize_result(
            symbol=symbol,
            side=side,
            requested_qty=qty,
            slices=slices,
            liquidity="TAKER",
            fee_schedule=fee_schedule,
            contract_size=contract_size,
            ts_ns=target_book.ts_ns,
        )

    def match_limit_order(
        self,
        symbol: str,
        side: OrderSide,
        quantity: float,
        limit_price: float,
        *,
        book: OrderBookL2 | None = None,
        is_resting: bool = False,
        traded_volume: float | None = None,
        trade_price: float | None = None,
        fee_schedule: FeeSchedule | None = None,
        contract_size: float = 1.0,
        consume: bool | None = None,
        ts_ns: int | None = None,
    ) -> MatchResult:
        """Match a LIMIT order with Maker/Taker distinction and partial-fill support.

        - When ``is_resting=False`` (newly arrived limit order): if the limit price
          immediately crosses the opposite side of the L2 book, the crossed portion
          fills as ``TAKER`` at exact L2 VWAP. Any remainder would rest as ``MAKER``.
        - When ``is_resting=True`` (resting passive limit order): fills as ``MAKER``
          at ``limit_price`` up to ``traded_volume`` (when tick/bar trade price
          reaches or trades through ``limit_price``) or up to available opposite-side
          L2 book depth at or through ``limit_price``.
        """
        qty = float(quantity)
        px = float(limit_price)
        if not math.isfinite(qty) or qty <= 0.0:
            raise ValueError(f"Order quantity must be finite and positive, got {quantity!r}.")
        if not math.isfinite(px) or px <= 0.0:
            raise ValueError(f"Limit price must be finite and positive, got {limit_price!r}.")

        target_book = self._resolve_book(symbol, book)
        eff_ts_ns = ts_ns if ts_ns is not None else (target_book.ts_ns if target_book else 0)

        if not is_resting:
            if target_book is None:
                return MatchResult(
                    symbol=symbol,
                    side=side,
                    requested_qty=qty,
                    filled_qty=0.0,
                    unfilled_qty=qty,
                    vwap_price=None,
                    liquidity="MAKER",
                    slices=(),
                    ts_ns=eff_ts_ns,
                )
            crosses = (
                (target_book.best_ask is not None and target_book.best_ask <= px + _QTY_EPS)
                if side == "BUY"
                else (target_book.best_bid is not None and target_book.best_bid >= px - _QTY_EPS)
            )
            if not crosses:
                return MatchResult(
                    symbol=symbol,
                    side=side,
                    requested_qty=qty,
                    filled_qty=0.0,
                    unfilled_qty=qty,
                    vwap_price=None,
                    liquidity="MAKER",
                    slices=(),
                    ts_ns=eff_ts_ns,
                )
            should_consume = (
                self.consume_liquidity if (consume is None and book is None) else bool(consume)
            )
            levels = target_book.asks if side == "BUY" else target_book.bids
            slices = self._walk_levels(
                levels,
                side=side,
                quantity=qty,
                limit_price=px,
                liquidity="TAKER",
                consume=should_consume,
            )
            return self._finalize_result(
                symbol=symbol,
                side=side,
                requested_qty=qty,
                slices=slices,
                liquidity="TAKER",
                fee_schedule=fee_schedule,
                contract_size=contract_size,
                ts_ns=eff_ts_ns,
            )

        # Resting passive LIMIT order -> MAKER liquidity
        slices: list[FillSlice] = []
        if trade_price is not None:
            tp = float(trade_price)
            touched = (tp <= px + _QTY_EPS) if side == "BUY" else (tp >= px - _QTY_EPS)
            if touched:
                if traded_volume is None:
                    fill_qty = qty
                else:
                    vol = max(0.0, float(traded_volume))
                    fill_qty = min(qty, vol)
                if fill_qty > _QTY_EPS:
                    slices.append(FillSlice(price=px, quantity=fill_qty, liquidity="MAKER"))
        elif target_book is not None:
            crosses = (
                (target_book.best_ask is not None and target_book.best_ask <= px + _QTY_EPS)
                if side == "BUY"
                else (target_book.best_bid is not None and target_book.best_bid >= px - _QTY_EPS)
            )
            if crosses:
                levels = target_book.asks if side == "BUY" else target_book.bids
                should_consume = (
                    self.consume_liquidity
                    if (consume is None and book is None)
                    else bool(consume)
                )
                cap_qty = qty if traded_volume is None else min(qty, max(0.0, float(traded_volume)))
                if cap_qty > _QTY_EPS:
                    raw_slices = self._walk_levels(
                        levels,
                        side=side,
                        quantity=cap_qty,
                        limit_price=px,
                        liquidity="MAKER",
                        consume=should_consume,
                    )
                    total_matched = sum(s.quantity for s in raw_slices)
                    if total_matched > _QTY_EPS:
                        slices.append(
                            FillSlice(price=px, quantity=total_matched, liquidity="MAKER")
                        )

        return self._finalize_result(
            symbol=symbol,
            side=side,
            requested_qty=qty,
            slices=slices,
            liquidity="MAKER",
            fee_schedule=fee_schedule,
            contract_size=contract_size,
            ts_ns=eff_ts_ns,
        )


__all__ = [
    "FeeBreakdown",
    "FeeSchedule",
    "FillSlice",
    "LiquiditySide",
    "MatchResult",
    "OrderBookL2",
    "OrderBookL2Simulator",
]
