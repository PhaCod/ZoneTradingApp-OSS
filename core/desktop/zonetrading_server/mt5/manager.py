"""Worker supervision: one subprocess per MT5 instance.

Each :class:`WorkerHandle` owns a loopback listener with a random authkey, spawns
the worker, initializes the terminal and polls status. It restarts a crashed or
unresponsive worker with exponential backoff (2 s .. 60 s), but never after an
authentication/configuration error (a wrong password must not be retried into
a broker lockout) and never repeats an individual request: a timed-out call
fails, the worker is recycled, and the caller decides.

Handles implement ``BE.mt5_instances.InstanceHandle`` and are registered with
Core so instances appear as market data providers / trade targets.
"""

from __future__ import annotations

import itertools
import logging
import os
import secrets
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from multiprocessing.connection import Listener
from typing import Any

from zonetrading_server.environment import CORE_ROOT, DESKTOP_DIR, is_frozen
from zonetrading_server.mt5 import protocol
from zonetrading_server.mt5.instances import Mt5Instance
from zonetrading_server.mt5.terminal_windows import TerminalWindows

from BE import mt5_instances as core_instances  # noqa: E402
from BE.mt5_instances import remote_error  # noqa: E402
from BE.priority_lock import PriorityLock  # noqa: E402

logger = logging.getLogger("zonetrading_server")

STOPPED = "stopped"
STARTING = "starting"
CONNECTED = "connected"
DISCONNECTED = "disconnected"
BACKOFF = "backoff"
ERROR = "error"
NEEDS_PASSWORD = "needs_password"

# Errors that a restart cannot fix; the user must edit the instance.
FATAL_CODES = {
    "auth_failed",
    "server_not_found",
    "terminal_not_found",
    "terminal_mismatch",
    "invalid_params",
    "not_logged_in",
}
BACKOFF_START = 2.0
BACKOFF_MAX = 60.0
# A request that times out is abandoned, not fatal: MT5 may be downloading
# history for a native call. The worker is only restarted when it has answered
# nothing for this long while requests were waiting.
HUNG_SECONDS = 300.0
POLL_SECONDS = 5.0
CONNECT_TIMEOUT = 20.0
INITIALIZE_TIMEOUT = 90.0
CREATE_NO_WINDOW = 0x08000000


def worker_command(port: int, instance_id: str) -> list[str]:
    tail = [protocol.WORKER_FLAG, "--ipc-port", str(port), "--instance", instance_id]
    if is_frozen():
        return [sys.executable, *tail]
    return [sys.executable, "-m", "zonetrading_server", *tail]


def worker_environment(authkey: bytes) -> dict[str, str]:
    env = dict(os.environ)
    env[protocol.AUTHKEY_ENV] = authkey.hex()
    if not is_frozen():
        extra = os.pathsep.join([str(DESKTOP_DIR), str(CORE_ROOT)])
        env["PYTHONPATH"] = (
            extra + os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else extra
        )
    return env


class WorkerConnection:
    """A spawned worker plus its authenticated connection."""

    def __init__(
        self,
        instance_id: str,
        command_factory: Callable[[int, str], list[str]] = worker_command,
        env: dict[str, str] | None = None,
    ) -> None:
        authkey = secrets.token_bytes(32)
        self._listener = Listener(("127.0.0.1", 0), authkey=authkey)
        port = self._listener.address[1]
        environment = worker_environment(authkey)
        if env:
            environment.update(env)
        self.process = subprocess.Popen(
            command_factory(port, instance_id),
            env=environment,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            cwd=None if is_frozen() else str(DESKTOP_DIR),
            creationflags=CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        self._connection = None
        self._ids = itertools.count(1)
        self._lock = PriorityLock()
        # Ids of timed-out requests whose late replies are discarded, and when
        # the worker last went silent with requests outstanding.
        self._abandoned: set[int] = set()
        self._silent_since: float | None = None
        accepted: list[Any] = []
        thread = threading.Thread(
            target=lambda: accepted.append(self._accept()), daemon=True
        )
        thread.start()
        thread.join(CONNECT_TIMEOUT)
        self._listener.close()
        if not accepted or accepted[0] is None:
            self.kill()
            raise remote_error("ipc_failed", "MT5 worker did not connect")
        self._connection = accepted[0]

    def _accept(self):
        try:
            return self._listener.accept()
        except Exception:
            return None

    def call(self, method: str, params: dict | None, timeout: float) -> Any:
        # Fresh quotes pass queued history; running native calls stay serialized.
        foreground = method in {"tick", "ticks", "mt5"} or (
            method == "market_read" and (params or {}).get("fn") == "symbol_info_tick"
        )
        with self._lock.foreground() if foreground else self._lock:
            if self._connection is None:
                raise remote_error("worker_stopped", "MT5 worker stopped")
            request_id = next(self._ids)
            sent = time.monotonic()
            try:
                protocol.send(
                    self._connection,
                    {"id": request_id, "method": method, "params": params or {}},
                )
                reply = self._reply(request_id, sent + timeout)
            except (EOFError, OSError, ValueError) as error:
                self._broken()
                raise remote_error("ipc_failed", type(error).__name__) from error
        if reply.get("ok"):
            return reply.get("result")
        error = reply.get("error") or {}
        raise remote_error(str(error.get("code", "")), str(error.get("message", "")))

    def _reply(self, request_id: int, deadline: float) -> dict[str, Any]:
        """This request's reply; late replies of abandoned requests are dropped."""
        connection = self._connection
        assert connection is not None
        while True:
            now = time.monotonic()
            if not connection.poll(max(0.0, deadline - now)):
                self._abandoned.add(request_id)
                if self._silent_since is None:
                    self._silent_since = now
                if now - self._silent_since >= HUNG_SECONDS:
                    self._broken()
                    raise remote_error("ipc_hung", "MT5 worker stopped answering")
                raise remote_error("ipc_timeout", "MT5 worker did not answer")
            reply = protocol.receive(connection)
            # Any reply proves the worker is alive and working through its queue.
            self._silent_since = None
            reply_id = reply.get("id")
            if reply_id == request_id:
                return reply
            if reply_id in self._abandoned:
                self._abandoned.discard(reply_id)
                continue
            self._broken()
            raise remote_error("ipc_failed", "Out-of-order reply")

    def _broken(self) -> None:
        self._abandoned.clear()
        self._silent_since = None
        connection, self._connection = self._connection, None
        if connection is not None:
            connection.close()
        self.kill()

    def alive(self) -> bool:
        return self._connection is not None and self.process.poll() is None

    def close(self, grace: float = 5.0) -> None:
        # A busy connection (e.g. a long initialize) is killed, not awaited.
        if self._connection is not None and self._lock.acquire(timeout=0.5):
            self._lock.release()
            try:
                self.call("shutdown", None, grace)
            except Exception:
                pass
        elif self._connection is not None:
            self.kill()
        if self._connection is not None:
            self._connection.close()
            self._connection = None
        try:
            self.process.wait(grace)
        except subprocess.TimeoutExpired:
            self.kill()

    def kill(self) -> None:
        if self.process.poll() is None:
            self.process.kill()
            try:
                self.process.wait(5)
            except subprocess.TimeoutExpired:
                pass


@dataclass
class HandleState:
    status: str = STOPPED
    connected: bool = False
    account: dict[str, Any] | None = None
    ping: Any = None
    trade_allowed: bool | None = None  # terminal_info().trade_allowed (Algo Trading)
    error_code: str = ""
    error_message: str = ""
    restarts: int = 0
    pid: int | None = None
    updated: float = field(default_factory=time.time)


class WorkerHandle:
    """Supervises one instance; implements Core's ``InstanceHandle``."""

    def __init__(
        self,
        instance: Mt5Instance,
        password_provider: Callable[[Mt5Instance], str | None],
        connection_factory: Callable[[str], WorkerConnection] | None = None,
        on_change: Callable[["WorkerHandle"], None] | None = None,
    ) -> None:
        self.instance = instance
        self.id = instance.id
        self._password_provider = password_provider
        self._factory = connection_factory or (
            lambda instance_id: WorkerConnection(instance_id)
        )
        self._on_change = on_change
        self.state = HandleState()
        self._connection: WorkerConnection | None = None
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._session_password: str | None = None
        self.windows = TerminalWindows(instance.terminalPath, instance.startHidden)
        self.windows.identify(instance.login, instance.server)

    # -- Core InstanceHandle ---------------------------------------------------
    def descriptor(self) -> dict[str, Any]:
        state = self.state
        return {
            "id": self.id,
            "name": self.instance.name,
            "server": self.instance.server,
            "role": self.instance.role,
            "defaultData": self.instance.defaultData,
            "status": state.status,
            "connected": state.connected,
            "account": state.account,
            "algoTradingEnabled": state.trade_allowed if state.connected else None,
        }

    def refresh_status(self) -> dict[str, Any]:
        """Read the worker status now (used after an Algo Trading toggle)."""

        status = self.call("status", None, 15)
        self._apply_status(status)
        return status

    def call(
        self, method: str, params: dict | None = None, timeout: float | None = None
    ):
        connection = self._connection
        if connection is None or not connection.alive():
            raise remote_error("worker_stopped", "MT5 instance is not running")
        return connection.call(method, params, timeout or 30.0)

    # -- lifecycle -------------------------------------------------------------
    @property
    def running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def start(self, session_password: str | None = None) -> None:
        if session_password is not None:
            self._session_password = session_password
        if self.running:
            return
        # A user Start begins a new visibility session; automatic reconnects keep
        # the user's current Show/Hide choice inside the existing supervisor.
        self.windows.reset_for_start(self.instance.startHidden)
        self._stop.clear()
        self._thread = threading.Thread(
            target=self._supervise, name=f"mt5-worker-{self.id}", daemon=True
        )
        self._thread.start()

    def stop(self, wait: float = 10.0) -> None:
        self._stop.set()
        thread = self._thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(wait)
        self._close_connection()
        self.windows.stop()
        self._set(status=STOPPED, connected=False)

    def _close_connection(self) -> None:
        connection, self._connection = self._connection, None
        if connection is not None:
            connection.close()

    def _set(self, **values: Any) -> None:
        for key, value in values.items():
            setattr(self.state, key, value)
        self.state.updated = time.time()
        if self._on_change is not None:
            try:
                self._on_change(self)
            except Exception:
                logger.exception("MT5 status listener failed")

    def _initialize_params(self) -> dict[str, Any] | None:
        instance = self.instance
        params: dict[str, Any] = {
            "path": instance.terminalPath,
            "portable": instance.portable,
        }
        if instance.login is not None:
            password = self._session_password
            if password is None:
                password = self._password_provider(instance)
            if password is None and instance.askPassword:
                return None
            params.update(login=instance.login, server=instance.server)
            if password:
                params["password"] = password
        return params

    def _supervise(self) -> None:
        delay = BACKOFF_START
        while not self._stop.is_set():
            params = self._initialize_params()
            if params is None:
                self._set(status=NEEDS_PASSWORD, connected=False)
                return
            self._set(status=STARTING, connected=False, error_code="", error_message="")
            try:
                self._connection = self._factory(self.id)
                self._set(pid=self._connection.process.pid)
                status = self._connection.call("initialize", params, INITIALIZE_TIMEOUT)
                self._apply_status(status)
                logger.info("MT5 instance %s connected", self.id)
                delay = BACKOFF_START
                while not self._stop.wait(POLL_SECONDS):
                    try:
                        status = self._connection.call("status", None, 15)
                    except Exception as error:
                        # Busy with a long native call (e.g. a history download):
                        # keep the worker; a hung one fails with ipc_hung instead.
                        if getattr(error, "code", "") != "ipc_timeout":
                            raise
                        continue
                    self._apply_status(status)
            except Exception as error:
                code = getattr(error, "code", "") or type(error).__name__
                message = str(error)
                self._close_connection()
                if self._stop.is_set():
                    break
                if code in FATAL_CODES:
                    logger.warning("MT5 instance %s stopped: %s", self.id, code)
                    self._set(
                        status=ERROR,
                        connected=False,
                        error_code=code,
                        error_message=message,
                    )
                    self.windows.stop()
                    return
                self.state.restarts += 1
                logger.warning(
                    "MT5 instance %s worker failed (%s); restart in %.0fs",
                    self.id,
                    code,
                    delay,
                )
                self._set(
                    status=BACKOFF,
                    connected=False,
                    error_code=code,
                    error_message=message,
                )
                if self._stop.wait(delay):
                    break
                delay = min(delay * 2, BACKOFF_MAX)
        self._close_connection()
        self.windows.stop()
        self._set(status=STOPPED, connected=False)

    def _apply_status(self, status: dict[str, Any]) -> None:
        connected = bool(status.get("connected"))
        account = status.get("account") or {}
        self.windows.identify(
            account.get("login") or self.instance.login,
            account.get("server") or self.instance.server,
        )
        if connected and (status.get("account") or {}).get("login"):
            try:
                self.windows.attach(status.get("terminalPath"))
                self.windows.start(self.instance.portable)
            except Exception as error:
                logger.warning(
                    "MT5 window control unavailable: %s", type(error).__name__
                )
        self._set(
            status=CONNECTED if connected else DISCONNECTED,
            connected=connected,
            account=status.get("account"),
            ping=status.get("ping"),
            trade_allowed=(
                bool(status.get("tradeAllowed"))
                if status.get("tradeAllowed") is not None
                else None
            ),
        )


def check_credentials(
    instance: Mt5Instance,
    password: str | None,
    connection_factory: Callable[[str], WorkerConnection] | None = None,
) -> dict[str, Any]:
    """Spawn a temporary worker, initialize with the given login and report.

    Returns ``{"ok": True, "status": {...}}`` or ``{"ok": False, "code", "message"}``.
    The temporary worker is always shut down.
    """

    factory = connection_factory or (lambda instance_id: WorkerConnection(instance_id))
    params: dict[str, Any] = {
        "path": instance.terminalPath,
        "portable": instance.portable,
    }
    if instance.login is not None:
        params.update(login=instance.login, server=instance.server)
        if password:
            params["password"] = password
    connection = None
    try:
        from zonetrading_server.mt5.terminal_windows import allow_interactive_terminal

        allow_interactive_terminal(instance.terminalPath)
        connection = factory(f"test{instance.id}"[:16])
        status = connection.call("initialize", params, INITIALIZE_TIMEOUT)
        return {"ok": True, "status": status}
    except Exception as error:
        return {
            "ok": False,
            "code": getattr(error, "code", "") or type(error).__name__,
            "message": str(error),
        }
    finally:
        if connection is not None:
            connection.close()


class WorkerManager:
    """All configured instances; keeps Core's handle registry in sync."""

    def __init__(
        self,
        password_provider: Callable[[Mt5Instance], str | None],
        connection_factory: Callable[[str], WorkerConnection] | None = None,
        register_with_core: bool = True,
    ) -> None:
        self._password_provider = password_provider
        self._factory = connection_factory
        self._register = register_with_core
        self._handles: dict[str, WorkerHandle] = {}
        self._listeners: list[Callable[[WorkerHandle], None]] = []
        self._lock = threading.Lock()

    def subscribe(self, listener: Callable[[WorkerHandle], None]) -> None:
        self._listeners.append(listener)

    def _changed(self, handle: WorkerHandle) -> None:
        core_instances.notify_status_changed()
        for listener in list(self._listeners):
            listener(handle)

    def handles(self) -> list[WorkerHandle]:
        return list(self._handles.values())

    def get(self, instance_id: str) -> WorkerHandle | None:
        return self._handles.get(instance_id)

    def sync(self, instances: list[Mt5Instance]) -> None:
        """Add/update/remove handles to match the saved instances."""

        wanted = {item.id: item for item in instances}
        with self._lock:
            for instance_id in list(self._handles):
                if instance_id not in wanted:
                    self.remove(instance_id)
            for instance_id, instance in wanted.items():
                handle = self._handles.get(instance_id)
                if handle is not None and handle.instance == instance:
                    continue
                connection_fields = (
                    "terminalPath",
                    "portable",
                    "login",
                    "server",
                    "passwordSecret",
                    "askPassword",
                    "investorPassword",
                )
                if handle is not None and all(
                    getattr(handle.instance, key) == getattr(instance, key)
                    for key in connection_fields
                ):
                    handle.instance = instance
                    if self._register:
                        core_instances.register_handle(handle)
                    self._changed(handle)
                    continue
                restart = handle is not None and handle.running
                if handle is not None:
                    handle.stop()
                handle = WorkerHandle(
                    instance, self._password_provider, self._factory, self._changed
                )
                self._handles[instance_id] = handle
                if self._register:
                    core_instances.register_handle(handle)
                if restart:
                    handle.start()

    def remove(self, instance_id: str) -> None:
        handle = self._handles.pop(instance_id, None)
        if handle is not None:
            handle.stop()
        if self._register:
            core_instances.unregister_handle(instance_id)

    def start_autostart(self, interactive: bool) -> list[str]:
        """Start autostart instances; returns ids that still need a password."""

        pending = []
        for handle in self.handles():
            if not handle.instance.autostart:
                continue
            if handle.instance.askPassword and handle.instance.login is not None:
                pending.append(handle.id)
                if not interactive:
                    logger.warning(
                        "MT5 instance %s needs a password; not started headless",
                        handle.id,
                    )
                continue
            handle.start()
        return pending

    def stop_all(self) -> None:
        threads = [
            threading.Thread(target=handle.stop, daemon=True)
            for handle in self.handles()
        ]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(15)
