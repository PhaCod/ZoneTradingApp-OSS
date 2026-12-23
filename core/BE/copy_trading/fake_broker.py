"""In-memory MT5 account behind an ``InstanceHandle`` (tests only, no terminal).

It answers the worker methods Core uses (``mt5`` allowlist calls, ``symbols``,
``tick``, ``resolve``, ``ensure``) so ``InstanceLiveTrading.execute`` and the
copier can be exercised end to end without any broker connection.
"""

from __future__ import annotations

import itertools
import threading
import time
from types import SimpleNamespace
from typing import Any

from BE.market_data.provider import MarketDataError, SymbolNotFound

CONSTANTS = SimpleNamespace(
    ORDER_TYPE_BUY=0,
    ORDER_TYPE_SELL=1,
    ORDER_TYPE_BUY_LIMIT=2,
    ORDER_TYPE_SELL_LIMIT=3,
    ORDER_TYPE_BUY_STOP=4,
    ORDER_TYPE_SELL_STOP=5,
    ORDER_TYPE_BUY_STOP_LIMIT=6,
    POSITION_TYPE_BUY=0,
    POSITION_TYPE_SELL=1,
    TRADE_ACTION_DEAL=1,
    TRADE_ACTION_PENDING=5,
    TRADE_ACTION_SLTP=6,
    TRADE_ACTION_MODIFY=7,
    TRADE_ACTION_REMOVE=8,
    ORDER_TIME_GTC=0,
    ORDER_FILLING_FOK=0,
    ORDER_FILLING_IOC=1,
    ORDER_FILLING_RETURN=2,
    SYMBOL_TRADE_EXECUTION_MARKET=2,
    TRADE_RETCODE_PLACED=10008,
    TRADE_RETCODE_DONE=10009,
    TRADE_RETCODE_DONE_PARTIAL=10010,
    TRADE_RETCODE_NO_CHANGES=10025,
)
_tickets = itertools.count(5000)


class FakeBroker:
    """One fake MT5 account; ``fail`` = None | "reject" | "unknown"."""

    def __init__(
        self,
        instance_id: str,
        *,
        login: int = 1000,
        server: str = "Fake-Demo",
        symbols: dict[str, float] | None = None,
        equity: float = 10000.0,
        role: str = "trade",
        connected: bool = True,
    ) -> None:
        self.id = instance_id
        self.role = role
        self.connected = connected
        self.login, self.server = login, server
        self.equity = equity
        self.symbols = symbols or {"EURUSD": 1.1}
        self.positions: dict[int, dict[str, Any]] = {}
        self.orders: dict[int, dict[str, Any]] = {}
        self.sent: list[dict[str, Any]] = []
        self.fail: str | None = None
        self.algo = True
        self.lock = threading.Lock()

    # -- InstanceHandle ------------------------------------------------------------
    def descriptor(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": f"Fake {self.id}",
            "role": self.role,
            "status": "connected" if self.connected else "stopped",
            "connected": self.connected,
            "algoTradingEnabled": self.algo,
            "account": {
                "login": self.login,
                "server": self.server,
                "company": "Fake",
                "currency": "USD",
                "balance": self.equity,
                "equity": self.equity,
            },
        }

    def call(
        self, method: str, params: dict | None = None, timeout: float | None = None
    ):
        params = params or {}
        if not self.connected:
            raise MarketDataError("offline", code="not_connected")
        if method == "ensure":
            return True
        if method == "resolve":
            if params["symbol"] not in self.symbols:
                raise SymbolNotFound(params["symbol"])
            return params["symbol"]
        if method == "symbols":
            return [{"name": name} for name in self.symbols]
        if method == "tick":
            return self._tick(params["symbol"])
        if method == "mt5":
            return getattr(self, "_" + params["fn"])(
                *params.get("args", []), **params.get("kwargs", {})
            )
        raise MarketDataError(method, code="unknown_method")

    # -- MT5 functions ---------------------------------------------------------------
    def _tick(self, symbol: str) -> dict[str, Any] | None:
        price = self.symbols.get(symbol)
        if price is None:
            return None
        return {
            "symbol": symbol,
            "bid": price,
            "ask": round(price + 0.0002, 5),
            "time_msc": int(time.time() * 1000),
            "time": int(time.time()),
        }

    def _account_info(self):
        return {
            "login": self.login,
            "server": self.server,
            "trade_allowed": True,
            "trade_expert": True,
            "balance": self.equity,
            "equity": self.equity,
            "currency": "USD",
        }

    def _terminal_info(self):
        return {
            "trade_allowed": self.algo,
            "tradeapi_disabled": False,
            "connected": True,
        }

    def _positions_get(self, ticket=None, **_):
        with self.lock:
            rows = list(self.positions.values())
        return [dict(r) for r in rows if ticket is None or r["ticket"] == ticket]

    def _orders_get(self, ticket=None, **_):
        with self.lock:
            rows = list(self.orders.values())
        return [dict(r) for r in rows if ticket is None or r["ticket"] == ticket]

    def _symbol_info(self, symbol):
        if symbol not in self.symbols:
            return None
        return {
            "name": symbol,
            "visible": True,
            "digits": 5,
            "point": 0.00001,
            "trade_tick_size": 0.00001,
            "trade_tick_value": 1.0,
            "trade_contract_size": 100000,
            "trade_stops_level": 0,
            "volume_min": 0.01,
            "volume_max": 50.0,
            "volume_step": 0.01,
            "filling_mode": 1,
            "trade_exemode": 0,
        }

    def _symbol_info_tick(self, symbol):
        return self._tick(symbol)

    def _symbol_select(self, symbol, enable=True):
        return symbol in self.symbols

    def _last_error(self):
        return [1, "Success"]

    def _order_check(self, request):
        return {"retcode": 0, "comment": "Done"}

    def _order_send(self, request):
        self.sent.append(dict(request))
        if self.fail == "unknown":
            raise MarketDataError("timeout", code="ipc_timeout")
        if self.fail == "reject":
            return {
                "retcode": 10006,
                "comment": "Rejected",
                "order": 0,
                "deal": 0,
                "volume": 0.0,
                "price": 0.0,
            }
        c = CONSTANTS
        action = request["action"]
        ticket = 0
        with self.lock:
            if action == c.TRADE_ACTION_DEAL and request.get("position"):
                position = self.positions[request["position"]]
                position["volume"] = round(position["volume"] - request["volume"], 8)
                ticket = position["ticket"]
                if position["volume"] <= 1e-9:
                    del self.positions[ticket]
            elif action == c.TRADE_ACTION_DEAL:
                ticket = next(_tickets)
                self.positions[ticket] = self.position(
                    ticket,
                    request["symbol"],
                    request["type"],
                    request["volume"],
                    sl=request.get("sl", 0.0),
                    tp=request.get("tp", 0.0),
                    comment=request.get("comment", ""),
                )
            elif action == c.TRADE_ACTION_PENDING:
                ticket = next(_tickets)
                self.orders[ticket] = self.order(
                    ticket,
                    request["symbol"],
                    request["type"],
                    request["volume"],
                    request["price"],
                    sl=request.get("sl", 0.0),
                    tp=request.get("tp", 0.0),
                    comment=request.get("comment", ""),
                )
            elif action == c.TRADE_ACTION_SLTP:
                ticket = request["position"]
                self.positions[ticket].update(sl=request["sl"], tp=request["tp"])
            elif action == c.TRADE_ACTION_MODIFY:
                ticket = request["order"]
                self.orders[ticket].update(
                    price_open=request["price"], sl=request["sl"], tp=request["tp"]
                )
            elif action == c.TRADE_ACTION_REMOVE:
                ticket = request["order"]
                self.orders.pop(ticket, None)
        return {
            "retcode": c.TRADE_RETCODE_DONE,
            "comment": "Done",
            "order": ticket,
            "deal": ticket,
            "volume": float(request.get("volume", 0.0)),
            "price": float(request.get("price", 0.0) or 0.0),
        }

    # -- helpers for tests -----------------------------------------------------------
    def position(
        self,
        ticket,
        symbol,
        side_type,
        volume,
        *,
        sl=0.0,
        tp=0.0,
        comment="",
        opened=None,
    ):
        return {
            "ticket": ticket,
            "symbol": symbol,
            "type": side_type,
            "volume": float(volume),
            "price_open": self.symbols.get(symbol, 1.0),
            "sl": float(sl or 0.0),
            "tp": float(tp or 0.0),
            "time": opened if opened is not None else int(time.time()),
            "comment": comment,
            "magic": 0,
        }

    def order(
        self, ticket, symbol, order_type, volume, price, *, sl=0.0, tp=0.0, comment=""
    ):
        return {
            "ticket": ticket,
            "symbol": symbol,
            "type": order_type,
            "volume_current": float(volume),
            "volume_initial": float(volume),
            "price_open": float(price),
            "sl": float(sl or 0.0),
            "tp": float(tp or 0.0),
            "time_setup": int(time.time()),
            "type_time": 0,
            "time_expiration": 0,
            "comment": comment,
        }

    def open(self, symbol="EURUSD", side_type=0, volume=1.0, **values) -> int:
        """Simulate a manual/EA trade on this account (master side)."""

        ticket = next(_tickets)
        with self.lock:
            self.positions[ticket] = self.position(
                ticket, symbol, side_type, volume, **values
            )
        return ticket

    def place(
        self, symbol="EURUSD", order_type=2, volume=1.0, price=1.0, **values
    ) -> int:
        ticket = next(_tickets)
        with self.lock:
            self.orders[ticket] = self.order(
                ticket, symbol, order_type, volume, price, **values
            )
        return ticket
