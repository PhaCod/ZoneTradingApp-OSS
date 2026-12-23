"""Install a newer ZoneTrading Setup over this copy and reopen it.

The launcher quits normally (keeping a running Share tunnel detached, since its
cloudflared copy lives in the data folder), then a small script waits for this
process to exit, runs the Inno Setup installer silently into the same folder and
starts the new version. The reopened launcher adopts the still-running tunnel, so
the Share link does not change.
"""

from __future__ import annotations

import ctypes
import logging
import os
import subprocess
import sys
import tempfile
import uuid
from ctypes import wintypes
from pathlib import Path

logger = logging.getLogger("zonetrading_server")

PRODUCT_NAME = "ZoneTrading Server"
INSTALLER_DESCRIPTION = "ZoneTrading Server Setup"
EXE_NAME = "ZoneTradingServer.exe"


class UpdateError(Exception):
    """A user-facing reason the update cannot start (message is a translation key)."""


def _version_strings(path: Path) -> dict[str, str]:
    """ProductName/FileDescription from a Windows executable's version resource."""

    if os.name != "nt":
        return {}
    version = ctypes.WinDLL("version", use_last_error=True)
    size = version.GetFileVersionInfoSizeW(str(path), None)
    if not size:
        return {}
    buffer = ctypes.create_string_buffer(size)
    if not version.GetFileVersionInfoW(str(path), 0, size, buffer):
        return {}
    pointer = ctypes.c_void_p()
    length = wintypes.UINT()
    if not version.VerQueryValueW(
        buffer,
        "\\VarFileInfo\\Translation",
        ctypes.byref(pointer),
        ctypes.byref(length),
    ):
        return {}
    pairs = ctypes.cast(pointer, ctypes.POINTER(ctypes.c_ushort * 2)).contents
    block = f"\\StringFileInfo\\{pairs[0]:04x}{pairs[1]:04x}\\"
    values: dict[str, str] = {}
    for name in ("ProductName", "FileDescription"):
        if version.VerQueryValueW(
            buffer, block + name, ctypes.byref(pointer), ctypes.byref(length)
        ):
            values[name] = ctypes.wstring_at(pointer, length.value).rstrip("\0")
    return values


def is_zonetrading_installer(path: Path) -> bool:
    """True for a ZoneTrading Server Inno Setup executable (not the app itself)."""

    if path.suffix.lower() != ".exe" or not path.is_file():
        return False
    values = _version_strings(path)
    return (
        values.get("ProductName") == PRODUCT_NAME
        and values.get("FileDescription") == INSTALLER_DESCRIPTION
    )


def _quote(value: Path | str) -> str:
    text = str(value)
    if any(character in text for character in '"%\r\n'):
        raise UpdateError("update.error.path")
    return f'"{text}"'


def update_script(
    setup: Path, app_dir: Path, pid: int, log_file: Path, extra: list[str]
) -> str:
    """cmd script: wait for ``pid`` (max ~2 min), install silently, reopen."""

    exe = app_dir / EXE_NAME
    arguments = " ".join(["--restarted", *extra])
    return "\r\n".join(
        [
            "@echo off",
            # Later lines are read as UTF-8 (paths may contain non-ASCII names).
            "chcp 65001 >nul",
            "set tries=0",
            ":wait",
            f'tasklist /FI "PID eq {pid}" /NH 2>nul | find " {pid} " >nul',
            "if errorlevel 1 goto install",
            "set /a tries+=1",
            "if %tries% geq 120 goto install",
            # A console-less script cannot use timeout; ping waits about 1 s.
            "ping -n 2 127.0.0.1 >nul",
            "goto wait",
            ":install",
            f'start "" /wait {_quote(setup)} /VERYSILENT /SUPPRESSMSGBOXES '
            f"/NORESTART /DIR={_quote(app_dir)} /LOG={_quote(log_file)}",
            f'start "" {_quote(exe)} {arguments}',
            'del "%~f0"',
            "",
        ]
    )


def launch_update(setup: Path, app_dir: Path, log_dir: Path, extra: list[str]) -> None:
    """Start the detached updater; the caller must quit the launcher right after."""

    if not getattr(sys, "frozen", False):
        raise UpdateError("update.error.source")
    if not is_zonetrading_installer(setup):
        raise UpdateError("update.error.installer")
    log_dir.mkdir(parents=True, exist_ok=True)
    script = Path(tempfile.gettempdir()) / f"zonetrading-update-{uuid.uuid4().hex}.cmd"
    script.write_text(
        update_script(
            setup, app_dir, os.getpid(), log_dir / "update-install.log", extra
        ),
        encoding="utf-8",
    )
    # A hidden console (not DETACHED_PROCESS) so tasklist/ping do not flash windows;
    # the script outlives this process.
    flags = 0
    for name in ("CREATE_NEW_PROCESS_GROUP", "CREATE_NO_WINDOW"):
        flags |= getattr(subprocess, name, 0)
    subprocess.Popen(
        ["cmd.exe", "/d", "/c", str(script)],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=flags,
        close_fds=True,
    )
    logger.info(
        "Update: installing %s into %s after this launcher exits", setup, app_dir
    )
