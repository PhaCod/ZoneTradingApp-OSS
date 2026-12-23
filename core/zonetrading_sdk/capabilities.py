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

VN30F_CAPABILITIES = ExecutionCapabilities(
    supports_short=True,
    supports_hedging=False,
    supports_margin=True,
    supports_modify_sl_tp=False,
    supports_partial_close=True,
    supports_limit_orders=True,
    supports_stop_orders=True,
    supports_user_stream_ws=True,
    supports_paper_testnet=False,
    market_hours="VN_HNX_DERIVATIVES",
)

ALPACA_CAPABILITIES = ExecutionCapabilities(
    supports_short=True,
    supports_hedging=False,
    supports_margin=True,
    supports_modify_sl_tp=False,
    supports_partial_close=True,
    supports_limit_orders=True,
    supports_stop_orders=True,
    supports_user_stream_ws=True,
    supports_paper_testnet=True,
    market_hours="US_EQUITIES",
)

CQG_CAPABILITIES = ExecutionCapabilities(
    supports_short=True,
    supports_hedging=False,
    supports_margin=True,
    supports_modify_sl_tp=True,
    supports_partial_close=True,
    supports_limit_orders=True,
    supports_stop_orders=True,
    supports_user_stream_ws=True,
    supports_paper_testnet=True,
    market_hours="23/5",
)

IBKR_CAPABILITIES = ExecutionCapabilities(
    supports_short=True,
    supports_hedging=False,
    supports_margin=True,
    supports_modify_sl_tp=True,
    supports_partial_close=True,
    supports_limit_orders=True,
    supports_stop_orders=True,
    supports_user_stream_ws=True,
    supports_paper_testnet=True,
    market_hours="24/5",
)

CCXT_CAPABILITIES = ExecutionCapabilities(
    supports_short=True,
    supports_hedging=True,
    supports_margin=True,
    supports_modify_sl_tp=False,
    supports_partial_close=True,
    supports_limit_orders=True,
    supports_stop_orders=True,
    supports_user_stream_ws=True,
    supports_paper_testnet=True,
    market_hours="24/7",
)

OKX_CAPABILITIES = CCXT_CAPABILITIES
BYBIT_CAPABILITIES = CCXT_CAPABILITIES

PROVIDER_CAPABILITIES: dict[str, ExecutionCapabilities] = {
    "paper": PAPER_CAPABILITIES,
    "mt5": MT5_CAPABILITIES,
    "binance": BINANCE_FUTURES_CAPABILITIES,
    "binance-futures": BINANCE_FUTURES_CAPABILITIES,
    "vn-stock": VN_STOCK_CAPABILITIES,
    "vn30f": VN30F_CAPABILITIES,
    "alpaca": ALPACA_CAPABILITIES,
    "cqg": CQG_CAPABILITIES,
    "ibkr": IBKR_CAPABILITIES,
    "okx": OKX_CAPABILITIES,
    "bybit": BYBIT_CAPABILITIES,
    "ccxt": CCXT_CAPABILITIES,
}


def get_provider_capabilities(provider_id: str) -> ExecutionCapabilities | None:
    """Return canonical ``ExecutionCapabilities`` for a provider ID, if known."""
    key = str(provider_id or "").strip().lower()
    if key in PROVIDER_CAPABILITIES:
        return PROVIDER_CAPABILITIES[key]
    if key.startswith("okx"):
        return OKX_CAPABILITIES
    if key.startswith("bybit"):
        return BYBIT_CAPABILITIES
    if key.startswith("ccxt"):
        return CCXT_CAPABILITIES
    return None
