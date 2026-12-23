"""The chart as an app window (WebView2 via pywebview), in its own process.

Tk and WebView2 each need the main thread, so the launcher starts this module as
``ZoneTradingServer.exe --chart-window ...``. The page reaches the launcher through
``window.pywebview.api``: Settings and Update are commands sent to the launcher's
single-instance port; the user guide PDF opens locally. Exit code 3 means WebView2
is unavailable and the launcher falls back to the browser: either the WebView2
Runtime is not installed (pywebview would silently fall back to the legacy IE
engine, which cannot run the app and leaves a blank window), or the page never
finished loading (for example WebView2 failed to initialise without a GPU).
"""

from __future__ import annotations

import argparse
import ctypes
import logging
import os
import sys
import threading
from pathlib import Path

from zonetrading_server import APP_NAME, __version__, host_rpc
from zonetrading_server.chart_offline import (
    is_local_url,
    offline_page,
    server_reachable,
)
from zonetrading_server.single_instance import INSTANCE_PORT, notify_existing
from zonetrading_server.window_frame import CaptionlessFrame, find_process_window
from zonetrading_server.window_layout import WindowArranger

CHART_FLAG = "--chart-window"
SOFTWARE_FLAG = "--software"
EXIT_UNAVAILABLE = 3  # use the browser
EXIT_SOFTWARE_RETRY = 4  # the page stalled with GPU acceleration on
EXIT_RUNTIME_MISSING = 5  # install the WebView2 Runtime, then retry
# Generous: a cold WebView2 start on a slow machine plus the first page load.
LOAD_TIMEOUT_SECONDS = 45
SERVER_POLL_SECONDS = 1.5
WEBVIEW2_DOWNLOAD_URL = "https://go.microsoft.com/fwlink/p/?LinkId=2124703"
# EdgeUpdate client IDs of the WebView2 Runtime (stable, beta, dev, canary).
_WEBVIEW2_CLIENTS = (
    "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
    "{2CD8A007-E189-409D-A2C8-9AF4EF3C72AA}",
    "{0D50BFEC-CD6A-4F9A-964C-C7416E3ACB10}",
    "{65C35B14-6C1D-4122-AC46-7148CC9D6497}",
)

logger = logging.getLogger("zonetrading_server.chart")


class ChartApi:
    """Exposed to the page; only public methods are callable from JavaScript."""

    def __init__(
        self,
        control_port: int,
        guide: Path | None,
        frame: CaptionlessFrame | None = None,
    ) -> None:
        self._control_port = control_port
        self._guide = guide
        self._frame = frame or CaptionlessFrame()
        self._host = host_rpc.address_from_environment()
        self._arranger = WindowArranger(
            lambda: self._frame.hwnd, lambda: self._frame.maximized
        )
        self._window = None  # set once pywebview created it (file dialogs)

    def settings(self) -> bool:
        return notify_existing(self._control_port, command="SHOW")

    def update(self) -> bool:
        return notify_existing(self._control_port, command="UPDATE")

    def guide(self) -> bool:
        if self._guide is None or not self._guide.is_file():
            return False
        os.startfile(str(self._guide))  # noqa: S606 - the bundled user guide
        return True

    def version(self) -> str:
        return __version__

    # Window controls for the page's own title bar.
    def window_command(self, name: str) -> bool:
        return self._frame.command(str(name))

    def window_begin(self, region: str) -> bool:
        return self._frame.begin(str(region))

    def window_state(self) -> dict:
        return {
            "framed": self._frame.hwnd is not None,
            "maximized": self._frame.maximized,
        }

    # The app panel: launcher operations, file pickers and MT5 window zones.
    def desktop(self, method: str, params: dict | None = None) -> dict:
        if self._host is None:
            return {"ok": False, "error": "host.error.unavailable"}
        timeout = 120.0 if str(method) == "host_session" else host_rpc.DEFAULT_TIMEOUT
        return host_rpc.call(
            self._host,
            str(method),
            params if isinstance(params, dict) else {},
            timeout=timeout,
        )

    def pick_path(self, kind: str, options: dict | None = None) -> str | None:
        """Native open/save/folder dialog; the chosen path or None."""

        import webview

        if self._window is None:
            return None
        options = options if isinstance(options, dict) else {}
        dialog = {
            "open": webview.FileDialog.OPEN,
            "save": webview.FileDialog.SAVE,
            "folder": webview.FileDialog.FOLDER,
        }.get(str(kind))
        if dialog is None:
            return None
        types = options.get("types")
        chosen = self._window.create_file_dialog(
            dialog,
            directory=str(options.get("directory") or ""),
            save_filename=str(options.get("name") or ""),
            file_types=(
                tuple(str(item) for item in types) if isinstance(types, list) else ()
            ),
        )
        if not chosen:
            return None
        return str(chosen if isinstance(chosen, str) else chosen[0])

    def window_layout(self, enabled: bool) -> dict:
        return self._arranger.state(bool(enabled))

    # -- not exposed: the server watch -----------------------------------------
    def _server_url(self, fallback: str) -> str:
        """The server's current address (the port can change in Settings)."""

        if self._host is not None:
            reply = host_rpc.call(self._host, "snapshot", timeout=3)
            url = (reply.get("result") or {}).get("server", {}).get("url")
            if reply.get("ok") and is_local_url(url):
                return url.rstrip("/") + "/chart"
        return fallback

    def _strings(self) -> dict:
        if self._host is None:
            return {}
        reply = host_rpc.call(self._host, "i18n", timeout=3)
        if not reply.get("ok"):
            return {}
        return (reply.get("result") or {}).get("strings") or {}


def watch_server(window, api: ChartApi, url: str, offline: bool, closed) -> None:
    """Show the built-in page while the server is down; return when it is back."""

    window.events.shown.wait(LOAD_TIMEOUT_SECONDS)
    while not closed.is_set():
        try:
            target = api._server_url(url)
            up = server_reachable(target)
            if not up and not offline:
                logger.warning("Server unreachable; showing the offline page")
                window.load_html(offline_page(api._strings()))
                offline = True
            elif up and offline:
                logger.info("Server reachable again; reopening the app")
                window.load_url(target)
                offline = False
        except Exception:  # noqa: BLE001 - never take the window down
            logger.exception("Server watch failed")
        closed.wait(SERVER_POLL_SECONDS)


def webview2_available() -> bool:
    """True when a WebView2 Runtime is registered and its files are present.

    Windows Sandbox inherits the host's registration without the runtime files, so
    the registry alone is not proof of an installation.
    """

    if sys.platform != "win32":
        return False
    import winreg

    locations = (
        (winreg.HKEY_CURRENT_USER, r"SOFTWARE\Microsoft\EdgeUpdate\Clients"),
        (
            winreg.HKEY_LOCAL_MACHINE,
            r"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients",
        ),
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\EdgeUpdate\Clients"),
    )
    for root, base in locations:
        for client in _WEBVIEW2_CLIENTS:
            try:
                with winreg.OpenKey(root, rf"{base}\{client}") as key:
                    version, _ = winreg.QueryValueEx(key, "pv")
                    try:
                        location, _ = winreg.QueryValueEx(key, "location")
                    except OSError:
                        location = ""
            except OSError:
                continue
            if runtime_files_present(str(location), str(version)):
                return True
    return False


def runtime_files_present(location: str, version: str) -> bool:
    """True when ``msedgewebview2.exe`` of ``version`` exists on disk."""

    if version in ("", "0.0.0.0"):
        return False
    if location:
        folders = [location]
    else:
        folders = [
            os.path.join(
                os.environ.get(name, ""), "Microsoft", "EdgeWebView", "Application"
            )
            for name in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA")
            if os.environ.get(name)
        ]
    return any(
        os.path.isfile(os.path.join(folder, version, "msedgewebview2.exe"))
        for folder in folders
    )


# Display adapters without real acceleration (VMs, VPS, Windows Sandbox, RDP).
_SOFTWARE_ADAPTERS = (
    "basic display",
    "basic render",
    "remote display",
    "remote desktop",
    "hyper-v video",
    "standard vga",
    "indirect display",
)


class _DisplayDevice(ctypes.Structure):
    _fields_ = [
        ("cb", ctypes.c_ulong),
        ("DeviceName", ctypes.c_wchar * 32),
        ("DeviceString", ctypes.c_wchar * 128),
        ("StateFlags", ctypes.c_ulong),
        ("DeviceID", ctypes.c_wchar * 128),
        ("DeviceKey", ctypes.c_wchar * 128),
    ]


def display_adapters() -> list[str]:
    if sys.platform != "win32":
        return []
    names: list[str] = []
    index = 0
    while True:
        device = _DisplayDevice()
        device.cb = ctypes.sizeof(device)
        if not ctypes.windll.user32.EnumDisplayDevicesW(
            None, index, ctypes.byref(device), 0
        ):
            break
        if device.StateFlags & 0x1:  # DISPLAY_DEVICE_ATTACHED_TO_DESKTOP
            names.append(device.DeviceString)
        index += 1
    return names


def needs_software_rendering() -> bool:
    """WebView2 shows a black window on these unless GPU acceleration is off."""

    if sys.platform != "win32":
        return False
    if os.environ.get("USERNAME", "").upper() == "WDAGUTILITYACCOUNT":
        return True  # Windows Sandbox
    if ctypes.windll.user32.GetSystemMetrics(0x1000):  # SM_REMOTESESSION
        return True
    adapters = [name.lower() for name in display_adapters()]
    return not adapters or all(
        any(marker in name for marker in _SOFTWARE_ADAPTERS) for name in adapters
    )


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="ZoneTradingServer chart")
    parser.add_argument(CHART_FLAG, action="store_true")
    parser.add_argument("--url", required=True)
    parser.add_argument("--storage", required=True)
    parser.add_argument("--control-port", type=int, default=INSTANCE_PORT)
    parser.add_argument("--guide")
    parser.add_argument("--icon")
    parser.add_argument("--log")
    parser.add_argument(SOFTWARE_FLAG, action="store_true")
    return parser.parse_args(argv)


def run_chart_window(argv: list[str]) -> int:
    args = parse_args(argv)
    if args.log:
        Path(args.log).parent.mkdir(parents=True, exist_ok=True)
        logging.basicConfig(
            filename=args.log,
            level=logging.INFO,
            format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        )
    if not args.url.startswith(("http://127.0.0.1:", "http://localhost:")):
        logger.error("Refusing a non-local chart URL")
        return 2
    try:
        import webview
    except Exception:  # noqa: BLE001 - missing runtime: fall back to the browser
        logger.exception("pywebview is unavailable")
        return EXIT_UNAVAILABLE
    if not webview2_available():
        logger.warning("WebView2 Runtime is not installed")
        return EXIT_RUNTIME_MISSING
    software = args.software or needs_software_rendering()
    if software:
        flags = os.environ.get("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "")
        os.environ["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = (
            f"{flags} --disable-gpu --disable-gpu-compositing".strip()
        )
        logger.info("Rendering the chart without GPU acceleration")
    webview.settings["ALLOW_DOWNLOADS"] = True
    webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True
    frame = CaptionlessFrame()
    api = ChartApi(args.control_port, Path(args.guide) if args.guide else None, frame)
    reachable = server_reachable(args.url)
    window = api._window = webview.create_window(
        APP_NAME,
        url=args.url if reachable else None,
        html=None if reachable else offline_page(api._strings()),
        js_api=api,
        width=1440,
        height=900,
        min_size=(900, 600),
        maximized=True,
        background_color="#0f1115",
        text_select=True,
        zoomable=True,
    )

    def remove_caption() -> None:
        hwnd = find_process_window(APP_NAME)
        if hwnd is None or not frame.attach(hwnd):
            logger.warning("Chart window keeps its native title bar")

    window.events.shown += remove_caption
    stalled = threading.Event()
    closed = threading.Event()
    window.events.closed += closed.set

    def watch_first_load() -> None:
        if window.events.loaded.wait(LOAD_TIMEOUT_SECONDS) or closed.is_set():
            return
        logger.error("The chart page did not load in WebView2; using the browser")
        stalled.set()
        window.destroy()

    threading.Thread(target=watch_first_load, daemon=True).start()
    threading.Thread(
        target=watch_server,
        args=(window, api, args.url, not reachable, closed),
        daemon=True,
    ).start()
    try:
        webview.start(
            gui="edgechromium",
            private_mode=False,
            storage_path=args.storage,
            icon=args.icon,
        )
    except Exception:  # noqa: BLE001 - WebView2 runtime missing or broken
        logger.exception("WebView2 could not start")
        return EXIT_UNAVAILABLE
    if stalled.is_set():
        return EXIT_UNAVAILABLE if software else EXIT_SOFTWARE_RETRY
    return 0
