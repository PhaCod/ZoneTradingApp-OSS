"""Issue #83: Modular Alpha-Insight Scoring Pipeline (pure Python stdlib).

Provides:
- ``AlphaInsight``: Canonical, validated directional alpha signal dataclass.
- ``InsightScorer``: Strictly causal per-source and overall tracker for hit-rate,
  realized vs expected return, Brier/confidence calibration, and exponential time-decay.
- ``combine_insights``: Multi-source weighted signal combiner producing normalized
  per-symbol expected returns and target weights compatible with
  ``zonetrading_sdk.portfolio.optimizer`` with zero lookahead bias.
"""

from __future__ import annotations

import hashlib
import math
import threading
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from typing import Any

from zonetrading_sdk.portfolio.optimizer import AllocationPlan, project_weights

_LN2 = math.log(2.0)

_DIRECTION_MAP: dict[str, int] = {
    "LONG": 1,
    "BUY": 1,
    "UP": 1,
    "SHORT": -1,
    "SELL": -1,
    "DOWN": -1,
    "FLAT": 0,
    "NEUTRAL": 0,
    "HOLD": 0,
}


class LookaheadBiasError(ValueError):
    """Raised when an evaluation or scoring call attempts to use future information."""


def _require_finite_float(name: str, value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite number (got {value!r}).")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite (got {value!r}).")
    return out


def _normalize_direction(direction: Any) -> int:
    if isinstance(direction, bool):
        raise ValueError(f"direction cannot be bool (got {direction!r}).")
    if isinstance(direction, int) and direction in (-1, 0, 1):
        return int(direction)
    if isinstance(direction, str):
        key = direction.strip().upper()
        if key in _DIRECTION_MAP:
            return _DIRECTION_MAP[key]
    raise ValueError(
        f"direction must be -1, 0, 1 or 'LONG'/'SHORT'/'FLAT' (got {direction!r})."
    )


def exponential_decay_weight(age_sec: float, half_life_sec: float) -> float:
    """Compute causal exponential time-decay weight ``exp(-ln(2) * age / half_life)``.

    Returns ``0.0`` if ``age_sec < 0`` (future timestamp / lookahead guard).
    """
    age = _require_finite_float("age_sec", age_sec)
    hl = _require_finite_float("half_life_sec", half_life_sec)
    if hl <= 0.0:
        raise ValueError(f"half_life_sec must be > 0 (got {hl}).")
    if age < 0.0:
        return 0.0
    if age == 0.0:
        return 1.0
    return math.exp(-_LN2 * age / hl)


@dataclass(frozen=True)
class AlphaInsight:
    """Canonical directional alpha-insight emitted by a signal source."""

    symbol: str
    direction: int | str
    magnitude: float
    confidence: float
    expiry_sec: float
    source_id: str
    generated_at_sec: float = 0.0
    metadata: dict[str, Any] = field(default_factory=dict)
    insight_id: str = ""

    def __post_init__(self) -> None:
        sym = str(self.symbol or "").strip()
        if not sym:
            raise ValueError("symbol must be a non-empty string.")
        src = str(self.source_id or "").strip()
        if not src:
            raise ValueError("source_id must be a non-empty string.")

        norm_dir = _normalize_direction(self.direction)
        mag = _require_finite_float("magnitude", self.magnitude)
        if mag < 0.0:
            raise ValueError(f"magnitude must be >= 0 (got {mag}).")
        conf = _require_finite_float("confidence", self.confidence)
        if conf < 0.0 or conf > 1.0:
            raise ValueError(f"confidence must be within [0, 1] (got {conf}).")
        exp_sec = _require_finite_float("expiry_sec", self.expiry_sec)
        if exp_sec <= 0.0:
            raise ValueError(f"expiry_sec must be > 0 (got {exp_sec}).")
        gen_sec = _require_finite_float("generated_at_sec", self.generated_at_sec)

        meta = dict(self.metadata) if self.metadata is not None else {}
        iid = str(self.insight_id or "").strip()
        if not iid:
            raw = f"{src}|{sym}|{norm_dir}|{mag:.10g}|{conf:.10g}|{gen_sec:.6f}|{exp_sec:.6f}"
            iid = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]

        object.__setattr__(self, "symbol", sym)
        object.__setattr__(self, "direction", norm_dir)
        object.__setattr__(self, "magnitude", mag)
        object.__setattr__(self, "confidence", conf)
        object.__setattr__(self, "expiry_sec", exp_sec)
        object.__setattr__(self, "source_id", src)
        object.__setattr__(self, "generated_at_sec", gen_sec)
        object.__setattr__(self, "metadata", meta)
        object.__setattr__(self, "insight_id", iid)

    @property
    def expires_at_sec(self) -> float:
        return self.generated_at_sec + self.expiry_sec

    @property
    def signed_expected_return(self) -> float:
        return float(self.direction) * self.magnitude

    @property
    def direction_label(self) -> str:
        if self.direction > 0:
            return "LONG"
        if self.direction < 0:
            return "SHORT"
        return "FLAT"

    def age_sec(self, now_sec: float) -> float:
        return _require_finite_float("now_sec", now_sec) - self.generated_at_sec

    def is_active(self, now_sec: float) -> bool:
        """Strictly causal active check: ``generated_at_sec <= now_sec < expires_at_sec``."""
        now = _require_finite_float("now_sec", now_sec)
        return self.generated_at_sec <= now < self.expires_at_sec

    def decay_weight(
        self, now_sec: float, *, half_life_sec: float | None = None
    ) -> float:
        """Causal exponential decay weight; returns 0.0 for future or expired insights."""
        now = _require_finite_float("now_sec", now_sec)
        if now < self.generated_at_sec or now >= self.expires_at_sec:
            return 0.0
        hl = self.expiry_sec * 0.5 if half_life_sec is None else half_life_sec
        return exponential_decay_weight(now - self.generated_at_sec, hl)

    def payload(self) -> dict[str, Any]:
        return {
            "insightId": self.insight_id,
            "symbol": self.symbol,
            "direction": self.direction,
            "directionLabel": self.direction_label,
            "magnitude": self.magnitude,
            "signedExpectedReturn": self.signed_expected_return,
            "confidence": self.confidence,
            "expirySec": self.expiry_sec,
            "generatedAtSec": self.generated_at_sec,
            "expiresAtSec": self.expires_at_sec,
            "sourceId": self.source_id,
            "metadata": dict(self.metadata),
        }


@dataclass(frozen=True)
class InsightOutcome:
    """Recorded realized outcome of a previously generated ``AlphaInsight``."""

    insight_id: str
    source_id: str
    symbol: str
    direction: int
    expected_return: float
    realized_return: float
    signed_realized_return: float
    confidence: float
    hit: bool | None  # None for FLAT insights
    brier_term: float | None  # (confidence - outcome)^2 for directional insights
    generated_at_sec: float
    horizon_sec: float
    eval_ts_sec: float


@dataclass(frozen=True)
class SourceScoreSummary:
    """Aggregated causal performance and calibration metrics for a source or overall."""

    source_id: str
    total_evaluated: int
    directional_evaluated: int
    hits: int
    hit_rate: float
    mean_expected_return: float
    mean_realized_return: float
    mean_signed_realized_return: float
    mean_confidence: float
    brier_score: float | None
    calibration_error: float | None
    quality_weight: float
    as_of_sec: float | None = None

    def payload(self) -> dict[str, Any]:
        return {
            "sourceId": self.source_id,
            "totalEvaluated": self.total_evaluated,
            "directionalEvaluated": self.directional_evaluated,
            "hits": self.hits,
            "hitRate": self.hit_rate,
            "meanExpectedReturn": self.mean_expected_return,
            "meanRealizedReturn": self.mean_realized_return,
            "meanSignedRealizedReturn": self.mean_signed_realized_return,
            "meanConfidence": self.mean_confidence,
            "brierScore": self.brier_score,
            "calibrationError": self.calibration_error,
            "qualityWeight": self.quality_weight,
            "asOfSec": self.as_of_sec,
        }


class InsightScorer:
    """Strictly causal tracker of per-source and overall alpha-insight performance.

    Causal guarantees:
    - ``record_outcome`` rejects any ``eval_ts_sec < insight.generated_at_sec + horizon_sec``
      with ``LookaheadBiasError``.
    - Query methods accept ``as_of_sec`` and strictly filter to outcomes with
      ``outcome.eval_ts_sec <= as_of_sec``, ensuring zero lookahead bias during replay.
    """

    def __init__(
        self,
        *,
        prior_strength: float = 5.0,
        prior_weight: float = 0.5,
        min_source_weight: float = 0.05,
        max_source_weight: float = 2.0,
        score_half_life_sec: float | None = None,
    ) -> None:
        self.prior_strength = max(0.0, _require_finite_float("prior_strength", prior_strength))
        self.prior_weight = max(0.0, _require_finite_float("prior_weight", prior_weight))
        self.min_source_weight = max(
            0.0, _require_finite_float("min_source_weight", min_source_weight)
        )
        self.max_source_weight = max(
            self.min_source_weight,
            _require_finite_float("max_source_weight", max_source_weight),
        )
        if score_half_life_sec is not None:
            hl = _require_finite_float("score_half_life_sec", score_half_life_sec)
            if hl <= 0.0:
                raise ValueError("score_half_life_sec must be > 0.")
            self.score_half_life_sec: float | None = hl
        else:
            self.score_half_life_sec = None

        self._lock = threading.Lock()
        self._outcomes: list[InsightOutcome] = []
        self._by_source: dict[str, list[InsightOutcome]] = {}

    @staticmethod
    def time_decay_weight(age_sec: float, half_life_sec: float) -> float:
        return exponential_decay_weight(age_sec, half_life_sec)

    def record_outcome(
        self,
        insight: AlphaInsight,
        *,
        realized_return: float,
        eval_ts_sec: float,
        horizon_sec: float | None = None,
    ) -> InsightOutcome:
        """Record a realized return for ``insight`` at ``eval_ts_sec``.

        Raises ``LookaheadBiasError`` if ``eval_ts_sec < insight.generated_at_sec + horizon``.
        """
        ret = _require_finite_float("realized_return", realized_return)
        eval_ts = _require_finite_float("eval_ts_sec", eval_ts_sec)
        horizon = (
            insight.expiry_sec
            if horizon_sec is None
            else _require_finite_float("horizon_sec", horizon_sec)
        )
        if horizon < 0.0:
            raise ValueError(f"horizon_sec must be >= 0 (got {horizon}).")

        min_eval_ts = insight.generated_at_sec + horizon
        if eval_ts < min_eval_ts - 1e-12:
            raise LookaheadBiasError(
                f"Lookahead bias detected: eval_ts_sec ({eval_ts}) < "
                f"generated_at_sec + horizon ({min_eval_ts}) for insight '{insight.insight_id}'."
            )

        signed_ret = float(insight.direction) * ret
        hit: bool | None = None
        brier_term: float | None = None
        if insight.direction != 0:
            is_hit = signed_ret > 0.0
            hit = is_hit
            outcome_val = 1.0 if is_hit else 0.0
            brier_term = (insight.confidence - outcome_val) ** 2

        rec = InsightOutcome(
            insight_id=insight.insight_id,
            source_id=insight.source_id,
            symbol=insight.symbol,
            direction=int(insight.direction),
            expected_return=insight.signed_expected_return,
            realized_return=ret,
            signed_realized_return=signed_ret,
            confidence=insight.confidence,
            hit=hit,
            brier_term=brier_term,
            generated_at_sec=insight.generated_at_sec,
            horizon_sec=horizon,
            eval_ts_sec=eval_ts,
        )
        with self._lock:
            self._outcomes.append(rec)
            self._by_source.setdefault(insight.source_id, []).append(rec)
        return rec

    def _summarize(
        self,
        source_id: str,
        records: list[InsightOutcome],
        as_of_sec: float | None,
    ) -> SourceScoreSummary:
        if as_of_sec is not None:
            cutoff = _require_finite_float("as_of_sec", as_of_sec)
            eligible = [r for r in records if r.eval_ts_sec <= cutoff]
        else:
            cutoff = None
            eligible = list(records)

        if not eligible:
            return SourceScoreSummary(
                source_id=source_id,
                total_evaluated=0,
                directional_evaluated=0,
                hits=0,
                hit_rate=0.0,
                mean_expected_return=0.0,
                mean_realized_return=0.0,
                mean_signed_realized_return=0.0,
                mean_confidence=0.0,
                brier_score=None,
                calibration_error=None,
                quality_weight=min(
                    self.max_source_weight,
                    max(self.min_source_weight, self.prior_weight),
                ),
                as_of_sec=cutoff,
            )

        # Optional recency decay weights over outcomes.
        ref_ts = cutoff if cutoff is not None else max(r.eval_ts_sec for r in eligible)
        weights: list[float] = []
        for r in eligible:
            if self.score_half_life_sec is not None:
                w = exponential_decay_weight(
                    max(0.0, ref_ts - r.eval_ts_sec), self.score_half_life_sec
                )
            else:
                w = 1.0
            weights.append(w)

        w_sum = sum(weights)
        if w_sum <= 1e-18:
            weights = [1.0] * len(eligible)
            w_sum = float(len(eligible))

        mean_exp = sum(w * r.expected_return for w, r in zip(weights, eligible)) / w_sum
        mean_real = sum(w * r.realized_return for w, r in zip(weights, eligible)) / w_sum
        mean_signed = (
            sum(w * r.signed_realized_return for w, r in zip(weights, eligible)) / w_sum
        )
        mean_conf_all = sum(w * r.confidence for w, r in zip(weights, eligible)) / w_sum

        dir_pairs = [(w, r) for w, r in zip(weights, eligible) if r.hit is not None]
        dir_count = len(dir_pairs)
        hits = sum(1 for _, r in dir_pairs if r.hit)

        if dir_count > 0:
            dir_w_sum = sum(w for w, _ in dir_pairs)
            hit_rate = (
                sum(w * (1.0 if r.hit else 0.0) for w, r in dir_pairs) / dir_w_sum
            )
            brier = (
                sum(w * float(r.brier_term or 0.0) for w, r in dir_pairs) / dir_w_sum
            )
            dir_mean_conf = sum(w * r.confidence for w, r in dir_pairs) / dir_w_sum
            cal_err = abs(dir_mean_conf - hit_rate)

            # Empirical quality score in [0, 2]:
            # Combines hit_rate (0..1) and Brier skill (1 - brier in 0..1),
            # with Bayesian shrinkage toward prior_weight for small samples.
            brier_skill = max(0.0, 1.0 - brier)
            raw_quality = 0.6 * hit_rate + 0.4 * brier_skill
            # Scale so 0.5 hit_rate + 0.75 brier_skill (~0.60) maps around ~0.6-1.0,
            # while strong sources (0.85 hit_rate, 0.90 brier_skill) approach >1.0.
            empirical_weight = raw_quality * 1.5
            shrunk = (
                dir_w_sum * empirical_weight + self.prior_strength * self.prior_weight
            ) / (dir_w_sum + self.prior_strength)
            quality_weight = min(
                self.max_source_weight, max(self.min_source_weight, shrunk)
            )
        else:
            hit_rate = 0.0
            brier = None
            cal_err = None
            quality_weight = min(
                self.max_source_weight,
                max(self.min_source_weight, self.prior_weight),
            )

        return SourceScoreSummary(
            source_id=source_id,
            total_evaluated=len(eligible),
            directional_evaluated=dir_count,
            hits=hits,
            hit_rate=hit_rate,
            mean_expected_return=mean_exp,
            mean_realized_return=mean_real,
            mean_signed_realized_return=mean_signed,
            mean_confidence=mean_conf_all,
            brier_score=brier,
            calibration_error=cal_err,
            quality_weight=quality_weight,
            as_of_sec=cutoff,
        )

    def get_source_score(
        self, source_id: str, *, as_of_sec: float | None = None
    ) -> SourceScoreSummary:
        src = str(source_id or "").strip()
        with self._lock:
            records = list(self._by_source.get(src, ()))
        return self._summarize(src, records, as_of_sec)

    def get_overall_score(
        self, *, as_of_sec: float | None = None
    ) -> SourceScoreSummary:
        with self._lock:
            records = list(self._outcomes)
        return self._summarize("__overall__", records, as_of_sec)

    def get_source_weight(
        self, source_id: str, *, as_of_sec: float | None = None
    ) -> float:
        return self.get_source_score(source_id, as_of_sec=as_of_sec).quality_weight

    def list_sources(self) -> list[str]:
        with self._lock:
            return sorted(self._by_source.keys())


@dataclass(frozen=True)
class CombinedSignal:
    """Per-symbol combined alpha signal ready for portfolio construction."""

    symbol: str
    expected_return: float
    target_weight: float
    direction: int
    confidence: float
    total_weight: float
    active_insight_count: int
    source_contributions: dict[str, float]
    as_of_sec: float

    def payload(self) -> dict[str, Any]:
        return {
            "symbol": self.symbol,
            "expectedReturn": self.expected_return,
            "targetWeight": self.target_weight,
            "direction": self.direction,
            "confidence": self.confidence,
            "totalWeight": self.total_weight,
            "activeInsightCount": self.active_insight_count,
            "sourceContributions": dict(self.source_contributions),
            "asOfSec": self.as_of_sec,
        }


def combine_insights(
    insights: Iterable[AlphaInsight],
    now_sec: float,
    *,
    scorer: InsightScorer | None = None,
    half_life_sec: float | None = None,
    long_only: bool = False,
    min_weight: float = 0.0,
    max_weight: float = 1.0,
    min_confidence: float = 0.0,
) -> dict[str, CombinedSignal]:
    """Combine active insights into per-symbol expected returns and normalized target weights.

    Zero-lookahead guarantees:
    - Insights with ``generated_at_sec > now_sec`` (future insights) are strictly excluded.
    - Expired insights (``now_sec >= generated_at_sec + expiry_sec``) have weight 0 and are excluded.
    - When ``scorer`` is supplied, source weights are queried causally with ``as_of_sec=now_sec``.
    """
    now = _require_finite_float("now_sec", now_sec)
    min_conf = _require_finite_float("min_confidence", min_confidence)
    if half_life_sec is not None:
        hl_override = _require_finite_float("half_life_sec", half_life_sec)
        if hl_override <= 0.0:
            raise ValueError("half_life_sec must be > 0.")
    else:
        hl_override = None

    # Cache causal source weights per source_id for this now_sec snapshot.
    source_weights: dict[str, float] = {}

    # Per-symbol accumulators:
    # symbol -> [num_expected, den_eff_w, conf_num, conf_den, active_count, source_weight_map]
    accum: dict[str, list[Any]] = {}

    for ins in insights:
        if ins.generated_at_sec > now:
            # Strict causality: never leak future insights.
            continue
        if now >= ins.expires_at_sec:
            # Expired insights contribute 0 weight.
            continue
        if ins.confidence < min_conf:
            continue

        decay = ins.decay_weight(now, half_life_sec=hl_override)
        if decay <= 0.0:
            continue

        if scorer is not None:
            if ins.source_id not in source_weights:
                source_weights[ins.source_id] = scorer.get_source_weight(
                    ins.source_id, as_of_sec=now
                )
            src_w = source_weights[ins.source_id]
        else:
            src_w = 1.0

        base_w = decay * src_w
        eff_w = base_w * ins.confidence
        if eff_w <= 0.0 or not math.isfinite(eff_w):
            continue

        bucket = accum.get(ins.symbol)
        if bucket is None:
            bucket = [0.0, 0.0, 0.0, 0.0, 0, {}]
            accum[ins.symbol] = bucket

        bucket[0] += eff_w * ins.signed_expected_return
        bucket[1] += eff_w
        bucket[2] += base_w * ins.confidence
        bucket[3] += base_w
        bucket[4] += 1
        src_map: dict[str, float] = bucket[5]
        src_map[ins.source_id] = src_map.get(ins.source_id, 0.0) + eff_w

    if not accum:
        return {}

    symbols = sorted(accum.keys())
    raw_expected: dict[str, float] = {}
    avg_conf: dict[str, float] = {}
    total_weights: dict[str, float] = {}
    counts: dict[str, int] = {}
    contrib_maps: dict[str, dict[str, float]] = {}

    for sym in symbols:
        num_exp, den_w, c_num, c_den, cnt, src_map = accum[sym]
        raw_expected[sym] = num_exp / den_w if den_w > 0.0 else 0.0
        avg_conf[sym] = (
            min(1.0, max(0.0, c_num / c_den)) if c_den > 0.0 else 0.0
        )
        total_weights[sym] = den_w
        counts[sym] = cnt
        contrib_maps[sym] = {
            k: (v / den_w if den_w > 0.0 else 0.0) for k, v in sorted(src_map.items())
        }

    # Normalize target weights across symbols.
    target_weights: dict[str, float] = {sym: 0.0 for sym in symbols}
    if long_only:
        pos_scores = [max(0.0, raw_expected[sym]) for sym in symbols]
        total_pos = sum(pos_scores)
        if total_pos > 1e-15:
            raw_w = [s / total_pos for s in pos_scores]
            proj = project_weights(raw_w, min_weight=min_weight, max_weight=max_weight)
            for sym, w in zip(symbols, proj):
                target_weights[sym] = float(w)
    else:
        abs_total = sum(abs(raw_expected[sym]) for sym in symbols)
        if abs_total > 1e-15:
            lim = max(0.0, _require_finite_float("max_weight", max_weight))
            signed = [raw_expected[sym] / abs_total for sym in symbols]
            clipped = [max(-lim, min(lim, w)) for w in signed]
            clip_norm = sum(abs(w) for w in clipped)
            if clip_norm > 1.0 + 1e-12:
                clipped = [w / clip_norm for w in clipped]
            for sym, w in zip(symbols, clipped):
                target_weights[sym] = float(w)

    out: dict[str, CombinedSignal] = {}
    for sym in symbols:
        er = raw_expected[sym]
        direction = 1 if er > 1e-12 else (-1 if er < -1e-12 else 0)
        out[sym] = CombinedSignal(
            symbol=sym,
            expected_return=er,
            target_weight=target_weights[sym],
            direction=direction,
            confidence=avg_conf[sym],
            total_weight=total_weights[sym],
            active_insight_count=counts[sym],
            source_contributions=contrib_maps[sym],
            as_of_sec=now,
        )
    return out


def expected_returns_from_signals(
    signals: Mapping[str, CombinedSignal],
) -> dict[str, float]:
    """Extract ``{symbol: expected_return}`` mapping for downstream portfolio optimizers."""
    return {sym: sig.expected_return for sym, sig in signals.items()}


def target_weights_from_signals(
    signals: Mapping[str, CombinedSignal],
    *,
    long_only: bool = True,
    min_weight: float = 0.0,
    max_weight: float = 1.0,
) -> dict[str, float]:
    """Extract normalized target weights compatible with ``portfolio.optimizer.project_weights``."""
    if not signals:
        return {}
    symbols = list(signals.keys())
    if long_only:
        raw = [max(0.0, signals[sym].expected_return) for sym in symbols]
        total = sum(raw)
        if total <= 1e-15:
            raw = [1.0 / len(symbols)] * len(symbols)
        else:
            raw = [x / total for x in raw]
        proj = project_weights(raw, min_weight=min_weight, max_weight=max_weight)
        return {sym: float(w) for sym, w in zip(symbols, proj)}
    abs_total = sum(abs(signals[sym].expected_return) for sym in symbols)
    if abs_total <= 1e-15:
        return {sym: 0.0 for sym in symbols}
    lim = max(0.0, _require_finite_float("max_weight", max_weight))
    return {
        sym: max(-lim, min(lim, signals[sym].expected_return / abs_total))
        for sym in symbols
    }


def apply_alpha_tilts(
    base_plan: AllocationPlan,
    signals: Mapping[str, CombinedSignal],
    *,
    tilt_strength: float = 0.25,
    min_weight: float = 0.0,
    max_weight: float = 1.0,
) -> dict[str, float]:
    """Blend a ``portfolio.optimizer.AllocationPlan`` with alpha signals via simplex projection.

    Uses ``project_weights`` so the resulting weights satisfy exact simplex and box bounds.
    """
    strength = _require_finite_float("tilt_strength", tilt_strength)
    if strength < 0.0 or strength > 1.0:
        raise ValueError(f"tilt_strength must be in [0, 1] (got {strength}).")
    if not base_plan.weights:
        return {}

    symbols = list(base_plan.weights.keys())
    base_w = [float(base_plan.weights[sym]) for sym in symbols]

    # Convert active signals on the plan's universe into a long-only alpha tilt vector.
    alpha_scores = [
        max(0.0, signals[sym].expected_return) if sym in signals else 0.0
        for sym in symbols
    ]
    alpha_sum = sum(alpha_scores)
    if alpha_sum <= 1e-15 or strength == 0.0:
        proj = project_weights(base_w, min_weight=min_weight, max_weight=max_weight)
        return {sym: float(w) for sym, w in zip(symbols, proj)}

    alpha_w = [s / alpha_sum for s in alpha_scores]
    blended = [(1.0 - strength) * bw + strength * aw for bw, aw in zip(base_w, alpha_w)]
    proj = project_weights(blended, min_weight=min_weight, max_weight=max_weight)
    return {sym: float(w) for sym, w in zip(symbols, proj)}
