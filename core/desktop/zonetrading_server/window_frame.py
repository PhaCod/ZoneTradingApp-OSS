"""Native Windows frame without the title bar, for the chart app window.

The page draws its own title bar (navbar + window buttons), so the caption is
removed by subclassing the window and answering ``WM_NCCALCSIZE``: the left,
right and bottom resize borders, Aero Snap, the shadow and taskbar-aware
maximising all stay native. The page starts moves and top-edge resizes
through a private message: on the window's own thread it releases the mouse
capture (held there for WebView2) and runs ``WM_NCLBUTTONDOWN`` with the
matching hit-test code, which is what the native caption would do. Every function is a no-op off Windows or before the
window exists.
"""

from __future__ import annotations

import ctypes
import logging
import os
import sys
from ctypes import wintypes

logger = logging.getLogger("zonetrading_server.chart")

WM_NCCALCSIZE = 0x0083
WM_NCLBUTTONDOWN = 0x00A1
WM_SYSCOMMAND = 0x0112
# Private: start a caption/edge drag on the window's own (UI) thread.
WM_BEGIN_DRAG = 0x8000 + 0x5A1
SC_MINIMIZE = 0xF020
SC_MAXIMIZE = 0xF030
SC_RESTORE = 0xF120
SC_CLOSE = 0xF060
GWLP_WNDPROC = -4
SWP_FLAGS = 0x0001 | 0x0002 | 0x0004 | 0x0020  # NOSIZE|NOMOVE|NOZORDER|FRAMECHANGED
SM_CYSIZEFRAME = 33
SM_CXPADDEDBORDER = 92

HIT_TESTS = {
    "caption": 2,
    "top": 12,
    "top-left": 13,
    "top-right": 14,
}

if sys.platform == "win32":
    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    LRESULT = ctypes.c_ssize_t
    WNDPROC = ctypes.WINFUNCTYPE(
        LRESULT, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM
    )
    _user32.SetWindowLongPtrW.restype = ctypes.c_void_p
    _user32.SetWindowLongPtrW.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_void_p]
    _user32.CallWindowProcW.restype = LRESULT
    _user32.CallWindowProcW.argtypes = [
        ctypes.c_void_p,
        wintypes.HWND,
        wintypes.UINT,
        wintypes.WPARAM,
        wintypes.LPARAM,
    ]
    _user32.PostMessageW.argtypes = [
        wintypes.HWND,
        wintypes.UINT,
        wintypes.WPARAM,
        wintypes.LPARAM,
    ]
    _user32.IsZoomed.argtypes = [wintypes.HWND]
    _user32.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
    _user32.SetWindowPos.argtypes = [
        wintypes.HWND,
        wintypes.HWND,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        wintypes.UINT,
    ]


def find_process_window(title: str, pid: int | None = None) -> int | None:
    """The visible top-level window of this process with ``title``."""

    if sys.platform != "win32":
        return None
    pid = os.getpid() if pid is None else pid
    found: list[int] = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def visit(hwnd, _lparam):
        owner = wintypes.DWORD()
        _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value != pid or not _user32.IsWindowVisible(hwnd):
            return True
        buffer = ctypes.create_unicode_buffer(256)
        _user32.GetWindowTextW(hwnd, buffer, 256)
        if buffer.value == title:
            found.append(int(hwnd))
            return False
        return True

    _user32.EnumWindows(visit, 0)
    return found[0] if found else None


class CaptionlessFrame:
    """Removes the caption of ``hwnd`` and drives it on the page's behalf."""

    def __init__(self) -> None:
        self.hwnd: int | None = None
        self._previous: int | None = None
        self._proc = None  # keeps the ctypes callback alive

    def attach(self, hwnd: int) -> bool:
        if sys.platform != "win32" or self.hwnd is not None:
            return False
        self._proc = WNDPROC(self._window_proc)
        previous = _user32.SetWindowLongPtrW(
            hwnd, GWLP_WNDPROC, ctypes.cast(self._proc, ctypes.c_void_p)
        )
        if not previous:
            logger.warning("Could not subclass the chart window")
            self._proc = None
            return False
        self.hwnd = hwnd
        self._previous = previous
        _user32.SetWindowPos(hwnd, None, 0, 0, 0, 0, SWP_FLAGS)
        return True

    def _frame_height(self) -> int:
        dpi = _user32.GetDpiForWindow(self.hwnd) if self.hwnd else 96
        return _user32.GetSystemMetricsForDpi(
            SM_CYSIZEFRAME, dpi
        ) + _user32.GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi)

    def _window_proc(self, hwnd, message, wparam, lparam):
        if message == WM_NCCALCSIZE and wparam:
            rect = wintypes.RECT.from_address(lparam)
            top = rect.top
            result = _user32.CallWindowProcW(
                self._previous, hwnd, message, wparam, lparam
            )
            # Keep the native side/bottom borders, drop the caption. Maximised
            # windows overhang the monitor by the frame, so inset by it.
            rect.top = top + (self._frame_height() if _user32.IsZoomed(hwnd) else 0)
            return result
        if message == WM_BEGIN_DRAG:
            _user32.ReleaseCapture()
            return _user32.CallWindowProcW(
                self._previous, hwnd, WM_NCLBUTTONDOWN, wparam, lparam
            )
        return _user32.CallWindowProcW(self._previous, hwnd, message, wparam, lparam)

    @property
    def maximized(self) -> bool:
        return bool(self.hwnd and _user32.IsZoomed(self.hwnd))

    def _post(self, message: int, wparam: int, lparam: int = 0) -> bool:
        if self.hwnd is None:
            return False
        return bool(_user32.PostMessageW(self.hwnd, message, wparam, lparam))

    def command(self, name: str) -> bool:
        codes = {
            "minimize": SC_MINIMIZE,
            "maximize": SC_RESTORE if self.maximized else SC_MAXIMIZE,
            "close": SC_CLOSE,
        }
        code = codes.get(name)
        return code is not None and self._post(WM_SYSCOMMAND, code)

    def begin(self, region: str) -> bool:
        """Start a native move ("caption") or top-edge resize under the cursor."""

        code = HIT_TESTS.get(region)
        if code is None or self.hwnd is None:
            return False
        point = wintypes.POINT()
        _user32.GetCursorPos(ctypes.byref(point))
        packed = (point.x & 0xFFFF) | ((point.y & 0xFFFF) << 16)
        return self._post(WM_BEGIN_DRAG, code, packed)
