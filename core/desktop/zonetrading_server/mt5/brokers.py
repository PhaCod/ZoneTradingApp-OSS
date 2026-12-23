"""Broker/server search for the MT5 account dialog (no Tk, no network).

Sources, merged into one searchable catalog:

1. Servers known locally: ``Bases/<ServerName>`` folders and the last
   ``Server=`` in ``Config/common.ini`` of every terminal data folder
   (``%APPDATA%/MetaQuotes/Terminal/<hash>``) and portable install folder.
   ``servers.dat``/``accounts.dat`` are encrypted, so they are not read.
2. ``brokers.json`` bundled with the app: a hand-made, best-effort list that
   can be outdated.
3. ``user-brokers.json`` in the app data dir: the user's own entries.

Free text is always allowed by the UI. MetaQuotes has no documented public
broker-search API and none is called.
"""

from __future__ import annotations

import json
import logging
import os
import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from zonetrading_server.mt5 import discovery
from zonetrading_server.mt5.instances import Mt5Instance

logger = logging.getLogger("zonetrading_server")

BUNDLED_PATH = Path(__file__).with_name("brokers.json")
USER_FILE = "user-brokers.json"
# Bases sub-folders that are not server names.
BASES_IGNORED = {"custom", "default", "signals", "history", "trade", "mail"}
SERVER_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ._\-()]{1,63}$")
MAX_BROKER_NAME = 64


def valid_server_name(name: str) -> bool:
    return bool(SERVER_NAME.match(name or "")) and name == name.strip()


def company_from_server(server: str) -> str:
    """``ICMarketsSC-Demo`` -> ``ICMarketsSC``; ``Exness-MT5Real8`` -> ``Exness``."""

    text = (server or "").strip()
    head = text.split("-", 1)[0].strip()
    return head or text


def natural_key(text: str) -> list[Any]:
    return [
        int(part) if part.isdigit() else part.lower()
        for part in re.split(r"(\d+)", text)
    ]


# -- local scan -------------------------------------------------------------------


def local_terminal_folders(
    instances: Iterable[Mt5Instance] = (),
    app_data_dir: Path | None = None,
    environ: dict[str, str] | None = None,
) -> list[Path]:
    """Data folders plus install folders (portable terminals keep data there)."""

    folders: list[Path] = []
    root = discovery.terminal_data_root(environ)
    if root is not None:
        try:
            children = list(os.scandir(root))
        except OSError:
            children = []
        for child in children:
            if discovery.DATA_HASH.match(child.name):
                folders.append(Path(child.path))
    roots = discovery.program_folders(environ)
    if app_data_dir is not None:
        roots.append(Path(app_data_dir) / discovery.PORTABLE_DIR)
    for item in discovery.scan_folder_installs(roots):
        if item.install_dir is not None:
            folders.append(item.install_dir)
    for instance in instances:
        if instance.terminalPath:
            folders.append(Path(instance.terminalPath).parent)
    unique: dict[str, Path] = {}
    for folder in folders:
        unique.setdefault(os.path.normcase(os.path.abspath(folder)), folder)
    return list(unique.values())


def _read_text(path: Path) -> str | None:
    try:
        raw = path.read_bytes()
    except OSError:
        return None
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        encodings = ("utf-16",)
    else:
        encodings = ("utf-8-sig", "cp1252")
    for encoding in encodings:
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return None


def common_ini_server(folder: Path) -> str | None:
    text = _read_text(folder / "Config" / "common.ini")
    if not text:
        return None
    section = ""
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("[") and line.endswith("]"):
            section = line[1:-1].lower()
        elif section == "common" and line.lower().startswith("server="):
            value = line.split("=", 1)[1].strip()
            return value if valid_server_name(value) else None
    return None


def scan_local_servers(folders: Iterable[Path]) -> dict[str, set[str]]:
    """Server name -> folders where it was seen (read-only, errors ignored)."""

    found: dict[str, set[str]] = {}
    for folder in folders:
        names = []
        try:
            entries = list(os.scandir(Path(folder) / "Bases"))
        except OSError:
            entries = []
        for entry in entries:
            try:
                if not entry.is_dir(follow_symlinks=False):
                    continue
            except OSError:
                continue
            if entry.name.lower() in BASES_IGNORED or not valid_server_name(entry.name):
                continue
            names.append(entry.name)
        last = common_ini_server(Path(folder))
        if last:
            names.append(last)
        for name in names:
            found.setdefault(name, set()).add(str(folder))
    return found


# -- broker lists -----------------------------------------------------------------


def _clean_entries(raw: Any) -> list[dict[str, Any]]:
    brokers = raw.get("brokers") if isinstance(raw, dict) else None
    result = []
    for item in brokers if isinstance(brokers, list) else []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        if not name or len(name) > MAX_BROKER_NAME:
            continue
        aliases = [str(a).strip() for a in item.get("aliases") or [] if str(a).strip()]
        servers = [
            str(s).strip()
            for s in item.get("servers") or []
            if valid_server_name(str(s).strip())
        ]
        result.append({"name": name, "aliases": aliases, "servers": servers})
    return result


def _load_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text("utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as error:
        logger.warning("Broker list %s unreadable: %s", path, error)
        return None


def load_bundled(path: Path = BUNDLED_PATH) -> list[dict[str, Any]]:
    return _clean_entries(_load_json(path))


def user_brokers_path(data_dir: Path) -> Path:
    return Path(data_dir) / USER_FILE


def load_user(data_dir: Path) -> list[dict[str, Any]]:
    return _clean_entries(_load_json(user_brokers_path(data_dir)))


class BrokerInputError(ValueError):
    def __init__(self, key: str) -> None:
        super().__init__(key)
        self.key = key


def add_user_server(data_dir: Path, broker: str, server: str) -> None:
    """Add ``server`` under ``broker`` in ``user-brokers.json`` (atomic write)."""

    broker = (broker or "").strip()
    server = (server or "").strip()
    if not broker or len(broker) > MAX_BROKER_NAME:
        raise BrokerInputError("mt5.broker.error.broker")
    if not valid_server_name(server):
        raise BrokerInputError("mt5.broker.error.server")
    entries = load_user(data_dir)
    target = next(
        (item for item in entries if item["name"].lower() == broker.lower()), None
    )
    if target is None:
        target = {"name": broker, "aliases": [], "servers": []}
        entries.append(target)
    if server.lower() not in {s.lower() for s in target["servers"]}:
        target["servers"].append(server)
    path = user_brokers_path(data_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".json.tmp")
    temp.write_text(json.dumps({"brokers": entries}, indent=2), "utf-8")
    os.replace(temp, path)
    logger.info("Broker list: added server %s under %s", server, broker)


# -- catalog ----------------------------------------------------------------------


@dataclass
class ServerEntry:
    name: str
    sources: set[str] = field(default_factory=set)

    @property
    def local(self) -> bool:
        return "local" in self.sources


@dataclass
class Broker:
    name: str
    aliases: list[str] = field(default_factory=list)
    servers: dict[str, ServerEntry] = field(default_factory=dict)
    sources: set[str] = field(default_factory=set)

    def add_server(self, name: str, source: str) -> None:
        entry = self.servers.setdefault(name.lower(), ServerEntry(name))
        entry.sources.add(source)
        self.sources.add(source)

    @property
    def has_local(self) -> bool:
        return any(entry.local for entry in self.servers.values())

    def ordered_servers(self) -> list[ServerEntry]:
        """Servers used on this machine first, then natural name order."""

        return sorted(
            self.servers.values(),
            key=lambda entry: (not entry.local, natural_key(entry.name)),
        )

    def labels(self) -> set[str]:
        return {self.name.lower(), *(alias.lower() for alias in self.aliases)}


class BrokerCatalog:
    def __init__(self) -> None:
        self.brokers: list[Broker] = []

    @classmethod
    def build(
        cls,
        bundled: Iterable[dict[str, Any]] = (),
        user: Iterable[dict[str, Any]] = (),
        local: dict[str, set[str]] | None = None,
    ) -> "BrokerCatalog":
        catalog = cls()
        for source, entries in (("bundled", bundled), ("user", user)):
            for item in entries:
                broker = catalog.find(item["name"])
                if broker is None:
                    for alias in item.get("aliases", []):
                        broker = catalog.find(alias)
                        if broker is not None:
                            break
                if broker is None:
                    broker = Broker(item["name"])
                    catalog.brokers.append(broker)
                for alias in item.get("aliases", []):
                    if alias.lower() not in broker.labels():
                        broker.aliases.append(alias)
                broker.sources.add(source)
                for server in item.get("servers", []):
                    broker.add_server(server, source)
        for server in sorted(local or {}):
            broker = catalog.broker_for_server(server)
            if broker is None:
                company = company_from_server(server)
                broker = catalog.find(company)
                if broker is None:
                    broker = Broker(company)
                    catalog.brokers.append(broker)
            broker.add_server(server, "local")
        return catalog

    def find(self, name: str) -> Broker | None:
        wanted = (name or "").strip().lower()
        if not wanted:
            return None
        return next((b for b in self.brokers if wanted in b.labels()), None)

    def broker_for_server(self, server: str) -> Broker | None:
        wanted = (server or "").strip().lower()
        if not wanted:
            return None
        for broker in self.brokers:
            if wanted in broker.servers:
                return broker
        return self.find(company_from_server(server))

    def local_servers(self) -> list[str]:
        """Every server name seen in a local Bases/ folder or common.ini."""

        return sorted(
            (
                entry.name
                for broker in self.brokers
                for entry in broker.servers.values()
                if entry.local
            ),
            key=natural_key,
        )

    def search(self, query: str = "") -> list[Broker]:
        """Type-ahead: name/alias prefix, then name/alias substring, then server."""

        text = (query or "").strip().lower()
        ranked = []
        for broker in self.brokers:
            labels = broker.labels()
            if not text:
                rank = 0
            elif any(label.startswith(text) for label in labels):
                rank = 0
            elif any(text in label for label in labels):
                rank = 1
            elif any(text in key for key in broker.servers):
                rank = 2
            else:
                continue
            ranked.append((rank, not broker.has_local, broker.name.lower(), broker))
        ranked.sort(key=lambda item: item[:3])
        return [item[3] for item in ranked]


def load_catalog(
    data_dir: Path,
    instances: Iterable[Mt5Instance] = (),
    environ: dict[str, str] | None = None,
    bundled_path: Path = BUNDLED_PATH,
) -> BrokerCatalog:
    folders = local_terminal_folders(instances, data_dir, environ)
    return BrokerCatalog.build(
        load_bundled(bundled_path), load_user(data_dir), scan_local_servers(folders)
    )
