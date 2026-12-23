"""Non-Windows fallback stub for ``MetaTrader5``.

Allows ZoneTrading Core (FastAPI API, public market feeds, Paper mode, Quant SDK)
to import and run cleanly on macOS/Linux/Docker when the Windows-only
``MetaTrader5`` wheel is not installed.

On Windows with ``MetaTrader5`` installed, :func:`install_mt5_stub` returns the
real package untouched.
"""

from __future__ import annotations

import importlib
import sys
import types
from typing import Any

# Timeframe constants (matching official MetaTrader5 package values)
TIMEFRAME_M1 = 1
TIMEFRAME_M2 = 2
TIMEFRAME_M3 = 3
TIMEFRAME_M4 = 4
TIMEFRAME_M5 = 5
TIMEFRAME_M6 = 6
TIMEFRAME_M10 = 10
TIMEFRAME_M12 = 12
TIMEFRAME_M15 = 15
TIMEFRAME_M20 = 20
TIMEFRAME_M30 = 30
TIMEFRAME_H1 = 16385
TIMEFRAME_H2 = 16386
TIMEFRAME_H3 = 16387
TIMEFRAME_H4 = 16388
TIMEFRAME_H6 = 16390
TIMEFRAME_H8 = 16392
TIMEFRAME_H12 = 16396
TIMEFRAME_D1 = 16408
TIMEFRAME_W1 = 32769
TIMEFRAME_MN1 = 49153

# Tick copy flags
COPY_TICKS_ALL = -1
COPY_TICKS_INFO = 1
COPY_TICKS_TRADE = 2

# Order / position / deal constants
ORDER_TYPE_BUY = 0
ORDER_TYPE_SELL = 1
ORDER_TYPE_BUY_LIMIT = 2
ORDER_TYPE_SELL_LIMIT = 3
ORDER_TYPE_BUY_STOP = 4
ORDER_TYPE_SELL_STOP = 5
ORDER_TYPE_BUY_STOP_LIMIT = 6
ORDER_TYPE_SELL_STOP_LIMIT = 7
ORDER_TYPE_CLOSE_BY = 8

ORDER_TIME_GTC = 0
ORDER_TIME_DAY = 1
ORDER_TIME_SPECIFIED = 2
ORDER_TIME_SPECIFIED_DAY = 3

ORDER_FILLING_FOK = 0
ORDER_FILLING_IOC = 1
ORDER_FILLING_RETURN = 2
ORDER_FILLING_BOC = 3

POSITION_TYPE_BUY = 0
POSITION_TYPE_SELL = 1

DEAL_TYPE_BUY = 0
DEAL_TYPE_SELL = 1
DEAL_TYPE_BALANCE = 2
DEAL_TYPE_CREDIT = 3
DEAL_TYPE_CHARGE = 4
DEAL_TYPE_CORRECTION = 5
DEAL_TYPE_BONUS = 6
DEAL_TYPE_COMMISSION = 7

DEAL_ENTRY_IN = 0
DEAL_ENTRY_OUT = 1
DEAL_ENTRY_INOUT = 2
DEAL_ENTRY_OUT_BY = 3

TRADE_ACTION_DEAL = 1
TRADE_ACTION_PENDING = 5
TRADE_ACTION_SLTP = 6
TRADE_ACTION_MODIFY = 7
TRADE_ACTION_REMOVE = 8
TRADE_ACTION_CLOSE_BY = 10

TRADE_RETCODE_REQUOTE = 10004
TRADE_RETCODE_REJECT = 10006
TRADE_RETCODE_CANCEL = 10007
TRADE_RETCODE_PLACED = 10008
TRADE_RETCODE_DONE = 10009
TRADE_RETCODE_DONE_PARTIAL = 10010
TRADE_RETCODE_ERROR = 10011
TRADE_RETCODE_TIMEOUT = 10012
TRADE_RETCODE_INVALID = 10013
TRADE_RETCODE_INVALID_VOLUME = 10014
TRADE_RETCODE_INVALID_PRICE = 10015
TRADE_RETCODE_INVALID_STOPS = 10016
TRADE_RETCODE_TRADE_DISABLED = 10017
TRADE_RETCODE_MARKET_CLOSED = 10018
TRADE_RETCODE_NO_MONEY = 10019
TRADE_RETCODE_NO_CHANGES = 10025

BOOK_TYPE_SELL = 1
BOOK_TYPE_BUY = 2
BOOK_TYPE_SELL_MARKET = 3
BOOK_TYPE_BUY_MARKET = 4

SYMBOL_TRADE_EXECUTION_REQUEST = 0
SYMBOL_TRADE_EXECUTION_INSTANT = 1
SYMBOL_TRADE_EXECUTION_MARKET = 2
SYMBOL_TRADE_EXECUTION_EXCHANGE = 3

SYMBOL_TRADE_MODE_DISABLED = 0
SYMBOL_TRADE_MODE_LONGONLY = 1
SYMBOL_TRADE_MODE_SHORTONLY = 2
SYMBOL_TRADE_MODE_CLOSEONLY = 3
SYMBOL_TRADE_MODE_FULL = 4

SYMBOL_FILLING_FOK = 1
SYMBOL_FILLING_IOC = 2

ACCOUNT_TRADE_MODE_DEMO = 0
ACCOUNT_TRADE_MODE_CONTEST = 1
ACCOUNT_TRADE_MODE_REAL = 2

ORDER_STATE_STARTED = 0
ORDER_STATE_PLACED = 1
ORDER_STATE_CANCELED = 2
ORDER_STATE_PARTIAL = 3
ORDER_STATE_FILLED = 4
ORDER_STATE_REJECTED = 5
ORDER_STATE_EXPIRED = 6

__is_zonetrading_stub__ = True


def initialize(*args: Any, **kwargs: Any) -> bool:
    return False


def login(*args: Any, **kwargs: Any) -> bool:
    return False


def shutdown() -> None:
    return None


def last_error() -> tuple[int, str]:
    return (-1, "MetaTrader5 is unavailable on this platform (ZoneTrading stub)")


def version() -> None:
    return None


def terminal_info() -> None:
    return None


def account_info() -> None:
    return None


def symbols_total() -> int:
    return 0


def symbols_get(*args: Any, **kwargs: Any) -> tuple[Any, ...]:
    return ()


def symbol_info(*args: Any, **kwargs: Any) -> None:
    return None


def symbol_info_tick(*args: Any, **kwargs: Any) -> None:
    return None


def symbol_select(*args: Any, **kwargs: Any) -> bool:
    return False


def market_book_add(*args: Any, **kwargs: Any) -> bool:
    return False


def market_book_get(*args: Any, **kwargs: Any) -> None:
    return None


def market_book_release(*args: Any, **kwargs: Any) -> bool:
    return False


def copy_rates_from(*args: Any, **kwargs: Any) -> None:
    return None


def copy_rates_from_pos(*args: Any, **kwargs: Any) -> None:
    return None


def copy_rates_range(*args: Any, **kwargs: Any) -> None:
    return None


def copy_ticks_from(*args: Any, **kwargs: Any) -> None:
    return None


def copy_ticks_range(*args: Any, **kwargs: Any) -> None:
    return None


def orders_total() -> int:
    return 0


def orders_get(*args: Any, **kwargs: Any) -> tuple[Any, ...]:
    return ()


def order_calc_margin(*args: Any, **kwargs: Any) -> None:
    return None


def order_calc_profit(*args: Any, **kwargs: Any) -> None:
    return None


def order_check(*args: Any, **kwargs: Any) -> None:
    return None


def order_send(*args: Any, **kwargs: Any) -> None:
    return None


def positions_total() -> int:
    return 0


def positions_get(*args: Any, **kwargs: Any) -> tuple[Any, ...]:
    return ()


def history_orders_total(*args: Any, **kwargs: Any) -> int:
    return 0


def history_orders_get(*args: Any, **kwargs: Any) -> tuple[Any, ...]:
    return ()


def history_deals_total(*args: Any, **kwargs: Any) -> int:
    return 0


def history_deals_get(*args: Any, **kwargs: Any) -> tuple[Any, ...]:
    return ()


def install_mt5_stub() -> types.ModuleType:
    """Ensure ``sys.modules['MetaTrader5']`` exists without overriding a real install."""
    existing = sys.modules.get("MetaTrader5")
    if existing is not None:
        return existing
    try:
        return importlib.import_module("MetaTrader5")
    except ImportError:
        stub = sys.modules[__name__]
        sys.modules["MetaTrader5"] = stub
        return stub
