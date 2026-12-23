"""Main window shell: notebook of registered tabs, tray, single-instance wiring."""

from __future__ import annotations

import logging
import os
import queue
import sys
import threading
import time
import tkinter as tk
from dataclasses import dataclass, field
from pathlib import Path
from tkinter import filedialog, messagebox, ttk
from typing import Any, Callable

from zonetrading_server import APP_NAME
from zonetrading_server.environment import is_wine
from zonetrading_server.i18n import Translator
from zonetrading_server.log_setup import RecentLogBuffer
from zonetrading_server.server import ServerController, ServerStatus
from zonetrading_server.settings import Settings
from zonetrading_server.single_instance import (
    INSTANCE_PORT,
    InstanceLock,
    notify_existing,
)
from zonetrading_server.ui.centering import install_toplevel_centering

logger = logging.getLogger("zonetrading_server")


def set_window_icon(root: tk.Tk) -> None:
    """ZoneTrading logo for the window, taskbar and every Toplevel."""

    from zonetrading_server.environment import asset_path

    ico, png = asset_path("zonetrading.ico"), asset_path("zonetrading.png")
    try:
        if ico is not None and not is_wine():
            root.iconbitmap(default=str(ico))  # sharp small sizes on Windows
        if png is not None:
            images = [tk.PhotoImage(master=root, file=str(png))]
            small = asset_path("zonetrading-32.png")
            if small is not None:
                images.append(tk.PhotoImage(master=root, file=str(small)))
            root.iconphoto(True, *images)
            root._zonetrading_icons = images  # keep references alive
    except tk.TclError as error:  # pragma: no cover - odd Tk builds
        logger.info("Window icon unavailable: %s", error)


@dataclass
class UiContext:
    """What tabs may use. Later phases add their controllers here."""

    root: tk.Tk
    settings: Settings
    controller: ServerController
    log_buffer: RecentLogBuffer
    translate: Translator
    calls: "queue.Queue[Callable[[], None]]" = field(default_factory=queue.Queue)
    set_language: Callable[[str], None] = lambda _language: None
    quit_app: Callable[[], None] = lambda: None
    mt5: Any = None
    users: Any = None
    errors: Any = None
    share: Any = None
    backups: Any = None
    open_chart: Callable[[], None] = lambda: None
    request_update: Callable[[], None] = lambda: None

    def on_ui(self, callback: Callable[[], None]) -> None:
        """Thread-safe: schedule ``callback`` on the Tk thread."""

        self.calls.put(callback)

    def run_async(self, action: Callable[[], object]) -> None:
        """Run blocking work off the Tk thread; its exceptions are reported."""

        target = self.errors.guard(action) if self.errors is not None else action
        threading.Thread(target=target, daemon=True).start()

    def report_error(self, error: BaseException) -> None:
        """Log and show an unexpected error (any thread)."""

        if self.errors is not None:
            self.errors.report(error, error.__traceback__)
        else:  # pragma: no cover - only before the window exists
            logger.error("Unhandled error", exc_info=error)


class MainWindow:
    def __init__(
        self,
        settings: Settings,
        controller: ServerController,
        log_buffer: RecentLogBuffer,
        mt5_service: Any = None,
        users_service: Any = None,
        share_service: Any = None,
        backup_scheduler: Any = None,
        instance_port: int = INSTANCE_PORT,
        open_chart: bool = False,
    ) -> None:
        from zonetrading_server.chart_launcher import ChartWindowLauncher
        from zonetrading_server.settings import apply_installer_language

        # A language chosen in Setup applies to the launcher and the chart UI.
        apply_installer_language(settings)

        self._open_chart_on_start = open_chart
        # The app's own UI is the panel inside the chart window; this Tk window
        # is only the fallback when WebView2 cannot show the chart.
        self.webview_mode = sys.platform == "win32" and not is_wine()
        self.wizard_pending = False
        self.rpc = None
        self.host = None
        self.chart = ChartWindowLauncher(
            lambda: controller.url,
            settings.runtime.data_dir or settings.config_path.parent,
            instance_port,
            on_unavailable=lambda: self.context.on_ui(self._webview_unavailable),
            host_address=lambda: self.rpc.address if self.rpc else None,
            on_closed=lambda: self.context.on_ui(self._chart_closed),
            on_crashed=lambda: self.context.on_ui(self._chart_crashed),
        )
        self.root = tk.Tk()
        self.root.title(APP_NAME)
        self.root.geometry("860x600")
        self.root.minsize(640, 420)
        set_window_icon(self.root)
        install_toplevel_centering()
        self.context = UiContext(
            self.root,
            settings,
            controller,
            log_buffer,
            Translator(settings.launcher.get("language", "vi")),
            set_language=self.set_language,
            quit_app=self.quit,
            mt5=mt5_service,
            users=users_service,
            share=share_service,
            backups=backup_scheduler,
            open_chart=self.chart.open,
            request_update=self.request_update,
        )
        from zonetrading_server.ui.errors import ErrorReporter

        self.context.errors = ErrorReporter(
            self.root, lambda: self.context.translate, self.context.on_ui
        )
        self.context.errors.install()
        self.notebook: ttk.Notebook | None = None
        self.server_tab = None
        self._build()
        controller.subscribe(
            lambda status: self.context.on_ui(lambda: self._render(status))
        )
        self.root.protocol("WM_DELETE_WINDOW", self.close_window)
        self.tray = self._create_tray()
        self._start_host()
        if self.webview_mode:
            self.root.withdraw()
        self.root.after(100, self._drain_calls)

    def _start_host(self) -> None:
        from zonetrading_server.host_api import HostApi
        from zonetrading_server.host_rpc import HostRpcServer

        self.host = HostApi(self)
        self.rpc = HostRpcServer(self.host.handlers())
        try:
            self.rpc.start()
        except OSError:
            logger.exception("App panel channel unavailable; using this window")
            self.rpc = None
            self.webview_mode = False

    @property
    def panel_available(self) -> bool:
        return self.webview_mode and self.rpc is not None and self.chart.available

    def _webview_unavailable(self) -> None:
        """The chart opened in the browser: fall back to this window."""

        self.webview_mode = False
        self.show()
        if self.wizard_pending:
            self.wizard_pending = False
            self._show_wizard()
        self._explain_webview2()

    def _chart_crashed(self) -> None:
        """The app window closed unexpectedly: reopen it, or use this window."""

        from zonetrading_server.native_dialog import ask_yes_no

        t = self.context.translate
        if ask_yes_no(t("chart.crashed.title"), t("chart.crashed.body")):
            self.context.open_chart()
            return
        self._show_classic()

    def _chart_closed(self) -> None:
        if not self.panel_available:
            return
        if self.tray.available and self.context.settings.launcher.get(
            "closeToTray", True
        ):
            settings = self.context.settings
            if not settings.launcher.get("trayNoticeShown"):
                settings.update(trayNoticeShown=True)
                t = self.context.translate
                self.tray.notify(t("tray.note.body"), t("tray.note.title"))
        else:
            self.quit()

    def _build(self) -> None:
        from zonetrading_server.ui.tabs import TABS

        if self.notebook is not None:
            self.notebook.destroy()
        self.notebook = ttk.Notebook(self.root)
        self.notebook.pack(fill="both", expand=True)
        for spec in TABS:
            frame = spec.factory(self.notebook, self.context)
            self.notebook.add(frame, text=self.context.translate(spec.title_key))
            if spec.key == "server":
                self.server_tab = frame

    def _create_tray(self):
        from zonetrading_server.ui.tray import Tray

        t = self.context.translate
        return Tray(
            APP_NAME,
            {
                "show": t("tray.show"),
                "open_chart": t("button.open_chart"),
                "open_chart_action": lambda: self.context.on_ui(
                    self.context.open_chart
                ),
                "quit": t("tray.quit"),
            },
            on_show=lambda: self.context.on_ui(self.show),
            on_quit=lambda: self.context.on_ui(self.quit),
        )

    def _render(self, status: ServerStatus) -> None:
        if self.server_tab is not None:
            self.server_tab.render(status)

    def _drain_calls(self) -> None:
        while True:
            try:
                callback = self.context.calls.get_nowait()
            except queue.Empty:
                break
            try:
                callback()
            except Exception as error:  # noqa: BLE001 - shown, never silent
                self.context.report_error(error)
        self.root.after(100, self._drain_calls)

    def _prompt_passwords(self, instance_ids: list[str]) -> None:
        if self.panel_available:
            for instance_id in instance_ids:
                if instance_id not in self.host.pending_passwords:
                    self.host.pending_passwords.append(instance_id)
            self.show()
            return
        from zonetrading_server.ui.tabs.mt5_dialogs import ask_password

        for instance_id in instance_ids:
            handle = self.context.mt5.manager.get(instance_id)
            if handle is None:
                continue
            password = ask_password(self.root, self.context.translate, handle.instance)
            if password:
                self.context.mt5.start(instance_id, password)

    def _wizard_needed(self) -> bool:
        from zonetrading_server.app_settings import wizard_needed

        users = self.context.users
        try:
            count = len(users.users()) if users is not None else 1
        except Exception:  # noqa: BLE001 - never block start-up on the wizard
            logger.exception("Could not count users for the first-run wizard")
            count = 1
        return wizard_needed(self.context.settings.launcher, count)

    def _show_wizard(self) -> None:
        from zonetrading_server.ui.wizard import FirstRunWizard

        def done(result: str) -> None:
            if result == "restart":
                from zonetrading_server.app_settings import restart_app

                restart_app()
                self.quit()
                return
            self.context.run_async(self.context.controller.start)
            if result == "finished" and self.context.settings.launcher.get(
                "openBrowserOnStart"
            ):
                self._open_chart_when_running()

        FirstRunWizard(self.root, self.context, done)

    def _open_chart_when_running(self) -> None:
        opened = threading.Event()

        def open_when_running(status: ServerStatus) -> None:
            if status.state.value == "running" and not opened.is_set():
                opened.set()
                self.context.on_ui(self.context.open_chart)

        self.context.controller.subscribe(open_when_running)

    def set_language(self, language: str) -> None:
        self.context.settings.update(language=language)
        self.context.translate = Translator(language)
        self._build()
        self._render(self.context.controller.status)

    def show(self) -> None:
        if self.panel_available:
            self.host.request_panel()
            self.context.open_chart()
            return
        self._show_classic()

    def _show_classic(self) -> None:
        """This Tk window (the fallback UI)."""

        self.root.deiconify()
        self.root.lift()
        self.root.attributes("-topmost", True)
        self.root.after(200, lambda: self.root.attributes("-topmost", False))
        self.root.focus_force()

    def close_window(self) -> None:
        # Under Wine the tray may be invisible, so minimise instead of hiding.
        if self.tray.available and self.context.settings.launcher.get(
            "closeToTray", True
        ):
            self._tray_notice_once()
            if is_wine():
                self.root.iconify()
            else:
                self.root.withdraw()
        else:
            self.quit()

    def _tray_notice_once(self) -> None:
        """First close to tray: explain that the app keeps running (once)."""

        settings = self.context.settings
        if settings.launcher.get("trayNoticeShown"):
            return
        settings.update(trayNoticeShown=True)
        t = self.context.translate
        self.tray.notify(t("tray.note.body"), t("tray.note.title"))
        messagebox.showinfo(t("tray.note.title"), t("tray.note.body"), parent=self.root)

    def _explain_webview2(self) -> None:
        """The chart opened in the browser: offer the WebView2 Runtime download."""

        from zonetrading_server.chart_window import WEBVIEW2_DOWNLOAD_URL
        from zonetrading_server.desktop_actions import open_url

        from zonetrading_server.native_dialog import ask_yes_no

        t = self.context.translate
        if ask_yes_no(t("chart.webview2.title"), t("chart.webview2.body")):
            open_url(WEBVIEW2_DOWNLOAD_URL)

    def request_update(self) -> None:
        """Pick a newer Setup, then quit so it installs here and reopens (Share kept)."""

        from zonetrading_server.environment import is_frozen
        from zonetrading_server.updater import is_zonetrading_installer

        if self.panel_available:
            self.show()  # the panel picks the Setup file itself
            return
        t = self.context.translate
        self.show()
        if not is_frozen():
            messagebox.showerror(
                t("update.title"), t("update.error.source"), parent=self.root
            )
            return
        chosen = filedialog.askopenfilename(
            parent=self.root,
            title=t("update.pick"),
            filetypes=[(t("update.filetype"), "*.exe")],
        )
        if not chosen:
            return
        setup = Path(chosen)
        if not is_zonetrading_installer(setup):
            messagebox.showerror(
                t("update.title"), t("update.error.installer"), parent=self.root
            )
            return
        share = self.context.share
        sharing = bool(share is not None and getattr(share.tunnel, "exposing", False))
        message = t("update.confirm") + (
            "\n\n" + t("update.confirm.share") if sharing else ""
        )
        if not messagebox.askokcancel(t("update.title"), message, parent=self.root):
            return
        self.apply_update(setup)

    def apply_update(self, setup: Path) -> None:
        """Start the confirmed Setup, then quit so it can install over this copy."""

        from zonetrading_server.updater import UpdateError, launch_update

        t = self.context.translate
        data_dir = (
            self.context.settings.runtime.data_dir
            or Path(self.context.settings.config_path).parent
        )
        try:
            launch_update(
                setup,
                Path(sys.executable).parent,
                Path(data_dir) / "logs",
                ["--open-chart"] if self.chart.running else [],
            )
        except UpdateError as error:
            if self.panel_available:
                logger.error("Update could not start: %s", error)
                self.tray.notify(t(str(error)), t("update.title"))
                return
            messagebox.showerror(t("update.title"), t(str(error)), parent=self.root)
            return
        except OSError as error:
            self.context.report_error(error)
            return
        logger.info("Update: quitting (pid %s) so the installer can run", os.getpid())
        self.quit(keep_tunnel=True)

    def quit(self, keep_tunnel: bool = False) -> None:
        logger.info("Quitting (keep_tunnel=%s)", keep_tunnel, stack_info=True)
        self.root.withdraw()
        self.chart.close()
        if self.rpc is not None:
            self.rpc.stop()
        if self.context.share is not None:
            self.context.share.shutdown(keep=keep_tunnel)
        if self.context.backups is not None:
            self.context.backups.stop()
        self.context.controller.stop()
        self.tray.stop()
        self.root.destroy()

    def run(self) -> None:
        if self._wizard_needed() and self.panel_available:
            # The panel hosts the wizard, so the page (and its server) must run.
            self.wizard_pending = True
            self.context.run_async(self.context.controller.start)
        elif self._wizard_needed():
            self.root.after(200, self._show_wizard)
        else:
            self.context.run_async(self.context.controller.start)
        if self.context.backups is not None:
            self.context.backups.start()
        if self.context.mt5 is not None:
            # The one-time old-link bridge must not silently open another set
            # of MT5 connections before the user disconnects the old launcher.
            borrowed = self.context.share is not None and getattr(
                self.context.share.tunnel, "borrowed", False
            )
            pending = (
                []
                if borrowed
                else self.context.mt5.manager.start_autostart(interactive=True)
            )
            if pending:
                self.root.after(500, lambda: self._prompt_passwords(pending))
        share = self.context.share
        if share is not None and share.auto_start:
            shared = threading.Event()

            def share_when_running(status: ServerStatus) -> None:
                if status.state.value == "running" and not shared.is_set():
                    shared.set()
                    self.context.run_async(share.enable)

            self.context.controller.subscribe(share_when_running)
        if (
            self.panel_available
            or self._open_chart_on_start
            or self.context.settings.launcher.get("openBrowserOnStart")
        ):
            # The chart window is the app itself, so it always opens.
            self._open_chart_when_running()
        self.root.mainloop()


def run_gui(
    settings: Settings,
    restarted: bool,
    controller: ServerController,
    log_buffer: RecentLogBuffer,
    mt5_service: Any = None,
    users_service: Any = None,
    share_service: Any = None,
    backup_scheduler: Any = None,
    instance_port: int | None = None,
    open_chart: bool = False,
) -> int:
    window_ref: list[MainWindow] = []
    port = instance_port if instance_port is not None else INSTANCE_PORT

    def on_window(action: Callable[["MainWindow"], None]) -> Callable[[], None]:
        return lambda: window_ref and window_ref[0].context.on_ui(
            lambda: action(window_ref[0])
        )

    lock = InstanceLock(
        on_show=on_window(lambda window: window.show()),
        port=port,
        commands={
            "UPDATE": on_window(lambda window: window.request_update()),
            # Sent by a newer Setup before it installs over this copy.
            "QUIT": on_window(lambda window: window.quit(keep_tunnel=True)),
        },
    )
    acquired = lock.acquire()
    deadline = time.monotonic() + (15 if restarted else 0)
    while not acquired and time.monotonic() < deadline:
        time.sleep(0.3)  # the previous copy is still shutting down
        acquired = lock.acquire()
    if not acquired:
        if notify_existing(**({"port": instance_port} if instance_port else {})):
            logger.info("Another instance is running; asked it to show its window")
            return 0
        logger.warning("Instance port busy without a ZoneTrading reply; continuing")
    try:
        window = MainWindow(
            settings,
            controller,
            log_buffer,
            mt5_service,
            users_service,
            share_service,
            backup_scheduler,
            instance_port=port,
            open_chart=open_chart,
        )
        window_ref.append(window)
        window.run()
    finally:
        lock.release()
    return 0
