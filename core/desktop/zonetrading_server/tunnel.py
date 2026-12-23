"""Cloudflare Quick Tunnel (``cloudflared tunnel --url``) control. No UI imports.

The tunnel exposes the local server at a random ``https://<words>.trycloudflare.com``
URL. Cloudflare documents quick tunnels as a testing feature: no uptime
guarantee, at most 200 in-flight requests and no Server-Sent Events (SSE).
Core therefore buffers its AI event stream for requests that arrive through a
trycloudflare host (see ``BE/trading_ai/router.py``).

Binary lookup: ``ZONETRADING_CLOUDFLARED`` (the Linux start script passes a
native ``cloudflared`` this way under Wine), the copy bundled by build.ps1, the
build cache in source mode, then ``PATH``.
"""

from __future__ import annotations

import enum
import logging
import os
import re
import shutil
import subprocess
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from zonetrading_server.environment import DESKTOP_DIR, bundle_dir

logger = logging.getLogger("zonetrading_server")

CLOUDFLARED_VERSION = "2026.12.0"
CLOUDFLARED_ENV = "ZONETRADING_CLOUDFLARED"
URL_PATTERN = re.compile(r"https://(?!api\.)[a-z0-9][a-z0-9-]*\.trycloudflare\.com\b")
REGISTERED_PATTERN = re.compile(r"Registered tunnel connection", re.IGNORECASE)
ERROR_PATTERN = re.compile(r"\b(ERR|error|failed)\b", re.IGNORECASE)
STOP_GRACE_SECONDS = 5.0


class TunnelState(str, enum.Enum):
    STOPPED = "stopped"
    STARTING = "starting"
    ONLINE = "online"
    ERROR = "error"


@dataclass(frozen=True)
class TunnelStatus:
    state: TunnelState
    url: str = ""
    port: int | None = None
    detail: str = ""


def parse_tunnel_url(line: str) -> str | None:
    """The public quick-tunnel URL in one cloudflared log line, if any."""

    match = URL_PATTERN.search(line or "")
    return match.group(0) if match else None


def find_cloudflared(environ: dict[str, str] | None = None) -> Path | None:
    env = os.environ if environ is None else environ
    override = (env.get(CLOUDFLARED_ENV) or "").strip()
    candidates = []
    if override:
        candidates.append(Path(override))
    candidates += [
        bundle_dir() / "cloudflared" / "cloudflared.exe",
        DESKTOP_DIR
        / ".cache"
        / "cloudflared"
        / CLOUDFLARED_VERSION
        / "cloudflared-windows-amd64.exe",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    found = shutil.which("cloudflared", path=env.get("PATH"))
    return Path(found) if found else None


def tunnel_command(binary: Path, port: int) -> list[str]:
    return [
        str(binary),
        "tunnel",
        "--no-autoupdate",
        "--protocol",
        "http2",
        "--edge-ip-version",
        "4",
        "--url",
        f"http://127.0.0.1:{int(port)}",
    ]


class TunnelController:
    """Runs one cloudflared process; start/stop/restart are idempotent."""

    def __init__(
        self,
        binary_finder: Callable[[], Path | None] = find_cloudflared,
        popen: Callable[..., subprocess.Popen] = subprocess.Popen,
    ) -> None:
        self._find = binary_finder
        self._popen = popen
        self._process: subprocess.Popen | None = None
        self._status = TunnelStatus(TunnelState.STOPPED)
        self._listeners: list[Callable[[TunnelStatus], None]] = []
        self._lock = threading.RLock()
        self._generation = 0
        self.recent: deque[str] = deque(maxlen=200)

    @property
    def status(self) -> TunnelStatus:
        return self._status

    @property
    def active(self) -> bool:
        return self._status.state in (TunnelState.STARTING, TunnelState.ONLINE)

    def subscribe(self, listener: Callable[[TunnelStatus], None]) -> None:
        self._listeners.append(listener)

    def _set(self, status: TunnelStatus) -> None:
        self._status = status
        logger.info(
            "Share tunnel %s%s",
            status.state.value,
            f": {status.url or status.detail}" if (status.url or status.detail) else "",
        )
        for listener in list(self._listeners):
            try:
                listener(status)
            except Exception:  # pragma: no cover - a listener must not stop us
                logger.exception("Tunnel listener failed")

    def start(self, port: int) -> bool:
        with self._lock:
            if self._process is not None and self._process.poll() is None:
                if self._status.port == port:
                    return True
                self._stop_locked()
            binary = self._find()
            if binary is None:
                self._set(TunnelStatus(TunnelState.ERROR, port=port, detail="missing"))
                return False
            self._generation += 1
            generation = self._generation
            self._set(TunnelStatus(TunnelState.STARTING, port=port))
            flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
            try:
                process = self._popen(
                    tunnel_command(binary, port),
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    creationflags=flags,
                )
            except OSError as error:
                self._set(TunnelStatus(TunnelState.ERROR, port=port, detail=str(error)))
                return False
            self._process = process
            threading.Thread(
                target=self._read,
                args=(process, port, generation),
                name="zonetrading-tunnel",
                daemon=True,
            ).start()
            return True

    def _read(self, process: subprocess.Popen, port: int, generation: int) -> None:
        url = ""
        last_error = ""
        stream = process.stdout
        for raw in iter(stream.readline, "") if stream is not None else ():
            line = raw.rstrip()
            if not line:
                continue
            self.recent.append(line)
            logger.debug("cloudflared: %s", line)
            if generation != self._generation:
                continue
            found = parse_tunnel_url(line)
            if found and not url:
                url = found
                self._set(TunnelStatus(TunnelState.STARTING, url=url, port=port))
            elif REGISTERED_PATTERN.search(line):
                if url and self._status.state != TunnelState.ONLINE:
                    self._set(TunnelStatus(TunnelState.ONLINE, url=url, port=port))
            elif ERROR_PATTERN.search(line):
                last_error = line[-300:]
        if stream is not None:
            stream.close()
        code = process.wait()
        with self._lock:
            if generation != self._generation:
                return
            self._process = None
            if self._status.state != TunnelState.STOPPED:
                detail = last_error or f"cloudflared exited with code {code}"
                self._set(TunnelStatus(TunnelState.ERROR, port=port, detail=detail))

    def _stop_locked(self) -> None:
        process, self._process = self._process, None
        self._generation += 1
        if process is not None and process.poll() is None:
            process.terminate()
            try:
                process.wait(STOP_GRACE_SECONDS)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(STOP_GRACE_SECONDS)

    def stop(self) -> None:
        with self._lock:
            was_active = self._process is not None or self.active
            self._stop_locked()
            if was_active or self._status.state != TunnelState.STOPPED:
                self._set(TunnelStatus(TunnelState.STOPPED))

    def restart(self, port: int) -> bool:
        with self._lock:
            self._stop_locked()
            return self.start(port)

    def wait_for(self, states: set[TunnelState], timeout: float = 60.0) -> TunnelStatus:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline and self._status.state not in states:
            time.sleep(0.1)
        return self._status
