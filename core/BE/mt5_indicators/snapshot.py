"""Snapshots written by the bridge script (``out/<sub>.dat``).

Layout, little-endian: int32 magic ``ZTB1``, int32 version, int64 sequence,
int32 window, int32 bars, int32 buffers, int32 objects flag, int64[bars] bar
open times, float64[buffers * bars] values (buffer-major, oldest bar first;
``EMPTY_VALUE`` = DBL_MAX), then, when the flag is set, int32 length and that
many UTF-8 bytes of ``{"objects": [...], "comment": "..."}``.
"""

from __future__ import annotations

import json
import math
import struct
from array import array
from dataclasses import dataclass, field
from typing import Any

MAGIC = 0x3142545A
HEADER = struct.Struct("<iiqiiii")
EMPTY_LIMIT = 1e300


class SnapshotError(ValueError):
    pass


@dataclass
class Snapshot:
    seq: int
    window: int
    times: list[int]
    buffers: list[list[float | None]]
    objects: list[dict[str, Any]] | None = None
    comment: str | None = None
    extra: dict[str, Any] = field(default_factory=dict)


def _clean(value: float) -> float | None:
    if not math.isfinite(value) or abs(value) >= EMPTY_LIMIT:
        return None
    return value


def parse_snapshot(data: bytes) -> Snapshot:
    if len(data) < HEADER.size:
        raise SnapshotError("short")
    magic, version, seq, window, bars, buffers, flag = HEADER.unpack_from(data, 0)
    if magic != MAGIC or version != 1:
        raise SnapshotError("format")
    if bars < 0 or buffers < 0 or bars > 50_000 or buffers > 512:
        raise SnapshotError("size")
    offset = HEADER.size
    end = offset + bars * 8 + bars * buffers * 8
    if len(data) < end:
        raise SnapshotError("truncated")
    times = array("q")
    times.frombytes(data[offset : offset + bars * 8])
    offset += bars * 8
    values = array("d")
    values.frombytes(data[offset:end])
    offset = end
    columns = [
        [_clean(value) for value in values[index * bars : (index + 1) * bars]]
        for index in range(buffers)
    ]
    snapshot = Snapshot(seq=seq, window=window, times=list(times), buffers=columns)
    if flag:
        if len(data) < offset + 4:
            raise SnapshotError("truncated")
        (size,) = struct.unpack_from("<i", data, offset)
        offset += 4
        if size < 0 or len(data) < offset + size:
            raise SnapshotError("truncated")
        try:
            body = json.loads(data[offset : offset + size].decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise SnapshotError("objects") from error
        objects = body.get("objects") if isinstance(body, dict) else None
        snapshot.objects = objects if isinstance(objects, list) else []
        comment = body.get("comment") if isinstance(body, dict) else ""
        snapshot.comment = comment if isinstance(comment, str) else ""
    return snapshot


def build_snapshot(
    seq: int,
    window: int,
    times: list[int],
    buffers: list[list[float | None]],
    objects: list[dict[str, Any]] | None = None,
    comment: str = "",
) -> bytes:
    """The bridge's format (used by tests and the fake bridge)."""

    data = HEADER.pack(
        MAGIC, 1, seq, window, len(times), len(buffers), 1 if objects is not None else 0
    )
    data += array("q", times).tobytes()
    flat = array("d")
    for column in buffers:
        flat.extend(
            1.7976931348623157e308 if value is None else value for value in column
        )
    data += flat.tobytes()
    if objects is not None:
        body = json.dumps({"objects": objects, "comment": comment}).encode("utf-8")
        data += struct.pack("<i", len(body)) + body
    return data


def first_difference(old: Snapshot | None, new: Snapshot) -> int:
    """Index of the first bar whose time or any value changed (0 = everything)."""

    if old is None or len(old.buffers) != len(new.buffers) or not old.times:
        return 0
    offsets = {time: index for index, time in enumerate(old.times)}
    start = offsets.get(new.times[0]) if new.times else None
    if start is None:
        return 0
    for index, time in enumerate(new.times):
        old_index = start + index
        if old_index >= len(old.times) or old.times[old_index] != time:
            return index
        for column, previous in zip(new.buffers, old.buffers):
            if column[index] != previous[old_index]:
                return index
    return len(new.times)
