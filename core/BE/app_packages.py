"""Windows and phone apps that already know this host.

The apps are built once. A copy for one host only adds its address: behind the Setup
program's own content, which Setup reads and writes beside the installed app
(``frontend/scripts/app.iss``), and as one extra entry in the APK's signing block, the place
Android leaves for such notes, so the signature stays valid.

The connector is the same Setup program, told to install the connector alone.
"""

from __future__ import annotations

import os
import struct
import sys
import threading
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request, Response

TEMPLATES_ENV = "ZONETRADING_APP_TEMPLATES"
PUBLIC_URL_ENV = "ZONETRADING_PUBLIC_URL"
SETUP_MARK = b"ZTHOSTNOTE01"  # Setup looks for it at its very end
SETUP_NOTE = 512  # bytes before the mark, filled with spaces
APK_NOTE = 0x5A544853  # "ZTHS"; the Android app looks for the same number
APK_MAGIC = b"APK Sig Block 42"
NAMES = {
    "windows": "ZoneTrading-Setup.exe",
    "connector": "ZoneTrading-Connector-Setup.exe",
    "android": "ZoneTrading.apk",
}
TYPES = {
    "windows": "application/octet-stream",
    "connector": "application/octet-stream",
    "android": "application/vnd.android.package-archive",
}

router = APIRouter(prefix="/api/apps", tags=["apps"])
_made: dict[str, tuple[tuple[str, int], bytes]] = {}
_making = threading.Lock()


class PackageError(RuntimeError):
    """The app to copy is missing or not what it should be."""


def templates() -> Path:
    chosen = os.getenv(TEMPLATES_ENV, "").strip()
    if chosen:
        return Path(chosen)
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent.parent / "apps"
    return Path(__file__).resolve().parents[2] / "frontend" / "target" / "apps"


def template(platform: str) -> Path | None:
    root = templates()
    path = {
        "windows": root / "windows" / "ZoneTradingSetup.exe",
        "connector": root / "windows" / "ZoneTradingSetup.exe",
        "android": root / "android" / "ZoneTrading.apk",
    }.get(platform)
    return path if path is not None and path.is_file() else None


def available() -> dict[str, bool]:
    return {name: template(name) is not None for name in NAMES}


def clean_address(address: str) -> str:
    parts = urlsplit(address.strip())
    if parts.scheme not in ("http", "https") or not parts.hostname or parts.username:
        raise PackageError("bad_address")
    return f"{parts.scheme}://{parts.netloc}"


def note_in_setup(program: bytes, address: str, part: str) -> bytes:
    """``program`` with the host's address and what to install ("app" or "connector")."""

    note = f"{address}\n{part}\n".encode("ascii")
    if len(note) > SETUP_NOTE:
        raise PackageError("bad_address")
    if program.endswith(SETUP_MARK):
        program = program[: -len(SETUP_MARK) - SETUP_NOTE]
    return program + note.ljust(SETUP_NOTE) + SETUP_MARK


def note_in_apk(apk: bytes, note: bytes) -> bytes:
    """``apk`` with ``note`` in its signing block (one note, the last one wins)."""

    end = apk.rfind(b"PK\x05\x06")
    if end < 0:
        raise PackageError("not_an_apk")
    directory = struct.unpack_from("<I", apk, end + 16)[0]
    if apk[directory - 16 : directory] != APK_MAGIC:
        raise PackageError("not_signed")
    size = struct.unpack_from("<Q", apk, directory - 24)[0]
    start = directory - size - 8
    if start < 0 or struct.unpack_from("<Q", apk, start)[0] != size:
        raise PackageError("not_signed")
    kept, at, stop = b"", start + 8, directory - 24
    while at < stop:
        length, kind = struct.unpack_from("<QI", apk, at)
        if length < 4 or at + 8 + length > stop:
            raise PackageError("not_signed")
        if kind != APK_NOTE:
            kept += apk[at : at + 8 + length]
        at += 8 + length
    pairs = kept + struct.pack("<QI", len(note) + 4, APK_NOTE) + note
    size = struct.pack("<Q", len(pairs) + 24)
    block = size + pairs + size + APK_MAGIC
    tail = bytearray(apk[directory:])
    struct.pack_into("<I", tail, end - directory + 16, start + len(block))
    return apk[:start] + block + bytes(tail)


def make(platform: str, address: str) -> bytes:
    """The app for ``platform`` that opens this address. The last copy is kept."""

    source = template(platform)
    if source is None:
        raise PackageError("missing")
    address = clean_address(address)
    key = (address, source.stat().st_mtime_ns)
    with _making:
        kept = _made.get(platform)
        if kept is None or kept[0] != key:
            content = source.read_bytes()
            if platform == "android":
                content = note_in_apk(content, address.encode())
            else:
                part = "app" if platform == "windows" else "connector"
                content = note_in_setup(content, address, part)
            kept = _made[platform] = (key, content)
        return kept[1]


@router.get("")
def apps() -> dict[str, bool]:
    return available()


@router.get("/{platform}")
def download(platform: str, request: Request) -> Response:
    address = os.getenv(PUBLIC_URL_ENV, "").strip() or str(request.base_url)
    try:
        content = make(platform, address)
    except PackageError as error:
        raise HTTPException(
            404, {"code": "app_missing", "message": "This host has no such app yet."}
        ) from error
    return Response(
        content,
        media_type=TYPES[platform],
        headers={
            "Content-Disposition": f'attachment; filename="{NAMES[platform]}"',
            "Cache-Control": "no-store",
        },
    )
