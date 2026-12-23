"""Data tab logic (no Tk): backup/restore, scheduled backups, export/import.

Backups are ``.zip`` files:

- ``db/<name>.sqlite3`` - every SQLite database in the data dir, copied with the
  ``sqlite3`` online backup API (consistent while the server runs);
- ``news-archive/*.json`` - the Forex Factory week archive;
- ``files/<name>`` - small runtime files (break-even triggers, user brokers);
- ``config.json`` - WITHOUT secrets (passwords, keys, tokens, encrypted blobs);
- ``manifest.json`` - format, app version, date, SHA256 of every entry, tables.

``mt5-secrets.key``, logs and the backups folder itself are never included.

Export/import use Core's own tables and functions (``BE/workspace_storage.py``,
``BE/account_drawings.py``); imports only create new records (new IDs,
revision 1) or add missing drawings to the account set, never overwrite.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import logging
import os
import re
import shutil
import sqlite3
import tempfile
import threading
import time
import uuid
import zipfile
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from contextlib import closing, contextmanager
from datetime import datetime
from pathlib import Path, PurePosixPath
from typing import Any

from zonetrading_server import __version__
from zonetrading_server.environment import ensure_core_importable

ensure_core_importable()

logger = logging.getLogger("zonetrading_server")

BACKUP_FORMAT = "zonetrading-backup"
EXPORT_FORMAT = "zonetrading-export"
FORMAT_VERSION = 1
MANUAL_PREFIX = "zonetrading-backup-"
AUTO_PREFIX = "zonetrading-auto-"
SAFETY_PREFIX = "zonetrading-pre-restore-"
NEWS_DIR = "news-archive"
EXTRA_FILE_PATTERNS = (
    re.compile(r"^breakeven-triggers(-[a-z0-9]{1,16})?\.json$"),
    re.compile(r"^user-brokers\.json$"),
)
SECRET_NAME = re.compile(
    r"(?i)(password|passwd|secret|token|api[_-]?key|apikey|private[_-]?key|"
    r"credential|cookie|(^|[_-])key$|[a-z]Key$)"
)
DEFAULT_RETENTION = 7
DEFAULT_BACKUP_TIME = "03:00"
BACKUP_SETTINGS_KEY = "backup"


class DataError(Exception):
    """``key`` maps to a ``data.error.*`` string."""

    def __init__(self, key: str, detail: str = "") -> None:
        super().__init__(f"{key}: {detail}" if detail else key)
        self.key = key
        self.detail = detail


# -- config sanitising ------------------------------------------------------------


def strip_secrets(value: Any) -> Any:
    """Copy of ``value`` without secret-named keys (recursively)."""

    if isinstance(value, dict):
        return {
            key: strip_secrets(item)
            for key, item in value.items()
            if not SECRET_NAME.search(str(key))
        }
    if isinstance(value, list):
        return [strip_secrets(item) for item in value]
    return value


def merge_restored_config(current: dict[str, Any], restored: dict[str, Any]) -> dict:
    """Restored settings win, but secrets and the data location stay current."""

    merged = dict(restored)
    for key, item in current.items():
        if SECRET_NAME.search(str(key)):
            merged[key] = item
    for key in ("dataDir",):
        if key in current:
            merged[key] = current[key]
        else:
            merged.pop(key, None)
    current_instances = {
        item.get("id"): item
        for item in current.get("mt5Instances") or []
        if isinstance(item, dict)
    }
    instances = []
    for item in merged.get("mt5Instances") or []:
        if isinstance(item, dict):
            previous = current_instances.get(item.get("id"), {})
            item = dict(item)
            for key, secret in previous.items():
                if SECRET_NAME.search(str(key)):
                    item[key] = secret
        instances.append(item)
    if "mt5Instances" in merged:
        merged["mt5Instances"] = instances
    return merged


# -- backup -------------------------------------------------------------------------


@dataclass
class BackupPreview:
    path: Path
    manifest: dict[str, Any]

    @property
    def created_at(self) -> str:
        return str(self.manifest.get("createdAt", ""))

    @property
    def app_version(self) -> str:
        return str(self.manifest.get("appVersion", ""))

    @property
    def entries(self) -> list[dict[str, Any]]:
        return list(self.manifest.get("files", []))

    @property
    def databases(self) -> dict[str, dict[str, int]]:
        return dict(self.manifest.get("databases", {}))


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _ro_uri(path: Path) -> str:
    return f"{Path(path).resolve().as_uri()}?mode=ro"


def _table_counts(path: Path) -> dict[str, int]:
    counts: dict[str, int] = {}
    with closing(sqlite3.connect(_ro_uri(path), uri=True)) as db:
        for (name,) in db.execute(
            "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
        ):
            counts[name] = db.execute(f'SELECT COUNT(*) FROM "{name}"').fetchone()[0]
    return counts


def _copy_database(source: Path, target: Path) -> None:
    """Online backup: consistent even while Core writes (WAL included)."""

    with closing(
        sqlite3.connect(_ro_uri(source), uri=True, timeout=30)
    ) as src, closing(sqlite3.connect(target)) as dst:
        src.backup(dst)


def databases(data_dir: Path) -> list[Path]:
    return sorted(
        path
        for path in Path(data_dir).glob("*.sqlite3")
        if path.is_file() and not path.is_symlink()
    )


def extra_files(data_dir: Path) -> list[Path]:
    return sorted(
        path
        for path in Path(data_dir).iterdir()
        if path.is_file() and any(p.match(path.name) for p in EXTRA_FILE_PATTERNS)
    )


def create_backup(
    data_dir: Path,
    config_path: Path,
    target: Path,
    *,
    news_dir: Path | None = None,
    now: datetime | None = None,
) -> Path:
    """Write a full backup zip to ``target`` (atomically) and return it."""

    data_dir = Path(data_dir)
    now = now or datetime.now().astimezone()
    news_dir = Path(news_dir) if news_dir else data_dir / NEWS_DIR
    target = Path(target)
    target.parent.mkdir(parents=True, exist_ok=True)
    files: list[dict[str, Any]] = []
    tables: dict[str, dict[str, int]] = {}
    partial = target.with_name(target.name + ".partial")
    with tempfile.TemporaryDirectory() as scratch, zipfile.ZipFile(
        partial, "w", compression=zipfile.ZIP_DEFLATED
    ) as archive:

        def add(name: str, data: bytes) -> None:
            archive.writestr(name, data)
            files.append({"path": name, "size": len(data), "sha256": _sha256(data)})

        for database in databases(data_dir):
            copy = Path(scratch) / database.name
            _copy_database(database, copy)
            tables[database.name] = _table_counts(copy)
            add(f"db/{database.name}", copy.read_bytes())
        if news_dir.is_dir():
            for week in sorted(news_dir.glob("*.json")):
                if week.is_file():
                    add(f"{NEWS_DIR}/{week.name}", week.read_bytes())
        for extra in extra_files(data_dir):
            add(f"files/{extra.name}", extra.read_bytes())
        config: dict[str, Any] = {}
        if Path(config_path).is_file():
            try:
                config = json.loads(Path(config_path).read_text("utf-8"))
            except ValueError:
                config = {}
        add(
            "config.json",
            json.dumps(strip_secrets(config), indent=2, ensure_ascii=False).encode(
                "utf-8"
            ),
        )
        manifest = {
            "format": BACKUP_FORMAT,
            "formatVersion": FORMAT_VERSION,
            "appVersion": __version__,
            "createdAt": now.isoformat(timespec="seconds"),
            "dataDir": str(data_dir),
            "files": files,
            "databases": tables,
            "excluded": [
                "secrets in config.json",
                "mt5-secrets.key",
                "logs",
                "backups",
            ],
        }
        archive.writestr("manifest.json", json.dumps(manifest, indent=2))
    os.replace(partial, target)
    logger.info("Backup written: %s (%d entries)", target, len(files))
    return target


def backup_name(prefix: str, now: datetime | None = None) -> str:
    now = now or datetime.now()
    return f"{prefix}{now.strftime('%Y%m%d-%H%M%S')}.zip"


def _safe_member(name: str) -> bool:
    path = PurePosixPath(name)
    return (
        not path.is_absolute()
        and ".." not in path.parts
        and "\\" not in name
        and ":" not in name
        and (
            name in ("manifest.json", "config.json")
            or (len(path.parts) == 2 and path.parts[0] in ("db", NEWS_DIR, "files"))
        )
    )


def read_backup(path: Path) -> BackupPreview:
    """Validate a backup and return its manifest (no extraction)."""

    try:
        with zipfile.ZipFile(path) as archive:
            names = archive.namelist()
            if "manifest.json" not in names:
                raise DataError("data.error.not_backup")
            manifest = json.loads(archive.read("manifest.json"))
            if manifest.get("format") != BACKUP_FORMAT:
                raise DataError("data.error.not_backup")
            if int(manifest.get("formatVersion", 0)) > FORMAT_VERSION:
                raise DataError("data.error.newer_format")
            listed = {item["path"]: item for item in manifest.get("files", [])}
            for name in names:
                if name == "manifest.json":
                    continue
                if not _safe_member(name) or name not in listed:
                    raise DataError("data.error.unsafe_entry", name)
                if _sha256(archive.read(name)) != listed[name]["sha256"]:
                    raise DataError("data.error.checksum", name)
            missing = set(listed) - set(names)
            if missing:
                raise DataError("data.error.checksum", sorted(missing)[0])
    except (zipfile.BadZipFile, OSError, ValueError, KeyError, TypeError) as error:
        raise DataError("data.error.not_backup", str(error)) from error
    return BackupPreview(Path(path), manifest)


def restore_backup(
    path: Path,
    data_dir: Path,
    config_path: Path,
    backups_dir: Path,
    *,
    stop_server: Callable[[], None],
    start_server: Callable[[], None],
    news_dir: Path | None = None,
) -> Path:
    """Stop the server, back up the current data, restore, restart.

    Returns the safety backup path. The server is restarted even on failure.
    """

    preview = read_backup(path)
    data_dir = Path(data_dir)
    news_dir = Path(news_dir) if news_dir else data_dir / NEWS_DIR
    stop_server()
    try:
        safety = create_backup(
            data_dir,
            config_path,
            Path(backups_dir) / backup_name(SAFETY_PREFIX),
            news_dir=news_dir,
        )
        with zipfile.ZipFile(preview.path) as archive:
            names = archive.namelist()
            for name in names:
                parts = PurePosixPath(name).parts
                if parts[0] == "db":
                    target = data_dir / parts[1]
                    temporary = target.with_name(target.name + ".restoring")
                    temporary.write_bytes(archive.read(name))
                    for suffix in ("-wal", "-shm"):
                        sidecar = target.with_name(target.name + suffix)
                        if sidecar.exists():
                            sidecar.unlink()
                    os.replace(temporary, target)
                elif parts[0] == "files":
                    (data_dir / parts[1]).write_bytes(archive.read(name))
            if any(name.startswith(f"{NEWS_DIR}/") for name in names):
                if news_dir.is_dir():
                    shutil.rmtree(news_dir)
                news_dir.mkdir(parents=True, exist_ok=True)
                for name in names:
                    if name.startswith(f"{NEWS_DIR}/"):
                        (news_dir / PurePosixPath(name).name).write_bytes(
                            archive.read(name)
                        )
            if "config.json" in names:
                restored = json.loads(archive.read("config.json"))
                current = {}
                if Path(config_path).is_file():
                    current = json.loads(Path(config_path).read_text("utf-8"))
                merged = merge_restored_config(current, restored)
                text = json.dumps(merged, indent=2, sort_keys=True, ensure_ascii=False)
                Path(config_path).write_text(text + "\n", encoding="utf-8")
        logger.info("Restored backup %s (safety copy %s)", preview.path, safety)
        return safety
    finally:
        start_server()


def prune_backups(folder: Path, keep: int, prefix: str = AUTO_PREFIX) -> list[Path]:
    """Delete the oldest automatic backups beyond ``keep``; returns deleted paths."""

    keep = max(1, int(keep))
    found = sorted(
        (p for p in Path(folder).glob(f"{prefix}*.zip") if p.is_file()),
        key=lambda p: p.name,
        reverse=True,
    )
    removed = []
    for old in found[keep:]:
        try:
            old.unlink()
            removed.append(old)
        except OSError as error:
            logger.warning("Could not delete old backup %s: %s", old, error)
    return removed


# -- scheduling -----------------------------------------------------------------------


@dataclass
class BackupSettings:
    enabled: bool = False
    mode: str = "daily"  # "daily" | "startup"
    time: str = DEFAULT_BACKUP_TIME
    retention: int = DEFAULT_RETENTION
    folder: str = ""
    lastRun: str = ""

    @classmethod
    def from_launcher(cls, launcher: dict[str, Any]) -> "BackupSettings":
        raw = launcher.get(BACKUP_SETTINGS_KEY)
        raw = raw if isinstance(raw, dict) else {}
        settings = cls()
        for name in ("enabled", "mode", "time", "retention", "folder", "lastRun"):
            if name in raw:
                setattr(settings, name, raw[name])
        settings.enabled = bool(settings.enabled)
        settings.mode = (
            settings.mode if settings.mode in ("daily", "startup") else "daily"
        )
        settings.time = (
            settings.time if valid_time(settings.time) else DEFAULT_BACKUP_TIME
        )
        try:
            settings.retention = min(365, max(1, int(settings.retention)))
        except (TypeError, ValueError):
            settings.retention = DEFAULT_RETENTION
        settings.folder = str(settings.folder or "")
        settings.lastRun = str(settings.lastRun or "")
        return settings

    def to_dict(self) -> dict[str, Any]:
        return {
            "enabled": self.enabled,
            "mode": self.mode,
            "time": self.time,
            "retention": self.retention,
            "folder": self.folder,
            "lastRun": self.lastRun,
        }

    def folder_path(self, data_dir: Path) -> Path:
        return Path(self.folder) if self.folder else Path(data_dir) / "backups"


def valid_time(text: Any) -> bool:
    match = re.fullmatch(r"(\d{1,2}):(\d{2})", str(text or ""))
    return bool(match and int(match[1]) < 24 and int(match[2]) < 60)


def due(settings: BackupSettings, now: datetime, startup: bool = False) -> bool:
    if not settings.enabled:
        return False
    last = None
    if settings.lastRun:
        try:
            last = datetime.fromisoformat(settings.lastRun)
        except ValueError:
            last = None
    if settings.mode == "startup":
        return startup
    hour, minute = (int(part) for part in settings.time.split(":"))
    scheduled = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
    if now < scheduled:
        return False
    return last is None or last.replace(tzinfo=None) < scheduled.replace(tzinfo=None)


class BackupScheduler:
    """Checks once a minute; runs one backup when due, then prunes."""

    def __init__(
        self,
        settings: Any,
        data_dir: Path,
        clock: Callable[[], datetime] = datetime.now,
        on_result: Callable[[Path | None, Exception | None], None] | None = None,
    ) -> None:
        self.settings = settings
        self.data_dir = Path(data_dir)
        self.clock = clock
        self.on_result = on_result
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._lock = threading.Lock()

    def current(self) -> BackupSettings:
        return BackupSettings.from_launcher(self.settings.launcher)

    def save(self, value: BackupSettings) -> None:
        self.settings.update(**{BACKUP_SETTINGS_KEY: value.to_dict()})

    def run_now(self, prefix: str = AUTO_PREFIX) -> Path:
        with self._lock:
            value = self.current()
            folder = value.folder_path(self.data_dir)
            path = create_backup(
                self.data_dir,
                Path(self.settings.config_path),
                folder / backup_name(prefix, self.clock()),
            )
            if prefix == AUTO_PREFIX:
                value.lastRun = self.clock().isoformat(timespec="seconds")
                self.save(value)
                prune_backups(folder, value.retention)
            return path

    def check(self, startup: bool = False) -> Path | None:
        if not due(self.current(), self.clock(), startup):
            return None
        try:
            path = self.run_now()
        except Exception as error:  # noqa: BLE001 - reported to the UI/log
            logger.exception("Automatic backup failed")
            if self.on_result:
                self.on_result(None, error)
            return None
        if self.on_result:
            self.on_result(path, None)
        return path

    def start(self) -> None:
        if self._thread is not None:
            return

        def loop() -> None:
            self.check(startup=True)
            while not self._stop.wait(60):
                self.check()

        self._thread = threading.Thread(
            target=loop, name="zonetrading-backup", daemon=True
        )
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()


# -- export ---------------------------------------------------------------------------


@contextmanager
def _connect_ro(db_path: Path):
    db = sqlite3.connect(_ro_uri(db_path), uri=True, timeout=30)
    db.row_factory = sqlite3.Row
    try:
        yield db
    finally:
        db.close()


def _has_table(db: sqlite3.Connection, name: str) -> bool:
    return bool(
        db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)
        ).fetchone()
    )


def list_users(db_path: Path) -> list[dict[str, str]]:
    if not Path(db_path).is_file():
        return []
    with _connect_ro(db_path) as db:
        if not _has_table(db, "users"):
            return []
        return [
            {"id": row["id"], "email": row["email"]}
            for row in db.execute("SELECT id,email FROM users ORDER BY email")
        ]


def _owner_labels(db: sqlite3.Connection) -> dict[str, str]:
    labels = {}
    if _has_table(db, "users"):
        for row in db.execute("SELECT id,email FROM users"):
            labels[f"user:{row['id']}"] = row["email"]
    return labels


def export_documents(db_path: Path, emails: Iterable[str] | None = None) -> dict:
    """Workspaces, layout templates and account drawings per user (JSON)."""

    wanted = {email.lower() for email in emails} if emails else None
    users = []
    with _connect_ro(db_path) as db:
        for user in list_users(db_path):
            if wanted is not None and user["email"].lower() not in wanted:
                continue
            owner = f"user:{user['id']}"
            entry: dict[str, Any] = {
                "email": user["email"],
                "workspaces": [],
                "templates": [],
                "drawings": [],
            }
            for table, key in (
                ("workspace_records", "workspaces"),
                ("layout_templates", "templates"),
            ):
                if _has_table(db, table):
                    for row in db.execute(
                        f"SELECT * FROM {table} WHERE owner_id=? ORDER BY updated_at",
                        (owner,),
                    ):
                        entry[key].append(
                            {
                                "id": row["id"],
                                "revision": row["revision"],
                                "updatedAt": row["updated_at"],
                                "document": json.loads(row["payload"]),
                            }
                        )
            if _has_table(db, "account_symbol_drawings"):
                for row in db.execute(
                    "SELECT * FROM account_symbol_drawings WHERE user_id=? "
                    "ORDER BY symbol",
                    (user["id"],),
                ):
                    entry["drawings"].append(
                        {
                            "symbol": row["symbol"],
                            "revision": row["revision"],
                            "updatedAt": row["updated_at"],
                            "document": json.loads(row["payload"]),
                        }
                    )
            users.append(entry)
    return {
        "format": EXPORT_FORMAT,
        "formatVersion": FORMAT_VERSION,
        "kind": "documents",
        "appVersion": __version__,
        "exportedAt": datetime.now().astimezone().isoformat(timespec="seconds"),
        "users": users,
    }


JOURNAL_FIELDS = (
    "accountId",
    "positionId",
    "symbolName",
    "side",
    "entryPrice",
    "exitPrice",
    "pnl",
    "emotion",
    "rating",
    "tags",
    "notes",
)
HISTORY_FIELDS = (
    "id",
    "symbolName",
    "side",
    "quantity",
    "entryPrice",
    "exitPrice",
    "realizedPnl",
    "commission",
    "swap",
    "openedAt",
    "closedAt",
    "isPartialClose",
)


def _owner_filter(labels: dict[str, str], owner: str, emails) -> str | None:
    label = labels.get(owner, owner)
    if emails is not None and label.lower() not in emails:
        return None
    return label


def _csv_text(header: list[str], rows: list[list[Any]]) -> str:
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(header)
    writer.writerows(rows)
    return buffer.getvalue()


def export_journal_csv(db_path: Path, emails: Iterable[str] | None = None) -> str:
    wanted = {email.lower() for email in emails} if emails else None
    rows = []
    with _connect_ro(db_path) as db:
        labels = _owner_labels(db)
        if _has_table(db, "trading_journal"):
            for row in db.execute(
                "SELECT * FROM trading_journal ORDER BY owner_id, created_at"
            ):
                owner = _owner_filter(labels, row["owner_id"], wanted)
                if owner is None:
                    continue
                item = json.loads(row["payload"])
                values = []
                for name in JOURNAL_FIELDS:
                    value = item.get(name)
                    if name == "tags" and isinstance(value, list):
                        value = ";".join(str(tag) for tag in value)
                    values.append("" if value is None else value)
                rows.append([owner, row["id"], row["created_at"], *values])
    return _csv_text(["owner", "id", "createdAt", *JOURNAL_FIELDS], rows)


def export_trade_history_csv(db_path: Path, emails: Iterable[str] | None = None) -> str:
    """Closed paper trades (``paper_trading_accounts`` history).

    Live MT5 history is not stored by Core; it stays in the broker terminal.
    """

    wanted = {email.lower() for email in emails} if emails else None
    rows = []
    with _connect_ro(db_path) as db:
        labels = _owner_labels(db)
        if _has_table(db, "paper_trading_accounts"):
            for row in db.execute(
                "SELECT * FROM paper_trading_accounts ORDER BY owner_id"
            ):
                owner = _owner_filter(labels, row["owner_id"], wanted)
                if owner is None:
                    continue
                book = json.loads(row["payload"])
                for trade in book.get("history", []) if isinstance(book, dict) else []:
                    rows.append(
                        [owner]
                        + [
                            "" if trade.get(name) is None else trade.get(name)
                            for name in HISTORY_FIELDS
                        ]
                    )
    return _csv_text(["owner", *HISTORY_FIELDS], rows)


def news_events(news_dir: Path) -> list[dict[str, str]]:
    events = []
    for path in sorted(Path(news_dir).glob("*.json")):
        try:
            payload = json.loads(path.read_text("utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(payload, dict):
            continue
        for event in payload.get("events") or []:
            if isinstance(event, dict):
                events.append({"week": str(payload.get("week", path.stem)), **event})
    return events


def export_news(news_dir: Path, as_csv: bool) -> str:
    from BE.forex_factory_archive import FIELDS

    events = news_events(news_dir)
    if not as_csv:
        return json.dumps(
            {
                "format": EXPORT_FORMAT,
                "formatVersion": FORMAT_VERSION,
                "kind": "news",
                "events": events,
            },
            indent=2,
            ensure_ascii=False,
        )
    return _csv_text(
        ["week", *FIELDS],
        [[event.get(name, "") for name in ("week", *FIELDS)] for event in events],
    )


# -- import -----------------------------------------------------------------------------


@dataclass
class ImportUserPlan:
    email: str
    user_id: str | None
    workspaces: int = 0
    templates: int = 0
    drawing_symbols: int = 0
    drawings: int = 0


@dataclass
class ImportPlan:
    data: dict[str, Any]
    users: list[ImportUserPlan] = field(default_factory=list)

    @property
    def importable(self) -> list[ImportUserPlan]:
        return [user for user in self.users if user.user_id]


@dataclass
class ImportResult:
    workspaces: int = 0
    templates: int = 0
    drawings_added: int = 0
    drawings_skipped: int = 0
    skipped_users: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)


def read_export(path: Path, db_path: Path) -> ImportPlan:
    try:
        data = json.loads(Path(path).read_text("utf-8"))
    except (OSError, ValueError) as error:
        raise DataError("data.error.not_export", str(error)) from error
    if (
        not isinstance(data, dict)
        or data.get("format") != EXPORT_FORMAT
        or data.get("kind") != "documents"
        or not isinstance(data.get("users"), list)
    ):
        raise DataError("data.error.not_export")
    if int(data.get("formatVersion", 0)) > FORMAT_VERSION:
        raise DataError("data.error.newer_format")
    known = {user["email"].lower(): user["id"] for user in list_users(db_path)}
    plan = ImportPlan(data)
    for entry in data["users"]:
        if not isinstance(entry, dict) or not isinstance(entry.get("email"), str):
            continue
        drawings = [d for d in entry.get("drawings") or [] if isinstance(d, dict)]
        plan.users.append(
            ImportUserPlan(
                email=entry["email"],
                user_id=known.get(entry["email"].lower()),
                workspaces=len(entry.get("workspaces") or []),
                templates=len(entry.get("templates") or []),
                drawing_symbols=len(drawings),
                drawings=sum(
                    len((d.get("document") or {}).get("drawings") or [])
                    for d in drawings
                ),
            )
        )
    return plan


IMPORTED_SUFFIX = " (import)"


def _imported_name(document: dict[str, Any]) -> dict[str, Any]:
    document = dict(document)
    name = str(document.get("name") or "Imported").strip() or "Imported"
    if not name.endswith(IMPORTED_SUFFIX):
        name = name[: 100 - len(IMPORTED_SUFFIX)] + IMPORTED_SUFFIX
    document["name"] = name
    return document


def apply_import(plan: ImportPlan) -> ImportResult:
    """Create new records through Core; drawings are added, never replaced."""

    from fastapi import HTTPException

    from BE import account_drawings, workspace_storage
    from BE.workspace_models import TemplateDocument, WorkspaceDocument

    result = ImportResult()
    by_email = {user.email.lower(): user for user in plan.users}
    for entry in plan.data["users"]:
        if not isinstance(entry, dict) or not isinstance(entry.get("email"), str):
            continue
        target = by_email.get(entry["email"].lower())
        if target is None or not target.user_id:
            result.skipped_users.append(str(entry.get("email")))
            continue
        owner = f"user:{target.user_id}"
        for table, key, model in (
            ("workspace_records", "workspaces", WorkspaceDocument),
            ("layout_templates", "templates", TemplateDocument),
        ):
            for record in entry.get(key) or []:
                try:
                    document = model.model_validate(
                        _imported_name(record.get("document") or {})
                    ).model_dump()
                    workspace_storage.save_record(
                        table, owner, str(uuid.uuid4()), 0, document
                    )
                    setattr(result, key, getattr(result, key) + 1)
                except (HTTPException, ValueError, TypeError, AttributeError) as error:
                    detail = getattr(error, "detail", None) or type(error).__name__
                    result.errors.append(f"{entry['email']} {key}: {detail}")
        for item in entry.get("drawings") or []:
            try:
                symbol = account_drawings.drawing_symbol(str(item.get("symbol", "")))
                incoming = account_drawings.DrawingDocument.model_validate(
                    item.get("document") or {}
                ).model_dump()["drawings"]
                with workspace_storage.connection() as db:
                    account_drawings.ensure_table(db)
                    db.execute("BEGIN IMMEDIATE")
                    row = account_drawings.initialize_symbol(db, target.user_id, symbol)
                    current = json.loads(row["payload"])
                    existing = {
                        drawing.get("id")
                        for drawing in current.get("drawings", [])
                        if isinstance(drawing, dict)
                    }
                    added = [d for d in incoming if d.get("id") not in existing]
                    result.drawings_skipped += len(incoming) - len(added)
                    if not added:
                        continue
                    document = account_drawings.DrawingDocument.model_validate(
                        {**current, "drawings": current.get("drawings", []) + added}
                    )
                    db.execute(
                        "UPDATE account_symbol_drawings SET revision=?,payload=?,"
                        "updated_at=? WHERE user_id=? AND symbol=? AND revision=?",
                        (
                            row["revision"] + 1,
                            document.model_dump_json(),
                            datetime.now().astimezone().isoformat(),
                            target.user_id,
                            symbol,
                            row["revision"],
                        ),
                    )
                    result.drawings_added += len(added)
            except (HTTPException, ValueError, TypeError, AttributeError) as error:
                detail = getattr(error, "detail", None) or type(error).__name__
                result.errors.append(f"{entry['email']} drawings: {detail}")
    logger.info(
        "Import: %d workspaces, %d templates, %d drawings added (%d existing); "
        "%d users skipped",
        result.workspaces,
        result.templates,
        result.drawings_added,
        result.drawings_skipped,
        len(result.skipped_users),
    )
    return result


def write_text(path: Path, text: str) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8-sig" if path.suffix == ".csv" else "utf-8")
    return path


def timestamp() -> str:
    return time.strftime("%Y%m%d-%H%M%S")


__all__ = [
    "BackupPreview",
    "BackupScheduler",
    "BackupSettings",
    "DataError",
    "apply_import",
    "create_backup",
    "export_documents",
    "export_journal_csv",
    "export_news",
    "export_trade_history_csv",
    "prune_backups",
    "read_backup",
    "read_export",
    "restore_backup",
    "strip_secrets",
]
