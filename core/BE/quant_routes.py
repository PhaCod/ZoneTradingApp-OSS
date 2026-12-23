"""Scoped FastAPI endpoints under ``/api/quant/*`` for quant analytics, rebalancing, and screening.

Implements Contract Section 6 (``docs/quant-investment-sdk-contract.md``):
- ``POST /api/quant/benchmark-risk`` (Agent scope: ``read:portfolio`` or ``run:backtest``)
- ``POST /api/quant/rebalance/plan`` (Agent scope: ``read:portfolio``, plus ``propose:live`` when ``createProposal=true``)
- ``POST /api/quant/screen`` (Agent scope: ``read:market`` or ``run:backtest``)

Safety invariants:
- Never imports ``MetaTrader5`` or ``BE.app`` at import time.
- Accepts both Human JWT and Scoped Agent PAT via ``access_control.principal_for`` +
  ``agent_auth.require_agent_scope`` (Human JWT passes all scope checks).
- Never executes live orders directly; ``createProposal=true`` only submits pending
  proposals through ``BE.agent_proposals.create_proposal``.
- Guarantees strictly finite JSON responses (``allow_nan=False``).
"""

from __future__ import annotations

import json
import math
from typing import Any, Literal, Sequence

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, Field

from BE import access_control, agent_auth, agent_proposals
from zonetrading_sdk.equities import (
    FundamentalSnapshot,
    ScreenerDomain,
    ScreenerOperator,
    ScreenerRule,
    UniverseScreener,
)
from zonetrading_sdk.models import SymbolSpec
from zonetrading_sdk.portfolio import (
    AllocationPlan,
    build_rebalance_plan,
    equal_weight,
    inverse_volatility,
    max_sharpe,
    min_variance,
    risk_parity,
)
from zonetrading_sdk.quant import (
    compute_benchmark_report,
    compute_portfolio_risk_report,
    deflated_sharpe_ratio,
    detect_market_regime,
    equity_to_returns,
)

router = APIRouter(prefix="/api/quant", tags=["quant"])

_VALID_SCREENER_OPERATORS: frozenset[str] = frozenset(
    {"gt", "gte", "lt", "lte", "eq", "between"}
)
_VALID_SCREENER_DOMAINS: frozenset[str] = frozenset(
    {"fundamental", "technical", "liquidity", "factor"}
)


# --- Auth & Principal Helpers -------------------------------------------------


def _require_authenticated_principal(authorization: str | None) -> access_control.Principal:
    if not authorization:
        raise access_control.http_error(401, access_control.SESSION_INVALID)
    principal = access_control.principal_for(authorization)
    if not principal.authenticated or not principal.user_id:
        raise access_control.http_error(401, access_control.SESSION_INVALID)
    return principal


def _require_scope(
    authorization: str | None,
    required_scope: str | Sequence[str],
) -> access_control.Principal:
    principal = _require_authenticated_principal(authorization)
    agent_auth.require_agent_scope(principal, required_scope, allow_human=True)
    return principal


def _actor_identity(principal: access_control.Principal) -> tuple[str, str]:
    if principal.is_agent:
        return "agent", str(principal.agent_token_id or "")
    return "human", str(principal.user_id or "")


def _assert_finite_json(payload: dict[str, Any]) -> dict[str, Any]:
    """Verify payload serializes cleanly with ``allow_nan=False``."""
    try:
        json.dumps(payload, allow_nan=False)
    except ValueError as exc:
        raise HTTPException(
            500,
            {
                "code": "non_finite_response",
                "message": f"Quant computation produced non-finite value: {exc}",
            },
        ) from exc
    return payload


def _opt_float(raw: Any) -> float | None:
    if raw is None or isinstance(raw, bool):
        return None
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return None
    return val if math.isfinite(val) else None


def _parse_symbol_specs(raw_specs: dict[str, dict[str, Any]] | None) -> dict[str, SymbolSpec] | None:
    if not raw_specs:
        return None
    parsed: dict[str, SymbolSpec] = {}
    for sym, cfg in raw_specs.items():
        if not isinstance(cfg, dict):
            continue
        symbol_name = str(cfg.get("symbol") or sym).strip()
        if not symbol_name:
            continue
        min_qty = _opt_float(cfg.get("min_qty", cfg.get("minQty")))
        qty_step = _opt_float(cfg.get("qty_step", cfg.get("qtyStep")))
        max_qty = _opt_float(cfg.get("max_qty", cfg.get("maxQty")))
        tick_size = _opt_float(cfg.get("tick_size", cfg.get("tickSize")))
        contract_size = _opt_float(cfg.get("contract_size", cfg.get("contractSize")))
        stops_level = _opt_float(cfg.get("stops_level", cfg.get("stopsLevel")))
        price_band_low = _opt_float(cfg.get("price_band_low", cfg.get("priceBandLow")))
        price_band_high = _opt_float(cfg.get("price_band_high", cfg.get("priceBandHigh")))
        quote_currency = str(cfg.get("quote_currency") or cfg.get("quoteCurrency") or "USD")
        parsed[sym] = SymbolSpec(
            symbol=symbol_name,
            min_qty=min_qty if min_qty is not None else 0.0,
            qty_step=qty_step if qty_step is not None else 0.01,
            max_qty=max_qty if max_qty is not None else 1_000_000_000.0,
            tick_size=tick_size if tick_size is not None else 0.01,
            contract_size=contract_size if contract_size is not None else 1.0,
            stops_level=stops_level if stops_level is not None else 0.0,
            quote_currency=quote_currency,
            price_band_low=price_band_low,
            price_band_high=price_band_high,
        )
    return parsed or None


def _parse_fundamental_snapshot(item: dict[str, Any]) -> FundamentalSnapshot:
    symbol = str(item.get("symbol") or "").strip()
    if not symbol:
        raise HTTPException(
            422,
            {
                "code": "invalid_snapshot",
                "message": "Each snapshot must include a non-empty 'symbol'.",
            },
        )
    as_of_raw = item.get("as_of_sec", item.get("asOfSec", 0))
    try:
        as_of_sec = int(as_of_raw) if as_of_raw is not None else 0
    except (TypeError, ValueError):
        as_of_sec = 0

    return FundamentalSnapshot(
        symbol=symbol,
        pe=_opt_float(item.get("pe")),
        pb=_opt_float(item.get("pb")),
        roe=_opt_float(item.get("roe")),
        roa=_opt_float(item.get("roa")),
        eps_growth=_opt_float(item.get("eps_growth", item.get("epsGrowth"))),
        revenue_growth=_opt_float(item.get("revenue_growth", item.get("revenueGrowth"))),
        debt_to_equity=_opt_float(item.get("debt_to_equity", item.get("debtToEquity"))),
        free_cash_flow=_opt_float(item.get("free_cash_flow", item.get("freeCashFlow"))),
        market_cap=_opt_float(item.get("market_cap", item.get("marketCap"))),
        avg_daily_value=_opt_float(item.get("avg_daily_value", item.get("avgDailyValue"))),
        sector=str(item.get("sector") or ""),
        currency=str(item.get("currency") or "VND"),
        as_of_sec=as_of_sec,
    )


def _parse_screener_rule(item: dict[str, Any]) -> ScreenerRule:
    field_name = str(item.get("field") or "").strip()
    operator = str(item.get("operator") or "").strip()
    domain = str(item.get("domain") or "fundamental").strip()
    value = _opt_float(item.get("value"))
    upper_value = _opt_float(item.get("upper_value", item.get("upperValue")))
    required = bool(item.get("required", True))

    if not field_name:
        raise HTTPException(
            422,
            {"code": "invalid_screener_rule", "message": "Rule 'field' is required."},
        )
    if operator not in _VALID_SCREENER_OPERATORS:
        raise HTTPException(
            422,
            {
                "code": "invalid_screener_rule",
                "message": f"Unsupported screener operator '{operator}'.",
            },
        )
    if domain not in _VALID_SCREENER_DOMAINS:
        raise HTTPException(
            422,
            {
                "code": "invalid_screener_rule",
                "message": f"Unsupported screener domain '{domain}'.",
            },
        )
    if value is None:
        raise HTTPException(
            422,
            {"code": "invalid_screener_rule", "message": "Rule 'value' must be a finite number."},
        )
    if operator == "between" and upper_value is None:
        raise HTTPException(
            422,
            {
                "code": "invalid_screener_rule",
                "message": "Operator 'between' requires a finite 'upperValue'.",
            },
        )

    return ScreenerRule(
        field=field_name,
        operator=operator,  # type: ignore[arg-type]
        value=value,
        upper_value=upper_value,
        domain=domain,  # type: ignore[arg-type]
        required=required,
    )


# --- Request Models -----------------------------------------------------------


class BenchmarkRiskRequest(BaseModel):
    strategyReturns: list[float] | None = None
    strategyEquity: list[float] | None = None
    benchmarkReturns: list[float] | None = None
    benchmarkEquity: list[float] | None = None
    returnSeries: dict[str, list[float]] | None = None
    weights: dict[str, float] | None = None
    portfolioValue: float = 100_000.0
    bars: list[dict[str, Any]] | None = None
    adxPeriod: int = 14
    slopePeriod: int = 20
    volPeriod: int = 20
    volLookback: int = 100
    sharpe: float | None = None
    trials: int | None = None
    nObs: int | None = None
    skew: float = 0.0
    kurtosis: float = 3.0
    periodsPerYear: float = 252.0
    riskFreeRateAnnual: float = 0.0


class RebalancePlanRequest(BaseModel):
    method: Literal[
        "equal_weight",
        "inverse_volatility",
        "risk_parity",
        "min_variance",
        "max_sharpe",
    ] | None = None
    returnSeries: dict[str, list[float]] | None = None
    targetWeights: dict[str, float] | None = None
    currentPositions: dict[str, float] = Field(default_factory=dict)
    prices: dict[str, float] = Field(default_factory=dict)
    totalEquity: float
    symbolSpecs: dict[str, dict[str, Any]] | None = None
    allowShortBySymbol: dict[str, bool] | None = None
    defaultAllowShort: bool = False
    driftThreshold: float = 0.02
    reportingCurrency: str = "USD"
    providerId: str = ""
    accountId: str = ""
    minWeight: float = 0.0
    maxWeight: float = 1.0
    riskFreeRateAnnual: float = 0.0
    periodsPerYear: float = 252.0
    createProposal: bool = False
    proposalTitle: str | None = None
    proposalRationale: str | None = None
    stopLossPct: float | None = None
    expiresInMinutes: int = agent_proposals.DEFAULT_EXPIRES_IN_MINUTES


class ScreenRequest(BaseModel):
    snapshots: list[dict[str, Any]] = Field(default_factory=list)
    barsBySymbol: dict[str, list[dict[str, Any]]] | None = None
    rules: list[dict[str, Any]] = Field(default_factory=list)
    factorWeights: dict[str, float] | None = None
    momentumReturns: dict[str, float] | None = None
    onlyPassed: bool = False
    topN: int | None = None


# --- Routes -------------------------------------------------------------------


@router.post("/benchmark-risk")
def post_benchmark_risk(
    body: BenchmarkRiskRequest,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    """Compute benchmark attribution, portfolio risk, regime, and Deflated Sharpe."""

    _require_scope(authorization, ("read:portfolio", "run:backtest"))

    strat_returns: list[float] | None = None
    if body.strategyReturns is not None:
        strat_returns = list(body.strategyReturns)
    elif body.strategyEquity is not None:
        strat_returns = equity_to_returns(body.strategyEquity)

    bench_returns: list[float] | None = None
    if body.benchmarkReturns is not None:
        bench_returns = list(body.benchmarkReturns)
    elif body.benchmarkEquity is not None:
        bench_returns = equity_to_returns(body.benchmarkEquity)

    benchmark_payload: dict[str, Any] | None = None
    if strat_returns is not None and bench_returns is not None:
        benchmark_payload = compute_benchmark_report(
            strat_returns,
            bench_returns,
            periods_per_year=body.periodsPerYear,
            risk_free_rate_annual=body.riskFreeRateAnnual,
        ).payload()

    risk_payload: dict[str, Any] | None = None
    if body.returnSeries:
        if body.weights is not None:
            resolved_weights = dict(body.weights)
        else:
            n_sym = len(body.returnSeries)
            resolved_weights = {sym: (1.0 / n_sym) for sym in body.returnSeries}
        risk_payload = compute_portfolio_risk_report(
            body.returnSeries,
            resolved_weights,
            portfolio_value=body.portfolioValue,
            periods_per_year=body.periodsPerYear,
        ).payload()

    regime_payload: dict[str, Any] | None = None
    if body.bars:
        regime_payload = detect_market_regime(
            body.bars,
            adx_period=body.adxPeriod,
            slope_period=body.slopePeriod,
            vol_period=body.volPeriod,
            vol_lookback=body.volLookback,
        ).payload()

    dsr_payload: dict[str, Any] | None = None
    if body.sharpe is not None and body.trials is not None and body.nObs is not None:
        dsr_payload = deflated_sharpe_ratio(
            body.sharpe,
            trials=body.trials,
            n_obs=body.nObs,
            skew=body.skew,
            kurtosis=body.kurtosis,
        ).payload()

    return _assert_finite_json(
        {
            "benchmarkReport": benchmark_payload,
            "riskReport": risk_payload,
            "regimeState": regime_payload,
            "deflatedSharpe": dsr_payload,
        }
    )


@router.post("/rebalance/plan")
def post_rebalance_plan(
    body: RebalancePlanRequest,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    """Compute optimal allocation + rebalance plan and optionally submit pending proposals."""

    principal = _require_scope(authorization, "read:portfolio")
    if body.createProposal:
        agent_auth.require_agent_scope(principal, "propose:live", allow_human=True)

    allocation_plan: AllocationPlan | None = None
    if body.targetWeights:
        resolved_targets = dict(body.targetWeights)
    else:
        if body.method is None:
            raise HTTPException(
                422,
                {
                    "code": "invalid_rebalance_request",
                    "message": "Provide either 'targetWeights' or an optimization 'method'.",
                },
            )
        try:
            if body.method == "equal_weight":
                symbols = (
                    list(body.returnSeries.keys())
                    if body.returnSeries
                    else (list(body.prices.keys()) or list(body.currentPositions.keys()))
                )
                if not symbols:
                    raise HTTPException(
                        422,
                        {
                            "code": "invalid_rebalance_request",
                            "message": "No symbols provided for equal_weight allocation.",
                        },
                    )
                allocation_plan = equal_weight(symbols)
            else:
                if not body.returnSeries:
                    raise HTTPException(
                        422,
                        {
                            "code": "invalid_rebalance_request",
                            "message": f"'returnSeries' is required for optimization method '{body.method}'.",
                        },
                    )
                if body.method == "inverse_volatility":
                    allocation_plan = inverse_volatility(
                        body.returnSeries,
                        min_weight=body.minWeight,
                        max_weight=body.maxWeight,
                    )
                elif body.method == "risk_parity":
                    allocation_plan = risk_parity(
                        body.returnSeries,
                        min_weight=body.minWeight,
                        max_weight=body.maxWeight,
                    )
                elif body.method == "min_variance":
                    allocation_plan = min_variance(
                        body.returnSeries,
                        min_weight=body.minWeight,
                        max_weight=body.maxWeight,
                    )
                elif body.method == "max_sharpe":
                    allocation_plan = max_sharpe(
                        body.returnSeries,
                        risk_free_rate_annual=body.riskFreeRateAnnual,
                        periods_per_year=body.periodsPerYear,
                        min_weight=body.minWeight,
                        max_weight=body.maxWeight,
                    )
        except ValueError as exc:
            raise HTTPException(
                422,
                {"code": "invalid_optimization_params", "message": str(exc)},
            ) from exc
        assert allocation_plan is not None
        resolved_targets = allocation_plan.weights

    parsed_specs = _parse_symbol_specs(body.symbolSpecs)
    rebalance_plan = build_rebalance_plan(
        resolved_targets,
        body.currentPositions,
        body.prices,
        body.totalEquity,
        symbol_specs=parsed_specs,
        allow_short_by_symbol=body.allowShortBySymbol,
        default_allow_short=body.defaultAllowShort,
        drift_threshold=body.driftThreshold,
        reporting_currency=body.reportingCurrency,
        provider_id=body.providerId,
        account_id=body.accountId,
    )

    created_proposals: list[dict[str, Any]] = []
    if body.createProposal:
        actor_type, _ = _actor_identity(principal)
        token_id = principal.agent_token_id if principal.is_agent else None
        owner_id = str(principal.user_id)
        base_title = (body.proposalTitle or "").strip() or (
            f"Rebalance Plan ({body.method or 'custom'})"
        )
        base_rationale = (body.proposalRationale or "").strip() or (
            f"Rebalance plan across {len(rebalance_plan.target_weights)} symbols "
            f"(max drift {rebalance_plan.max_abs_drift:.2%})."
        )

        # 1. Submit reduce/exit legs as a single portfolio_adjustment proposal.
        adjustment_payload = rebalance_plan.to_portfolio_adjustment_payload()
        if adjustment_payload.get("changes"):
            adj_proposal = agent_proposals.create_proposal(
                owner_id,
                kind="portfolio_adjustment",
                title=f"{base_title} - Reduce/Exit",
                rationale=base_rationale,
                payload=adjustment_payload,
                token_id=token_id,
                actor_type=actor_type,
                expires_in_minutes=body.expiresInMinutes,
            )
            created_proposals.append(adj_proposal)

        # 2. Submit BUY legs as individual live_order proposals (never executed directly).
        buy_payloads = rebalance_plan.to_live_order_payloads()
        for buy_payload in buy_payloads:
            order_payload = dict(buy_payload)
            if (
                body.stopLossPct is not None
                and math.isfinite(body.stopLossPct)
                and 0.0 < body.stopLossPct < 1.0
            ):
                est_price = float(order_payload.get("estimatedPrice") or 0.0)
                if est_price > 0.0:
                    order_payload["stopLoss"] = round(
                        est_price * (1.0 - float(body.stopLossPct)), 8
                    )
            buy_proposal = agent_proposals.create_proposal(
                owner_id,
                kind="live_order",
                title=f"{base_title} - BUY {order_payload['symbol']}",
                rationale=str(order_payload.get("rationale") or base_rationale),
                payload=order_payload,
                token_id=token_id,
                actor_type=actor_type,
                expires_in_minutes=body.expiresInMinutes,
            )
            created_proposals.append(buy_proposal)

    return _assert_finite_json(
        {
            "allocationPlan": allocation_plan.payload() if allocation_plan is not None else None,
            "rebalancePlan": rebalance_plan.payload(),
            "createdProposals": created_proposals,
        }
    )


@router.post("/screen")
def post_screen(
    body: ScreenRequest,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    """Run multi-criteria UniverseScreener over submitted fundamentals and optional bars."""

    _require_scope(authorization, ("read:market", "run:backtest"))

    parsed_snapshots = [_parse_fundamental_snapshot(item) for item in body.snapshots]
    parsed_rules = [_parse_screener_rule(item) for item in body.rules]

    screener = UniverseScreener(rules=parsed_rules, factor_weights=body.factorWeights)
    all_candidates = screener.screen(
        parsed_snapshots,
        bars_by_symbol=body.barsBySymbol,
        momentum_returns=body.momentumReturns,
        only_passed=False,
        top_n=None,
    )

    total_count = len(all_candidates)
    passed_count = sum(1 for cand in all_candidates if cand.passed)

    filtered = [cand for cand in all_candidates if cand.passed] if body.onlyPassed else all_candidates
    if body.topN is not None and body.topN >= 0:
        filtered = filtered[: body.topN]

    return _assert_finite_json(
        {
            "candidates": [cand.payload() for cand in filtered],
            "totalCount": total_count,
            "passedCount": passed_count,
        }
    )
