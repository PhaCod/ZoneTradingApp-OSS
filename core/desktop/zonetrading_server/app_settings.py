"""Settings tab / first-run logic (no Tk).

config.json keys added here (all optional):

- ``launcher.firstRun``: ``"pending"`` until the first-run wizard finishes
  (``"done"``); a new config starts as pending.
- ``launcher.autostart``, ``launcher.trayNoticeShown``.
- ``groqKeySecret``: the server Groq key, encrypted with the same store as MT5
  passwords (DPAPI or the key-file fallback); exported to ``GROQ_API_KEY`` in
  this process only, never logged and stripped from backups.
- ``groqModelPreference``: list -> ``GROQ_MODEL_PREFERENCE``.
- ``marketProviders``: extra market data providers -> ``ZONETRADING_MARKET_PROVIDERS``.

Environment variables that are already set win over config.json, as in
``BE/runtime_config.py``.
"""

from __future__ import annotations

import logging
import os
import re
import subprocess
import sys
from collections.abc import Callable, MutableMapping
from dataclasses import replace
from pathlib import Path
from typing import Any, Protocol

from zonetrading_server.environment import is_frozen, is_wine

logger = logging.getLogger("zonetrading_server")

GROQ_SECRET_KEY = "groqKeySecret"
GROQ_PREFERENCE_KEY = "groqModelPreference"
PROVIDERS_KEY = "marketProviders"
# Choices saved before free Binance data existed (version < 2) only ever offered
# an opt-in spot checkbox; they are read as "use the defaults" once.
PROVIDERS_VERSION_KEY = "marketProvidersVersion"
# Version 3 added free Vietnamese stock data, on for choices saved at version 2.
PROVIDERS_VERSION = 3
KNOWN_PROVIDERS = ("binance", "binance-futures", "vn-stock")
PROVIDERS_ADDED = {2: ("vn-stock",)}
RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
RUN_VALUE = "ZoneTradingServer"
MODEL_ID = re.compile(r"[A-Za-z0-9._/-]{1,160}")
LOG_LEVELS = ("DEBUG", "INFO", "WARNING", "ERROR")
FIRST_RUN_KEY = "firstRun"
RESTARTED_FLAG = "--restarted"


# -- first run ----------------------------------------------------------------------


def wizard_needed(launcher: dict[str, Any], user_count: int) -> bool:
    """New config (``firstRun`` pending), or an older install with no users yet."""

    state = launcher.get(FIRST_RUN_KEY)
    if state == "pending":
        return True
    if state is None:
        return user_count == 0
    return False


# -- secrets / environment ---------------------------------------------------------------


def apply_startup_environment(
    config: dict[str, Any],
    secrets: Any,
    environ: MutableMapping[str, str] | None = None,
) -> None:
    """Export AI/provider settings before Core is imported. Env vars win."""

    env = os.environ if environ is None else environ
    token = config.get(GROQ_SECRET_KEY)
    if token and not env.get("GROQ_API_KEY"):
        try:
            env["GROQ_API_KEY"] = secrets.decrypt(token)
        except Exception:  # noqa: BLE001 - never log the key or the blob
            logger.warning("Stored Groq key is unreadable; set it again in Settings")
    preference = models_from(config.get(GROQ_PREFERENCE_KEY))
    if preference and not env.get("GROQ_MODEL_PREFERENCE"):
        env["GROQ_MODEL_PREFERENCE"] = ",".join(preference)
    # Free public Binance data is on until the operator turns it off in Settings.
    providers = enabled_providers(config)
    if not env.get("ZONETRADING_MARKET_PROVIDERS"):
        env["ZONETRADING_MARKET_PROVIDERS"] = ",".join(["mt5", *providers])


def models_from(value: Any) -> list[str]:
    if isinstance(value, str):
        value = re.split(r"[,\n]", value)
    if not isinstance(value, list):
        return []
    result = []
    for item in value:
        text = str(item).strip()
        if text and MODEL_ID.fullmatch(text) and text not in result:
            result.append(text)
    return result[:20]


def enabled_providers(config: Any) -> list[str]:
    """Saved provider choice; every known provider when none was ever saved."""
    if not isinstance(config, dict) or PROVIDERS_KEY not in config:
        return list(KNOWN_PROVIDERS)
    version = config.get(PROVIDERS_VERSION_KEY)
    if version == PROVIDERS_VERSION:
        return providers_from(config.get(PROVIDERS_KEY))
    if version in PROVIDERS_ADDED:
        # Keep the saved choice and turn on what later versions added.
        saved = config.get(PROVIDERS_KEY)
        if isinstance(saved, list):
            return providers_from([*saved, *PROVIDERS_ADDED[version]])
    return list(KNOWN_PROVIDERS)


def providers_from(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return [p for p in KNOWN_PROVIDERS if p in {str(v).lower() for v in value}]


def set_groq_key(
    settings: Any,
    secrets: Any,
    key: str,
    environ: MutableMapping[str, str] | None = None,
) -> None:
    """Store (encrypted) and apply immediately; an empty key removes it."""

    env = os.environ if environ is None else environ
    key = key.strip()
    if key:
        settings.update({GROQ_SECRET_KEY: secrets.encrypt(key)})
        env["GROQ_API_KEY"] = key
    else:
        remove_config_keys(settings, GROQ_SECRET_KEY)
        env.pop("GROQ_API_KEY", None)
    logger.info("Groq key %s", "updated" if key else "removed")


def set_model_preference(
    settings: Any, models: list[str], environ: MutableMapping[str, str] | None = None
) -> list[str]:
    env = os.environ if environ is None else environ
    cleaned = models_from(models)
    settings.update({GROQ_PREFERENCE_KEY: cleaned})
    if cleaned:
        env["GROQ_MODEL_PREFERENCE"] = ",".join(cleaned)
    else:
        env.pop("GROQ_MODEL_PREFERENCE", None)
    return cleaned


def remove_config_keys(settings: Any, *names: str) -> None:
    from BE import runtime_config

    with runtime_config.config_update(Path(settings.config_path)) as values:
        for name in names:
            values.pop(name, None)
    settings.raw = values


def check_groq_key(key: str, fetch: Callable[[Any], Any] | None = None) -> dict:
    """Validate a key with Core's model-list request (GET /models, no prompt).

    Returns ``{"ok", "code", "models"}``; the key never appears in the result
    or the log.
    """

    from urllib.error import HTTPError, URLError

    from BE.trading_ai.config import settings as ai_settings
    from BE.trading_ai.models import fetch_models

    key = key.strip()
    if not key:
        return {"ok": False, "code": "missing", "models": []}
    try:
        config = replace(ai_settings(), key=key)
        items = (fetch or fetch_models)(config)
    except HTTPError as error:
        code = "invalid_key" if error.code in (401, 403) else f"http_{error.code}"
        return {"ok": False, "code": code, "models": []}
    except (URLError, TimeoutError, OSError):
        return {"ok": False, "code": "unreachable", "models": []}
    except Exception as error:  # noqa: BLE001 - e.g. invalid list; no detail echo
        return {"ok": False, "code": type(error).__name__, "models": []}
    models = sorted(
        item["id"]
        for item in items
        if isinstance(item, dict) and isinstance(item.get("id"), str)
    )
    return {"ok": True, "code": "", "models": models}


# -- autostart -----------------------------------------------------------------------------


def launch_command(extra: list[str] | None = None) -> list[str]:
    """Command that starts this app (frozen exe, or pythonw -m in source mode)."""

    if is_frozen():
        return [sys.executable, *(extra or [])]
    python = Path(sys.executable)
    windowed = python.with_name("pythonw.exe")
    exe = str(windowed if windowed.is_file() else python)
    return [exe, "-m", "zonetrading_server", *(extra or [])]


class RunKey(Protocol):
    def get(self) -> str | None: ...

    def set(self, command: str) -> None: ...

    def delete(self) -> None: ...


class WinregRunKey:
    """HKCU\\...\\Run\\ZoneTradingServer (current user only, no elevation)."""

    def __init__(self) -> None:
        import winreg

        self.winreg = winreg

    def _open(self, access: int):
        return self.winreg.CreateKeyEx(
            self.winreg.HKEY_CURRENT_USER, RUN_KEY, 0, access
        )

    def get(self) -> str | None:
        try:
            with self._open(self.winreg.KEY_READ) as key:
                return str(self.winreg.QueryValueEx(key, RUN_VALUE)[0])
        except OSError:
            return None

    def set(self, command: str) -> None:
        with self._open(self.winreg.KEY_SET_VALUE) as key:
            self.winreg.SetValueEx(key, RUN_VALUE, 0, self.winreg.REG_SZ, command)

    def delete(self) -> None:
        try:
            with self._open(self.winreg.KEY_SET_VALUE) as key:
                self.winreg.DeleteValue(key, RUN_VALUE)
        except FileNotFoundError:
            pass


def autostart_supported() -> bool:
    return os.name == "nt" and not is_wine()


def autostart_enabled(run_key: RunKey | None = None) -> bool:
    if run_key is None:
        if not autostart_supported():
            return False
        run_key = WinregRunKey()
    return bool(run_key.get())


def set_autostart(enabled: bool, run_key: RunKey | None = None) -> None:
    if run_key is None:
        run_key = WinregRunKey()
    if enabled:
        run_key.set(subprocess.list2cmdline(launch_command()))
    else:
        run_key.delete()
    logger.info("Autostart with Windows %s", "enabled" if enabled else "disabled")


WINE_AUTOSTART_GUIDE = (
    "mkdir -p ~/.config/autostart && "
    "cp /opt/zonetrading/zonetrading.desktop ~/.config/autostart/"
)


# -- reset ----------------------------------------------------------------------------------


def reset_to_defaults(settings: Any) -> None:
    """Reset server/launcher preferences; keep users, MT5 instances and secrets."""

    from BE import runtime_config

    from zonetrading_server.settings import DEFAULT_LAUNCHER

    with runtime_config.config_update(Path(settings.config_path)) as values:
        values["host"] = runtime_config.DEFAULT_HOST
        values["port"] = runtime_config.DEFAULT_PORT
        values["logLevel"] = runtime_config.DEFAULT_LOG_LEVEL
        for name in (GROQ_PREFERENCE_KEY, PROVIDERS_KEY, PROVIDERS_VERSION_KEY):
            values.pop(name, None)
        launcher = (
            values.get("launcher") if isinstance(values.get("launcher"), dict) else {}
        )
        kept = {
            name: launcher[name]
            for name in (FIRST_RUN_KEY, "trayNoticeShown", "backup")
            if name in launcher
        }
        values["launcher"] = {**DEFAULT_LAUNCHER, **kept}
    settings.raw = values
    logger.info("Settings reset to defaults (users, instances and secrets kept)")


def restart_app() -> None:
    """Start a new copy that waits for this one to release the instance lock."""

    args = [a for a in sys.argv[1:] if a != RESTARTED_FLAG]
    command = launch_command(args + [RESTARTED_FLAG])
    flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(
        subprocess, "CREATE_NEW_PROCESS_GROUP", 0
    )
    subprocess.Popen(command, close_fds=True, creationflags=flags)  # noqa: S603
    logger.info("Restarting the app")
