"""The launcher without a window: the part the admin app carries and talks to.

The admin app (another program, written in Rust) starts ``ZoneTradingServer.exe
--service`` with the address of the launcher channel in the environment. Everything the
window used to do goes through that channel (``host_rpc``), so either side can be
rewritten without the other. When the admin app ends, so does this process.
"""

from __future__ import annotations

import logging
import os
import sys
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from zonetrading_server.host_rpc import (
    ENV_NAME,
    HostRpcServer,
    address_from_environment,
)
from zonetrading_server.i18n import Translator

logger = logging.getLogger("zonetrading_server")

PARENT_ENV = "ZONETRADING_ADMIN_PID"
DEFAULT_PORT = 3020
MEMBER_PORT = 3040
EXIT_RESTART = 23  # the admin app starts the service again
EXIT_NO_CHANNEL = 24  # the port was taken meanwhile; tried again with another one


def member_mode() -> bool:
    """A user's own PC (``member``) instead of a host."""

    return os.environ.get("ZONETRADING_MEMBER") == "1"


def prepare_data(data_dir: str | None) -> None:
    """A new admin host gets a port of its own, beside a launcher that uses 3000."""

    from BE import runtime_config
    from zonetrading_server.server import port_available, suggest_free_port

    if not data_dir:
        raise SystemExit("--service needs --data-dir")
    path = Path(data_dir) / "config.json"
    if path.is_file():
        return
    member = member_mode()
    port = MEMBER_PORT if member else DEFAULT_PORT
    if not port_available("127.0.0.1", port):
        port = suggest_free_port("127.0.0.1", port) or port
    values = {"host": "127.0.0.1", "port": port, "launcher": {"firstRun": "done"}}
    if member:
        # Nobody signs in here; only this program itself asks this Core.
        values |= {"registration": "disabled", "guestAccess": False}
    runtime_config.write_config_file(path, values)


@dataclass
class ServiceContext:
    """What :class:`HostApi` uses, without a UI thread."""

    settings: Any
    controller: Any
    log_buffer: Any
    translate: Translator
    mt5: Any = None
    users: Any = None
    share: Any = None
    backups: Any = None
    ended: threading.Event = field(default_factory=threading.Event)

    def on_ui(self, callback: Callable[[], None]) -> None:
        callback()

    def run_async(self, action: Callable[[], object]) -> None:
        def run() -> None:
            try:
                action()
            except Exception as error:  # noqa: BLE001 - logged, never silent
                self.report_error(error)

        threading.Thread(target=run, daemon=True).start()

    def report_error(self, error: BaseException) -> None:
        logger.error("Service action failed", exc_info=error)

    def set_language(self, language: str) -> None:
        self.translate = Translator(language)

    def quit_app(self) -> None:
        self.ended.set()


class ServiceWindow:
    """Stands where the launcher's window stood."""

    def __init__(self, context: ServiceContext) -> None:
        self.context = context
        self.wizard_pending = False
        self.restart = False

    def restart_service(self) -> None:
        self.restart = True
        self.context.quit_app()

    def apply_update(self, _setup: Any) -> None:
        logger.warning("The admin app updates itself; request ignored")


def end_with(pid: int, ended: threading.Event) -> None:
    """Sets ``ended`` once that process is gone, however it ended."""

    if sys.platform != "win32":  # pragma: no cover - the admin app is for Windows
        return
    import ctypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.restype = ctypes.c_void_p
    kernel.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
    handle = kernel.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE

    def wait() -> None:
        if handle:
            kernel.WaitForSingleObject(handle, 0xFFFFFFFF)
        logger.info("The admin app has ended; stopping")
        ended.set()

    threading.Thread(target=wait, name="admin-watch", daemon=True).start()


def _share_when_running(context: ServiceContext, domain: Any) -> None:
    started = threading.Event()

    def on_status(status: Any) -> None:
        if status.state.value != "running" or started.is_set():
            return
        started.set()
        if domain.auto_start:
            context.run_async(domain.start)
        elif context.share.auto_start:
            context.run_async(context.share.enable)

    context.controller.subscribe(on_status)


def run_service(
    settings: Any,
    controller: Any,
    log_buffer: Any,
    mt5_service: Any,
    users_service: Any,
    share_service: Any,
    backup_scheduler: Any,
) -> int:
    from zonetrading_server.admin_api import AdminApi
    from zonetrading_server.public_address import PublicAddress

    address = address_from_environment()
    # The channel's token is for this process only, not for what it starts.
    os.environ.pop(ENV_NAME, None)
    if address is None:
        logger.error("--service needs the launcher channel in %s", ENV_NAME)
        return 2
    context = ServiceContext(
        settings,
        controller,
        log_buffer,
        Translator(settings.launcher.get("language", "vi")),
        mt5=mt5_service,
        users=users_service,
        share=share_service,
        backups=backup_scheduler,
    )
    window = ServiceWindow(context)
    domain = PublicAddress(settings, controller, share_service)
    member = None
    if member_mode():
        from zonetrading_server.member import SERVER_ENV, Member

        folder = settings.runtime.data_dir or settings.config_path.parent
        server = os.environ.pop(SERVER_ENV, "")
        member = Member(folder, controller, mt5_service, server)
    api = AdminApi(window, domain, member)
    rpc = HostRpcServer(api.handlers(), port=address[0], token=address[1])
    try:
        rpc.start()
    except OSError:
        logger.warning("The channel's port is taken")
        return EXIT_NO_CHANNEL
    parent = os.environ.pop(PARENT_ENV, "")
    if parent.isdigit():
        end_with(int(parent), context.ended)
    if member is None:
        _share_when_running(context, domain)
        backup_scheduler.start()
    else:
        member.start()
    context.run_async(controller.start)
    api.pending_passwords.extend(
        mt5_service.manager.start_autostart(interactive=True) or []
    )
    try:
        context.ended.wait()
    except KeyboardInterrupt:
        pass
    rpc.stop()
    if member is not None:
        member.shutdown()
    domain.shutdown()
    controller.stop()
    return EXIT_RESTART if window.restart else 0
