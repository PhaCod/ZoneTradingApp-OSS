"""Build real sub-minute OHLCV from broker bid ticks, without filling gaps."""
from math import isfinite
from typing import Any

SECOND_TIMEFRAMES = {"1s": 1, "5s": 5, "15s": 15, "30s": 30}


def aggregate_tick_candles(rows: Any, seconds: int, from_ms: int, to_ms: int) -> list[dict[str, Any]]:
    candles: dict[int, dict[str, Any]] = {}
    for tick in rows:
        timestamp = int(tick["time_msc"])
        price = float(tick["bid"])
        if not from_ms <= timestamp < to_ms or not isfinite(price) or price <= 0:
            continue
        bucket = timestamp // (seconds * 1000) * seconds
        bar = candles.get(bucket)
        if bar is None:
            candles[bucket] = {"time": bucket, "open": price, "high": price,
                               "low": price, "close": price, "volume": 1}
        else:
            bar["high"] = max(bar["high"], price)
            bar["low"] = min(bar["low"], price)
            bar["close"] = price
            bar["volume"] += 1
    return [candles[key] for key in sorted(candles)]
