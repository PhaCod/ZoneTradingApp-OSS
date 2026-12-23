"""Opening URLs and folders; under Wine prefer the Linux desktop via winebrowser."""

from __future__ import annotations

import logging
import os
import subprocess
import webbrowser
from pathlib import Path

from zonetrading_server.environment import is_wine

logger = logging.getLogger("zonetrading_server")


def _winebrowser(target: str) -> bool:
    try:
        subprocess.Popen(
            ["winebrowser", target],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return True
    except OSError:
        logger.warning("winebrowser is unavailable; using the Windows default")
        return False


def open_url(url: str) -> None:
    if is_wine() and _winebrowser(url):
        return
    webbrowser.open(url, new=2)


def open_folder(path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True)
    if is_wine() and _winebrowser(str(path)):
        return
    if hasattr(os, "startfile"):
        os.startfile(str(path))  # noqa: S606 - opens the user's own data folder
    else:  # pragma: no cover - source runs on Linux/macOS
        webbrowser.open(path.as_uri())
