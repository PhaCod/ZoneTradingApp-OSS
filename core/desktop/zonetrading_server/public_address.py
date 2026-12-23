"""The host's own domain: a named Cloudflare tunnel, or a domain that already points here.

A quick tunnel (``share``) changes its link with every start. With a domain the link
stays, so apps made for this host keep working. Two ways:

``cloudflare``  cloudflared runs the tunnel whose token the owner created in Cloudflare
                Zero Trust; its public hostname there points to this server's port.
``direct``      the domain reaches this server by other means (reverse proxy, port
                forwarding). Nothing is started; only the address is used.
"""

from __future__ import annotations

import logging
import os
import re
import subprocess
import threading
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from BE.share_origins import set_share_origin
from zonetrading_server.host_rpc import RpcError
from zonetrading_server.mt5.secret_store import SecretStore
from zonetrading_server.tunnel import REGISTERED_PATTERN, find_cloudflared

logger = logging.getLogger("zonetrading_server")

SECTION = "publicAddress"
PUBLIC_URL_ENV = "ZONETRADING_PUBLIC_URL"
MODES = ("cloudflare", "direct")
TOKEN = re.compile(r"eyJ[A-Za-z0-9_=-]{40,}")


def clean_address(text: str) -> str:
    """``https://name`` without a path; a bare name is taken as HTTPS."""

    text = text.strip().rstrip("/")
    if text and "://" not in text:
        text = f"https://{text}"
    parts = urlsplit(text)
    name = parts.hostname or ""
    if (
        parts.scheme != "https"
        or "." not in name
        or parts.path
        or parts.query
        or parts.fragment
        or parts.username
        or not re.fullmatch(r"[a-z0-9.-]+", name)
    ):
        raise RpcError("admin.domain.bad_address")
    return f"https://{parts.netloc.lower()}"


def clean_token(text: str) -> str:
    """The token, also out of the whole install command Cloudflare shows."""

    found = TOKEN.search(text)
    if found is None:
        raise RpcError("admin.domain.bad_token")
    return found.group(0)


class PublicAddress:
    def __init__(self, settings: Any, controller: Any, share: Any) -> None:
        self._settings = settings
        self._controller = controller
        self._share = share
        data = settings.runtime.data_dir or Path(settings.config_path).parent
        self._secrets = SecretStore(Path(data))
        self._process: subprocess.Popen | None = None
        self._state, self._detail = "stopped", ""
        self._lock = threading.RLock()
        self._origin = object()
        share.tunnel.subscribe(lambda _status: self._publish())

    # -- what is saved -------------------------------------------------------
    def _saved(self) -> dict[str, Any]:
        value = self._settings.raw.get(SECTION)
        return value if isinstance(value, dict) else {}

    @property
    def address(self) -> str:
        return str(self._saved().get("address") or "")

    @property
    def mode(self) -> str:
        mode = self._saved().get("mode")
        return mode if mode in MODES else "cloudflare"

    @property
    def auto_start(self) -> bool:
        return bool(self._saved().get("autoStart")) and bool(self.address)

    def to_json(self) -> dict[str, Any]:
        return {
            "mode": self.mode,
            "address": self.address,
            "tokenStored": bool(self._saved().get("token")),
            "autoStart": bool(self._saved().get("autoStart")),
            "state": self._state,
            "detail": self._detail,
            "port": self._controller.port,
            "current": self.current(),
        }

    def save(self, mode: str, address: str, token: str, auto_start: bool) -> None:
        if mode not in MODES:
            raise RpcError("host.error.value")
        values = {
            **self._saved(),
            "mode": mode,
            "address": clean_address(address),
            "autoStart": auto_start,
        }
        if token.strip():
            values["token"] = self._secrets.encrypt(clean_token(token))
        running = self._state in ("starting", "online")
        self.stop()
        self._settings.update({SECTION: values})
        if running:
            self.start()

    # -- running -------------------------------------------------------------
    def current(self) -> str:
        """Where others reach this server now; empty when only this PC can."""

        if self._state == "online":
            return self.address
        tunnel = self._share.tunnel.status
        return tunnel.url if tunnel.state.value == "online" else ""

    def _publish(self) -> None:
        """Pairing codes and downloads name this address."""

        address = self.current()
        if address:
            os.environ[PUBLIC_URL_ENV] = address
        else:
            os.environ.pop(PUBLIC_URL_ENV, None)

    def _set(self, state: str, detail: str = "") -> None:
        self._state, self._detail = state, detail
        logger.info("Domain %s", state)
        set_share_origin(self._origin, self.address if state == "online" else None)
        self._publish()

    def start(self) -> None:
        with self._lock:
            if not self.address:
                raise RpcError("admin.domain.bad_address")
            if self._state in ("starting", "online"):
                return
            if self.mode == "direct":
                return self._set("online")
            stored = str(self._saved().get("token") or "")
            if not stored:
                raise RpcError("admin.domain.bad_token")
            binary = find_cloudflared()
            if binary is None:
                return self._set("error", "share.error.missing")
            self._set("starting")
            # By environment: command lines are readable by every program.
            self._process = subprocess.Popen(
                [
                    str(binary),
                    "tunnel",
                    "--no-autoupdate",
                    "--protocol",
                    "http2",
                    "run",
                ],
                env={**os.environ, "TUNNEL_TOKEN": self._secrets.decrypt(stored)},
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            threading.Thread(
                target=self._watch, args=(self._process,), daemon=True
            ).start()

    def _watch(self, process: subprocess.Popen) -> None:
        for line in process.stderr or ():
            if REGISTERED_PATTERN.search(line) and self._process is process:
                if self._state == "starting":
                    self._set("online")
        process.wait()
        with self._lock:
            if self._process is process:
                self._process = None
                self._set("error", "admin.domain.ended")

    def stop(self) -> None:
        with self._lock:
            process, self._process = self._process, None
            if process is not None:
                process.terminate()
                try:
                    process.wait(5)
                except subprocess.TimeoutExpired:
                    process.kill()
            if self._state != "stopped":
                self._set("stopped")

    def shutdown(self) -> None:
        self.stop()
