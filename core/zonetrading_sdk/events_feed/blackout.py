"""News-Blackout Risk Filter for macro, corporate, and news calendar events."""

from __future__ import annotations

import re
import time
from dataclasses import dataclass
from typing import Any

from zonetrading_sdk.events_feed.models import (
    EventImpact,
    MarketEvent,
    normalize_event_impact,
)
from zonetrading_sdk.events_feed.store import EventFeedStore

_KNOWN_CURRENCIES_AND_METALS: frozenset[str] = frozenset(
    {
        "USD",
        "EUR",
        "GBP",
        "JPY",
        "CHF",
        "AUD",
        "NZD",
        "CAD",
        "CNH",
        "CNY",
        "HKD",
        "SGD",
        "SEK",
        "NOK",
        "DKK",
        "VND",
        "KRW",
        "INR",
        "THB",
        "TRY",
        "MXN",
        "ZAR",
        "PLN",
        "CZK",
        "HUF",
        "BRL",
        "XAU",
        "XAG",
        "XPT",
        "XPD",
    }
)

_PROVIDER_DEFAULT_QUOTE_CCY: dict[str, str] = {
    "dnse": "VND",
    "ssi": "VND",
    "vn-stock": "VND",
    "vn-dnse": "VND",
    "vn-ssi": "VND",
    "vndirect": "VND",
    "hsc": "VND",
    "alpaca": "USD",
    "ibkr-us": "USD",
}

_CRYPTO_QUOTE_SUFFIXES: tuple[str, ...] = (
    "USDT",
    "USDC",
    "BUSD",
    "FDUSD",
    "TUSD",
    "USD",
    "BTC",
    "ETH",
    "EUR",
    "GBP",
    "JPY",
    "VND",
)

_BROKER_SUFFIX_RE = re.compile(
    r"(?:[-_]?SWAP|[-_]?PERP|\.(?:RAW|PRO|ECN|STD|MICRO|M|A|C))$",
    re.IGNORECASE,
)


def extract_symbol_tokens(symbol: str) -> tuple[str, ...]:
    """Extract normalized matching currency and ticker tokens from a trading symbol.

    Examples:
        - ``"XAUUSD"`` -> ``("XAUUSD", "XAU", "USD")``
        - ``"EURUSD"`` -> ``("EURUSD", "EUR", "USD")``
        - ``"dnse:stock:VNM"`` -> ``("DNSE:STOCK:VNM", "VNM", "VND")``
        - ``"alpaca:stock:AAPL"`` -> ``("ALPACA:STOCK:AAPL", "AAPL", "USD")``
        - ``"okx:futures:BTC-USDT-SWAP"`` -> ``("OKX:FUTURES:BTC-USDT-SWAP", "BTC-USDT-SWAP", "BTC", "USDT", "USD")``
    """
    raw = str(symbol or "").strip()
    if not raw:
        return ()

    tokens: list[str] = []

    def _add(tok: str) -> None:
        clean = tok.strip().upper()
        if clean and clean not in tokens:
            tokens.append(clean)

    _add(raw)

    parts = raw.split(":", 2)
    provider = ""
    market = ""
    instrument = raw
    if len(parts) == 3:
        provider, market, instrument = parts[0].lower(), parts[1].lower(), parts[2]
    elif len(parts) == 2:
        provider, instrument = parts[0].lower(), parts[1]

    _add(instrument)

    # Strip MT5 lowercase single-letter broker suffix like XAUUSDc, EURUSDm
    stripped = instrument.strip()
    if len(stripped) > 4 and stripped[-1] in ("c", "m", "i") and stripped[-2].isupper():
        stripped = stripped[:-1]
    stripped = _BROKER_SUFFIX_RE.sub("", stripped)
    _add(stripped)

    # Handle delimited pairs such as BTC/USDT, EUR/USD, BTC-USDT
    upper_stripped = stripped.upper()
    if "/" in upper_stripped or "-" in upper_stripped:
        segments = [seg for seg in re.split(r"[/-]+", upper_stripped) if seg]
        for seg in segments:
            _add(seg)
            if seg in {"USDT", "USDC", "BUSD", "FDUSD", "TUSD"}:
                _add("USD")
        compact = "".join(segments)
        _add(compact)
    else:
        compact = upper_stripped

    # 6-letter FX / metals pairs e.g. XAUUSD, EURUSD, USDJPY
    if len(compact) == 6 and compact.isalpha():
        left, right = compact[:3], compact[3:]
        if left in _KNOWN_CURRENCIES_AND_METALS or right in _KNOWN_CURRENCIES_AND_METALS:
            _add(left)
            _add(right)

    # Crypto/FX quote suffix splitting e.g. BTCUSDT -> BTC, USDT, USD
    for suffix in _CRYPTO_QUOTE_SUFFIXES:
        if compact.endswith(suffix) and len(compact) > len(suffix) + 1:
            base = compact[: -len(suffix)]
            _add(base)
            _add(suffix)
            if suffix in {"USDT", "USDC", "BUSD", "FDUSD", "TUSD"}:
                _add("USD")
            break

    # Provider / market quote currency inference (e.g., dnse:stock:VNM -> VND, alpaca:stock:AAPL -> USD)
    provider_base = provider.split("-", 1)[0] if provider.startswith("mt5-") else provider
    default_ccy = _PROVIDER_DEFAULT_QUOTE_CCY.get(provider_base)
    if default_ccy:
        _add(default_ccy)
    elif market in {"us_stock", "us_equity"}:
        _add("USD")
    elif market in {"vn_stock"}:
        _add("VND")

    return tuple(tokens)


@dataclass(frozen=True)
class NewsBlackoutConfig:
    """Configuration for ``NewsBlackoutFilter``."""

    enabled: bool = True
    minutes_before: int = 15
    minutes_after: int = 15
    min_impact: EventImpact = "HIGH"

    def __post_init__(self) -> None:
        if self.minutes_before < 0 or self.minutes_after < 0:
            raise ValueError("minutes_before and minutes_after must be >= 0.")
        object.__setattr__(self, "min_impact", normalize_event_impact(self.min_impact))


@dataclass(frozen=True)
class BlackoutDecision:
    """Result of evaluating an order against ``NewsBlackoutFilter``."""

    blocked: bool
    reason: str = ""
    symbol: str = ""
    matched_tokens: tuple[str, ...] = ()
    blocking_events: tuple[MarketEvent, ...] = ()
    now_sec: int = 0
    reduce_only: bool = False

    def payload(self) -> dict[str, Any]:
        return {
            "blocked": self.blocked,
            "reason": self.reason,
            "symbol": self.symbol,
            "matchedTokens": list(self.matched_tokens),
            "blockingEvents": [ev.payload() for ev in self.blocking_events],
            "nowSec": self.now_sec,
            "reduceOnly": self.reduce_only,
        }


class NewsBlackoutFilter:
    """Blocks new risk-increasing entries during configured event blackout windows.

    ``reduce_only=True`` orders are ALWAYS permitted regardless of active events.
    """

    def __init__(
        self,
        store: EventFeedStore,
        config: NewsBlackoutConfig | None = None,
    ) -> None:
        self.store = store
        self.config = config or NewsBlackoutConfig()

    def check_order(
        self,
        symbol: str,
        *,
        now_sec: int | None = None,
        reduce_only: bool = False,
    ) -> BlackoutDecision:
        ts_now = int(time.time()) if now_sec is None else int(now_sec)
        tokens = extract_symbol_tokens(symbol)

        if reduce_only:
            return BlackoutDecision(
                blocked=False,
                reason="reduce_only_bypass",
                symbol=symbol,
                matched_tokens=tokens,
                blocking_events=(),
                now_sec=ts_now,
                reduce_only=True,
            )

        if not self.config.enabled:
            return BlackoutDecision(
                blocked=False,
                reason="disabled",
                symbol=symbol,
                matched_tokens=tokens,
                blocking_events=(),
                now_sec=ts_now,
                reduce_only=False,
            )

        if not tokens:
            return BlackoutDecision(
                blocked=False,
                reason="no_symbol_tokens",
                symbol=symbol,
                matched_tokens=(),
                blocking_events=(),
                now_sec=ts_now,
                reduce_only=False,
            )

        # An event at S blocks orders when S - before*60 <= now <= S + after*60,
        # which is equivalent to now - after*60 <= S <= now + before*60.
        query_from_sec = ts_now - int(self.config.minutes_after) * 60
        query_to_sec = ts_now + int(self.config.minutes_before) * 60

        matching = self.store.query(
            from_sec=query_from_sec,
            to_sec=query_to_sec,
            min_impact=self.config.min_impact,
            currency_or_symbol=tokens,
            limit=50,
        )

        if matching:
            titles = ", ".join(ev.title for ev in matching[:3])
            suffix = f" (+{len(matching) - 3} more)" if len(matching) > 3 else ""
            return BlackoutDecision(
                blocked=True,
                reason=f"news_blackout: {titles}{suffix}",
                symbol=symbol,
                matched_tokens=tokens,
                blocking_events=tuple(matching),
                now_sec=ts_now,
                reduce_only=False,
            )

        return BlackoutDecision(
            blocked=False,
            reason="clear",
            symbol=symbol,
            matched_tokens=tokens,
            blocking_events=(),
            now_sec=ts_now,
            reduce_only=False,
        )
