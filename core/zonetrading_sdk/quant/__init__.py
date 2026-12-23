"""Zero-dependency quantitative analytics, sizing, validation, and sweep library."""

from __future__ import annotations

from zonetrading_sdk.quant.benchmark import (
    BenchmarkReport,
    compute_benchmark_report,
    equity_to_returns,
)
from zonetrading_sdk.quant.lookahead import (
    LookaheadReport,
    LookaheadViolation,
    detect_lookahead_bias,
    scan_script_for_lookahead_patterns,
)
from zonetrading_sdk.quant.metrics import compute_performance_metrics
from zonetrading_sdk.quant.strategy_diagnostics import (
    classify_trading_session,
    compare_before_after,
    compute_strategy_diagnostics,
    run_anti_overfit_suite,
)
from zonetrading_sdk.quant.regime import (
    DeflatedSharpeReport,
    RegimeLabel,
    RegimeState,
    deflated_sharpe_ratio,
    detect_market_regime,
)
from zonetrading_sdk.quant.risk_analytics import (
    PortfolioRiskReport,
    StressScenarioResult,
    VarCvarMetric,
    compute_portfolio_risk_report,
    correlation_matrix,
    covariance_matrix,
    historical_var_cvar,
    parametric_var,
    stress_test_scenarios,
)
from zonetrading_sdk.quant.sizing import (
    fixed_risk_pct,
    kelly_fraction,
    round_to_spec,
    volatility_atr_sizing,
)
from zonetrading_sdk.quant.sweep import parameter_sweep
from zonetrading_sdk.quant.validation import (
    assess_overfit_risk,
    monte_carlo_drawdown,
    split_is_oos,
    walk_forward_windows,
)

__all__ = [
    # Benchmark attribution
    "BenchmarkReport",
    "compute_benchmark_report",
    "equity_to_returns",
    # Portfolio risk analytics
    "PortfolioRiskReport",
    "StressScenarioResult",
    "VarCvarMetric",
    "compute_portfolio_risk_report",
    "correlation_matrix",
    "covariance_matrix",
    "historical_var_cvar",
    "parametric_var",
    "stress_test_scenarios",
    # Regime detection & Deflated Sharpe
    "DeflatedSharpeReport",
    "RegimeLabel",
    "RegimeState",
    "deflated_sharpe_ratio",
    "detect_market_regime",
    # Metrics, sizing, validation, diagnostics, lookahead & sweep
    "LookaheadReport",
    "LookaheadViolation",
    "assess_overfit_risk",
    "classify_trading_session",
    "compare_before_after",
    "compute_performance_metrics",
    "compute_strategy_diagnostics",
    "detect_lookahead_bias",
    "fixed_risk_pct",
    "kelly_fraction",
    "monte_carlo_drawdown",
    "parameter_sweep",
    "round_to_spec",
    "run_anti_overfit_suite",
    "scan_script_for_lookahead_patterns",
    "split_is_oos",
    "volatility_atr_sizing",
    "walk_forward_windows",
]
