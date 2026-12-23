"""Portfolio aggregation, optimization, rebalancing, and NAV history persistence."""

from __future__ import annotations

from zonetrading_sdk.portfolio.aggregator import (
    FxRateProvider,
    PortfolioAggregator,
    default_fx_rate,
    normalize_underlying,
)
from zonetrading_sdk.portfolio.optimizer import (
    AllocationMethod,
    AllocationPlan,
    equal_weight,
    inverse_volatility,
    max_sharpe,
    min_variance,
    project_weights,
    risk_parity,
)
from zonetrading_sdk.portfolio.rebalancer import (
    RebalanceActionHint,
    RebalanceOrderProposal,
    RebalancePlan,
    build_rebalance_plan,
    positions_from_snapshots,
)

__all__ = [
    # Aggregator
    "FxRateProvider",
    "PortfolioAggregator",
    "default_fx_rate",
    "normalize_underlying",
    # Optimizer
    "AllocationMethod",
    "AllocationPlan",
    "equal_weight",
    "inverse_volatility",
    "max_sharpe",
    "min_variance",
    "project_weights",
    "risk_parity",
    # Rebalancer
    "RebalanceActionHint",
    "RebalanceOrderProposal",
    "RebalancePlan",
    "build_rebalance_plan",
    "positions_from_snapshots",
]
