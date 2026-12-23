"""Equities module: corporate actions, fundamentals factor scoring, and universe screening."""

from __future__ import annotations

from zonetrading_sdk.equities.corporate_actions import (
    AdjustedBar,
    CorporateAction,
    CorporateActionKind,
    adjust_bars,
    to_canonical_bars,
)
from zonetrading_sdk.equities.fundamentals import (
    DEFAULT_FACTOR_WEIGHTS,
    FactorScore,
    FundamentalSnapshot,
    score_universe_factors,
)
from zonetrading_sdk.equities.screener import (
    ScreenerCandidate,
    ScreenerDomain,
    ScreenerOperator,
    ScreenerRule,
    UniverseScreener,
    compute_technical_metrics,
)

__all__ = [
    "CorporateActionKind",
    "CorporateAction",
    "AdjustedBar",
    "adjust_bars",
    "to_canonical_bars",
    "DEFAULT_FACTOR_WEIGHTS",
    "FundamentalSnapshot",
    "FactorScore",
    "score_universe_factors",
    "ScreenerOperator",
    "ScreenerDomain",
    "ScreenerRule",
    "ScreenerCandidate",
    "UniverseScreener",
    "compute_technical_metrics",
]
