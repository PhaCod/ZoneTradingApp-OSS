"""Thin re-export of preflight permission checks for backward/alias imports."""

from __future__ import annotations

from zonetrading_sdk.vault.preflight import (
    _TIME_OFFSET_CACHE,
    KeyClassification,
    KeyPermissionReport,
    WithdrawPermissionForbiddenError,
    clear_time_offset_cache,
    get_cached_time_offset_ms,
    sync_binance_server_time,
    validate_key_permissions_payload,
    verify_binance_key_permissions,
)

__all__ = [
    "KeyClassification",
    "WithdrawPermissionForbiddenError",
    "KeyPermissionReport",
    "validate_key_permissions_payload",
    "verify_binance_key_permissions",
    "sync_binance_server_time",
    "clear_time_offset_cache",
    "get_cached_time_offset_ms",
    "_TIME_OFFSET_CACHE",
]
