"""Translate broker-labelled MT5 epochs to UTC at the API boundary.

IC Markets' server clock follows New York + 7 hours (GMT+2/+3), including US
DST. Do not apply today's offset to historical candles or UTC query bounds.
"""
from datetime import datetime, timezone
from types import SimpleNamespace
from zoneinfo import ZoneInfo
import os
import time
import numpy as np

NY = ZoneInfo("America/New_York")
EU_ATHENS = ZoneInfo("Europe/Athens")
MIN_UTC_OFFSET_SECONDS = -12 * 3600
MAX_UTC_OFFSET_SECONDS = 14 * 3600


class BrokerClock:
    def __init__(self, policy="auto"):
        self.policy = policy
        self.mode = "UTC" if policy == "auto" else policy
        self.identity = ""

    def observe(self, stamp, now, identity):
        if self.policy != "auto":
            return
        if identity != self.identity:
            self.identity, self.mode = identity, "UTC"
        delta = stamp - now
        offset = round(delta / 900) * 900
        known = "icmarkets" in identity.lower().replace(" ", "")
        # Accept real-time broker offsets across [-12h, +14h] within ±30s of a
        # 15-minute boundary; stale/weekend quotes (>12h behind) are ignored.
        if abs(delta - offset) <= 30 and MIN_UTC_OFFSET_SECONDS <= offset <= MAX_UTC_OFFSET_SECONDS:
            self.mode = "ny-close" if known and offset in (7200, 10800) else f"fixed:{offset}"
        elif known and delta < -60 and self.mode == "UTC":
            self.mode = "ny-close"

    def offset(self, utc_seconds):
        if self.mode == "ny-close":
            return int(datetime.fromtimestamp(utc_seconds, NY).utcoffset().total_seconds()) + 7 * 3600
        if self.mode == "eu-close":
            return int(datetime.fromtimestamp(utc_seconds, EU_ATHENS).utcoffset().total_seconds())
        if self.mode.startswith("fixed:"):
            return int(self.mode.split(":")[1])
        return int(datetime.fromtimestamp(utc_seconds, ZoneInfo(self.mode)).utcoffset().total_seconds())

    def to_server(self, seconds):
        return seconds + self.offset(seconds)

    def to_utc(self, seconds):
        if seconds <= 0:
            return seconds
        if self.mode == "ny-close":
            local = datetime.fromtimestamp(seconds - 7 * 3600, timezone.utc).replace(tzinfo=NY)
            return local.timestamp()
        if self.mode == "eu-close":
            local = datetime.fromtimestamp(seconds, timezone.utc).replace(tzinfo=EU_ATHENS)
            return local.timestamp()
        if self.mode.startswith("fixed:"):
            return seconds - int(self.mode.split(":")[1])
        return datetime.fromtimestamp(seconds, timezone.utc).replace(tzinfo=ZoneInfo(self.mode)).timestamp()


class UtcMt5:
    """Keep all bridge endpoints on the same time contract, including replay."""
    def __init__(self, terminal, default_symbol="XAUUSD", policy=None):
        self.raw = terminal
        self.default_symbol = default_symbol
        self.clock = BrokerClock(policy or os.getenv("MT5_SERVER_TIMEZONE", "auto"))
        self._identity = ""
        self._identity_at = 0
        self._synced_at = 0

    def __getattr__(self, key):
        return getattr(self.raw, key)

    def _observe(self, value):
        if value is None:
            return
        now = time.time()
        if now - self._identity_at > 30:
            account = self.raw.account_info()
            self._identity = f"{getattr(account, 'company', '')} {getattr(account, 'server', '')}"
            self._identity_at = now
        self.clock.observe(float(value.time_msc) / 1000, now, self._identity)
        self._synced_at = now

    def _sync(self, symbol=None):
        if time.time() - self._synced_at > 5:
            self._observe(self.raw.symbol_info_tick(symbol or self.default_symbol))

    def _date(self, date):
        return datetime.fromtimestamp(self.clock.to_server(date.timestamp()), timezone.utc)

    def _record(self, record):
        if record is None:
            return None
        values = record._asdict() if hasattr(record, "_asdict") else vars(record).copy()
        for key, value in list(values.items()):
            if key == "time" or key.startswith("time_"):
                if not isinstance(value, (int, float)) or value <= 0:
                    continue
                scale = 1000 if key.endswith("msc") else 1
                values[key] = int(round(self.clock.to_utc(value / scale) * scale))
        return record._replace(**values) if hasattr(record, "_replace") else SimpleNamespace(**values)

    def _rows(self, rows):
        if rows is None or len(rows) == 0:
            return rows
        if not hasattr(rows, "dtype"):
            return [{**row, **{key: int(round(self.clock.to_utc(float(value) / (1000 if key == "time_msc" else 1)) * (1000 if key == "time_msc" else 1)))
                    for key, value in row.items() if key in ("time", "time_msc")}} for row in rows]
        result = rows.copy()
        if self.clock.mode in ("UTC", "fixed:0"):
            return result
        for key in ("time", "time_msc"):
            if key not in result.dtype.names:
                continue
            scale = 1000 if key == "time_msc" else 1
            stamps = result[key].astype(np.float64) / scale
            if self.clock.mode.startswith("fixed:"):
                result[key] -= int(self.clock.mode.split(":")[1]) * scale
                continue
            step = 3600 if self.clock.mode in ("ny-close", "eu-close") else 60
            buckets, inverse = np.unique(np.floor(stamps / step).astype(np.int64), return_inverse=True)
            offsets = np.array([b * step - self.clock.to_utc(b * step) for b in buckets])
            result[key] = np.rint((stamps - offsets[inverse]) * scale).astype(result[key].dtype)
        return result

    def symbol_info_tick(self, symbol):
        raw = self.raw.symbol_info_tick(symbol)
        self._observe(raw)
        return self._record(raw)

    def copy_rates_from_pos(self, symbol, timeframe, position, count):
        self._sync(symbol)
        return self._rows(self.raw.copy_rates_from_pos(symbol, timeframe, position, count))

    def copy_rates_range(self, symbol, timeframe, start, end):
        self._sync(symbol)
        return self._rows(self.raw.copy_rates_range(symbol, timeframe, self._date(start), self._date(end)))

    def copy_ticks_range(self, symbol, start, end, flags):
        self._sync(symbol)
        return self._rows(self.raw.copy_ticks_range(symbol, self._date(start), self._date(end), flags))

    def copy_ticks_from(self, symbol, start, count, flags):
        self._sync(symbol)
        return self._rows(self.raw.copy_ticks_from(symbol, self._date(start), count, flags))

    def positions_get(self, *args, **kwargs):
        self._sync()
        rows = self.raw.positions_get(*args, **kwargs)
        return None if rows is None else tuple(self._record(row) for row in rows)

    def orders_get(self, *args, **kwargs):
        self._sync()
        rows = self.raw.orders_get(*args, **kwargs)
        return None if rows is None else tuple(self._record(row) for row in rows)

    def history_deals_get(self, start, end, *args, **kwargs):
        self._sync()
        rows = self.raw.history_deals_get(self._date(start), self._date(end), *args, **kwargs)
        return None if rows is None else tuple(self._record(row) for row in rows)
