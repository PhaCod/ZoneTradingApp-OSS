"""Source-neutral market data provider contract.

Providers are read-only market data adapters. Execution remains exclusively in
BE/live_trading.py (MT5) and BE/paper_broker.py; a provider advertises whether
those flows may use its symbols through ``Capabilities``.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal, Protocol, runtime_checkable

VolumeKind = Literal["tick", "real", "none"]


@dataclass(frozen=True)
class Capabilities:
    has_volume: bool = True
    volume_kind: VolumeKind = "tick"
    has_bid_ask: bool = True
    has_ticks: bool = False
    has_depth: bool = False
    has_footprint: bool = False
    trading_supported: bool = False
    paper_supported: bool = False
    timeframes: frozenset[str] = field(default_factory=frozenset)

    def payload(self) -> dict[str, Any]:
        return {
            "hasVolume": self.has_volume,
            "volumeKind": self.volume_kind,
            "hasBidAsk": self.has_bid_ask,
            "hasTicks": self.has_ticks,
            "hasDepth": self.has_depth,
            "hasFootprint": self.has_footprint,
            "tradingSupported": self.trading_supported,
            "paperSupported": self.paper_supported,
            "timeframes": sorted(self.timeframes),
        }


class MarketDataError(Exception):
    """A provider failure with a stable machine code and HTTP status."""

    status_code = 503
    code = "source_error"

    def __init__(self, message: str, *, code: str | None = None) -> None:
        super().__init__(message)
        if code is not None:
            self.code = code

    def detail(self) -> dict[str, str]:
        return {"code": self.code, "message": str(self)}


class ProviderUnavailable(MarketDataError):
    status_code = 503
    code = "source_unavailable"


class Unsupported(MarketDataError):
    status_code = 501
    code = "capability_unsupported"


class UnsupportedTimeframe(MarketDataError):
    status_code = 400
    code = "unsupported_timeframe"


class SymbolNotFound(MarketDataError):
    status_code = 404
    code = "symbol_not_found"


@runtime_checkable
class MarketDataProvider(Protocol):
    """Read-only market data source.

    ``code`` arguments are provider-native codes, never formatted symbol ids.
    Candle dictionaries use ``{time, timestamp, open, high, low, close, volume}``
    with ``time`` in UTC seconds. Tick dictionaries use
    ``{bid, ask, occurredAt}`` with ``occurredAt`` in UTC milliseconds. A
    provider must never fabricate data: when its upstream is unavailable it
    raises ``ProviderUnavailable``.
    """

    id: str
    label: str

    def capabilities(self) -> Capabilities: ...

    def available(self) -> bool: ...

    def list_symbols(self) -> list[dict[str, Any]]: ...

    def get_candles(
        self,
        code: str,
        timeframe: str,
        *,
        limit: int,
        from_ms: int | None,
        to_ms: int | None,
        strict: bool,
    ) -> dict[str, Any]: ...

    def get_tick(self, code: str) -> dict[str, Any]: ...

    def snapshot_ticks(self, codes: set[str]) -> dict[str, dict[str, Any]]: ...

    def health(self) -> dict[str, Any]: ...
