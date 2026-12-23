"""Unified Account Vault Bridge for MT5, exchange credentials, and system JWT secret.

Bridges ``LocalCredentialVault`` with:
- MT5 instance credentials (``provider_id="mt5"``, ``account_id=instance_id``)
- Exchange credentials (Binance / VN-Stock) via ``put_exchange_account`` / ``get_exchange_account``
- Protected system ``jwt_secret`` stored encrypted under ``("system", "jwt_secret")``
- Safe one-way migration from legacy ``secret_store`` objects without deleting legacy data

Preserves ``ZONETRADING_SDK_VAULT_ENABLED=0`` fallback cleanly and never logs or
returns plaintext secrets in summaries, reprs, or migration reports.
"""

from __future__ import annotations

import hmac
import json
import os
import secrets
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable

from zonetrading_sdk.fallback import is_vault_enabled
from zonetrading_sdk.vault.local_vault import (
    CredentialRecord,
    LocalCredentialVault,
    mask_api_key,
)

MT5_PROVIDER_ID = "mt5"
SYSTEM_PROVIDER_ID = "system"
JWT_SECRET_ACCOUNT_ID = "jwt_secret"


def _normalize_provider_id(provider_id: str) -> str:
    normalized = (provider_id or "").strip().lower()
    if not normalized:
        raise ValueError("provider_id must be a non-empty string.")
    return normalized


def _normalize_account_id(account_id: str) -> str:
    normalized = (account_id or "").strip()
    if not normalized:
        raise ValueError("account_id must be a non-empty string.")
    return normalized


@dataclass(frozen=True)
class Mt5AccountCredential:
    """Decrypted MT5 credential record with safe repr and masked summary."""

    instance_id: str
    login: str
    server: str
    password: str
    trade_mode: str = "DEMO"
    permissions: tuple[str, ...] = ("read", "trade")
    metadata: dict[str, Any] = field(default_factory=dict)

    def __repr__(self) -> str:
        return (
            f"Mt5AccountCredential(instance_id={self.instance_id!r}, "
            f"login={mask_api_key(self.login)!r}, "
            f"server={self.server!r}, "
            f"password='***REDACTED***', "
            f"trade_mode={self.trade_mode!r}, "
            f"permissions={self.permissions!r})"
        )

    def masked_summary(self) -> dict[str, Any]:
        """Return non-secret MT5 account metadata (never includes password)."""

        return {
            "providerId": MT5_PROVIDER_ID,
            "accountId": self.instance_id,
            "instanceId": self.instance_id,
            "loginPreview": mask_api_key(self.login),
            "server": self.server,
            "tradeMode": self.trade_mode,
            "permissions": list(self.permissions),
            "metadata": dict(self.metadata),
        }


class UnifiedAccountVaultBridge:
    """High-level credential bridge over ``LocalCredentialVault``.

    All sensitive fields (MT5 password, exchange API secret/passphrase, system
    ``jwt_secret``) are encrypted at rest inside ``LocalCredentialVault`` when
    ``ZONETRADING_SDK_VAULT_ENABLED`` is enabled.
    """

    def __init__(
        self,
        vault: LocalCredentialVault,
        *,
        legacy_mt5_reader: Callable[[str], dict[str, Any] | str | None] | None = None,
    ) -> None:
        self._vault = vault
        self._legacy_mt5_reader = legacy_mt5_reader
        self._ephemeral_jwt_secret: str | None = None

    @property
    def vault(self) -> LocalCredentialVault:
        return self._vault

    # ------------------------------------------------------------------
    # MT5 credentials
    # ------------------------------------------------------------------

    def put_mt5_account(
        self,
        instance_id: str,
        *,
        login: str,
        server: str,
        password: str,
        trade_mode: str = "DEMO",
        permissions: tuple[str, ...] = ("read", "trade"),
        metadata: dict[str, Any] | None = None,
    ) -> Mt5AccountCredential:
        """Encrypt and store MT5 credentials under ``provider_id='mt5'``."""

        acct_id = _normalize_account_id(instance_id)
        login_str = str(login).strip()
        server_str = str(server).strip()
        if not password:
            raise ValueError("MT5 password must be non-empty.")

        meta = dict(metadata) if metadata else {}
        # Never allow password keys in plaintext metadata column.
        meta.pop("password", None)
        meta.pop("api_secret", None)
        meta["server"] = server_str
        meta["login"] = login_str

        self._vault.put_credential(
            provider_id=MT5_PROVIDER_ID,
            account_id=acct_id,
            api_key=login_str,
            api_secret=str(password),
            passphrase=None,
            trade_mode=trade_mode,
            permissions=tuple(permissions),
            metadata=meta,
        )
        return Mt5AccountCredential(
            instance_id=acct_id,
            login=login_str,
            server=server_str,
            password=str(password),
            trade_mode=trade_mode,
            permissions=tuple(permissions),
            metadata=meta,
        )

    def get_mt5_account(self, instance_id: str) -> Mt5AccountCredential | None:
        """Retrieve and decrypt MT5 credentials for ``instance_id``."""

        acct_id = _normalize_account_id(instance_id)
        if not is_vault_enabled() and self._legacy_mt5_reader is not None:
            raw = self._legacy_mt5_reader(acct_id)
            if raw is None:
                return None
            return self._parse_legacy_mt5_entry(acct_id, raw, legacy_store=None)

        record = self._vault.get_credential(MT5_PROVIDER_ID, acct_id)
        if record is None:
            return None
        meta = dict(record.metadata)
        server = str(meta.get("server", ""))
        login = record.api_key or str(meta.get("login", ""))
        return Mt5AccountCredential(
            instance_id=acct_id,
            login=login,
            server=server,
            password=record.api_secret,
            trade_mode=record.trade_mode,
            permissions=record.permissions,
            metadata=meta,
        )

    def _parse_legacy_mt5_entry(
        self,
        instance_id: str,
        raw: dict[str, Any] | str,
        *,
        legacy_store: Any | None,
    ) -> Mt5AccountCredential | None:
        """Parse a legacy secret_store entry (dict or str) into Mt5AccountCredential."""

        def _maybe_decrypt(value: str) -> str:
            if (
                legacy_store is not None
                and hasattr(legacy_store, "decrypt")
                and (value.startswith("dpapi:") or value.startswith("k1:"))
            ):
                return str(legacy_store.decrypt(value))
            return value

        if isinstance(raw, str):
            text = raw.strip()
            if not text:
                return None
            if text.startswith("{"):
                try:
                    parsed = json.loads(text)
                    if isinstance(parsed, dict):
                        raw = parsed
                    else:
                        return Mt5AccountCredential(
                            instance_id=instance_id,
                            login="",
                            server="",
                            password=_maybe_decrypt(text),
                        )
                except ValueError:
                    return Mt5AccountCredential(
                        instance_id=instance_id,
                        login="",
                        server="",
                        password=_maybe_decrypt(text),
                    )
            else:
                return Mt5AccountCredential(
                    instance_id=instance_id,
                    login="",
                    server="",
                    password=_maybe_decrypt(text),
                )

        if isinstance(raw, dict):
            password_raw = (
                raw.get("password")
                or raw.get("encrypted_password")
                or raw.get("secret")
                or ""
            )
            if not isinstance(password_raw, str) or not password_raw:
                return None
            password = _maybe_decrypt(password_raw)
            login = str(raw.get("login", "")).strip()
            server = str(raw.get("server", "")).strip()
            trade_mode = str(raw.get("trade_mode") or raw.get("tradeMode") or "DEMO")
            extra_meta = {
                k: v
                for k, v in raw.items()
                if k not in {"password", "encrypted_password", "secret", "login", "server", "trade_mode", "tradeMode"}
            }
            return Mt5AccountCredential(
                instance_id=instance_id,
                login=login,
                server=server,
                password=password,
                trade_mode=trade_mode,
                metadata=extra_meta,
            )

        return None

    def migrate_mt5_secret_store(
        self,
        legacy_store: Any,
        instance_ids: Iterable[str],
    ) -> dict[str, Any]:
        """Safely migrate MT5 credentials from a legacy ``secret_store`` into the vault.

        Reads each ``instance_id`` via ``legacy_store.get(instance_id)``, encrypts
        it into ``LocalCredentialVault`` under ``("mt5", instance_id)``, and
        verifies the round-trip read using constant-time comparison. Never deletes
        records from ``legacy_store`` and never includes plaintext secrets in the
        returned report.
        """

        migrated: list[str] = []
        skipped: list[str] = []
        failed: list[dict[str, str]] = []

        for raw_id in instance_ids:
            instance_id = (raw_id or "").strip()
            if not instance_id:
                continue
            try:
                entry = legacy_store.get(instance_id)
                if entry is None:
                    skipped.append(instance_id)
                    continue
                cred = self._parse_legacy_mt5_entry(
                    instance_id, entry, legacy_store=legacy_store
                )
                if cred is None or not cred.password:
                    skipped.append(instance_id)
                    continue

                self.put_mt5_account(
                    instance_id,
                    login=cred.login,
                    server=cred.server,
                    password=cred.password,
                    trade_mode=cred.trade_mode,
                    permissions=cred.permissions,
                    metadata=cred.metadata,
                )

                # Verify round-trip read directly from the vault.
                stored = self._vault.get_credential(MT5_PROVIDER_ID, instance_id)
                if stored is None:
                    failed.append(
                        {"instanceId": instance_id, "reason": "VERIFICATION_READ_MISSING"}
                    )
                    continue

                pw_ok = hmac.compare_digest(stored.api_secret, cred.password)
                login_ok = hmac.compare_digest(stored.api_key, cred.login)
                server_ok = hmac.compare_digest(
                    str(stored.metadata.get("server", "")), cred.server
                )
                if not (pw_ok and login_ok and server_ok):
                    failed.append(
                        {"instanceId": instance_id, "reason": "VERIFICATION_MISMATCH"}
                    )
                    continue

                migrated.append(instance_id)
            except Exception as exc:
                failed.append(
                    {
                        "instanceId": instance_id,
                        "reason": f"{type(exc).__name__}",
                    }
                )

        return {
            "migrated": migrated,
            "skipped": skipped,
            "failed": failed,
            "verified": len(failed) == 0,
            "legacyDeleted": False,
        }

    # ------------------------------------------------------------------
    # Exchange credentials (Binance / VN-Stock / others)
    # ------------------------------------------------------------------

    def put_exchange_account(
        self,
        provider_id: str,
        account_id: str,
        *,
        api_key: str,
        api_secret: str,
        passphrase: str | None = None,
        trade_mode: str = "DEMO",
        permissions: tuple[str, ...] = ("read",),
        metadata: dict[str, Any] | None = None,
    ) -> CredentialRecord:
        """Encrypt and store exchange (Binance / VN-Stock) credentials."""

        prov = _normalize_provider_id(provider_id)
        if prov == SYSTEM_PROVIDER_ID:
            raise ValueError("Use dedicated system helpers for system credentials.")
        acct = _normalize_account_id(account_id)
        meta = dict(metadata) if metadata else {}
        meta.pop("api_secret", None)
        meta.pop("passphrase", None)
        meta.pop("password", None)

        return self._vault.put_credential(
            provider_id=prov,
            account_id=acct,
            api_key=str(api_key),
            api_secret=str(api_secret),
            passphrase=passphrase,
            trade_mode=trade_mode,
            permissions=tuple(permissions),
            metadata=meta,
        )

    def get_exchange_account(
        self, provider_id: str, account_id: str
    ) -> CredentialRecord | None:
        """Retrieve and decrypt exchange credentials."""

        prov = _normalize_provider_id(provider_id)
        if prov == SYSTEM_PROVIDER_ID:
            raise ValueError("System credentials cannot be read via get_exchange_account.")
        acct = _normalize_account_id(account_id)
        return self._vault.get_credential(prov, acct)

    def delete_account(self, provider_id: str, account_id: str) -> bool:
        """Delete a stored account credential from the vault."""

        prov = _normalize_provider_id(provider_id)
        acct = _normalize_account_id(account_id)
        return self._vault.delete_credential(prov, acct)

    def list_accounts(self, *, include_system: bool = False) -> list[dict[str, Any]]:
        """Return metadata-only account summaries (never secrets or passwords)."""

        summaries = self._vault.list_accounts()
        if include_system:
            return summaries
        return [
            item
            for item in summaries
            if item.get("providerId") != SYSTEM_PROVIDER_ID
        ]

    # ------------------------------------------------------------------
    # Protected system JWT secret
    # ------------------------------------------------------------------

    def get_or_create_jwt_secret(
        self,
        fallback_reader: Callable[[], str] | None = None,
    ) -> str:
        """Return the protected JWT signing secret.

        When ``is_vault_enabled()`` is True, stores and retrieves
        ``("system", "jwt_secret")`` encrypted inside ``LocalCredentialVault``.
        When ``ZONETRADING_SDK_VAULT_ENABLED=0`` (False), safely falls back to
        ``fallback_reader()`` without touching the vault.
        """

        if not is_vault_enabled():
            if fallback_reader is not None:
                return str(fallback_reader())
            env_secret = (
                os.environ.get("ZONETRADING_JWT_SECRET")
                or os.environ.get("JWT_SECRET")
                or ""
            ).strip()
            if env_secret:
                return env_secret
            if self._ephemeral_jwt_secret is None:
                self._ephemeral_jwt_secret = secrets.token_urlsafe(48)
            return self._ephemeral_jwt_secret

        existing = self._vault.get_credential(
            SYSTEM_PROVIDER_ID, JWT_SECRET_ACCOUNT_ID
        )
        if existing is not None and existing.api_secret:
            return existing.api_secret

        new_secret = secrets.token_urlsafe(48)
        self._vault.put_credential(
            provider_id=SYSTEM_PROVIDER_ID,
            account_id=JWT_SECRET_ACCOUNT_ID,
            api_key=JWT_SECRET_ACCOUNT_ID,
            api_secret=new_secret,
            passphrase=None,
            trade_mode="SYSTEM",
            permissions=("system",),
            metadata={"purpose": "jwt_signing"},
        )
        return new_secret


__all__ = [
    "MT5_PROVIDER_ID",
    "SYSTEM_PROVIDER_ID",
    "JWT_SECRET_ACCOUNT_ID",
    "Mt5AccountCredential",
    "UnifiedAccountVaultBridge",
]
