"""Local terminal visibility, matched by owned PID or exact account/server.

The app keeps the terminal alive. No account switch, IPC restart or trading call
is needed to hide/show its windows. The monitor catches windows created during
MT5 initialization and reconnect, and remembers the user's explicit Show choice.
"""

from __future__ import annotations

import ctypes
import logging
import os
import threading
import weakref
from contextlib import contextmanager
from ctypes import wintypes
from pathlib import Path

from zonetrading_server.mt5 import processes
from zonetrading_server.mt5 import window_identity

logger = logging.getLogger("zonetrading_server")
SW_HIDE = 0
SW_RESTORE = 9
GW_OWNER = 4
_controllers = weakref.WeakSet()
_setup_lock = threading.RLock()
_setup_depth = 0
# Setup/login flows for an existing terminal path: only that path's controller
# stops hiding. A new installation (no known path) touches no controller, so
# terminals the user already hid stay hidden and never take the focus.
_setup_paths: dict[str, int] = {}


def _key(path: str | Path) -> str:
    try:
        return processes.normalize(Path(path).resolve())
    except OSError:
        return processes.normalize(Path(path))


def setup_active(path: str | Path | None = None) -> bool:
    """Any setup in progress (no path), or a setup/login flow for ``path``."""

    with _setup_lock:
        if path is None:
            return _setup_depth > 0 or any(_setup_paths.values())
        return _setup_paths.get(_key(path), 0) > 0


def _controllers_for(path: str | Path) -> list["TerminalWindows"]:
    wanted = _key(path)
    with _setup_lock:
        controllers = list(_controllers)
    return [c for c in controllers if _key(c.path) == wanted]


def allow_interactive_terminal(path: str | Path | None = None) -> None:
    """An explicit open/login action shows that one terminal (never all).

    ``path`` is required: without it nothing is shown, so a generic flow such as
    installing a new MT5 can never restore other instances' hidden windows.
    """

    if path is None:
        return
    for controller in _controllers_for(path):
        try:
            controller.show()
        except Exception as error:
            # Keep auto-hide disabled even when Windows cannot restore a window.
            logger.info(
                "MT5 setup window restore unavailable: %s", type(error).__name__
            )


@contextmanager
def interactive_setup(path: str | Path | None = None):
    """Mark a setup/login flow; suspends hiding only for ``path`` (if given).

    Without a path (a new installation) existing controllers keep their state.
    """

    global _setup_depth
    key = _key(path) if path is not None else None
    with _setup_lock:
        _setup_depth += 1
        if key is not None:
            _setup_paths[key] = _setup_paths.get(key, 0) + 1
    try:
        if path is not None:
            allow_interactive_terminal(path)
        yield
    finally:
        with _setup_lock:
            _setup_depth -= 1
            if key is not None:
                _setup_paths[key] -= 1
                if _setup_paths[key] <= 0:
                    _setup_paths.pop(key, None)


class TerminalWindowError(RuntimeError):
    def __init__(self, key: str) -> None:
        super().__init__(key)
        self.key = key


def _user32():
    api = ctypes.WinDLL("user32", use_last_error=True)
    api.GetWindowThreadProcessId.argtypes = [
        wintypes.HWND,
        ctypes.POINTER(wintypes.DWORD),
    ]
    api.IsWindowVisible.argtypes = [wintypes.HWND]
    api.IsWindowVisible.restype = wintypes.BOOL
    api.GetWindow.argtypes = [wintypes.HWND, wintypes.UINT]
    api.GetWindow.restype = wintypes.HWND
    api.ShowWindowAsync.argtypes = [wintypes.HWND, ctypes.c_int]
    api.ShowWindowAsync.restype = wintypes.BOOL
    api.SetForegroundWindow.argtypes = [wintypes.HWND]
    api.SetForegroundWindow.restype = wintypes.BOOL
    return api


def exact_pids(path: str | Path) -> set[int]:
    wanted = processes.normalize(Path(path).resolve())
    return {
        pid
        for pid, executable in processes.running_executables().items()
        if processes.normalize(Path(executable).resolve()) == wanted
    }


def terminal_windows(path: str | Path) -> list[tuple[int, int, bool, bool]]:
    """(HWND, PID, visible, owned) including windows hidden by this app."""

    if os.name != "nt":
        return []
    try:
        return window_identity.select_windows(path)
    except window_identity.WindowIdentityError as error:
        raise TerminalWindowError(str(error)) from error


class TerminalWindows:
    def __init__(self, path: str, start_hidden: bool = False) -> None:
        self.path = path
        self.login, self.server = None, ""
        self._attachment = None
        self.hidden = start_hidden
        self._portable = False
        self._hidden_windows: set[tuple[int, int]] = set()
        self._lock = threading.RLock()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._pids: set[int] = set()
        self._bound = False
        self._seen_windows: set[tuple[int, int]] = set()
        with _setup_lock:
            _controllers.add(self)
            if setup_active(path):
                self.hidden = False

    def identify(self, login, server="") -> None:
        with self._lock:
            if (self.login, self.server) != (login, server or ""):
                self._attachment = None
            self.login, self.server = login, server or ""

    def attach(self, terminal_path=None) -> None:
        with self._lock:
            if (
                self._attachment is not None
                and processes.process_stamp(self._attachment.pid)
                == self._attachment.stamp
            ):
                return
            self._attachment = window_identity.attach_existing(
                self.path, self.login, self.server, terminal_path
            )

    def matching_windows(self):
        if self.login or window_identity.launched_pid(self.path) is not None:
            try:
                return window_identity.select_windows(
                    self.path, self.login, self.server, attachment=self._attachment
                )
            except window_identity.WindowIdentityError as error:
                raise TerminalWindowError(str(error)) from error
        rows = terminal_windows(self.path)
        if self._bound and self._pids:
            rows = [row for row in rows if row[1] in self._pids]
        mains = [(hwnd, pid) for hwnd, pid, _, owned in rows if not owned]
        if len({pid for _, pid in mains}) > 1:
            raise TerminalWindowError("mt5.window.ambiguous")
        return rows

    def current_pids(self):
        if self.login or window_identity.launched_pid(self.path) is not None:
            return {pid for _, pid, _, _ in self.matching_windows()}
        return exact_pids(self.path)

    def reset_for_start(self, hidden: bool) -> None:
        with self._lock:
            self.hidden = hidden and not setup_active(self.path)
            self._pids.clear()
            self._bound = False
            self._seen_windows.clear()

    def _apply(self, show: bool, explicit: bool = False) -> int:
        """Show or hide the terminal's windows.

        Automatic hiding waits while the terminal shows a dialog (an MT5 login
        prompt the app does not track). An explicit Hide from the user also
        hides such windows, for example an indicator's Alert popup, unless an
        install/login flow of this app runs for this terminal.
        """
        if os.name != "nt":
            raise TerminalWindowError("mt5.window.unsupported")
        windows = self.matching_windows()
        if not show:
            self._pids.intersection_update(self.current_pids())
        dialog_pids = {pid for _, pid, visible, owned in windows if visible and owned}
        self._hidden_windows.intersection_update(
            (hwnd, pid) for hwnd, pid, _, _ in windows
        )
        api = _user32()
        count = 0
        foreground = None
        for hwnd, pid, visible, owned in windows:
            if not show and (
                pid not in self._pids
                or (pid in dialog_pids and not explicit)
                or setup_active(self.path)
            ):
                continue
            # Recheck the window's PID and executable immediately before use.
            current = wintypes.DWORD()
            api.GetWindowThreadProcessId(hwnd, ctypes.byref(current))
            if current.value != pid or pid not in self.current_pids():
                continue
            key = (hwnd, pid)
            if show:
                # Do not expose internal helper windows or unrelated hidden dialogs.
                if key not in self._hidden_windows and (owned or not visible):
                    # An initially hidden main window can be restored by its caption.
                    if owned or not self._has_caption(api, hwnd):
                        continue
                if not api.ShowWindowAsync(hwnd, SW_RESTORE):
                    raise TerminalWindowError("mt5.window.unavailable")
                self._hidden_windows.discard(key)
                if not owned:
                    foreground = hwnd
            elif visible and (explicit or not owned) and key not in self._seen_windows:
                if not api.ShowWindowAsync(hwnd, SW_HIDE):
                    raise TerminalWindowError("mt5.window.unavailable")
                self._hidden_windows.add(key)
                self._seen_windows.add(key)
            else:
                continue
            count += 1
        if foreground is not None:
            api.SetForegroundWindow(foreground)
        return count

    @staticmethod
    def _has_caption(api, hwnd) -> bool:
        api.GetWindowTextLengthW.argtypes = [wintypes.HWND]
        api.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
        api.GetWindowLongW.restype = wintypes.LONG
        caption_style = 0x00C00000
        return (
            api.GetWindowTextLengthW(hwnd) > 0
            and api.GetWindowLongW(hwnd, -16) & caption_style == caption_style
        )

    def hide(self) -> int:
        with self._lock:
            if setup_active(self.path):
                raise TerminalWindowError("mt5.window.setup_active")
            self._pids = self.current_pids()
            if not self._pids:
                raise TerminalWindowError("mt5.window.not_found")
            self.hidden = True
            self._bound = True
            self._seen_windows.clear()
            count = self._apply(False, explicit=True)
            if count == 0:
                mains = [row for row in self.matching_windows() if not row[3]]
                if not mains:
                    raise TerminalWindowError("mt5.window.not_found")
                if any(visible for _, _, visible, _ in mains):
                    raise TerminalWindowError("mt5.window.unavailable")
            self._start_monitor()
            return count

    def show(self) -> int:
        with self._lock:
            self.hidden = False
            return self._apply(True)

    def start(self, portable: bool) -> None:
        """Arm only after the worker confirms a connected, authenticated account."""
        self._portable = portable
        if os.name != "nt":
            return
        with self._lock:
            if not self.hidden or setup_active(self.path):
                return
            if not self._bound:
                self._pids = self.current_pids()
                if not self._pids:
                    return
                self._bound = True
            self._apply(False)
            self._start_monitor()

    def _start_monitor(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(
            target=self._monitor, name="mt5-window-visibility", daemon=True
        )
        self._thread.start()

    def _monitor(self) -> None:
        while not self._stop.is_set():
            try:
                with self._lock:
                    if self.hidden:
                        self._apply(False)
            except Exception as error:
                logger.warning(
                    "MT5 window control unavailable: %s", type(error).__name__
                )
                return
            self._stop.wait(0.25)

    def stop(self) -> None:
        self._stop.set()
        thread = self._thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(2)
        # A terminal can outlive its worker. Never leave it inaccessible on app exit.
        with self._lock:
            if self._hidden_windows:
                try:
                    self._apply(True)
                except Exception:
                    logger.warning("Could not restore MT5 windows on shutdown")
