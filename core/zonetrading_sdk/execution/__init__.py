"""Execution registry, router, rate limiter, and proposal executor."""

from __future__ import annotations

from zonetrading_sdk.execution.autonomous import (
    AUTONOMY_MODES,
    DEFAULT_AUTONOMY_MODE,
    AutonomousExecutionGuard,
    BotBreakerState,
    default_autonomous_guard,
)
from zonetrading_sdk.execution.protections import (
    BaseProtection,
    CompletedTradeRecord,
    CooldownPeriod,
    LowProfitPairs,
    ProtectionLock,
    ProtectionManager,
    StoplossGuard,
)
from zonetrading_sdk.execution.registry import ConnectorRegistry, make_account_key
from zonetrading_sdk.execution.router import (
    ExecutionRouter,
    TokenBucketRateLimiter,
    make_proposal_executor,
)

__all__ = [
    "AUTONOMY_MODES",
    "AutonomousExecutionGuard",
    "BaseProtection",
    "BotBreakerState",
    "CompletedTradeRecord",
    "ConnectorRegistry",
    "CooldownPeriod",
    "DEFAULT_AUTONOMY_MODE",
    "ExecutionRouter",
    "LowProfitPairs",
    "ProtectionLock",
    "ProtectionManager",
    "StoplossGuard",
    "TokenBucketRateLimiter",
    "default_autonomous_guard",
    "make_account_key",
    "make_proposal_executor",
]
