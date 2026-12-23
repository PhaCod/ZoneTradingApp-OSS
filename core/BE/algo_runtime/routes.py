"""FastAPI routes for Isolated AlgoRuntime & Cross-Provider Reconciliation (Issue #10).

Security invariants:
- Starting/stopping deployments, emergency halts, circuit-breaker resets, and live
  runtime controls STRICTLY require an authenticated Human JWT session
  (Agent PATs receive ``403 human_session_required``).
- ``LIVE_CONTROLLED`` mode additionally requires ``Policy.autonomy_mode == "AUTONOMOUS_LIVE"``
  and ``Policy.allow_live_execution == True`` (else ``403``).
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any, Literal

from fastapi import APIRouter, Header, Query
from pydantic import BaseModel, Field, field_validator

from BE import access_control, agent_auth, execution_routes
from BE.algo_runtime import AlgoRuntime, DeploymentConfig, get_algo_runtime
from BE.algo_runtime.worker import validate_strategy_spec
from zonetrading_sdk.errors import CanonicalBrokerError

router = APIRouter(prefix="/api/runtime", tags=["algo-runtime"])

_runtime_provider: Callable[[], AlgoRuntime] | None = None


def set_algo_runtime_provider(provider: Callable[[], AlgoRuntime] | None) -> None:
    """Allow test / app DI of the ``AlgoRuntime`` instance."""
    global _runtime_provider
    _runtime_provider = provider


def get_runtime() -> AlgoRuntime:
    if _runtime_provider is not None:
        return _runtime_provider()
    return get_algo_runtime()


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
        raise agent_auth.agent_http_error(403, agent_auth.HUMAN_SESSION_REQUIRED)
    return principal


class StartDeploymentBody(BaseModel):
    mode: Literal["BACKTEST", "PAPER_FORWARD", "LIVE_CONTROLLED"]
    accountKey: str = Field(min_length=1, max_length=160)
    strategy: str = Field(default="signal_passthrough", min_length=1, max_length=200)
    params: dict[str, Any] = Field(default_factory=dict)
    strategyId: str | None = Field(default=None, max_length=120)
    strategyVersionId: str | None = Field(default=None, max_length=120)
    expectedTradeMode: Literal["PAPER", "DEMO", "LIVE"] | None = None
    tickTimeoutSec: float = Field(default=2.0, gt=0.05, le=30.0)
    cpuLimitSec: int | None = Field(default=None, ge=1, le=3600)
    maxMemoryMb: float = Field(default=512.0, ge=16.0, le=8192.0)
    maxConsecutiveErrors: int = Field(default=3, ge=1, le=100)
    maxStaleFeedSec: float = Field(default=30.0, gt=0.05, le=3600.0)
    calendarExchange: str | None = Field(default=None, max_length=40)
    sessionAwareStaleCheck: bool = True
    sessionOpenGraceSec: float = Field(default=30.0, ge=0.0, le=3600.0)

    @field_validator("strategy")
    @classmethod
    def _validate_strategy(cls, value: str) -> str:
        return validate_strategy_spec(value)

    @field_validator("calendarExchange")
    @classmethod
    def _validate_calendar_exchange(cls, value: str | None) -> str | None:
        from BE.algo_runtime.circuit_breaker import validate_calendar_exchange

        return validate_calendar_exchange(value)


class StepTickBody(BaseModel):
    tick: dict[str, Any] = Field(default_factory=dict)
    feedTs: float | None = None


class HaltDeploymentBody(BaseModel):
    reason: str = Field(default="emergency_halt", max_length=300)
    activateKillSwitch: bool = False


class ReconcileSnapshotBody(BaseModel):
    accountKey: str = Field(min_length=1, max_length=160)


class BinanceWsFrameBody(BaseModel):
    accountKey: str = Field(min_length=1, max_length=160)
    frame: dict[str, Any]


@router.get("/deployments")
def list_deployments_endpoint(
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_principal(authorization)
    agent_auth.require_agent_scope(principal, ("read:portfolio",), allow_human=True)
    items = get_runtime().list_deployments(str(principal.user_id))
    return {"deployments": items, "count": len(items)}


@router.get("/deployments/{deployment_id}")
def get_deployment_endpoint(
    deployment_id: str,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_principal(authorization)
    agent_auth.require_agent_scope(principal, ("read:portfolio",), allow_human=True)
    try:
        return get_runtime().get_deployment(
            deployment_id, owner_id=str(principal.user_id)
        )
    except CanonicalBrokerError as exc:
        raise exc.to_http_exception() from None


@router.post("/deployments")
def start_deployment_endpoint(
    body: StartDeploymentBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_human_principal(authorization)
    owner_id = str(principal.user_id)
    cfg = DeploymentConfig(
        owner_id=owner_id,
        mode=body.mode,
        account_key=body.accountKey,
        strategy=body.strategy,
        params=body.params,
        strategy_id=body.strategyId,
        strategy_version_id=body.strategyVersionId,
        expected_trade_mode=body.expectedTradeMode,
        tick_timeout_sec=body.tickTimeoutSec,
        cpu_limit_sec=body.cpuLimitSec,
        max_memory_mb=body.maxMemoryMb,
        max_consecutive_errors=body.maxConsecutiveErrors,
        max_stale_feed_sec=body.maxStaleFeedSec,
        calendar_exchange=body.calendarExchange,
        session_aware_stale_check=body.sessionAwareStaleCheck,
        session_open_grace_sec=body.sessionOpenGraceSec,
    )
    try:
        dep = get_runtime().start_deployment(cfg)
    except CanonicalBrokerError as exc:
        raise exc.to_http_exception() from None
    return {"status": "started", "deployment": dep}


@router.post("/deployments/{deployment_id}/tick")
def step_deployment_tick_endpoint(
    deployment_id: str,
    body: StepTickBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_human_principal(authorization)
    try:
        return get_runtime().step_tick(
            deployment_id,
            body.tick,
            owner_id=str(principal.user_id),
            feed_ts=body.feedTs,
        )
    except CanonicalBrokerError as exc:
        raise exc.to_http_exception() from None


@router.post("/deployments/{deployment_id}/stop")
def stop_deployment_endpoint(
    deployment_id: str,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_human_principal(authorization)
    try:
        dep = get_runtime().stop_deployment(
            deployment_id, owner_id=str(principal.user_id)
        )
    except CanonicalBrokerError as exc:
        raise exc.to_http_exception() from None
    return {"status": "stopped", "deployment": dep}


@router.post("/deployments/{deployment_id}/halt")
def halt_deployment_endpoint(
    deployment_id: str,
    body: HaltDeploymentBody | None = None,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_human_principal(authorization)
    payload = body or HaltDeploymentBody()
    try:
        dep = get_runtime().halt_deployment(
            deployment_id,
            owner_id=str(principal.user_id),
            reason=payload.reason,
            activate_kill_switch=payload.activateKillSwitch,
        )
    except CanonicalBrokerError as exc:
        raise exc.to_http_exception() from None
    return {"status": "halted", "deployment": dep}


@router.post("/deployments/{deployment_id}/circuit-breaker/reset")
def reset_deployment_breaker_endpoint(
    deployment_id: str,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_human_principal(authorization)
    try:
        dep = get_runtime().reset_circuit_breaker(
            deployment_id, owner_id=str(principal.user_id)
        )
    except CanonicalBrokerError as exc:
        raise exc.to_http_exception() from None
    return {"status": "reset", "deployment": dep}


@router.get("/reconciler/state")
def get_reconciler_state_endpoint(
    accountKey: str | None = Query(default=None, max_length=160),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_principal(authorization)
    agent_auth.require_agent_scope(principal, ("read:portfolio",), allow_human=True)
    return get_runtime().reconciler.get_state(
        str(principal.user_id), account_key=accountKey
    )


@router.post("/reconciler/snapshot")
def reconcile_snapshot_endpoint(
    body: ReconcileSnapshotBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_human_principal(authorization)
    owner_id = str(principal.user_id)
    connector = execution_routes.get_execution_router().registry.get(body.accountKey)
    if connector is None:
        raise CanonicalBrokerError(
            f"No connector registered for '{body.accountKey}'.",
            code="BROKER_UNAVAILABLE",
            status_code=503,
        ).to_http_exception()
    return get_runtime().reconciler.reconcile_snapshot(
        owner_id, body.accountKey, connector=connector
    )


@router.post("/reconciler/binance-ws-frame")
def ingest_binance_ws_frame_endpoint(
    body: BinanceWsFrameBody,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    principal = _require_human_principal(authorization)
    owner_id = str(principal.user_id)
    connector = execution_routes.get_execution_router().registry.get(body.accountKey)
    return get_runtime().reconciler.handle_binance_ws_frame(
        owner_id, body.accountKey, body.frame, connector=connector
    )
