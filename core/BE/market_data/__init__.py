"""Source-neutral market data providers (MT5 plus optional read-only sources)."""

from BE.market_data.provider import (
    Capabilities,
    MarketDataError,
    MarketDataProvider,
    ProviderUnavailable,
    SymbolNotFound,
    Unsupported,
    UnsupportedTimeframe,
)
from BE.market_data.registry import (
    MarketDataRegistry,
    active_registry,
    build_registry,
    set_active_registry,
)
from BE.market_data.symbols import MT5_SOURCE, format_symbol_id, parse_symbol_id

__all__ = [
    "Capabilities",
    "MT5_SOURCE",
    "MarketDataError",
    "MarketDataProvider",
    "MarketDataRegistry",
    "ProviderUnavailable",
    "SymbolNotFound",
    "Unsupported",
    "UnsupportedTimeframe",
    "active_registry",
    "build_registry",
    "format_symbol_id",
    "parse_symbol_id",
    "set_active_registry",
]
