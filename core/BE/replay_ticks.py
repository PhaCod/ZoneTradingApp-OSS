"""Tick serialization shared by range loading and precise replay navigation."""
from typing import Any


def serialize_ticks(rows: Any, from_ms: int, to_ms: int) -> list[dict[str, Any]]:
    result = []
    previous_ms = -1
    sequence = 0
    for row in rows:
        timestamp = int(row["time_msc"])
        if not from_ms <= timestamp < to_ms or float(row["bid"]) <= 0:
            continue
        sequence = sequence + 1 if timestamp == previous_ms else 0
        previous_ms = timestamp
        result.append({
            "timeMs": timestamp,
            "sequence": sequence,
            "bid": float(row["bid"]),
            "ask": float(row["ask"]),
            "last": float(row["last"]),
            "volume": float(row["volume"]),
        })
    return result


def adjacent_tick(ticks: list[dict[str, Any]], at_ms: int, direction: int,
                  sequence: int | None) -> dict[str, Any] | None:
    candidates = ticks if direction == 1 else reversed(ticks)
    for tick in candidates:
        delta = tick["timeMs"] - at_ms
        if delta == 0 and sequence is not None:
            delta = tick["sequence"] - sequence
        if delta * direction > 0:
            return tick
    return None
