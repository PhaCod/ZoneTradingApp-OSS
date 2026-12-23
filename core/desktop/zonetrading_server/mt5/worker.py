"""MT5 worker process: binds one terminal and serves the launcher over IPC.

Started as ``ZoneTradingServer.exe --mt5-worker --ipc-port N --instance ID``
(frozen) or ``python -m zonetrading_server --mt5-worker ...`` (source). The
authkey arrives in an environment variable that is removed on start; the
password arrives inside the ``initialize`` request and is never logged.
The worker never trades on its own: ``order_send`` runs only when Core's
LiveTrading asks for it.
"""

from __future__ import annotations

import argparse
import importlib
import logging
import ntpath
import os
import sys
import time
from datetime import datetime, timezone
from typing import Any

from zonetrading_server.environment import ensure_core_importable, is_frozen
from zonetrading_server.mt5 import protocol

ensure_core_importable()

logger = logging.getLogger("zonetrading_server.mt5_worker")
# Tests point this at a fake module; ignored in frozen builds.
MODULE_ENV = "ZONETRADING_MT5_MODULE"

# Mirrors BE.mt5_instances.REMOTE_FUNCTIONS (a test keeps them equal); the
# worker avoids importing Core's web modules.
REMOTE_FUNCTIONS = frozenset(
    {
        "account_info",
        "terminal_info",
        "positions_get",
        "orders_get",
        "symbol_info",
        "symbol_info_tick",
        "symbol_select",
        "order_check",
        "order_send",
        "last_error",
    }
)
AUTH_FAILED = -6
INVALID_PARAMS = -2
NOT_CONNECTED_CODES = {-10000, -10001, -10002, -10003, -10004, -10005}


class WorkerError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def load_mt5_module():
    name = os.environ.get(MODULE_ENV) if not is_frozen() else None
    return importlib.import_module(name or "MetaTrader5")


def classify_initialize_error(
    last_error: Any, path: str, has_login: bool
) -> tuple[str, str]:
    """Map ``mt5.last_error()`` after a failed initialize to (code, message)."""

    try:
        number, text = int(last_error[0]), str(last_error[1])
    except (TypeError, ValueError, IndexError):
        number, text = -1, str(last_error)
    lowered = text.lower()
    if not os.path.isfile(path):
        return "terminal_not_found", text
    if "server" in lowered and any(
        word in lowered for word in ("not found", "unknown", "invalid", "no ")
    ):
        return "server_not_found", text
    if number == AUTH_FAILED or "authoriz" in lowered:
        # MT5 also reports an unknown trade server as an authorization failure.
        return ("auth_failed" if has_login else "not_logged_in"), text
    if number == INVALID_PARAMS:
        return "invalid_params", text
    if number in NOT_CONNECTED_CODES:
        return "terminal_start_failed", text
    return "initialize_failed", text


class WorkerService:
    def __init__(self, mt5: Any, instance_id: str = "") -> None:
        from BE.broker_clock import UtcMt5

        self.raw = mt5
        self.mt5 = UtcMt5(mt5, os.getenv("MT5_SYMBOL", "XAUUSD"))
        self.instance_id = instance_id
        self.options: dict[str, Any] | None = None
        self.path: str | None = None
        self.initialized = False
        self.running = True
        self._tick_selected: dict[str, float] = {}

    # -- lifecycle -----------------------------------------------------------
    def hello(self) -> dict[str, Any]:
        return {
            "pid": os.getpid(),
            "instance": self.instance_id,
            "python": sys.version.split()[0],
            "package": str(getattr(self.raw, "__version__", "")),
        }

    def initialize(
        self,
        path: str,
        portable: bool = False,
        login: int | None = None,
        password: str | None = None,
        server: str | None = None,
        timeout: int = 60000,
    ) -> dict[str, Any]:
        self._tick_selected.clear()
        kwargs: dict[str, Any] = {"portable": bool(portable)}
        kwargs["timeout"] = int(timeout)
        if login:
            kwargs["login"] = int(login)
            if password:
                kwargs["password"] = str(password)
            if server:
                kwargs["server"] = str(server)
        if self.initialized:
            self.raw.shutdown()
            self.initialized = False
        self.options = None
        self.path = None
        # The native package takes the executable as an unnamed positional
        # parameter. A keyword can leave it searching for the default terminal.
        if not self.raw.initialize(path, **kwargs):
            code, message = classify_initialize_error(
                self.raw.last_error(), path, bool(login)
            )
            self.raw.shutdown()
            raise WorkerError(code, message)
        self.initialized = True
        self.options = kwargs
        self.path = path
        self._verify_identity()
        self._choose_clock_symbol()
        return self.status()

    def _choose_clock_symbol(self) -> None:
        """Point the broker clock at a symbol that exists on this account.

        UtcMt5 learns the server's UTC offset from a live tick of its default
        symbol. Brokers that rename it (XAUUSD.prop, XAUUSDm) would otherwise
        leave deal/position times in server time, misplacing them on charts.
        """
        preferred = os.getenv("MT5_SYMBOL", "XAUUSD")
        try:
            if self.raw.symbol_info(preferred) is not None:
                self.mt5.default_symbol = preferred
                return
            rows = list(self.raw.symbols_get() or ())
        except Exception:
            return
        names = [
            row.name for row in rows if isinstance(getattr(row, "name", None), str)
        ]
        folded = preferred.casefold()
        choice = next(
            (name for name in names if name.casefold().startswith(folded)), None
        ) or next((row.name for row in rows if getattr(row, "visible", False)), None)
        if choice is None:
            return
        try:
            self.raw.symbol_select(choice, True)
        except Exception:
            pass
        self.mt5.default_symbol = choice

    def _verify_identity(self) -> None:
        terminal = self.raw.terminal_info()
        actual = getattr(terminal, "path", None)
        expected = ntpath.normcase(ntpath.normpath(ntpath.dirname(self.path or "")))
        if not actual or ntpath.normcase(ntpath.normpath(actual)) != expected:
            self._identity_error(
                "terminal_mismatch",
                "Connected terminal is not the configured installation",
            )
        options = self.options or {}
        data_path = getattr(terminal, "data_path", None)
        if (
            options.get("portable")
            and data_path
            and ntpath.normcase(ntpath.normpath(data_path)) != expected
        ):
            self._identity_error(
                "terminal_mismatch", "Portable terminal is using another data folder"
            )
        login, server = options.get("login"), options.get("server")
        account = self.raw.account_info()
        if login and (
            account is None
            or int(account.login) != login
            or (server and str(account.server).casefold() != server.casefold())
        ):
            self._identity_error(
                "auth_failed", "Terminal is logged in to another account"
            )

    def _identity_error(self, code: str, message: str) -> None:
        self.raw.shutdown()
        self.initialized = False
        self.options = None
        self.path = None
        raise WorkerError(code, message)

    def status(self) -> dict[str, Any]:
        terminal = self.raw.terminal_info() if self.initialized else None
        if terminal is not None:
            self._verify_identity()
        account = self.raw.account_info() if terminal is not None else None
        return {
            "connected": bool(terminal is not None and terminal.connected),
            "initialized": self.initialized,
            "terminalPath": getattr(terminal, "path", None),
            "ping": getattr(terminal, "ping_last", None),
            "tradeAllowed": bool(getattr(terminal, "trade_allowed", False)),
            "account": (
                None
                if account is None
                else {
                    "login": int(account.login),
                    "server": str(account.server),
                    "company": str(account.company),
                    "currency": str(account.currency),
                    "balance": float(account.balance),
                    "equity": float(getattr(account, "equity", account.balance)),
                    "margin": float(getattr(account, "margin", 0.0) or 0.0),
                    "marginFree": float(getattr(account, "margin_free", 0.0) or 0.0),
                    "name": str(getattr(account, "name", "")),
                    "tradeMode": int(getattr(account, "trade_mode", 0)),
                }
            ),
        }

    def ensure(self) -> bool:
        if self.initialized and self.raw.terminal_info() is not None:
            self._verify_identity()
            return True
        if self.options is None or self.path is None:
            raise WorkerError("not_connected", "MT5 instance is not initialized")
        # One reconnect with the same options; callers never retry on top.
        self._tick_selected.clear()
        if self.initialized:
            self.raw.shutdown()
        self.initialized = bool(self.raw.initialize(self.path, **self.options))
        if not self.initialized:
            raise WorkerError("not_connected", "MT5 terminal is not connected")
        self._verify_identity()
        return True

    def shutdown(self) -> bool:
        self.running = False
        if self.initialized:
            self.raw.shutdown()
            self.initialized = False
        if isinstance(self.options, dict):
            if "password" in self.options:
                self.options["password"] = ""
            self.options.clear()
        self.options = None
        return True

    # -- data ----------------------------------------------------------------
    def resolve(self, symbol: str) -> str:
        self.ensure()
        info = self.raw.symbol_info(symbol)
        if info is None:
            raise WorkerError("symbol_not_found", f"Unknown symbol: {symbol}")
        if not info.visible and not self.raw.symbol_select(symbol, True):
            raise WorkerError("symbol_not_found", f"Symbol unavailable: {symbol}")
        return symbol

    def mt5_call(
        self, fn: str, args: list | None = None, kwargs: dict | None = None
    ) -> Any:
        if fn not in REMOTE_FUNCTIONS:
            raise WorkerError("forbidden", f"Function not allowed: {fn}")
        self.ensure()
        method = getattr(self.mt5, fn)
        # Native MT5 order_check/order_send treat even **{} as keyword mode,
        # rejecting a positional request with "Unnamed arguments not allowed".
        result = method(*(args or ()), **kwargs) if kwargs else method(*(args or ()))
        if fn == "order_check" and result is None:
            # A later ensure/account read may overwrite last_error with Success.
            # Preserve this pre-send failure at the worker boundary.
            raise WorkerError("order_check_failed", str(self.raw.last_error()))
        return result

    def symbols(self) -> list[Any]:
        self.ensure()
        return list(self.raw.symbols_get() or ())

    def history(self, limit: int = 100) -> list[dict[str, Any]]:
        from BE.instance_history import read_instance_history

        self.ensure()
        return read_instance_history(self.mt5, int(limit))

    def deals(self, fromSec: int, toSec: int) -> list[dict[str, Any]]:
        """Read-only bounded deal history (UTC) for account-level metrics."""
        from BE.challenge_metrics import read_deals

        self.ensure()
        try:
            return read_deals(self.mt5, int(fromSec), int(toSec))
        except ValueError as error:
            raise WorkerError("invalid_params", str(error)) from error
        except RuntimeError as error:
            raise WorkerError("source_error", str(error)) from error

    def candles(
        self,
        symbol: str,
        timeframe: str,
        label: str,
        limit: int,
        fromMs: int | None = None,
        toMs: int | None = None,
        strict: bool = False,
    ) -> dict[str, Any]:
        actual = self.resolve(symbol)
        constant = getattr(self.raw, f"TIMEFRAME_{timeframe}", None)
        if constant is None:
            raise WorkerError("unsupported_timeframe", f"Unsupported: {timeframe}")
        if fromMs is None and toMs is None:
            rows = self.mt5.copy_rates_from_pos(actual, constant, 0, int(limit))
        else:
            start = datetime.fromtimestamp((fromMs or 0) / 1000, timezone.utc)
            end = datetime.fromtimestamp(
                (toMs if toMs is not None else time.time() * 1000) / 1000, timezone.utc
            )
            rows = self.mt5.copy_rates_range(actual, constant, start, end)
        if rows is None:
            raise WorkerError("source_error", str(self.raw.last_error()))
        bars = []
        for row in protocol.to_plain(rows):
            seconds = int(row["time"])
            bars.append(
                {
                    "time": seconds,
                    "timestamp": datetime.fromtimestamp(seconds, timezone.utc)
                    .isoformat()
                    .replace("+00:00", "Z"),
                    "open": float(row["open"]),
                    "high": float(row["high"]),
                    "low": float(row["low"]),
                    "close": float(row["close"]),
                    "volume": float(row["tick_volume"]),
                }
            )
        if strict and fromMs is not None and toMs is not None:
            bars = [bar for bar in bars if fromMs <= bar["time"] * 1000 < toMs]
        if fromMs is None or toMs is None:
            bars = bars[-int(limit) :]
        return {"symbol": actual, "timeframe": label, "candles": bars}

    def _tick(self, symbol: str) -> dict[str, Any] | None:
        value = self.mt5.symbol_info_tick(symbol)
        if value is None:
            return None
        return {
            "symbol": symbol,
            "bid": float(value.bid),
            "ask": float(value.ask),
            "last": float(value.last),
            "time": int(value.time),
            "timeMsc": int(value.time_msc),
            "occurredAt": int(value.time_msc),
        }

    def tick(self, symbol: str) -> dict[str, Any]:
        actual = self.resolve(symbol)
        value = self._tick(actual)
        if value is None:
            raise WorkerError("source_unavailable", f"No tick for {actual}")
        return value

    def ticks(self, symbols: list[str]) -> dict[str, Any]:
        self.ensure()
        result = {}
        for symbol in symbols:
            now = time.monotonic()
            if now - self._tick_selected.get(symbol, float("-inf")) >= 30:
                info = self.raw.symbol_info(symbol)
                if info is None or (
                    not info.visible and not self.raw.symbol_select(symbol, True)
                ):
                    continue
                if len(self._tick_selected) >= 4096:
                    self._tick_selected.clear()
                self._tick_selected[symbol] = now
            tick = self._tick(symbol)
            if tick is None:
                self._tick_selected.pop(symbol, None)
            if tick is not None:
                result[symbol] = tick
        return result

    def market_read(self, fn: str, args=None, kwargs=None):
        from BE.managed_market import READ_FUNCTIONS

        if fn not in READ_FUNCTIONS:
            raise WorkerError("method_not_allowed", "Not a market read method")
        self.ensure()
        args = list(args or [])
        # IPC serializes UTC datetimes to epoch seconds; restore them for UtcMt5.
        dates = {
            "copy_rates_range": (2, 3),
            "copy_ticks_range": (1, 2),
            "copy_ticks_from": (1,),
        }
        for index in dates.get(fn, ()):
            args[index] = datetime.fromtimestamp(args[index], timezone.utc)
        return getattr(self.mt5, fn)(*args, **(kwargs or {}))

    def tick_candles(
        self, symbol: str, seconds: int, start_ms: int, end_ms: int
    ) -> list[dict[str, Any]]:
        """Second candles of one tick block; only the candles cross the IPC."""
        from BE.second_candles import aggregate_tick_candles

        self.ensure()
        rows = self.mt5.copy_ticks_range(
            str(symbol),
            datetime.fromtimestamp(int(start_ms) // 1000, timezone.utc),
            datetime.fromtimestamp((int(end_ms) + 999) // 1000, timezone.utc),
            self.raw.COPY_TICKS_ALL,
        )
        if rows is None:
            raise WorkerError(
                "history_unavailable",
                f"MT5 tick history unavailable: {self.raw.last_error()}",
            )
        return aggregate_tick_candles(rows, int(seconds), int(start_ms), int(end_ms))

    # -- indicator bridge ------------------------------------------------------
    def bridge_paths(self) -> dict[str, Any]:
        """Install and data folders of this terminal (for the indicator bridge)."""

        self.ensure()
        symbol = str(getattr(self.mt5, "default_symbol", "") or "")
        try:
            self.mt5.symbol_info_tick(symbol)  # syncs the broker clock
        except Exception:
            pass
        info = self.raw.terminal_info()
        if info is None:
            raise WorkerError("terminal_info", str(self.raw.last_error()))
        return {
            "path": str(getattr(info, "path", "") or ""),
            "dataPath": str(getattr(info, "data_path", "") or ""),
            "symbol": str(getattr(self.mt5, "default_symbol", "") or ""),
            "portable": bool((self.options or {}).get("portable")),
            "clock": str(getattr(getattr(self.mt5, "clock", None), "mode", "UTC")),
        }

    def bridge_start(self, script: str) -> dict[str, Any]:
        """Restart this terminal with the read-only bridge script (see bridge_launch)."""

        from pathlib import Path

        from zonetrading_server.mt5 import bridge_launch

        if not self.path or self.options is None:
            raise WorkerError("not_initialized", "Terminal is not connected.")
        if not script.replace("\\", "").replace("_", "").isalnum():
            raise WorkerError("invalid_params", "Invalid script name.")
        paths = self.bridge_paths()
        symbol = paths["symbol"] or "EURUSD"
        if not symbol.isascii():
            symbol = "EURUSD"
        config = bridge_launch.write_config(Path(paths["dataPath"]), script, symbol)
        options = dict(self.options)
        terminal = Path(self.path)
        self.raw.shutdown()
        self.initialized = False
        if not bridge_launch.close_terminal(terminal):
            raise WorkerError("terminal_busy", "The terminal did not close.")
        bridge_launch.launch(terminal, bool(options.get("portable")), config)
        time.sleep(2.0)
        return self.initialize(self.path, **options)

    def handle(self, message: dict[str, Any]) -> dict[str, Any]:
        request_id = message.get("id")
        method = message.get("method")
        params = message.get("params") or {}
        handlers = {
            "hello": self.hello,
            "initialize": self.initialize,
            "status": self.status,
            "ensure": self.ensure,
            "shutdown": self.shutdown,
            "resolve": self.resolve,
            "mt5": self.mt5_call,
            "market_read": self.market_read,
            "symbols": self.symbols,
            "candles": self.candles,
            "tick": self.tick,
            "ticks": self.ticks,
            "history": self.history,
            "deals": self.deals,
            "tick_candles": self.tick_candles,
            "bridge_paths": self.bridge_paths,
            "bridge_start": self.bridge_start,
        }
        handler = handlers.get(method)
        if handler is None:
            return protocol.error_response(request_id, "unknown_method", str(method))
        try:
            result = handler(**params)
        except WorkerError as error:
            return protocol.error_response(request_id, error.code, str(error))
        except TypeError as error:
            return protocol.error_response(request_id, "invalid_params", str(error))
        except Exception as error:  # report, never crash the loop
            logger.exception("Worker %s failed", method)
            return protocol.error_response(
                request_id, "worker_exception", type(error).__name__
            )
        return {"id": request_id, "ok": True, "result": protocol.to_plain(result)}


def run_worker(argv: list[str]) -> int:
    from multiprocessing.connection import Client

    parser = argparse.ArgumentParser(prog="ZoneTradingServer --mt5-worker")
    parser.add_argument(protocol.WORKER_FLAG, action="store_true", dest="worker")
    parser.add_argument("--ipc-port", type=int, required=True)
    parser.add_argument("--instance", default="")
    args = parser.parse_args(argv)
    authkey_hex = os.environ.pop(protocol.AUTHKEY_ENV, "")
    if not authkey_hex:
        return 3
    logging.basicConfig(level=logging.INFO, stream=sys.stderr or None)
    connection = Client(
        ("127.0.0.1", args.ipc_port), authkey=bytes.fromhex(authkey_hex)
    )
    service = WorkerService(load_mt5_module(), args.instance)
    try:
        while service.running:
            try:
                message = protocol.receive(connection)
            except (EOFError, OSError):
                break
            protocol.send_reply(connection, service.handle(message))
    finally:
        try:
            service.shutdown()
        finally:
            connection.close()
    return 0


if __name__ == "__main__":
    sys.exit(run_worker(sys.argv[1:]))
