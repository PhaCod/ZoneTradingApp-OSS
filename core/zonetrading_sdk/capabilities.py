"""Execution capability matrix and presets for broker connectors."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class ExecutionCapabilities:
    supports_short: bool = True
    supports_hedging: bool = False
    supports_margin: bool = True
    supports_modify_sl_tp: bool = True
    supports_partial_close: bool = True
    supports_limit_orders: bool = True
    supports_stop_orders: bool = True
    supports_user_stream_ws: bool = False
    supports_paper_testnet: bool = False
    market_hours: str = "24/7"

    def payload(self) -> dict[str, Any]:
        return {
            "supportsShort": self.supports_short,
            "supportsHedging": self.supports_hedging,
            "supportsMargin": self.supports_margin,
            "supportsModifySlTp": self.supports_modify_sl_tp,
            "supportsPartialClose": self.supports_partial_close,
            "supportsLimitOrders": self.supports_limit_orders,
            "supportsStopOrders": self.supports_stop_orders,
            "supportsUserStreamWs": self.supports_user_stream_ws,
            "supportsPaperTestnet": self.supports_paper_testnet,
            "marketHours": self.market_hours,
        }


PAPER_CAPABILITIES = ExecutionCapabilities(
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

MT5_CAPABILITIES = ExecutionCapabilities(
    supports_short=True,
    supports_hedging=True,
    supports_margin=True,
    supports_modify_sl_tp=True,
    supports_partial_close=True,
    supports_limit_orders=True,
    supports_stop_orders=True,
    supports_user_stream_ws=True,
    supports_paper_testnet=True,
    market_hours="24/5",
)

BINANCE_FUTURES_CAPABILITIES = ExecutionCapabilities(
    supports_short=True,
    supports_hedging=True,
    supports_margin=True,
    supports_modify_sl_tp=True,
    supports_partial_close=True,
    supports_limit_orders=True,
    supports_stop_orders=True,
    supports_user_stream_ws=True,
    supports_paper_testnet=True,
    market_hours="24/7",
)

VN_STOCK_CAPABILITIES = ExecutionCapabilities(
    supports_short=False,
    supports_hedging=False,
    supports_margin=True,
    supports_modify_sl_tp=False,
    supports_partial_close=True,
    supports_limit_orders=True,
    supports_stop_orders=False,
    supports_user_stream_ws=True,
    supports_paper_testnet=False,
    market_hours="VN_HOSE",
)
