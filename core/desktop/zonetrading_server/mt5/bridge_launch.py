"""Start the ZoneTrading indicator bridge script in one instance's terminal.

MetaTrader 5 runs a script automatically only from a startup configuration
(``terminal64.exe /config:<ini>`` with ``[StartUp] Script=...``). The worker
therefore closes its own terminal (by install folder, like Stop does), starts it
again minimised with that configuration and reconnects. The script is
read-only: it never trades and only publishes indicator output to files.
"""

from __future__ import annotations

import ctypes
import logging
import os
import subprocess
import time
from ctypes import wintypes
from pathlib import Path

from zonetrading_server.mt5 import processes

logger = logging.getLogger("zonetrading_server")

WM_CLOSE = 0x0010
SW_SHOWMINNOACTIVE = 7
STARTF_USESHOWWINDOW = 0x00000001


def startup_ini(script: str, symbol: str, period: str = "H1") -> str:
    return f"[StartUp]\r\nScript={script}\r\nSymbol={symbol}\r\nPeriod={period}\r\n"


def _close_windows(pids: list[int]) -> int:
    """WM_CLOSE to every top-level window of ``pids``, hidden ones included."""

    if os.name != "nt" or not pids:
        return 0
    user32 = ctypes.WinDLL("user32", use_last_error=True)  # type: ignore[attr-defined]
    wanted = set(pids)
    windows: list[int] = []
    callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def collect(hwnd, _param):
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value in wanted and not user32.GetWindow(hwnd, 4):  # GW_OWNER
            windows.append(hwnd)
        return True

    user32.EnumWindows(callback_type(collect), 0)
    for hwnd in windows:
        user32.PostMessageW(hwnd, WM_CLOSE, 0, 0)
    return len(windows)


def close_terminal(terminal: Path, timeout: float = 25.0) -> bool:
    """Close the terminal process(es) of this install folder only."""

    folder = terminal.parent
    exe = processes.normalize(terminal)
    pids = [
        pid
        for pid, path in processes.running_executables().items()
        if processes.normalize(path) == exe
    ]
    if not pids:
        return True
    _close_windows(pids)
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        running = processes.running_executables()
        if not any(processes.normalize(running.get(pid, "")) == exe for pid in pids):
            return True
        time.sleep(0.25)
    logger.warning("Terminal in %s did not close for the bridge restart", folder)
    return False


def launch(terminal: Path, portable: bool, config: Path) -> None:
    args = [str(terminal)]
    if portable:
        args.append("/portable")
    args.append(f"/config:{config}")
    kwargs: dict = {"cwd": str(terminal.parent), "close_fds": True}
    if os.name == "nt":
        info = subprocess.STARTUPINFO()  # type: ignore[attr-defined]
        info.dwFlags |= STARTF_USESHOWWINDOW
        info.wShowWindow = SW_SHOWMINNOACTIVE
        kwargs["startupinfo"] = info
    subprocess.Popen(args, **kwargs)  # noqa: S603 - the instance's own terminal


def write_config(data_path: Path, script: str, symbol: str) -> Path:
    folder = data_path / "MQL5" / "Files" / "ZoneTradingBridge"
    folder.mkdir(parents=True, exist_ok=True)
    config = folder / "startup.ini"
    config.write_text(startup_ini(script, symbol), encoding="ascii", newline="")
    return config
