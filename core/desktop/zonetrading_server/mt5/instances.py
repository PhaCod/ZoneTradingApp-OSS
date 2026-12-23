"""MT5 instance model stored in config.json under ``mt5Instances``.

Passwords are stored only as encrypted tokens (``passwordSecret``) or not at
all (``askPassword``: prompt at start, keep in memory for the session).
"""

from __future__ import annotations

import logging
import os
import secrets
import string
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from zonetrading_server.environment import ensure_core_importable

ensure_core_importable()

from BE import runtime_config  # noqa: E402
from BE.mt5_instances import ROLES, valid_instance_id  # noqa: E402

logger = logging.getLogger("zonetrading_server")

SECTION = "mt5Instances"
TERMINAL_EXE = "terminal64.exe"


class InstanceError(ValueError):
    """Validation failure; ``key`` is an i18n key."""

    def __init__(self, key: str) -> None:
        super().__init__(key)
        self.key = key


@dataclass
class Mt5Instance:
    id: str
    name: str
    terminalPath: str
    portable: bool = False
    role: str = "data"
    autostart: bool = False
    login: int | None = None
    server: str = ""
    passwordSecret: str = field(default="", repr=False)
    askPassword: bool = False
    investorPassword: bool = False
    managedFolder: bool = False
    startHidden: bool = False
    defaultData: bool = False

    @property
    def has_credentials(self) -> bool:
        return self.login is not None

    def to_json(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_json(cls, raw: dict[str, Any]) -> "Mt5Instance":
        known = {key: raw[key] for key in cls.__dataclass_fields__ if key in raw}
        return cls(**known)


def new_instance_id(existing: set[str]) -> str:
    alphabet = string.ascii_lowercase + string.digits
    while True:
        value = "".join(secrets.choice(alphabet) for _ in range(6))
        if value not in existing:
            return value


def validate(instance: Mt5Instance) -> None:
    if not isinstance(instance.defaultData, bool):
        raise InstanceError("mt5.error.role")
    if instance.defaultData and instance.role not in ("data", "both"):
        raise InstanceError("mt5.error.role")
    if not isinstance(instance.startHidden, bool):
        raise InstanceError("mt5.error.hidden")
    if not valid_instance_id(instance.id):
        raise InstanceError("mt5.error.id")
    if not instance.name.strip() or len(instance.name) > 60:
        raise InstanceError("mt5.error.name")
    if Path(instance.terminalPath).name.lower() != TERMINAL_EXE:
        raise InstanceError("mt5.error.path")
    if instance.role not in ROLES:
        raise InstanceError("mt5.error.role")
    if instance.login is not None and (
        not isinstance(instance.login, int) or instance.login <= 0
    ):
        raise InstanceError("mt5.error.login")
    if instance.login is not None and not instance.server.strip():
        raise InstanceError("mt5.error.server")
    if len(instance.server) > 160:
        raise InstanceError("mt5.error.server")
    if instance.investorPassword and instance.role != "data":
        # An investor (read-only) password cannot place orders.
        raise InstanceError("mt5.error.investor_role")


def terminal_key(path: str | Path) -> str:
    """Comparable form of a terminal path (case/separators/relative parts)."""

    text = str(path or "").strip()
    if not text:
        return ""
    try:
        text = str(Path(text).resolve())
    except OSError:
        pass
    return os.path.normcase(os.path.normpath(text))


def merge_duplicates(
    instances: list[Mt5Instance],
) -> tuple[list[Mt5Instance], dict[str, str]]:
    """Merge instances that point to the same terminal (first one wins).

    One terminal folder runs one MT5 process, so two instances on the same
    path are duplicates (e.g. created twice). Blank login/server/secret on
    the kept entry are filled from a duplicate with a compatible login.
    Returns ``(instances, {removed_id: kept_id})``.
    """

    kept_by_key: dict[str, Mt5Instance] = {}
    result: list[Mt5Instance] = []
    merged: dict[str, str] = {}
    for item in instances:
        key = terminal_key(item.terminalPath)
        kept = kept_by_key.get(key) if key else None
        if kept is None:
            if key:
                kept_by_key[key] = item
            result.append(item)
            continue
        if kept.login is None and item.login is not None:
            kept.login, kept.server = item.login, item.server
            kept.passwordSecret = item.passwordSecret or kept.passwordSecret
            kept.askPassword = item.askPassword
            kept.investorPassword = item.investorPassword and kept.role == "data"
        elif kept.login == item.login and not kept.passwordSecret:
            kept.passwordSecret = item.passwordSecret
        kept.autostart = kept.autostart or item.autostart
        kept.managedFolder = kept.managedFolder or item.managedFolder
        merged[item.id] = kept.id
    return result, merged


class InstanceStore:
    """Reads/writes ``mt5Instances`` and keeps every other config key intact."""

    def __init__(self, config_path: Path) -> None:
        self.config_path = Path(config_path)

    def load(self) -> list[Mt5Instance]:
        raw = runtime_config.read_config_file(self.config_path).get(SECTION)
        result = []
        for item in raw if isinstance(raw, list) else []:
            if not isinstance(item, dict):
                continue
            try:
                instance = Mt5Instance.from_json(item)
                validate(instance)
            except (TypeError, InstanceError):
                continue
            result.append(instance)
        return result

    def save(self, instances: list[Mt5Instance]) -> None:
        ids = [item.id for item in instances]
        if len(ids) != len(set(ids)):
            raise InstanceError("mt5.error.id")
        for item in instances:
            validate(item)
        with runtime_config.config_update(self.config_path) as values:
            values[SECTION] = [item.to_json() for item in instances]

    def deduplicate(self) -> dict[str, str]:
        """Clean up duplicate rows for one terminal path (kept: first, secrets
        preserved). Returns ``{removed_id: kept_id}``."""

        items, merged = merge_duplicates(self.load())
        if merged:
            self.save(items)
            for removed, kept in merged.items():
                logger.warning(
                    "MT5 instance %s duplicated %s (same terminal); merged",
                    removed,
                    kept,
                )
        return merged

    def upsert(self, instance: Mt5Instance) -> list[Mt5Instance]:
        items = [item for item in self.load() if item.id != instance.id]
        items.append(instance)
        self.save(items)
        return items

    def remove(self, instance_id: str) -> list[Mt5Instance]:
        items = [item for item in self.load() if item.id != instance_id]
        self.save(items)
        return items
