"""Remove a stale MetaTrader uninstall key (one exact key, re-verified).

A key is deleted only when, immediately before the delete:

- it is ``HKLM`` or ``HKCU`` + one of the standard Uninstall paths
  (native or WOW6432Node) + exactly one sub-key name;
- its ``DisplayName`` names MetaTrader (not MetaTrader 4);
- neither ``InstallLocation`` nor the ``DisplayIcon``/``UninstallString``
  folders contain ``terminal64.exe``.

HKCU keys and HKLM keys for an elevated process (or under Wine, which has no
UAC) are deleted directly. Otherwise the same executable is started elevated
(``ShellExecuteEx`` verb ``runas``) with ``--clean-registry-key <key>``; that
helper repeats every check itself. Sub-keys are never deleted recursively.
"""

from __future__ import annotations

import json
import logging
import os
import subprocess
import sys
import tempfile
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from zonetrading_server.mt5.discovery import (
    UNINSTALL_KEYS,
    is_metatrader5_name,
    resolve_entry_folder,
)

logger = logging.getLogger("zonetrading_server")

HELPER_FLAG = "--clean-registry-key"
RESULT_FLAG = "--result-file"
DRY_RUN_FLAG = "--dry-run"
ERROR_CANCELLED = 1223
EXIT_OK = 0
EXIT_REFUSED = 2
EXIT_NOT_FOUND = 3
EXIT_DENIED = 4
EXIT_FAILED = 5
HELPER_TIMEOUT_MS = 120_000
HIVE_ALIASES = {
    "HKLM": "HKLM",
    "HKEY_LOCAL_MACHINE": "HKLM",
    "HKCU": "HKCU",
    "HKEY_CURRENT_USER": "HKCU",
}
VALUE_NAMES = (
    "DisplayName",
    "InstallLocation",
    "UninstallString",
    "DisplayIcon",
)


class CleanupError(Exception):
    """Base class; ``reason`` maps to ``mt5.registry.error.<reason>``."""

    reason = "failed"

    def __init__(self, reason: str | None = None, detail: str = "") -> None:
        if reason:
            self.reason = reason
        super().__init__(f"{self.reason}: {detail}" if detail else self.reason)
        self.detail = detail


class CleanupRefused(CleanupError):
    reason = "refused"


class CleanupCancelled(CleanupError):
    reason = "cancelled"


class CleanupDenied(CleanupError):
    reason = "denied"


class CleanupFailed(CleanupError):
    reason = "failed"


@dataclass(frozen=True)
class UninstallKey:
    hive: str
    parent: str
    name: str

    @property
    def path(self) -> str:
        return f"{self.parent}\\{self.name}"

    @property
    def full(self) -> str:
        return f"{self.hive}\\{self.path}"


def parse_key(text: str) -> UninstallKey:
    """Accept only ``<HKLM|HKCU>\\<standard Uninstall path>\\<one name>``."""

    raw = (text or "").strip()
    if not raw or '"' in raw or "/" in raw or "\x00" in raw:
        raise CleanupRefused("not_uninstall_key", raw)
    parts = raw.split("\\")
    if len(parts) < 3 or any(not part for part in parts):
        raise CleanupRefused("not_uninstall_key", raw)
    hive = HIVE_ALIASES.get(parts[0].upper())
    parent = "\\".join(parts[1:-1])
    name = parts[-1]
    standard = {path.lower(): path for path in UNINSTALL_KEYS}
    if hive is None or parent.lower() not in standard or name in (".", ".."):
        raise CleanupRefused("not_uninstall_key", raw)
    return UninstallKey(hive, standard[parent.lower()], name)


class RegistryAccess(Protocol):
    def read_values(self, key: UninstallKey) -> dict[str, Any] | None: ...

    def delete(self, key: UninstallKey) -> None: ...


class WinregAccess:
    """Real registry, 64-bit view (WOW6432Node is addressed explicitly)."""

    def __init__(self) -> None:
        import winreg

        self.winreg = winreg
        self.hives = {
            "HKLM": winreg.HKEY_LOCAL_MACHINE,
            "HKCU": winreg.HKEY_CURRENT_USER,
        }

    def read_values(self, key: UninstallKey) -> dict[str, Any] | None:
        winreg = self.winreg
        try:
            handle = winreg.OpenKey(
                self.hives[key.hive],
                key.path,
                0,
                winreg.KEY_READ | winreg.KEY_WOW64_64KEY,
            )
        except FileNotFoundError:
            return None
        values: dict[str, Any] = {}
        with handle:
            for name in VALUE_NAMES:
                try:
                    values[name] = str(winreg.QueryValueEx(handle, name)[0])
                except OSError:
                    pass
        return values

    def delete(self, key: UninstallKey) -> None:
        # DeleteKeyEx refuses keys that still have sub-keys: never recursive.
        self.winreg.DeleteKeyEx(
            self.hives[key.hive], key.path, self.winreg.KEY_WOW64_64KEY, 0
        )


def verify_stale(key: UninstallKey, access: RegistryAccess) -> dict[str, Any]:
    values = access.read_values(key)
    if values is None:
        raise CleanupRefused("key_not_found", key.full)
    if not is_metatrader5_name(values.get("DisplayName") or ""):
        raise CleanupRefused("not_metatrader", key.full)
    _folder, has_terminal = resolve_entry_folder(values)
    if has_terminal:
        raise CleanupRefused("install_present", key.full)
    return values


def delete_stale_key(text: str, access: RegistryAccess) -> UninstallKey:
    """Parse, re-verify and delete in this process."""

    key = parse_key(text)
    values = verify_stale(key, access)
    logger.info(
        "MT5 registry cleanup: deleting stale key %s (DisplayName=%r, "
        "InstallLocation=%r)",
        key.full,
        values.get("DisplayName"),
        values.get("InstallLocation"),
    )
    try:
        access.delete(key)
    except FileNotFoundError as error:
        raise CleanupRefused("key_not_found", key.full) from error
    except PermissionError as error:
        raise CleanupDenied("denied", key.full) from error
    except OSError as error:
        raise CleanupFailed("failed", f"{key.full}: {error}") from error
    logger.info("MT5 registry cleanup: deleted %s", key.full)
    return key


def is_admin() -> bool:
    if os.name != "nt":
        return False
    import ctypes

    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())  # type: ignore[attr-defined]
    except (AttributeError, OSError):
        return False


def helper_command() -> tuple[str, list[str], str | None]:
    """``(file, leading arguments, directory)`` that re-run this app as the helper.

    Frozen builds re-run the exe itself (``sys.executable`` is
    ``ZoneTradingServer.exe``); source runs use ``python -m zonetrading_server``.
    """

    from zonetrading_server.environment import DESKTOP_DIR, is_frozen

    if is_frozen():
        return sys.executable, [], None
    return sys.executable, ["-m", "zonetrading_server"], str(DESKTOP_DIR)


@dataclass(frozen=True)
class ElevationRequest:
    """Exactly what ``ShellExecuteExW`` receives (also the dry-run output)."""

    verb: str
    file: str
    parameters: str
    directory: str | None
    hwnd: int | None


@dataclass(frozen=True)
class HelperOutcome:
    code: int
    reason: str | None = None


def build_elevation_request(
    key_full: str,
    result_file: str | os.PathLike[str],
    *,
    hwnd: int | None = None,
    dry_run: bool = False,
) -> ElevationRequest:
    """Quote every argument with the MSVCRT rules the helper's argv parser uses.

    Key names contain spaces (``...\\Uninstall\\MetaTrader 5``); ``parse_key``
    forbids quotes and trailing backslashes, and ``list2cmdline`` quotes the rest.
    """

    executable, leading, directory = helper_command()
    arguments = [*leading, HELPER_FLAG, key_full, RESULT_FLAG, str(result_file)]
    if dry_run:
        arguments.append(DRY_RUN_FLAG)
    return ElevationRequest(
        "runas", executable, subprocess.list2cmdline(arguments), directory, hwnd
    )


def write_result(path: str | None, code: int, reason: str, key: str) -> None:
    if not path:
        return
    try:
        Path(path).write_text(
            json.dumps({"code": code, "reason": reason, "key": key}), encoding="utf-8"
        )
    except OSError:  # e.g. another admin account cannot write this temp dir
        pass


def read_result(path: str | os.PathLike[str]) -> HelperOutcome | None:
    try:
        value = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(value, dict) or not isinstance(value.get("code"), int):
        return None
    reason = value.get("reason")
    return HelperOutcome(value["code"], reason if isinstance(reason, str) else None)


def _shell_execute_runas(request: ElevationRequest) -> int:
    """Start ``request`` elevated and wait; returns the exit code.

    Returns :data:`ERROR_CANCELLED` when the user declines the UAC prompt.
    COM is initialised on this (worker) thread as ShellExecuteEx requires, and
    the owner window makes the UAC prompt come to the foreground instead of
    only flashing on the taskbar.
    """

    import ctypes
    from ctypes import wintypes

    class ShellExecuteInfo(ctypes.Structure):
        _fields_ = [
            ("cbSize", wintypes.DWORD),
            ("fMask", wintypes.ULONG),
            ("hwnd", wintypes.HWND),
            ("lpVerb", wintypes.LPCWSTR),
            ("lpFile", wintypes.LPCWSTR),
            ("lpParameters", wintypes.LPCWSTR),
            ("lpDirectory", wintypes.LPCWSTR),
            ("nShow", ctypes.c_int),
            ("hInstApp", wintypes.HINSTANCE),
            ("lpIDList", ctypes.c_void_p),
            ("lpClass", wintypes.LPCWSTR),
            ("hkeyClass", wintypes.HKEY),
            ("dwHotKey", wintypes.DWORD),
            ("hIconOrMonitor", wintypes.HANDLE),
            ("hProcess", wintypes.HANDLE),
        ]

    info = ShellExecuteInfo()
    info.cbSize = ctypes.sizeof(info)
    # NOCLOSEPROCESS | NOASYNC | FLAG_NO_UI (errors come back to us, not a box)
    info.fMask = 0x00000040 | 0x00000100 | 0x00000400
    info.hwnd = request.hwnd or None
    info.lpVerb = request.verb
    info.lpFile = request.file
    info.lpParameters = request.parameters
    info.lpDirectory = request.directory
    info.nShow = 0  # SW_HIDE: the helper has no window anyway
    shell32 = ctypes.WinDLL("shell32", use_last_error=True)  # type: ignore[attr-defined]
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)  # type: ignore[attr-defined]
    ole32 = ctypes.WinDLL("ole32")  # type: ignore[attr-defined]
    shell32.ShellExecuteExW.argtypes = [ctypes.POINTER(ShellExecuteInfo)]
    shell32.ShellExecuteExW.restype = wintypes.BOOL
    kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel32.WaitForSingleObject.restype = wintypes.DWORD
    kernel32.GetExitCodeProcess.argtypes = [
        wintypes.HANDLE,
        ctypes.POINTER(wintypes.DWORD),
    ]
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    ole32.CoInitializeEx.argtypes = [ctypes.c_void_p, wintypes.DWORD]
    ole32.CoInitializeEx.restype = ctypes.c_long
    # COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE
    com = ole32.CoInitializeEx(None, 0x2 | 0x4)
    try:
        if not shell32.ShellExecuteExW(ctypes.byref(info)):
            error = ctypes.get_last_error()
            if error == ERROR_CANCELLED:
                return ERROR_CANCELLED
            raise CleanupFailed("elevation_failed", f"ShellExecuteEx error {error}")
        if not info.hProcess:
            raise CleanupFailed("elevation_failed", "no process handle")
        try:
            if kernel32.WaitForSingleObject(info.hProcess, HELPER_TIMEOUT_MS) != 0:
                raise CleanupFailed("elevation_failed", "helper timed out")
            code = wintypes.DWORD()
            if not kernel32.GetExitCodeProcess(info.hProcess, ctypes.byref(code)):
                raise CleanupFailed("elevation_failed", "no exit code")
            return int(code.value)
        finally:
            kernel32.CloseHandle(info.hProcess)
    finally:
        if com in (0, 1):  # S_OK / S_FALSE: balance our initialisation
            ole32.CoUninitialize()


def run_elevated(
    key_full: str,
    hwnd: int | None = None,
    *,
    dry_run: bool = False,
    launcher: Callable[[ElevationRequest], int] | None = None,
) -> HelperOutcome:
    """Run the helper with UAC (``runas``), wait, and read its result file.

    The helper writes ``{"code", "reason", "key"}`` to a temp file; its exit
    code is the fallback when the file cannot be written or read. ``dry_run``
    makes the helper verify without deleting (tests and diagnostics).
    """

    handle, result_path = tempfile.mkstemp(prefix="zt-regclean-", suffix=".json")
    os.close(handle)
    try:
        request = build_elevation_request(
            key_full, result_path, hwnd=hwnd, dry_run=dry_run
        )
        logger.info(
            "MT5 registry cleanup: ShellExecuteEx runas %s %s",
            request.file,
            request.parameters,
        )
        code = (launcher or _shell_execute_runas)(request)
        if code == ERROR_CANCELLED:
            return HelperOutcome(ERROR_CANCELLED, "cancelled")
        written = read_result(result_path)
        if written is not None and written.code == code:
            return written
        return HelperOutcome(code)
    finally:
        try:
            os.unlink(result_path)
        except OSError:
            pass


REASON_BY_EXIT = {
    EXIT_NOT_FOUND: "key_not_found",
    EXIT_REFUSED: "helper_refused",
    EXIT_DENIED: "denied",
    EXIT_FAILED: "failed",
}


def clean_registry_key(
    text: str,
    *,
    access: RegistryAccess | None = None,
    admin: bool | None = None,
    wine: bool | None = None,
    elevate: Callable[[str], int | HelperOutcome] | None = None,
    hwnd: int | None = None,
) -> UninstallKey:
    """Delete one stale key, elevating for HKLM when needed.

    Raises :class:`CleanupRefused`, :class:`CleanupCancelled` (UAC declined),
    :class:`CleanupDenied` or :class:`CleanupFailed`; never anything else, so
    the caller can always report a result.
    """

    logger.info("MT5 registry cleanup requested for %s", text)
    try:
        if access is None:
            access = WinregAccess()
        if wine is None:
            from zonetrading_server.environment import is_wine

            wine = is_wine()
        if admin is None:
            admin = is_admin()
        key = parse_key(text)
        # Check here too, so the UAC prompt only appears for a verified stale key.
        verify_stale(key, access)
        if key.hive == "HKCU" or admin or wine:
            return delete_stale_key(key.full, access)
        logger.info("MT5 registry cleanup: requesting elevation for %s", key.full)
        if elevate is None:
            result = run_elevated(key.full, hwnd)
        else:
            result = elevate(key.full)
    except CleanupError as error:
        logger.warning("MT5 registry cleanup refused/failed: %s", error)
        raise
    except Exception as error:  # ctypes/OS surprises: report, never swallow
        logger.exception("MT5 registry cleanup failed unexpectedly")
        raise CleanupFailed("elevation_failed", f"{type(error).__name__}: {error}")
    outcome = result if isinstance(result, HelperOutcome) else HelperOutcome(result)
    code = outcome.code
    if code == EXIT_OK:
        logger.info("MT5 registry cleanup: elevated helper deleted %s", key.full)
        return key
    if code == ERROR_CANCELLED:
        logger.info("MT5 registry cleanup: UAC prompt cancelled for %s", key.full)
        raise CleanupCancelled("cancelled", key.full)
    logger.warning(
        "MT5 registry cleanup: helper exit %s (%s) for %s",
        code,
        outcome.reason or "-",
        key.full,
    )
    reason = outcome.reason or REASON_BY_EXIT.get(code, "failed")
    if code == EXIT_DENIED:
        raise CleanupDenied(reason, key.full)
    if code in (EXIT_NOT_FOUND, EXIT_REFUSED):
        raise CleanupRefused(reason, key.full)
    raise CleanupFailed(reason, f"{key.full}: helper exit {code}")


def _option(argv: list[str], flag: str) -> str | None:
    try:
        return argv[argv.index(flag) + 1]
    except (ValueError, IndexError):
        return None


def helper_main(argv: list[str], access: RegistryAccess | None = None) -> int:
    """Elevated one-shot: ``--clean-registry-key <key> [--result-file F] [--dry-run]``.

    Repeats every check itself; writes ``{"code", "reason", "key"}`` to the
    result file and returns the same code. ``--dry-run`` verifies only.
    """

    text = _option(argv, HELPER_FLAG)
    result_file = _option(argv, RESULT_FLAG)
    if not text or text.startswith("--"):
        write_result(result_file, EXIT_REFUSED, "not_uninstall_key", text or "")
        return EXIT_REFUSED
    code, reason = EXIT_OK, "deleted"
    try:
        if DRY_RUN_FLAG in argv:
            verify_stale(parse_key(text), access or WinregAccess())
            reason = "dry_run"
        else:
            delete_stale_key(text, access or WinregAccess())
    except CleanupRefused as error:
        code = EXIT_NOT_FOUND if error.reason == "key_not_found" else EXIT_REFUSED
        reason = error.reason
    except CleanupDenied as error:
        code, reason = EXIT_DENIED, error.reason
    except CleanupError as error:
        code, reason = EXIT_FAILED, error.reason
    except Exception:  # noqa: BLE001 - the caller only sees the code
        code, reason = EXIT_FAILED, "failed"
    write_result(result_file, code, reason, text)
    return code
