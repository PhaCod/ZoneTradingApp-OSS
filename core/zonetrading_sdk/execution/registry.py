"""Thread-safe ConnectorRegistry keyed by ``f'{provider_id}:{account_id}'``."""

from __future__ import annotations

import threading
from typing import Any

from zonetrading_sdk.capabilities import (
    PROVIDER_CAPABILITIES,
    get_provider_capabilities,
)
from zonetrading_sdk.connectors.base import BrokerConnector

KNOWN_PROVIDERS: tuple[str, ...] = tuple(PROVIDER_CAPABILITIES.keys())


def make_account_key(provider_id: str, account_id: str) -> str:
    return f"{provider_id}:{account_id}"


class ConnectorRegistry:
    """Registry of active BrokerConnector instances keyed by ``provider:account``."""

    def __init__(self) -> None:
        self._connectors: dict[str, BrokerConnector] = {}
        self._lock = threading.RLock()

    def register(self, connector: BrokerConnector) -> str:
        key = make_account_key(connector.provider_id, connector.account_id)
        with self._lock:
            self._connectors[key] = connector
        return key

    def unregister(self, account_key: str) -> None:
        with self._lock:
            self._connectors.pop(account_key, None)

    def get(self, account_key: str) -> BrokerConnector | None:
        with self._lock:
            return self._connectors.get(account_key)

    def all(self) -> list[BrokerConnector]:
        with self._lock:
            return list(self._connectors.values())

    def by_provider(self, provider_id: str) -> list[BrokerConnector]:
        with self._lock:
            return [
                connector
                for connector in self._connectors.values()
                if connector.provider_id == provider_id
            ]

    def health_summary(self) -> dict[str, dict[str, Any]]:
        with self._lock:
            items = list(self._connectors.items())
        summary: dict[str, dict[str, Any]] = {}
        for key, connector in items:
            try:
                summary[key] = connector.health()
            except Exception as error:
                summary[key] = {
                    "ok": False,
                    "status": "error",
                    "providerId": connector.provider_id,
                    "accountId": connector.account_id,
                    "reason": type(error).__name__,
                }
        return summary

    def capabilities_summary(self) -> dict[str, dict[str, Any]]:
        """Return canonical capability payloads for registered connectors."""
        with self._lock:
            items = list(self._connectors.items())
        out: dict[str, dict[str, Any]] = {}
        for key, connector in items:
            caps = getattr(connector, "capabilities", None) or get_provider_capabilities(
                connector.provider_id
            )
            if caps is not None and hasattr(caps, "payload"):
                out[key] = caps.payload()
        return out
