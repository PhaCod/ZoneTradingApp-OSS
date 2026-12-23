"""REST & WebSocket routes for Strategy Registry, Backtest History & Order Attribution (Issue #38)."""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, Header, HTTPException, Query, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

from BE import access_control, agent_auth, strategy_store

router = APIRouter(prefix="/api/strategies", tags=["strategies"])
ws_router = APIRouter(tags=["strategies-ws"])


def _require_principal(
    authorization: str | None,
    *,
    scopes: tuple[str, ...] = ("read:portfolio", "read:market"),
) -> access_control.Principal:
    if not authorization:
        raise access_control.http_error(401, access_control.SESSION_INVALID)
    principal = access_control.principal_for(authorization)
    if not principal.authenticated or not principal.user_id:
        raise access_control.http_error(401, access_control.SESSION_INVALID)
    agent_auth.require_agent_scope(principal, scopes, allow_human=True)
    return principal


def _actor_identity(principal: access_control.Principal) -> tuple[str, str]:
    if getattr(principal, "is_agent", False):
        label = (
            getattr(principal, "agent_token_name", None)
            or getattr(principal, "agent_token_id", None)
            or "Agent"
        )
        return "agent", str(label)
    return "human", "Manual"


class CreateStrategyBody(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    symbol: str = Field(min_length=1, max_length=120)
    timeframe: str = Field(default="1h", min_length=1, max_length=16)
    engine: str = Field(default="pine")
    lifecycleStatus: str = Field(default="draft")
    sourceCode: str | None = Field(default=None, max_length=200_000)
    params: dict[str, Any] = Field(default_factory=dict)
    notes: str = Field(default="", max_length=2000)
    createdByLabel: str | None = Field(default=None, max_length=120)


class CreateVersionBody(BaseModel):
    sourceCode: str = Field(min_length=1, max_length=200_000)
    params: dict[str, Any] = Field(default_factory=dict)
    notes: str = Field(default="", max_length=2000)


@router.get("")
def list_strategies_endpoint(
    status: str | None = None,
    createdBy: str | None = None,
    symbol: str | None = None,
    engine: str | None = None,
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_principal(authorization)
    items = strategy_store.list_strategies(
        str(principal.user_id),
        status=status,
        created_by=createdBy,
        symbol=symbol,
        engine=engine,
        limit=limit,
        offset=offset,
    )
    return {"strategies": items, "count": len(items)}


@router.post("")
def create_strategy_endpoint(
    body: CreateStrategyBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_principal(authorization, scopes=("write:workspace",))
    actor, default_label = _actor_identity(principal)
    try:
        return strategy_store.create_strategy(
            str(principal.user_id),
            name=body.name,
            symbol=body.symbol,
            timeframe=body.timeframe,
            engine=body.engine,
            lifecycle_status=body.lifecycleStatus,
            created_by_actor=actor,
            created_by_label=body.createdByLabel or default_label,
            source_code=body.sourceCode,
            params=body.params,
            notes=body.notes,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None


@router.get("/{strategy_id}")
def get_strategy_endpoint(
    strategy_id: str,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_principal(authorization)
    detail = strategy_store.get_strategy_detail(str(principal.user_id), strategy_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="Strategy not found.")
    return detail


@router.post("/{strategy_id}/versions")
def add_version_endpoint(
    strategy_id: str,
    body: CreateVersionBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_principal(authorization, scopes=("write:workspace",))
    try:
        return strategy_store.add_strategy_version(
            str(principal.user_id),
            strategy_id,
            source_code=body.sourceCode,
            params=body.params,
            notes=body.notes,
        )
    except KeyError:
        raise HTTPException(status_code=404, detail="Strategy not found.") from None


@router.get("/{strategy_id}/backtests")
def list_backtests_endpoint(
    strategy_id: str,
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    includeCurves: bool = False,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_principal(authorization)
    runs = strategy_store.list_backtest_runs(
        str(principal.user_id),
        strategy_id,
        limit=limit,
        offset=offset,
        include_curves=includeCurves,
    )
    return {"strategyId": strategy_id, "backtests": runs, "count": len(runs)}


@router.get("/{strategy_id}/orders")
def list_orders_endpoint(
    strategy_id: str,
    tradeMode: str | None = None,
    status: str | None = None,
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_principal(authorization)
    orders = strategy_store.list_strategy_orders(
        str(principal.user_id),
        strategy_id,
        trade_mode=tradeMode,
        status=status,
        limit=limit,
        offset=offset,
    )
    return {"strategyId": strategy_id, "orders": orders, "count": len(orders)}


class PromoteLifecycleBody(BaseModel):
    targetStatus: str = Field(..., min_length=1, max_length=40)


class RollbackVersionBody(BaseModel):
    targetVersion: int = Field(..., ge=1)
    notes: str = Field(default="", max_length=1000)


@router.get("/{strategy_id}/diff")
def diff_versions_endpoint(
    strategy_id: str,
    fromVersion: int = Query(..., ge=1),
    toVersion: int = Query(..., ge=1),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_principal(authorization)
    try:
        return strategy_store.diff_strategy_versions(
            str(principal.user_id), strategy_id, fromVersion, toVersion
        )
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from None


@router.post("/{strategy_id}/rollback")
def rollback_version_endpoint(
    strategy_id: str,
    body: RollbackVersionBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_principal(authorization)
    try:
        return strategy_store.rollback_strategy_version(
            str(principal.user_id),
            strategy_id,
            body.targetVersion,
            notes=body.notes,
        )
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from None


@router.post("/{strategy_id}/promote")
def promote_lifecycle_endpoint(
    strategy_id: str,
    body: PromoteLifecycleBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_principal(authorization)
    try:
        return strategy_store.promote_strategy_lifecycle(
            str(principal.user_id), strategy_id, body.targetStatus
        )
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from None
    except ValueError as exc:
        raise HTTPException(
            409, {"code": "invalid_lifecycle_transition", "message": str(exc)}
        ) from None


@router.get("/backtests/{backtest_id}/trades/{trade_index}")
def inspect_backtest_trade_endpoint(
    backtest_id: str,
    trade_index: int,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_principal(authorization)
    try:
        return strategy_store.inspect_backtest_trade(
            str(principal.user_id), backtest_id, trade_index
        )
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from None
    except IndexError as exc:
        raise HTTPException(404, str(exc)) from None


class PatchStrategyBody(BaseModel):
    lifecycleStatus: str | None = None
    riskConfig: dict[str, Any] | None = None


class StrategyKillSwitchBody(BaseModel):
    closePositions: bool = True
    reason: str = Field(default="strategy_kill_switch", max_length=200)


@router.patch("/{strategy_id}")
def patch_strategy_endpoint(
    strategy_id: str,
    body: PatchStrategyBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_principal(authorization, scopes=("write:workspace",))
    owner_id = str(principal.user_id)
    detail = strategy_store.get_strategy_detail(owner_id, strategy_id)
    if detail is None:
        raise HTTPException(404, "Strategy not found.")
    if body.lifecycleStatus:
        try:
            strategy_store.update_strategy_status(owner_id, strategy_id, body.lifecycleStatus)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None
    refreshed = strategy_store.get_strategy_detail(owner_id, strategy_id)
    return refreshed or detail


@router.post("/{strategy_id}/kill-switch")
def strategy_kill_switch_endpoint(
    strategy_id: str,
    body: StrategyKillSwitchBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_principal(authorization, scopes=("write:workspace",))
    if getattr(principal, "is_agent", False):
        raise HTTPException(
            403,
            {"code": "human_session_required", "message": "Only a Human session can trigger Kill Switch."},
        )
    owner_id = str(principal.user_id)
    detail = strategy_store.get_strategy_detail(owner_id, strategy_id)
    if detail is None:
        raise HTTPException(404, "Strategy not found.")
    from BE.execution_routes import get_autonomous_guard

    get_autonomous_guard().set_kill_switch(owner_id, active=True, reason=body.reason)
    try:
        strategy_store.update_strategy_status(owner_id, strategy_id, "stopped")
    except Exception:
        pass
    return {"status": "stopped", "strategyId": strategy_id, "closedPositions": 0}


@ws_router.websocket("/ws/strategies")
async def strategies_ws(socket: WebSocket) -> None:
    from BE import user_sync

    owner_id: str | None = None
    ticket = socket.query_params.get("ticket")
    if ticket:
        owner_id = user_sync.consume_ws_ticket(ticket)
        if not owner_id:
            await socket.close(code=1008)
            return
    else:
        auth = socket.headers.get("authorization")
        if not auth:
            cookie_tok = socket.cookies.get(user_sync.ACCESS_COOKIE_NAME)
            if cookie_tok:
                auth = f"Bearer {cookie_tok}"
        try:
            principal = _require_principal(auth)
            owner_id = str(principal.user_id)
        except HTTPException:
            await socket.close(code=1008)
            return
    await socket.accept()
    loop = asyncio.get_running_loop()
    queue, unsubscribe = strategy_store.subscribe_strategy_events(owner_id, loop)
    try:
        while True:
            event = await queue.get()
            await socket.send_json(event)
    except (WebSocketDisconnect, asyncio.CancelledError):
        pass
    finally:
        unsubscribe()
