"""Non-blocking default-terminal initialization for the desktop host.

Named terminals already initialize in isolated desktop workers. The legacy
default is opt-in on desktop and must never wait for native initialize on Tk.
"""

from __future__ import annotations

import logging
import os
import threading
import time
from collections.abc import Callable

logger = logging.getLogger("MT5_Bridge")
DESKTOP_ENV = "ZONETRADING_DESKTOP_MT5"
DEFAULT_ENABLED_ENV = "ZONETRADING_DEFAULT_MT5_ENABLED"


def default_enabled() -> bool:
    return os.getenv(DEFAULT_ENABLED_ENV, "true").lower() not in {"0", "false", "off"}


class BackgroundConnection:
    """Coalesce concurrent attempts; retry only on demand after a cooldown."""

    def __init__(self, retry_seconds: float = 15.0) -> None:
        self._lock = threading.Lock()
        self._pending = False
        self._retry_at = 0.0
        self._retry_seconds = retry_seconds

    def request(self, initialize: Callable[[], None]) -> None:
        with self._lock:
            if self._pending or time.monotonic() < self._retry_at:
                return
            self._pending = True
        threading.Thread(
            target=self._run,
            args=(initialize,),
            name="mt5-default-connect",
            daemon=True,
        ).start()

    def _run(self, initialize: Callable[[], None]) -> None:
        failed = False
        try:
            initialize()
        except Exception:
            failed = True
            logger.warning(
                "Default MT5 connection failed; next request may retry later."
            )
        finally:
            with self._lock:
                self._retry_at = time.monotonic() + self._retry_seconds if failed else 0
                self._pending = False
