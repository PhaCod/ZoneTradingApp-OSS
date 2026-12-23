"""Create an independent portable terminal or run a first-install wizard.

Never run unattended setup over an existing MT5: current bootstrappers have
ignored the requested destination on real hosts. Copy program files instead.
"""

from __future__ import annotations

import logging
import http.client
import os
import re
import shutil
import socket
import ssl
import subprocess
import tempfile
import threading
import time
import urllib.request
from collections.abc import Callable, Iterable
from pathlib import Path
from urllib.parse import urlsplit
from urllib.error import HTTPError, URLError

from zonetrading_server.mt5 import discovery, processes
from zonetrading_server.mt5.discovery import PORTABLE_DIR, scan_folder_installs
from zonetrading_server.mt5.instances import TERMINAL_EXE
from zonetrading_server.mt5.processes import normalize
from BE.chart_assistant_transport import ProviderHTTPSHandler

logger = logging.getLogger("zonetrading_server")

OFFICIAL_INSTALLER_URL = (
    "https://download.terminal.free/cdn/web/metaquotes.ltd/mt5/mt5setup.exe"
)
LEGACY_INSTALLER_URL = (
    "https://download.mql5.com/cdn/web/metaquotes.software.corp/mt5/mt5setup.exe"
)
OFFICIAL_INSTALLER_URLS = (OFFICIAL_INSTALLER_URL, LEGACY_INSTALLER_URL)
DOWNLOAD_DIR = "downloads"
MAX_INSTALLER_BYTES = 512 * 1024 * 1024
INSTALL_TIMEOUT = 60 * 60
DOWNLOAD_TIMEOUT = 20
DOWNLOAD_DEADLINE = 180


class InstallerError(Exception):
    def __init__(
        self, key: str, detail: str = "", *, status: int | None = None
    ) -> None:
        super().__init__(f"{key}: {detail}" if detail else key)
        self.key = key
        self.status = status


def slug(name: str) -> str:
    value = re.sub(r"[^A-Za-z0-9._-]+", "-", name).strip("-.")
    return value[:40] or "mt5"


def default_target(app_data_dir: Path, name: str) -> Path:
    base = Path(app_data_dir) / PORTABLE_DIR / slug(name)
    candidate, index = base, 2
    while candidate.exists():
        candidate = base.with_name(f"{base.name}-{index}")
        index += 1
    return candidate


def validate_url(url: str) -> str:
    parts = urlsplit(url.strip())
    if parts.scheme != "https" or not parts.hostname:
        raise InstallerError("mt5.install.error.url")
    return url.strip()


class _HTTPSRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        validate_url(newurl)  # Never downgrade a verified HTTPS download to HTTP.
        return super().redirect_request(request, fp, code, msg, headers, newurl)


def download_error(error: Exception) -> InstallerError:
    """Expose a useful category without echoing proxy credentials or raw URLs."""
    if isinstance(error, InstallerError):
        return error
    if isinstance(error, HTTPError):
        return InstallerError(
            (
                "mt5.install.error.proxy"
                if error.code == 407
                else "mt5.install.error.http"
            ),
            status=error.code,
        )
    reason = error.reason if isinstance(error, URLError) else error
    if (
        isinstance(reason, (TimeoutError, socket.timeout))
        or getattr(reason, "winerror", None) == 10060
    ):
        key = "timeout"
    elif (
        isinstance(reason, socket.gaierror)
        or getattr(reason, "winerror", None) == 11001
    ):
        key = "dns"
    elif isinstance(reason, ssl.SSLError) or "CERTIFICATE_VERIFY_FAILED" in str(reason):
        key = "tls"
    elif "proxy" in str(reason).lower() or "407" in str(reason):
        key = "proxy"
    elif isinstance(reason, http.client.IncompleteRead):
        key = "truncated"
    else:
        key = "network"
    return InstallerError(f"mt5.install.error.{key}")


def download(
    url: str,
    app_data_dir: Path,
    progress: Callable[[int, int | None], None] = lambda _done, _total: None,
    cancel: threading.Event | None = None,
    opener: Callable[..., object] | None = None,
) -> Path:
    """Verified HTTPS, official CDN fallback, atomic complete-file publication.

    User-supplied broker URLs never switch to a different broker/installer.
    Existing downloaded files survive cancellation and failed replacements.
    """

    url = validate_url(url)
    if cancel is not None and cancel.is_set():
        raise InstallerError("mt5.install.error.cancelled")
    urls = OFFICIAL_INSTALLER_URLS if url == OFFICIAL_INSTALLER_URL else (url,)
    # Reuse Core's bounded IPv4-first connector without changing process-wide
    # networking. HTTPSConnection still verifies the original hostname/SNI.
    open_url = (
        opener
        or urllib.request.build_opener(ProviderHTTPSHandler(), _HTTPSRedirect()).open
    )
    for index, candidate in enumerate(urls):
        try:
            return _download_one(candidate, app_data_dir, progress, cancel, open_url)
        except InstallerError as error:
            logger.warning(
                "MT5 installer download failed host=%s code=%s status=%s",
                urlsplit(candidate).hostname,
                error.key,
                error.status,
            )
            recoverable = error.key.rsplit(".", 1)[-1] in {
                "timeout",
                "dns",
                "tls",
                "proxy",
                "http",
                "network",
                "truncated",
                "empty",
                "format",
            }
            if not recoverable or index == len(urls) - 1:
                raise
            if cancel is not None and cancel.is_set():
                raise InstallerError("mt5.install.error.cancelled") from None
            logger.info(
                "Trying alternate official MT5 download host=%s",
                urlsplit(urls[index + 1]).hostname,
            )
    raise AssertionError("No installer URL configured")


def _download_one(url, app_data_dir, progress, cancel, opener) -> Path:
    name = Path(urlsplit(url).path).name or "mt5setup.exe"
    name = f"{slug(name[:-4] if name.lower().endswith('.exe') else name)}.exe"
    folder = Path(app_data_dir) / DOWNLOAD_DIR
    try:
        folder.mkdir(parents=True, exist_ok=True)
    except OSError as error:
        raise InstallerError("mt5.install.error.write") from error
    target = folder / name
    partial = None
    request = urllib.request.Request(url, headers={"User-Agent": "ZoneTradingServer"})
    logger.info("Downloading MT5 installer from %s", urlsplit(url).hostname)
    deadline = time.monotonic() + DOWNLOAD_DEADLINE
    try:
        with opener(request, timeout=DOWNLOAD_TIMEOUT) as response:
            total_header = response.headers.get("Content-Length")
            total = (
                int(total_header) if total_header and total_header.isdigit() else None
            )
            if total is not None and total > MAX_INSTALLER_BYTES:
                raise InstallerError("mt5.install.error.size")
            try:
                output = tempfile.NamedTemporaryFile(
                    dir=folder, prefix="mt5-", suffix=".part", delete=False
                )
            except OSError as error:
                raise InstallerError("mt5.install.error.write") from error
            partial = Path(output.name)
            done, signature = 0, b""
            with output:
                while True:
                    if cancel is not None and cancel.is_set():
                        raise InstallerError("mt5.install.error.cancelled")
                    if time.monotonic() > deadline:
                        raise InstallerError("mt5.install.error.timeout")
                    chunk = response.read(256 * 1024)
                    if not chunk:
                        break
                    signature = (signature + chunk)[:2]
                    done += len(chunk)
                    if done > MAX_INSTALLER_BYTES:
                        raise InstallerError("mt5.install.error.size")
                    if len(signature) == 2 and signature != b"MZ":
                        raise InstallerError("mt5.install.error.format")
                    try:
                        output.write(chunk)
                    except OSError as error:
                        raise InstallerError("mt5.install.error.write") from error
                    progress(done, total)
            if done == 0:
                raise InstallerError("mt5.install.error.empty")
            if signature != b"MZ":
                raise InstallerError("mt5.install.error.format")
            if total is not None and done != total:
                raise InstallerError("mt5.install.error.truncated")
            if cancel is not None and cancel.is_set():
                raise InstallerError("mt5.install.error.cancelled")
            try:
                os.replace(partial, target)
            except OSError as error:
                raise InstallerError("mt5.install.error.write") from error
            return target
    except InstallerError:
        raise
    except (URLError, OSError, http.client.HTTPException) as error:
        raise download_error(error) from error
    finally:
        if partial is not None:
            partial.unlink(missing_ok=True)


def terminal_candidates(roots: Iterable[Path]) -> list[Path]:
    """Read-only executable discovery, independent of window visibility."""
    roots = list(roots)
    candidates = [root / TERMINAL_EXE for root in roots]
    candidates.extend(
        item.terminal_path
        for item in scan_folder_installs(roots)
        if item.terminal_path is not None
    )
    candidates.extend(
        item.terminal_path
        for item in discovery.registry_installations(discovery.read_uninstall_entries())
        if item.terminal_path is not None and not item.stale
    )
    candidates.extend(
        Path(data.origin) / TERMINAL_EXE
        for data in discovery.scan_data_folders(discovery.terminal_data_root())
        if data.origin
    )
    candidates.extend(
        Path(exe)
        for exe in processes.running_executables().values()
        if Path(exe).name.lower() == TERMINAL_EXE
    )
    found = {}
    for path in candidates:
        if path.is_file():
            found.setdefault(normalize(path.resolve()), path)
    return list(found.values())


def known_terminals(roots: Iterable[Path]) -> set[str]:
    return {normalize(path.resolve()) for path in terminal_candidates(roots)}


def validate_install_target(target: Path) -> Path:
    target = Path(target)
    if (
        not target.is_absolute()
        or target.parent == target
        or any(char in str(target) for char in ('"', "\r", "\n", "\0"))
    ):
        raise InstallerError("mt5.install.error.target")
    if target.exists() and (not target.is_dir() or any(target.iterdir())):
        raise InstallerError("mt5.install.error.target_not_empty")
    if any(
        parent.is_symlink() or getattr(parent, "is_junction", lambda: False)()
        for parent in (target, *target.parents)
    ):
        raise InstallerError("mt5.install.error.target")
    return target


PORTABLE_PROGRAM_FILES = (
    TERMINAL_EXE,
    "metaeditor64.exe",
    "metatester64.exe",
    "terminal.ico",
)


def portable_source(roots: Iterable[Path]) -> Path | None:
    """Only read installed program files; never start/update an existing terminal."""
    for terminal in terminal_candidates(roots):
        try:
            if not terminal.is_symlink():
                with terminal.open("rb") as stream:
                    if stream.read(2) == b"MZ":
                        return terminal
        except OSError:
            continue  # One stale/inaccessible installation must not block others.
    return None


def create_portable(
    source: Path, target: Path, cancel: threading.Event | None = None
) -> Path:
    """Copy a small allow-list of program files, never accounts/EA/settings.

    Publish terminal64.exe last so a partial copy cannot be offered for use.
    Copies create independent files (no hard links or shared write state).
    """
    target = validate_install_target(target)
    source = Path(source)
    if source.name.lower() != TERMINAL_EXE or source.is_symlink():
        raise InstallerError("mt5.install.error.file")
    with source.open("rb") as stream:
        if stream.read(2) != b"MZ":
            raise InstallerError("mt5.install.error.format")
    logger.info("MT5 portable copy source=%r target=%r", str(source), str(target))
    target.mkdir(parents=True, exist_ok=True)
    created: list[Path] = []
    try:
        for name in (*PORTABLE_PROGRAM_FILES[1:], TERMINAL_EXE):
            if cancel is not None and cancel.is_set():
                raise InstallerError("mt5.install.error.cancelled")
            original = source.parent / name
            if name != TERMINAL_EXE and (
                not original.is_file() or original.is_symlink()
            ):
                continue
            destination = target / (
                original.name + ".part" if name == TERMINAL_EXE else original.name
            )
            # Exclusive create avoids overwriting files introduced after preflight.
            with original.open("rb") as reader, destination.open("xb") as writer:
                created.append(destination)
                shutil.copyfileobj(reader, writer, 1024 * 1024)
        if cancel is not None and cancel.is_set():
            raise InstallerError("mt5.install.error.cancelled")
        destination.rename(target / TERMINAL_EXE)
    except Exception:
        for file in reversed(created):
            file.unlink(missing_ok=True)
        raise
    logger.info("MT5 portable created target=%r", str(target))
    return target / TERMINAL_EXE


def windows_installer_command(installer: Path, target: Path) -> str:
    r"""Preserve the vendor's raw command syntax, with quotes AFTER /path:.

    Windows argv serialization produces /path:C:\... or "/path:C:\... ...".
    Custom installer parsers need not treat that like /path:"C:\... ...".
    shell=False sends this string directly to CreateProcess.
    """
    validate_install_target(target)
    # Never use /auto: some current bootstrappers ignore /path and reinstall
    # the default terminal. Keep the destination visible before user approval.
    return subprocess.list2cmdline([str(installer)]) + f' /path:"{target}"'


def run_installer(
    installer: Path,
    runner: Callable[..., subprocess.CompletedProcess] = subprocess.run,
    *,
    target: Path | None = None,
) -> int:
    """Run with the documented explicit destination, or legacy interactive mode."""

    installer = Path(installer).absolute()
    if not installer.is_file() or installer.suffix.lower() != ".exe":
        raise InstallerError("mt5.install.error.file")
    from zonetrading_server.mt5.terminal_windows import interactive_setup

    args: str | list[str] = [str(installer)]
    working_dir = installer.parent
    if target is not None:
        target = validate_install_target(target)
        args = (
            windows_installer_command(installer, target)
            if os.name == "nt"
            else [str(installer), f"/path:{target}"]
        )
        target.mkdir(parents=True, exist_ok=True)
        working_dir = target
    logger.info(
        "MT5 installer launch executable=%r target=%r cwd=%r command=%r",
        str(installer),
        str(target) if target else None,
        str(working_dir),
        args,
    )
    with interactive_setup():
        result = runner(
            args,
            timeout=INSTALL_TIMEOUT,
            check=False,
            shell=False,
            cwd=str(working_dir),
        )
    logger.info(
        "MT5 installer exited code=%s target=%r terminal_present=%s",
        result.returncode,
        str(target) if target else None,
        bool(target and (target / TERMINAL_EXE).is_file()),
    )
    return int(result.returncode)


def detect_new_terminals(
    before: set[str], roots: Iterable[Path], target: Path | None
) -> list[Path]:
    """Terminals that appeared after installation; the target folder first."""

    roots = list(roots)
    if target is not None:
        roots = [target.parent, *roots]
    found: list[Path] = []
    if (
        target is not None
        and (target / TERMINAL_EXE).is_file()
        and normalize((target / TERMINAL_EXE).resolve()) not in before
    ):
        found.append(target / TERMINAL_EXE)
    for path in terminal_candidates(roots):
        if normalize(path.resolve()) in before:
            continue
        if all(normalize(path) != normalize(existing) for existing in found):
            found.append(path)
    return found


def start_terminal(
    terminal_path: Path,
    portable: bool,
    popen: Callable[..., subprocess.Popen] = subprocess.Popen,
    *,
    hidden: bool = False,
):
    terminal_path = Path(terminal_path)
    if terminal_path.name.lower() != TERMINAL_EXE or not terminal_path.is_file():
        raise InstallerError("mt5.error.path")
    if not hidden:
        from zonetrading_server.mt5.terminal_windows import allow_interactive_terminal

        allow_interactive_terminal(terminal_path)
    args = [str(terminal_path)] + (["/portable"] if portable else [])
    logger.info(
        "Starting MT5 terminal %s%s", terminal_path, " /portable" if portable else ""
    )
    options = {}
    if hidden and os.name == "nt":
        startup = subprocess.STARTUPINFO()
        startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        startup.wShowWindow = 0  # SW_HIDE; this does not stop the terminal process.
        options["startupinfo"] = startup
    process = popen(args, cwd=str(terminal_path.parent), **options)
    from zonetrading_server.mt5.window_identity import remember_launch

    remember_launch(terminal_path, process)
    return process
