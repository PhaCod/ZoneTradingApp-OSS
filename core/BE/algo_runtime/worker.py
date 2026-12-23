"""Cross-platform isolated multiprocessing strategy worker (Issue #10).

Design invariants:
- NEVER uses ``resource.RLIMIT_AS`` (fails on macOS ARM64).
- Uses ``multiprocessing`` child process + wall-clock timeout (``terminate()`` -> ``kill()``),
  best-effort ``RLIMIT_CPU``, and stdlib RSS memory watchdog (``resource.getrusage`` / ``/proc``).
- Strict IPC boundary: child worker receives market/strategy payloads only and has NO
  broker credentials or ``ExecutionRouter`` access. It emits serializable ``OrderIntent``
  dicts over IPC; the parent validates and dispatches them through ``ExecutionRouter``.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
import importlib
import math
import multiprocessing
import os
from pathlib import Path
import queue as stdlib_queue
import re
import sys
import time
import traceback
from typing import Any, Literal
from uuid import uuid4

try:
    import resource
except ImportError:  # pragma: no cover - Windows fallback
    resource = None  # type: ignore[assignment]

OrderSide = Literal["BUY", "SELL"]
OrderType = Literal["MARKET", "LIMIT", "STOP"]

_SECRET_ENV_MARKERS = (
    "SECRET",
    "API_KEY",
    "TOKEN",
    "PASSWORD",
    "PASS_PHRASE",
    "PASSPHRASE",
    "PRIVATE_KEY",
    "ZT_VAULT",
)


class WorkerTimeoutError(TimeoutError):
    """Raised when the isolated worker exceeds its wall-clock tick timeout."""


class WorkerMemoryLimitError(MemoryError):
    """Raised when the isolated worker exceeds its configured RSS memory limit."""


class WorkerExecutionError(RuntimeError):
    """Raised when the isolated worker crashes or returns an execution error."""


@dataclass(frozen=True)
class OrderIntent:
    """Serializable order intent emitted by an isolated strategy worker over IPC."""

    symbol: str
    side: OrderSide
    quantity: float
    order_type: OrderType = "MARKET"
    price: float | None = None
    stop_loss: float | None = None
    take_profit: float | None = None
    reduce_only: bool = False
    intent_id: str = field(default_factory=lambda: f"intent_{uuid4().hex[:12]}")
    reason: str = ""
    timestamp_ms: int = 0

    def __post_init__(self) -> None:
        sym = str(self.symbol or "").strip()
        if not sym:
            raise ValueError("OrderIntent requires a non-empty symbol.")
        side = str(self.side or "").strip().upper()
        if side not in ("BUY", "SELL"):
            raise ValueError(f"OrderIntent side must be BUY or SELL (got {self.side!r}).")
        otype = str(self.order_type or "MARKET").strip().upper()
        if otype not in ("MARKET", "LIMIT", "STOP"):
            raise ValueError(f"OrderIntent order_type must be MARKET/LIMIT/STOP (got {self.order_type!r}).")
        if (
            isinstance(self.quantity, bool)
            or not isinstance(self.quantity, (int, float))
            or not math.isfinite(float(self.quantity))
            or float(self.quantity) <= 0
        ):
            raise ValueError(f"OrderIntent quantity must be positive and finite (got {self.quantity!r}).")
        for fname, val in (
            ("price", self.price),
            ("stop_loss", self.stop_loss),
            ("take_profit", self.take_profit),
        ):
            if val is not None:
                if (
                    isinstance(val, bool)
                    or not isinstance(val, (int, float))
                    or not math.isfinite(float(val))
                    or float(val) <= 0
                ):
                    raise ValueError(f"OrderIntent {fname} must be positive and finite when set (got {val!r}).")
        if otype in ("LIMIT", "STOP") and self.price is None:
            raise ValueError(f"OrderIntent with order_type={otype} requires price.")

        object.__setattr__(self, "symbol", sym)
        object.__setattr__(self, "side", side)
        object.__setattr__(self, "order_type", otype)
        object.__setattr__(self, "quantity", float(self.quantity))
        object.__setattr__(self, "price", float(self.price) if self.price is not None else None)
        object.__setattr__(self, "stop_loss", float(self.stop_loss) if self.stop_loss is not None else None)
        object.__setattr__(self, "take_profit", float(self.take_profit) if self.take_profit is not None else None)
        object.__setattr__(self, "reduce_only", bool(self.reduce_only))
        object.__setattr__(self, "intent_id", str(self.intent_id or f"intent_{uuid4().hex[:12]}"))
        object.__setattr__(self, "reason", str(self.reason or ""))
        object.__setattr__(self, "timestamp_ms", int(self.timestamp_ms or 0))

    def to_dict(self) -> dict[str, Any]:
        return {
            "intentId": self.intent_id,
            "symbol": self.symbol,
            "side": self.side,
            "orderType": self.order_type,
            "quantity": self.quantity,
            "price": self.price,
            "stopLoss": self.stop_loss,
            "takeProfit": self.take_profit,
            "reduceOnly": self.reduce_only,
            "reason": self.reason,
            "timestampMs": self.timestamp_ms,
        }

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> OrderIntent:
        if not isinstance(raw, dict):
            raise ValueError("OrderIntent payload must be a dict.")
        return cls(
            intent_id=str(
                raw.get("intentId")
                or raw.get("intent_id")
                or raw.get("clientOrderId")
                or raw.get("client_order_id")
                or f"intent_{uuid4().hex[:12]}"
            ),
            symbol=str(raw.get("symbol") or ""),
            side=raw.get("side"),  # type: ignore[arg-type]
            order_type=raw.get("orderType") or raw.get("order_type") or "MARKET",  # type: ignore[arg-type]
            quantity=raw.get("quantity"),  # type: ignore[arg-type]
            price=raw.get("price"),
            stop_loss=raw.get("stopLoss") if "stopLoss" in raw else raw.get("stop_loss"),
            take_profit=raw.get("takeProfit") if "takeProfit" in raw else raw.get("take_profit"),
            reduce_only=bool(raw.get("reduceOnly") if "reduceOnly" in raw else raw.get("reduce_only", False)),
            reason=str(raw.get("reason") or ""),
            timestamp_ms=int(raw.get("timestampMs") or raw.get("timestamp_ms") or 0),
        )


def get_self_rss_bytes() -> int:
    """Return current process RSS memory in bytes using stdlib only."""
    # Prefer /proc/self/status on Linux for exact current VmRSS.
    proc_status = Path("/proc/self/status")
    if proc_status.is_file():
        try:
            for line in proc_status.read_text(encoding="utf-8", errors="ignore").splitlines():
                if line.startswith("VmRSS:"):
                    parts = line.split()
                    if len(parts) >= 2:
                        return int(parts[1]) * 1024
        except OSError:
            pass

    if resource is not None:
        try:
            usage = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
            # macOS reports ru_maxrss in bytes; Linux reports kilobytes.
            if sys.platform == "darwin":
                return int(usage)
            return int(usage) * 1024
        except Exception:
            pass
    return 0


def get_pid_rss_bytes(pid: int) -> int:
    """Best-effort RSS lookup in bytes for a child PID using ``/proc`` on Linux."""
    proc_status = Path(f"/proc/{int(pid)}/status")
    if proc_status.is_file():
        try:
            for line in proc_status.read_text(encoding="utf-8", errors="ignore").splitlines():
                if line.startswith("VmRSS:"):
                    parts = line.split()
                    if len(parts) >= 2:
                        return int(parts[1]) * 1024
        except OSError:
            pass
    return 0


def _sanitize_child_environment() -> None:
    """Remove broker/auth secrets from child worker env so IPC boundary stays strict."""
    for key in list(os.environ.keys()):
        upper = key.upper()
        if any(marker in upper for marker in _SECRET_ENV_MARKERS):
            os.environ.pop(key, None)


def _apply_cpu_rlimit(cpu_limit_sec: int | None) -> None:
    """Apply best-effort ``RLIMIT_CPU`` only (never ``RLIMIT_AS`` on macOS ARM64)."""
    if resource is None or cpu_limit_sec is None or cpu_limit_sec <= 0:
        return
    rlimit_cpu = getattr(resource, "RLIMIT_CPU", None)
    if rlimit_cpu is None:
        return
    try:
        _soft, hard = resource.getrlimit(rlimit_cpu)
        limit = int(max(1, cpu_limit_sec))
        if hard == resource.RLIM_INFINITY:
            resource.setrlimit(rlimit_cpu, (limit, limit))
        else:
            capped = min(limit, int(hard))
            resource.setrlimit(rlimit_cpu, (capped, int(hard)))
    except (ValueError, OSError, AttributeError):
        pass


def _builtin_strategy_eval(
    strategy_name: str,
    params: dict[str, Any],
    tick: dict[str, Any],
    state: dict[str, Any],
) -> list[dict[str, Any]]:
    name = strategy_name.strip().lower()
    if name == "signal_passthrough":
        sig = tick.get("signal")
        if isinstance(sig, dict):
            return [sig]
        if isinstance(sig, list):
            return [item for item in sig if isinstance(item, dict)]
        return []

    symbol = str(tick.get("symbol") or params.get("symbol") or "XAUUSD")
    close = tick.get("close", tick.get("price"))
    if close is None or isinstance(close, bool) or not math.isfinite(float(close)):
        return []
    price = float(close)
    qty = float(params.get("quantity") or 0.1)

    closes: list[float] = state.setdefault("closes", [])
    closes.append(price)
    if len(closes) > 500:
        del closes[: len(closes) - 500]

    if name == "ema_crossover":
        fast_len = max(1, int(params.get("fast", 3)))
        slow_len = max(fast_len + 1, int(params.get("slow", 7)))
        if len(closes) < slow_len + 1:
            return []

        def _ema(vals: list[float], length: int) -> list[float]:
            alpha = 2.0 / (length + 1.0)
            out = [vals[0]]
            for v in vals[1:]:
                out.append(alpha * v + (1.0 - alpha) * out[-1])
            return out

        fast = _ema(closes, fast_len)
        slow = _ema(closes, slow_len)
        prev_diff = fast[-2] - slow[-2]
        curr_diff = fast[-1] - slow[-1]
        in_pos = bool(state.get("in_position", False))
        if not in_pos and prev_diff <= 0.0 and curr_diff > 0.0:
            state["in_position"] = True
            return [
                {
                    "symbol": symbol,
                    "side": "BUY",
                    "orderType": "MARKET",
                    "quantity": qty,
                    "stopLoss": round(price * 0.99, 6),
                    "takeProfit": round(price * 1.02, 6),
                    "reason": "ema_bull_cross",
                }
            ]
        if in_pos and prev_diff >= 0.0 and curr_diff < 0.0:
            state["in_position"] = False
            return [
                {
                    "symbol": symbol,
                    "side": "SELL",
                    "orderType": "MARKET",
                    "quantity": qty,
                    "reduceOnly": True,
                    "reason": "ema_bear_cross_exit",
                }
            ]
        return []

    raise ValueError(f"Unsupported built-in strategy '{strategy_name}'.")


BUILTIN_STRATEGIES: frozenset[str] = frozenset(
    {"signal_passthrough", "ema_crossover"}
)
ALLOWED_STRATEGY_MODULE_PREFIXES: tuple[str, ...] = (
    "BE.algo_runtime.",
    "zonetrading_sdk.",
)
_VALID_IDENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


def validate_strategy_spec(strategy: str) -> str:
    """Validate a strategy string against built-in names and module allowlist.

    Prevents arbitrary module imports (e.g. ``os:system``, ``subprocess:Popen``,
    ``builtins:eval``) and private/dunder attribute traversal.
    """
    raw = str(strategy or "signal_passthrough").strip()
    if not raw:
        raise ValueError("Strategy specification must not be empty.")
    if ":" in raw:
        mod_name, attr_name = raw.split(":", 1)
        mod_name = mod_name.strip()
        attr_name = attr_name.strip()
        if not any(mod_name.startswith(prefix) for prefix in ALLOWED_STRATEGY_MODULE_PREFIXES):
            raise ValueError(
                f"Disallowed strategy module '{mod_name}'. "
                f"Allowed prefixes: {', '.join(ALLOWED_STRATEGY_MODULE_PREFIXES)}"
            )
        segments = mod_name.split(".")
        if not all(_VALID_IDENT_RE.match(seg) for seg in segments):
            raise ValueError(f"Invalid strategy module path '{mod_name}'.")
        if not attr_name or attr_name.startswith("_") or not _VALID_IDENT_RE.match(attr_name):
            raise ValueError(
                f"Invalid strategy callable attribute '{attr_name}' "
                "(must be a public Python identifier)."
            )
        return f"{mod_name}:{attr_name}"
    if raw not in BUILTIN_STRATEGIES:
        raise ValueError(
            f"Unsupported built-in strategy '{raw}'. "
            f"Allowed built-ins: {sorted(BUILTIN_STRATEGIES)}"
        )
    return raw


class _WorkerExecutionPort:
    """IPC-safe ``ExecutionPort`` adapter capturing ``StrategyBase`` orders as ``OrderIntent``s.

    Runs strictly inside the isolated child process with NO broker credentials or
    ``ExecutionRouter`` access.
    """

    def __init__(self) -> None:
        self._pending: list[dict[str, Any]] = []

    def submit_order(self, req: Any) -> None:
        self._pending.append(
            {
                "intentId": str(getattr(req, "client_order_id", "") or f"intent_{uuid4().hex[:12]}"),
                "symbol": str(getattr(req, "symbol", "")),
                "side": str(getattr(req, "side", "BUY")).upper(),
                "orderType": str(getattr(req, "order_type", "MARKET")).upper(),
                "quantity": float(getattr(req, "quantity", 0.0)),
                "price": getattr(req, "price", None),
                "stopLoss": getattr(req, "stop_loss", None),
                "takeProfit": getattr(req, "take_profit", None),
                "reduceOnly": bool(getattr(req, "reduce_only", False)),
                "reason": str(getattr(req, "comment", "") or "strategy_base"),
            }
        )
        return None

    def modify_order(
        self, order_id: str, mod: Any, *, strategy_id: str | None = None
    ) -> None:
        return None

    def cancel_order(self, order_id: str, *, strategy_id: str | None = None) -> None:
        return None

    def close_position(
        self,
        position_id: str | None = None,
        *,
        symbol: str | None = None,
        quantity: float | None = None,
        strategy_id: str | None = None,
    ) -> None:
        if symbol and quantity:
            self._pending.append(
                {
                    "symbol": str(symbol),
                    "side": "SELL",
                    "orderType": "MARKET",
                    "quantity": float(quantity),
                    "reduceOnly": True,
                    "reason": "strategy_base_close_position",
                }
            )
        return None

    def get_positions(self, symbol: str | None = None) -> tuple[Any, ...]:
        return ()

    def get_open_orders(self, symbol: str | None = None) -> tuple[Any, ...]:
        return ()

    def get_account_snapshot(self) -> None:
        return None

    def drain_intents(self) -> list[dict[str, Any]]:
        out = list(self._pending)
        self._pending.clear()
        return out


def adapt_strategy_base(
    strategy_cls: type[Any],
    params: dict[str, Any],
) -> Callable[[dict[str, Any], dict[str, Any]], list[dict[str, Any]]]:
    """Wrap a ``zonetrading_sdk.runtime.StrategyBase`` subclass for ``IsolatedStrategyWorker``."""
    from zonetrading_sdk.runtime.events import BarEvent, TickEvent

    port = _WorkerExecutionPort()
    strategy_id = str(params.get("strategy_id") or strategy_cls.__name__)
    raw_symbols = params.get("symbols")
    symbols = tuple(str(s) for s in raw_symbols) if isinstance(raw_symbols, (list, tuple)) else ()
    timeframe = str(params.get("timeframe") or "1h")
    instance = strategy_cls(
        strategy_id,
        symbols=symbols,
        timeframe=timeframe,
        execution_port=port,
    )
    instance.start()

    def _on_payload(tick: dict[str, Any], _state: dict[str, Any]) -> list[dict[str, Any]]:
        symbol = str(tick.get("symbol") or (symbols[0] if symbols else ""))
        ts_raw = tick.get("timestamp_ns") or tick.get("ts_event_ns")
        if ts_raw is not None:
            ts_ns = int(ts_raw)
        else:
            ts_ms = tick.get("timestamp_ms") or tick.get("timestampMs")
            ts_sec = tick.get("time_sec")
            if ts_ms is not None:
                ts_ns = int(float(ts_ms) * 1_000_000)
            elif ts_sec is not None:
                ts_ns = int(float(ts_sec) * 1_000_000_000)
            else:
                ts_ns = time.time_ns()

        if all(k in tick for k in ("open", "high", "low", "close")):
            ev = BarEvent(
                symbol=symbol,
                timeframe=str(tick.get("timeframe") or timeframe),
                open=float(tick["open"]),
                high=float(tick["high"]),
                low=float(tick["low"]),
                close=float(tick["close"]),
                volume=float(tick.get("volume") or 0.0),
                ts_event_ns=ts_ns,
                ts_init_ns=ts_ns,
                source=str(tick.get("source") or "algo_runtime"),
                closed=bool(tick.get("closed", True)),
            )
            instance.on_bar(ev)
        else:
            price = float(tick.get("price", tick.get("close", 0.0)))
            ev_tick = TickEvent(
                symbol=symbol,
                price=price,
                size=float(tick.get("size", tick.get("volume", 0.0)) or 0.0),
                ts_event_ns=ts_ns,
                ts_init_ns=ts_ns,
                source=str(tick.get("source") or "algo_runtime"),
            )
            instance.on_tick(ev_tick)
        return port.drain_intents()

    return _on_payload


def _is_strategy_base_subclass(obj: Any) -> bool:
    if not isinstance(obj, type):
        return False
    try:
        from zonetrading_sdk.runtime.strategy import StrategyBase

        return issubclass(obj, StrategyBase) and obj is not StrategyBase
    except Exception:
        return False


def _resolve_strategy_callable(
    strategy: str | Callable[[dict[str, Any], dict[str, Any]], Any],
    params: dict[str, Any],
) -> Callable[[dict[str, Any], dict[str, Any]], Any]:
    if _is_strategy_base_subclass(strategy):
        return adapt_strategy_base(strategy, params)  # type: ignore[arg-type]
    if callable(strategy):
        return strategy
    raw = validate_strategy_spec(strategy)
    if ":" in raw:
        mod_name, attr_name = raw.split(":", 1)
        mod = importlib.import_module(mod_name)
        fn = getattr(mod, attr_name)
        if _is_strategy_base_subclass(fn):
            return adapt_strategy_base(fn, params)
        if not callable(fn):
            raise TypeError(f"Resolved object '{raw}' is not callable.")
        return fn
    return lambda tick, state: _builtin_strategy_eval(raw, params, tick, state)


def _normalize_raw_intents(raw_out: Any) -> list[dict[str, Any]]:
    if raw_out is None:
        return []
    items = raw_out if isinstance(raw_out, (list, tuple)) else [raw_out]
    normalized: list[dict[str, Any]] = []
    for item in items:
        if item is None:
            continue
        if isinstance(item, OrderIntent):
            normalized.append(item.to_dict())
        elif isinstance(item, dict):
            normalized.append(OrderIntent.from_dict(item).to_dict())
        else:
            raise ValueError(f"Strategy returned invalid intent type: {type(item).__name__}")
    return normalized


def _worker_process_main(
    req_queue: Any,
    resp_queue: Any,
    strategy: str | Callable[[dict[str, Any], dict[str, Any]], Any],
    params: dict[str, Any],
    cpu_limit_sec: int | None,
    max_memory_mb: float,
    sys_paths: list[str],
) -> None:
    """Entrypoint executed inside the isolated child process."""
    for p in reversed(sys_paths):
        if p and p not in sys.path:
            sys.path.insert(0, p)

    _sanitize_child_environment()
    _apply_cpu_rlimit(cpu_limit_sec)

    max_rss_bytes = int(max_memory_mb * 1024 * 1024)
    state: dict[str, Any] = {"params": dict(params)}

    try:
        fn = _resolve_strategy_callable(strategy, params)
    except Exception as exc:
        resp_queue.put(
            {
                "kind": "init_error",
                "ok": False,
                "error": f"{type(exc).__name__}: {exc}",
                "rssBytes": get_self_rss_bytes(),
            }
        )
        return

    resp_queue.put(
        {
            "kind": "ready",
            "ok": True,
            "pid": os.getpid(),
            "rssBytes": get_self_rss_bytes(),
        }
    )

    while True:
        try:
            msg = req_queue.get()
        except (EOFError, BrokenPipeError):
            break
        if not isinstance(msg, dict) or msg.get("kind") == "stop":
            break

        tick_id = msg.get("tickId")
        tick_payload = msg.get("tick") or {}
        t0 = time.perf_counter()
        try:
            rss_before = get_self_rss_bytes()
            if max_rss_bytes > 0 and rss_before > max_rss_bytes:
                resp_queue.put(
                    {
                        "kind": "tick_result",
                        "tickId": tick_id,
                        "ok": False,
                        "errorCode": "memory_limit_exceeded",
                        "error": f"Worker RSS {rss_before} bytes exceeded limit {max_rss_bytes} bytes.",
                        "rssBytes": rss_before,
                    }
                )
                continue

            raw_out = fn(tick_payload, state)
            intents = _normalize_raw_intents(raw_out)
            rss_after = get_self_rss_bytes()
            if max_rss_bytes > 0 and rss_after > max_rss_bytes:
                resp_queue.put(
                    {
                        "kind": "tick_result",
                        "tickId": tick_id,
                        "ok": False,
                        "errorCode": "memory_limit_exceeded",
                        "error": f"Worker RSS {rss_after} bytes exceeded limit {max_rss_bytes} bytes.",
                        "rssBytes": rss_after,
                    }
                )
                continue

            resp_queue.put(
                {
                    "kind": "tick_result",
                    "tickId": tick_id,
                    "ok": True,
                    "intents": intents,
                    "rssBytes": rss_after,
                    "elapsedMs": round((time.perf_counter() - t0) * 1000.0, 3),
                }
            )
        except Exception as exc:
            resp_queue.put(
                {
                    "kind": "tick_result",
                    "tickId": tick_id,
                    "ok": False,
                    "errorCode": "strategy_exception",
                    "error": f"{type(exc).__name__}: {exc}",
                    "traceback": traceback.format_exc(limit=4),
                    "rssBytes": get_self_rss_bytes(),
                }
            )


class IsolatedStrategyWorker:
    """Supervisor managing a separate OS process for strategy signal generation."""

    def __init__(
        self,
        strategy: str | Callable[[dict[str, Any], dict[str, Any]], Any],
        *,
        params: dict[str, Any] | None = None,
        tick_timeout_sec: float = 2.0,
        cpu_limit_sec: int | None = None,
        max_memory_mb: float = 512.0,
        startup_timeout_sec: float = 10.0,
    ) -> None:
        self._strategy = strategy
        self._params = dict(params or {})
        self.tick_timeout_sec = max(0.05, float(tick_timeout_sec))
        self.cpu_limit_sec = cpu_limit_sec
        self.max_memory_mb = max(16.0, float(max_memory_mb))
        self.startup_timeout_sec = max(1.0, float(startup_timeout_sec))

        self._ctx = multiprocessing.get_context("spawn")
        self._req_queue: Any = None
        self._resp_queue: Any = None
        self._proc: Any = None
        self.last_rss_bytes: int = 0
        self._seq: int = 0

    @property
    def pid(self) -> int | None:
        return int(self._proc.pid) if self._proc is not None and self._proc.pid else None

    def is_alive(self) -> bool:
        return bool(self._proc is not None and self._proc.is_alive())

    def start(self) -> None:
        if self.is_alive():
            return
        self._req_queue = self._ctx.Queue()
        self._resp_queue = self._ctx.Queue()
        core_path = str(Path(__file__).resolve().parents[2])
        sys_paths = [p for p in (core_path, *sys.path[:5]) if p]
        self._proc = self._ctx.Process(
            target=_worker_process_main,
            args=(
                self._req_queue,
                self._resp_queue,
                self._strategy,
                self._params,
                self.cpu_limit_sec,
                self.max_memory_mb,
                sys_paths,
            ),
            daemon=True,
        )
        self._proc.start()
        try:
            ready = self._resp_queue.get(timeout=self.startup_timeout_sec)
        except stdlib_queue.Empty as exc:
            self.kill()
            raise WorkerExecutionError("Isolated strategy worker failed to start in time.") from exc
        if not isinstance(ready, dict) or not ready.get("ok"):
            self.kill()
            raise WorkerExecutionError(
                str((ready or {}).get("error") or "Isolated strategy worker failed during init.")
            )
        self.last_rss_bytes = int(ready.get("rssBytes") or 0)

    def _terminate_and_kill(self) -> None:
        proc = self._proc
        if proc is None:
            return
        try:
            if proc.is_alive():
                proc.terminate()
                proc.join(timeout=0.25)
            if proc.is_alive():
                proc.kill()
                proc.join(timeout=0.25)
        except Exception:
            pass

    def stop(self) -> None:
        if self._req_queue is not None and self.is_alive():
            try:
                self._req_queue.put_nowait({"kind": "stop"})
                if self._proc is not None:
                    self._proc.join(timeout=0.5)
            except Exception:
                pass
        self._terminate_and_kill()
        for q in (self._req_queue, self._resp_queue):
            if q is not None:
                try:
                    q.close()
                    q.cancel_join_thread()
                except Exception:
                    pass
        self._proc = None
        self._req_queue = None
        self._resp_queue = None

    def kill(self) -> None:
        self._terminate_and_kill()
        self.stop()

    def execute_tick(
        self,
        tick: dict[str, Any],
        *,
        timeout_sec: float | None = None,
    ) -> tuple[list[OrderIntent], dict[str, Any]]:
        """Dispatch a tick over IPC and return validated ``OrderIntent`` objects + telemetry."""
        if not self.is_alive():
            self.start()

        eff_timeout = max(0.05, float(timeout_sec if timeout_sec is not None else self.tick_timeout_sec))
        self._seq += 1
        tick_id = f"tick_{self._seq}"

        # Parent-side RSS watchdog on Linux /proc before running
        if self.pid is not None:
            proc_rss = get_pid_rss_bytes(self.pid)
            if proc_rss > 0:
                self.last_rss_bytes = proc_rss
                if proc_rss > int(self.max_memory_mb * 1024 * 1024):
                    self.kill()
                    raise WorkerMemoryLimitError(
                        f"Worker RSS {proc_rss} bytes exceeded max_memory_mb={self.max_memory_mb}."
                    )

        assert self._req_queue is not None and self._resp_queue is not None
        self._req_queue.put({"kind": "tick", "tickId": tick_id, "tick": dict(tick)})

        deadline = time.monotonic() + eff_timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                self.kill()
                raise WorkerTimeoutError(
                    f"Strategy worker exceeded wall-clock timeout ({eff_timeout:.3f}s); process terminated."
                )
            try:
                msg = self._resp_queue.get(timeout=min(remaining, 0.1))
            except stdlib_queue.Empty:
                if not self.is_alive():
                    self.kill()
                    raise WorkerExecutionError("Isolated strategy worker exited unexpectedly.")
                continue
            if isinstance(msg, dict) and msg.get("tickId") == tick_id:
                break

        self.last_rss_bytes = int(msg.get("rssBytes") or self.last_rss_bytes)
        if not msg.get("ok"):
            code = msg.get("errorCode")
            err_msg = str(msg.get("error") or "Worker tick failed.")
            if code == "memory_limit_exceeded":
                self.kill()
                raise WorkerMemoryLimitError(err_msg)
            raise WorkerExecutionError(err_msg)

        max_rss_bytes = int(self.max_memory_mb * 1024 * 1024)
        if max_rss_bytes > 0 and self.last_rss_bytes > max_rss_bytes:
            self.kill()
            raise WorkerMemoryLimitError(
                f"Worker RSS {self.last_rss_bytes} bytes exceeded max_memory_mb={self.max_memory_mb}."
            )

        intents = [OrderIntent.from_dict(item) for item in (msg.get("intents") or [])]
        telemetry = {
            "tickId": tick_id,
            "pid": self.pid,
            "rssBytes": self.last_rss_bytes,
            "elapsedMs": float(msg.get("elapsedMs") or 0.0),
        }
        return intents, telemetry
