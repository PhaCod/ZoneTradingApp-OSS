"""Interactive Brokers (IBKR) Global Futures & Equities Connector.

Implements ``BrokerConnector`` for global Futures/Commodities (CME/COMEX/NYMEX/CBOT/ICE)
and Equities with:
- Optional lazy ``ib_async`` (BSD-2-Clause) client adapter (zero hard dependency)
- Mockable ``IbkrTransport`` interface for 100% offline deterministic testing
- Canonical instrument IDs: ``ibkr:futures:{SYMBOL}`` and ``ibkr:stock:{SYMBOL}``
- Contract qualification (``qualify_contract``) integrated with ``ContractMaster``
- Shared Provider Resilience Layer (``WeightAwareRateLimiter`` & ``ProviderCircuitBreaker``)
- Strict secret redaction across ``__repr__`` and all canonical errors.
"""

from __future__ import annotations

import importlib.util
import math
import re
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Callable, Literal, Protocol, runtime_checkable

from zonetrading_sdk.capabilities import ExecutionCapabilities
from zonetrading_sdk.connectors.resilience import (
    ProviderCircuitBreaker,
    WeightAwareRateLimiter,
)
from zonetrading_sdk.errors import (
    AuthExpiredError,
    BrokerUnavailableError,
    CanonicalBrokerError,
    InsufficientMarginError,
    InvalidQuantityError,
    MarketClosedError,
    OrderNotFoundError,
    OrderUnknownError,
    RateLimitedError,
    StopsTooCloseError,
)
from zonetrading_sdk.models import (
    AccountSnapshot,
    CanonicalOrder,
    CanonicalPosition,
    ExecutionReceipt,
    InstrumentId,
    InstrumentSpec,
    OrderModifyRequest,
    OrderRequest,
    OrderStatus,
    OrderType,
    PositionSide,
    SymbolSpec,
    TradeMode,
)
from zonetrading_sdk.symbology import CODE_TO_MONTH, ContractMaster

IbkrSecType = Literal["FUT", "STK"]

IBKR_CAPABILITIES = ExecutionCapabilities(
    supports_short=True,
    supports_hedging=False,
    supports_margin=True,
    supports_modify_sl_tp=True,
    supports_partial_close=True,
    supports_limit_orders=True,
    supports_stop_orders=True,
    supports_user_stream_ws=True,
    supports_paper_testnet=True,
    market_hours="CME_GLOBEX",
)

# Built-in exchange & multiplier metadata for common global futures roots
_FUTURES_EXCHANGE_DEFAULTS: dict[str, tuple[str, float, float, str]] = {
    # root: (exchange, contract_multiplier, tick_size, currency)
    "GC": ("COMEX", 100.0, 0.1, "USD"),
    "SI": ("COMEX", 5000.0, 0.005, "USD"),
    "CL": ("NYMEX", 1000.0, 0.01, "USD"),
    "NG": ("NYMEX", 10000.0, 0.001, "USD"),
    "ES": ("CME", 50.0, 0.25, "USD"),
    "NQ": ("CME", 20.0, 0.25, "USD"),
    "ZS": ("CBOT", 50.0, 0.25, "USD"),
    "ZC": ("CBOT", 50.0, 0.25, "USD"),
    "ZW": ("CBOT", 50.0, 0.25, "USD"),
    "BRN": ("ICE", 1000.0, 0.01, "USD"),
    "KC": ("ICE", 375.0, 0.05, "USD"),
    "CC": ("ICE", 10.0, 1.0, "USD"),
}

_FUT_DATED_RE = re.compile(r"^([A-Z]{2,4})([FGHJKMNQUVXZ])(\d{2})$")
_FUT_ALIAS_RE = re.compile(r"^([A-Z]{2,4})\d+!$")


def has_ib_async_runtime() -> bool:
    """Return True if optional ``ib_async`` (BSD-2-Clause) package is installed."""
    return importlib.util.find_spec("ib_async") is not None


def strip_ibkr_symbol(symbol: str) -> tuple[str | None, str]:
    """Strip optional ``ibkr:{market}:`` prefix; return ``(market_hint, bare_symbol)``."""
    raw = str(symbol or "").strip()
    if not raw:
        raise InvalidQuantityError("Symbol must be non-empty.")
    parts = raw.split(":")
    if len(parts) == 3 and parts[0].lower() == "ibkr":
        return parts[1].strip().lower(), parts[2].strip().upper()
    if len(parts) == 2 and parts[0].lower() in ("ibkr", "futures", "stock"):
        hint = parts[0].strip().lower()
        return (hint if hint in ("futures", "stock") else None), parts[1].strip().upper()
    return None, raw.upper()


def is_ibkr_futures_symbol(symbol: str) -> bool:
    """Return True if ``symbol`` denotes a futures contract or futures alias."""
    market_hint, bare = strip_ibkr_symbol(symbol)
    if market_hint == "futures":
        return True
    if market_hint == "stock":
        return False
    if _FUT_ALIAS_RE.match(bare):
        return True
    m = _FUT_DATED_RE.match(bare)
    if m and m.group(1) in _FUTURES_EXCHANGE_DEFAULTS:
        return True
    return bare in _FUTURES_EXCHANGE_DEFAULTS


def canonical_ibkr_instrument_id(symbol: str, *, sec_type: IbkrSecType | None = None) -> str:
    """Return canonical ``ibkr:futures:{SYMBOL}`` or ``ibkr:stock:{SYMBOL}``."""
    _, bare = strip_ibkr_symbol(symbol)
    is_fut = (sec_type == "FUT") if sec_type is not None else is_ibkr_futures_symbol(symbol)
    market = "futures" if is_fut else "stock"
    return f"ibkr:{market}:{bare}"


@dataclass(frozen=True)
class IbkrContract:
    """Qualified IBKR contract descriptor (Futures or Equity)."""

    con_id: int
    symbol: str
    local_symbol: str
    sec_type: IbkrSecType
    exchange: str
    currency: str = "USD"
    last_trade_date: str | None = None
    multiplier: float = 1.0
    tick_size: float = 0.01

    @property
    def canonical_id(self) -> str:
        market = "futures" if self.sec_type == "FUT" else "stock"
        return f"ibkr:{market}:{self.local_symbol}"

    def payload(self) -> dict[str, Any]:
        return {
            "conId": self.con_id,
            "symbol": self.symbol,
            "localSymbol": self.local_symbol,
            "secType": self.sec_type,
            "exchange": self.exchange,
            "currency": self.currency,
            "lastTradeDateOrContractMonth": self.last_trade_date,
            "multiplier": self.multiplier,
            "tickSize": self.tick_size,
            "canonicalId": self.canonical_id,
        }


@runtime_checkable
class IbkrTransport(Protocol):
    """Mockable transport interface for IBKR TWS / Gateway (or lazy ``ib_async``)."""

    def connect(self, host: str, port: int, client_id: int) -> None: ...

    def disconnect(self) -> None: ...

    def qualify_contract(self, contract: IbkrContract) -> IbkrContract: ...

    def get_account_summary(self, account_id: str) -> dict[str, Any]: ...

    def get_positions(self, account_id: str) -> list[dict[str, Any]]: ...

    def get_open_orders(self, account_id: str) -> list[dict[str, Any]]: ...

    def place_order(self, contract: IbkrContract, order: dict[str, Any]) -> dict[str, Any]: ...

    def modify_order(self, order_id: str, mod: dict[str, Any]) -> dict[str, Any]: ...

    def cancel_order(self, order_id: str) -> dict[str, Any]: ...

    def reconcile_order(self, client_order_id: str, symbol: str | None = None) -> dict[str, Any] | None: ...


class _IbAsyncTransportAdapter:
    """Optional lazy adapter wrapping ``ib_async.IB`` (only instantiated if live IBKR is used)."""

    def __init__(self) -> None:
        if not has_ib_async_runtime():
            raise BrokerUnavailableError(
                "Optional dependency 'ib_async' (BSD-2-Clause) is not installed. "
                "Install 'ib_async' for live IBKR connections or inject an IbkrTransport."
            )
        import ib_async  # type: ignore[import-not-found]

        self._ib_mod = ib_async
        self._ib = ib_async.IB()

    def connect(self, host: str, port: int, client_id: int) -> None:
        self._ib.connect(host, port, clientId=client_id)

    def disconnect(self) -> None:
        if self._ib.isConnected():
            self._ib.disconnect()

    def qualify_contract(self, contract: IbkrContract) -> IbkrContract:
        if contract.sec_type == "FUT":
            ib_c = self._ib_mod.Future(
                symbol=contract.symbol,
                lastTradeDateOrContractMonth=(contract.last_trade_date or "").replace("-", "")[:6],
                exchange=contract.exchange,
                currency=contract.currency,
            )
        else:
            ib_c = self._ib_mod.Stock(contract.symbol, contract.exchange, contract.currency)
        qualified = self._ib.qualifyContracts(ib_c)
        if not qualified:
            raise OrderNotFoundError(f"IBKR could not qualify contract {contract.local_symbol}")
        qc = qualified[0]
        return IbkrContract(
            con_id=int(getattr(qc, "conId", 0) or 0),
            symbol=str(getattr(qc, "symbol", contract.symbol)),
            local_symbol=str(getattr(qc, "localSymbol", contract.local_symbol) or contract.local_symbol),
            sec_type=contract.sec_type,
            exchange=str(getattr(qc, "exchange", contract.exchange) or contract.exchange),
            currency=str(getattr(qc, "currency", contract.currency) or contract.currency),
            last_trade_date=contract.last_trade_date,
            multiplier=float(getattr(qc, "multiplier", contract.multiplier) or contract.multiplier),
            tick_size=contract.tick_size,
        )

    def get_account_summary(self, account_id: str) -> dict[str, Any]:
        rows = self._ib.accountSummary(account_id)
        out: dict[str, Any] = {}
        for row in rows:
            out[str(row.tag)] = row.value
        return out

    def get_positions(self, account_id: str) -> list[dict[str, Any]]:
        res: list[dict[str, Any]] = []
        for pos in self._ib.positions(account_id):
            c = pos.contract
            res.append(
                {
                    "symbol": str(getattr(c, "localSymbol", "") or getattr(c, "symbol", "")),
                    "secType": str(getattr(c, "secType", "STK")),
                    "exchange": str(getattr(c, "exchange", "SMART")),
                    "currency": str(getattr(c, "currency", "USD")),
                    "qty": float(pos.position),
                    "avgCost": float(pos.avgCost),
                }
            )
        return res

    def get_open_orders(self, account_id: str) -> list[dict[str, Any]]:
        res: list[dict[str, Any]] = []
        for trade in self._ib.openTrades():
            res.append(
                {
                    "orderId": str(trade.order.orderId),
                    "clientOrderId": str(trade.order.orderRef or ""),
                    "symbol": str(trade.contract.localSymbol or trade.contract.symbol),
                    "side": "BUY" if trade.order.action.upper() == "BUY" else "SELL",
                    "orderType": str(trade.order.orderType),
                    "quantity": float(trade.order.totalQuantity),
                    "filledQuantity": float(trade.orderStatus.filled),
                    "price": float(trade.order.lmtPrice or 0.0) or None,
                    "status": str(trade.orderStatus.status),
                }
            )
        return res

    def place_order(self, contract: IbkrContract, order: dict[str, Any]) -> dict[str, Any]:
        raise BrokerUnavailableError("Live ib_async order placement requires an active TWS session.")

    def modify_order(self, order_id: str, mod: dict[str, Any]) -> dict[str, Any]:
        raise BrokerUnavailableError("Live ib_async order modification requires an active TWS session.")

    def cancel_order(self, order_id: str) -> dict[str, Any]:
        raise BrokerUnavailableError("Live ib_async order cancellation requires an active TWS session.")

    def reconcile_order(self, client_order_id: str, symbol: str | None = None) -> dict[str, Any] | None:
        return None


_STATUS_MAP: dict[str, OrderStatus] = {
    "PENDINGSUBMIT": "PENDING",
    "PRESUBMITTED": "PENDING",
    "PENDING": "PENDING",
    "SUBMITTED": "OPEN",
    "OPEN": "OPEN",
    "PARTIAL": "PARTIAL",
    "PARTIALLYFILLED": "PARTIAL",
    "FILLED": "FILLED",
    "CANCELLED": "CANCELLED",
    "CANCELED": "CANCELLED",
    "APICANCELLED": "CANCELLED",
    "INACTIVE": "REJECTED",
    "REJECTED": "REJECTED",
}


def _map_status(raw: Any) -> OrderStatus:
    key = str(raw or "").strip().upper().replace("_", "").replace(" ", "")
    return _STATUS_MAP.get(key, "OPEN")


def _map_order_type(raw: Any) -> OrderType:
    upper = str(raw or "MKT").strip().upper()
    if upper in ("LMT", "LIMIT"):
        return "LIMIT"
    if upper in ("STP", "STOP", "STP_LMT"):
        return "STOP"
    return "MARKET"


def map_ibkr_error(
    code: int,
    message: str,
    *,
    retry_after: float | None = None,
    redact: Callable[[str], str] | None = None,
) -> CanonicalBrokerError:
    """Map IBKR TWS/Gateway error codes into canonical SDK errors."""
    text = str(message or f"IBKR error (code={code})")
    if redact is not None:
        text = redact(text)
    lower = text.lower()
    extra: dict[str, Any] = {"ibkrCode": int(code)}

    if code in (100, 429) or "pacing violation" in lower or "rate limit" in lower:
        return RateLimitedError(text, retry_after=retry_after or 2.0, extra=extra)
    if code in (401, 403, 1100, 1101) or any(tok in lower for tok in ("auth", "token", "password", "not logged in")):
        return AuthExpiredError(text, extra=extra)
    if code in (135, 200, 404) or "not found" in lower or "no security definition" in lower:
        return OrderNotFoundError(text, extra=extra)
    if code in (201, 202) and any(tok in lower for tok in ("margin", "insufficient", "buying power", "funds")):
        return InsufficientMarginError(text, extra=extra)
    if any(tok in lower for tok in ("margin", "insufficient", "buying power")):
        return InsufficientMarginError(text, extra=extra)
    if any(tok in lower for tok in ("market closed", "outside regular", "trading hours")):
        return MarketClosedError(text, extra=extra)
    if any(tok in lower for tok in ("stop", "too close", "sl")):
        return StopsTooCloseError(text, extra=extra)
    if code in (110, 321, 422) or any(tok in lower for tok in ("tick", "quantity", "lot", "price")):
        return InvalidQuantityError(text, extra=extra)
    if code in (502, 503, 504, 2103, 2105) or code >= 500:
        return BrokerUnavailableError(text, extra=extra)
    return CanonicalBrokerError(text, code="IBKR_ERROR", status_code=400, extra=extra)


class IbkrError(Exception):
    """Structured error raised by an ``IbkrTransport`` implementation."""

    def __init__(self, code: int, message: str, *, retry_after: float | None = None) -> None:
        super().__init__(message)
        self.code = int(code)
        self.message = str(message)
        self.retry_after = retry_after


class IbkrConnector:
    """BrokerConnector for Interactive Brokers Global Futures & Equities."""

    def __init__(
        self,
        *,
        host: str = "127.0.0.1",
        port: int = 7497,
        client_id: int = 1,
        account_id: str = "DU000001",
        label: str | None = None,
        paper: bool = True,
        trade_mode: TradeMode | None = None,
        api_token: str = "",
        gateway_password: str = "",
        transport: IbkrTransport | None = None,
        clock: Callable[[], float] | None = None,
        contract_master: ContractMaster | None = None,
        rate_limiter: WeightAwareRateLimiter | None = None,
        circuit_breaker: ProviderCircuitBreaker | None = None,
    ) -> None:
        self.provider_id = "ibkr"
        self.account_id = str(account_id or "DU000001")
        self._host = str(host or "127.0.0.1")
        self._port = int(port)
        self._client_id = int(client_id)
        self._paper = bool(paper)
        self.trade_mode: TradeMode = (
            trade_mode if trade_mode in ("REAL", "DEMO", "PAPER") else ("DEMO" if self._paper else "REAL")
        )
        self.label = label or ("IBKR Global Paper" if self._paper else "IBKR Global Live")
        self._api_token = str(api_token or "")
        self._gateway_password = str(gateway_password or "")
        self._transport = transport
        self._clock: Callable[[], float] = clock or time.time
        self.contract_master = contract_master or ContractMaster()
        self.rate_limiter = rate_limiter or WeightAwareRateLimiter(
            self.provider_id, weight_limit_per_min=3000
        )
        self.circuit_breaker = circuit_breaker or ProviderCircuitBreaker(self.provider_id)

        self._lock = threading.RLock()
        self._connected = False
        self._qualified_cache: dict[str, IbkrContract] = {}
        self._order_symbols: dict[str, str] = {}

    def __repr__(self) -> str:
        return (
            f"IbkrConnector(provider_id={self.provider_id!r}, "
            f"account_id={self.account_id!r}, host={self._host!r}, port={self._port!r}, "
            f"paper={self._paper!r}, trade_mode={self.trade_mode!r})"
        )

    def capabilities(self) -> ExecutionCapabilities:
        return IBKR_CAPABILITIES

    def _redact(self, text: str) -> str:
        out = str(text)
        for secret in (self._api_token, self._gateway_password):
            if secret:
                out = out.replace(secret, "[REDACTED]")
        return out

    def _ensure_transport(self) -> IbkrTransport:
        if self._transport is None:
            self._transport = _IbAsyncTransportAdapter()
        return self._transport

    def _call(
        self,
        fn: Callable[[IbkrTransport], Any],
        *,
        op: str,
        is_order_submission: bool = False,
    ) -> Any:
        self.circuit_breaker.before_call()
        self.rate_limiter.acquire(1)
        transport = self._ensure_transport()
        try:
            res = fn(transport)
        except IbkrError as exc:
            err = map_ibkr_error(
                exc.code, exc.message, retry_after=exc.retry_after, redact=self._redact
            )
            if isinstance(err, RateLimitedError):
                self.rate_limiter.observe_headers(
                    {"Retry-After": str(err.retry_after or 2.0)}, status_code=429
                )
            if isinstance(err, BrokerUnavailableError):
                self.circuit_breaker.record_failure()
            raise err from exc
        except CanonicalBrokerError:
            raise
        except (TimeoutError, ConnectionError, OSError) as exc:
            self.circuit_breaker.record_failure()
            msg = self._redact(f"IBKR transport error during {op}: {type(exc).__name__}")
            if is_order_submission:
                raise OrderUnknownError(msg) from exc
            raise BrokerUnavailableError(msg) from exc
        self.circuit_breaker.record_success()
        return res

    def qualify_contract(
        self,
        symbol: str,
        *,
        sec_type: IbkrSecType | None = None,
        exchange: str | None = None,
    ) -> IbkrContract:
        """Resolve and qualify a futures or equity contract via ContractMaster + IBKR transport."""
        market_hint, bare = strip_ibkr_symbol(symbol)
        inferred_fut = (
            sec_type == "FUT"
            if sec_type is not None
            else (market_hint == "futures" or is_ibkr_futures_symbol(symbol))
        )
        cache_key = f"{'FUT' if inferred_fut else 'STK'}:{bare}:{exchange or ''}"
        with self._lock:
            cached = self._qualified_cache.get(cache_key)
        if cached is not None:
            return cached

        now_dt = datetime.fromtimestamp(self._clock(), tz=timezone.utc)
        if inferred_fut:
            try:
                rc = self.contract_master.resolve(bare, as_of=now_dt)
                root = rc.root
                local_sym = rc.symbol
                exch = exchange or _FUTURES_EXCHANGE_DEFAULTS.get(root, ("CME", 1.0, 0.01, "USD"))[0]
                draft = IbkrContract(
                    con_id=0,
                    symbol=root,
                    local_symbol=local_sym,
                    sec_type="FUT",
                    exchange=exch,
                    currency=rc.spec.quote_currency,
                    last_trade_date=rc.spec.expiry_date,
                    multiplier=rc.spec.contract_multiplier,
                    tick_size=rc.spec.tick_size,
                )
            except (ValueError, KeyError):
                m = _FUT_DATED_RE.match(bare)
                root = m.group(1) if m else bare
                exch_def, mult_def, tick_def, ccy_def = _FUTURES_EXCHANGE_DEFAULTS.get(
                    root, ("CME", 100.0, 0.01, "USD")
                )
                last_date: str | None = None
                if m:
                    mo = CODE_TO_MONTH[m.group(2)]
                    yr = 2000 + int(m.group(3))
                    last_date = f"{yr:04d}-{mo:02d}-15"
                draft = IbkrContract(
                    con_id=0,
                    symbol=root,
                    local_symbol=bare,
                    sec_type="FUT",
                    exchange=exchange or exch_def,
                    currency=ccy_def,
                    last_trade_date=last_date,
                    multiplier=mult_def,
                    tick_size=tick_def,
                )
        else:
            draft = IbkrContract(
                con_id=0,
                symbol=bare,
                local_symbol=bare,
                sec_type="STK",
                exchange=exchange or "SMART",
                currency="USD",
                last_trade_date=None,
                multiplier=1.0,
                tick_size=0.01,
            )

        if self._transport is not None:
            qualified = self._call(lambda t: t.qualify_contract(draft), op="qualify_contract")
        else:
            qualified = draft

        with self._lock:
            self._qualified_cache[cache_key] = qualified
            self._qualified_cache[f"{qualified.sec_type}:{qualified.local_symbol}:{qualified.exchange}"] = qualified
        return qualified

    def connect(self) -> None:
        self._call(
            lambda t: t.connect(self._host, self._port, self._client_id),
            op="connect",
        )
        with self._lock:
            self._connected = True

    def disconnect(self) -> None:
        with self._lock:
            self._connected = False
        if self._transport is not None:
            try:
                self._transport.disconnect()
            except Exception:
                pass

    def health(self) -> dict[str, Any]:
        return {
            "ok": self._connected,
            "status": "connected" if self._connected else "disconnected",
            "providerId": self.provider_id,
            "accountId": self.account_id,
            "host": self._host,
            "port": self._port,
            "paper": self._paper,
            "tradeMode": self.trade_mode,
            "ibAsyncAvailable": has_ib_async_runtime(),
            "circuitBreaker": self.circuit_breaker.snapshot(),
            "rateLimiter": self.rate_limiter.snapshot(),
        }

    def get_account_snapshot(self) -> AccountSnapshot:
        summary = self._call(lambda t: t.get_account_summary(self.account_id), op="account_summary")
        now_ms = int(self._clock() * 1000)
        cash = float(summary.get("TotalCashValue") or summary.get("balance") or 0.0)
        equity = float(summary.get("NetLiquidation") or summary.get("equity") or cash)
        margin = float(summary.get("InitMarginReq") or summary.get("margin") or 0.0)
        free_margin = float(
            summary.get("AvailableFunds")
            or summary.get("ExcessLiquidity")
            or summary.get("free_margin")
            or max(0.0, equity - margin)
        )
        unrealized = float(summary.get("UnrealizedPnL") or summary.get("unrealized_pnl") or (equity - cash))
        return AccountSnapshot(
            provider_id=self.provider_id,
            account_id=self.account_id,
            trade_mode=self.trade_mode,
            currency=str(summary.get("Currency") or "USD").upper(),
            balance=cash,
            equity=equity,
            margin=margin,
            free_margin=free_margin,
            unrealized_pnl=unrealized,
            leverage=max(1, int(float(summary.get("Leverage") or 4))),
            trading_allowed=bool(summary.get("TradingAllowed", True)),
            as_of_ms=now_ms,
        )

    def get_positions(self) -> list[CanonicalPosition]:
        rows = self._call(lambda t: t.get_positions(self.account_id), op="positions")
        out: list[CanonicalPosition] = []
        for row in rows if isinstance(rows, list) else []:
            if not isinstance(row, dict):
                continue
            raw_qty = float(row.get("qty", 0.0))
            if abs(raw_qty) <= 1e-12:
                continue
            sec_type: IbkrSecType = "FUT" if str(row.get("secType", "FUT")).upper() == "FUT" else "STK"
            _, bare = strip_ibkr_symbol(str(row.get("symbol") or ""))
            canonical_id = canonical_ibkr_instrument_id(bare, sec_type=sec_type)
            side: PositionSide = "SHORT" if raw_qty < 0 else "LONG"
            entry_px = float(row.get("avgCost") or row.get("entryPrice") or 0.0)
            cur_px = float(row.get("marketPrice") or row.get("currentPrice") or entry_px)
            asset_class = "commodity_futures" if sec_type == "FUT" else "us_stock"
            out.append(
                CanonicalPosition(
                    position_id=str(row.get("positionId") or canonical_id),
                    symbol=bare,
                    side=side,
                    quantity=abs(raw_qty),
                    entry_price=entry_px,
                    current_price=cur_px,
                    stop_loss=float(row["stopLoss"]) if row.get("stopLoss") is not None else None,
                    take_profit=float(row["takeProfit"]) if row.get("takeProfit") is not None else None,
                    unrealized_pnl=float(row.get("unrealizedPnl", 0.0)),
                    extra={
                        "asset_class": asset_class,
                        "assetClass": asset_class,
                        "secType": sec_type,
                        "canonicalId": canonical_id,
                        "exchange": str(row.get("exchange") or ("CME" if sec_type == "FUT" else "SMART")),
                        "currency": str(row.get("currency") or "USD").upper(),
                    },
                )
            )
        return out

    def get_open_orders(self) -> list[CanonicalOrder]:
        rows = self._call(lambda t: t.get_open_orders(self.account_id), op="open_orders")
        now_ms = int(self._clock() * 1000)
        out: list[CanonicalOrder] = []
        for row in rows if isinstance(rows, list) else []:
            if not isinstance(row, dict):
                continue
            oid = str(row.get("orderId") or "")
            cid = row.get("clientOrderId")
            _, sym = strip_ibkr_symbol(str(row.get("symbol") or ""))
            if oid and sym:
                self._order_symbols[oid] = sym
            status = _map_status(row.get("status"))
            if status not in ("PENDING", "OPEN", "PARTIAL"):
                continue
            out.append(
                CanonicalOrder(
                    order_id=oid,
                    client_order_id=str(cid) if cid else None,
                    symbol=sym,
                    side="SELL" if str(row.get("side", "BUY")).upper() == "SELL" else "BUY",
                    order_type=_map_order_type(row.get("orderType")),
                    quantity=float(row.get("quantity", 0.0)),
                    filled_quantity=float(row.get("filledQuantity", 0.0)),
                    price=float(row["price"]) if row.get("price") is not None else None,
                    stop_loss=float(row["stopLoss"]) if row.get("stopLoss") is not None else None,
                    take_profit=float(row["takeProfit"]) if row.get("takeProfit") is not None else None,
                    status=status,
                    created_at_ms=int(row.get("createdAtMs") or now_ms),
                    updated_at_ms=int(row.get("updatedAtMs") or now_ms),
                )
            )
        return out

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        qc = self.qualify_contract(symbol)
        return SymbolSpec(
            symbol=qc.local_symbol,
            min_qty=1.0,
            qty_step=1.0,
            max_qty=10_000.0 if qc.sec_type == "STK" else 1_000.0,
            tick_size=qc.tick_size,
            contract_size=qc.multiplier,
            stops_level=qc.tick_size * 5.0,
            quote_currency=qc.currency,
        )

    def to_instrument_spec(self, symbol: str) -> InstrumentSpec:
        qc = self.qualify_contract(symbol)
        market = "futures" if qc.sec_type == "FUT" else "stock"
        return InstrumentSpec(
            instrument_id=InstrumentId("ibkr", market, qc.local_symbol),
            raw_symbol=qc.local_symbol,
            underlying=qc.symbol,
            tick_size=qc.tick_size,
            min_lot=1.0,
            lot_step=1.0,
            contract_size=qc.multiplier,
            quote_currency=qc.currency,
            market_hours="CME_GLOBEX" if qc.sec_type == "FUT" else "US_NYSE_NASDAQ",
            asset_class="commodity_futures" if qc.sec_type == "FUT" else "cash",
            contract_multiplier=qc.multiplier,
            expiry_date=qc.last_trade_date,
            settlement_type="physical" if qc.sec_type == "FUT" else "cash",
        )

    def _receipt_from_dict(
        self,
        data: dict[str, Any],
        *,
        fallback_client_order_id: str = "",
        fallback_broker_order_id: str = "",
        latency_ms: int = 0,
    ) -> ExecutionReceipt:
        oid = str(data.get("orderId") or fallback_broker_order_id)
        cid = str(data.get("clientOrderId") or fallback_client_order_id)
        sym = str(data.get("symbol") or "")
        if oid and sym:
            self._order_symbols[oid] = sym
        return ExecutionReceipt(
            client_order_id=cid,
            broker_order_id=oid,
            status=_map_status(data.get("status")),
            filled_qty=float(data.get("filledQuantity") or data.get("filledQty") or 0.0),
            avg_fill_price=float(data.get("avgFillPrice") or data.get("price") or 0.0),
            commission=float(data.get("commission") or 0.0),
            retcode=int(data.get("retcode") or 0),
            message=str(data.get("message") or data.get("status") or ""),
            latency_ms=latency_ms,
            raw=data,
        )

    def place_order(self, req: OrderRequest) -> ExecutionReceipt:
        if not math.isfinite(req.quantity) or req.quantity <= 0.0:
            raise InvalidQuantityError("Order quantity must be positive.")
        if req.order_type in ("LIMIT", "STOP") and req.price is None:
            raise InvalidQuantityError(f"{req.order_type} order requires a price.")

        qc = self.qualify_contract(req.symbol)
        payload: dict[str, Any] = {
            "account": self.account_id,
            "clientOrderId": req.client_order_id,
            "action": req.side,
            "orderType": "MKT" if req.order_type == "MARKET" else ("LMT" if req.order_type == "LIMIT" else "STP"),
            "quantity": float(req.quantity),
            "price": float(req.price) if req.price is not None else None,
            "stopLoss": float(req.stop_loss) if req.stop_loss is not None else None,
            "takeProfit": float(req.take_profit) if req.take_profit is not None else None,
            "reduceOnly": bool(req.reduce_only),
        }
        self._order_symbols[req.client_order_id] = qc.local_symbol
        started = self._clock()
        data = self._call(
            lambda t: t.place_order(qc, payload),
            op="place_order",
            is_order_submission=True,
        )
        latency_ms = max(0, int((self._clock() - started) * 1000))
        return self._receipt_from_dict(
            data, fallback_client_order_id=req.client_order_id, latency_ms=latency_ms
        )

    def modify_order(self, order_id: str, mod: OrderModifyRequest) -> ExecutionReceipt:
        payload: dict[str, Any] = {}
        if mod.has_field("price") and mod.price is not None:
            payload["price"] = float(mod.price)
        if mod.has_field("stop_loss") and mod.stop_loss is not None:
            payload["stopLoss"] = float(mod.stop_loss)
        if mod.has_field("take_profit") and mod.take_profit is not None:
            payload["takeProfit"] = float(mod.take_profit)

        started = self._clock()
        data = self._call(lambda t: t.modify_order(str(order_id), payload), op="modify_order")
        latency_ms = max(0, int((self._clock() - started) * 1000))
        return self._receipt_from_dict(
            data, fallback_broker_order_id=str(order_id), latency_ms=latency_ms
        )

    def cancel_order(self, order_id: str) -> ExecutionReceipt:
        started = self._clock()
        data = self._call(lambda t: t.cancel_order(str(order_id)), op="cancel_order")
        latency_ms = max(0, int((self._clock() - started) * 1000))
        rec = self._receipt_from_dict(
            data if isinstance(data, dict) else {},
            fallback_broker_order_id=str(order_id),
            latency_ms=latency_ms,
        )
        return ExecutionReceipt(
            client_order_id=rec.client_order_id,
            broker_order_id=rec.broker_order_id or str(order_id),
            status="CANCELLED",
            filled_qty=rec.filled_qty,
            avg_fill_price=rec.avg_fill_price,
            commission=rec.commission,
            retcode=0,
            message="cancelled",
            latency_ms=latency_ms,
            raw=rec.raw,
        )

    def close_position(
        self, position_id: str, quantity: float | None = None
    ) -> ExecutionReceipt:
        positions = self.get_positions()
        _, bare = strip_ibkr_symbol(position_id)
        target = next(
            (p for p in positions if p.position_id == position_id or p.symbol == bare),
            None,
        )
        if target is None:
            raise OrderNotFoundError(f"IBKR position '{position_id}' not found.")

        close_qty = target.quantity if quantity is None else float(quantity)
        if not math.isfinite(close_qty) or close_qty <= 0.0:
            raise InvalidQuantityError("Close quantity must be positive.")
        close_qty = min(close_qty, target.quantity)
        close_side = "SELL" if target.side == "LONG" else "BUY"
        cid = f"ibkr-close-{target.symbol}-{int(self._clock() * 1000)}"
        return self.place_order(
            OrderRequest(
                client_order_id=cid,
                symbol=target.position_id,
                side=close_side,  # type: ignore[arg-type]
                order_type="MARKET",
                quantity=close_qty,
                expected_trade_mode=self.trade_mode,
                reduce_only=True,
            )
        )

    def reconcile_order(
        self, client_order_id: str, symbol: str | None = None
    ) -> ExecutionReceipt | None:
        cid = str(client_order_id or "").strip()
        if not cid:
            return None
        try:
            data = self._call(
                lambda t: t.reconcile_order(cid, symbol),
                op="reconcile_order",
            )
        except OrderNotFoundError:
            return None
        if not data or not isinstance(data, dict):
            return None
        return self._receipt_from_dict(data, fallback_client_order_id=cid)


__all__ = [
    "IBKR_CAPABILITIES",
    "IbkrConnector",
    "IbkrContract",
    "IbkrError",
    "IbkrSecType",
    "IbkrTransport",
    "canonical_ibkr_instrument_id",
    "has_ib_async_runtime",
    "is_ibkr_futures_symbol",
    "map_ibkr_error",
    "strip_ibkr_symbol",
]
