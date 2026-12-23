"""Bounded on-disk archive of published Forex Factory calendar weeks.

Every successful current-week feed is stored as one JSON file per source week, so a
week that has become the past can still be served when forexfactory.com cannot be
reached. Only public calendar fields are written: never request, user or key data.
"""

from __future__ import annotations

import json
import logging
import os
import re
import tempfile
import threading
import time
from contextlib import suppress
from datetime import date, timedelta
from pathlib import Path
from typing import Any

from BE import runtime_config

logger = logging.getLogger("MT5_Bridge")

ARCHIVE_ENV = "ZONETRADING_NEWS_ARCHIVE_DIR"
RETENTION_WEEKS = 105  # about two years of source weeks
MAX_EVENTS_PER_WEEK = 2000
MAX_FIELD_LENGTH = 500
FIELDS = ("title", "country", "date", "impact", "forecast", "previous", "actual", "url")
_WEEK_FILE = re.compile(r"^(\d{4}-\d{2}-\d{2})\.json$")
_lock = threading.Lock()


def archive_dir() -> Path:
    """Runtime data beside the Core databases; tests point this at a temporary dir."""
    configured = os.getenv(ARCHIVE_ENV, "").strip()
    if configured:
        return Path(configured)
    return runtime_config.news_archive_dir()


def _week_path(directory: Path, week: date) -> Path:
    return directory / f"{week.isoformat()}.json"


def _clean(events: Any) -> list[dict[str, str]]:
    if not isinstance(events, list):
        return []
    result = []
    for event in events[:MAX_EVENTS_PER_WEEK]:
        if not isinstance(event, dict):
            continue
        cleaned = {
            field: str(event[field])[:MAX_FIELD_LENGTH]
            for field in FIELDS
            if event.get(field) not in (None, "")
        }
        if cleaned.get("title") and cleaned.get("date"):
            result.append(cleaned)
    return result


def _event_key(event: dict[str, str]) -> tuple[str, str, str]:
    return event.get("date", ""), event.get("country", ""), event.get("title", "")


def merge_events(
    previous: list[dict[str, str]], latest: list[dict[str, str]]
) -> list[dict[str, str]]:
    """The newest snapshot defines the week; it keeps values only older copies had."""
    if not latest:
        return previous
    older = {_event_key(event): event for event in previous}
    return [{**older.get(_event_key(event), {}), **event} for event in latest]


def _read(directory: Path, week: date) -> list[dict[str, str]] | None:
    try:
        payload = json.loads(_week_path(directory, week).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as error:
        logger.warning("Ignoring unreadable news archive week %s: %s", week, error)
        return None
    if not isinstance(payload, dict) or payload.get("week") != week.isoformat():
        return None
    return _clean(payload.get("events")) or None


def read_week(week: date) -> list[dict[str, str]] | None:
    return _read(archive_dir(), week)


def store_week(week: date, events: Any, current_week: date) -> None:
    """Merge one feed week into the archive; failures never affect the response."""
    oldest = current_week - timedelta(weeks=RETENTION_WEEKS)
    if not oldest < week <= current_week + timedelta(weeks=1):
        return
    cleaned = _clean(events)
    if not cleaned:
        return
    directory = archive_dir()
    temporary = None
    with _lock:
        try:
            directory.mkdir(parents=True, exist_ok=True)
            merged = merge_events(_read(directory, week) or [], cleaned)
            payload = {"version": 1, "week": week.isoformat(), "events": merged}
            handle, temporary = tempfile.mkstemp(
                dir=directory, prefix=".", suffix=".tmp"
            )
            with os.fdopen(handle, "w", encoding="utf-8") as file:
                json.dump(payload, file, ensure_ascii=False, separators=(",", ":"))
            os.replace(temporary, _week_path(directory, week))
            temporary = None
            _prune(directory, current_week)
        except OSError as error:
            logger.warning("Could not archive news week %s: %s", week, error)
        finally:
            if temporary:
                with suppress(OSError):
                    os.remove(temporary)


def _prune(directory: Path, current_week: date) -> None:
    oldest = current_week - timedelta(weeks=RETENTION_WEEKS)
    newest = current_week + timedelta(weeks=1)
    weeks: list[tuple[date, Path]] = []
    for path in directory.iterdir():
        match = _WEEK_FILE.match(path.name)
        if not match:
            if path.name.endswith(".tmp") and _older_than(path, 3600):
                with suppress(OSError):
                    path.unlink()
            continue
        try:
            week = date.fromisoformat(match[1])
        except ValueError:
            continue
        if oldest < week <= newest:
            weeks.append((week, path))
        else:
            with suppress(OSError):
                path.unlink()
    for _, path in sorted(weeks)[: max(0, len(weeks) - RETENTION_WEEKS - 1)]:
        with suppress(OSError):
            path.unlink()


def _older_than(path: Path, seconds: float) -> bool:
    try:
        return time.time() - path.stat().st_mtime > seconds
    except OSError:
        return False
