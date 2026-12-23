"""Remove MT5 installations safely: registered uninstaller, folder delete, data delete.

Safety rules (all enforced here, not in the UI):

- A path is deleted only if it is an install folder containing a regular
  ``terminal64.exe`` or a MetaQuotes data folder (``<APPDATA>/MetaQuotes/
  Terminal/<32 hex>`` with ``origin.txt``).
- The path must be absolute, contain no ``..``, resolve to itself (no symlink or
  junction anywhere on it), lie strictly inside an allowlisted parent folder,
  and be neither a drive root, a forbidden folder (home, Program Files roots,
  Windows, APPDATA, the app data dir, ...) nor an ancestor of one.
- Deletion never follows links/junctions inside the tree; links are unlinked.
- Terminals running from the folder block the action; app workers stop first.
- Paths are re-validated immediately before deletion and every action is logged.
"""

from __future__ import annotations

import ctypes
import logging
import os
import shlex
import stat
import subprocess
import time
import zipfile
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from pathlib import Path

from zonetrading_server.mt5.discovery import (
    DATA_HASH,
    PORTABLE_DIR,
    Installation,
    folder_size,
    program_folders,
    terminal_data_root,
)
from zonetrading_server.mt5.instances import TERMINAL_EXE
from zonetrading_server.mt5.processes import normalize, pids_under

logger = logging.getLogger("zonetrading_server")
REPARSE_POINT = 0x400
UNINSTALL_TIMEOUT = 30 * 60


class UnsafePath(Exception):
    def __init__(self, reason: str, path: Path | str) -> None:
        super().__init__(f"{reason}: {path}")
        self.reason = reason
        self.path = str(path)


class TerminalRunning(Exception):
    def __init__(self, pids: list[int]) -> None:
        super().__init__(f"Terminal running (pids {pids})")
        self.pids = pids


@dataclass
class SafetyContext:
    allowed_parents: list[str]
    forbidden: set[str]
    data_root: str | None


def _norm(path: Path | str) -> str:
    return normalize(path).rstrip("\\/") or normalize(path)


def safety_context(
    app_data_dir: Path,
    installations: Iterable[Installation] = (),
    environ: dict[str, str] | None = None,
) -> SafetyContext:
    env = os.environ if environ is None else environ
    data_root = terminal_data_root(env)
    parents = [*program_folders(env), Path(app_data_dir) / PORTABLE_DIR]
    for item in installations:
        # Custom install locations come from the registry or the user's config.
        if item.install_dir is not None and ({"registry", "app"} & item.sources):
            parents.append(item.install_dir.parent)
    if data_root is not None:
        parents.append(data_root)
    forbidden = set()
    for name in (
        "USERPROFILE",
        "HOMEDRIVE",
        "SystemRoot",
        "windir",
        "APPDATA",
        "LOCALAPPDATA",
        "ProgramData",
        "PUBLIC",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramW6432",
        "CommonProgramFiles",
    ):
        value = env.get(name)
        if value:
            forbidden.add(_norm(value))
    home = env.get("USERPROFILE")
    if home:
        for child in ("Desktop", "Documents", "Downloads", "AppData"):
            forbidden.add(_norm(Path(home) / child))
    forbidden.add(_norm(Path.home()))
    for path in (app_data_dir, Path(app_data_dir) / PORTABLE_DIR):
        forbidden.add(_norm(path))
    if data_root is not None:
        forbidden.add(_norm(data_root))
        forbidden.add(_norm(data_root.parent))
    return SafetyContext(
        allowed_parents=sorted({_norm(path) for path in parents}),
        forbidden=forbidden,
        data_root=_norm(data_root) if data_root is not None else None,
    )


def _is_link(path: str) -> bool:
    try:
        info = os.lstat(path)
    except OSError:
        return False
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0) & REPARSE_POINT
    )


def validate_target(path: Path | str, kind: str, context: SafetyContext) -> Path:
    """Return the verified path or raise :class:`UnsafePath`."""

    raw = str(path)
    candidate = Path(raw)
    if not candidate.is_absolute():
        raise UnsafePath("not_absolute", raw)
    if ".." in candidate.parts:
        raise UnsafePath("parent_reference", raw)
    absolute = os.path.abspath(raw)
    if not os.path.isdir(absolute):
        raise UnsafePath("not_a_folder", raw)
    # Every component must be a real directory: realpath resolves links and
    # junctions, so any difference means the path escapes through a link.
    if _norm(os.path.realpath(absolute)) != _norm(absolute):
        raise UnsafePath("link_in_path", raw)
    current = Path(absolute)
    for part in [current, *current.parents]:
        if _is_link(str(part)):
            raise UnsafePath("link_in_path", raw)
    target = _norm(absolute)
    anchor = _norm(Path(absolute).anchor or absolute)
    if target == anchor or len(Path(absolute).parts) < 2:
        raise UnsafePath("drive_root", raw)
    if target in context.forbidden:
        raise UnsafePath("protected_folder", raw)
    for protected in context.forbidden:
        if protected.startswith(target + os.sep):
            raise UnsafePath("contains_protected_folder", raw)
    if not any(
        target.startswith(parent + os.sep) for parent in context.allowed_parents
    ):
        raise UnsafePath("outside_allowed_locations", raw)
    if kind == "install":
        exe = Path(absolute) / TERMINAL_EXE
        if not exe.is_file() or _is_link(str(exe)):
            raise UnsafePath("no_terminal", raw)
    elif kind == "data":
        if (
            context.data_root is None
            or _norm(Path(absolute).parent) != context.data_root
        ):
            raise UnsafePath("not_data_folder", raw)
        if not DATA_HASH.match(Path(absolute).name):
            raise UnsafePath("not_data_folder", raw)
        if not (Path(absolute) / "origin.txt").is_file():
            raise UnsafePath("no_origin", raw)
    else:
        raise UnsafePath("unknown_kind", raw)
    return Path(absolute)


def safe_rmtree(path: Path) -> None:
    """Delete ``path`` without following links/junctions inside it."""

    for entry in list(os.scandir(path)):
        full = entry.path
        if _is_link(full):
            # Remove the link itself, never its target.
            try:
                os.rmdir(full) if entry.is_dir() else os.unlink(full)
            except OSError:
                os.unlink(full)
            continue
        if entry.is_dir(follow_symlinks=False):
            safe_rmtree(Path(full))
            continue
        try:
            os.unlink(full)
        except PermissionError:
            os.chmod(full, stat.S_IWRITE)
            os.unlink(full)
    try:
        os.rmdir(path)
    except PermissionError:
        os.chmod(path, stat.S_IWRITE)
        os.rmdir(path)


@dataclass
class PlannedPath:
    path: Path
    kind: str
    size: int


@dataclass
class DeletePlan:
    installation: Installation
    paths: list[PlannedPath] = field(default_factory=list)
    backup_sources: list[Path] = field(default_factory=list)
    backup_target: Path | None = None

    @property
    def total_size(self) -> int:
        return sum(item.size for item in self.paths)


def build_plan(
    installation: Installation,
    context: SafetyContext,
    *,
    delete_folder: bool,
    delete_data: bool,
    backup_mql5: bool,
    backup_dir: Path,
) -> DeletePlan:
    plan = DeletePlan(installation)
    if delete_folder:
        if installation.install_dir is None:
            raise UnsafePath("no_install_folder", installation.name)
        folder = validate_target(installation.install_dir, "install", context)
        plan.paths.append(PlannedPath(folder, "install", folder_size(folder) or 0))
        if backup_mql5 and (folder / "MQL5").is_dir():
            plan.backup_sources.append(folder / "MQL5")
    if delete_data:
        for data in installation.data_folders:
            folder = validate_target(data.path, "data", context)
            plan.paths.append(PlannedPath(folder, "data", folder_size(folder) or 0))
            if backup_mql5 and (folder / "MQL5").is_dir():
                plan.backup_sources.append(folder / "MQL5")
    if plan.backup_sources:
        stamp = time.strftime("%Y%m%d-%H%M%S")
        safe = "".join(c if c.isalnum() else "-" for c in installation.name)[:40]
        plan.backup_target = Path(backup_dir) / f"mql5-{safe}-{stamp}.zip"
    return plan


def backup_folders(sources: list[Path], target: Path) -> Path:
    target.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
        for index, source in enumerate(sources):
            prefix = f"{index}-{source.parent.name}/MQL5"
            for root, dirs, files in os.walk(source, followlinks=False):
                dirs[:] = [
                    name for name in dirs if not _is_link(os.path.join(root, name))
                ]
                for name in files:
                    full = os.path.join(root, name)
                    if _is_link(full):
                        continue
                    relative = os.path.relpath(full, source)
                    archive.write(full, f"{prefix}/{relative}")
    logger.info("MT5 backup written: %s", target)
    return target


def execute_plan(
    plan: DeletePlan,
    context: SafetyContext,
    *,
    confirmed: bool,
    stop_workers: Callable[[list[str]], None] = lambda _ids: None,
    process_lister: Callable[[], dict[int, str]] | None = None,
) -> list[Path]:
    """Stop workers, refuse if running, back up, re-validate and delete."""

    if not confirmed:
        raise PermissionError("Deletion was not confirmed")
    stop_workers(list(plan.installation.configured_ids))
    processes = process_lister() if process_lister is not None else None
    running = []
    for item in plan.paths:
        running += pids_under(item.path, processes)
    if running:
        raise TerminalRunning(running)
    if plan.backup_target is not None:
        backup_folders(plan.backup_sources, plan.backup_target)
    removed = []
    for item in plan.paths:
        verified = validate_target(item.path, item.kind, context)
        logger.info(
            "MT5 delete: removing %s folder %s (%d bytes)",
            item.kind,
            verified,
            item.size,
        )
        safe_rmtree(verified)
        removed.append(verified)
    return removed


def split_command(command: str) -> list[str]:
    if os.name == "nt":
        argc = ctypes.c_int()
        shell32 = ctypes.WinDLL("shell32")  # type: ignore[attr-defined]
        shell32.CommandLineToArgvW.restype = ctypes.POINTER(ctypes.c_wchar_p)
        kernel32 = ctypes.WinDLL("kernel32")  # type: ignore[attr-defined]
        argv = shell32.CommandLineToArgvW(command, ctypes.byref(argc))
        try:
            return [argv[index] for index in range(argc.value)]
        finally:
            kernel32.LocalFree(argv)
    return shlex.split(command)


def uninstall_command(installation: Installation, silent: bool) -> list[str]:
    if silent and installation.quiet_uninstall_string:
        args = split_command(installation.quiet_uninstall_string)
    elif installation.uninstall_string:
        args = split_command(installation.uninstall_string)
        if silent and "/S" not in args:
            args.append("/S")
    else:
        raise UnsafePath("no_uninstaller", installation.name)
    if not args or not Path(args[0]).is_file():
        raise UnsafePath("uninstaller_missing", args[0] if args else installation.name)
    return args


def run_uninstaller(
    installation: Installation,
    *,
    silent: bool,
    confirmed: bool,
    stop_workers: Callable[[list[str]], None] = lambda _ids: None,
    process_lister: Callable[[], dict[int, str]] | None = None,
    runner: Callable[..., subprocess.CompletedProcess] = subprocess.run,
) -> int:
    """Run the registered uninstaller and wait (same Wine prefix under Wine)."""

    if not confirmed:
        raise PermissionError("Uninstall was not confirmed")
    if installation.stale:
        raise UnsafePath("stale_entry", installation.registry_key or installation.name)
    if installation.install_dir is None or "registry" not in installation.sources:
        raise UnsafePath("not_registered", installation.name)
    args = uninstall_command(installation, silent)
    stop_workers(list(installation.configured_ids))
    processes = process_lister() if process_lister is not None else None
    running = pids_under(installation.install_dir, processes)
    if running:
        raise TerminalRunning(running)
    logger.info(
        "MT5 uninstall: running registered uninstaller for %s", installation.name
    )
    result = runner(args, timeout=UNINSTALL_TIMEOUT, check=False)
    logger.info(
        "MT5 uninstall: %s exited with %s", installation.name, result.returncode
    )
    return int(result.returncode)
