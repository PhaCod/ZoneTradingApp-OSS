"""Uploaded MT5 indicators (.ex5), stored once by content hash per Core.

Each item keeps the compiled file, the owners (account emails) who uploaded it
and, once the bridge has loaded it, the template the terminal saved with its
default inputs and plot styles. Files are never executed by Core itself; the
bridge loads them as indicators (MQL5 forbids trade functions in indicators).
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import threading
import time
from pathlib import Path
from typing import Any

MAX_BYTES = 16 * 1024 * 1024
DIRECTORY_ENV = "ZONETRADING_MT5_INDICATORS_DIR"
ITEM_ID = re.compile(r"^[a-f0-9]{16}$")
_lock = threading.RLock()


class LibraryError(ValueError):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def root() -> Path:
    configured = os.getenv(DIRECTORY_ENV)
    if configured:
        return Path(configured)
    users = os.getenv("OPENCHARTS_USERS_DB")
    folder = Path(users).parent if users else Path(__file__).resolve().parent.parent
    return folder / "mt5-indicators"


def clean_name(name: str) -> str:
    stem = Path(name.replace("\\", "/")).name
    if stem.lower().endswith(".ex5"):
        stem = stem[:-4]
    stem = re.sub(r"[\x00-\x1f<>:\"/\\|?*]", "", stem).strip(" .")
    return stem[:120] or "Indicator"


def _folder(item_id: str) -> Path:
    if not ITEM_ID.match(item_id):
        raise LibraryError("unknown_indicator")
    return root() / item_id


def _read_meta(item_id: str) -> dict[str, Any] | None:
    path = _folder(item_id) / "meta.json"
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


def _write_meta(item_id: str, meta: dict[str, Any]) -> None:
    path = _folder(item_id) / "meta.json"
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, path)


def public(meta: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": meta["id"],
        "name": meta["name"],
        "size": meta["size"],
        "uploadedAt": meta["uploadedAt"],
        "discovered": bool(meta.get("discovered")),
    }


def add(owner: str, filename: str, data: bytes) -> dict[str, Any]:
    if not filename.lower().endswith(".ex5"):
        raise LibraryError("not_ex5")
    if not data or len(data) > MAX_BYTES:
        raise LibraryError("file_size")
    digest = hashlib.sha256(data).hexdigest()
    item_id = digest[:16]
    owner = owner.strip().casefold()
    with _lock:
        folder = _folder(item_id)
        folder.mkdir(parents=True, exist_ok=True)
        meta = _read_meta(item_id)
        if meta is None:
            (folder / "indicator.ex5").write_bytes(data)
            meta = {
                "id": item_id,
                "sha256": digest,
                "name": clean_name(filename),
                "size": len(data),
                "uploadedAt": int(time.time()),
                "owners": [],
            }
        if owner not in meta["owners"]:
            meta["owners"].append(owner)
        _write_meta(item_id, meta)
    return public(meta)


def items(owner: str) -> list[dict[str, Any]]:
    owner = owner.strip().casefold()
    base = root()
    if not base.is_dir():
        return []
    found = []
    for folder in base.iterdir():
        if folder.is_dir() and ITEM_ID.match(folder.name):
            meta = _read_meta(folder.name)
            if meta and owner in meta.get("owners", []):
                found.append(public(meta))
    return sorted(found, key=lambda item: item["name"].casefold())


def owned(owner: str, item_id: str) -> dict[str, Any]:
    meta = _read_meta(item_id)
    if not meta or owner.strip().casefold() not in meta.get("owners", []):
        raise LibraryError("unknown_indicator")
    return meta


def remove(owner: str, item_id: str) -> None:
    owner = owner.strip().casefold()
    with _lock:
        meta = owned(owner, item_id)
        meta["owners"] = [item for item in meta["owners"] if item != owner]
        if meta["owners"]:
            _write_meta(item_id, meta)
        else:
            shutil.rmtree(_folder(item_id), ignore_errors=True)


def all_ids() -> list[str]:
    """Every stored indicator (any owner), for installing into a terminal."""

    base = root()
    if not base.is_dir():
        return []
    return sorted(
        item.name
        for item in base.iterdir()
        if item.is_dir() and (item / "indicator.ex5").is_file()
    )


def ex5_path(item_id: str) -> Path:
    return _folder(item_id) / "indicator.ex5"


def default_template(item_id: str) -> str | None:
    try:
        return (_folder(item_id) / "default.tpl").read_text(encoding="utf-8")
    except OSError:
        return None


def store_default_template(item_id: str, text: str) -> None:
    with _lock:
        meta = _read_meta(item_id)
        if meta is None:
            return
        path = _folder(item_id) / "default.tpl"
        tmp = path.with_suffix(".tmp")
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, path)
        meta["discovered"] = True
        _write_meta(item_id, meta)
