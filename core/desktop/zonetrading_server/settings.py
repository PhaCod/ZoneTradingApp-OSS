"""Launcher settings: Core's runtime config plus a ``launcher`` section in config.json.

Core keys (host, port, dataDir, frontendDir, logLevel, mt5Path) are resolved by
``BE.runtime_config``. Launcher-only preferences live under ``config["launcher"]``
so later phases (users, MT5 workers, tunnel, backups) can add their own sections.
"""

from __future__ import annotations

import os
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from zonetrading_server.environment import ensure_core_importable, is_frozen

ensure_core_importable()

from BE import runtime_config  # noqa: E402
from BE.runtime_config import RuntimeConfig  # noqa: E402
from BE.frontend_paths import resolve_frontend_dir  # noqa: E402

DEFAULT_LAUNCHER = {"language": "vi", "openBrowserOnStart": False, "closeToTray": True}
INSTALLER_KEY = r"Software\ZoneTrading Server"
LANGUAGES = ("vi", "en")


def _installer_value(name: str) -> str | None:
    if sys.platform != "win32":
        return None
    try:
        import winreg

        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, INSTALLER_KEY) as key:
            value, _kind = winreg.QueryValueEx(key, name)
    except OSError:
        return None
    return value if isinstance(value, str) else None


def installer_language() -> str | None:
    """The language picked in Setup (the default until one is chosen in the app)."""

    value = _installer_value("InstallerLanguage")
    return value if value in LANGUAGES else None


def apply_installer_language(settings: "Settings") -> bool:
    """Adopt the language of an interactive Setup run once (per run stamp)."""

    language = installer_language()
    stamp = _installer_value("InstallerRun")
    if not language or not stamp or settings.launcher.get("installerRun") == stamp:
        return False
    settings.update(language=language, installerRun=stamp)
    return True


@dataclass
class Settings:
    config_path: Path
    runtime: RuntimeConfig
    raw: dict[str, Any]
    frontend_warning: str = ""

    @property
    def launcher(self) -> dict[str, Any]:
        merged = dict(DEFAULT_LAUNCHER)
        merged["language"] = installer_language() or merged["language"]
        section = self.raw.get("launcher")
        if isinstance(section, dict):
            merged.update(section)
        return merged

    def update(self, core: dict[str, Any] | None = None, **launcher: Any) -> None:
        """Persist changes and keep every unknown key/section intact."""

        with runtime_config.config_update(self.config_path) as values:
            values.update(core or {})
            if launcher:
                section = (
                    values.get("launcher")
                    if isinstance(values.get("launcher"), dict)
                    else {}
                )
                section.update(launcher)
                values["launcher"] = section
        self.raw = values


def load_settings(
    data_dir: str | None = None,
    port: int | None = None,
    host: str | None = None,
    frontend_dir: str | None = None,
) -> Settings:
    """Create config.json on first run, then resolve settings.

    Command-line values apply to this run only and are not written to config.json.
    """

    default_dir = (
        Path(data_dir) if data_dir else runtime_config.default_packaged_data_dir()
    )
    probe = runtime_config.load(default_data_dir=default_dir)
    config_path = probe.config_path or default_dir / "config.json"
    if not config_path.is_file():
        runtime_config.write_config_file(
            config_path,
            {
                "host": runtime_config.DEFAULT_HOST,
                "port": runtime_config.DEFAULT_PORT,
                "logLevel": runtime_config.DEFAULT_LOG_LEVEL,
                # A brand-new config shows the first-run wizard.
                "launcher": {**DEFAULT_LAUNCHER, "firstRun": "pending"},
            },
        )
    environ = dict(os.environ)
    if data_dir:
        # An explicit --data-dir wins over a dataDir stored in config.json.
        environ[runtime_config.DATA_DIR_ENV] = str(default_dir)
    resolved = runtime_config.load(
        config_path, environ=environ, default_data_dir=default_dir
    )
    overrides: dict[str, Any] = {}
    if port:
        overrides["port"] = port
    if host:
        overrides["host"] = host
    requested = Path(frontend_dir) if frontend_dir else resolved.frontend_dir
    warning = ""
    if frontend_dir or is_frozen():
        selected = resolve_frontend_dir(requested)
        overrides["frontend_dir"] = selected
        if requested is not None and selected != requested:
            warning = f"Configured frontend folder is unavailable; using bundled frontend: {selected}"
        elif not (selected / "index.html").is_file():
            warning = f"Frontend files are missing at {selected}; restore the complete application folder."
    if overrides:
        resolved = resolved.with_overrides(**overrides)
    return Settings(
        config_path, resolved, runtime_config.read_config_file(config_path), warning
    )
