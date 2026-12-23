"""Best-effort "Algo Trading" control for one instance's MetaTrader 5 terminal.

The MetaTrader5 Python API can only *read* the state
(``terminal_info().trade_allowed``); it cannot toggle it. This module:

- posts a command to the main window of exactly one terminal process, matched
  by the same PID/account resolver as Show/Hide (``terminal_windows``).
  First the toolbar command (``WM_COMMAND`` 32851, the id widely used for the
  MT5 "Algo Trading" button; not documented by MetaQuotes), then the documented
  Ctrl+E hotkey as posted key messages. After each attempt the state is re-read
  through the worker and success or failure is reported. Ambiguous matches are
  refused, including Wine's executable-path aliases.
- edits ``[Experts] Enabled`` / ``AllowLiveTrading`` in that instance's own
  ``config/common.ini`` (portable: ``<install>/Config``; otherwise the data
  folder whose ``origin.txt`` names the install folder) after a backup. This
  takes effect when the terminal starts; a running terminal may rewrite the file
  with its current state when it exits.

Under Wine both are best-effort (window messages go through Wine's user32).
"""

from __future__ import annotations

import ctypes
import logging
import os
import shutil
import time
from ctypes import wintypes
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

from zonetrading_server.mt5 import discovery, processes, terminal_windows

logger = logging.getLogger("zonetrading_server")

WM_COMMAND = 0x0111
WM_KEYDOWN = 0x0100
WM_KEYUP = 0x0101
VK_CONTROL = 0x11
VK_E = 0x45
ALGO_TRADING_COMMAND = 32851
CONFIRM_SECONDS = 3.0
POLL_STEP = 0.25


class AlgoTradingError(RuntimeError):
    """``key`` is an i18n key (``mt5.algo.*``)."""

    def __init__(self, key: str) -> None:
        super().__init__(key)
        self.key = key


Poster = Callable[[int, int, int, int], bool]
WindowLister = Callable[[str], list[tuple[int, int, bool, bool]]]


def _post_message(hwnd: int, message: int, wparam: int, lparam: int) -> bool:
    api = ctypes.WinDLL("user32", use_last_error=True)
    api.PostMessageW.argtypes = [
        wintypes.HWND,
        wintypes.UINT,
        wintypes.WPARAM,
        wintypes.LPARAM,
    ]
    api.PostMessageW.restype = wintypes.BOOL
    return bool(api.PostMessageW(hwnd, message, wparam, lparam))


def _has_caption(hwnd: int) -> bool:
    if os.name != "nt":
        return True
    return terminal_windows.TerminalWindows._has_caption(
        terminal_windows._user32(), hwnd
    )


def main_window(
    path: str,
    lister: WindowLister = terminal_windows.terminal_windows,
    has_caption: Callable[[int], bool] = _has_caption,
) -> tuple[int, int]:
    """(HWND, PID) of the single terminal process running ``path``."""

    windows = lister(path)
    pids = {pid for _, pid, _, _ in windows}
    if not pids:
        raise AlgoTradingError("mt5.algo.not_running")
    if len(pids) > 1:
        raise AlgoTradingError("mt5.algo.ambiguous")
    for hwnd, pid, _visible, owned in windows:
        if not owned and has_caption(hwnd):
            return hwnd, pid
    raise AlgoTradingError("mt5.algo.no_window")


def toggle(
    path: str,
    want: bool,
    read_state: Callable[[], bool | None],
    *,
    lister: WindowLister = terminal_windows.terminal_windows,
    poster: Poster | None = None,
    pid_check: Callable[[str], set[int]] = terminal_windows.exact_pids,
    has_caption: Callable[[int], bool] = _has_caption,
    sleep: Callable[[float], None] = time.sleep,
    confirm_seconds: float = CONFIRM_SECONDS,
) -> dict[str, Any]:
    """Switch Algo Trading to ``want`` and verify it via ``read_state``.

    Returns ``{ok, changed, state, method, attempts}``. Raises
    :class:`AlgoTradingError` when no single matching terminal window exists.
    """

    if os.name != "nt" and poster is None:
        raise AlgoTradingError("mt5.algo.unsupported")
    post = poster or _post_message
    before = read_state()
    if before is None:
        raise AlgoTradingError("mt5.algo.not_connected")
    if before == want:
        return {
            "ok": True,
            "changed": False,
            "state": before,
            "method": None,
            "attempts": [],
        }
    hwnd, pid = main_window(path, lister, has_caption)
    attempts = []
    state = before
    for method in ("command", "hotkey"):
        # Revalidate right before posting: the PID must still run this path.
        if pid not in pid_check(path):
            raise AlgoTradingError("mt5.algo.not_running")
        if method == "command":
            sent = post(hwnd, WM_COMMAND, ALGO_TRADING_COMMAND, 0)
        else:
            sent = all(
                (
                    post(hwnd, WM_KEYDOWN, VK_CONTROL, 0),
                    post(hwnd, WM_KEYDOWN, VK_E, 0),
                    post(hwnd, WM_KEYUP, VK_E, 0xC0000001),
                    post(hwnd, WM_KEYUP, VK_CONTROL, 0xC0000001),
                )
            )
        waited = 0.0
        while sent and waited < confirm_seconds:
            sleep(POLL_STEP)
            waited += POLL_STEP
            state = read_state()
            if state == want:
                break
        attempts.append({"method": method, "posted": bool(sent), "state": state})
        logger.info(
            "Algo Trading %s via %s on PID %s: posted=%s state=%s",
            "enable" if want else "disable",
            method,
            pid,
            sent,
            state,
        )
        if state == want:
            return {
                "ok": True,
                "changed": True,
                "state": state,
                "method": method,
                "attempts": attempts,
            }
        if state is not None and state != before:
            break  # changed but not to the wanted value: do not toggle again
    return {
        "ok": False,
        "changed": False,
        "state": state,
        "method": None,
        "attempts": attempts,
    }


# --- "Enable Algo Trading at startup" (config/common.ini) ----------------------


def _same_path(a: str | Path, b: str | Path) -> bool:
    try:
        return processes.normalize(Path(a)) == processes.normalize(Path(b))
    except OSError:
        return False


def common_ini_path(
    terminal_path: str,
    portable: bool,
    data_root: Path | None = None,
) -> Path:
    """The instance's own ``common.ini`` (never another terminal's)."""

    install = Path(terminal_path).parent
    if portable:
        for name in ("Config", "config"):
            candidate = install / name / "common.ini"
            if candidate.exists():
                return candidate
        return install / "Config" / "common.ini"
    root = data_root if data_root is not None else discovery.terminal_data_root()
    matches = [
        folder.path
        for folder in discovery.scan_data_folders(root)
        if _same_path(folder.origin, install)
    ]
    if not matches:
        raise AlgoTradingError("mt5.algo.no_config")
    if len(matches) > 1:
        raise AlgoTradingError("mt5.algo.ambiguous")
    for name in ("config", "Config"):
        candidate = matches[0] / name / "common.ini"
        if candidate.exists():
            return candidate
    return matches[0] / "config" / "common.ini"


def _decode(raw: bytes) -> tuple[str, str]:
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        return raw.decode("utf-16"), "utf-16"
    try:
        return raw.decode("utf-8-sig"), (
            "utf-8-sig" if raw.startswith(b"\xef\xbb\xbf") else "utf-8"
        )
    except UnicodeDecodeError:
        return raw.decode("cp1252"), "cp1252"


def set_experts(text: str, enabled: bool) -> str:
    """Set ``Enabled`` and ``AllowLiveTrading`` in ``[Experts]`` (added if missing)."""

    value = "1" if enabled else "0"
    return set_experts_values(text, {"Enabled": value, "AllowLiveTrading": value})


# "Allow Python trading": Algo Trading on, live trading allowed, the external
# Python API not disabled, and Algo Trading kept when the app signs in to the
# account (MT5 otherwise switches it off on an account change).
PYTHON_ON = {"Enabled": "1", "AllowLiveTrading": "1", "Api": "0", "Account": "0"}
# Only the Python API is disabled; Expert Advisors keep their setting.
PYTHON_OFF = {"Api": "1"}


def set_experts_values(text: str, values: dict[str, str]) -> str:
    """Set ``values`` in ``[Experts]`` (section and keys added if missing)."""

    newline = "\r\n" if "\r\n" in text or not text else "\n"
    lines = text.splitlines()
    wanted = {name.lower(): name for name in values}
    start = next(
        (i for i, line in enumerate(lines) if line.strip().lower() == "[experts]"), None
    )
    if start is None:
        if lines and lines[-1].strip():
            lines.append("")
        lines.append("[Experts]")
        lines.extend(f"{name}={value}" for name, value in values.items())
        return newline.join(lines) + newline
    end = next(
        (
            i
            for i in range(start + 1, len(lines))
            if lines[i].strip().startswith("[") and lines[i].strip().endswith("]")
        ),
        len(lines),
    )
    seen = set()
    for index in range(start + 1, end):
        key = lines[index].split("=", 1)[0].strip().lower()
        if key in wanted and "=" in lines[index]:
            lines[index] = f"{wanted[key]}={values[wanted[key]]}"
            seen.add(key)
    missing = [
        f"{name}={values[name]}" for key, name in wanted.items() if key not in seen
    ]
    lines[end:end] = missing
    return newline.join(lines) + newline


def read_experts(
    terminal_path: str, portable: bool, data_root: Path | None = None
) -> dict[str, str]:
    """``[Experts]`` values by lower-case key ({} when unreadable)."""

    try:
        path = common_ini_path(terminal_path, portable, data_root)
        text, _ = _decode(path.read_bytes())
    except (AlgoTradingError, OSError):
        return {}
    values: dict[str, str] = {}
    section = ""
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("[") and stripped.endswith("]"):
            section = stripped[1:-1].lower()
        elif section == "experts" and "=" in stripped:
            key, _, value = stripped.partition("=")
            values[key.strip().lower()] = value.strip()
    return values


def python_allowed(values: dict[str, str]) -> bool | None:
    """Whether ``[Experts]`` values allow Python trading (None: unknown)."""

    if not values:
        return None
    return values.get("enabled") == "1" and values.get("api", "0") != "1"


def set_startup(
    terminal_path: str,
    portable: bool,
    enabled: bool,
    *,
    data_root: Path | None = None,
    now: Callable[[], datetime] = datetime.now,
) -> dict[str, Any]:
    """Back up then edit the instance's common.ini; effective on next start."""

    value = "1" if enabled else "0"
    result = write_experts(
        terminal_path,
        portable,
        {"Enabled": value, "AllowLiveTrading": value},
        data_root=data_root,
        now=now,
    )
    logger.info(
        "Algo Trading at startup %s in %s (backup %s)",
        "enabled" if enabled else "disabled",
        result["path"],
        result["backup"],
    )
    return {**result, "enabled": enabled}


def write_experts(
    terminal_path: str,
    portable: bool,
    values: dict[str, str],
    *,
    data_root: Path | None = None,
    now: Callable[[], datetime] = datetime.now,
) -> dict[str, Any]:
    """Back up then set ``values`` in the instance's ``[Experts]``."""

    path = common_ini_path(terminal_path, portable, data_root)
    backup = None
    if path.exists():
        raw = path.read_bytes()
        text, encoding = _decode(raw)
        backup = path.with_name(
            f"common.ini.zonetrading-{now().strftime('%Y%m%d-%H%M%S')}.bak"
        )
        shutil.copy2(path, backup)
    else:
        text, encoding = "", "utf-16"
        path.parent.mkdir(parents=True, exist_ok=True)
    updated = set_experts_values(text, values)
    data = (
        updated.encode("utf-16") if encoding == "utf-16" else updated.encode(encoding)
    )
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_bytes(data)
    os.replace(temporary, path)
    running = (
        bool(terminal_windows.exact_pids(terminal_path)) if os.name == "nt" else False
    )
    return {
        "path": str(path),
        "backup": str(backup) if backup else None,
        "terminalRunning": running,
    }


def read_startup(
    terminal_path: str, portable: bool, data_root: Path | None = None
) -> bool | None:
    try:
        path = common_ini_path(terminal_path, portable, data_root)
        text, _ = _decode(path.read_bytes())
    except (AlgoTradingError, OSError):
        return None
    section = ""
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("[") and stripped.endswith("]"):
            section = stripped[1:-1].lower()
        elif section == "experts" and stripped.lower().startswith("enabled="):
            return stripped.split("=", 1)[1].strip() == "1"
    return None
