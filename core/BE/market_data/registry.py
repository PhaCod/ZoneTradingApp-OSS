"""Registry of configured market data providers.

``ZONETRADING_MARKET_PROVIDERS`` is a comma-separated list of provider ids. MT5
is always registered because bare symbol ids belong to it; every other provider
is off unless listed. A listed provider that is unknown is ignored with a log
line. A listed provider that fails to initialise is registered as unavailable,
never replaced by synthetic data.
"""

from __future__ import annotations

import logging
import os
import threading
from collections.abc import Callable, Mapping
from typing import Any

from BE.market_data.provider import (
    Capabilities,
    MarketDataProvider,
    ProviderUnavailable,
)
from BE.market_data.symbols import (
    MT5_SOURCE,
    format_symbol_id,
    parse_symbol_id,
    valid_provider_id,
)

logger = logging.getLogger("MT5_Bridge")
PROVIDERS_ENV = "ZONETRADING_MARKET_PROVIDERS"


class UnavailableProvider:
    """Placeholder for a configured provider whose initialisation failed."""

    def __init__(self, provider_id: str, label: str, reason: str) -> None:
        self.id = provider_id
        self.label = label
        self._reason = reason

    def capabilities(self) -> Capabilities:
        return Capabilities(has_volume=False, volume_kind="none", has_bid_ask=False)

    def available(self) -> bool:
        return False

    def _fail(self, *_args: Any, **_kwargs: Any) -> Any:
        raise ProviderUnavailable(f"{self.label} is unavailable.")

    list_symbols = get_candles = get_tick = snapshot_ticks = _fail

    def health(self) -> dict[str, Any]:
        return {"ok": False, "status": "unavailable", "reason": self._reason}


class MarketDataRegistry:
    def __init__(self) -> None:
        self._providers: dict[str, MarketDataProvider] = {}
        self._lock = threading.Lock()

    def register(self, provider: MarketDataProvider) -> None:
        if not valid_provider_id(provider.id):
            raise ValueError(f"Invalid market provider id: {provider.id!r}")
        with self._lock:
            self._providers[provider.id] = provider

    def unregister(self, provider_id: str) -> None:
        if provider_id == MT5_SOURCE:
            raise ValueError("The default MT5 provider cannot be removed.")
        with self._lock:
            self._providers.pop(provider_id, None)

    def get(self, provider_id: str) -> MarketDataProvider | None:
        return self._providers.get(provider_id)

    def providers(self) -> list[MarketDataProvider]:
        return list(self._providers.values())

    def external_ids(self) -> frozenset[str]:
        return frozenset(key for key in self._providers if key != MT5_SOURCE)

    def parse(self, raw: str) -> tuple[str, str]:
        return parse_symbol_id(raw, self.external_ids())

    def format(self, provider_id: str, code: str) -> str:
        return format_symbol_id(provider_id, code)

    def is_external(self, raw: str) -> bool:
        return self.parse(raw)[0] != MT5_SOURCE

    def resolve(self, raw: str) -> tuple[MarketDataProvider | None, str, str]:
        provider_id, code = self.parse(raw)
        return self.get(provider_id), provider_id, code

    def source_payload(self, provider: MarketDataProvider) -> dict[str, Any]:
        try:
            available = bool(provider.available())
        except Exception:
            available = False
        return {
            "id": provider.id,
            "label": provider.label,
            "status": "available" if available else "unavailable",
            "capabilities": provider.capabilities().payload(),
        }


def configured_provider_ids(value: str | None = None) -> list[str]:
    raw = os.getenv(PROVIDERS_ENV, MT5_SOURCE) if value is None else value
    ids: list[str] = [MT5_SOURCE]
    for item in raw.split(","):
        provider_id = item.strip().lower()
        if provider_id and provider_id not in ids:
            ids.append(provider_id)
    return ids


def build_registry(
    mt5_provider: MarketDataProvider,
    factories: Mapping[str, tuple[str, Callable[[], MarketDataProvider]]],
    configured: str | None = None,
) -> MarketDataRegistry:
    """Build a registry; ``factories`` maps provider id to ``(label, factory)``."""

    registry = MarketDataRegistry()
    registry.register(mt5_provider)
    for provider_id in configured_provider_ids(configured)[1:]:
        entry = factories.get(provider_id)
        if entry is None:
            logger.warning("Ignoring unknown market data provider: %s", provider_id)
            continue
        label, factory = entry
        try:
            registry.register(factory())
        except Exception as error:
            logger.warning(
                "Market data provider %s failed to initialise: %s",
                provider_id,
                type(error).__name__,
            )
            registry.register(
                UnavailableProvider(provider_id, label, "initialisation_failed")
            )
    return registry


_active: MarketDataRegistry | None = None


def set_active_registry(registry: MarketDataRegistry | None) -> None:
    global _active
    _active = registry
    if registry is not None:
        # App-managed MT5 instances (BE.mt5_instances) join the mounted registry.
        from BE.mt5_instances import attach_registry

        attach_registry(registry)


def active_registry() -> MarketDataRegistry:
    """The registry mounted by the app, or an empty MT5-only parser."""

    return _active if _active is not None else MarketDataRegistry()
