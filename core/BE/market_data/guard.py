"""Authoritative server-side execution guard for market data sources.

Paper and live order flows call this before touching a book or a broker.
Non-MT5 live orders are only allowed when the authenticated user has a
connected, unlocked Vault broker account matching the source; otherwise
read-only or unconnected sources are rejected with 409 ``source_not_tradable``.
"""

from __future__ import annotations

from typing import Literal

from fastapi import HTTPException

from BE.market_data.registry import MarketDataRegistry, active_registry
from BE.market_data.symbols import MT5_SOURCE

SOURCE_NOT_TRADABLE = "source_not_tradable"

_SOURCE_TO_BROKER_PROVIDERS: dict[str, tuple[str, ...]] = {
    "vn-stock": ("vn-dnse", "vn-ssi", "vn-stock"),
}


def provider_ids_for_source(source: str) -> tuple[str, ...]:
    """Return Vault/ConnectorRegistry provider ids that can execute for ``source``."""
    normalized = str(source or "").strip().lower()
    if not normalized:
        return ()
    return _SOURCE_TO_BROKER_PROVIDERS.get(normalized, (normalized,))


def require_tradable_source(
    symbol: str | None,
    mode: Literal["paper", "live"],
    registry: MarketDataRegistry | None = None,
    *,
    has_live_connector: bool = False,
) -> None:
    if not symbol:
        return
    registry = registry or active_registry()
    source, _code = registry.parse(symbol)
    provider = registry.get(source)
    if source == MT5_SOURCE:
        # Bare ids are MT5; an app without a mounted registry keeps legacy behaviour.
        allowed = provider is None or (
            provider.capabilities().trading_supported
            if mode == "live"
            else provider.capabilities().paper_supported
        )
    elif mode == "live":
        allowed = bool(has_live_connector)
    else:
        allowed = provider is not None and (
            provider.capabilities().paper_supported or bool(provider.available())
        )
    if not allowed:
        raise HTTPException(
            409,
            {
                "code": SOURCE_NOT_TRADABLE,
                "message": "Trading is not available for this data source.",
                "source": source,
            },
        )
