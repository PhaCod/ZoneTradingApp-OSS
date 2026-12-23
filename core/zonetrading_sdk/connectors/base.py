"""BrokerConnector protocol and UnavailableConnector placeholder."""

from __future__ import annotations

from typing import Any, Protocol, runtime_checkable

from zonetrading_sdk.capabilities import ExecutionCapabilities
from zonetrading_sdk.connectors.resilience import (
    ClockSync,
    ProviderCircuitBreaker,
    WeightAwareRateLimiter,
)
from zonetrading_sdk.errors import BrokerUnavailableError
from zonetrading_sdk.models import (
    AccountSnapshot,
    CanonicalOrder,
    CanonicalPosition,
    ExecutionReceipt,
    OrderModifyRequest,
    OrderRequest,
    SymbolSpec,
)


@runtime_checkable
class BrokerConnector(Protocol):
    """Unified execution adapter contract for paper and live brokers."""

    provider_id: str
    account_id: str
    label: str

    def capabilities(self) -> ExecutionCapabilities: ...

    def connect(self) -> None: ...

    def disconnect(self) -> None: ...

    def health(self) -> dict[str, Any]: ...

    def get_account_snapshot(self) -> AccountSnapshot: ...

    def get_positions(self) -> list[CanonicalPosition]: ...

    def get_open_orders(self) -> list[CanonicalOrder]: ...

    def get_symbol_spec(self, symbol: str) -> SymbolSpec: ...

    def place_order(self, req: OrderRequest) -> ExecutionReceipt: ...

    def modify_order(
        self, order_id: str, mod: OrderModifyRequest
    ) -> ExecutionReceipt: ...

    def cancel_order(self, order_id: str) -> ExecutionReceipt: ...

    def close_position(
        self, position_id: str, quantity: float | None = None
    ) -> ExecutionReceipt: ...

    def reconcile_order(
        self, client_order_id: str, symbol: str | None = None
    ) -> ExecutionReceipt | None: ...


class UnavailableConnector:
    """Graceful placeholder for a broker connector that failed to initialise."""

    def __init__(
        self,
        provider_id: str,
        account_id: str,
        label: str,
        reason: str = "unavailable",
    ) -> None:
        self.provider_id = provider_id
        self.account_id = account_id
        self.label = label
        self._reason = reason

    def capabilities(self) -> ExecutionCapabilities:
        return ExecutionCapabilities(
            supports_short=False,
            supports_hedging=False,
            supports_margin=False,
            supports_modify_sl_tp=False,
            supports_partial_close=False,
            supports_limit_orders=False,
            supports_stop_orders=False,
            supports_user_stream_ws=False,
            supports_paper_testnet=False,
            market_hours="unavailable",
        )

    def connect(self) -> None:
        raise BrokerUnavailableError(f"{self.label} is unavailable: {self._reason}")

    def disconnect(self) -> None:
        return None

    def health(self) -> dict[str, Any]:
        return {
            "ok": False,
            "status": "unavailable",
            "providerId": self.provider_id,
            "accountId": self.account_id,
            "reason": self._reason,
        }

    def _fail(self, *_args: Any, **_kwargs: Any) -> Any:
        raise BrokerUnavailableError(f"{self.label} is unavailable: {self._reason}")

    get_account_snapshot = _fail
    get_positions = _fail
    get_open_orders = _fail
    get_symbol_spec = _fail
    place_order = _fail
    modify_order = _fail
    cancel_order = _fail
    close_position = _fail

    def reconcile_order(
        self, client_order_id: str, symbol: str | None = None
    ) -> ExecutionReceipt | None:
        return None
