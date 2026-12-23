"""Unified OHLC timestamp normalization, bucketing, tick merging, backfill, and gap detection."""

from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from zonetrading_sdk.ohlc.models import (
    CanonicalBar,
    normalize_timeframe,
    timeframe_to_seconds,
)

DstMode = Literal["none", "ny-close", "eu"]
MarketType = Literal["crypto", "fx", "vn-stock"]

_MIN_UTC_OFFSET_SECONDS = -12 * 3600
_MAX_UTC_OFFSET_SECONDS = 14 * 3600
_MS_THRESHOLD = 1e11
_NY_CLOSE_DEFAULT_BASE_OFFSET = 2 * 3600  # GMT+2 winter / GMT+3 US-DST summer

# VN-Stock trading sessions in Asia/Ho_Chi_Minh (seconds since local midnight)
_VN_MORNING_START = 9 * 3600  # 09:00 ICT
_VN_MORNING_END = 11 * 3600 + 30 * 60  # 11:30 ICT
_VN_AFTERNOON_START = 13 * 3600  # 13:00 ICT
_VN_AFTERNOON_END = 15 * 3600  # 15:00 ICT


def _load_tz(name: str, fallback_offset_hours: int) -> ZoneInfo | timezone:
    try:
        return ZoneInfo(name)
    except ZoneInfoNotFoundError:
        return timezone(timedelta(hours=fallback_offset_hours))


_TZ_ICT = _load_tz("Asia/Ho_Chi_Minh", 7)
_TZ_NY = _load_tz("America/New_York", -5)
_TZ_LONDON = _load_tz("Europe/London", 0)


def _to_epoch_seconds(raw_ts: int | float) -> int:
    if isinstance(raw_ts, bool) or not isinstance(raw_ts, (int, float)):
        raise ValueError(f"Timestamp must be numeric, got {type(raw_ts).__name__}.")
    if not math.isfinite(raw_ts):
        raise ValueError("Timestamp must be finite.")
    if abs(raw_ts) > _MS_THRESHOLD:
        return int(raw_ts // 1000)
    return int(raw_ts)


def _dst_delta_seconds(utc_ts: int, tz: ZoneInfo | timezone) -> int:
    """Return DST delta in seconds (3600 during DST, 0 during standard time)."""

    dt = datetime.fromtimestamp(utc_ts, tz=timezone.utc).astimezone(tz)
    dst = dt.dst()
    if dst is None:
        return 0
    return int(dst.total_seconds())


def _is_fx_weekend_closed(utc_ts: int, tf: str) -> bool:
    """Return True if the FX bar timestamp falls inside the standard weekend closure.

    FX closes Friday 17:00 America/New_York and reopens Sunday 17:00 America/New_York.
    """

    if tf == "1w":
        return False
    if tf == "1d":
        dt_utc = datetime.fromtimestamp(utc_ts, tz=timezone.utc)
        return dt_utc.weekday() in (5, 6)

    dt_ny = datetime.fromtimestamp(utc_ts, tz=timezone.utc).astimezone(_TZ_NY)
    wd = dt_ny.weekday()
    if wd == 5:  # Saturday
        return True
    if wd == 4 and dt_ny.hour >= 17:  # Friday >= 17:00 NY
        return True
    if wd == 6 and dt_ny.hour < 17:  # Sunday < 17:00 NY
        return True
    return False


def _is_vn_stock_trading_bucket(utc_ts: int, step: int, tf: str) -> bool:
    """Return True if a VN-Stock bucket overlaps active HOSE/HNX trading hours in ICT."""

    if tf == "1w":
        return True
    dt_ict = datetime.fromtimestamp(utc_ts, tz=timezone.utc).astimezone(_TZ_ICT)
    if dt_ict.weekday() >= 5:  # Saturday or Sunday
        return False
    if tf == "1d":
        return True

    day_start = dt_ict.replace(hour=0, minute=0, second=0, microsecond=0)
    start_sec = int((dt_ict - day_start).total_seconds())
    end_sec = start_sec + step

    overlaps_morning = start_sec < _VN_MORNING_END and end_sec > _VN_MORNING_START
    overlaps_afternoon = start_sec < _VN_AFTERNOON_END and end_sec > _VN_AFTERNOON_START
    return overlaps_morning or overlaps_afternoon


class OhlcMerger:
    """Unified OHLC pipeline: timestamp normalization, bucketing, tick/backfill merge, gap detection."""

    @staticmethod
    def normalize_broker_timestamp(
        raw_ts: int | float,
        *,
        offset_seconds: int = 0,
        dst_mode: DstMode = "none",
    ) -> int:
        """Convert a broker-local epoch timestamp (seconds or ms) into integer UTC epoch seconds.

        - Supports both negative and positive UTC offsets (``-12*3600 <= offset_seconds <= 14*3600``).
        - ``dst_mode="ny-close"`` applies US Eastern DST (default GMT+2 winter / GMT+3 summer
          when ``offset_seconds == 0``, or ``offset_seconds`` + US DST delta when non-zero).
        - ``dst_mode="eu"`` applies ``Europe/London`` DST (``offset_seconds`` + EU DST delta).
        - Auto-normalizes millisecond timestamps (``abs(raw_ts) > 1e11``) to seconds.
        """

        if not isinstance(offset_seconds, int) or isinstance(offset_seconds, bool):
            raise ValueError("offset_seconds must be an integer.")
        if offset_seconds < _MIN_UTC_OFFSET_SECONDS or offset_seconds > _MAX_UTC_OFFSET_SECONDS:
            raise ValueError(
                f"offset_seconds must be between {_MIN_UTC_OFFSET_SECONDS} and {_MAX_UTC_OFFSET_SECONDS}."
            )
        if dst_mode not in ("none", "ny-close", "eu"):
            raise ValueError(f"Unsupported dst_mode: {dst_mode!r}")

        ts_sec = _to_epoch_seconds(raw_ts)

        if dst_mode == "none":
            return ts_sec - offset_seconds

        if dst_mode == "ny-close":
            base_offset = _NY_CLOSE_DEFAULT_BASE_OFFSET if offset_seconds == 0 else offset_seconds
            tz = _TZ_NY
        else:  # "eu"
            base_offset = offset_seconds
            tz = _TZ_LONDON

        approx_utc = ts_sec - base_offset
        dst_delta = _dst_delta_seconds(approx_utc, tz)
        candidate_utc = ts_sec - (base_offset + dst_delta)
        refined_dst = _dst_delta_seconds(candidate_utc, tz)
        return ts_sec - (base_offset + refined_dst)

    @staticmethod
    def bucket_start_sec(
        time_sec: int,
        timeframe: str,
        *,
        market: MarketType = "crypto",
    ) -> int:
        """Align a UTC epoch timestamp to the start of its canonical bar bucket.

        - ``crypto`` / ``fx``: aligns to UTC epoch multiples (Monday 00:00 UTC for ``1w``).
        - ``vn-stock``: aligns ``2h``, ``4h``, ``1d``, ``1w`` (and intraday sessions)
          strictly in ``Asia/Ho_Chi_Minh`` (UTC+7), so Monday 00:00 ICT starts ``1w``.
        """

        if market not in ("crypto", "fx", "vn-stock"):
            raise ValueError(f"Unsupported market: {market!r}")

        ts = _to_epoch_seconds(time_sec)
        tf = normalize_timeframe(timeframe)
        step = timeframe_to_seconds(tf)

        if market == "vn-stock":
            dt_ict = datetime.fromtimestamp(ts, tz=timezone.utc).astimezone(_TZ_ICT)
            if tf == "1w":
                monday_ict = (dt_ict - timedelta(days=dt_ict.weekday())).replace(
                    hour=0, minute=0, second=0, microsecond=0
                )
                return int(monday_ict.timestamp())
            day_start_ict = dt_ict.replace(hour=0, minute=0, second=0, microsecond=0)
            if tf == "1d":
                return int(day_start_ict.timestamp())
            sec_since_midnight = int((dt_ict - day_start_ict).total_seconds())
            return int(day_start_ict.timestamp()) + (sec_since_midnight // step) * step

        # crypto / fx: UTC alignment
        if tf == "1w":
            dt_utc = datetime.fromtimestamp(ts, tz=timezone.utc)
            monday_utc = (dt_utc - timedelta(days=dt_utc.weekday())).replace(
                hour=0, minute=0, second=0, microsecond=0
            )
            return int(monday_utc.timestamp())

        return (ts // step) * step

    @staticmethod
    def merge_tick(
        bars: list[CanonicalBar],
        *,
        price: float,
        volume: float,
        time_sec: int,
        source: str,
        timeframe: str,
        market: MarketType = "crypto",
    ) -> list[CanonicalBar]:
        """Merge a realtime tick into an ascending list of ``CanonicalBar``s.

        - Updates high/low/close/volume on the active forming bar when in the same bucket.
        - Closes the previous bar (``closed=True``) and opens a new forming bar
          (``closed=False``) when crossing into a newer bucket.
        - Ignores out-of-order stale ticks older than the latest bar or targeting an
          already-closed bar.
        """

        if not math.isfinite(price):
            raise ValueError("Tick price must be finite.")
        if not math.isfinite(volume) or volume < 0:
            raise ValueError("Tick volume must be finite and non-negative.")

        tf = normalize_timeframe(timeframe)
        bucket = OhlcMerger.bucket_start_sec(time_sec, tf, market=market)
        result = list(bars)

        if not result:
            result.append(
                CanonicalBar(
                    time_sec=bucket,
                    open=float(price),
                    high=float(price),
                    low=float(price),
                    close=float(price),
                    volume=float(volume),
                    source=source,
                    timeframe=tf,
                    closed=False,
                )
            )
            return result

        last = result[-1]
        if bucket < last.time_sec:
            # Stale out-of-order tick older than the latest/last closed bar.
            return result

        if bucket == last.time_sec:
            if last.closed:
                # Never mutate an already-closed bar from a late tick.
                return result
            result[-1] = CanonicalBar(
                time_sec=last.time_sec,
                open=last.open,
                high=max(last.high, float(price)),
                low=min(last.low, float(price)),
                close=float(price),
                volume=last.volume + float(volume),
                source=source or last.source,
                timeframe=tf,
                closed=False,
            )
            return result

        # bucket > last.time_sec: close previous forming bar and start a new forming bar.
        if not last.closed:
            result[-1] = CanonicalBar(
                time_sec=last.time_sec,
                open=last.open,
                high=last.high,
                low=last.low,
                close=last.close,
                volume=last.volume,
                source=last.source,
                timeframe=last.timeframe,
                closed=True,
            )
        result.append(
            CanonicalBar(
                time_sec=bucket,
                open=float(price),
                high=float(price),
                low=float(price),
                close=float(price),
                volume=float(volume),
                source=source,
                timeframe=tf,
                closed=False,
            )
        )
        return result

    @staticmethod
    def merge_bars(
        existing: list[CanonicalBar],
        incoming: list[CanonicalBar],
    ) -> list[CanonicalBar]:
        """Merge existing and incoming backfill bars with zero duplicates.

        Deduplicates by ``time_sec``, prefers ``closed=True`` over ``closed=False``
        (and incoming backfill over partial forming bars), and returns bars sorted
        ascending by ``time_sec``.
        """

        merged: dict[int, CanonicalBar] = {}

        for bar in existing:
            prev = merged.get(bar.time_sec)
            if prev is None or (bar.closed and not prev.closed) or (bar.closed == prev.closed):
                merged[bar.time_sec] = bar

        for bar in incoming:
            prev = merged.get(bar.time_sec)
            if prev is None:
                merged[bar.time_sec] = bar
            elif bar.closed and not prev.closed:
                # Incoming closed backfill overrides partial forming bar.
                merged[bar.time_sec] = bar
            elif prev.closed and not bar.closed:
                # Keep already-closed bar over incoming forming bar.
                continue
            else:
                # Same closed status: incoming refreshes existing.
                merged[bar.time_sec] = bar

        return [merged[t] for t in sorted(merged.keys())]

    @staticmethod
    def detect_gaps(
        bars: list[CanonicalBar],
        timeframe: str,
        *,
        market: MarketType = "crypto",
    ) -> list[dict[str, int]]:
        """Detect missing bar intervals, skipping normal market closures.

        Returns a list of ``{"fromSec": int, "toSec": int, "missingBars": int}``.
        - ``crypto``: 24/7, every missing bucket is reported.
        - ``fx``: skips standard weekend closures (Fri 17:00 NY to Sun 17:00 NY).
        - ``vn-stock``: skips weekends, overnight hours, and the 11:30-13:00 ICT lunch break.
        """

        if market not in ("crypto", "fx", "vn-stock"):
            raise ValueError(f"Unsupported market: {market!r}")
        if len(bars) < 2:
            return []

        tf = normalize_timeframe(timeframe)
        step = timeframe_to_seconds(tf)
        ordered = sorted({b.time_sec for b in bars})
        if len(ordered) < 2:
            return []

        gaps: list[dict[str, int]] = []
        for idx in range(len(ordered) - 1):
            prev_ts = ordered[idx]
            curr_ts = ordered[idx + 1]
            diff = curr_ts - prev_ts
            if diff <= step:
                continue

            if market == "crypto":
                missing_count = (diff // step) - 1
                if missing_count > 0:
                    gaps.append(
                        {
                            "fromSec": prev_ts + step,
                            "toSec": prev_ts + step * (missing_count + 1),
                            "missingBars": missing_count,
                        }
                    )
                continue

            # For fx and vn-stock, enumerate intermediate expected trading buckets.
            missing_buckets: list[int] = []
            cursor = prev_ts + step
            while cursor < curr_ts:
                if market == "fx":
                    if not _is_fx_weekend_closed(cursor, tf):
                        missing_buckets.append(cursor)
                else:  # vn-stock
                    if _is_vn_stock_trading_bucket(cursor, step, tf):
                        missing_buckets.append(cursor)
                cursor += step

            if missing_buckets:
                gaps.append(
                    {
                        "fromSec": missing_buckets[0],
                        "toSec": missing_buckets[-1] + step,
                        "missingBars": len(missing_buckets),
                    }
                )

        return gaps


__all__ = [
    "DstMode",
    "MarketType",
    "OhlcMerger",
]
