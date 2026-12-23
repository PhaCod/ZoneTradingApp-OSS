"""Optional system tray icon (pystray + Pillow). Absent packages disable the tray."""

from __future__ import annotations

import logging
from typing import Callable

logger = logging.getLogger("zonetrading_server")


def _icon_image():
    from PIL import Image, ImageDraw

    from zonetrading_server.environment import asset_path

    logo = asset_path("zonetrading.png")
    if logo is not None:
        try:
            return Image.open(logo).convert("RGBA").resize((64, 64), Image.LANCZOS)
        except OSError:  # pragma: no cover - fall back to the drawn mark
            pass

    image = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((2, 2, 62, 62), radius=12, fill=(22, 27, 34, 255))
    draw.polygon(
        [
            (16, 16),
            (48, 16),
            (48, 24),
            (28, 40),
            (48, 40),
            (48, 48),
            (16, 48),
            (16, 40),
            (36, 24),
            (16, 24),
        ],
        fill=(46, 160, 255, 255),
    )
    return image


class Tray:
    """Callbacks run on the tray thread; the UI marshals them to Tk itself."""

    def __init__(
        self,
        title: str,
        labels: dict[str, str],
        on_show: Callable[[], None],
        on_quit: Callable[[], None],
    ) -> None:
        self._icon = None
        try:
            import pystray

            menu = pystray.Menu(
                pystray.MenuItem(labels["show"], lambda *_: on_show(), default=True),
                pystray.MenuItem(
                    labels["open_chart"], lambda *_: labels["open_chart_action"]()
                ),
                pystray.MenuItem(labels["quit"], lambda *_: on_quit()),
            )
            self._icon = pystray.Icon("ZoneTradingServer", _icon_image(), title, menu)
            self._icon.run_detached()
        except Exception as error:  # ImportError or a backend without tray support
            logger.info("System tray unavailable: %s", error)
            self._icon = None

    @property
    def available(self) -> bool:
        return self._icon is not None

    def notify(self, message: str, title: str) -> None:
        """Balloon/toast when the backend supports it (best effort)."""

        if self._icon is not None:
            try:
                self._icon.notify(message, title)
            except Exception:  # noqa: BLE001 - notifications are optional
                logger.debug("Tray notification unavailable", exc_info=True)

    def stop(self) -> None:
        if self._icon is not None:
            try:
                self._icon.stop()
            except Exception:  # pragma: no cover
                pass
            self._icon = None
