"""Starts, focuses and closes the chart app window from the launcher."""

from __future__ import annotations

import ctypes
import logging
import os
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Callable

from zonetrading_server.app_settings import launch_command
from zonetrading_server.chart_window import (
    CHART_FLAG,
    EXIT_RUNTIME_MISSING,
    EXIT_SOFTWARE_RETRY,
    EXIT_UNAVAILABLE,
    LOAD_TIMEOUT_SECONDS,
    SOFTWARE_FLAG,
    webview2_available,
)
from zonetrading_server.desktop_actions import open_url
from zonetrading_server.environment import DESKTOP_DIR, asset_path, is_frozen, is_wine

logger = logging.getLogger("zonetrading_server")

GUIDE_NAME = "HUONG_DAN_SU_DUNG.pdf"
# Microsoft's signed Evergreen bootstrapper, shipped next to the exe by build.ps1.
WEBVIEW2_BOOTSTRAPPER = "MicrosoftEdgeWebview2Setup.exe"
_INSTALL_TIMEOUT_SECONDS = 15 * 60
# An exit code 3 this soon after start means WebView2 could not show the chart.
_FALLBACK_SECONDS = LOAD_TIMEOUT_SECONDS + 45


def guide_path() -> Path:
    base = Path(sys.executable).parent if is_frozen() else DESKTOP_DIR
    return base / GUIDE_NAME


def bootstrapper_path() -> Path | None:
    if not is_frozen():
        return None
    path = Path(sys.executable).parent / WEBVIEW2_BOOTSTRAPPER
    return path if path.is_file() else None


def install_webview2(run=subprocess.run) -> bool:
    """Run Microsoft's bootstrapper (its own progress window; per user without admin)."""

    bootstrapper = bootstrapper_path()
    if bootstrapper is None:
        return False
    logger.info("Installing the Microsoft Edge WebView2 Runtime")
    try:
        run([str(bootstrapper), "/install"], timeout=_INSTALL_TIMEOUT_SECONDS)
    except (OSError, subprocess.SubprocessError):
        logger.exception("The WebView2 Runtime installer failed")
        return False
    return webview2_available()


def focus_process_window(pid: int) -> bool:
    """Restore and raise the top-level window of ``pid`` (Windows only)."""

    if sys.platform != "win32":
        return False
    user32 = ctypes.windll.user32
    found: list[int] = []
    callback_type = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)

    def visit(hwnd, _lparam):
        owner = ctypes.c_ulong()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == pid and user32.IsWindowVisible(hwnd):
            found.append(hwnd)
            return False
        return True

    user32.EnumWindows(callback_type(visit), 0)
    if not found:
        return False
    if user32.IsIconic(found[0]):
        user32.ShowWindow(found[0], 9)  # SW_RESTORE
    user32.SetForegroundWindow(found[0])
    return True


class ChartWindowLauncher:
    """Opens the chart window and recovers by itself when WebView2 cannot show it.

    Runtime missing: install it with the bundled bootstrapper, then reopen.
    Page stalled: reopen once without GPU acceleration (VMs, VPS, Sandbox).
    Anything else: open the chart in the default browser and explain once.
    """

    def __init__(
        self,
        url: Callable[[], str],
        data_dir: Path,
        control_port: int,
        fallback: Callable[[str], None] = open_url,
        popen=subprocess.Popen,
        on_unavailable: Callable[[], None] = lambda: None,
        install_runtime: Callable[[], bool] = install_webview2,
        host_address: Callable[[], str | None] = lambda: None,
        on_closed: Callable[[], None] = lambda: None,
        on_crashed: Callable[[], None] = lambda: None,
    ) -> None:
        self._host_address = host_address
        self._on_closed = on_closed
        self._on_crashed = on_crashed
        self._on_unavailable = on_unavailable
        self._install_runtime = install_runtime
        self._url = url
        self._data_dir = Path(data_dir)
        self._control_port = control_port
        self._fallback = fallback
        self._popen = popen
        self._process: subprocess.Popen | None = None
        self._unavailable = is_wine()
        self._install_tried = False
        self._software = False
        self._lock = threading.Lock()

    @property
    def available(self) -> bool:
        """False once WebView2 could not show the chart (browser fallback)."""

        return not self._unavailable

    @property
    def running(self) -> bool:
        return self._process is not None and self._process.poll() is None

    def open(self) -> None:
        chart = f"{self._url()}/chart"
        with self._lock:
            if self._unavailable:
                self._fallback(chart)
                return
            if self.running:
                focus_process_window(self._process.pid)
                return
            process = self._spawn(chart)
        if process is not None:
            self._start_watch(process, chart)

    def _spawn(self, chart: str):
        icon = asset_path("zonetrading.ico")
        command = launch_command(
            [
                CHART_FLAG,
                "--url",
                chart,
                "--storage",
                str(self._data_dir / "webview"),
                "--control-port",
                str(self._control_port),
                "--guide",
                str(guide_path()),
                "--log",
                str(self._data_dir / "logs" / "chart-window.log"),
                *(["--icon", str(icon)] if icon is not None else []),
                *([SOFTWARE_FLAG] if self._software else []),
            ]
        )
        extra = {}
        address = self._host_address()
        if address:
            # The panel's launcher channel: only this child process learns it.
            from zonetrading_server.host_rpc import ENV_NAME

            extra["env"] = {**os.environ, ENV_NAME: address}
        try:
            self._process = self._popen(
                command,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                **extra,
            )
        except OSError:
            logger.exception("Chart window could not start; using the browser")
            self._give_up(chart)
            return None
        return self._process

    def _start_watch(self, process, chart: str) -> None:
        threading.Thread(target=self._watch, args=(process, chart), daemon=True).start()

    def _reopen(self, chart: str) -> None:
        with self._lock:
            process = self._spawn(chart)
        if process is not None:
            self._start_watch(process, chart)

    def _give_up(self, chart: str) -> None:
        logger.warning("WebView2 cannot show the chart; opening it in the browser")
        self._unavailable = True
        self._fallback(chart)
        self._on_unavailable()

    def _watch(self, process, chart: str) -> None:
        started = time.monotonic()
        code = process.wait()
        if code == 0:
            if self._process is process:
                self._on_closed()  # the user closed the app window
        elif code == EXIT_RUNTIME_MISSING:
            if not self._install_tried:
                self._install_tried = True
                if self._install_runtime():
                    logger.info(
                        "WebView2 Runtime installed; reopening the chart window"
                    )
                    self._reopen(chart)
                    return
            self._give_up(chart)
        elif code == EXIT_SOFTWARE_RETRY and not self._software:
            logger.warning(
                "The chart did not render; retrying without GPU acceleration"
            )
            self._software = True
            self._reopen(chart)
        elif (
            code in (EXIT_UNAVAILABLE, EXIT_SOFTWARE_RETRY)
            and time.monotonic() - started < _FALLBACK_SECONDS
        ):
            self._give_up(chart)
        elif self._process is process:
            # The window died after it had shown: tell the user (native popup).
            logger.error("The app window exited unexpectedly (code %s)", code)
            self._on_crashed()

    def close(self) -> None:
        with self._lock:
            process, self._process = self._process, None
        if process is not None and process.poll() is None:
            process.terminate()
