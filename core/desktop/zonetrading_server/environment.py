"""Process environment: source vs frozen layout, Core import path, Wine detection."""

from __future__ import annotations

import ctypes
import io
import mimetypes
import os
import sys
from pathlib import Path

DESKTOP_DIR = Path(__file__).resolve().parents[1]
CORE_ROOT = DESKTOP_DIR.parent


def configure_desktop_mt5(path: str | None, environ=None) -> None:
    """Only an explicitly configured legacy path enables the default terminal.

    Named instances are always controlled by their own workers; adding one must
    not also open a second, implicit default connection in the server process.
    """

    from BE.mt5_connection import DEFAULT_ENABLED_ENV, DESKTOP_ENV

    env = os.environ if environ is None else environ
    env[DESKTOP_ENV] = "1"
    env[DEFAULT_ENABLED_ENV] = "true" if path and path.strip() else "false"


def is_frozen() -> bool:
    return bool(getattr(sys, "frozen", False))


def bundle_dir() -> Path:
    """PyInstaller's resource directory, or the desktop folder in source mode."""

    return Path(getattr(sys, "_MEIPASS", DESKTOP_DIR))


def bundled_frontend_dir() -> Path | None:
    """Frontend build bundled by the PyInstaller spec (frozen builds only)."""

    if not is_frozen():
        return None
    candidate = bundle_dir() / "frontend"
    return candidate if (candidate / "index.html").is_file() else None


def ensure_core_importable() -> None:
    """Source mode imports Core from the repository root (``BE`` package)."""

    if not is_frozen() and str(CORE_ROOT) not in sys.path:
        sys.path.insert(0, str(CORE_ROOT))


def ensure_standard_streams() -> None:
    """Windowed executables have no console: give logging/uvicorn harmless streams."""

    if sys.stdout is None:
        sys.stdout = io.TextIOWrapper(open(os.devnull, "wb"), encoding="utf-8")
    if sys.stderr is None:
        sys.stderr = io.TextIOWrapper(open(os.devnull, "wb"), encoding="utf-8")


def register_web_mime_types() -> None:
    """Windows/Wine registries can map .js to text/plain; module scripts need JS."""

    for mime, extensions in {
        "text/javascript": (".js", ".mjs"),
        "text/css": (".css",),
        "application/json": (".json", ".map"),
        "application/manifest+json": (".webmanifest",),
        "application/wasm": (".wasm",),
        "image/svg+xml": (".svg",),
        "font/woff2": (".woff2",),
        "font/woff": (".woff",),
    }.items():
        for extension in extensions:
            mimetypes.add_type(mime, extension)


def wine_version() -> str | None:
    """Wine exposes ``wine_get_version`` in ntdll; native Windows does not."""

    if os.name != "nt":
        return None
    try:
        getter = ctypes.WinDLL("ntdll").wine_get_version  # type: ignore[attr-defined]
    except (AttributeError, OSError):
        return None
    getter.restype = ctypes.c_char_p
    try:
        return getter().decode("ascii", "replace")
    except OSError:
        return None


def is_wine() -> bool:
    return wine_version() is not None


def asset_path(name: str) -> Path | None:
    """Bundled asset (``assets/`` beside the package, or ``_internal/assets``)."""

    candidate = bundle_dir() / "assets" / name
    return candidate if candidate.is_file() else None
