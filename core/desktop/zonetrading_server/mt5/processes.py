"""Running-process lookup and graceful terminal close (ctypes; works under Wine)."""

from __future__ import annotations

import ctypes
import logging
import os
import time
from ctypes import wintypes
from pathlib import Path

logger = logging.getLogger("zonetrading_server")

PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
WM_CLOSE = 0x0010


def normalize(path: str | os.PathLike) -> str:
    return os.path.normcase(os.path.abspath(str(path)))


def process_stamp(pid: int) -> int | None:
    """Process creation time, used to reject a reused PID on Windows/Wine."""
    if os.name != "nt":
        return None
    api = ctypes.WinDLL("kernel32", use_last_error=True)
    api.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    api.OpenProcess.restype = wintypes.HANDLE
    api.CloseHandle.argtypes = [wintypes.HANDLE]
    api.GetProcessTimes.argtypes = [wintypes.HANDLE] + [
        ctypes.POINTER(wintypes.FILETIME)
    ] * 4
    api.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
    handle = api.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        return None
    try:
        exit_code = wintypes.DWORD()
        if (
            not api.GetExitCodeProcess(handle, ctypes.byref(exit_code))
            or exit_code.value != 259
        ):
            return None
        created, exited, kernel, user = (wintypes.FILETIME() for _ in range(4))
        if not api.GetProcessTimes(
            handle,
            ctypes.byref(created),
            ctypes.byref(exited),
            ctypes.byref(kernel),
            ctypes.byref(user),
        ):
            return None
        return ((created.dwHighDateTime << 32) | created.dwLowDateTime) or None
    finally:
        api.CloseHandle(handle)


def running_executables() -> dict[int, str]:
    """``{pid: executable path}`` for processes this user can query."""

    if os.name != "nt":
        return {}
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)  # type: ignore[attr-defined]
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.QueryFullProcessImageNameW.argtypes = [
        wintypes.HANDLE,
        wintypes.DWORD,
        wintypes.LPWSTR,
        ctypes.POINTER(wintypes.DWORD),
    ]
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    enum = getattr(kernel32, "K32EnumProcesses", None)
    if enum is None:
        enum = ctypes.WinDLL("psapi").EnumProcesses  # type: ignore[attr-defined]
    size = 4096
    while True:
        pids = (wintypes.DWORD * size)()
        needed = wintypes.DWORD()
        if not enum(pids, ctypes.sizeof(pids), ctypes.byref(needed)):
            return {}
        if needed.value < ctypes.sizeof(pids):
            break
        size *= 2
    result: dict[int, str] = {}
    for pid in pids[: needed.value // ctypes.sizeof(wintypes.DWORD)]:
        if not pid:
            continue
        handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not handle:
            continue
        try:
            buffer = ctypes.create_unicode_buffer(1024)
            length = wintypes.DWORD(len(buffer))
            if kernel32.QueryFullProcessImageNameW(
                handle, 0, buffer, ctypes.byref(length)
            ):
                result[int(pid)] = buffer.value
        finally:
            kernel32.CloseHandle(handle)
    return result


def pids_under(
    folder: str | os.PathLike, processes: dict[int, str] | None = None
) -> list[int]:
    """Processes whose executable lives inside ``folder``."""

    root = normalize(folder).rstrip("\\/") + os.sep
    processes = running_executables() if processes is None else processes
    return [pid for pid, exe in processes.items() if normalize(exe).startswith(root)]


def request_close(pids: list[int]) -> int:
    """Post WM_CLOSE to the top-level windows of ``pids`` (like clicking X)."""

    if os.name != "nt" or not pids:
        return 0
    user32 = ctypes.WinDLL("user32", use_last_error=True)  # type: ignore[attr-defined]
    wanted = set(pids)
    windows: list[int] = []
    callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def collect(hwnd, _param):
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value in wanted and user32.IsWindowVisible(hwnd):
            windows.append(hwnd)
        return True

    user32.EnumWindows(callback_type(collect), 0)
    for hwnd in windows:
        user32.PostMessageW(hwnd, WM_CLOSE, 0, 0)
    logger.info("Asked %d terminal window(s) to close", len(windows))
    return len(windows)


def wait_exit(folder: Path, timeout: float = 30.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not pids_under(folder):
            return True
        time.sleep(0.5)
    return not pids_under(folder)
