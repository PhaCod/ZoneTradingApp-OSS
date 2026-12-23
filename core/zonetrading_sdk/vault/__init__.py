"""Local encrypted credential vault and broker key permission preflight checks."""

from __future__ import annotations

from zonetrading_sdk.vault.bridge import (
    Mt5AccountCredential,
    UnifiedAccountVaultBridge,
)
from zonetrading_sdk.vault.local_vault import (
    CredentialRecord,
    LocalCredentialVault,
    VaultAuthError,
    VaultError,
    VaultLockedError,
    mask_api_key,
)
from zonetrading_sdk.vault.preflight import (
    KeyClassification,
    KeyPermissionReport,
    WithdrawPermissionForbiddenError,
    validate_key_permissions_payload,
    verify_binance_key_permissions,
)

__all__ = [
    "VaultError",
    "VaultLockedError",
    "VaultAuthError",
    "CredentialRecord",
    "LocalCredentialVault",
    "Mt5AccountCredential",
    "UnifiedAccountVaultBridge",
    "mask_api_key",
    "KeyClassification",
    "WithdrawPermissionForbiddenError",
    "KeyPermissionReport",
    "validate_key_permissions_payload",
    "verify_binance_key_permissions",
]
