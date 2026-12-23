"""REST routes for Issue #40: Autonomous Bot Mode, Circuit Breaker & Emergency Kill Switch.

Security invariants:
- Default mode for every account is ``APPROVAL_REQUIRED`` (Autonomous OFF).
- Enabling/disabling Autonomous Mode, toggling Kill Switch, or resetting Circuit Breakers
  STRICTLY requires an authenticated Human JWT session (Agent PATs get ``403 human_session_required``).
- ``AUTONOMOUS_LIVE`` requires explicit ``confirmLive=True`` in the request body.
"""

from __future__ import annotations

import os
import time
from typing import Any, Callable, Literal

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, Field

from BE import access_control, agent_auth, agent_risk
from zonetrading_sdk.errors import CanonicalBrokerError
from zonetrading_sdk.execution.autonomous import (
    AutonomousExecutionGuard,
    default_autonomous_guard,
)
from zonetrading_sdk.execution.registry import ConnectorRegistry
from zonetrading_sdk.execution.router import ExecutionRouter
from zonetrading_sdk.models import OrderRequest

router = APIRouter(prefix="/api/execution", tags=["execution-autonomy"])

_router_provider: Callable[[], ExecutionRouter] | None = None
_default_registry = ConnectorRegistry()
_default_router = ExecutionRouter(_default_registry, autonomous_guard=default_autonomous_guard())


def set_execution_router_provider(provider: Callable[[], ExecutionRouter] | None) -> None:
    """Allow runtime / test DI of the ExecutionRouter (e.g. with FakeConnector/PaperConnector)."""
    global _router_provider
    _router_provider = provider


def get_execution_router() -> ExecutionRouter:
    if _router_provider is not None:
        return _router_provider()
    return _default_router


def get_autonomous_guard() -> AutonomousExecutionGuard:
    return get_execution_router().autonomous_guard


def is_unified_router_enabled() -> bool:
    """Return True when opt-in ``ZONETRADING_UNIFIED_ROUTER`` is active."""
    raw = os.getenv("ZONETRADING_UNIFIED_ROUTER", "").strip().lower()
    return raw in {"1", "true", "yes", "on"}


def get_news_blackout_filter(
    owner_id: str | None = None,
    *,
    enabled: bool | None = None,
    minutes_before: int | None = None,
    minutes_after: int | None = None,
) -> Any | None:
    """Build a ``NewsBlackoutFilter`` backed by ``EventFeedStore`` (graceful None if unavailable)."""
    try:
        from BE.events_routes import get_event_feed_store
        from zonetrading_sdk.events_feed import NewsBlackoutConfig, NewsBlackoutFilter
    except Exception:
        return None

    policy = agent_risk.get_policy(owner_id) if owner_id else None
    resolved_enabled = (
        bool(enabled)
        if enabled is not None
        else (bool(policy.news_blackout_enabled) if policy is not None else False)
    )
    resolved_before = (
        int(minutes_before)
        if minutes_before is not None
        else (int(policy.news_blackout_minutes_before) if policy is not None else 15)
    )
    resolved_after = (
        int(minutes_after)
        if minutes_after is not None
        else (int(policy.news_blackout_minutes_after) if policy is not None else 15)
    )
    store = get_event_feed_store()
    config = NewsBlackoutConfig(
        enabled=resolved_enabled,
        minutes_before=max(0, resolved_before),
        minutes_after=max(0, resolved_after),
    )
    return NewsBlackoutFilter(store, config)


def _enforce_policy_news_blackout(
    owner_id: str,
    exec_router: ExecutionRouter,
    req: OrderRequest,
) -> None:
    """Enforce per-user NewsBlackoutFilter if ``exec_router.news_blackout`` is unset."""
    if getattr(exec_router, "news_blackout", None) is not None:
        return
    if req.reduce_only:
        return
    policy = agent_risk.get_policy(owner_id)
    if not getattr(policy, "news_blackout_enabled", False):
        return
    blackout = get_news_blackout_filter(
        owner_id,
        enabled=True,
        minutes_before=policy.news_blackout_minutes_before,
        minutes_after=policy.news_blackout_minutes_after,
    )
    if blackout is None:
        return
    decision = blackout.check_order(req.symbol, reduce_only=bool(req.reduce_only))
    if getattr(decision, "blocked", False):
        extra = (
            decision.payload()
            if hasattr(decision, "payload") and callable(decision.payload)
            else {"symbol": req.symbol}
        )
        raise CanonicalBrokerError(
            str(getattr(decision, "reason", "") or "Order blocked by News Blackout Risk Filter."),
            code="NEWS_BLACKOUT_ACTIVE",
            status_code=423,
            extra=extra,
        )


def dispatch_via_router(
    owner_id: str,
    account_key: str,
    req: OrderRequest,
    *,
    router_instance: ExecutionRouter | None = None,
    connector: Any | None = None,
    actor_type: str = "human",
    actor_id: str | None = None,
    bot_id: str | None = None,
    autonomy_mode: str | None = None,
    autonomous: bool = False,
    check_policy_blackout: bool = True,
) -> Any:
    """Single audited dispatch helper routing orders through ``ExecutionRouter``."""
    base_router = router_instance or get_execution_router()
    target_router = base_router
    if base_router.registry.get(account_key) is None and connector is not None:
        scoped_registry = ConnectorRegistry()
        scoped_registry.register(connector)
        target_router = ExecutionRouter(
            scoped_registry,
            rate_limiter=base_router.rate_limiter,
            protections=base_router.protections,
            autonomous_guard=base_router.autonomous_guard,
            instrument_registry=base_router.instrument_registry,
            news_blackout=base_router.news_blackout,
        )

    if check_policy_blackout:
        _enforce_policy_news_blackout(owner_id, target_router, req)

    if autonomous:
        return target_router.submit_autonomous_order(
            owner_id,
            account_key,
            req,
            bot_id=bot_id or "default-bot",
            actor_id=actor_id,
        )
    return target_router.submit_order(
        owner_id,
        account_key,
        req,
        actor_type=actor_type,
        actor_id=actor_id,
        bot_id=bot_id,
        autonomy_mode=autonomy_mode,
    )


def _require_principal(authorization: str | None) -> access_control.Principal:
    if not authorization:
        raise access_control.http_error(401, access_control.SESSION_INVALID)
    principal = access_control.principal_for(authorization)
    if not principal.authenticated or not principal.user_id:
        raise access_control.http_error(401, access_control.SESSION_INVALID)
    return principal


def _require_human_principal(authorization: str | None) -> access_control.Principal:
    principal = _require_principal(authorization)
    if getattr(principal, "is_agent", False):
        raise HTTPException(
            status_code=403,
            detail={
                "code": "human_session_required",
                "message": "Agent tokens cannot change Autonomous Mode or Kill Switch. Use an authenticated Human session.",
            },
        )
    return principal


class AutonomyConfigBody(BaseModel):
    autonomyMode: Literal["APPROVAL_REQUIRED", "AUTONOMOUS_PAPER", "AUTONOMOUS_LIVE"]
    confirmLive: bool = False
    allowLiveExecution: bool | None = None
    maxOrdersPerMinute: int | None = Field(default=None, ge=1, le=1000)
    maxOrdersPerDay: int | None = Field(default=None, ge=1, le=100_000)
    maxDailyLoss: float | None = Field(default=None, ge=0.0)
    maxDailyDrawdownPct: float | None = Field(default=None, gt=0.0, le=100.0)
    maxConsecutiveLosses: int | None = Field(default=None, ge=0, le=100)
    maxConsecutiveRejects: int | None = Field(default=None, ge=0, le=100)
    maxNotionalExposure: float | None = Field(default=None, ge=0.0)
    newsBlackoutEnabled: bool | None = None
    newsBlackoutMinutesBefore: int | None = Field(default=None, ge=0, le=1440)
    newsBlackoutMinutesAfter: int | None = Field(default=None, ge=0, le=1440)


class KillSwitchBody(BaseModel):
    active: bool = True
    reason: str = Field(default="", max_length=300)
    closePositions: bool = False
    cancelOrders: bool = False
    resetCircuitBreaker: bool = False


class ResetBreakerBody(BaseModel):
    botId: str | None = Field(default=None, max_length=120)


class AutonomousOrderBody(BaseModel):
    accountKey: str = Field(min_length=1, max_length=160)
    clientOrderId: str = Field(min_length=4, max_length=80)
    symbol: str = Field(min_length=1, max_length=64)
    side: Literal["BUY", "SELL"]
    orderType: Literal["MARKET", "LIMIT", "STOP"] = "MARKET"
    quantity: float = Field(gt=0)
    price: float | None = Field(default=None, gt=0)
    stopLoss: float | None = Field(default=None, ge=0)
    takeProfit: float | None = Field(default=None, ge=0)
    expectedTradeMode: Literal["PAPER", "DEMO", "LIVE"] = "PAPER"
    reduceOnly: bool = False
    botId: str = Field(default="default-bot", min_length=1, max_length=120)
    strategyId: str | None = Field(default=None, max_length=120)
    strategyVersionId: str | None = Field(default=None, max_length=120)


def _format_autonomy_state(owner_id: str) -> dict[str, Any]:
    policy = agent_risk.get_policy(owner_id)
    guard_status = get_autonomous_guard().get_status(owner_id)
    return {
        "autonomyMode": policy.autonomy_mode,
        "allowLiveExecution": policy.allow_live_execution,
        "maxLot": policy.max_lot,
        "maxDailyDrawdownPct": policy.max_daily_drawdown_pct,
        "maxOpenPositions": policy.max_open_positions,
        "maxOrdersPerMinute": policy.max_orders_per_minute,
        "maxOrdersPerDay": policy.max_orders_per_day,
        "maxDailyLoss": policy.max_daily_loss,
        "maxConsecutiveLosses": policy.max_consecutive_losses,
        "maxConsecutiveRejects": policy.max_consecutive_rejects,
        "maxNotionalExposure": policy.max_notional_exposure,
        "newsBlackoutEnabled": policy.news_blackout_enabled,
        "newsBlackoutMinutesBefore": policy.news_blackout_minutes_before,
        "newsBlackoutMinutesAfter": policy.news_blackout_minutes_after,
        "killSwitchActive": guard_status["killSwitchActive"],
        "killSwitchReason": guard_status["killSwitchReason"],
        "killSwitchUpdatedAt": guard_status["killSwitchUpdatedAt"],
        "bots": guard_status["bots"],
    }


@router.get("/autonomy")
def get_autonomy_endpoint(
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_principal(authorization)
    return _format_autonomy_state(str(principal.user_id))


@router.put("/autonomy")
def update_autonomy_endpoint(
    body: AutonomyConfigBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_human_principal(authorization)
    owner_id = str(principal.user_id)

    if body.autonomyMode == "AUTONOMOUS_LIVE" and not body.confirmLive:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "live_confirmation_required",
                "message": "Enabling AUTONOMOUS_LIVE requires explicit confirmLive=true.",
            },
        )

    updates: dict[str, Any] = {"autonomy_mode": body.autonomyMode}
    if body.allowLiveExecution is not None:
        updates["allow_live_execution"] = body.allowLiveExecution
    elif body.autonomyMode == "AUTONOMOUS_LIVE":
        updates["allow_live_execution"] = True
    if body.maxOrdersPerMinute is not None:
        updates["max_orders_per_minute"] = body.maxOrdersPerMinute
    if body.maxOrdersPerDay is not None:
        updates["max_orders_per_day"] = body.maxOrdersPerDay
    if body.maxDailyLoss is not None:
        updates["max_daily_loss"] = body.maxDailyLoss
    if body.maxDailyDrawdownPct is not None:
        updates["max_daily_drawdown_pct"] = body.maxDailyDrawdownPct
    if body.maxConsecutiveLosses is not None:
        updates["max_consecutive_losses"] = body.maxConsecutiveLosses
    if body.maxConsecutiveRejects is not None:
        updates["max_consecutive_rejects"] = body.maxConsecutiveRejects
    if body.maxNotionalExposure is not None:
        updates["max_notional_exposure"] = body.maxNotionalExposure
    if body.newsBlackoutEnabled is not None:
        updates["news_blackout_enabled"] = body.newsBlackoutEnabled
    if body.newsBlackoutMinutesBefore is not None:
        updates["news_blackout_minutes_before"] = body.newsBlackoutMinutesBefore
    if body.newsBlackoutMinutesAfter is not None:
        updates["news_blackout_minutes_after"] = body.newsBlackoutMinutesAfter

    agent_risk.save_policy(owner_id, updates)
    return _format_autonomy_state(owner_id)


@router.post("/kill-switch")
def kill_switch_endpoint(
    body: KillSwitchBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_human_principal(authorization)
    owner_id = str(principal.user_id)
    started = time.perf_counter()

    guard = get_autonomous_guard()
    state = guard.set_kill_switch(owner_id, active=body.active, reason=body.reason)
    if not body.active and body.resetCircuitBreaker:
        guard.reset_circuit_breaker(owner_id)

    elapsed_ms = round((time.perf_counter() - started) * 1000.0, 3)
    return {
        "status": "kill_switch_active" if body.active else "kill_switch_cleared",
        "killSwitchActive": state["killSwitchActive"],
        "reason": state["reason"],
        "updatedAt": state["updatedAt"],
        "elapsedMs": elapsed_ms,
    }


@router.post("/circuit-breaker/reset")
def reset_circuit_breaker_endpoint(
    body: ResetBreakerBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_human_principal(authorization)
    owner_id = str(principal.user_id)
    cleared = get_autonomous_guard().reset_circuit_breaker(owner_id, bot_id=body.botId)
    return {"clearedBots": cleared, **_format_autonomy_state(owner_id)}


@router.post("/autonomous-orders")
def submit_autonomous_order_endpoint(
    body: AutonomousOrderBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_principal(authorization)
    required_scope = "trade:live" if body.expectedTradeMode == "LIVE" else "trade:paper"
    agent_auth.require_agent_scope(principal, (required_scope,), allow_human=True)

    owner_id = str(principal.user_id)
    req = OrderRequest(
        client_order_id=body.clientOrderId,
        symbol=body.symbol,
        side=body.side,
        order_type=body.orderType,
        quantity=body.quantity,
        price=body.price,
        stop_loss=body.stopLoss,
        take_profit=body.takeProfit,
        expected_trade_mode=body.expectedTradeMode,
        reduce_only=body.reduceOnly,
        strategy_id=body.strategyId,
        strategy_version_id=body.strategyVersionId,
    )
    exec_router = get_execution_router()
    try:
        receipt = dispatch_via_router(
            owner_id,
            body.accountKey,
            req,
            router_instance=exec_router,
            bot_id=body.botId,
            actor_id=str(getattr(principal, "agent_token_id", None) or body.botId),
            autonomous=True,
        )
    except CanonicalBrokerError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "message": str(exc), **(exc.extra or {})},
        ) from None

    return {"status": "submitted", "receipt": receipt.payload()}
