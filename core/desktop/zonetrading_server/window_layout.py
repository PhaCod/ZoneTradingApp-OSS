"""Tiles MetaTrader 5 windows beside the maximised app window (Windows only).

Only while the chart window is maximised the screen is split in two halves: the
shown MT5 (or MetaTrader setup) window takes the left half and the app panel the
right half. The shown window is the one that appeared or was activated last; every
other MT5 window is left where it is. A window is placed only when it becomes the
shown one or the work area changes (never every tick), so a window the user moves
afterwards stays where it was put. MT5 windows are not embedded or re-parented:
when the app window is activated the shown one is only raised above it, without
taking focus, so it stays visible beside the panel.
"""

from __future__ import annotations

import ctypes
import logging
import sys
import threading
import time
from ctypes import wintypes
from dataclasses import dataclass
from pathlib import PureWindowsPath
from typing import Callable

logger = logging.getLogger("zonetrading_server.chart")

MT5_CLASS = "MetaQuotes::MetaTrader::5.00"
TERMINAL_EXES = ("terminal64.exe", "terminal.exe")
HEARTBEAT_SECONDS = 6.0
TICK_SECONDS = 0.5


@dataclass(frozen=True)
class Rect:
    x: int
    y: int
    w: int
    h: int

    def fraction(self, area: "Rect") -> dict[str, float]:
        return {
            "x": (self.x - area.x) / area.w,
            "y": (self.y - area.y) / area.h,
            "w": self.w / area.w,
            "h": self.h / area.h,
        }


def split(area: Rect) -> tuple[Rect, Rect]:
    """The shown MT5 window's half (left) and the panel's half (right)."""

    half = area.w // 2
    return (
        Rect(area.x, area.y, half, area.h),
        Rect(area.x + half, area.y, area.w - half, area.h),
    )


def shown_window(recent: list[int], windows: list[int]) -> list[int]:
    """Recency order (last = shown) of the windows that still exist.

    ``windows`` is in z-order (topmost first): windows not seen before are new
    and the topmost of them becomes the shown one.
    """

    order = [hwnd for hwnd in recent if hwnd in windows]
    order += [hwnd for hwnd in reversed(windows) if hwnd not in order]
    return order


def is_managed_window(class_name: str, title: str, exe: str) -> bool:
    """MT5 terminals and MetaTrader setup windows."""

    if class_name == MT5_CLASS:
        return True
    name = PureWindowsPath(exe).name.lower() if exe else ""
    if name in TERMINAL_EXES:
        return False
    return "setup" in name and "metatrader" in title.lower()


class WindowArranger:
    """Polls top-level windows while the page asks for it (heartbeat)."""

    def __init__(self, chart_hwnd: Callable[[], int | None], maximized) -> None:
        self._chart_hwnd = chart_hwnd
        self._maximized = maximized
        self._lock = threading.Lock()
        self._heartbeat = 0.0
        self._recent: list[int] = []
        self._placed: tuple = ()
        self._panel: Rect | None = None
        self._area: Rect | None = None
        self._thread: threading.Thread | None = None
        self._hook_thread: threading.Thread | None = None

    # -- the page's view -----------------------------------------------------
    def state(self, enabled: bool) -> dict:
        """Called by the page every second or so; starts/stops the arranger."""

        with self._lock:
            self._heartbeat = time.monotonic() if enabled else 0.0
            managed = enabled and bool(self._maximized()) and self._area is not None
            count = len(self._recent) if managed else 0
            panel = (
                self._panel.fraction(self._area)
                if managed and self._panel is not None
                else None
            )
        if enabled and sys.platform == "win32":
            self._ensure_threads()
        return {"managed": managed, "count": count, "panel": panel}

    def _active(self) -> bool:
        return time.monotonic() - self._heartbeat < HEARTBEAT_SECONDS and bool(
            self._maximized()
        )

    # -- threads ---------------------------------------------------------------
    def _ensure_threads(self) -> None:
        if self._thread is None or not self._thread.is_alive():
            self._thread = threading.Thread(
                target=self._loop, name="window-arranger", daemon=True
            )
            self._thread.start()
        if self._hook_thread is None:
            self._hook_thread = threading.Thread(
                target=self._foreground_hook, name="window-raise", daemon=True
            )
            self._hook_thread.start()

    def _loop(self) -> None:
        while True:
            try:
                self.tick()
            except Exception:  # noqa: BLE001 - never take the chart down
                logger.exception("Window arranger tick failed")
            if time.monotonic() - self._heartbeat > HEARTBEAT_SECONDS * 4:
                with self._lock:
                    self._recent, self._placed, self._area = [], (), None
                return
            time.sleep(TICK_SECONDS)

    def tick(self) -> None:
        chart = self._chart_hwnd()
        if chart is None or not self._active():
            with self._lock:
                self._placed, self._area = (), None
            return
        area = work_area(chart)
        windows = managed_windows(chart)
        with self._lock:
            self._recent = shown_window(self._recent, windows)
            shown = self._recent[-1] if self._recent else None
            key = (shown, area)
            changed = key != self._placed
            zone, panel = split(area)
            self._panel = panel if shown is not None else None
            self._area = area
            if changed:
                self._placed = key
        if changed and shown is not None:
            place(shown, zone)
            raise_above([shown])

    def _foreground_hook(self) -> None:
        """Raise the shown window when the app is activated; an activated MT5
        window becomes the shown one (placed by the next tick)."""

        user32 = ctypes.windll.user32
        proc_type = ctypes.WINFUNCTYPE(
            None,
            wintypes.HANDLE,
            wintypes.DWORD,
            wintypes.HWND,
            wintypes.LONG,
            wintypes.LONG,
            wintypes.DWORD,
            wintypes.DWORD,
        )

        def on_foreground(_hook, _event, hwnd, *_rest) -> None:
            if not hwnd or not self._active():
                return
            hwnd = int(hwnd)
            with self._lock:
                recent = self._recent
                if hwnd in recent and recent[-1] != hwnd:
                    recent.remove(hwnd)
                    recent.append(hwnd)
                    return
                shown = recent[-1:] if hwnd == self._chart_hwnd() else []
            if shown:
                raise_above(shown)

        self._proc = proc_type(on_foreground)
        user32.SetWinEventHook.restype = wintypes.HANDLE
        hook = user32.SetWinEventHook(3, 3, 0, self._proc, 0, 0, 0)
        if not hook:
            logger.warning("Window arranger: foreground hook unavailable")
            return
        msg = wintypes.MSG()
        while user32.GetMessageW(ctypes.byref(msg), 0, 0, 0) > 0:
            user32.TranslateMessage(ctypes.byref(msg))
            user32.DispatchMessageW(ctypes.byref(msg))


# -- Win32 helpers ---------------------------------------------------------------

SWP_NOSIZE = 0x0001
SWP_NOMOVE = 0x0002
SWP_NOZORDER = 0x0004
SWP_NOACTIVATE = 0x0010
SWP_ASYNCWINDOWPOS = 0x4000
HWND_TOP = 0


class _MonitorInfo(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("rcMonitor", wintypes.RECT),
        ("rcWork", wintypes.RECT),
        ("dwFlags", wintypes.DWORD),
    ]


def work_area(hwnd: int) -> Rect:
    user32 = ctypes.windll.user32
    user32.MonitorFromWindow.restype = wintypes.HANDLE
    monitor = user32.MonitorFromWindow(wintypes.HWND(hwnd), 2)
    info = _MonitorInfo()
    info.cbSize = ctypes.sizeof(info)
    user32.GetMonitorInfoW(monitor, ctypes.byref(info))
    work = info.rcWork
    return Rect(work.left, work.top, work.right - work.left, work.bottom - work.top)


def _exe_name(pid: int) -> str:
    kernel32 = ctypes.windll.kernel32
    kernel32.OpenProcess.restype = wintypes.HANDLE
    handle = kernel32.OpenProcess(0x1000, False, pid)
    if not handle:
        return ""
    try:
        size = wintypes.DWORD(1024)
        buffer = ctypes.create_unicode_buffer(size.value)
        if kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)):
            return buffer.value
        return ""
    finally:
        kernel32.CloseHandle(handle)


def _cloaked(hwnd: int) -> bool:
    value = ctypes.c_int(0)
    try:
        ctypes.windll.dwmapi.DwmGetWindowAttribute(
            wintypes.HWND(hwnd), 14, ctypes.byref(value), ctypes.sizeof(value)
        )
    except OSError:
        return False
    return bool(value.value)


def managed_windows(chart: int) -> list[int]:
    """Visible, restored, unowned MT5/setup windows in z-order."""

    user32 = ctypes.windll.user32
    user32.GetWindow.restype = wintypes.HWND
    found: list[int] = []
    callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def visit(hwnd, _param):
        if (
            hwnd == chart
            or not user32.IsWindowVisible(hwnd)
            or user32.IsIconic(hwnd)
            or user32.GetWindow(hwnd, 4)  # GW_OWNER: dialogs follow their owner
            or _cloaked(hwnd)
        ):
            return True
        class_name = ctypes.create_unicode_buffer(256)
        user32.GetClassNameW(hwnd, class_name, 256)
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        exe = "" if class_name.value == MT5_CLASS else _exe_name(pid.value)
        title = ""
        if class_name.value != MT5_CLASS:
            buffer = ctypes.create_unicode_buffer(512)
            user32.GetWindowTextW(hwnd, buffer, 512)
            title = buffer.value
        if is_managed_window(class_name.value, title, exe):
            found.append(int(hwnd))
        return True

    user32.EnumWindows(callback_type(visit), 0)
    return found


def _frame_margins(hwnd: int) -> tuple[int, int, int, int]:
    """Invisible resize borders (DWM draws the frame inside the window rect)."""

    # DWM bounds are physical pixels; window rects are scaled for DPI-unaware
    # threads, so only compensate when both use the same (per-monitor) space.
    user32 = ctypes.windll.user32
    try:
        user32.GetThreadDpiAwarenessContext.restype = ctypes.c_void_p
        context = user32.GetThreadDpiAwarenessContext()
        user32.GetAwarenessFromDpiAwarenessContext.argtypes = [ctypes.c_void_p]
        if user32.GetAwarenessFromDpiAwarenessContext(context) != 2:
            return 0, 0, 0, 0
    except (AttributeError, OSError):
        return 0, 0, 0, 0
    outer, visible = wintypes.RECT(), wintypes.RECT()
    ctypes.windll.user32.GetWindowRect(wintypes.HWND(hwnd), ctypes.byref(outer))
    try:
        result = ctypes.windll.dwmapi.DwmGetWindowAttribute(
            wintypes.HWND(hwnd), 9, ctypes.byref(visible), ctypes.sizeof(visible)
        )
    except OSError:
        return 0, 0, 0, 0
    if result != 0:
        return 0, 0, 0, 0
    return (
        max(0, visible.left - outer.left),
        max(0, visible.top - outer.top),
        max(0, outer.right - visible.right),
        max(0, outer.bottom - visible.bottom),
    )


def place(hwnd: int, zone: Rect) -> None:
    user32 = ctypes.windll.user32
    if user32.IsZoomed(wintypes.HWND(hwnd)):
        user32.ShowWindow(wintypes.HWND(hwnd), 9)  # SW_RESTORE
    left, top, right, bottom = _frame_margins(hwnd)
    user32.SetWindowPos(
        wintypes.HWND(hwnd),
        None,
        zone.x - left,
        zone.y - top,
        zone.w + left + right,
        zone.h + top + bottom,
        SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS,
    )


def raise_above(order: list[int]) -> None:
    user32 = ctypes.windll.user32
    for hwnd in order:
        user32.SetWindowPos(
            wintypes.HWND(hwnd),
            wintypes.HWND(HWND_TOP),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS,
        )
