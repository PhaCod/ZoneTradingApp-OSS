"""In-process uvicorn control for ``BE.app``. No UI imports here.

Later phases (MT5 worker processes, tunnel) add sibling controllers and subscribe to
:class:`ServerController` state changes the same way the UI does.
"""

from __future__ import annotations

import enum
import logging
import socket
import threading
import time
from dataclasses import dataclass
from typing import Callable

logger = logging.getLogger("zonetrading_server")


class ServerState(str, enum.Enum):
    STOPPED = "stopped"
    STARTING = "starting"
    RUNNING = "running"
    STOPPING = "stopping"
    ERROR = "error"


@dataclass(frozen=True)
class ServerStatus:
    state: ServerState
    reason: str = ""
    suggested_port: int | None = None


def port_available(host: str, port: int) -> bool:
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    with socket.socket(family, socket.SOCK_STREAM) as probe:
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            probe.bind((host, port))
        except OSError:
            return False
    return True


def suggest_free_port(host: str, start: int, attempts: int = 50) -> int | None:
    for candidate in range(start + 1, min(start + 1 + attempts, 65536)):
        if port_available(host, candidate):
            return candidate
    return None


def browser_host(host: str) -> str:
    return "127.0.0.1" if host in ("0.0.0.0", "::", "") else host


class ServerController:
    """Runs uvicorn on a background thread; start/stop/restart are idempotent."""

    def __init__(self, host: str, port: int, log_level: str = "INFO") -> None:
        self.host = host
        self.port = port
        self.log_level = log_level
        self._server = None
        self._thread: threading.Thread | None = None
        self._status = ServerStatus(ServerState.STOPPED)
        self._listeners: list[Callable[[ServerStatus], None]] = []
        self._lock = threading.RLock()

    # -- state ---------------------------------------------------------------
    @property
    def status(self) -> ServerStatus:
        return self._status

    @property
    def url(self) -> str:
        return f"http://{browser_host(self.host)}:{self.port}"

    def subscribe(self, listener: Callable[[ServerStatus], None]) -> None:
        self._listeners.append(listener)

    def _set(
        self, state: ServerState, reason: str = "", suggested: int | None = None
    ) -> None:
        self._status = ServerStatus(state, reason, suggested)
        logger.info("Server %s%s", state.value, f": {reason}" if reason else "")
        for listener in list(self._listeners):
            try:
                listener(self._status)
            except Exception:  # pragma: no cover - a listener must not stop the server
                logger.exception("Status listener failed")

    # -- control -------------------------------------------------------------
    def start(self, port: int | None = None) -> bool:
        with self._lock:
            if self._thread and self._thread.is_alive():
                return True
            if port:
                self.port = port
            if not port_available(self.host, self.port):
                suggestion = suggest_free_port(self.host, self.port)
                self._set(ServerState.ERROR, f"port {self.port} in use", suggestion)
                return False
            self._set(ServerState.STARTING)
            self._thread = threading.Thread(
                target=self._run, name="zonetrading-uvicorn", daemon=True
            )
            self._thread.start()
            return True

    def _run(self) -> None:
        try:
            import uvicorn

            from BE.app import app  # imported lazily: MT5/numpy import is slow

            config = uvicorn.Config(
                app,
                host=self.host,
                port=self.port,
                log_config=None,
                log_level=self.log_level.lower(),
                access_log=self.log_level.upper() == "DEBUG",
                ws="auto",
                http="h11",
                lifespan="on",
            )
            server = uvicorn.Server(config)
            self._server = server
            watcher = threading.Thread(
                target=self._watch_started, args=(server,), daemon=True
            )
            watcher.start()
            server.run()
            if self._status.state in (ServerState.STARTING,) and not server.started:
                self._set(ServerState.ERROR, "server failed to start (see log)")
                return
        except BaseException as error:  # SystemExit from uvicorn on bind/startup errors
            logger.exception("Server crashed")
            self._set(ServerState.ERROR, f"{type(error).__name__}: {error}".strip(": "))
            return
        finally:
            self._server = None
        if self._status.state != ServerState.ERROR:
            self._set(ServerState.STOPPED)

    def _watch_started(self, server) -> None:
        while self._server is server and not server.should_exit:
            if server.started:
                self._set(ServerState.RUNNING, self.url)
                return
            time.sleep(0.1)

    def stop(self, timeout: float = 15.0) -> None:
        with self._lock:
            server, thread = self._server, self._thread
            if not thread or not thread.is_alive():
                if self._status.state == ServerState.ERROR:
                    self._set(ServerState.STOPPED)
                return
            self._set(ServerState.STOPPING)
            if server is not None:
                server.should_exit = True
            thread.join(timeout)
            if thread.is_alive() and server is not None:
                server.force_exit = True
                thread.join(5)

    def restart(self, port: int | None = None) -> bool:
        self.stop()
        return self.start(port)

    def wait_until_settled(self, timeout: float = 60.0) -> ServerStatus:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if self._status.state not in (ServerState.STARTING, ServerState.STOPPING):
                break
            time.sleep(0.1)
        return self._status
