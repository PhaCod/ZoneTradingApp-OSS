"""A stand-in for the MetaTrader5 package, for trying the connector without a terminal.

Put this folder first on ``PYTHONPATH``. The account and prices are made up and every
function that is not written here does nothing, so no real terminal is ever touched.
"""

import importlib.machinery
import importlib.util
import math
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import numpy

_here = str(Path(__file__).resolve().parent)
_paths = [path for path in sys.path if str(Path(path or ".").resolve()) != _here]
_spec = importlib.machinery.PathFinder.find_spec("MetaTrader5", _paths)
_real = importlib.util.module_from_spec(_spec)
# The package looks for itself by name while it loads.
_this, sys.modules[__name__] = sys.modules[__name__], _real
_spec.loader.exec_module(_real)
sys.modules[__name__] = _this
for _name in dir(_real):
    if _name.startswith("__"):
        continue
    _value = getattr(_real, _name)
    globals()[_name] = (lambda *a, **k: None) if callable(_value) else _value

ACCOUNT = SimpleNamespace(
    login=1000001,
    server="Sample-Demo",
    company="Sample broker",
    name="Sample",
    currency="USD",
    trade_mode=0,
    balance=10_000.0,
    equity=10_000.0,
    profit=0.0,
    margin=0.0,
    margin_free=10_000.0,
    margin_level=0.0,
    leverage=100,
    trade_allowed=True,
    trade_expert=True,
)
TERMINAL = SimpleNamespace(
    connected=True, trade_allowed=True, tradeapi_disabled=False, name="Sample", path=""
)
SYMBOL = SimpleNamespace(
    name="XAUUSD",
    description="Sample gold",
    path="Metals\\XAUUSD",
    visible=True,
    select=True,
    digits=2,
    point=0.01,
    spread=20,
    volume_min=0.01,
    volume_max=100.0,
    volume_step=0.01,
    trade_tick_size=0.01,
    trade_tick_value=1.0,
    trade_contract_size=100.0,
    trade_mode=4,
    trade_stops_level=0,
    trade_exemode=2,
    filling_mode=1,
    currency_base="XAU",
    currency_profit="USD",
    currency_margin="USD",
)
orders_sent = []


def initialize(*_args, **_kwargs):
    return True


def last_error():
    return 1, "Success"


def terminal_info():
    return TERMINAL


def account_info():
    return ACCOUNT


def positions_get(*_args, **_kwargs):
    return ()


orders_get = history_deals_get = history_orders_get = positions_get


def symbols_get(*_args, **_kwargs):
    return (SYMBOL,)


def symbol_info(name):
    return SYMBOL if name == SYMBOL.name else None


def symbol_select(name, _enable=True):
    return name == SYMBOL.name


def _price(at):
    return round(2600 + 15 * math.sin(at / 9000), 2)


def symbol_info_tick(name):
    if name != SYMBOL.name:
        return None
    now = time.time()
    bid = _price(now)
    return SimpleNamespace(
        bid=bid,
        ask=round(bid + 0.2, 2),
        last=0.0,
        volume=0,
        time=int(now),
        time_msc=int(now * 1000),
        flags=6,
        volume_real=0.0,
    )


def copy_rates_from_pos(_name, _timeframe, start, count):
    end = int(time.time()) // 60 * 60 - start * 60
    kind = [("time", "i8")]
    kind += [(key, "f8") for key in ("open", "high", "low", "close")]
    kind += [("tick_volume", "u8"), ("spread", "i4"), ("real_volume", "u8")]
    rows = []
    for index in range(min(count, 5000)):
        at = end - (min(count, 5000) - 1 - index) * 60
        first, last = _price(at), _price(at + 60)
        high, low = max(first, last) + 0.5, min(first, last) - 0.5
        rows.append((at, first, high, low, last, 100, 20, 0))
    return numpy.array(rows, dtype=kind)


def copy_rates_from(name, timeframe, _date, count):
    return copy_rates_from_pos(name, timeframe, 0, count)


def copy_rates_range(name, timeframe, _start, _end):
    return copy_rates_from_pos(name, timeframe, 0, 500)


def order_send(request):
    """Writes the order down; there is no broker."""

    orders_sent.append(request)
    return None
