"""Share tab logic (no Tk): quick tunnel + guest policy while sharing.

- "Disable guest access while sharing" (default on) overrides the process
  environment (``ZONETRADING_GUEST_ACCESS=false``) for as long as the tunnel
  runs; config.json is not changed, and stopping restores the configured value.
  Core's access middleware (same process) enforces it within ~2 s.
- The tunnel follows the server port: when the server comes up on another port
  while sharing, the tunnel restarts.
"""

from __future__ import annotations

import logging
import os
from collections.abc import MutableMapping
from pathlib import Path
from typing import Any

from zonetrading_server.environment import ensure_core_importable
from zonetrading_server.tunnel import TunnelController, TunnelState

ensure_core_importable()

from BE import runtime_config  # noqa: E402
from BE.share_origins import set_share_origin  # noqa: E402

logger = logging.getLogger("zonetrading_server")

AUTO_START_KEY = "shareAutoStart"
DISABLE_GUEST_KEY = "shareDisableGuest"
KEEP_RUNNING_KEY = "shareKeepRunning"


class ShareService:
    def __init__(
        self,
        tunnel: TunnelController,
        controller: Any,
        settings: Any,
        environ: MutableMapping[str, str] | None = None,
    ) -> None:
        self.tunnel = tunnel
        self.controller = controller
        self.settings = settings
        self._environ = os.environ if environ is None else environ
        self._guest_overridden = False
        self._origin_owner = object()
        controller.subscribe(self._on_server_status)
        tunnel.subscribe(self._on_tunnel_status)
        if tunnel.active:
            if self.disable_guest:
                self._override_guest()
            self._sync_origin(tunnel.status)

    # -- preferences ---------------------------------------------------------
    @property
    def auto_start(self) -> bool:
        return bool(self.settings.launcher.get(AUTO_START_KEY, False))

    @property
    def disable_guest(self) -> bool:
        return bool(self.settings.launcher.get(DISABLE_GUEST_KEY, True))

    @property
    def keep_running(self) -> bool:
        return bool(self.settings.launcher.get(KEEP_RUNNING_KEY, False))

    def set_preferences(
        self,
        auto_start: bool | None = None,
        disable_guest: bool | None = None,
        keep_running: bool | None = None,
    ) -> None:
        values = {}
        if auto_start is not None:
            values[AUTO_START_KEY] = bool(auto_start)
        if disable_guest is not None:
            values[DISABLE_GUEST_KEY] = bool(disable_guest)
        if keep_running is not None:
            values[KEEP_RUNNING_KEY] = bool(keep_running)
        if values:
            self.settings.update(**values)
        if disable_guest is not None and self.tunnel.active:
            if disable_guest:
                self._override_guest()
            else:
                self._restore_guest()

    # -- policy ----------------------------------------------------------------
    def configured_guest_access(self) -> bool:
        values = runtime_config.read_config_file(Path(self.settings.config_path))
        value = values.get("guestAccess", True)
        return value if isinstance(value, bool) else str(value).lower() == "true"

    def guest_access_effective(self) -> bool:
        raw = self._environ.get(runtime_config.GUEST_ACCESS_ENV)
        if raw is None:
            return self.configured_guest_access()
        return raw.strip().lower() in ("1", "true", "yes", "on")

    def _override_guest(self) -> None:
        if self.guest_access_effective():
            self._environ[runtime_config.GUEST_ACCESS_ENV] = "false"
            self._guest_overridden = True
            runtime_config.reset_access_policy_cache()
            logger.info("Sharing: guest access disabled while the tunnel runs")

    def _restore_guest(self) -> None:
        if not self._guest_overridden:
            return
        self._guest_overridden = False
        value = "true" if self.configured_guest_access() else "false"
        self._environ[runtime_config.GUEST_ACCESS_ENV] = value
        runtime_config.reset_access_policy_cache()
        logger.info("Sharing: guest access restored to %s", value)

    @property
    def guest_overridden(self) -> bool:
        return self._guest_overridden

    # -- control -------------------------------------------------------------
    def enable(self) -> bool:
        if self.disable_guest:
            self._override_guest()
        started = self.tunnel.start(self.controller.port)
        self._sync_origin(self.tunnel.status)
        if not started:
            set_share_origin(self._origin_owner, None)
            if not getattr(self.tunnel, "exposing", False):
                self._restore_guest()
        return started

    def disable(self) -> None:
        set_share_origin(self._origin_owner, None)
        self.tunnel.stop()
        if not getattr(self.tunnel, "exposing", False):
            self._restore_guest()

    def shutdown(self, keep: bool = False) -> None:
        """Stop sharing, or detach a running tunnel when kept (e.g. for an update)."""

        if (
            keep
            or self.keep_running
            or getattr(self.tunnel, "borrowed", False)
            or getattr(self.tunnel, "observer", False)
        ):
            detach = getattr(self.tunnel, "detach", None)
            if detach is not None:
                detach()
                set_share_origin(self._origin_owner, None)
                self._restore_guest()
                return
        self.disable()

    def _on_server_status(self, status: Any) -> None:
        state = getattr(status.state, "value", status.state)
        if state != "running" or not self.tunnel.active:
            return
        if self.tunnel.status.port != self.controller.port:
            logger.info(
                "Sharing: server port changed to %s; restarting the tunnel",
                self.controller.port,
            )
            self.tunnel.restart(self.controller.port)
            self._sync_origin(self.tunnel.status)

    def _on_tunnel_status(self, status: Any) -> None:
        self._sync_origin(status)
        # A failed tunnel exposes nothing: give guests their access back.
        if status.state == TunnelState.ERROR and not getattr(
            self.tunnel, "exposing", False
        ):
            self._restore_guest()

    def _sync_origin(self, status: Any) -> None:
        set_share_origin(
            self._origin_owner,
            status.url if status.state == TunnelState.ONLINE else None,
        )


def qr_image(text: str, box: int = 6, border: int = 2):
    """A black-on-white PIL image of ``text`` (pure-Python ``qrcode``)."""

    import qrcode
    from PIL import Image

    code = qrcode.QRCode(
        error_correction=qrcode.constants.ERROR_CORRECT_M, box_size=1, border=border
    )
    code.add_data(text)
    code.make(fit=True)
    matrix = code.get_matrix()
    size = len(matrix)
    image = Image.new("L", (size, size), 255)
    image.putdata([0 if cell else 255 for row in matrix for cell in row])
    return image.resize((size * box, size * box), Image.NEAREST)
