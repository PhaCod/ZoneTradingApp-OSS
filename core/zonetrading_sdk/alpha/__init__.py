"""Modular Alpha-Insight Scoring Pipeline (Issue #83).

Canonical alpha-insight contract, strictly causal insight scorer with exponential
time-decay, and multi-source signal combiner compatible with ``portfolio.optimizer``.
"""

from zonetrading_sdk.alpha.insights import (
    AlphaInsight,
    CombinedSignal,
    InsightOutcome,
    InsightScorer,
    LookaheadBiasError,
    SourceScoreSummary,
    apply_alpha_tilts,
    combine_insights,
    expected_returns_from_signals,
    exponential_decay_weight,
    target_weights_from_signals,
)

__all__ = [
    "AlphaInsight",
    "CombinedSignal",
    "InsightOutcome",
    "InsightScorer",
    "LookaheadBiasError",
    "SourceScoreSummary",
    "apply_alpha_tilts",
    "combine_insights",
    "expected_returns_from_signals",
    "exponential_decay_weight",
    "target_weights_from_signals",
]
