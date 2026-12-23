"""Isolated AlgoRuntime, Circuit Breaker, and < 500ms Cross-Provider Reconciliation (Issue #10)."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
import threading
import time
from typing import Any, Literal
from uuid import uuid4

from BE import agent_risk, execution_routes
from BE.algo_runtime.circuit_breaker import (
    CircuitBreakerConfig,
    DeploymentCircuitBreaker,
)
from BE.algo_runtime.reconciler import CrossProviderReconciler
from BE.algo_runtime.worker import (
    IsolatedStrategyWorker,
    OrderIntent,
    WorkerExecutionError,
    WorkerMemoryLimitError,
    WorkerTimeoutError,
)
from zonetrading_sdk.errors import CanonicalBrokerError
from zonetrading_sdk.models import OrderRequest, TradeMode

RuntimeMode = Literal["BACKTEST", "PAPER_FORWARD", "LIVE_CONTROLLED"]
VALID_RUNTIME_MODES: frozenset[str] = frozenset(
    {"BACKTEST", "PAPER_FORWARD", "LIVE_CONTROLLED"}
)


@dataclass(frozen=True)
class DeploymentConfig:
    """Configuration for a strategy deployment inside ``AlgoRuntime``."""

    owner_id: str
    mode: RuntimeMode
    account_key: str
    strategy: str | Callable[[dict[str, Any], dict[str, Any]], Any] = "signal_passthrough"
    params: dict[str, Any] = field(default_factory=dict)
    strategy_id: str | None = None
    strategy_version_id: str | None = None
    expected_trade_mode: TradeMode | None = None
    tick_timeout_sec: float = 2.0
    cpu_limit_sec: int | None = None
    max_memory_mb: float = 512.0
    max_consecutive_errors: int = 3
    max_stale_feed_sec: float = 30.0
    calendar_exchange: str | None = None
    session_aware_stale_check: bool = True
    session_open_grace_sec: float = 30.0
    deployment_id: str | None = None


@dataclass
class _DeploymentEntry:
    deployment_id: str
    owner_id: str
    mode: RuntimeMode
    account_key: str
    expected_trade_mode: TradeMode
    strategy_id: str | None
    strategy_version_id: str | None
    config: DeploymentConfig
    breaker: DeploymentCircuitBreaker
    worker: IsolatedStrategyWorker | None
    status: str = "RUNNING"
    created_at: float = field(default_factory=time.time)
    ticks_processed: int = 0
    intents_emitted: int = 0
    orders_dispatched: int = 0
    blocked_orders: list[dict[str, Any]] = field(default_factory=list)
    simulated_trades: list[dict[str, Any]] = field(default_factory=list)
    receipts: list[dict[str, Any]] = field(default_factory=list)
    _seq: int = 0
    _lock: threading.RLock = field(default_factory=threading.RLock)

    def next_client_order_id(self, intent: OrderIntent) -> str:
        self._seq += 1
        clean_dep = "".join(c for c in self.deployment_id if c.isalnum())[:12]
        return f"algo_{clean_dep}_{self._seq:05d}_{intent.intent_id[:8]}"

    def summary(self, *, now: float | None = None) -> dict[str, Any]:
        with self._lock:
            cb = self.breaker.status(now=now)
            effective_status = "HALTED" if cb["halted"] and self.status == "RUNNING" else self.status
            return {
                "deploymentId": self.deployment_id,
                "ownerId": self.owner_id,
                "mode": self.mode,
                "accountKey": self.account_key,
                "expectedTradeMode": self.expected_trade_mode,
                "strategyId": self.strategy_id,
                "strategyVersionId": self.strategy_version_id,
                "status": effective_status,
                "workerAlive": bool(self.worker is not None and self.worker.is_alive()),
                "workerPid": self.worker.pid if self.worker is not None else None,
                "lastRssBytes": self.worker.last_rss_bytes if self.worker is not None else 0,
                "ticksProcessed": self.ticks_processed,
                "intentsEmitted": self.intents_emitted,
                "ordersDispatched": self.orders_dispatched,
                "blockedOrdersCount": len(self.blocked_orders),
                "simulatedTradesCount": len(self.simulated_trades),
                "circuitBreaker": cb,
                "createdAt": self.created_at,
            }


class AlgoRuntime:
    """Orchestrates isolated strategy workers, circuit breakers, ExecutionRouter & Reconciler."""

    def __init__(
        self,
        *,
        clock: Callable[[], float] | None = None,
        reconciler: CrossProviderReconciler | None = None,
    ) -> None:
        self._clock: Callable[[], float] = clock or time.monotonic
        self.reconciler = reconciler or CrossProviderReconciler()
        self._lock = threading.RLock()
        self._deployments: dict[str, _DeploymentEntry] = {}

    def _resolve_trade_mode(
        self, mode: RuntimeMode, explicit_trade_mode: TradeMode | None
    ) -> TradeMode:
        if mode == "BACKTEST":
            return "PAPER"
        if mode == "PAPER_FORWARD":
            if explicit_trade_mode is not None and explicit_trade_mode != "PAPER":
                raise CanonicalBrokerError(
                    "PAPER_FORWARD mode strictly requires expected_trade_mode='PAPER'.",
                    code="invalid_runtime_trade_mode",
                    status_code=422,
                )
            return "PAPER"
        # LIVE_CONTROLLED
        if explicit_trade_mode == "PAPER":
            raise CanonicalBrokerError(
                "LIVE_CONTROLLED mode cannot run with expected_trade_mode='PAPER'.",
                code="invalid_runtime_trade_mode",
                status_code=422,
            )
        return explicit_trade_mode or "LIVE"

    def _check_live_controlled_policy(self, owner_id: str) -> None:
        policy = agent_risk.get_policy(owner_id)
        if policy.autonomy_mode != "AUTONOMOUS_LIVE" or not policy.allow_live_execution:
            raise CanonicalBrokerError(
                (
                    "LIVE_CONTROLLED runtime requires Policy.autonomy_mode == 'AUTONOMOUS_LIVE' "
                    "and Policy.allow_live_execution == True."
                ),
                code="live_controlled_forbidden",
                status_code=403,
                extra={
                    "autonomyMode": policy.autonomy_mode,
                    "allowLiveExecution": policy.allow_live_execution,
                },
            )

    def start_deployment(
        self,
        config: DeploymentConfig,
        *,
        start_worker: bool = True,
    ) -> dict[str, Any]:
        mode = str(config.mode or "").strip().upper()
        if mode not in VALID_RUNTIME_MODES:
            raise CanonicalBrokerError(
                f"Unsupported runtime mode '{config.mode}'. Must be one of {sorted(VALID_RUNTIME_MODES)}.",
                code="invalid_runtime_mode",
                status_code=422,
            )
        typed_mode: RuntimeMode = mode  # type: ignore[assignment]
        trade_mode = self._resolve_trade_mode(typed_mode, config.expected_trade_mode)

        if typed_mode == "LIVE_CONTROLLED":
            self._check_live_controlled_policy(config.owner_id)

        dep_id = str(config.deployment_id or f"dep_{uuid4().hex[:12]}").strip()
        breaker = DeploymentCircuitBreaker(
            dep_id,
            CircuitBreakerConfig(
                max_consecutive_errors=config.max_consecutive_errors,
                max_stale_feed_sec=config.max_stale_feed_sec,
                max_memory_mb=config.max_memory_mb,
                calendar_exchange=config.calendar_exchange,
                session_aware_stale_check=config.session_aware_stale_check,
                session_open_grace_sec=config.session_open_grace_sec,
            ),
            clock=self._clock,
        )
        worker = IsolatedStrategyWorker(
            config.strategy,
            params=config.params,
            tick_timeout_sec=config.tick_timeout_sec,
            cpu_limit_sec=config.cpu_limit_sec,
            max_memory_mb=config.max_memory_mb,
        )
        if start_worker:
            worker.start()

        entry = _DeploymentEntry(
            deployment_id=dep_id,
            owner_id=str(config.owner_id),
            mode=typed_mode,
            account_key=str(config.account_key),
            expected_trade_mode=trade_mode,
            strategy_id=config.strategy_id,
            strategy_version_id=config.strategy_version_id,
            config=config,
            breaker=breaker,
            worker=worker,
        )
        with self._lock:
            self._deployments[dep_id] = entry
        return entry.summary(now=float(self._clock()))

    def _get_entry(self, deployment_id: str, owner_id: str | None = None) -> _DeploymentEntry:
        with self._lock:
            entry = self._deployments.get(str(deployment_id))
        if entry is None or (owner_id is not None and entry.owner_id != str(owner_id)):
            raise CanonicalBrokerError(
                f"Deployment '{deployment_id}' not found.",
                code="deployment_not_found",
                status_code=404,
            )
        return entry

    def get_deployment(
        self, deployment_id: str, *, owner_id: str | None = None
    ) -> dict[str, Any]:
        entry = self._get_entry(deployment_id, owner_id=owner_id)
        return entry.summary(now=float(self._clock()))

    def list_deployments(self, owner_id: str) -> list[dict[str, Any]]:
        now = float(self._clock())
        with self._lock:
            entries = [e for e in self._deployments.values() if e.owner_id == str(owner_id)]
        return [e.summary(now=now) for e in entries]

    def stop_deployment(
        self, deployment_id: str, *, owner_id: str | None = None
    ) -> dict[str, Any]:
        entry = self._get_entry(deployment_id, owner_id=owner_id)
        with entry._lock:
            if entry.worker is not None:
                entry.worker.stop()
            entry.status = "STOPPED"
            return entry.summary(now=float(self._clock()))

    def halt_deployment(
        self,
        deployment_id: str,
        *,
        owner_id: str | None = None,
        reason: str = "manual_halt",
        activate_kill_switch: bool = False,
    ) -> dict[str, Any]:
        entry = self._get_entry(deployment_id, owner_id=owner_id)
        with entry._lock:
            entry.breaker.trip("manual_halt", reason)
            entry.status = "HALTED"
            if entry.worker is not None:
                entry.worker.stop()
            if activate_kill_switch:
                execution_routes.get_autonomous_guard().set_kill_switch(
                    entry.owner_id, active=True, reason=reason
                )
            return entry.summary(now=float(self._clock()))

    def reset_circuit_breaker(
        self, deployment_id: str, *, owner_id: str | None = None
    ) -> dict[str, Any]:
        entry = self._get_entry(deployment_id, owner_id=owner_id)
        with entry._lock:
            entry.breaker.reset()
            if entry.status == "HALTED":
                entry.status = "RUNNING"
            return entry.summary(now=float(self._clock()))

    def record_feed_heartbeat(
        self,
        deployment_id: str,
        *,
        owner_id: str | None = None,
        feed_ts: float | None = None,
    ) -> dict[str, Any]:
        entry = self._get_entry(deployment_id, owner_id=owner_id)
        with entry._lock:
            entry.breaker.record_feed_tick(ts=feed_ts)
            return entry.summary(now=float(self._clock()))

    def step_tick(
        self,
        deployment_id: str,
        tick: dict[str, Any],
        *,
        owner_id: str | None = None,
        feed_ts: float | None = None,
        router_instance: Any | None = None,
    ) -> dict[str, Any]:
        """Run one market tick through circuit breaker -> isolated worker -> ExecutionRouter."""
        entry = self._get_entry(deployment_id, owner_id=owner_id)
        with entry._lock:
            now = float(self._clock())
            if entry.status == "STOPPED":
                raise CanonicalBrokerError(
                    f"Deployment '{deployment_id}' is stopped.",
                    code="deployment_stopped",
                    status_code=409,
                )

            if entry.mode == "LIVE_CONTROLLED":
                self._check_live_controlled_policy(entry.owner_id)

            raw_feed_ts = feed_ts if feed_ts is not None else tick.get("feedTs")
            healthy, halt_reason = entry.breaker.check_feed_freshness(
                feed_ts=float(raw_feed_ts) if raw_feed_ts is not None else None,
                now=now,
            )
            if not healthy:
                entry.status = "HALTED"
                if entry.worker is not None:
                    entry.worker.stop()
                raise CanonicalBrokerError(
                    halt_reason or "Deployment halted by circuit breaker.",
                    code=entry.breaker.halt_code or "circuit_breaker_tripped",
                    status_code=423,
                    extra={"deployment": entry.summary(now=now)},
                )

            # Update feed timestamp after passing freshness check
            entry.breaker.record_feed_tick(
                ts=float(raw_feed_ts) if raw_feed_ts is not None else now
            )

            assert entry.worker is not None
            try:
                intents, telemetry = entry.worker.execute_tick(tick)
                entry.breaker.record_success()
            except WorkerMemoryLimitError as mem_err:
                entry.breaker.trip("memory_limit_exceeded", str(mem_err))
                entry.status = "HALTED"
                raise CanonicalBrokerError(
                    str(mem_err),
                    code="worker_memory_limit",
                    status_code=503,
                    extra={"deployment": entry.summary(now=float(self._clock()))},
                ) from mem_err
            except (WorkerTimeoutError, WorkerExecutionError) as wk_err:
                halted = entry.breaker.record_error(str(wk_err))
                if halted:
                    entry.status = "HALTED"
                    entry.worker.stop()
                raise CanonicalBrokerError(
                    str(wk_err),
                    code="worker_timeout" if isinstance(wk_err, WorkerTimeoutError) else "worker_error",
                    status_code=504 if isinstance(wk_err, WorkerTimeoutError) else 502,
                    extra={
                        "halted": halted,
                        "deployment": entry.summary(now=float(self._clock())),
                    },
                ) from wk_err

            entry.ticks_processed += 1
            entry.intents_emitted += len(intents)

            dispatched: list[dict[str, Any]] = []
            blocked: list[dict[str, Any]] = []

            for intent in intents:
                if entry.mode == "BACKTEST":
                    sim_price = float(
                        intent.price
                        or tick.get("close")
                        or tick.get("price")
                        or 0.0
                    )
                    sim_rec = {
                        "mode": "BACKTEST",
                        "clientOrderId": entry.next_client_order_id(intent),
                        "symbol": intent.symbol,
                        "side": intent.side,
                        "orderType": intent.order_type,
                        "quantity": intent.quantity,
                        "fillPrice": sim_price,
                        "reduceOnly": intent.reduce_only,
                        "status": "SIMULATED_FILLED",
                        "reason": intent.reason,
                    }
                    entry.simulated_trades.append(sim_rec)
                    entry.orders_dispatched += 1
                    dispatched.append(sim_rec)
                    continue

                req = OrderRequest(
                    client_order_id=entry.next_client_order_id(intent),
                    symbol=intent.symbol,
                    side=intent.side,
                    order_type=intent.order_type,
                    quantity=intent.quantity,
                    price=intent.price,
                    stop_loss=intent.stop_loss,
                    take_profit=intent.take_profit,
                    expected_trade_mode=entry.expected_trade_mode,
                    reduce_only=intent.reduce_only,
                    comment=intent.reason or None,
                    strategy_id=entry.strategy_id,
                    strategy_version_id=entry.strategy_version_id,
                    deployment_id=entry.deployment_id,
                )
                try:
                    receipt = execution_routes.dispatch_via_router(
                        entry.owner_id,
                        entry.account_key,
                        req,
                        router_instance=router_instance,
                        actor_type="bot",
                        actor_id=entry.deployment_id,
                        bot_id=entry.deployment_id,
                        autonomy_mode=entry.mode,
                        autonomous=(entry.mode == "LIVE_CONTROLLED"),
                    )
                    rec_payload = receipt.payload()
                    entry.receipts.append(rec_payload)
                    entry.orders_dispatched += 1
                    dispatched.append(rec_payload)
                except CanonicalBrokerError as exec_err:
                    blk = {
                        "clientOrderId": req.client_order_id,
                        "symbol": req.symbol,
                        "code": exec_err.code,
                        "statusCode": exec_err.status_code,
                        "message": str(exec_err),
                    }
                    entry.blocked_orders.append(blk)
                    blocked.append(blk)

            return {
                "deploymentId": entry.deployment_id,
                "mode": entry.mode,
                "telemetry": telemetry,
                "intents": [i.to_dict() for i in intents],
                "dispatched": dispatched,
                "blocked": blocked,
                "status": entry.summary(now=float(self._clock()))["status"],
            }

    def run_backtest_bars(
        self,
        config: DeploymentConfig,
        bars: list[dict[str, Any]],
    ) -> dict[str, Any]:
        """Convenience helper executing a sequence of historical bars in ``BACKTEST`` mode."""
        if str(config.mode).upper() != "BACKTEST":
            raise ValueError("run_backtest_bars requires mode='BACKTEST'.")
        dep = self.start_deployment(config, start_worker=True)
        dep_id = dep["deploymentId"]
        results: list[dict[str, Any]] = []
        try:
            for bar in bars:
                results.append(self.step_tick(dep_id, bar))
            final_summary = self.get_deployment(dep_id, owner_id=config.owner_id)
            entry = self._get_entry(dep_id, owner_id=config.owner_id)
            return {
                "deployment": final_summary,
                "simulatedTrades": list(entry.simulated_trades),
                "ticks": len(results),
            }
        finally:
            self.stop_deployment(dep_id, owner_id=config.owner_id)

    def stop_all(self) -> None:
        self.reconciler.stop_periodic()
        with self._lock:
            entries = list(self._deployments.values())
        for entry in entries:
            try:
                if entry.worker is not None:
                    entry.worker.stop()
                entry.status = "STOPPED"
            except Exception:
                pass


_DEFAULT_RUNTIME = AlgoRuntime()


def get_algo_runtime() -> AlgoRuntime:
    return _DEFAULT_RUNTIME


__all__ = [
    "AlgoRuntime",
    "CircuitBreakerConfig",
    "CrossProviderReconciler",
    "DeploymentCircuitBreaker",
    "DeploymentConfig",
    "IsolatedStrategyWorker",
    "OrderIntent",
    "RuntimeMode",
    "VALID_RUNTIME_MODES",
    "WorkerExecutionError",
    "WorkerMemoryLimitError",
    "WorkerTimeoutError",
    "get_algo_runtime",
]
