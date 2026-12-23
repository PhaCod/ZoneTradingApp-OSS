"""Price-level order flow from executed trades, or explicitly labelled quote ticks."""
from math import isfinite
from typing import Any


def _number(row: Any, key: str) -> float:
    try:
        value = float(row[key])
        return value if isfinite(value) else 0.0
    except (KeyError, IndexError, ValueError, TypeError):
        return 0.0


def _trade(row: Any) -> bool:
    return (_number(row, "last") > 0
            and max(_number(row, "volume_real"), _number(row, "volume")) > 0
            and int(_number(row, "flags")) & (8 | 16 | 32 | 64) != 0)


def aggregate_footprint(rows: Any, step: float, from_ms: int, to_ms: int) -> dict[str, Any]:
    if not isfinite(step) or step <= 0:
        raise ValueError("Price step must be positive")
    # A quote may retain last/volume from an earlier trade. Its flags must
    # actually identify a trade event before counting executed volume again.
    trades = any(from_ms <= int(row["time_msc"]) < to_ms and _trade(row) for row in rows)
    levels: dict[int, list[float]] = {}
    previous_price = 0.0
    previous_side = 0
    count = 0
    for row in rows:
        stamp = int(row["time_msc"])
        if stamp >= to_ms:
            continue
        bid, ask = _number(row, "bid"), _number(row, "ask")
        if trades:
            if not _trade(row):
                continue
            price = _number(row, "last")
            weight = _number(row, "volume_real") or _number(row, "volume")
            flags = int(_number(row, "flags"))
            flags_side = flags & (32 | 64)
            if flags_side:
                side = 1 if flags_side == 32 else -1 if flags_side == 64 else 0
            elif ask > 0 and price >= ask:
                side = 1
            elif bid > 0 and price <= bid:
                side = -1
            else:
                side = (1 if price > previous_price else -1 if price < previous_price else previous_side) if previous_price else 0
            reference = price
        else:
            if bid <= 0:
                continue
            price, weight = bid, 1.0
            reference = (bid + ask) / 2 if ask >= bid else bid
            side = (1 if reference > previous_price else -1 if reference < previous_price else previous_side) if previous_price else 0
        previous_price, previous_side = reference, side
        # Pre-range quotes only seed the tick rule; never enter the profile.
        if stamp < from_ms:
            continue
        index = int(price / step + 0.5)
        cell = levels.setdefault(index, [0.0, 0.0, 0.0])
        cell[1 if side > 0 else 0 if side < 0 else 2] += weight
        count += 1
    return {"from": from_ms, "to": to_ms, "step": step,
            "source": "trades" if trades else "quote-ticks" if count else "empty",
            "count": count,
            "rows": [{"price": round(index * step, 10), "sell": cell[0], "buy": cell[1], "neutral": cell[2]}
                     for index, cell in sorted(levels.items())]}
