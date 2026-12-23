"""Single source for Core runtime paths and server settings.

Precedence for every value: environment variable, then ``config.json``, then the
default. The defaults reproduce the historical development layout (data beside the
``BE`` package, ``127.0.0.1:3000``), so ``uvicorn BE.app:app`` and the test suites
behave exactly as before when nothing is configured.

Existing environment variable names stay authoritative and backwards compatible:

* ``OPENCHARTS_USERS_DB``          accounts/workspaces/profile SQLite database
* ``ZONETRADING_NEWS_ARCHIVE_DIR`` Forex Factory weekly archive
* ``ZONETRADING_FRONTEND_DIST``    built frontend served by ``BE.app``
* ``MT5_PATH``                     MetaTrader 5 terminal executable

New variables: ``ZONETRADING_CONFIG`` (config.json path), ``ZONETRADING_DATA_DIR``,
``ZONETRADING_HOST``, ``ZONETRADING_PORT``, ``ZONETRADING_LOG_LEVEL``,
``ZONETRADING_BREAKEVEN_FILE`` and the access policy ``ZONETRADING_REGISTRATION``
(``enabled``|``disabled``), ``ZONETRADING_GUEST_ACCESS`` (``true``|``false``) and
``ZONETRADING_GUEST_DATA_SOURCE`` (``default`` or an MT5 instance id).

Access policy defaults: web registration stays enabled in the legacy/dev layout and is
disabled when a host passes ``default_data_dir`` (the packaged desktop app); guests
are allowed and read the default terminal.

Some audited Core modules read their environment variable directly at call or import
time. Hosts such as the desktop launcher therefore call :func:`apply_environment`
before importing ``BE.app``. Existing user data is never moved.
"""

from __future__ import annotations

import json
import logging
import os
import threading
from contextlib import contextmanager
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Mapping, MutableMapping

BE_DIR = Path(__file__).resolve().parent

CONFIG_ENV = "ZONETRADING_CONFIG"
DATA_DIR_ENV = "ZONETRADING_DATA_DIR"
HOST_ENV = "ZONETRADING_HOST"
PORT_ENV = "ZONETRADING_PORT"
LOG_LEVEL_ENV = "ZONETRADING_LOG_LEVEL"
BREAKEVEN_ENV = "ZONETRADING_BREAKEVEN_FILE"
USERS_DB_ENV = "OPENCHARTS_USERS_DB"
NEWS_ARCHIVE_ENV = "ZONETRADING_NEWS_ARCHIVE_DIR"
FRONTEND_ENV = "ZONETRADING_FRONTEND_DIST"
MT5_PATH_ENV = "MT5_PATH"
REGISTRATION_ENV = "ZONETRADING_REGISTRATION"
GUEST_ACCESS_ENV = "ZONETRADING_GUEST_ACCESS"
GUEST_DATA_SOURCE_ENV = "ZONETRADING_GUEST_DATA_SOURCE"
REGISTRATION_MODES = ("enabled", "disabled")
DEFAULT_DATA_SOURCE = "default"

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 3000
DEFAULT_LOG_LEVEL = "INFO"
LOG_LEVELS = ("CRITICAL", "ERROR", "WARNING", "INFO", "DEBUG")

USERS_DB_NAME = "opencharts-users.sqlite3"
LEGACY_NEWS_ARCHIVE = ".forex_factory_archive"
LEGACY_BREAKEVEN_FILE = ".breakeven_triggers.json"

# config.json keys (camelCase, matching the frontend's JSON conventions).
CONFIG_KEYS = (
    "dataDir",
    "host",
    "port",
    "frontendDir",
    "logLevel",
    "mt5Path",
    "registration",
    "guestAccess",
    "guestDataSource",
)

logger = logging.getLogger("MT5_Bridge")
_config_write_lock = threading.RLock()


@dataclass(frozen=True)
class RuntimeConfig:
    """Resolved runtime settings. ``data_dir`` is None in the legacy layout."""

    data_dir: Path | None
    host: str
    port: int
    frontend_dir: Path | None
    log_level: str
    mt5_path: str | None
    users_db: Path
    news_archive_dir: Path
    breakeven_file: Path
    logs_dir: Path
    backups_dir: Path
    config_path: Path | None
    registration: str = "enabled"
    guest_access: bool = True
    guest_data_source: str = DEFAULT_DATA_SOURCE

    def with_overrides(self, **changes: Any) -> "RuntimeConfig":
        return replace(self, **changes)


def default_packaged_data_dir() -> Path:
    """``%APPDATA%/ZoneTrading`` for the packaged desktop app (also under Wine)."""

    appdata = os.getenv("APPDATA", "").strip()
    base = Path(appdata) if appdata else Path.home() / "AppData" / "Roaming"
    return base / "ZoneTrading"


def read_config_file(path: Path | None) -> dict[str, Any]:
    """Return config.json values; a missing or invalid file yields an empty dict."""

    if path is None or not path.is_file():
        return {}
    try:
        values = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        logger.warning("Ignoring unreadable runtime config: %s", path)
        return {}
    return values if isinstance(values, dict) else {}


def write_config_file(path: Path, values: Mapping[str, Any]) -> None:
    """Atomically write config.json, preserving keys owned by other components."""

    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(
        json.dumps(dict(values), indent=2, sort_keys=True), encoding="utf-8"
    )
    os.replace(temporary, path)


@contextmanager
def config_update(path: Path):
    """Serialize read/modify/write across desktop settings and worker callbacks."""
    with _config_write_lock:
        values = read_config_file(path)
        yield values
        write_config_file(path, values)


def _text(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def _port(value: Any) -> int | None:
    try:
        port = int(str(value).strip())
    except (TypeError, ValueError):
        return None
    return port if 0 < port < 65536 else None


def _flag(value: Any) -> bool | None:
    if isinstance(value, bool):
        return value
    text = (_text(value) or "").lower()
    if text in {"1", "true", "yes", "on"}:
        return True
    if text in {"0", "false", "no", "off"}:
        return False
    return None


def _registration(value: Any) -> str | None:
    text = (_text(value) or "").lower()
    return text if text in REGISTRATION_MODES else None


def _data_source(value: Any) -> str | None:
    text = (_text(value) or "").lower()
    if text == DEFAULT_DATA_SOURCE or (
        0 < len(text) <= 16 and text.isascii() and text.isalnum()
    ):
        return text
    return None


def _first(*values: Any) -> Any:
    for value in values:
        if value is not None:
            return value
    return None


def load(
    config_path: str | Path | None = None,
    *,
    environ: Mapping[str, str] | None = None,
    default_data_dir: str | Path | None = None,
) -> RuntimeConfig:
    """Resolve settings from environment, then config.json, then defaults.

    ``default_data_dir`` is the host's preferred data directory (the desktop app
    passes ``%APPDATA%/ZoneTrading``). Without it the legacy BE-relative layout is
    used. ``config_path`` defaults to ``ZONETRADING_CONFIG`` or, when a data
    directory default exists, ``<data dir>/config.json``.
    """

    env = os.environ if environ is None else environ
    default_dir = Path(default_data_dir) if default_data_dir else None

    explicit_config = _text(env.get(CONFIG_ENV)) or (
        str(config_path) if config_path else None
    )
    env_data_dir = _text(env.get(DATA_DIR_ENV))
    if explicit_config:
        resolved_config: Path | None = Path(explicit_config)
    elif env_data_dir or default_dir:
        resolved_config = Path(env_data_dir or default_dir) / "config.json"
    else:
        resolved_config = None
    file_values = read_config_file(resolved_config)

    data_text = _first(env_data_dir, _text(file_values.get("dataDir")))
    data_dir = Path(data_text) if data_text else default_dir

    host = _first(
        _text(env.get(HOST_ENV)), _text(file_values.get("host")), DEFAULT_HOST
    )
    port = _first(
        _port(env.get(PORT_ENV)), _port(file_values.get("port")), DEFAULT_PORT
    )

    level_text = _first(
        _text(env.get(LOG_LEVEL_ENV)),
        _text(file_values.get("logLevel")),
        DEFAULT_LOG_LEVEL,
    ).upper()
    log_level = level_text if level_text in LOG_LEVELS else DEFAULT_LOG_LEVEL

    frontend_text = _first(
        _text(env.get(FRONTEND_ENV)), _text(file_values.get("frontendDir"))
    )
    frontend_dir = Path(frontend_text) if frontend_text else None

    mt5_path = _first(_text(env.get(MT5_PATH_ENV)), _text(file_values.get("mt5Path")))

    base = data_dir if data_dir is not None else BE_DIR
    users_db = Path(_first(_text(env.get(USERS_DB_ENV)), str(base / USERS_DB_NAME)))
    news_archive_dir = Path(
        _first(
            _text(env.get(NEWS_ARCHIVE_ENV)),
            str(
                data_dir / "news-archive" if data_dir else BE_DIR / LEGACY_NEWS_ARCHIVE
            ),
        )
    )
    breakeven_file = Path(
        _first(
            _text(env.get(BREAKEVEN_ENV)),
            str(
                data_dir / "breakeven-triggers.json"
                if data_dir
                else BE_DIR / LEGACY_BREAKEVEN_FILE
            ),
        )
    )
    logs_dir = base / "logs"
    backups_dir = base / "backups"
    registration = _first(
        _registration(env.get(REGISTRATION_ENV)),
        _registration(file_values.get("registration")),
        "disabled" if default_dir is not None else "enabled",
    )
    guest_access = _first(
        _flag(env.get(GUEST_ACCESS_ENV)), _flag(file_values.get("guestAccess")), True
    )
    guest_data_source = _first(
        _data_source(env.get(GUEST_DATA_SOURCE_ENV)),
        _data_source(file_values.get("guestDataSource")),
        DEFAULT_DATA_SOURCE,
    )

    return RuntimeConfig(
        data_dir=data_dir,
        host=host,
        port=port,
        frontend_dir=frontend_dir,
        log_level=log_level,
        mt5_path=mt5_path,
        users_db=users_db,
        news_archive_dir=news_archive_dir,
        breakeven_file=breakeven_file,
        logs_dir=logs_dir,
        backups_dir=backups_dir,
        config_path=resolved_config,
        registration=registration,
        guest_access=guest_access,
        guest_data_source=guest_data_source,
    )


def apply_environment(
    config: RuntimeConfig, environ: MutableMapping[str, str] | None = None
) -> None:
    """Export resolved paths for Core modules that read environment variables.

    Must run before ``BE.app`` is imported because the frontend directory is read
    at import time. Creates the data directory but never moves existing files.
    """

    env = os.environ if environ is None else environ
    if config.data_dir is not None:
        config.data_dir.mkdir(parents=True, exist_ok=True)
        env[DATA_DIR_ENV] = str(config.data_dir)
    env[USERS_DB_ENV] = str(config.users_db)
    env[NEWS_ARCHIVE_ENV] = str(config.news_archive_dir)
    env[BREAKEVEN_ENV] = str(config.breakeven_file)
    env[LOG_LEVEL_ENV] = config.log_level
    if config.frontend_dir is not None:
        env[FRONTEND_ENV] = str(config.frontend_dir)
    if config.mt5_path:
        env[MT5_PATH_ENV] = config.mt5_path
    env[REGISTRATION_ENV] = config.registration
    env[GUEST_ACCESS_ENV] = "true" if config.guest_access else "false"
    env[GUEST_DATA_SOURCE_ENV] = config.guest_data_source


def current() -> RuntimeConfig:
    """Settings for the running process (environment plus optional config file)."""

    return load()


def news_archive_dir() -> Path:
    return current().news_archive_dir


def breakeven_triggers_path() -> Path:
    return current().breakeven_file


_access_cache: tuple[float, RuntimeConfig] | None = None


def access_policy(max_age: float = 2.0) -> RuntimeConfig:
    """``current()`` cached briefly: access checks run on every request."""

    global _access_cache
    import time

    now = time.monotonic()
    if _access_cache is None or now - _access_cache[0] > max_age:
        _access_cache = (now, current())
    return _access_cache[1]


def reset_access_policy_cache() -> None:
    global _access_cache
    _access_cache = None
