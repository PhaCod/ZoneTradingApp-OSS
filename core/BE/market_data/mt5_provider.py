"""MT5 market data provider.

This adapter deliberately delegates to the existing functions in ``BE.app``
(symbol resolution and aliases, candle history including H4 alignment, second
candles and closed-session fallback, tick reads and health). It reads those
attributes at call time, so behaviour and test patches of ``BE.app`` stay
identical between ``/api/mt5/*`` and ``/api/market/*``.
"""

from __future__ import annotations

from types import ModuleType
from typing import Any

from BE.market_data.ohlc_bridge import normalize_candles
from BE.market_data.provider import Capabilities
from BE.second_candles import SECOND_TIMEFRAMES
from BE.mt5_connection import default_enabled
from BE.managed_market import selected_handle, market_read


class Mt5Provider:
    id = "mt5"
    label = "MetaTrader 5"

    def __init__(self, bridge: ModuleType) -> None:
        self._bridge = bridge

    def capabilities(self) -> Capabilities:
        return Capabilities(
            has_volume=True,
            volume_kind="tick",
            has_bid_ask=True,
            has_ticks=True,
            has_depth=True,
            has_footprint=True,
            trading_supported=True,
            paper_supported=True,
            timeframes=frozenset(self._bridge.TIMEFRAMES)
            | frozenset(SECOND_TIMEFRAMES),
        )

    def available(self) -> bool:
        # Listing must not block on the terminal lock or start the terminal.
        return default_enabled() or selected_handle() is not None

    @market_read
    def list_symbols(self) -> list[dict[str, Any]]:
        bridge = self._bridge
        with bridge._mt5_lock:
            bridge.ensure_connection()
            rows = list(bridge.mt5.symbols_get() or ())
            payloads = [(info, bridge.symbol_payload(info)) for info in rows]
        result = []
        for info, payload in payloads:
            digits = getattr(info, "digits", None)
            result.append(
                {
                    **payload,
                    "source": self.id,
                    "code": payload["name"],
                    "digits": int(digits) if isinstance(digits, int) else None,
                    "volumeKind": "tick",
                    "tradable": True,
                }
            )
        return result

    def get_candles(
        self,
        code: str,
        timeframe: str,
        *,
        limit: int,
        from_ms: int | None,
        to_ms: int | None,
        strict: bool,
    ) -> dict[str, Any]:
        payload = self._bridge.candles(code, timeframe, limit, from_ms, to_ms, strict)
        if isinstance(payload, dict) and isinstance(payload.get("candles"), list):
            payload = {
                **payload,
                "candles": normalize_candles(
                    payload["candles"],
                    source=self.id,
                    timeframe=str(payload.get("timeframe") or timeframe),
                ),
            }
        return payload

    def get_tick(self, code: str) -> dict[str, Any]:
        return self._bridge.tick(code)

    def snapshot_ticks(self, codes: set[str]) -> dict[str, dict[str, Any]]:
        return self._bridge.snapshot_market_ticks(codes)

    def health(self) -> dict[str, Any]:
        return self._bridge.health()
