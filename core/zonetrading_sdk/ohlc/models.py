"""Canonical OHLC bar model and timeframe utilities."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

_CANONICAL_TIMEFRAME_SECONDS: dict[str, int] = {
    "1m": 60,
    "3m": 180,
    "5m": 300,
    "15m": 900,
    "30m": 1800,
    "1h": 3600,
    "2h": 7200,
    "4h": 14400,
    "1d": 86400,
    "1w": 604800,
}

_TIMEFRAME_ALIASES: dict[str, str] = {
    "1m": "1m",
    "m1": "1m",
    "3m": "3m",
    "m3": "3m",
    "5m": "5m",
    "m5": "5m",
    "15m": "15m",
    "m15": "15m",
    "30m": "30m",
    "m30": "30m",
    "1h": "1h",
    "h1": "1h",
    "2h": "2h",
    "h2": "2h",
    "4h": "4h",
    "h4": "4h",
    "1d": "1d",
    "d1": "1d",
    "1w": "1w",
    "w1": "1w",
}


def normalize_timeframe(tf: str) -> str:
    """Normalize a timeframe string (including MT5 aliases) to canonical lowercase form."""

    if not isinstance(tf, str):
        raise ValueError(f"Unsupported timeframe: {tf!r}")
    key = tf.strip().lower()
    canonical = _TIMEFRAME_ALIASES.get(key)
    if canonical is None:
        raise ValueError(f"Unsupported timeframe: {tf!r}")
    return canonical


def timeframe_to_seconds(tf: str) -> int:
    """Return the bar duration in seconds for a canonical or MT5 timeframe."""

    canonical = normalize_timeframe(tf)
    return _CANONICAL_TIMEFRAME_SECONDS[canonical]


@dataclass(frozen=True)
class CanonicalBar:
    """Canonical UTC OHLCV bar shared across all market sources."""

    time_sec: int
    open: float
    high: float
    low: float
    close: float
    volume: float
    source: str
    timeframe: str
    closed: bool = True

    def payload(self) -> dict[str, Any]:
        """Serialize bar to camelCase API payload."""

        return {
            "timeSec": int(self.time_sec),
            "open": float(self.open),
            "high": float(self.high),
            "low": float(self.low),
            "close": float(self.close),
            "volume": float(self.volume),
            "source": str(self.source),
            "timeframe": str(self.timeframe),
            "closed": bool(self.closed),
        }


__all__ = [
    "CanonicalBar",
    "normalize_timeframe",
    "timeframe_to_seconds",
]
