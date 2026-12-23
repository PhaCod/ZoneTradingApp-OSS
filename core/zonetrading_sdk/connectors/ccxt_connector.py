"""CCXT multi-exchange execution connector (OKX, Bybit, Bitget, Gate.io)."""

from __future__ import annotations

import logging
import math
import re
import threading
import time
from collections.abc import Callable
from typing import Any, Literal

from zonetrading_sdk.capabilities import ExecutionCapabilities
from zonetrading_sdk.connectors.resilience import (
    ProviderCircuitBreaker,
    WeightAwareRateLimiter,
)
from zonetrading_sdk.errors import (
    AuthExpiredError,
    BrokerUnavailableError,
    CanonicalBrokerError,
    CapabilityUnsupportedError,
    InsufficientMarginError,
    InvalidQuantityError,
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
    OrderSide,
    OrderStatus,
    OrderType,
    PositionSide,
    SymbolSpec,
    TradeMode,
    resolve_underlying,
)

logger = logging.getLogger("ZoneTradingSDK")

SUPPORTED_CCXT_EXCHANGES = frozenset({"okx", "bybit", "bitget", "gate"})
CCXT_EXCHANGE_LABELS: dict[str, str] = {
    "okx": "OKX",
    "bybit": "Bybit",
    "bitget": "Bitget",
    "gate": "Gate.io",
}

CCXT_SPOT_CAPABILITIES = ExecutionCapabilities(
    supports_short=False,
    supports_hedging=False,
    supports_margin=False,
    supports_modify_sl_tp=False,
    supports_partial_close=True,
    supports_limit_orders=True,
    supports_stop_orders=True,
    supports_user_stream_ws=False,
    supports_paper_testnet=True,
    market_hours="24/7",
)

CCXT_FUTURES_CAPABILITIES = ExecutionCapabilities(
    supports_short=True,
    supports_hedging=True,
    supports_margin=True,
    supports_modify_sl_tp=True,
    supports_partial_close=True,
    supports_limit_orders=True,
    supports_stop_orders=True,
    supports_user_stream_ws=False,
    supports_paper_testnet=True,
    market_hours="24/7",
)

_STABLECOINS = frozenset({"USDT", "USDC", "USD", "FDUSD", "BUSD", "DAI"})
_KNOWN_QUOTES = ("USDT", "USDC", "USD", "BTC", "ETH", "EUR")
_SWAP_SUFFIX_RE = re.compile(r"[-_](?:SWAP|PERP)$", re.IGNORECASE)

_STATUS_MAP: dict[str, OrderStatus] = {
    "open": "OPEN",
    "closed": "FILLED",
    "filled": "FILLED",
    "canceled": "CANCELLED",
    "cancelled": "CANCELLED",
    "rejected": "REJECTED",
    "expired": "REJECTED",
}


def _import_ccxt() -> Any:
    try:
        import ccxt  # type: ignore[import-untyped]
    except ImportError as exc:
        raise BrokerUnavailableError(
            "ccxt library is not installed in the Python environment."
        ) from exc
    return ccxt


def _precision_to_step(value: Any, default: float) -> float:
    if value is None or isinstance(value, bool):
        return default
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(num) or num <= 0:
        return default
    # CCXT precision may be tick/step float (0.01) or integer decimal places (e.g. 2) in older modes.
    if isinstance(value, int) and value >= 1:
        return 10.0 ** (-value)
    return num


def _split_compact_pair(compact: str) -> tuple[str, str] | None:
    upper = compact.strip().upper()
    for quote in _KNOWN_QUOTES:
        if upper.endswith(quote) and len(upper) > len(quote):
            return upper[: -len(quote)], quote
    return None


def canonical_ccxt_symbol_segment(raw_symbol: str, market: Literal["spot", "futures"] = "spot") -> str:
    """Convert a raw CCXT symbol (e.g. ``BTC/USDT:USDT``) to a colon-free 3rd InstrumentId segment."""
    text = str(raw_symbol or "").strip()
    if not text:
        return text
    if ":" in text:
        pair, settle = text.split(":", 1)
        if "/" in pair:
            base, quote = pair.split("/", 1)
            if settle.upper() == quote.upper() or market == "futures":
                return f"{base.upper()}-{quote.upper()}-SWAP"
            return f"{base.upper()}-{quote.upper()}-{settle.upper()}"
        return text.replace(":", "-")
    if market == "futures":
        if "/" in text:
            base, quote = text.split("/", 1)
            return f"{base.upper()}-{quote.upper()}-SWAP"
        if _SWAP_SUFFIX_RE.search(text):
            return text.upper()
        split = _split_compact_pair(text)
        if split:
            return f"{split[0]}-{split[1]}-SWAP"
    return text.upper() if "/" not in text else text.upper()


def resolve_ccxt_raw_symbol(
    symbol: str,
    *,
    market: Literal["spot", "futures"] = "spot",
    markets: dict[str, Any] | None = None,
) -> str:
    """Resolve canonical IDs, colon-free swap codes, or compact pairs to CCXT raw symbol."""
    raw = str(symbol or "").strip()
    if not raw:
        raise InvalidQuantityError("Symbol must be non-empty.")

    target_market = market
    body = raw
    parts = raw.split(":", 2)
    if len(parts) == 3 and parts[1].lower() in ("spot", "futures", "swap", "perp"):
        target_market = "futures" if parts[1].lower() != "spot" else "spot"
        body = parts[2]
    elif len(parts) == 2 and parts[0].lower() in ("spot", "futures", "swap", "perp"):
        target_market = "futures" if parts[0].lower() != "spot" else "spot"
        body = parts[1]

    if markets:
        if body in markets:
            return body
        upper_body = body.upper()
        for m_sym, meta in markets.items():
            if not isinstance(meta, dict):
                continue
            m_type = "futures" if (meta.get("swap") or meta.get("future") or meta.get("type") in ("swap", "future")) else "spot"
            if m_type != target_market:
                continue
            m_id = str(meta.get("id") or "").upper()
            base = str(meta.get("base") or "").upper()
            quote = str(meta.get("quote") or "").upper()
            if (
                upper_body == str(m_sym).upper()
                or upper_body == m_id
                or upper_body == f"{base}/{quote}"
                or upper_body == f"{base}{quote}"
                or upper_body == f"{base}-{quote}-SWAP"
                or upper_body == f"{base}-{quote}"
            ):
                return str(meta.get("symbol") or m_sym)

    # Deterministic fallback when markets dict is empty or symbol not yet cached
    if "/" in body and ":" in body:
        return body
    is_swap = target_market == "futures" or bool(_SWAP_SUFFIX_RE.search(body))
    cleaned = _SWAP_SUFFIX_RE.sub("", body.strip())
    if "/" in cleaned:
        base, quote = cleaned.split("/", 1)
        base, quote = base.strip().upper(), quote.strip().upper()
        return f"{base}/{quote}:{quote}" if is_swap else f"{base}/{quote}"
    if "-" in cleaned or "_" in cleaned:
        sep = "-" if "-" in cleaned else "_"
        tokens = [t for t in cleaned.split(sep) if t]
        if len(tokens) >= 2:
            base, quote = tokens[0].upper(), tokens[1].upper()
            return f"{base}/{quote}:{quote}" if is_swap else f"{base}/{quote}"
    pair = _split_compact_pair(cleaned)
    if pair:
        base, quote = pair
        return f"{base}/{quote}:{quote}" if is_swap else f"{base}/{quote}"
    return body


def redact_ccxt_secrets(
    text: str,
    *,
    api_key: str = "",
    api_secret: str = "",
    passphrase: str | None = None,
) -> str:
    redacted = str(text)
    for secret in (api_secret, passphrase or "", api_key):
        if secret:
            redacted = redacted.replace(secret, "[REDACTED]")
    return redacted


def _map_order_status(raw_status: Any, filled: float = 0.0) -> OrderStatus:
    text = str(raw_status or "").strip().lower()
    if text == "open" and filled > 0:
        return "PARTIAL"
    return _STATUS_MAP.get(text, "OPEN")


def _map_order_type(raw_type: Any) -> OrderType:
    text = str(raw_type or "market").strip().upper()
    if text == "LIMIT":
        return "LIMIT"
    if "STOP" in text or "TRIGGER" in text:
        return "STOP"
    return "MARKET"


class CcxtConnector:
    """BrokerConnector implementation backed by CCXT (OKX, Bybit, Bitget, Gate)."""

    def __init__(
        self,
        *,
        exchange_id: str = "okx",
        api_key: str = "",
        api_secret: str = "",
        passphrase: str | None = None,
        account_id: str = "default",
        label: str | None = None,
        market: Literal["spot", "futures"] = "spot",
        testnet: bool = True,
        client: Any | None = None,
        client_factory: Callable[[dict[str, Any]], Any] | None = None,
        timeout_ms: int = 10_000,
        rate_limiter: WeightAwareRateLimiter | None = None,
        circuit_breaker: ProviderCircuitBreaker | None = None,
        clock: Callable[[], float] | None = None,
    ) -> None:
        eid = str(exchange_id or "").strip().lower()
        if eid not in SUPPORTED_CCXT_EXCHANGES:
            raise ValueError(
                f"Unsupported CCXT exchange '{exchange_id}'. Supported: {sorted(SUPPORTED_CCXT_EXCHANGES)}"
            )
        if market not in ("spot", "futures"):
            raise ValueError(f"Unsupported market {market!r}; expected 'spot' or 'futures'.")

        self.provider_id: str = eid
        self.account_id: str = str(account_id or "default")
        self._market: Literal["spot", "futures"] = market
        self._testnet: bool = bool(testnet)
        self._api_key: str = str(api_key or "")
        self._api_secret: str = str(api_secret or "")
        self._passphrase: str | None = str(passphrase) if passphrase else None
        self._timeout_ms: int = max(1000, int(timeout_ms))
        self._clock: Callable[[], float] = clock or time.time

        base_label = CCXT_EXCHANGE_LABELS.get(eid, eid.upper())
        mkt_label = "Futures" if market == "futures" else "Spot"
        self.label: str = label or f"{base_label} {mkt_label}{' Demo' if self._testnet else ''}"
        self.trade_mode: TradeMode = "DEMO" if self._testnet else "REAL"

        self._client: Any | None = client
        self._client_factory = client_factory
        self._sandbox_configured = False
        self._connected = False
        self._lock = threading.RLock()
        self._markets_cache: dict[str, Any] = {}
        self._symbol_specs: dict[str, SymbolSpec] = {}
        self._order_symbols: dict[str, str] = {}

        self.rate_limiter = rate_limiter or WeightAwareRateLimiter(
            self.provider_id, weight_limit_per_min=1200
        )
        self.circuit_breaker = circuit_breaker or ProviderCircuitBreaker(self.provider_id)

        if self._client is not None:
            self._configure_client_sandbox(self._client)

    def __repr__(self) -> str:
        return (
            f"CcxtConnector(provider_id={self.provider_id!r}, "
            f"account_id={self.account_id!r}, market={self._market!r}, "
            f"testnet={self._testnet!r}, trade_mode={self.trade_mode!r})"
        )

    def capabilities(self) -> ExecutionCapabilities:
        if self._market == "futures":
            return CCXT_FUTURES_CAPABILITIES
        return CCXT_SPOT_CAPABILITIES

    def _redact(self, text: str) -> str:
        return redact_ccxt_secrets(
            text,
            api_key=self._api_key,
            api_secret=self._api_secret,
            passphrase=self._passphrase,
        )

    def _configure_client_sandbox(self, client: Any) -> None:
        if self._sandbox_configured:
            return
        if self._testnet:
            if hasattr(client, "set_sandbox_mode"):
                try:
                    client.set_sandbox_mode(True)
                except Exception:
                    pass
            if self.provider_id == "okx":
                headers = getattr(client, "headers", None)
                if isinstance(headers, dict):
                    headers["x-simulated-trading"] = "1"
                else:
                    try:
                        setattr(client, "headers", {"x-simulated-trading": "1"})
                    except Exception:
                        pass
        self._sandbox_configured = True

    def _get_client(self) -> Any:
        with self._lock:
            if self._client is not None:
                self._configure_client_sandbox(self._client)
                return self._client

            config: dict[str, Any] = {
                "apiKey": self._api_key,
                "secret": self._api_secret,
                "enableRateLimit": True,
                "timeout": self._timeout_ms,
                "options": {
                    "defaultType": "swap" if self._market == "futures" else "spot"
                },
            }
            if self._passphrase:
                config["password"] = self._passphrase
            if self.provider_id == "okx" and self._testnet:
                config["headers"] = {"x-simulated-trading": "1"}

            if self._client_factory is not None:
                client = self._client_factory(config)
            else:
                ccxt = _import_ccxt()
                cls = getattr(ccxt, self.provider_id)
                client = cls(config)

            self._client = client
            self._configure_client_sandbox(client)
            return client

    def _map_ccxt_error(
        self,
        exc: Exception,
        *,
        is_order_submission: bool = False,
    ) -> CanonicalBrokerError:
        if isinstance(exc, CanonicalBrokerError):
            return exc

        msg = self._redact(str(exc) or type(exc).__name__)
        extra: dict[str, Any] = {
            "providerId": self.provider_id,
            "ccxtError": type(exc).__name__,
        }

        try:
            ccxt = _import_ccxt()
            rate_limit_types = tuple(
                t for t in (getattr(ccxt, "RateLimitExceeded", None), getattr(ccxt, "DDoSProtection", None)) if t
            )
            auth_types = tuple(
                t for t in (getattr(ccxt, "AuthenticationError", None), getattr(ccxt, "PermissionDenied", None)) if t
            )
            insufficient_type = getattr(ccxt, "InsufficientFunds", None)
            not_found_type = getattr(ccxt, "OrderNotFound", None)
            invalid_order_type = getattr(ccxt, "InvalidOrder", None)
            bad_symbol_type = getattr(ccxt, "BadSymbol", None)
            not_supported_type = getattr(ccxt, "NotSupported", None)
            network_types = tuple(
                t
                for t in (
                    getattr(ccxt, "RequestTimeout", None),
                    getattr(ccxt, "NetworkError", None),
                    getattr(ccxt, "ExchangeNotAvailable", None),
                )
                if t
            )
        except Exception:
            rate_limit_types = ()
            auth_types = ()
            insufficient_type = None
            not_found_type = None
            invalid_order_type = None
            bad_symbol_type = None
            not_supported_type = None
            network_types = ()

        # Order matters: RateLimitExceeded < NetworkError; OrderNotFound < InvalidOrder; PermissionDenied < AuthenticationError.
        if rate_limit_types and isinstance(exc, rate_limit_types):
            return RateLimitedError(msg, retry_after=1.0, extra=extra)
        if insufficient_type and isinstance(exc, insufficient_type):
            return InsufficientMarginError(msg, extra=extra)
        if auth_types and isinstance(exc, auth_types):
            return AuthExpiredError(msg, extra=extra)
        if not_found_type and isinstance(exc, not_found_type):
            return OrderNotFoundError(msg, extra=extra)
        if not_supported_type and isinstance(exc, not_supported_type):
            return CapabilityUnsupportedError(msg, extra=extra)
        if (invalid_order_type and isinstance(exc, invalid_order_type)) or (
            bad_symbol_type and isinstance(exc, bad_symbol_type)
        ):
            lower = msg.lower()
            if any(tok in lower for tok in ("stop", "sl ", "tp ", "trigger", "too close")):
                return StopsTooCloseError(msg, extra=extra)
            return InvalidQuantityError(msg, extra=extra)
        if (network_types and isinstance(exc, network_types)) or isinstance(
            exc, (TimeoutError, ConnectionError, OSError)
        ):
            if is_order_submission:
                return OrderUnknownError(msg, extra=extra)
            return BrokerUnavailableError(msg, extra=extra)

        lower = msg.lower()
        if "rate limit" in lower or "429" in lower or "too many request" in lower:
            return RateLimitedError(msg, retry_after=1.0, extra=extra)
        if "insufficient" in lower or "margin" in lower:
            return InsufficientMarginError(msg, extra=extra)
        if "auth" in lower or "invalid key" in lower or "signature" in lower or "passphrase" in lower:
            return AuthExpiredError(msg, extra=extra)
        if "not found" in lower:
            return OrderNotFoundError(msg, extra=extra)
        if is_order_submission and ("timeout" in lower or "network" in lower):
            return OrderUnknownError(msg, extra=extra)
        return CanonicalBrokerError(msg, code="CCXT_ERROR", status_code=502, extra=extra)

    def _call(
        self,
        fn: Callable[[], Any],
        *,
        weight: int = 1,
        is_order_submission: bool = False,
        require_auth: bool = False,
    ) -> Any:
        if require_auth and self._client is None and (not self._api_key or not self._api_secret):
            raise AuthExpiredError(f"{self.label} API credentials are not configured.")
        self.circuit_breaker.before_call()
        self.rate_limiter.acquire(weight)
        try:
            result = fn()
        except Exception as exc:
            mapped = self._map_ccxt_error(exc, is_order_submission=is_order_submission)
            if isinstance(mapped, RateLimitedError):
                self.rate_limiter.observe_headers(
                    {"Retry-After": str(mapped.retry_after or 1.0)},
                    status_code=429,
                )
            if isinstance(mapped, (BrokerUnavailableError, OrderUnknownError)):
                self.circuit_breaker.record_failure()
            raise mapped from exc
        self.circuit_breaker.record_success()
        return result

    def _ensure_markets(self) -> dict[str, Any]:
        with self._lock:
            if self._markets_cache:
                return self._markets_cache
        client = self._get_client()
        existing = getattr(client, "markets", None)
        if isinstance(existing, dict) and existing:
            with self._lock:
                self._markets_cache = dict(existing)
            return self._markets_cache
        if hasattr(client, "load_markets"):
            loaded = self._call(lambda: client.load_markets())
            if isinstance(loaded, dict):
                with self._lock:
                    self._markets_cache = dict(loaded)
                return self._markets_cache
        return {}

    def _resolve_raw_symbol(self, symbol: str) -> str:
        markets = self._ensure_markets()
        return resolve_ccxt_raw_symbol(symbol, market=self._market, markets=markets)

    def to_instrument_spec(self, symbol: str) -> InstrumentSpec:
        """Build 3-layer ``InstrumentSpec`` keeping colon-free 3rd segment & CCXT raw_symbol."""
        raw_symbol = self._resolve_raw_symbol(symbol)
        spec = self.get_symbol_spec(symbol)
        seg = canonical_ccxt_symbol_segment(raw_symbol, self._market)
        iid = InstrumentId(self.provider_id, self._market, seg)
        return InstrumentSpec(
            instrument_id=iid,
            raw_symbol=raw_symbol,
            underlying=resolve_underlying(seg),
            tick_size=spec.tick_size,
            min_lot=spec.min_qty,
            lot_step=spec.qty_step,
            contract_size=spec.contract_size,
            quote_currency=spec.quote_currency,
            market_hours="24/7",
        )

    def connect(self) -> None:
        self._ensure_markets()
        with self._lock:
            self._connected = True

    def disconnect(self) -> None:
        with self._lock:
            self._connected = False

    def health(self) -> dict[str, Any]:
        return {
            "ok": self._connected,
            "status": "connected" if self._connected else "disconnected",
            "providerId": self.provider_id,
            "accountId": self.account_id,
            "tradeMode": self.trade_mode,
            "market": self._market,
            "testnet": self._testnet,
            "circuitBreaker": self.circuit_breaker.snapshot(),
            "rateLimiter": self.rate_limiter.snapshot(),
        }

    def _fetch_spot_prices_usdt(self, assets: list[str]) -> dict[str, float]:
        client = self._get_client()
        prices: dict[str, float] = {}
        needed: list[str] = []
        for asset in assets:
            ccy = str(asset or "").strip().upper()
            if not ccy:
                continue
            if ccy in _STABLECOINS:
                prices[ccy] = 1.0
            else:
                needed.append(ccy)
        if not needed:
            return prices
        for ccy in needed:
            pair = f"{ccy}/USDT"
            try:
                ticker = self._call(lambda p=pair: client.fetch_ticker(p))
                if isinstance(ticker, dict):
                    px = float(ticker.get("last") or ticker.get("close") or ticker.get("bid") or 0.0)
                    prices[ccy] = px if px > 0 else 0.0
            except Exception:
                prices.setdefault(ccy, 0.0)
        return prices

    def get_account_snapshot(self) -> AccountSnapshot:
        client = self._get_client()
        bal = self._call(lambda: client.fetch_balance(), require_auth=True)
        now_ms = int(self._clock() * 1000)
        if not isinstance(bal, dict):
            raise BrokerUnavailableError(f"{self.label} returned invalid balance payload.")

        total_map = bal.get("total") if isinstance(bal.get("total"), dict) else {}
        free_map = bal.get("free") if isinstance(bal.get("free"), dict) else {}
        used_map = bal.get("used") if isinstance(bal.get("used"), dict) else {}

        if self._market == "futures":
            usdt_total = float(total_map.get("USDT") or bal.get("USDT", {}).get("total", 0.0) or 0.0)
            usdt_free = float(free_map.get("USDT") or bal.get("USDT", {}).get("free", 0.0) or 0.0)
            usdt_used = float(used_map.get("USDT") or bal.get("USDT", {}).get("used", 0.0) or 0.0)
            if usdt_total == 0.0 and isinstance(total_map, dict):
                for ccy in ("USDC", "USD"):
                    if float(total_map.get(ccy) or 0.0) > 0:
                        usdt_total = float(total_map.get(ccy) or 0.0)
                        usdt_free = float(free_map.get(ccy) or 0.0)
                        usdt_used = float(used_map.get(ccy) or 0.0)
                        break
            unrealized = 0.0
            try:
                for pos in self.get_positions():
                    unrealized += pos.unrealized_pnl
            except Exception:
                pass
            equity = usdt_total + unrealized
            return AccountSnapshot(
                provider_id=self.provider_id,
                account_id=self.account_id,
                trade_mode=self.trade_mode,
                currency="USDT",
                balance=usdt_total,
                equity=equity,
                margin=usdt_used,
                free_margin=usdt_free if usdt_free > 0 else max(0.0, equity - usdt_used),
                unrealized_pnl=unrealized,
                leverage=1,
                trading_allowed=True,
                as_of_ms=int(bal.get("timestamp") or now_ms),
            )

        stable_free = 0.0
        stable_used = 0.0
        non_stable: list[tuple[str, float, float]] = []
        for asset, raw_tot in total_map.items():
            ccy = str(asset).upper()
            tot = float(raw_tot or 0.0)
            free_q = float(free_map.get(asset, tot) or 0.0)
            used_q = float(used_map.get(asset, max(0.0, tot - free_q)) or 0.0)
            if tot <= 1e-12:
                continue
            if ccy in _STABLECOINS:
                stable_free += free_q
                stable_used += used_q
            else:
                non_stable.append((ccy, free_q, used_q))

        prices = self._fetch_spot_prices_usdt([a for a, _, _ in non_stable])
        coin_equity = sum((f + u) * prices.get(a, 0.0) for a, f, u in non_stable)
        stable_total = stable_free + stable_used
        total_equity = stable_total + coin_equity
        return AccountSnapshot(
            provider_id=self.provider_id,
            account_id=self.account_id,
            trade_mode=self.trade_mode,
            currency="USDT",
            balance=stable_total,
            equity=total_equity,
            margin=stable_used,
            free_margin=stable_free,
            unrealized_pnl=0.0,
            leverage=1,
            trading_allowed=True,
            as_of_ms=int(bal.get("timestamp") or now_ms),
        )

    def get_positions(self) -> list[CanonicalPosition]:
        client = self._get_client()
        if self._market == "futures":
            rows = self._call(lambda: client.fetch_positions(), require_auth=True)
            positions: list[CanonicalPosition] = []
            for row in rows if isinstance(rows, list) else []:
                if not isinstance(row, dict):
                    continue
                contracts = float(row.get("contracts") or 0.0)
                if abs(contracts) <= 1e-12:
                    continue
                raw_sym = str(row.get("symbol") or "")
                canon_sym = canonical_ccxt_symbol_segment(raw_sym, "futures")
                side_raw = str(row.get("side") or ("long" if contracts > 0 else "short")).upper()
                side: PositionSide = "SHORT" if side_raw == "SHORT" else "LONG"
                entry = float(row.get("entryPrice") or 0.0)
                mark = float(row.get("markPrice") or entry)
                positions.append(
                    CanonicalPosition(
                        position_id=f"{canon_sym}:{side}",
                        symbol=canon_sym,
                        side=side,
                        quantity=abs(contracts),
                        entry_price=entry,
                        current_price=mark,
                        stop_loss=None,
                        take_profit=None,
                        unrealized_pnl=float(row.get("unrealizedPnl") or 0.0),
                        opened_at_ms=int(row.get("timestamp") or 0),
                        extra={
                            "rawSymbol": raw_sym,
                            "leverage": float(row.get("leverage") or 1.0),
                            "marginMode": str(row.get("marginMode") or "cross"),
                            "liquidationPrice": float(row.get("liquidationPrice") or 0.0),
                        },
                    )
                )
            return positions

        bal = self._call(lambda: client.fetch_balance(), require_auth=True)
        total_map = bal.get("total") if isinstance(bal, dict) and isinstance(bal.get("total"), dict) else {}
        free_map = bal.get("free") if isinstance(bal, dict) and isinstance(bal.get("free"), dict) else {}
        used_map = bal.get("used") if isinstance(bal, dict) and isinstance(bal.get("used"), dict) else {}
        raw_items: list[tuple[str, float, float]] = []
        for asset, raw_tot in total_map.items():
            ccy = str(asset).upper()
            if ccy in _STABLECOINS:
                continue
            tot = float(raw_tot or 0.0)
            if tot <= 1e-12:
                continue
            free_q = float(free_map.get(asset, tot) or 0.0)
            used_q = float(used_map.get(asset, max(0.0, tot - free_q)) or 0.0)
            raw_items.append((ccy, free_q, used_q))

        prices = self._fetch_spot_prices_usdt([a for a, _, _ in raw_items])
        positions = []
        for ccy, free_q, used_q in raw_items:
            qty = free_q + used_q
            sym = f"{ccy}/USDT"
            positions.append(
                CanonicalPosition(
                    position_id=f"{sym}:SPOT",
                    symbol=sym,
                    side="LONG",
                    quantity=qty,
                    entry_price=0.0,
                    current_price=prices.get(ccy, 0.0),
                    stop_loss=None,
                    take_profit=None,
                    unrealized_pnl=0.0,
                    extra={"asset": ccy, "freeQty": free_q, "lockedQty": used_q},
                )
            )
        return positions

    def _to_canonical_order(self, row: dict[str, Any]) -> CanonicalOrder:
        oid = str(row.get("id") or "")
        raw_sym = str(row.get("symbol") or "")
        if oid and raw_sym:
            self._order_symbols[oid] = raw_sym
        cid = row.get("clientOrderId")
        if cid and raw_sym:
            self._order_symbols[str(cid)] = raw_sym
        filled = float(row.get("filled") or 0.0)
        qty = float(row.get("amount") or 0.0)
        px = row.get("price")
        price_val = float(px) if px is not None and float(px) > 0 else None
        sl = row.get("stopLossPrice")
        tp = row.get("takeProfitPrice")
        ts = int(row.get("timestamp") or 0)
        last_ts = int(row.get("lastUpdateTimestamp") or row.get("lastTradeTimestamp") or ts)
        return CanonicalOrder(
            order_id=oid,
            client_order_id=str(cid) if cid else None,
            symbol=canonical_ccxt_symbol_segment(raw_sym, self._market) if raw_sym else "",
            side=str(row.get("side") or "buy").upper(),  # type: ignore[arg-type]
            order_type=_map_order_type(row.get("type")),
            quantity=qty,
            filled_quantity=filled,
            price=price_val,
            stop_loss=float(sl) if sl is not None else None,
            take_profit=float(tp) if tp is not None else None,
            status=_map_order_status(row.get("status"), filled=filled),
            created_at_ms=ts,
            updated_at_ms=last_ts,
        )

    def get_open_orders(self) -> list[CanonicalOrder]:
        client = self._get_client()
        rows = self._call(lambda: client.fetch_open_orders(), require_auth=True)
        return [
            self._to_canonical_order(row)
            for row in (rows if isinstance(rows, list) else [])
            if isinstance(row, dict)
        ]

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        raw_sym = self._resolve_raw_symbol(symbol)
        if raw_sym in self._symbol_specs:
            return self._symbol_specs[raw_sym]

        markets = self._ensure_markets()
        market_info = markets.get(raw_sym)
        if market_info is None:
            client = self._get_client()
            if hasattr(client, "market"):
                try:
                    market_info = client.market(raw_sym)
                except Exception:
                    market_info = None

        min_qty: float | None = None
        qty_step: float | None = None
        max_qty = 100_000.0
        tick_size = 0.01
        contract_size = 1.0
        quote_ccy = "USDT"
        if isinstance(market_info, dict):
            precision = market_info.get("precision") or {}
            limits = market_info.get("limits") or {}
            amt_limits = limits.get("amount") or {}
            parsed_step = _precision_to_step(precision.get("amount"), 0.0)
            if parsed_step > 0.0:
                qty_step = parsed_step
            raw_min = amt_limits.get("min")
            if raw_min is not None and float(raw_min) > 0.0:
                min_qty = float(raw_min)
            elif qty_step is not None and qty_step > 0.0:
                min_qty = qty_step
            if amt_limits.get("max") is not None:
                max_qty = float(amt_limits["max"])
            tick_size = _precision_to_step(precision.get("price"), tick_size)
            if market_info.get("contractSize") is not None:
                contract_size = float(market_info["contractSize"] or 1.0)
            quote_ccy = str(market_info.get("quote") or "USDT").upper()
        if qty_step is None or qty_step <= 0.0 or min_qty is None or min_qty <= 0.0:
            if self.trade_mode == "REAL":
                raise InvalidQuantityError(
                    f"{self.label} load_markets() missing valid amount precision/min limit for live symbol '{raw_sym}'."
                )
            qty_step = 0.001 if (qty_step is None or qty_step <= 0.0) else qty_step
            min_qty = 0.001 if (min_qty is None or min_qty <= 0.0) else min_qty

        spec = SymbolSpec(
            symbol=canonical_ccxt_symbol_segment(raw_sym, self._market),
            min_qty=min_qty,
            qty_step=qty_step,
            max_qty=max_qty,
            tick_size=tick_size,
            contract_size=contract_size,
            quote_currency=quote_ccy,
        )
        self._symbol_specs[raw_sym] = spec
        return spec

    def _receipt_from_order(
        self,
        data: dict[str, Any],
        *,
        fallback_client_order_id: str = "",
        latency_ms: int = 0,
    ) -> ExecutionReceipt:
        broker_order_id = str(data.get("id") or "")
        client_order_id = str(data.get("clientOrderId") or fallback_client_order_id)
        raw_sym = str(data.get("symbol") or "")
        if broker_order_id and raw_sym:
            self._order_symbols[broker_order_id] = raw_sym
        if client_order_id and raw_sym:
            self._order_symbols[client_order_id] = raw_sym

        filled_qty = float(data.get("filled") or 0.0)
        avg_price = float(data.get("average") or data.get("price") or 0.0)
        fee = data.get("fee")
        commission = float(fee.get("cost") or 0.0) if isinstance(fee, dict) else 0.0
        return ExecutionReceipt(
            client_order_id=client_order_id,
            broker_order_id=broker_order_id,
            status=_map_order_status(data.get("status"), filled=filled_qty),
            filled_qty=filled_qty,
            avg_fill_price=avg_price,
            commission=commission,
            retcode=0,
            message=str(data.get("status") or ""),
            latency_ms=latency_ms,
            raw=data,
        )

    def place_order(self, req: OrderRequest) -> ExecutionReceipt:
        if req.side == "SELL" and not self.capabilities().supports_short and not req.reduce_only:
            # Spot allows selling spot holdings or rejecting if no position; exchange enforces balance.
            pass
        raw_sym = self._resolve_raw_symbol(req.symbol)
        if self.trade_mode == "REAL":
            # Ensure real load_markets() precision/limits are loaded before live submission
            self.get_symbol_spec(raw_sym)
        client = self._get_client()
        started = time.perf_counter()

        ccxt_type = "market"
        price: float | None = None
        params: dict[str, Any] = {"clientOrderId": req.client_order_id}
        if req.order_type == "LIMIT":
            if req.price is None:
                raise InvalidQuantityError("LIMIT order requires a price.")
            ccxt_type = "limit"
            price = float(req.price)
        elif req.order_type == "STOP":
            if req.price is None:
                raise InvalidQuantityError("STOP order requires a trigger price.")
            ccxt_type = "market"
            params["triggerPrice"] = float(req.price)
            params["stopPrice"] = float(req.price)

        if req.reduce_only and self._market == "futures":
            params["reduceOnly"] = True
        if req.stop_loss is not None:
            params["stopLossPrice"] = float(req.stop_loss)
        if req.take_profit is not None:
            params["takeProfitPrice"] = float(req.take_profit)

        side: str = req.side.lower()
        data = self._call(
            lambda: client.create_order(
                raw_sym, ccxt_type, side, float(req.quantity), price, params
            ),
            is_order_submission=True,
            require_auth=True,
        )
        if not isinstance(data, dict):
            raise OrderUnknownError(f"{self.label} returned non-dict order response.")
        latency_ms = int(round((time.perf_counter() - started) * 1000.0))
        return self._receipt_from_order(
            data, fallback_client_order_id=req.client_order_id, latency_ms=latency_ms
        )

    def _resolve_order_symbol(self, order_id: str) -> str | None:
        sym = self._order_symbols.get(order_id)
        if sym:
            return sym
        for order in self.get_open_orders():
            if order.order_id == order_id:
                return self._order_symbols.get(order_id) or self._resolve_raw_symbol(order.symbol)
        return None

    def modify_order(
        self, order_id: str, mod: OrderModifyRequest
    ) -> ExecutionReceipt:
        if not self.capabilities().supports_modify_sl_tp:
            raise CapabilityUnsupportedError(
                f"{self.label} does not support modifying orders in {self._market} mode."
            )
        client = self._get_client()
        raw_sym = self._resolve_order_symbol(order_id)
        if not raw_sym:
            raise OrderNotFoundError(f"Order '{order_id}' not found on {self.label}.")

        params: dict[str, Any] = {}
        if mod.has_field("stop_loss") and mod.stop_loss is not None:
            params["stopLossPrice"] = float(mod.stop_loss)
        if mod.has_field("take_profit") and mod.take_profit is not None:
            params["takeProfitPrice"] = float(mod.take_profit)
        new_price = float(mod.price) if (mod.has_field("price") and mod.price is not None) else None

        started = time.perf_counter()
        data = self._call(
            lambda: client.edit_order(order_id, raw_sym, "limit", None, None, new_price, params),
            require_auth=True,
        )
        if not isinstance(data, dict):
            raise BrokerUnavailableError(f"{self.label} returned invalid modify response.")
        latency_ms = int(round((time.perf_counter() - started) * 1000.0))
        return self._receipt_from_order(data, latency_ms=latency_ms)

    def cancel_order(self, order_id: str) -> ExecutionReceipt:
        client = self._get_client()
        raw_sym = self._resolve_order_symbol(order_id)
        started = time.perf_counter()
        data = self._call(
            lambda: client.cancel_order(order_id, raw_sym),
            require_auth=True,
        )
        latency_ms = int(round((time.perf_counter() - started) * 1000.0))
        if isinstance(data, dict):
            receipt = self._receipt_from_order(data, latency_ms=latency_ms)
            if receipt.status != "CANCELLED":
                return ExecutionReceipt(
                    client_order_id=receipt.client_order_id,
                    broker_order_id=receipt.broker_order_id or order_id,
                    status="CANCELLED",
                    filled_qty=receipt.filled_qty,
                    avg_fill_price=receipt.avg_fill_price,
                    commission=receipt.commission,
                    latency_ms=latency_ms,
                    raw=data,
                )
            return receipt
        return ExecutionReceipt(
            client_order_id="",
            broker_order_id=order_id,
            status="CANCELLED",
            filled_qty=0.0,
            avg_fill_price=0.0,
            latency_ms=latency_ms,
        )

    def close_position(
        self, position_id: str, quantity: float | None = None
    ) -> ExecutionReceipt:
        positions = self.get_positions()
        target = next((p for p in positions if p.position_id == position_id), None)
        if target is None and ":" in position_id:
            sym_part = position_id.split(":", 1)[0]
            target = next((p for p in positions if p.symbol == sym_part), None)
        if target is None:
            raise OrderNotFoundError(
                f"Position '{position_id}' not found on {self.label}."
            )

        close_qty = float(quantity) if quantity is not None else target.quantity
        if close_qty <= 0 or close_qty > target.quantity + 1e-9:
            raise InvalidQuantityError(
                f"Close quantity {close_qty} exceeds open position {target.quantity}."
            )
        close_side: OrderSide = "SELL" if target.side == "LONG" else "BUY"
        raw_sym = str(target.extra.get("rawSymbol") or self._resolve_raw_symbol(target.symbol))
        cid = f"close-{int(self._clock() * 1000)}"
        return self.place_order(
            OrderRequest(
                client_order_id=cid,
                symbol=raw_sym,
                side=close_side,
                order_type="MARKET",
                quantity=close_qty,
                expected_trade_mode=self.trade_mode,
                reduce_only=True,
            )
        )

    def reconcile_order(
        self, client_order_id: str, symbol: str | None = None
    ) -> ExecutionReceipt | None:
        client = self._get_client()
        raw_sym = (
            self._resolve_raw_symbol(symbol)
            if symbol
            else self._order_symbols.get(client_order_id)
        )

        candidates: list[dict[str, Any]] = []
        for fn_name in ("fetch_open_orders", "fetch_closed_orders", "fetch_orders"):
            fn = getattr(client, fn_name, None)
            if fn is None:
                continue
            try:
                rows = self._call(lambda f=fn: f(raw_sym), require_auth=True)
                if isinstance(rows, list):
                    candidates.extend(r for r in rows if isinstance(r, dict))
            except (CapabilityUnsupportedError, OrderNotFoundError):
                continue
            except CanonicalBrokerError:
                raise

        for row in candidates:
            info = row.get("info") if isinstance(row.get("info"), dict) else {}
            row_cid = (
                row.get("clientOrderId")
                or info.get("clOrdId")
                or info.get("orderLinkId")
                or info.get("clientOid")
            )
            if str(row_cid or "") == client_order_id:
                return self._receipt_from_order(
                    row, fallback_client_order_id=client_order_id
                )
        return None


__all__ = [
    "CCXT_EXCHANGE_LABELS",
    "CCXT_FUTURES_CAPABILITIES",
    "CCXT_SPOT_CAPABILITIES",
    "CcxtConnector",
    "SUPPORTED_CCXT_EXCHANGES",
    "canonical_ccxt_symbol_segment",
    "redact_ccxt_secrets",
    "resolve_ccxt_raw_symbol",
]
