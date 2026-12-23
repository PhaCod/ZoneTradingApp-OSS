"""Stand-in for the MetaTrader5 package used by worker tests (no terminal, no broker)."""

from collections import namedtuple
from pathlib import Path

__version__ = "fake"
TIMEFRAME_M1 = 1
TIMEFRAME_H1 = 16385
ORDER_TYPE_BUY = 0
DEAL_ENTRY_OUT = 1
DEAL_ENTRY_OUT_BY = 3
DEAL_ENTRY_INOUT = 2
DEAL_TYPE_SELL = 1

AccountInfo = namedtuple(
    "AccountInfo", "login server company currency balance name trade_mode"
)
TerminalInfo = namedtuple("TerminalInfo", "connected path ping_last trade_allowed name")
SymbolInfo = namedtuple("SymbolInfo", "name visible digits point description path")
Tick = namedtuple("Tick", "time bid ask last time_msc")

GOOD_PASSWORD = "fake-pass"
_state = {"initialized": False, "login": 1001, "error": (1, "Success"), "orders": 0}


def initialize(
    path, /, *, login=None, password=None, server=None, portable=False, timeout=None
):
    if server == "Unknown-Server":
        _state["error"] = (-6, "Terminal: Authorization failed")
        return False
    if server == "Missing-Server":
        _state["error"] = (-2, "Server not found")
        return False
    if login is not None and password != GOOD_PASSWORD:
        _state["error"] = (-6, "Terminal: Authorization failed")
        return False
    _state.update(
        initialized=True,
        path=str(Path(path).parent),
        login=login or 1001,
        error=(1, "Success"),
    )
    return True


def shutdown():
    _state["initialized"] = False
    return True


def last_error():
    return _state["error"]


def account_info():
    if not _state["initialized"]:
        return None
    return AccountInfo(
        _state["login"], "Fake-Demo", "Fake Broker", "USD", 1000.5, "T", 0
    )


def terminal_info():
    if not _state["initialized"]:
        return None
    return TerminalInfo(True, _state["path"], 12345, True, "Fake MT5")


def symbol_info(symbol):
    if symbol != "EURUSD":
        return None
    return SymbolInfo("EURUSD", True, 5, 0.00001, "Euro", "Forex\\EURUSD")


def symbol_select(symbol, enable):
    return symbol == "EURUSD"


def symbols_get():
    return (symbol_info("EURUSD"),)


def symbol_info_tick(symbol):
    if symbol != "EURUSD":
        return None
    return Tick(1700000000, 1.1, 1.1002, 0.0, 1700000000123)


def copy_rates_from_pos(symbol, timeframe, start, count):
    import numpy as np

    dtype = [
        ("time", "<i8"),
        ("open", "<f8"),
        ("high", "<f8"),
        ("low", "<f8"),
        ("close", "<f8"),
        ("tick_volume", "<u8"),
        ("spread", "<i4"),
        ("real_volume", "<u8"),
    ]
    rows = [(1700000000 + i * 3600, 1.0, 1.2, 0.9, 1.1, 10, 1, 0) for i in range(3)]
    return np.array(rows[-count:], dtype=dtype)


def order_send(request):
    _state["orders"] += 1
    raise AssertionError("tests must never send orders")


def history_deals_get(start, end):
    return ()
