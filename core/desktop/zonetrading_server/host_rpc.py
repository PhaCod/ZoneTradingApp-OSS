"""Loopback JSON-line RPC between the launcher and its own chart window.

The launcher owns the services (server, MT5, users, share, backups) and serves
them here; the chart window process forwards calls from its page through
``window.pywebview.api.desktop``. Only that process receives the address and the
per-run secret (through its environment), so web users, Share links and other
local programs cannot use it. Nothing is added to Core's HTTP API.
"""

from __future__ import annotations

import hmac
import json
import logging
import os
import secrets
import socket
import threading
from typing import Any, Callable

logger = logging.getLogger("zonetrading_server")

ENV_NAME = "ZONETRADING_HOST_RPC"
MAX_REQUEST = 8 * 1024 * 1024
DEFAULT_TIMEOUT = 30.0


class RpcError(Exception):
    """An expected failure with a translation key the panel can show."""

    def __init__(self, key: str, **values: Any) -> None:
        super().__init__(key)
        self.key = key
        self.values = values


Handler = Callable[[dict[str, Any]], Any]


class HostRpcServer:
    def __init__(
        self, handlers: dict[str, Handler], port: int = 0, token: str = ""
    ) -> None:
        self._handlers = handlers
        self.token = token or secrets.token_urlsafe(32)
        self._wanted_port = port
        self._socket: socket.socket | None = None
        self.port = 0

    @property
    def address(self) -> str:
        return f"{self.port}:{self.token}"

    def start(self) -> None:
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        listener.bind(("127.0.0.1", self._wanted_port))
        listener.listen(16)
        self._socket = listener
        self.port = listener.getsockname()[1]
        threading.Thread(target=self._serve, name="host-rpc", daemon=True).start()

    def stop(self) -> None:
        listener, self._socket = self._socket, None
        if listener is not None:
            listener.close()

    def _serve(self) -> None:
        while self._socket is not None:
            try:
                connection, _ = self._socket.accept()
            except OSError:
                return
            threading.Thread(
                target=self._handle, args=(connection,), daemon=True
            ).start()

    def _handle(self, connection: socket.socket) -> None:
        with connection:
            connection.settimeout(10.0)
            try:
                request = json.loads(_read_line(connection))
            except (OSError, ValueError):
                return
            reply = self.dispatch(request)
            try:
                connection.sendall(json.dumps(reply, default=str).encode() + b"\n")
            except OSError:
                return

    def dispatch(self, request: Any) -> dict[str, Any]:
        if not isinstance(request, dict) or not hmac.compare_digest(
            str(request.get("token", "")), self.token
        ):
            return {"ok": False, "error": "host.error.denied"}
        name = request.get("method")
        handler = self._handlers.get(name) if isinstance(name, str) else None
        if handler is None:
            return {"ok": False, "error": "host.error.unknown"}
        params = request.get("params")
        try:
            return {
                "ok": True,
                "result": handler(params if isinstance(params, dict) else {}),
            }
        except RpcError as error:
            return {"ok": False, "error": error.key, "values": error.values}
        except Exception as error:  # noqa: BLE001 - logged, shown as a code
            logger.exception("Host call %s failed", name)
            return {
                "ok": False,
                "error": "host.error.failed",
                "values": {"error": type(error).__name__},
            }


def _read_line(connection: socket.socket) -> bytes:
    data = bytearray()
    while not data.endswith(b"\n"):
        chunk = connection.recv(65536)
        if not chunk:
            break
        data += chunk
        if len(data) > MAX_REQUEST:
            raise ValueError("request too large")
    return bytes(data)


def parse_address(value: str | None) -> tuple[int, str] | None:
    if not value or ":" not in value:
        return None
    port, token = value.split(":", 1)
    try:
        return int(port), token
    except ValueError:
        return None


def call(
    address: tuple[int, str],
    method: str,
    params: dict[str, Any] | None = None,
    timeout: float = DEFAULT_TIMEOUT,
) -> dict[str, Any]:
    """One request; never raises (an unreachable launcher is an error reply)."""

    port, token = address
    payload = {"token": token, "method": method, "params": params or {}}
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=timeout) as client:
            client.sendall(json.dumps(payload).encode() + b"\n")
            return json.loads(_read_line(client) or b"null") or {
                "ok": False,
                "error": "host.error.unavailable",
            }
    except (OSError, ValueError):
        return {"ok": False, "error": "host.error.unavailable"}


def address_from_environment() -> tuple[int, str] | None:
    return parse_address(os.environ.get(ENV_NAME))
