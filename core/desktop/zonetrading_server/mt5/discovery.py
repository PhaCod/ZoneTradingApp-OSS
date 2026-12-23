"""Find MetaTrader 5 installations (read-only).

Sources: registry uninstall entries (HKLM/HKCU, native and WOW6432Node),
instances configured in the app, portable folders under the app data dir,
first-level folders of Program Files, and ``%APPDATA%/MetaQuotes/Terminal/<hash>``
data folders mapped to installs through ``origin.txt``. Under Wine the same
registry views and ``drive_c`` paths apply.

A MetaTrader uninstall entry whose folder is missing or has no ``terminal64.exe``
is a *stale* entry (the uninstaller left the key behind). It is reported with
``stale=True`` and never as a normal installation; ``registry_cleanup`` can
remove exactly that key after re-verifying it.
"""

from __future__ import annotations

import os
import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from zonetrading_server.mt5.instances import TERMINAL_EXE, Mt5Instance
from zonetrading_server.mt5.processes import normalize, pids_under

UNINSTALL_KEYS = (
    r"Software\Microsoft\Windows\CurrentVersion\Uninstall",
    r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
)
DATA_HASH = re.compile(r"^[0-9A-Fa-f]{32}$")
PORTABLE_DIR = "mt5"


@dataclass
class DataFolder:
    path: Path
    origin: str | None
    size: int | None = None

    @property
    def contents(self) -> list[str]:
        return [
            name
            for name in ("MQL5", "profiles", "logs", "config")
            if (self.path / name).is_dir()
        ]


@dataclass
class Installation:
    name: str
    install_dir: Path | None
    terminal_path: Path | None = None
    uninstall_string: str | None = None
    quiet_uninstall_string: str | None = None
    registry_key: str | None = None
    sources: set[str] = field(default_factory=set)
    data_folders: list[DataFolder] = field(default_factory=list)
    configured_ids: list[str] = field(default_factory=list)
    running_pids: list[int] = field(default_factory=list)
    managed: bool = False
    size: int | None = None
    stale: bool = False

    @property
    def key(self) -> str:
        if self.install_dir is not None:
            return normalize(self.install_dir)
        if self.data_folders:
            return f"data:{normalize(self.data_folders[0].path)}"
        return f"data:{self.name}"

    @property
    def running(self) -> bool:
        return bool(self.running_pids)

    @property
    def portable_data(self) -> bool:
        return bool(self.install_dir and (self.install_dir / "MQL5").is_dir())

    @property
    def orphan(self) -> bool:
        return self.terminal_path is None and not self.stale

    @property
    def missing(self) -> bool:
        """The install folder is gone (or there never was one)."""

        return self.install_dir is None or not self.install_dir.is_dir()


def read_uninstall_entries() -> list[dict[str, Any]]:
    """Read-only scan of uninstall keys; returns values plus ``_key``."""

    try:
        import winreg
    except ImportError:
        return []
    entries = []
    for hive, hive_name in (
        (winreg.HKEY_LOCAL_MACHINE, "HKLM"),
        (winreg.HKEY_CURRENT_USER, "HKCU"),
    ):
        for path in UNINSTALL_KEYS:
            try:
                root = winreg.OpenKey(
                    hive, path, 0, winreg.KEY_READ | winreg.KEY_WOW64_64KEY
                )
            except OSError:
                continue
            with root:
                index = 0
                while True:
                    try:
                        sub = winreg.EnumKey(root, index)
                    except OSError:
                        break
                    index += 1
                    try:
                        with winreg.OpenKey(
                            root, sub, 0, winreg.KEY_READ | winreg.KEY_WOW64_64KEY
                        ) as key:
                            values = {"_key": f"{hive_name}\\{path}\\{sub}"}
                            for name in (
                                "DisplayName",
                                "InstallLocation",
                                "UninstallString",
                                "QuietUninstallString",
                                "DisplayIcon",
                                "Publisher",
                            ):
                                try:
                                    values[name] = str(
                                        winreg.QueryValueEx(key, name)[0]
                                    )
                                except OSError:
                                    pass
                            entries.append(values)
                    except OSError:
                        continue
    return entries


def _exe_dir(command: str | None) -> Path | None:
    if not command:
        return None
    text = command.strip()
    if text.startswith('"'):
        text = text[1:].split('"', 1)[0]
    else:
        match = re.match(r"(.+?\.exe)", text, re.IGNORECASE)
        text = match.group(1) if match else text
    text = text.split(",", 1)[0]
    return Path(text).parent if text else None


def resolve_entry_folder(entry: dict[str, Any]) -> tuple[Path | None, bool]:
    """Install folder of an uninstall entry and whether it has terminal64.exe.

    ``InstallLocation`` first, then the folders of ``DisplayIcon`` and
    ``UninstallString``. Used by discovery and by the stale-key re-check.
    """

    location = (entry.get("InstallLocation") or "").strip().strip('"')
    folder = Path(location) if location else None
    if folder is not None and (folder / TERMINAL_EXE).is_file():
        return folder, True
    for candidate in (
        _exe_dir(entry.get("DisplayIcon")),
        _exe_dir(entry.get("UninstallString")),
    ):
        if candidate and (candidate / TERMINAL_EXE).is_file():
            return candidate, True
    return folder, False


def is_metatrader5_name(name: str) -> bool:
    lowered = name.lower()
    return "metatrader" in lowered and "metatrader 4" not in lowered


def registry_installations(entries: Iterable[dict[str, Any]]) -> list[Installation]:
    result = []
    for entry in entries:
        name = entry.get("DisplayName") or ""
        folder, has_terminal = resolve_entry_folder(entry)
        if "metatrader 4" in name.lower():
            continue
        if not has_terminal:
            if not is_metatrader5_name(name):
                continue
            # Stale: the uninstaller (or a manual delete) removed the files
            # but left the registry key. Never listed as a normal install.
            result.append(
                Installation(
                    name=name,
                    install_dir=folder,
                    uninstall_string=entry.get("UninstallString"),
                    quiet_uninstall_string=entry.get("QuietUninstallString"),
                    registry_key=entry.get("_key"),
                    sources={"registry"},
                    stale=True,
                )
            )
            continue
        result.append(
            Installation(
                name=name or folder.name,
                install_dir=folder,
                terminal_path=folder / TERMINAL_EXE,
                uninstall_string=entry.get("UninstallString"),
                quiet_uninstall_string=entry.get("QuietUninstallString"),
                registry_key=entry.get("_key"),
                sources={"registry"},
            )
        )
    return result


def program_folders(environ: dict[str, str] | None = None) -> list[Path]:
    env = os.environ if environ is None else environ
    folders = []
    for name in ("ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"):
        value = env.get(name)
        if value and Path(value) not in folders:
            folders.append(Path(value))
    local = env.get("LOCALAPPDATA")
    if local:
        folders.append(Path(local) / "Programs")
    return folders


def terminal_data_root(environ: dict[str, str] | None = None) -> Path | None:
    env = os.environ if environ is None else environ
    appdata = env.get("APPDATA")
    return Path(appdata) / "MetaQuotes" / "Terminal" if appdata else None


def scan_folder_installs(roots: Iterable[Path]) -> list[Installation]:
    result = []
    for root in roots:
        try:
            children = list(os.scandir(root))
        except OSError:
            continue
        for child in children:
            try:
                if not child.is_dir(follow_symlinks=False):
                    continue
            except OSError:
                continue
            folder = Path(child.path)
            if (folder / TERMINAL_EXE).is_file():
                result.append(
                    Installation(
                        name=folder.name,
                        install_dir=folder,
                        terminal_path=folder / TERMINAL_EXE,
                        sources={"folder"},
                    )
                )
    return result


def read_origin(folder: Path) -> str | None:
    path = folder / "origin.txt"
    try:
        raw = path.read_bytes()
    except OSError:
        return None
    for encoding in ("utf-16", "utf-8-sig"):
        try:
            text = raw.decode(encoding).strip().strip("\x00").strip()
        except UnicodeDecodeError:
            continue
        if text:
            return text
    return None


def scan_data_folders(root: Path | None) -> list[DataFolder]:
    if root is None:
        return []
    try:
        children = list(os.scandir(root))
    except OSError:
        return []
    result = []
    for child in children:
        if not DATA_HASH.match(child.name):
            continue
        try:
            if not child.is_dir(follow_symlinks=False):
                continue
        except OSError:
            continue
        folder = Path(child.path)
        origin = read_origin(folder)
        if origin is not None:
            result.append(DataFolder(folder, origin))
    return result


def folder_size(path: Path | None) -> int | None:
    """Bytes under ``path`` without following links/junctions.

    ``None`` when the folder does not exist, so a missing path is shown as
    missing rather than as 0 B.
    """

    if path is None or not os.path.isdir(path):
        return None
    total = 0
    stack = [str(path)]
    while stack:
        current = stack.pop()
        try:
            entries = list(os.scandir(current))
        except OSError:
            continue
        for entry in entries:
            try:
                info = entry.stat(follow_symlinks=False)
                if entry.is_symlink() or getattr(info, "st_file_attributes", 0) & 0x400:
                    continue
                if entry.is_dir(follow_symlinks=False):
                    stack.append(entry.path)
                else:
                    total += info.st_size
            except OSError:
                continue
    return total


def discover(
    instances: list[Mt5Instance],
    app_data_dir: Path,
    registry_reader: Callable[[], list[dict[str, Any]]] = read_uninstall_entries,
    environ: dict[str, str] | None = None,
    process_lister: Callable[[], dict[int, str]] | None = None,
    with_sizes: bool = False,
) -> list[Installation]:
    found: dict[str, Installation] = {}

    stale: list[Installation] = []

    def merge(item: Installation) -> None:
        if item.stale:
            stale.append(item)
            return
        existing = found.get(item.key)
        if existing is None:
            found[item.key] = item
            return
        existing.sources |= item.sources
        existing.uninstall_string = existing.uninstall_string or item.uninstall_string
        existing.quiet_uninstall_string = (
            existing.quiet_uninstall_string or item.quiet_uninstall_string
        )
        existing.registry_key = existing.registry_key or item.registry_key
        if "registry" in item.sources:
            existing.name = item.name

    for item in registry_installations(registry_reader()):
        merge(item)
    for item in scan_folder_installs(program_folders(environ)):
        merge(item)
    managed_root = Path(app_data_dir) / PORTABLE_DIR
    for item in scan_folder_installs([managed_root]):
        item.sources = {"app"}
        item.managed = True
        merge(item)
    for instance in instances:
        terminal = Path(instance.terminalPath)
        if terminal.is_file():
            merge(
                Installation(
                    name=instance.name,
                    install_dir=terminal.parent,
                    terminal_path=terminal,
                    sources={"app"},
                )
            )
    for instance in instances:
        key = normalize(Path(instance.terminalPath).parent)
        if key in found:
            found[key].configured_ids.append(instance.id)
            found[key].sources.add("app")
    for item in found.values():
        if item.install_dir is not None and normalize(item.install_dir).startswith(
            normalize(managed_root) + os.sep
        ):
            item.managed = True
    for data in scan_data_folders(terminal_data_root(environ)):
        key = normalize(data.origin) if data.origin else ""
        if key in found:
            found[key].data_folders.append(data)
        else:
            orphan = Installation(
                name=f"{Path(data.origin).name if data.origin else '?'} (data only)",
                install_dir=None,
                sources={"data"},
            )
            orphan.data_folders.append(data)
            found[orphan.key] = orphan
    processes = None
    if process_lister is not None:
        processes = process_lister()
    for item in found.values():
        if item.install_dir is not None:
            item.running_pids = pids_under(item.install_dir, processes)
        if with_sizes:
            item.size = folder_size(item.install_dir)
            for data in item.data_folders:
                data.size = folder_size(data.path)
    ordered = sorted(found.values(), key=lambda item: item.name.lower())
    stale_keys = set()
    for item in stale:
        # Several views can report the same key path; list it once. A stale
        # entry for a folder that is a valid install via another source stays
        # stale: the registry key itself is still the leftover.
        if item.registry_key in stale_keys:
            continue
        stale_keys.add(item.registry_key)
        if with_sizes:
            item.size = folder_size(item.install_dir)
        ordered.append(item)
    return ordered
