"""Single-instance guard via a loopback socket that also accepts window commands.

``ZONETRADING-SHOW`` (the original ping) shows the launcher window. The chart
window sends further commands, e.g. ``ZONETRADING-UPDATE``; unknown commands are
ignored without an acknowledgement.
"""

from __future__ import annotations

import logging
import socket
import threading
from typing import Callable

logger = logging.getLogger("zonetrading_server")

INSTANCE_PORT = 47613
_PREFIX = b"ZONETRADING-"
_PING = b"ZONETRADING-SHOW\n"
_ACK = b"ZONETRADING-OK\n"
_MAX_LINE = 64


def notify_existing(
    port: int = INSTANCE_PORT, timeout: float = 1.5, command: str = "SHOW"
) -> bool:
    """Send ``command`` to a running instance. True when it acknowledged."""

    try:
        with socket.create_connection(("127.0.0.1", port), timeout=timeout) as client:
            client.sendall(_PREFIX + command.encode("ascii") + b"\n")
            return client.recv(len(_ACK)) == _ACK
    except OSError:
        return False


class InstanceLock:
    """Holds the loopback port for the process lifetime."""

    def __init__(
        self,
        on_show: Callable[[], None],
        port: int = INSTANCE_PORT,
        commands: dict[str, Callable[[], None]] | None = None,
    ) -> None:
        self._commands = {"SHOW": on_show, **(commands or {})}
        self._port = port
        self._socket: socket.socket | None = None

    def acquire(self) -> bool:
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            listener.bind(("127.0.0.1", self._port))
            listener.listen(4)
        except OSError:
            listener.close()
            return False
        self._socket = listener
        threading.Thread(target=self._serve, name="instance-lock", daemon=True).start()
        return True

    def _read_line(self, connection: socket.socket) -> bytes:
        data = b""
        while not data.endswith(b"\n") and len(data) < _MAX_LINE:
            chunk = connection.recv(_MAX_LINE - len(data))
            if not chunk:
                break
            data += chunk
        return data

    def _serve(self) -> None:
        while self._socket is not None:
            try:
                connection, _ = self._socket.accept()
            except OSError:
                return
            with connection:
                connection.settimeout(1.0)
                try:
                    line = self._read_line(connection)
                    if not (line.startswith(_PREFIX) and line.endswith(b"\n")):
                        continue
                    name = line[len(_PREFIX) : -1].decode("ascii", "replace")
                    handler = self._commands.get(name)
                    if handler is None:
                        continue
                    connection.sendall(_ACK)
                    handler()
                except OSError:
                    continue

    def release(self) -> None:
        listener, self._socket = self._socket, None
        if listener is not None:
            listener.close()
