"""Bridge between ``BE.market_data`` providers and ``zonetrading_sdk.ohlc.OhlcMerger``.

Provides canonical UTC timestamp normalization, ascending sort, timestamp
deduplication, reconnect backfill merging, and gap diagnostics across Binance,
VN-Stock, and MT5 market data providers.

When ``ZONETRADING_SDK_ENABLED=0`` (``is_sdk_enabled() == False``), all helpers
fall back cleanly without touching ``OhlcMerger`` so legacy routes and tests
remain 100% unaffected.
"""

from __future__ import annotations

import math
import re
from collections.abc import Sequence
from datetime import datetime, timezone
from typing import Any

from zonetrading_sdk.fallback import is_sdk_enabled
from zonetrading_sdk.ohlc.merger import MarketType, OhlcMerger
from zonetrading_sdk.ohlc.models import CanonicalBar, normalize_timeframe

_ISO_UTC = timezone.utc
_TF_PATTERN = re.compile(r"^(\d+)([smhdw])$")
_UNIT_SECONDS = {"s": 1, "m": 60, "h": 3600, "d": 86400, "w": 604800}
_BASE_KEYS = frozenset({"time", "timestamp", "open", "high", "low", "close", "volume"})


def _iso(seconds: int) -> str:
    return datetime.fromtimestamp(seconds, tz=_ISO_UTC).isoformat()


def _infer_market(source: str) -> MarketType:
    lowered = (source or "").strip().lower()
    if any(token in lowered for token in ("vn", "dnse", "hose", "hnx")):
        return "vn-stock"
    if any(token in lowered for token in ("mt5", "fx", "forex")):
        return "fx"
    return "crypto"


def _safe_timeframe(timeframe: str) -> str:
    try:
        return normalize_timeframe(timeframe)
    except ValueError:
        return str(timeframe).strip().lower()


def _parse_step_seconds(timeframe: str) -> int | None:
    match = _TF_PATTERN.match(str(timeframe).strip().lower())
    if not match:
        return None
    count = int(match.group(1))
    unit = _UNIT_SECONDS.get(match.group(2))
    return count * unit if unit and count > 0 else None


def _extract_raw_timestamp(candle: dict[str, Any]) -> int | float | None:
    for key in ("time", "timeSec", "timeMs"):
        value = candle.get(key)
        if value is not None and not isinstance(value, bool) and isinstance(value, (int, float)):
            return value
    return None


def _candle_to_canonical(
    candle: dict[str, Any],
    *,
    source: str,
    timeframe: str,
) -> tuple[CanonicalBar, dict[str, Any]] | None:
    if not isinstance(candle, dict):
        return None
    raw_ts = _extract_raw_timestamp(candle)
    if raw_ts is None:
        return None
    try:
        time_sec = OhlcMerger.normalize_broker_timestamp(raw_ts, offset_seconds=0, dst_mode="none")
        o = float(candle["open"])
        h = float(candle["high"])
        l = float(candle["low"])
        c = float(candle["close"])
        v = float(candle.get("volume", 0.0) or 0.0)
    except (KeyError, TypeError, ValueError):
        return None
    if not all(math.isfinite(val) for val in (o, h, l, c, v)):
        return None

    canon_high = max(o, h, l, c)
    canon_low = min(o, h, l, c)
    canon_vol = max(0.0, v)
    closed = bool(candle.get("closed", True))

    bar = CanonicalBar(
        time_sec=time_sec,
        open=o,
        high=canon_high,
        low=canon_low,
        close=c,
        volume=canon_vol,
        source=source,
        timeframe=_safe_timeframe(timeframe),
        closed=closed,
    )
    extra = {k: val for k, val in candle.items() if k not in _BASE_KEYS and k not in ("timeSec", "timeMs")}
    return bar, extra


def _canonical_to_candle(bar: CanonicalBar, extra: dict[str, Any] | None = None) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if extra:
        out.update(extra)
    out["time"] = int(bar.time_sec)
    out["timestamp"] = _iso(int(bar.time_sec))
    out["open"] = float(bar.open)
    out["high"] = float(bar.high)
    out["low"] = float(bar.low)
    out["close"] = float(bar.close)
    out["volume"] = float(bar.volume)
    if "closed" in out:
        out["closed"] = bool(bar.closed)
    return out


def _convert_sequence(
    candles: Sequence[dict[str, Any]],
    *,
    source: str,
    timeframe: str,
) -> tuple[list[CanonicalBar], dict[int, dict[str, Any]]]:
    bars: list[CanonicalBar] = []
    extras: dict[int, dict[str, Any]] = {}
    for item in candles:
        converted = _candle_to_canonical(item, source=source, timeframe=timeframe)
        if converted is None:
            continue
        bar, extra = converted
        bars.append(bar)
        if extra:
            extras[bar.time_sec] = extra
    return bars, extras


def normalize_candles(
    candles: Sequence[dict[str, Any]],
    *,
    source: str,
    timeframe: str,
) -> list[dict[str, Any]]:
    """Normalize provider candles to UTC epoch seconds, sorted ascending & deduplicated.

    When ``ZONETRADING_SDK_ENABLED=0``, returns ``list(candles)`` unchanged.
    """

    if not is_sdk_enabled():
        return list(candles)
    if not candles:
        return []

    bars, extras = _convert_sequence(candles, source=source, timeframe=timeframe)
    if not bars:
        return []
    merged = OhlcMerger.merge_bars([], bars)
    return [_canonical_to_candle(bar, extras.get(bar.time_sec)) for bar in merged]


def merge_backfill_candles(
    existing: Sequence[dict[str, Any]],
    incoming: Sequence[dict[str, Any]],
    *,
    source: str,
    timeframe: str,
) -> list[dict[str, Any]]:
    """Merge existing and incoming backfill candles with zero duplicates.

    When ``ZONETRADING_SDK_ENABLED=0``, falls back to basic timestamp dedupe/sort
    without touching ``OhlcMerger``.
    """

    if not is_sdk_enabled():
        by_time: dict[int, dict[str, Any]] = {}
        for item in existing:
            if isinstance(item, dict) and "time" in item:
                by_time[int(item["time"])] = dict(item)
        for item in incoming:
            if isinstance(item, dict) and "time" in item:
                by_time[int(item["time"])] = dict(item)
        return [by_time[ts] for ts in sorted(by_time)]

    existing_bars, existing_extras = _convert_sequence(existing, source=source, timeframe=timeframe)
    incoming_bars, incoming_extras = _convert_sequence(incoming, source=source, timeframe=timeframe)
    if not existing_bars and not incoming_bars:
        return []

    merged = OhlcMerger.merge_bars(existing_bars, incoming_bars)
    merged_extras = {**existing_extras, **incoming_extras}
    return [_canonical_to_candle(bar, merged_extras.get(bar.time_sec)) for bar in merged]


def detect_candle_gaps(
    candles: Sequence[dict[str, Any]],
    *,
    timeframe: str,
    source: str = "",
) -> list[dict[str, Any]]:
    """Detect missing bar intervals using ``OhlcMerger.detect_gaps``.

    When ``ZONETRADING_SDK_ENABLED=0``, returns an empty list.
    """

    if not is_sdk_enabled() or len(candles) < 2:
        return []

    bars, _ = _convert_sequence(candles, source=source, timeframe=timeframe)
    if len(bars) < 2:
        return []

    market = _infer_market(source)
    try:
        return list(OhlcMerger.detect_gaps(bars, timeframe, market=market))
    except ValueError:
        step = _parse_step_seconds(timeframe)
        if step is None:
            return []
        ordered = sorted({b.time_sec for b in bars})
        gaps: list[dict[str, Any]] = []
        for idx in range(len(ordered) - 1):
            diff = ordered[idx + 1] - ordered[idx]
            if diff > step:
                missing = (diff // step) - 1
                if missing > 0:
                    gaps.append(
                        {
                            "fromSec": ordered[idx] + step,
                            "toSec": ordered[idx] + step * (missing + 1),
                            "missingBars": missing,
                        }
                    )
        return gaps


detect_gaps = detect_candle_gaps

__all__ = [
    "normalize_candles",
    "merge_backfill_candles",
    "detect_candle_gaps",
    "detect_gaps",
]
