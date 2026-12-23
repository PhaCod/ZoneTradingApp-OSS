"""Issue #49: Read-Only Cross-Exchange Spread & Funding Rate Monitor (Hummingbot-inspired).

Pure Python stdlib (zero external dependencies; zero ``NaN``/``Inf`` in all outputs).
Strictly read-only market-structure analytics: never imports order-routing modules
or places orders.

Supports cross-venue pairs such as:
- ``MT5 XAUUSD`` vs ``Binance Futures XAUUSDT``
- ``Binance Spot BTCUSDT`` vs ``Binance Futures BTCUSDT``
"""

from __future__ import annotations

import math
import statistics
from collections import deque
from dataclasses import dataclass
from typing import Any, Literal

SpreadDirection = Literal["BUY_A_SELL_B", "BUY_B_SELL_A", "NEUTRAL"]

_BPS_MULTIPLIER = 10_000.0
_ZERO_STD_EPS = 1e-12


def _require_non_empty_str(value: Any, field_name: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field_name} must be a non-empty string")
    return value.strip()


def _require_finite_float(value: Any, field_name: str) -> float:
    if isinstance(value, bool):
        raise ValueError(f"{field_name} must be a finite real number, not bool")
    try:
        num = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{field_name} must be a finite real number") from exc
    if not math.isfinite(num):
        raise ValueError(f"{field_name} must be finite (got {value!r})")
    return num


def _require_non_negative_int(value: Any, field_name: str) -> int:
    if isinstance(value, bool):
        raise ValueError(f"{field_name} must be a non-negative integer, not bool")
    try:
        num = int(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{field_name} must be a non-negative integer") from exc
    if num < 0:
        raise ValueError(f"{field_name} must be >= 0 (got {num})")
    return num


def _safe_finite(value: float, default: float = 0.0) -> float:
    return float(value) if math.isfinite(value) else default


@dataclass(frozen=True)
class VenueQuote:
    """Validated top-of-book quote and carry/fee metadata for a single venue leg."""

    venue: str
    symbol: str
    bid: float
    ask: float
    funding_rate: float = 0.0
    fee_bps: float = 0.0
    timestamp_ms: int = 0

    def __post_init__(self) -> None:
        venue_clean = _require_non_empty_str(self.venue, "venue")
        symbol_clean = _require_non_empty_str(self.symbol, "symbol")
        bid_val = _require_finite_float(self.bid, "bid")
        ask_val = _require_finite_float(self.ask, "ask")
        if bid_val <= 0.0:
            raise ValueError(f"bid must be > 0 (got {bid_val})")
        if ask_val < bid_val:
            raise ValueError(f"ask ({ask_val}) must be >= bid ({bid_val})")

        funding_val = _require_finite_float(self.funding_rate, "funding_rate")
        fee_val = _require_finite_float(self.fee_bps, "fee_bps")
        ts_val = _require_non_negative_int(self.timestamp_ms, "timestamp_ms")

        object.__setattr__(self, "venue", venue_clean)
        object.__setattr__(self, "symbol", symbol_clean)
        object.__setattr__(self, "bid", bid_val)
        object.__setattr__(self, "ask", ask_val)
        object.__setattr__(self, "funding_rate", funding_val)
        object.__setattr__(self, "fee_bps", fee_val)
        object.__setattr__(self, "timestamp_ms", ts_val)

    @property
    def mid(self) -> float:
        """Midpoint price ``(bid + ask) / 2``."""
        return _safe_finite((self.bid + self.ask) / 2.0)

    @property
    def spread_bps(self) -> float:
        """Quoted inside bid-ask spread in basis points."""
        mid_price = self.mid
        if mid_price <= 0.0:
            return 0.0
        return _safe_finite(((self.ask - self.bid) / mid_price) * _BPS_MULTIPLIER)

    def payload(self) -> dict[str, Any]:
        """Serialize quote to a JSON-safe camelCase dict (zero NaN/Inf)."""
        return {
            "venue": self.venue,
            "symbol": self.symbol,
            "bid": _safe_finite(self.bid),
            "ask": _safe_finite(self.ask),
            "mid": _safe_finite(self.mid),
            "spreadBps": _safe_finite(self.spread_bps),
            "fundingRate": _safe_finite(self.funding_rate),
            "feeBps": _safe_finite(self.fee_bps),
            "timestampMs": int(self.timestamp_ms),
        }


@dataclass(frozen=True)
class SpreadSnapshot:
    """Point-in-time cross-venue spread, rolling Z-score, funding carry, and net edge."""

    pair_id: str
    leg_a: VenueQuote
    leg_b: VenueQuote
    raw_spread_bps: float
    mid_spread_bps: float
    executable_spread_bps: float
    z_score: float
    funding_diff_bps: float
    net_edge_bps: float
    direction: SpreadDirection
    timestamp_ms: int
    alert_triggered: bool

    @property
    def total_fee_bps(self) -> float:
        """Combined one-way taker/maker fees across both legs in bps."""
        return _safe_finite(self.leg_a.fee_bps + self.leg_b.fee_bps)

    @property
    def net_edge_with_funding_bps(self) -> float:
        """Executable arbitrage edge after fees plus aligned funding-rate carry in bps."""
        return _safe_finite(
            self.executable_spread_bps - self.total_fee_bps + self.funding_diff_bps
        )

    def payload(self) -> dict[str, Any]:
        """Serialize snapshot to a JSON-safe camelCase dict (zero NaN/Inf)."""
        return {
            "pairId": self.pair_id,
            "legA": self.leg_a.payload(),
            "legB": self.leg_b.payload(),
            "rawSpreadBps": _safe_finite(self.raw_spread_bps),
            "midSpreadBps": _safe_finite(self.mid_spread_bps),
            "executableSpreadBps": _safe_finite(self.executable_spread_bps),
            "zScore": _safe_finite(self.z_score),
            "fundingDiffBps": _safe_finite(self.funding_diff_bps),
            "totalFeeBps": _safe_finite(self.total_fee_bps),
            "netEdgeBps": _safe_finite(self.net_edge_bps),
            "netEdgeWithFundingBps": _safe_finite(self.net_edge_with_funding_bps),
            "direction": self.direction,
            "timestampMs": int(self.timestamp_ms),
            "alertTriggered": bool(self.alert_triggered),
        }


class SpreadMonitor:
    """Read-only rolling monitor for cross-exchange basis, executable spread, and funding carry.

    Tracks a bounded rolling window of ``mid_spread_bps`` per ``pair_id`` and emits
    ``SpreadSnapshot`` alerts when ``abs(z_score) >= z_threshold`` and
    ``net_edge_bps >= min_net_edge_bps``.
    """

    def __init__(
        self,
        window_size: int = 60,
        z_threshold: float = 2.0,
        min_net_edge_bps: float = 0.0,
        *,
        include_funding_carry: bool = False,
    ) -> None:
        if isinstance(window_size, bool) or not isinstance(window_size, int) or window_size < 1:
            raise ValueError(f"window_size must be an integer >= 1 (got {window_size!r})")
        z_thresh = _require_finite_float(z_threshold, "z_threshold")
        if z_thresh < 0.0:
            raise ValueError(f"z_threshold must be >= 0 (got {z_thresh})")
        min_edge = _require_finite_float(min_net_edge_bps, "min_net_edge_bps")

        self.window_size = int(window_size)
        self.z_threshold = z_thresh
        self.min_net_edge_bps = min_edge
        self.include_funding_carry = bool(include_funding_carry)

        self._windows: dict[str, deque[float]] = {}
        self._latest: dict[str, SpreadSnapshot] = {}

    @staticmethod
    def default_pair_id(leg_a: VenueQuote, leg_b: VenueQuote) -> str:
        """Build a canonical deterministic pair identifier from two venue legs."""
        return f"{leg_a.venue}:{leg_a.symbol}::{leg_b.venue}:{leg_b.symbol}"

    def _compute_z_score(self, window: deque[float], current_mid_spread_bps: float) -> float:
        n = len(window)
        if n < 2:
            return 0.0
        mean = _safe_finite(statistics.fmean(window))
        std = _safe_finite(statistics.stdev(window))
        if std <= _ZERO_STD_EPS:
            return 0.0
        return _safe_finite((current_mid_spread_bps - mean) / std)

    def update(
        self,
        pair_id: str | None,
        leg_a: VenueQuote,
        leg_b: VenueQuote,
        *,
        timestamp_ms: int | None = None,
    ) -> SpreadSnapshot:
        """Record a synchronized pair quote update and return its ``SpreadSnapshot``."""
        if not isinstance(leg_a, VenueQuote) or not isinstance(leg_b, VenueQuote):
            raise TypeError("leg_a and leg_b must be VenueQuote instances")

        resolved_pair_id = (
            self.default_pair_id(leg_a, leg_b)
            if pair_id is None
            else _require_non_empty_str(pair_id, "pair_id")
        )
        resolved_ts = (
            max(leg_a.timestamp_ms, leg_b.timestamp_ms)
            if timestamp_ms is None
            else _require_non_negative_int(timestamp_ms, "timestamp_ms")
        )

        mid_a = leg_a.mid
        mid_b = leg_b.mid
        avg_mid = (mid_a + mid_b) / 2.0

        raw_spread_bps = _safe_finite(((mid_b - mid_a) / mid_a) * _BPS_MULTIPLIER)
        mid_spread_bps = _safe_finite(((mid_b - mid_a) / avg_mid) * _BPS_MULTIPLIER)

        # Best cross-venue executable spread: buy lower ask on one venue, sell higher bid on the other.
        exec_a_to_b_bps = _safe_finite(((leg_b.bid - leg_a.ask) / leg_a.ask) * _BPS_MULTIPLIER)
        exec_b_to_a_bps = _safe_finite(((leg_a.bid - leg_b.ask) / leg_b.ask) * _BPS_MULTIPLIER)
        executable_spread_bps = max(exec_a_to_b_bps, exec_b_to_a_bps)

        if exec_a_to_b_bps > 0.0 and exec_a_to_b_bps >= exec_b_to_a_bps:
            direction: SpreadDirection = "BUY_A_SELL_B"
            funding_diff_bps = _safe_finite(
                (leg_b.funding_rate - leg_a.funding_rate) * _BPS_MULTIPLIER
            )
        elif exec_b_to_a_bps > 0.0 and exec_b_to_a_bps > exec_a_to_b_bps:
            direction = "BUY_B_SELL_A"
            funding_diff_bps = _safe_finite(
                (leg_a.funding_rate - leg_b.funding_rate) * _BPS_MULTIPLIER
            )
        else:
            direction = "NEUTRAL"
            funding_diff_bps = _safe_finite(
                (leg_b.funding_rate - leg_a.funding_rate) * _BPS_MULTIPLIER
            )

        window = self._windows.get(resolved_pair_id)
        if window is None:
            window = deque(maxlen=self.window_size)
            self._windows[resolved_pair_id] = window
        window.append(mid_spread_bps)

        z_score = self._compute_z_score(window, mid_spread_bps)

        total_fees_bps = _safe_finite(leg_a.fee_bps + leg_b.fee_bps)
        base_net_edge_bps = _safe_finite(executable_spread_bps - total_fees_bps)
        net_edge_bps = (
            _safe_finite(base_net_edge_bps + funding_diff_bps)
            if self.include_funding_carry
            else base_net_edge_bps
        )

        alert_triggered = bool(
            abs(z_score) >= self.z_threshold and net_edge_bps >= self.min_net_edge_bps
        )

        snapshot = SpreadSnapshot(
            pair_id=resolved_pair_id,
            leg_a=leg_a,
            leg_b=leg_b,
            raw_spread_bps=raw_spread_bps,
            mid_spread_bps=mid_spread_bps,
            executable_spread_bps=executable_spread_bps,
            z_score=z_score,
            funding_diff_bps=funding_diff_bps,
            net_edge_bps=net_edge_bps,
            direction=direction,
            timestamp_ms=resolved_ts,
            alert_triggered=alert_triggered,
        )
        self._latest[resolved_pair_id] = snapshot
        return snapshot

    def latest(self, pair_id: str) -> SpreadSnapshot | None:
        """Return the most recent ``SpreadSnapshot`` for ``pair_id``, if any."""
        return self._latest.get(pair_id)

    def history(self, pair_id: str) -> tuple[float, ...]:
        """Return the bounded rolling history of ``mid_spread_bps`` for ``pair_id``."""
        window = self._windows.get(pair_id)
        return tuple(window) if window is not None else ()

    def pair_ids(self) -> tuple[str, ...]:
        """Return all monitored ``pair_id`` keys."""
        return tuple(self._windows.keys())

    def reset(self, pair_id: str | None = None) -> None:
        """Clear rolling window and latest snapshot for one pair or all pairs."""
        if pair_id is None:
            self._windows.clear()
            self._latest.clear()
        else:
            self._windows.pop(pair_id, None)
            self._latest.pop(pair_id, None)


__all__ = [
    "SpreadDirection",
    "SpreadMonitor",
    "SpreadSnapshot",
    "VenueQuote",
]
