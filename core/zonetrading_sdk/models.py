"""Canonical, broker-agnostic execution data models for ZoneTrading SDK."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Literal

from zonetrading_sdk.errors import CanonicalBrokerError

TradeMode = Literal["REAL", "DEMO", "PAPER"]
AssetClass = Literal[
    "crypto_spot",
    "crypto_futures",
    "vn_stock",
    "forex_cfd",
    "cash",
    "commodity_futures",
    "index_futures",
    "options",
]
SettlementType = Literal["cash", "physical"]
OrderSide = Literal["BUY", "SELL"]
PositionSide = Literal["LONG", "SHORT"]
OrderType = Literal["MARKET", "LIMIT", "STOP"]
OrderStatus = Literal[
    "PENDING", "OPEN", "PARTIAL", "FILLED", "CANCELLED", "REJECTED"
]


@dataclass(frozen=True)
class SymbolSpec:
    symbol: str
    min_qty: float
    qty_step: float
    max_qty: float
    tick_size: float
    contract_size: float
    stops_level: float = 0.0
    quote_currency: str = "USD"
    price_band_low: float | None = None
    price_band_high: float | None = None

    def payload(self) -> dict[str, Any]:
        return {
            "symbol": self.symbol,
            "minQty": self.min_qty,
            "qtyStep": self.qty_step,
            "maxQty": self.max_qty,
            "tickSize": self.tick_size,
            "contractSize": self.contract_size,
            "stopsLevel": self.stops_level,
            "quoteCurrency": self.quote_currency,
            "priceBandLow": self.price_band_low,
            "priceBandHigh": self.price_band_high,
        }


@dataclass(frozen=True)
class AccountSnapshot:
    provider_id: str
    account_id: str
    trade_mode: TradeMode | Literal["CONTEST"]
    currency: str
    balance: float
    equity: float
    margin: float
    free_margin: float
    unrealized_pnl: float
    leverage: int = 1
    trading_allowed: bool = True
    as_of_ms: int = 0

    def payload(self) -> dict[str, Any]:
        return {
            "providerId": self.provider_id,
            "accountId": self.account_id,
            "tradeMode": self.trade_mode,
            "currency": self.currency,
            "balance": self.balance,
            "equity": self.equity,
            "margin": self.margin,
            "freeMargin": self.free_margin,
            "unrealizedPnl": self.unrealized_pnl,
            "leverage": self.leverage,
            "tradingAllowed": self.trading_allowed,
            "asOfMs": self.as_of_ms,
        }


@dataclass(frozen=True)
class CanonicalOrder:
    order_id: str
    client_order_id: str | None
    symbol: str
    side: OrderSide
    order_type: OrderType
    quantity: float
    filled_quantity: float
    price: float | None
    stop_loss: float | None
    take_profit: float | None
    status: OrderStatus
    created_at_ms: int
    updated_at_ms: int

    def payload(self) -> dict[str, Any]:
        return {
            "orderId": self.order_id,
            "clientOrderId": self.client_order_id,
            "symbol": self.symbol,
            "side": self.side,
            "orderType": self.order_type,
            "quantity": self.quantity,
            "filledQuantity": self.filled_quantity,
            "price": self.price,
            "stopLoss": self.stop_loss,
            "takeProfit": self.take_profit,
            "status": self.status,
            "createdAtMs": self.created_at_ms,
            "updatedAtMs": self.updated_at_ms,
        }


@dataclass(frozen=True)
class CanonicalPosition:
    position_id: str
    symbol: str
    side: PositionSide
    quantity: float
    entry_price: float
    current_price: float
    stop_loss: float | None
    take_profit: float | None
    unrealized_pnl: float
    commission: float = 0.0
    swap: float = 0.0
    opened_at_ms: int = 0
    extra: dict[str, Any] = field(default_factory=dict)

    def payload(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "positionId": self.position_id,
            "symbol": self.symbol,
            "side": self.side,
            "quantity": self.quantity,
            "entryPrice": self.entry_price,
            "currentPrice": self.current_price,
            "stopLoss": self.stop_loss,
            "takeProfit": self.take_profit,
            "unrealizedPnl": self.unrealized_pnl,
            "commission": self.commission,
            "swap": self.swap,
            "openedAtMs": self.opened_at_ms,
        }
        if self.extra:
            out["extra"] = dict(self.extra)
        return out


@dataclass(frozen=True)
class AssetHolding:
    provider_id: str
    account_id: str
    trade_mode: TradeMode
    asset_class: AssetClass
    symbol: str
    underlying: str
    quantity: float
    free_qty: float
    locked_qty: float
    avg_entry_price: float
    market_price: float
    market_value: float
    unrealized_pnl: float
    unrealized_pnl_pct: float
    allocation_pct: float
    currency: str
    extra: dict[str, Any] = field(default_factory=dict)

    def payload(self) -> dict[str, Any]:
        return {
            "providerId": self.provider_id,
            "accountId": self.account_id,
            "tradeMode": self.trade_mode,
            "assetClass": self.asset_class,
            "symbol": self.symbol,
            "underlying": self.underlying,
            "quantity": self.quantity,
            "freeQty": self.free_qty,
            "lockedQty": self.locked_qty,
            "avgEntryPrice": self.avg_entry_price,
            "marketPrice": self.market_price,
            "marketValue": self.market_value,
            "unrealizedPnl": self.unrealized_pnl,
            "unrealizedPnlPct": self.unrealized_pnl_pct,
            "allocationPct": self.allocation_pct,
            "currency": self.currency,
            "extra": dict(self.extra),
        }


@dataclass(frozen=True)
class OrderRequest:
    client_order_id: str
    symbol: str
    side: OrderSide
    order_type: OrderType = "MARKET"
    quantity: float = 0.0
    price: float | None = None
    stop_loss: float | None = None
    take_profit: float | None = None
    expected_trade_mode: TradeMode | Literal["CONTEST"] = "PAPER"
    reduce_only: bool = False
    comment: str | None = None
    strategy_id: str | None = None
    strategy_version_id: str | None = None
    deployment_id: str | None = None

    def payload(self) -> dict[str, Any]:
        return {
            "clientOrderId": self.client_order_id,
            "symbol": self.symbol,
            "side": self.side,
            "orderType": self.order_type,
            "quantity": self.quantity,
            "price": self.price,
            "stopLoss": self.stop_loss,
            "takeProfit": self.take_profit,
            "expectedTradeMode": self.expected_trade_mode,
            "reduceOnly": self.reduce_only,
            "comment": self.comment,
            "strategyId": self.strategy_id,
            "strategyVersionId": self.strategy_version_id,
            "deploymentId": self.deployment_id,
        }


@dataclass(frozen=True)
class OrderModifyRequest:
    price: float | None = None
    stop_loss: float | None = None
    take_profit: float | None = None
    fields_set: frozenset[str] = field(default_factory=frozenset)

    def has_field(self, name: str) -> bool:
        if self.fields_set:
            return name in self.fields_set
        return getattr(self, name) is not None

    def payload(self) -> dict[str, Any]:
        return {
            "price": self.price,
            "stopLoss": self.stop_loss,
            "takeProfit": self.take_profit,
            "fieldsSet": sorted(self.fields_set),
        }


@dataclass(frozen=True)
class ExecutionReceipt:
    client_order_id: str
    broker_order_id: str
    status: OrderStatus
    filled_qty: float
    avg_fill_price: float
    commission: float = 0.0
    retcode: int = 0
    message: str = ""
    latency_ms: int = 0
    raw: dict[str, Any] | None = None

    def payload(self) -> dict[str, Any]:
        return {
            "clientOrderId": self.client_order_id,
            "brokerOrderId": self.broker_order_id,
            "status": self.status,
            "filledQty": self.filled_qty,
            "avgFillPrice": self.avg_fill_price,
            "commission": self.commission,
            "retcode": self.retcode,
            "message": self.message,
            "latencyMs": self.latency_ms,
            "raw": self.raw,
        }

    @classmethod
    def from_payload(cls, data: dict[str, Any]) -> ExecutionReceipt:
        return cls(
            client_order_id=str(data.get("clientOrderId", "")),
            broker_order_id=str(data.get("brokerOrderId", "")),
            status=data.get("status", "FILLED"),
            filled_qty=float(data.get("filledQty", 0.0)),
            avg_fill_price=float(data.get("avgFillPrice", 0.0)),
            commission=float(data.get("commission", 0.0)),
            retcode=int(data.get("retcode", 0)),
            message=str(data.get("message", "")),
            latency_ms=int(data.get("latencyMs", 0)),
            raw=data.get("raw") if isinstance(data.get("raw"), dict) else None,
        )


# ---------------------------------------------------------------------------
# Issue #56: 3-Layer Canonical Instrument Identity & Disambiguation
# ---------------------------------------------------------------------------

_CANONICAL_INSTRUMENT_RE = re.compile(
    r"^([a-z][a-z0-9_-]{1,23}):([a-z][a-z0-9_-]{1,23}):([^\s:]+)$"
)
_UNDERLYING_BROKER_SUFFIX_RE = re.compile(
    r"(?:[-_]?SWAP|[-_]?PERP|\.(?:RAW|PRO|ECN|STD|MICRO|M|A|C))$", re.IGNORECASE
)
_UNDERLYING_QUOTE_SUFFIXES = ("-USDT", "-USDC", "-USD", "USDT", "USDC", "BUSD", "USD", "VND")
_UNDERLYING_ROOT_ALIASES = {"GOLD": "XAU", "SILVER": "XAG", "XBT": "BTC", "BITCOIN": "BTC"}


def resolve_underlying(symbol: str) -> str:
    """Resolve broker/venue symbol or canonical instrument_id to canonical underlying root."""
    text = str(symbol or "").strip()
    if not text:
        return ""
    match = _CANONICAL_INSTRUMENT_RE.match(text)
    raw = match.group(3) if match else text
    if len(raw) > 4 and raw[-1] in ("m", "c", "i") and raw[-2].isupper():
        raw = raw[:-1]
    cleaned = _UNDERLYING_BROKER_SUFFIX_RE.sub("", raw.upper().replace("/", "").replace(" ", ""))
    if cleaned in _UNDERLYING_ROOT_ALIASES:
        return _UNDERLYING_ROOT_ALIASES[cleaned]
    for q in _UNDERLYING_QUOTE_SUFFIXES:
        if cleaned.endswith(q) and len(cleaned) - len(q) >= 2:
            root = cleaned[: -len(q)].rstrip("-_")
            return _UNDERLYING_ROOT_ALIASES.get(root, root)
    return _UNDERLYING_ROOT_ALIASES.get(cleaned, cleaned)


class AmbiguousInstrumentError(CanonicalBrokerError):
    """Raised (HTTP 409) when a bare symbol matches multiple active provider instruments."""

    def __init__(self, symbol: str, candidates: list[str]) -> None:
        super().__init__(
            f"Ambiguous symbol '{symbol}': matches {len(candidates)} instruments ({', '.join(candidates)}). "
            "Specify canonical '{provider}:{market}:{symbol}'.",
            code="ambiguous_instrument",
            status_code=409,
            extra={"symbol": symbol, "candidates": candidates},
        )
        self.candidates = list(candidates)


@dataclass(frozen=True)
class InstrumentId:
    """Canonical 3-part primary key: ``{provider}:{market}:{symbol}``."""

    provider: str
    market: str
    symbol: str

    def __post_init__(self) -> None:
        p = str(self.provider or "").strip().lower()
        m = str(self.market or "").strip().lower()
        s = str(self.symbol or "").strip()
        if not p or not m or not s:
            raise ValueError("InstrumentId requires non-empty provider, market, and symbol.")
        object.__setattr__(self, "provider", p)
        object.__setattr__(self, "market", m)
        object.__setattr__(self, "symbol", s)

    @property
    def canonical(self) -> str:
        return f"{self.provider}:{self.market}:{self.symbol}"

    def __str__(self) -> str:
        return self.canonical

    @classmethod
    def parse(cls, value: str) -> InstrumentId:
        match = _CANONICAL_INSTRUMENT_RE.match(str(value or "").strip())
        if not match:
            raise ValueError(
                f"Invalid canonical instrument_id '{value}'. Expected '{{provider}}:{{market}}:{{symbol}}'."
            )
        return cls(provider=match.group(1), market=match.group(2), symbol=match.group(3))


_ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_VALID_SETTLEMENT_TYPES = frozenset({"cash", "physical"})
_DERIVATIVE_ASSET_CLASSES = frozenset(
    {"commodity_futures", "index_futures", "crypto_futures", "options"}
)


def _is_finite_number(value: float) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def _validate_iso_date(value: str | None, field_name: str) -> None:
    if value is None:
        return
    if not isinstance(value, str) or not _ISO_DATE_RE.match(value):
        raise ValueError(f"{field_name} must be ISO YYYY-MM-DD, got {value!r}")
    date.fromisoformat(value)


@dataclass(frozen=True)
class InstrumentSpec:
    """3-layer instrument specification: canonical id, adapter raw_symbol, and risk underlying."""

    instrument_id: InstrumentId
    raw_symbol: str
    underlying: str
    tick_size: float = 0.01
    min_lot: float = 0.01
    lot_step: float = 0.01
    contract_size: float = 1.0
    quote_currency: str = "USD"
    market_hours: str = "24/7"
    asset_class: AssetClass = "cash"
    contract_multiplier: float = 1.0
    tick_value: float = 0.0
    quote_unit: str = ""
    expiry_date: str | None = None
    first_notice_date: str | None = None
    settlement_type: SettlementType = "cash"
    initial_margin: float = 0.0
    maintenance_margin: float = 0.0
    price_limit_pct: float | None = None

    def __post_init__(self) -> None:
        self.validate()

    def validate(self) -> None:
        """Validate numeric finiteness, positivity, settlement type, and ISO date fields."""
        for fname in ("contract_size", "contract_multiplier"):
            val = getattr(self, fname)
            if not _is_finite_number(val) or float(val) <= 0.0:
                raise ValueError(f"{fname} must be a finite positive number, got {val!r}")
        for fname in ("tick_size", "tick_value", "min_lot", "lot_step", "initial_margin", "maintenance_margin"):
            val = getattr(self, fname)
            if not _is_finite_number(val) or float(val) < 0.0:
                raise ValueError(f"{fname} must be a finite non-negative number, got {val!r}")
        if self.price_limit_pct is not None:
            if not _is_finite_number(self.price_limit_pct) or float(self.price_limit_pct) <= 0.0:
                raise ValueError(
                    f"price_limit_pct must be a finite positive number when set, got {self.price_limit_pct!r}"
                )
        if self.settlement_type not in _VALID_SETTLEMENT_TYPES:
            raise ValueError(
                f"settlement_type must be one of {sorted(_VALID_SETTLEMENT_TYPES)}, got {self.settlement_type!r}"
            )
        if (
            self.initial_margin > 0.0
            and self.maintenance_margin > 0.0
            and self.maintenance_margin > self.initial_margin
        ):
            raise ValueError(
                f"maintenance_margin ({self.maintenance_margin}) cannot exceed initial_margin ({self.initial_margin})"
            )
        _validate_iso_date(self.expiry_date, "expiry_date")
        _validate_iso_date(self.first_notice_date, "first_notice_date")
        if self.first_notice_date and self.expiry_date and self.first_notice_date > self.expiry_date:
            raise ValueError(
                f"first_notice_date ({self.first_notice_date}) cannot be after expiry_date ({self.expiry_date})"
            )

    @property
    def canonical_id(self) -> str:
        return self.instrument_id.canonical

    @property
    def is_derivative(self) -> bool:
        return self.asset_class in _DERIVATIVE_ASSET_CLASSES

    @property
    def effective_multiplier(self) -> float:
        if self.contract_multiplier != 1.0:
            return float(self.contract_multiplier)
        return float(self.contract_size)

    def payload(self) -> dict[str, Any]:
        return {
            "instrumentId": self.canonical_id,
            "provider": self.instrument_id.provider,
            "market": self.instrument_id.market,
            "symbol": self.instrument_id.symbol,
            "rawSymbol": self.raw_symbol,
            "underlying": self.underlying,
            "tickSize": self.tick_size,
            "minLot": self.min_lot,
            "lotStep": self.lot_step,
            "contractSize": self.contract_size,
            "quoteCurrency": self.quote_currency,
            "marketHours": self.market_hours,
            "assetClass": self.asset_class,
            "contractMultiplier": self.contract_multiplier,
            "tickValue": self.tick_value,
            "quoteUnit": self.quote_unit,
            "expiryDate": self.expiry_date,
            "firstNoticeDate": self.first_notice_date,
            "settlementType": self.settlement_type,
            "initialMargin": self.initial_margin,
            "maintenanceMargin": self.maintenance_margin,
            "priceLimitPct": self.price_limit_pct,
        }


class InstrumentRegistry:
    """Registry enforcing canonical ``instrument_id`` keying and bare-symbol disambiguation."""

    def __init__(self) -> None:
        self._by_id: dict[str, InstrumentSpec] = {}
        self._by_bare: dict[str, list[str]] = {}

    def register(self, spec: InstrumentSpec) -> str:
        cid = spec.canonical_id
        self._by_id[cid] = spec
        bare = spec.instrument_id.symbol.upper()
        bucket = self._by_bare.setdefault(bare, [])
        if cid not in bucket:
            bucket.append(cid)
        return cid

    def get(self, canonical_id: str) -> InstrumentSpec | None:
        return self._by_id.get(str(canonical_id or "").strip())

    def disambiguate(self, symbol_or_id: str) -> list[InstrumentSpec]:
        raw = str(symbol_or_id or "").strip()
        if raw in self._by_id:
            return [self._by_id[raw]]
        ids = self._by_bare.get(raw.upper(), [])
        return [self._by_id[cid] for cid in ids if cid in self._by_id]

    def resolve(self, symbol_or_id: str) -> InstrumentSpec | None:
        """Resolve canonical id or unambiguous bare symbol; raise 409 on multi-provider collision."""
        raw = str(symbol_or_id or "").strip()
        if not raw:
            return None
        if raw in self._by_id:
            return self._by_id[raw]
        matches = self.disambiguate(raw)
        if len(matches) > 1:
            raise AmbiguousInstrumentError(raw, [m.canonical_id for m in matches])
        return matches[0] if matches else None

    def group_by_underlying(self) -> dict[str, list[InstrumentSpec]]:
        grouped: dict[str, list[InstrumentSpec]] = {}
        for spec in self._by_id.values():
            grouped.setdefault(spec.underlying, []).append(spec)
        return grouped
