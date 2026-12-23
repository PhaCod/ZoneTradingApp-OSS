"""Continuous futures contract rollover stitcher (Issue #66).

Stitches consecutive dated futures contracts into back-adjusted continuous series using
either **Panama (additive)** or **Ratio (multiplicative)** adjustment, guaranteeing
zero artificial rollover price/PnL gap jumps across roll boundaries.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import date, datetime, timezone
from typing import Any, Literal, Sequence

from zonetrading_sdk.ohlc.models import CanonicalBar

AdjustmentMethod = Literal["panama", "ratio"]


@dataclass(frozen=True)
class ContractBars:
    """Dated futures contract OHLCV series with optional explicit roll boundary."""

    contract: str
    bars: tuple[CanonicalBar, ...]
    roll_time_sec: int | None = None
    expiry_date: str | None = None


@dataclass(frozen=True)
class RollAdjustment:
    """Audit record for a single contract rollover transition."""

    from_contract: str
    to_contract: str
    roll_time_sec: int
    roll_date: str
    old_price: float
    new_price: float
    additive_delta: float
    ratio_factor: float
    gap_after_adjustment: float

    def payload(self) -> dict[str, Any]:
        return {
            "fromContract": self.from_contract,
            "toContract": self.to_contract,
            "rollTimeSec": self.roll_time_sec,
            "rollDate": self.roll_date,
            "oldPrice": self.old_price,
            "newPrice": self.new_price,
            "additiveDelta": self.additive_delta,
            "ratioFactor": self.ratio_factor,
            "gapAfterAdjustment": self.gap_after_adjustment,
        }


@dataclass(frozen=True)
class ContinuousSeriesResult:
    """Back-adjusted continuous futures series with full rollover audit metadata."""

    bars: list[CanonicalBar]
    method: AdjustmentMethod
    roll_dates: list[str]
    roll_timestamps: list[int]
    adjustments: list[RollAdjustment]
    active_contract_by_bar: list[str]
    max_rollover_gap: float

    def payload(self) -> dict[str, Any]:
        return {
            "method": self.method,
            "barCount": len(self.bars),
            "rollDates": list(self.roll_dates),
            "rollTimestamps": list(self.roll_timestamps),
            "adjustments": [adj.payload() for adj in self.adjustments],
            "activeContractByBar": list(self.active_contract_by_bar),
            "maxRolloverGap": self.max_rollover_gap,
        }


def _coerce_bar(item: CanonicalBar | dict[str, Any], *, source: str, timeframe: str) -> CanonicalBar:
    if isinstance(item, CanonicalBar):
        return item
    if not isinstance(item, dict):
        raise TypeError(f"Expected CanonicalBar or dict, got {type(item).__name__}")
    raw_t = item.get("time_sec", item.get("timeSec", item.get("time")))
    if raw_t is None:
        raise ValueError("Bar dict missing timestamp ('time_sec', 'timeSec', or 'time')")
    ts = int(raw_t)
    if ts > 10_000_000_000:
        ts //= 1000
    return CanonicalBar(
        time_sec=ts,
        open=float(item["open"]),
        high=float(item["high"]),
        low=float(item["low"]),
        close=float(item["close"]),
        volume=float(item.get("volume", 0.0) or 0.0),
        source=str(item.get("source", source)),
        timeframe=str(item.get("timeframe", timeframe)),
        closed=bool(item.get("closed", True)),
    )


def _normalize_contract_bars(
    entry: ContractBars | tuple[str, Sequence[CanonicalBar | dict[str, Any]]] | dict[str, Any],
    *,
    default_source: str = "futures",
    default_timeframe: str = "1d",
) -> ContractBars:
    if isinstance(entry, ContractBars):
        ordered = tuple(sorted(entry.bars, key=lambda b: b.time_sec))
        return ContractBars(
            contract=entry.contract,
            bars=ordered,
            roll_time_sec=entry.roll_time_sec,
            expiry_date=entry.expiry_date,
        )
    if isinstance(entry, tuple) and len(entry) == 2:
        contract, raw_bars = entry
        bars = tuple(
            sorted(
                (_coerce_bar(b, source=default_source, timeframe=default_timeframe) for b in raw_bars),
                key=lambda b: b.time_sec,
            )
        )
        return ContractBars(contract=str(contract), bars=bars)
    if isinstance(entry, dict):
        contract = str(entry["contract"])
        raw_bars = entry.get("bars", [])
        bars = tuple(
            sorted(
                (_coerce_bar(b, source=default_source, timeframe=default_timeframe) for b in raw_bars),
                key=lambda b: b.time_sec,
            )
        )
        return ContractBars(
            contract=contract,
            bars=bars,
            roll_time_sec=entry.get("roll_time_sec"),
            expiry_date=entry.get("expiry_date"),
        )
    raise TypeError(f"Unsupported contract series input: {type(entry).__name__}")


def _resolve_roll_boundary(prev_c: ContractBars, next_c: ContractBars) -> tuple[int, float, float, bool]:
    """Determine (roll_time_sec, old_ref_price, new_ref_price, has_overlap).

    When ``prev_c`` and ``next_c`` share bars at or before the roll boundary, the overlap
    timestamp close prices are used (standard futures roll). When they do not overlap,
    the last close of ``prev_c`` is anchored to the first open of ``next_c``.
    """
    prev_by_t = {b.time_sec: b for b in prev_c.bars}
    next_by_t = {b.time_sec: b for b in next_c.bars}

    # Explicit roll_time_sec or expiry_date upper bound
    explicit_roll: int | None = prev_c.roll_time_sec
    if explicit_roll is None and prev_c.expiry_date:
        exp_dt = datetime.fromisoformat(f"{prev_c.expiry_date}T23:59:59+00:00")
        explicit_roll = int(exp_dt.timestamp())

    overlap_ts = sorted(set(prev_by_t.keys()) & set(next_by_t.keys()))
    if overlap_ts:
        if explicit_roll is not None:
            eligible = [t for t in overlap_ts if t <= explicit_roll]
            roll_t = eligible[-1] if eligible else overlap_ts[0]
        else:
            roll_t = overlap_ts[-1]
        return roll_t, float(prev_by_t[roll_t].close), float(next_by_t[roll_t].close), True

    # Non-overlapping series: roll at last bar of prev_c anchored to first bar open of next_c
    eligible_prev = [b for b in prev_c.bars if explicit_roll is None or b.time_sec <= explicit_roll]
    anchor_prev = eligible_prev[-1] if eligible_prev else prev_c.bars[-1]
    after_next = [b for b in next_c.bars if b.time_sec > anchor_prev.time_sec]
    anchor_next = after_next[0] if after_next else next_c.bars[0]
    return anchor_prev.time_sec, float(anchor_prev.close), float(anchor_next.open), False


def _adjust_bar(bar: CanonicalBar, method: AdjustmentMethod, offset: float, factor: float) -> CanonicalBar:
    if method == "panama":
        return CanonicalBar(
            time_sec=bar.time_sec,
            open=bar.open + offset,
            high=bar.high + offset,
            low=bar.low + offset,
            close=bar.close + offset,
            volume=bar.volume,
            source=bar.source,
            timeframe=bar.timeframe,
            closed=bar.closed,
        )
    return CanonicalBar(
        time_sec=bar.time_sec,
        open=bar.open * factor,
        high=bar.high * factor,
        low=bar.low * factor,
        close=bar.close * factor,
        volume=bar.volume,
        source=bar.source,
        timeframe=bar.timeframe,
        closed=bar.closed,
    )


def stitch_continuous_futures(
    contracts: Sequence[ContractBars | tuple[str, Sequence[CanonicalBar | dict[str, Any]]] | dict[str, Any]],
    *,
    method: AdjustmentMethod = "panama",
    default_source: str = "futures",
    default_timeframe: str = "1d",
) -> ContinuousSeriesResult:
    """Stitch ordered dated futures contracts into a back-adjusted continuous series.

    Parameters
    ----------
    contracts:
        Chronologically ordered sequence of dated contracts (oldest -> newest).
    method:
        ``"panama"`` (additive back-adjustment) or ``"ratio"`` (multiplicative back-adjustment).
    """
    if method not in ("panama", "ratio"):
        raise ValueError(f"Unsupported rollover method {method!r}; expected 'panama' or 'ratio'")
    if not contracts:
        return ContinuousSeriesResult(
            bars=[],
            method=method,
            roll_dates=[],
            roll_timestamps=[],
            adjustments=[],
            active_contract_by_bar=[],
            max_rollover_gap=0.0,
        )

    series = [
        _normalize_contract_bars(c, default_source=default_source, default_timeframe=default_timeframe)
        for c in contracts
    ]
    series = [s for s in series if s.bars]
    if not series:
        return ContinuousSeriesResult(
            bars=[],
            method=method,
            roll_dates=[],
            roll_timestamps=[],
            adjustments=[],
            active_contract_by_bar=[],
            max_rollover_gap=0.0,
        )

    n = len(series)
    if n == 1:
        bars = list(series[0].bars)
        return ContinuousSeriesResult(
            bars=bars,
            method=method,
            roll_dates=[],
            roll_timestamps=[],
            adjustments=[],
            active_contract_by_bar=[series[0].contract] * len(bars),
            max_rollover_gap=0.0,
        )

    # Step 1: Compute pairwise roll boundaries and single-step adjustments
    roll_ts_list: list[int] = []
    pair_deltas: list[float] = []
    pair_ratios: list[float] = []
    pair_meta: list[tuple[int, float, float, bool]] = []

    for i in range(n - 1):
        roll_t, old_p, new_p, has_overlap = _resolve_roll_boundary(series[i], series[i + 1])
        if method == "ratio" and (old_p <= 0.0 or new_p <= 0.0):
            raise ValueError(
                f"Ratio back-adjustment requires strictly positive prices at roll {series[i].contract}->{series[i+1].contract}"
            )
        delta = new_p - old_p
        ratio = (new_p / old_p) if old_p > 0.0 else 1.0
        roll_ts_list.append(roll_t)
        pair_deltas.append(delta)
        pair_ratios.append(ratio)
        pair_meta.append((roll_t, old_p, new_p, has_overlap))

    # Step 2: Accumulate back-adjustment factors from newest (anchor) back to oldest
    cum_offsets = [0.0] * n
    cum_factors = [1.0] * n
    for i in range(n - 2, -1, -1):
        cum_offsets[i] = cum_offsets[i + 1] + pair_deltas[i]
        cum_factors[i] = cum_factors[i + 1] * pair_ratios[i]

    # Step 3: Slice each contract segment and apply back-adjustment
    stitched_bars: list[CanonicalBar] = []
    active_contracts: list[str] = []

    for i, c in enumerate(series):
        start_exclusive = roll_ts_list[i - 1] if i > 0 else None
        end_inclusive = roll_ts_list[i] if i < n - 1 else None
        offset = cum_offsets[i]
        factor = cum_factors[i]

        for bar in c.bars:
            if start_exclusive is not None and bar.time_sec <= start_exclusive:
                continue
            if end_inclusive is not None and bar.time_sec > end_inclusive:
                continue
            stitched_bars.append(_adjust_bar(bar, method, offset, factor))
            active_contracts.append(c.contract)

    # Step 4: Build roll audit records & verify 0.0 artificial rollover gap
    adjustments: list[RollAdjustment] = []
    roll_dates: list[str] = []
    max_gap = 0.0

    for i in range(n - 1):
        roll_t, old_p, new_p, _ = pair_meta[i]
        roll_d = datetime.fromtimestamp(roll_t, tz=timezone.utc).date().isoformat()
        roll_dates.append(roll_d)
        if method == "panama":
            adj_old = old_p + cum_offsets[i]
            adj_new = new_p + cum_offsets[i + 1]
        else:
            adj_old = old_p * cum_factors[i]
            adj_new = new_p * cum_factors[i + 1]
        gap = abs(adj_new - adj_old)
        if gap < 1e-12:
            gap = 0.0
        max_gap = max(max_gap, gap)
        adjustments.append(
            RollAdjustment(
                from_contract=series[i].contract,
                to_contract=series[i + 1].contract,
                roll_time_sec=roll_t,
                roll_date=roll_d,
                old_price=old_p,
                new_price=new_p,
                additive_delta=pair_deltas[i],
                ratio_factor=pair_ratios[i],
                gap_after_adjustment=gap,
            )
        )

    return ContinuousSeriesResult(
        bars=stitched_bars,
        method=method,
        roll_dates=roll_dates,
        roll_timestamps=roll_ts_list,
        adjustments=adjustments,
        active_contract_by_bar=active_contracts,
        max_rollover_gap=max_gap,
    )


def stitch_from_local_cache(
    cache: Any,
    source: str,
    contracts: Sequence[str],
    timeframe: str = "1d",
    *,
    method: AdjustmentMethod = "panama",
    roll_times_by_contract: dict[str, int] | None = None,
) -> ContinuousSeriesResult:
    """Read dated futures contracts from ``LocalMarketDataCache`` (#36) and stitch continuously."""
    loaded: list[ContractBars] = []
    roll_map = roll_times_by_contract or {}
    for sym in contracts:
        bars = cache.load_series(source, sym, timeframe)
        loaded.append(
            ContractBars(
                contract=sym,
                bars=tuple(bars),
                roll_time_sec=roll_map.get(sym),
            )
        )
    return stitch_continuous_futures(
        loaded,
        method=method,
        default_source=source,
        default_timeframe=timeframe,
    )


__all__ = [
    "AdjustmentMethod",
    "ContinuousSeriesResult",
    "ContractBars",
    "RollAdjustment",
    "stitch_continuous_futures",
    "stitch_from_local_cache",
]
