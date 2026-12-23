"""Local Vault, Multi-Broker Connection Manager & Unified Portfolio REST API.

Exposes human-authenticated endpoints under ``/api``:
- Local Vault:
  - ``GET /api/vault/status``
  - ``POST /api/vault/setup-pin``
  - ``POST /api/vault/unlock``
  - ``POST /api/vault/lock``
- Broker Connections:
  - ``GET /api/connections``
  - ``POST /api/connections/preflight``
  - ``POST /api/connections``
  - ``DELETE /api/connections/{provider_id}/{account_id}``
  - ``POST /api/connections/{provider_id}/{account_id}/test``
- Unified Portfolio:
  - ``GET /api/portfolio/summary``
  - ``GET /api/portfolio/history``

Safety invariants:
- Every endpoint requires a human JWT session via ``BE.agent_auth.require_human_principal``.
  Guests receive ``401`` and Agent PATs receive ``403 human_session_required``.
- Never logs or returns plaintext ``pin``, ``apiSecret``, or ``passphrase``.
- Hard-blocks API keys with withdrawal permissions (``403 WITHDRAW_PERMISSION_FORBIDDEN``).
- Respects ``ZONETRADING_SDK_ENABLED=0`` with a clean legacy Paper book fallback.
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import threading
import time
from collections.abc import Callable
from contextlib import closing
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel, Field, field_validator

from BE import agent_auth, user_sync
from BE.paper_broker import new_book
from BE.trading_sessions import read_book, trading_connection
from zonetrading_sdk.capabilities import (
    BINANCE_FUTURES_CAPABILITIES,
    ExecutionCapabilities,
    MT5_CAPABILITIES,
    PAPER_CAPABILITIES,
    VN_STOCK_CAPABILITIES,
)
from zonetrading_sdk.connectors.alpaca import (
    ALPACA_CAPABILITIES,
    AlpacaConnector,
    HttpTransport as AlpacaHttpTransport,
)
from zonetrading_sdk.connectors.binance import (
    BINANCE_SPOT_CAPABILITIES,
    BinanceConnector,
    HttpTransport as BinanceHttpTransport,
)
from zonetrading_sdk.connectors.ccxt_connector import (
    CCXT_EXCHANGE_LABELS,
    CCXT_FUTURES_CAPABILITIES,
    CCXT_SPOT_CAPABILITIES,
    CcxtConnector,
    SUPPORTED_CCXT_EXCHANGES,
)
from zonetrading_sdk.connectors.paper import PaperConnector, QuoteProvider
from zonetrading_sdk.connectors.vn_stock import (
    HttpTransport as VnHttpTransport,
    VnStockConnector,
)
from zonetrading_sdk.errors import CanonicalBrokerError
from zonetrading_sdk.execution.registry import ConnectorRegistry
from zonetrading_sdk.fallback import is_sdk_enabled
from zonetrading_sdk.portfolio.aggregator import (
    FxRateProvider,
    LiveFxRateProvider,
    PortfolioAggregator,
    default_fx_rate,
    fx_provider_metadata,
)
from zonetrading_sdk.vault.local_vault import (
    LocalCredentialVault,
    VaultAuthError,
    VaultError,
    VaultLockedError,
    mask_api_key,
)
from zonetrading_sdk.vault.preflight import (
    KeyPermissionReport,
    WithdrawPermissionForbiddenError,
    validate_key_permissions_payload,
    verify_binance_key_permissions,
)

router = APIRouter(prefix="/api", tags=["connections-portfolio"])

PreflightTransport = Callable[[str, dict[str, str]], Any]
CcxtClientFactory = Callable[[str, dict[str, Any]], Any]
VaultFactory = Callable[[str], LocalCredentialVault]
RegistryBuilder = Callable[[str, LocalCredentialVault], ConnectorRegistry]

_SAFE_OWNER_RE = re.compile(r"[^a-zA-Z0-9._-]+")
_WITHDRAW_PERM_TOKENS = frozenset(
    {"withdraw", "withdrawal", "withdrawals", "canwithdraw", "enablewithdrawals", "allowwithdraw"}
)
_WITHDRAW_META_KEYS = (
    "enableWithdrawals",
    "canWithdraw",
    "withdraw",
    "allowWithdraw",
)
_SECRET_META_KEYS = frozenset({"apiSecret", "api_secret", "passphrase", "pin", "secret"})
_SUPPORTED_CURRENCIES = frozenset({"USD", "VND"})

_vault_lock = threading.RLock()
_vault_cache: dict[tuple[str, str], LocalCredentialVault] = {}


# ---------------------------------------------------------------------------
# Request models
# ---------------------------------------------------------------------------


class SetupPinRequest(BaseModel):
    pin: str = Field(..., min_length=6, max_length=64)


class UnlockVaultRequest(BaseModel):
    pin: str = Field(..., min_length=1, max_length=128)


class PreflightRequest(BaseModel):
    providerId: str = Field(..., min_length=1, max_length=64)
    apiKey: str = Field(..., min_length=1, max_length=512)
    apiSecret: str | None = Field(default=None, max_length=512)
    passphrase: str | None = Field(default=None, max_length=512)
    testnet: bool = False
    permissionsPayload: dict[str, Any] | None = None


class CreateConnectionRequest(BaseModel):
    providerId: str = Field(..., min_length=1, max_length=64)
    accountId: str = Field(..., min_length=1, max_length=128)
    label: str | None = Field(default=None, max_length=128)
    apiKey: str = Field(..., min_length=1, max_length=512)
    apiSecret: str = Field(..., min_length=1, max_length=512)
    passphrase: str | None = Field(default=None, max_length=512)
    tradeMode: Literal["REAL", "DEMO", "PAPER"] = "DEMO"
    permissions: list[str] | None = None
    metadata: dict[str, Any] | None = None
    skipPreflight: bool = False
    testnet: bool | None = None
    permissionsPayload: dict[str, Any] | None = None

    @field_validator("tradeMode", mode="before")
    @classmethod
    def _normalize_trade_mode(cls, value: Any) -> Any:
        if isinstance(value, str):
            return value.strip().upper()
        return value


# ---------------------------------------------------------------------------
# Injectable dependency providers (overridable in tests via FastAPI overrides)
# ---------------------------------------------------------------------------


def _default_vault_path(owner_id: str) -> Path:
    base_dir = Path(
        os.getenv("ZONETRADING_DATA_DIR") or str(user_sync._database_path().parent)
    )
    safe_owner = _SAFE_OWNER_RE.sub("_", owner_id).strip("_") or "default"
    return base_dir / "vaults" / f"{safe_owner}.sqlite3"


def _default_vault_factory(owner_id: str) -> LocalCredentialVault:
    path = _default_vault_path(owner_id)
    cache_key = (owner_id, str(path.resolve()))
    with _vault_lock:
        vault = _vault_cache.get(cache_key)
        if vault is None:
            vault = LocalCredentialVault(path)
            _vault_cache[cache_key] = vault
        return vault


def get_vault_factory() -> VaultFactory:
    return _default_vault_factory


def get_preflight_transport() -> PreflightTransport | None:
    return None


def get_binance_transport() -> BinanceHttpTransport | None:
    return None


def get_vn_transport() -> VnHttpTransport | None:
    return None


def get_alpaca_transport() -> AlpacaHttpTransport | None:
    return None


def get_ccxt_client_factory() -> CcxtClientFactory | None:
    return None


def _default_quote_provider(symbol: str) -> tuple[dict[str, float], dict[str, Any]]:
    from BE.agent_routes import _default_paper_quote_provider

    return _default_paper_quote_provider(symbol)


def get_paper_quote_provider() -> QuoteProvider:
    return _default_quote_provider


def _get_active_market_registry() -> Any | None:
    try:
        from BE.market_data.registry import active_registry

        return active_registry()
    except Exception:
        return None


_live_fx_rate_provider = LiveFxRateProvider(
    ttl_sec=300.0,
    registry_getter=_get_active_market_registry,
)


def get_fx_rate_provider() -> FxRateProvider:
    return _live_fx_rate_provider


def get_registry_builder() -> RegistryBuilder | None:
    return None


def clear_vault_cache() -> None:
    """Clear cached vault instances (intended for test teardown)."""

    with _vault_lock:
        for vault in _vault_cache.values():
            try:
                vault.lock()
            except Exception:
                pass
        _vault_cache.clear()


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _require_human(authorization: str | None) -> tuple[Any, str]:
    principal = agent_auth.require_human_principal(authorization)
    owner_id = f"user:{principal.user_id}"
    return principal, owner_id


def _vault_status_payload(vault: LocalCredentialVault) -> dict[str, Any]:
    return {
        "configured": bool(vault.pin_configured),
        "locked": bool(vault.is_locked),
        "autoLockSeconds": float(getattr(vault, "_auto_lock_seconds", 900.0)),
        "dpapiEnabled": bool(vault.dpapi_enabled),
        "sdkEnabled": bool(is_sdk_enabled()),
    }


def _capabilities_for_provider(
    provider_id: str, metadata: dict[str, Any] | None = None
) -> dict[str, Any]:
    pid = (provider_id or "").strip().lower()
    if pid == "paper":
        return PAPER_CAPABILITIES.payload()
    if pid == "binance":
        return BINANCE_SPOT_CAPABILITIES.payload()
    if pid == "binance-futures":
        return BINANCE_FUTURES_CAPABILITIES.payload()
    if pid in SUPPORTED_CCXT_EXCHANGES:
        market = str((metadata or {}).get("market") or "spot").strip().lower()
        if market in ("futures", "swap", "perpetual"):
            return CCXT_FUTURES_CAPABILITIES.payload()
        return CCXT_SPOT_CAPABILITIES.payload()
    if pid in ("vn-dnse", "vn-ssi"):
        return VN_STOCK_CAPABILITIES.payload()
    if pid == "alpaca":
        return ALPACA_CAPABILITIES.payload()
    if pid == "mt5" or pid.startswith("mt5-"):
        return MT5_CAPABILITIES.payload()
    return ExecutionCapabilities().payload()


def _default_label(provider_id: str, account_id: str) -> str:
    pid = (provider_id or "").strip().lower()
    labels = {
        "paper": "ZoneTrading Paper",
        "binance": "Binance Spot",
        "binance-futures": "Binance Futures",
        "vn-dnse": "DNSE Vietnam",
        "vn-ssi": "SSI Vietnam",
        "alpaca": "Alpaca US Equities",
        **CCXT_EXCHANGE_LABELS,
    }
    base = labels.get(pid, provider_id)
    if account_id and account_id != "default":
        return f"{base} ({account_id})"
    return base


def _sanitize_metadata(metadata: dict[str, Any] | None) -> dict[str, Any]:
    if not isinstance(metadata, dict):
        return {}
    return {
        str(k): v
        for k, v in metadata.items()
        if str(k) not in _SECRET_META_KEYS
    }


def _read_locked_vault_metadata(vault: LocalCredentialVault) -> list[dict[str, Any]]:
    """Read strictly non-secret account metadata when the vault is locked."""

    if not vault.path.exists():
        return []
    try:
        with closing(sqlite3.connect(str(vault.path))) as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute(
                """
                SELECT provider_id, account_id, trade_mode, permissions_json,
                       metadata_json, api_key_preview, updated_at_ms
                FROM credentials
                ORDER BY provider_id ASC, account_id ASC
                """
            ).fetchall()
    except sqlite3.Error:
        return []

    results: list[dict[str, Any]] = []
    for row in rows:
        try:
            permissions = json.loads(str(row["permissions_json"]))
            if not isinstance(permissions, list):
                permissions = []
        except (TypeError, ValueError):
            permissions = []
        try:
            metadata = json.loads(str(row["metadata_json"]))
            if not isinstance(metadata, dict):
                metadata = {}
        except (TypeError, ValueError):
            metadata = {}
        results.append(
            {
                "providerId": str(row["provider_id"]),
                "accountId": str(row["account_id"]),
                "tradeMode": str(row["trade_mode"]),
                "permissions": permissions,
                "metadata": _sanitize_metadata(metadata),
                "apiKeyPreview": str(row["api_key_preview"]),
                "updatedAtMs": int(row["updated_at_ms"]),
            }
        )
    return results


def _format_connection_item(
    summary: dict[str, Any], *, status: Literal["Connected", "Degraded", "Vault Locked"]
) -> dict[str, Any]:
    provider_id = str(summary["providerId"])
    account_id = str(summary["accountId"])
    metadata = summary.get("metadata") if isinstance(summary.get("metadata"), dict) else {}
    label = str(metadata.get("label") or _default_label(provider_id, account_id))
    return {
        "providerId": provider_id,
        "accountId": account_id,
        "label": label,
        "tradeMode": str(summary.get("tradeMode", "DEMO")),
        "status": status,
        "apiKeyPreview": str(summary.get("apiKeyPreview", "")),
        "permissions": list(summary.get("permissions") or []),
        "capabilities": _capabilities_for_provider(provider_id, metadata),
    }


def _to_bool(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on"}
    return False


def _enforce_no_withdraw_claims(
    provider_id: str,
    permissions: list[str] | None,
    metadata: dict[str, Any] | None,
    permissions_payload: dict[str, Any] | None,
) -> None:
    if permissions:
        for perm in permissions:
            if str(perm).strip().lower() in _WITHDRAW_PERM_TOKENS:
                raise HTTPException(
                    403,
                    {
                        "code": "WITHDRAW_PERMISSION_FORBIDDEN",
                        "message": (
                            f"API key for '{provider_id}' has withdrawal permission enabled. "
                            "Disable withdrawals on the exchange before connecting."
                        ),
                    },
                )
    if isinstance(metadata, dict):
        if any(_to_bool(metadata.get(k)) for k in _WITHDRAW_META_KEYS):
            raise HTTPException(
                403,
                {
                    "code": "WITHDRAW_PERMISSION_FORBIDDEN",
                    "message": (
                        f"API key for '{provider_id}' has withdrawal permission enabled. "
                        "Disable withdrawals on the exchange before connecting."
                    ),
                },
            )
    if isinstance(permissions_payload, dict):
        try:
            validate_key_permissions_payload(provider_id, permissions_payload)
        except WithdrawPermissionForbiddenError as exc:
            raise HTTPException(
                403,
                {"code": "WITHDRAW_PERMISSION_FORBIDDEN", "message": str(exc)},
            ) from exc


def _validate_provider_passphrase(provider_id: str, passphrase: str | None) -> None:
    if provider_id.strip().lower() == "okx" and not (passphrase or "").strip():
        raise HTTPException(
            422,
            {
                "code": "passphrase_required",
                "message": "OKX API credentials require a non-empty passphrase.",
            },
        )


def _ccxt_balance_has_withdraw(info: Any) -> bool:
    if not isinstance(info, dict):
        return False
    if any(_to_bool(info.get(k)) for k in _WITHDRAW_META_KEYS):
        return True
    perm = info.get("perm") or info.get("permissions")
    if isinstance(perm, str):
        tokens = {t.strip().lower() for t in re.split(r"[,;\s]+", perm) if t.strip()}
        if tokens & _WITHDRAW_PERM_TOKENS:
            return True
    elif isinstance(perm, list):
        for item in perm:
            if str(item).strip().lower() in _WITHDRAW_PERM_TOKENS:
                return True
    return False


def _run_preflight(
    *,
    provider_id: str,
    api_key: str,
    api_secret: str | None,
    passphrase: str | None = None,
    testnet: bool,
    permissions_payload: dict[str, Any] | None,
    preflight_transport: PreflightTransport | None,
    ccxt_client_factory: CcxtClientFactory | None = None,
) -> KeyPermissionReport:
    provider = provider_id.strip().lower()
    _validate_provider_passphrase(provider, passphrase)
    try:
        if provider in ("binance", "binance-futures"):
            if permissions_payload is not None:
                return validate_key_permissions_payload(provider, permissions_payload)
            return verify_binance_key_permissions(
                api_key,
                api_secret or "",
                testnet=testnet,
                transport=preflight_transport,
            )
        if provider in SUPPORTED_CCXT_EXCHANGES:
            if permissions_payload is not None:
                return validate_key_permissions_payload(provider, permissions_payload)
            client = (
                ccxt_client_factory(
                    provider,
                    {
                        "apiKey": api_key,
                        "secret": api_secret or "",
                        "password": passphrase or "",
                        "testnet": testnet,
                    },
                )
                if ccxt_client_factory is not None
                else None
            )
            connector = CcxtConnector(
                exchange_id=provider,
                api_key=api_key,
                api_secret=api_secret or "",
                passphrase=passphrase,
                testnet=testnet,
                client=client,
            )
            ccxt_client = connector._get_client()
            bal = connector._call(lambda: ccxt_client.fetch_balance(), require_auth=True)
            info = bal.get("info") if isinstance(bal, dict) and isinstance(bal.get("info"), dict) else {}
            if _ccxt_balance_has_withdraw(info):
                raise WithdrawPermissionForbiddenError(
                    f"API key for '{provider}' has withdrawal permission enabled. "
                    "Disable withdrawals on the exchange before connecting."
                )
            ip_restricted = any(_to_bool(info.get(k)) for k in ("ipRestrict", "ipRestricted", "hasIpWhitelist"))
            can_trade = bool(api_secret)
            return KeyPermissionReport(
                provider_id=provider,
                can_read=True,
                can_trade=can_trade,
                can_withdraw=False,
                ip_restricted=ip_restricted,
                classification="trade_enabled" if can_trade else "read_only",
                raw_permissions=info,
            )
        if provider == "alpaca":
            if permissions_payload is not None:
                return validate_key_permissions_payload(provider, permissions_payload)
            return KeyPermissionReport(
                provider_id="alpaca",
                can_read=True,
                can_trade=bool(api_secret),
                can_withdraw=False,
                ip_restricted=False,
                classification="trade_enabled" if api_secret else "read_only",
                raw_permissions={"paper": testnet, "canWithdraw": False},
            )
        if provider in ("vn-dnse", "vn-ssi"):
            payload = (
                permissions_payload
                if permissions_payload is not None
                else {
                    "canRead": True,
                    "canTrade": bool(api_secret),
                    "canWithdraw": False,
                }
            )
            return validate_key_permissions_payload(provider, payload)

        payload = (
            permissions_payload
            if permissions_payload is not None
            else {
                "canRead": True,
                "canTrade": bool(api_secret),
                "canWithdraw": False,
            }
        )
        return validate_key_permissions_payload(provider, payload)
    except WithdrawPermissionForbiddenError as exc:
        raise HTTPException(
            403,
            {"code": "WITHDRAW_PERMISSION_FORBIDDEN", "message": str(exc)},
        ) from exc
    except CanonicalBrokerError as exc:
        raise HTTPException(
            exc.status_code,
            {"code": exc.code, "message": str(exc)},
        ) from exc


def _build_connector_from_record(
    record: Any,
    *,
    binance_transport: BinanceHttpTransport | None = None,
    vn_transport: VnHttpTransport | None = None,
    alpaca_transport: AlpacaHttpTransport | None = None,
    ccxt_client_factory: CcxtClientFactory | None = None,
) -> Any:
    provider = record.provider_id.strip().lower()
    metadata = record.metadata if isinstance(record.metadata, dict) else {}
    label = str(metadata.get("label") or _default_label(provider, record.account_id))
    testnet = bool(
        metadata["testnet"]
        if "testnet" in metadata
        else (record.trade_mode != "REAL")
    )

    if provider in ("binance", "binance-futures"):
        market: Literal["futures", "spot"] = (
            "futures" if provider == "binance-futures" else "spot"
        )
        return BinanceConnector(
            api_key=record.api_key,
            api_secret=record.api_secret,
            account_id=record.account_id,
            label=label,
            market=market,
            testnet=testnet,
            hedge_mode=bool(metadata.get("hedgeMode", False)),
            transport=binance_transport,
        )

    if provider in SUPPORTED_CCXT_EXCHANGES:
        market_raw = str(metadata.get("market") or "spot").strip().lower()
        ccxt_market: Literal["spot", "futures"] = (
            "futures" if market_raw in ("futures", "swap", "perpetual") else "spot"
        )
        client = (
            ccxt_client_factory(
                provider,
                {
                    "apiKey": record.api_key,
                    "secret": record.api_secret,
                    "password": record.passphrase or "",
                    "testnet": testnet,
                    "market": ccxt_market,
                },
            )
            if ccxt_client_factory is not None
            else None
        )
        return CcxtConnector(
            exchange_id=provider,
            api_key=record.api_key,
            api_secret=record.api_secret,
            passphrase=record.passphrase,
            account_id=record.account_id,
            label=label,
            market=ccxt_market,
            testnet=testnet,
            client=client,
        )

    if provider == "alpaca":
        trade_mode_alpaca: Literal["REAL", "DEMO", "PAPER"] = (
            record.trade_mode
            if record.trade_mode in ("REAL", "DEMO", "PAPER")
            else ("DEMO" if testnet else "REAL")
        )
        return AlpacaConnector(
            api_key=record.api_key,
            api_secret=record.api_secret,
            account_id=record.account_id,
            label=label,
            paper=testnet,
            base_url=metadata.get("baseUrl"),
            trade_mode=trade_mode_alpaca,
            transport=alpaca_transport,
        )

    if provider in ("vn-dnse", "vn-ssi"):
        from zonetrading_sdk.connectors.vn_stock import VN_DNSE_LIGHTSPEED_URL

        trade_mode: Literal["REAL", "DEMO", "PAPER"] = (
            record.trade_mode if record.trade_mode in ("REAL", "DEMO", "PAPER") else "REAL"
        )
        is_dnse = provider == "vn-dnse"
        return VnStockConnector(
            provider_id=provider,  # type: ignore[arg-type]
            account_id=record.account_id,
            api_key=record.api_key if is_dnse else "",
            api_secret=record.api_secret if is_dnse else "",
            access_token="" if is_dnse else record.api_key,
            trading_token=record.passphrase or ("" if is_dnse else record.api_secret),
            auth_mode="dnse_lightspeed" if is_dnse else "bearer",
            label=label,
            base_url=metadata.get("baseUrl") or (VN_DNSE_LIGHTSPEED_URL if is_dnse else None),
            trade_mode=trade_mode,
            enforce_session_hours=bool(metadata.get("enforceSessionHours", True)),
            transport=vn_transport,
        )

    raise HTTPException(
        400,
        {
            "code": "unsupported_provider",
            "message": f"Connector testing is not supported for provider '{record.provider_id}'.",
        },
    )


def _redact_error_message(message: str, *secrets_to_hide: str | None) -> str:
    redacted = str(message)
    for secret in secrets_to_hide:
        if secret:
            redacted = redacted.replace(secret, "[REDACTED]")
    return redacted


def _build_default_registry(
    owner_id: str,
    vault: LocalCredentialVault,
    *,
    quote_provider: QuoteProvider,
    binance_transport: BinanceHttpTransport | None,
    vn_transport: VnHttpTransport | None,
    alpaca_transport: AlpacaHttpTransport | None = None,
    ccxt_client_factory: CcxtClientFactory | None = None,
) -> ConnectorRegistry:
    registry = ConnectorRegistry()
    registry.register(
        PaperConnector(
            account_id="default",
            owner_id=owner_id,
            quote_provider=quote_provider,
            label="ZoneTrading Paper",
        )
    )
    if vault.is_locked:
        return registry

    for account_meta in vault.list_accounts():
        pid = str(account_meta["providerId"])
        aid = str(account_meta["accountId"])
        try:
            record = vault.get_credential(pid, aid)
            if record is None:
                continue
            connector = _build_connector_from_record(
                record,
                binance_transport=binance_transport,
                vn_transport=vn_transport,
                alpaca_transport=alpaca_transport,
                ccxt_client_factory=ccxt_client_factory,
            )
            registry.register(connector)
        except Exception:
            # Fault isolation: skip broken/unsupported connectors during registry build.
            continue
    return registry


def _legacy_paper_portfolio_summary(
    owner_id: str,
    reporting_currency: str,
    fx_rate_provider: FxRateProvider,
) -> dict[str, Any]:
    as_of_ms = int(time.time() * 1000)
    try:
        with trading_connection() as db:
            book = read_book(db, owner_id)
    except Exception:
        book = new_book()

    balance = float(book.get("balance", 100000.0))
    positions = book.get("positions") if isinstance(book.get("positions"), list) else []
    floating = sum(float(pos.get("unrealizedPnl", 0.0) or 0.0) for pos in positions)
    equity = balance + floating
    rate = float(fx_rate_provider("USD", reporting_currency))

    conv_balance = balance * rate
    conv_equity = equity * rate
    conv_floating = floating * rate

    return {
        "reportingCurrency": reporting_currency,
        "fallbackMode": True,
        "realSummary": {
            "currency": reporting_currency,
            "netWorth": 0.0,
            "balance": 0.0,
            "equity": 0.0,
            "margin": 0.0,
            "freeMargin": 0.0,
            "unrealizedPnl": 0.0,
            "accountCount": 0,
        },
        "virtualSummary": {
            "currency": reporting_currency,
            "netWorth": conv_equity,
            "balance": conv_balance,
            "equity": conv_equity,
            "margin": 0.0,
            "freeMargin": conv_equity,
            "unrealizedPnl": conv_floating,
            "accountCount": 1,
        },
        "accounts": [
            {
                "accountKey": "paper:default",
                "providerId": "paper",
                "accountId": "default",
                "label": "ZoneTrading Paper",
                "tradeMode": "PAPER",
                "isReal": False,
                "nativeCurrency": "USD",
                "fxRate": rate,
                "reportingCurrency": reporting_currency,
                "balance": conv_balance,
                "equity": conv_equity,
                "margin": 0.0,
                "freeMargin": conv_equity,
                "unrealizedPnl": conv_floating,
                "nativeBalance": balance,
                "nativeEquity": equity,
                "positionsCount": len(positions),
                "asOfMs": as_of_ms,
            }
        ],
        "degradedAccounts": [],
        "crossProviderExposure": [],
        "asOfMs": as_of_ms,
    }


# ---------------------------------------------------------------------------
# 1. Local Vault endpoints (/api/vault/*)
# ---------------------------------------------------------------------------


@router.get("/vault/status")
def get_vault_status(
    authorization: str | None = Header(default=None),
    vault_factory: VaultFactory = Depends(get_vault_factory),
) -> dict[str, Any]:
    _, owner_id = _require_human(authorization)
    vault = vault_factory(owner_id)
    return _vault_status_payload(vault)


@router.post("/vault/setup-pin")
def setup_vault_pin(
    body: SetupPinRequest,
    authorization: str | None = Header(default=None),
    vault_factory: VaultFactory = Depends(get_vault_factory),
) -> dict[str, Any]:
    _, owner_id = _require_human(authorization)
    vault = vault_factory(owner_id)
    try:
        vault.configure_pin(body.pin)
        vault.unlock(body.pin)
    except VaultLockedError as exc:
        raise HTTPException(
            401, {"code": "vault_locked", "message": str(exc)}
        ) from exc
    except VaultAuthError as exc:
        raise HTTPException(
            401, {"code": "vault_auth_failed", "message": str(exc)}
        ) from exc
    except VaultError as exc:
        raise HTTPException(
            400, {"code": "vault_error", "message": str(exc)}
        ) from exc
    return _vault_status_payload(vault)


@router.post("/vault/unlock")
def unlock_vault(
    body: UnlockVaultRequest,
    authorization: str | None = Header(default=None),
    vault_factory: VaultFactory = Depends(get_vault_factory),
) -> dict[str, Any]:
    _, owner_id = _require_human(authorization)
    vault = vault_factory(owner_id)
    try:
        vault.unlock(body.pin)
    except (VaultAuthError, VaultError) as exc:
        raise HTTPException(
            401, {"code": "vault_auth_failed", "message": str(exc)}
        ) from exc
    return _vault_status_payload(vault)


@router.post("/vault/lock")
def lock_vault(
    authorization: str | None = Header(default=None),
    vault_factory: VaultFactory = Depends(get_vault_factory),
) -> dict[str, Any]:
    _, owner_id = _require_human(authorization)
    vault = vault_factory(owner_id)
    vault.lock()
    return _vault_status_payload(vault)


class VaultBackupBody(BaseModel):
    passphrase: str = Field(min_length=8, max_length=256)


class VaultImportBody(BaseModel):
    passphrase: str = Field(min_length=1, max_length=256)
    backupBase64: str = Field(min_length=16, max_length=2_000_000)


@router.post("/vault/export")
def export_vault_backup(
    body: VaultBackupBody,
    authorization: str | None = Header(default=None),
    vault_factory: VaultFactory = Depends(get_vault_factory),
) -> dict[str, Any]:
    import base64

    _, owner_id = _require_human(authorization)
    vault = vault_factory(owner_id)
    try:
        blob = vault.export_ztvault(body.passphrase)
    except VaultLockedError as exc:
        raise HTTPException(423, {"code": "vault_locked", "message": str(exc)}) from None
    except VaultAuthError as exc:
        raise HTTPException(422, {"code": "invalid_passphrase", "message": str(exc)}) from None
    return {
        "format": "ztvault-v1",
        "backupBase64": base64.b64encode(blob).decode("ascii"),
        "bytes": len(blob),
    }


@router.post("/vault/import")
def import_vault_backup(
    body: VaultImportBody,
    authorization: str | None = Header(default=None),
    vault_factory: VaultFactory = Depends(get_vault_factory),
) -> dict[str, Any]:
    import base64

    _, owner_id = _require_human(authorization)
    vault = vault_factory(owner_id)
    try:
        blob = base64.b64decode(body.backupBase64.encode("ascii"), validate=True)
    except Exception:
        raise HTTPException(422, {"code": "invalid_backup", "message": "Invalid base64 .ztvault payload."}) from None
    try:
        imported = vault.import_ztvault(blob, body.passphrase)
    except VaultLockedError as exc:
        raise HTTPException(423, {"code": "vault_locked", "message": str(exc)}) from None
    except VaultAuthError as exc:
        raise HTTPException(400, {"code": "vault_decrypt_failed", "message": str(exc)}) from None
    return {"imported": imported, **_vault_status_payload(vault)}


# ---------------------------------------------------------------------------
# 2. Broker Connections endpoints (/api/connections/*)
# ---------------------------------------------------------------------------


@router.get("/connections")
def list_connections(
    authorization: str | None = Header(default=None),
    vault_factory: VaultFactory = Depends(get_vault_factory),
) -> dict[str, Any]:
    _, owner_id = _require_human(authorization)
    vault = vault_factory(owner_id)
    locked = bool(vault.is_locked)

    connections: list[dict[str, Any]] = [
        {
            "providerId": "paper",
            "accountId": "default",
            "label": "ZoneTrading Paper",
            "tradeMode": "PAPER",
            "status": "Connected",
            "apiKeyPreview": "",
            "permissions": ["read", "trade"],
            "capabilities": PAPER_CAPABILITIES.payload(),
        }
    ]

    if locked:
        stored = _read_locked_vault_metadata(vault)
        for item in stored:
            connections.append(_format_connection_item(item, status="Vault Locked"))
    else:
        for item in vault.list_accounts():
            meta = item.get("metadata") if isinstance(item.get("metadata"), dict) else {}
            status: Literal["Connected", "Degraded", "Vault Locked"] = (
                "Degraded" if meta.get("status") == "Degraded" else "Connected"
            )
            connections.append(_format_connection_item(item, status=status))

    return {
        "vaultLocked": locked,
        "sdkEnabled": bool(is_sdk_enabled()),
        "connections": connections,
    }


@router.post("/connections/preflight")
def preflight_connection(
    body: PreflightRequest,
    authorization: str | None = Header(default=None),
    preflight_transport: PreflightTransport | None = Depends(get_preflight_transport),
    ccxt_client_factory: CcxtClientFactory | None = Depends(get_ccxt_client_factory),
) -> dict[str, Any]:
    _require_human(authorization)
    provider = body.providerId.strip().lower()
    report = _run_preflight(
        provider_id=provider,
        api_key=body.apiKey,
        api_secret=body.apiSecret,
        passphrase=body.passphrase,
        testnet=body.testnet,
        permissions_payload=body.permissionsPayload,
        preflight_transport=preflight_transport,
        ccxt_client_factory=ccxt_client_factory,
    )
    return {
        "ok": True,
        "providerId": provider,
        "classification": report.classification,
        "canRead": report.can_read,
        "canTrade": report.can_trade,
        "canWithdraw": False,
        "ipRestricted": report.ip_restricted,
    }


@router.post("/connections")
def create_connection(
    body: CreateConnectionRequest,
    authorization: str | None = Header(default=None),
    vault_factory: VaultFactory = Depends(get_vault_factory),
    preflight_transport: PreflightTransport | None = Depends(get_preflight_transport),
    ccxt_client_factory: CcxtClientFactory | None = Depends(get_ccxt_client_factory),
) -> dict[str, Any]:
    _, owner_id = _require_human(authorization)
    vault = vault_factory(owner_id)

    if vault.is_locked:
        raise HTTPException(
            401,
            {
                "code": "vault_locked",
                "message": "Credential vault is locked. Unlock with PIN first.",
            },
        )

    provider = body.providerId.strip().lower()
    account_id = body.accountId.strip()
    if not provider or not account_id:
        raise HTTPException(
            422,
            {
                "code": "invalid_connection",
                "message": "providerId and accountId must be non-empty.",
            },
        )

    _enforce_no_withdraw_claims(
        provider,
        body.permissions,
        body.metadata,
        body.permissionsPayload,
    )
    _validate_provider_passphrase(provider, body.passphrase)

    testnet = (
        body.testnet
        if body.testnet is not None
        else (body.tradeMode != "REAL")
    )
    safe_metadata = _sanitize_metadata(body.metadata)
    label = (body.label or "").strip() or str(
        safe_metadata.get("label") or _default_label(provider, account_id)
    )
    safe_metadata["label"] = label
    safe_metadata["testnet"] = testnet

    effective_permissions: list[str]
    if not body.skipPreflight:
        meta_payload = (
            body.permissionsPayload
            if body.permissionsPayload is not None
            else (
                body.metadata.get("permissionsPayload")
                if isinstance(body.metadata, dict)
                and isinstance(body.metadata.get("permissionsPayload"), dict)
                else None
            )
        )
        report = _run_preflight(
            provider_id=provider,
            api_key=body.apiKey,
            api_secret=body.apiSecret,
            passphrase=body.passphrase,
            testnet=testnet,
            permissions_payload=meta_payload,
            preflight_transport=preflight_transport,
            ccxt_client_factory=ccxt_client_factory,
        )
        safe_metadata["classification"] = report.classification
        safe_metadata["ipRestricted"] = report.ip_restricted
        if body.permissions is not None:
            effective_permissions = list(body.permissions)
        else:
            effective_permissions = ["read", "trade"] if report.can_trade else ["read"]
    else:
        effective_permissions = (
            list(body.permissions) if body.permissions is not None else ["read"]
        )

    try:
        record = vault.put_credential(
            provider_id=provider,
            account_id=account_id,
            api_key=body.apiKey,
            api_secret=body.apiSecret,
            passphrase=body.passphrase,
            trade_mode=body.tradeMode,
            permissions=tuple(effective_permissions),
            metadata=safe_metadata,
        )
    except VaultLockedError as exc:
        raise HTTPException(
            401, {"code": "vault_locked", "message": str(exc)}
        ) from exc

    return {
        "connection": {
            "providerId": record.provider_id,
            "accountId": record.account_id,
            "label": label,
            "tradeMode": record.trade_mode,
            "status": "Connected",
            "apiKeyPreview": mask_api_key(record.api_key),
            "permissions": list(record.permissions),
            "capabilities": _capabilities_for_provider(record.provider_id, safe_metadata),
        }
    }


@router.delete("/connections/{provider_id}/{account_id}")
def delete_connection(
    provider_id: str,
    account_id: str,
    authorization: str | None = Header(default=None),
    vault_factory: VaultFactory = Depends(get_vault_factory),
) -> dict[str, Any]:
    _, owner_id = _require_human(authorization)
    provider = provider_id.strip().lower()
    if provider == "paper" and account_id == "default":
        raise HTTPException(
            400,
            {
                "code": "builtin_account_protected",
                "message": "The built-in paper:default account cannot be deleted.",
            },
        )

    vault = vault_factory(owner_id)
    if vault.is_locked:
        raise HTTPException(
            401,
            {
                "code": "vault_locked",
                "message": "Credential vault is locked. Unlock with PIN first.",
            },
        )

    try:
        deleted = vault.delete_credential(provider, account_id)
    except VaultLockedError as exc:
        raise HTTPException(
            401, {"code": "vault_locked", "message": str(exc)}
        ) from exc

    if not deleted:
        raise HTTPException(
            404,
            {
                "code": "connection_not_found",
                "message": f"Connection '{provider}:{account_id}' not found.",
            },
        )

    return {
        "deleted": True,
        "providerId": provider,
        "accountId": account_id,
    }


@router.post("/connections/{provider_id}/{account_id}/test")
def test_connection(
    provider_id: str,
    account_id: str,
    authorization: str | None = Header(default=None),
    vault_factory: VaultFactory = Depends(get_vault_factory),
    quote_provider: QuoteProvider = Depends(get_paper_quote_provider),
    binance_transport: BinanceHttpTransport | None = Depends(get_binance_transport),
    vn_transport: VnHttpTransport | None = Depends(get_vn_transport),
    alpaca_transport: AlpacaHttpTransport | None = Depends(get_alpaca_transport),
    ccxt_client_factory: CcxtClientFactory | None = Depends(get_ccxt_client_factory),
) -> dict[str, Any]:
    _, owner_id = _require_human(authorization)
    provider = provider_id.strip().lower()
    started = time.perf_counter()

    if provider == "paper" and account_id == "default":
        connector = PaperConnector(
            account_id="default",
            owner_id=owner_id,
            quote_provider=quote_provider,
            label="ZoneTrading Paper",
        )
        try:
            health = connector.health()
            snapshot = connector.get_account_snapshot()
            latency_ms = round((time.perf_counter() - started) * 1000.0, 2)
            return {
                "ok": True,
                "providerId": "paper",
                "accountId": "default",
                "status": "Connected",
                "latencyMs": latency_ms,
                "detail": {
                    "health": health,
                    "currency": snapshot.currency,
                    "balance": snapshot.balance,
                    "equity": snapshot.equity,
                    "tradeMode": snapshot.trade_mode,
                },
            }
        except Exception as exc:
            latency_ms = round((time.perf_counter() - started) * 1000.0, 2)
            return {
                "ok": False,
                "providerId": "paper",
                "accountId": "default",
                "status": "Degraded",
                "latencyMs": latency_ms,
                "detail": {
                    "errorCode": getattr(exc, "code", type(exc).__name__),
                    "message": str(exc),
                },
            }

    vault = vault_factory(owner_id)
    if vault.is_locked:
        raise HTTPException(
            401,
            {
                "code": "vault_locked",
                "message": "Credential vault is locked. Unlock with PIN first.",
            },
        )

    try:
        record = vault.get_credential(provider, account_id)
    except VaultLockedError as exc:
        raise HTTPException(
            401, {"code": "vault_locked", "message": str(exc)}
        ) from exc

    if record is None:
        raise HTTPException(
            404,
            {
                "code": "connection_not_found",
                "message": f"Connection '{provider}:{account_id}' not found.",
            },
        )

    connector = _build_connector_from_record(
        record,
        binance_transport=binance_transport,
        vn_transport=vn_transport,
        alpaca_transport=alpaca_transport,
        ccxt_client_factory=ccxt_client_factory,
    )

    try:
        snapshot = connector.get_account_snapshot()
        health = connector.health()
        latency_ms = round((time.perf_counter() - started) * 1000.0, 2)
        return {
            "ok": True,
            "providerId": provider,
            "accountId": account_id,
            "status": "Connected",
            "latencyMs": latency_ms,
            "detail": {
                "health": health,
                "currency": snapshot.currency,
                "balance": snapshot.balance,
                "equity": snapshot.equity,
                "tradeMode": snapshot.trade_mode,
            },
        }
    except Exception as exc:
        latency_ms = round((time.perf_counter() - started) * 1000.0, 2)
        safe_msg = _redact_error_message(
            str(exc), record.api_key, record.api_secret, record.passphrase
        )
        return {
            "ok": False,
            "providerId": provider,
            "accountId": account_id,
            "status": "Degraded",
            "latencyMs": latency_ms,
            "detail": {
                "errorCode": getattr(exc, "code", type(exc).__name__),
                "message": safe_msg,
            },
        }


# ---------------------------------------------------------------------------
# 3. Unified Portfolio endpoints (/api/portfolio/*)
# ---------------------------------------------------------------------------


@router.get("/portfolio/summary")
def get_portfolio_summary(
    currency: str = Query(default="USD"),
    authorization: str | None = Header(default=None),
    vault_factory: VaultFactory = Depends(get_vault_factory),
    quote_provider: QuoteProvider = Depends(get_paper_quote_provider),
    binance_transport: BinanceHttpTransport | None = Depends(get_binance_transport),
    vn_transport: VnHttpTransport | None = Depends(get_vn_transport),
    alpaca_transport: AlpacaHttpTransport | None = Depends(get_alpaca_transport),
    ccxt_client_factory: CcxtClientFactory | None = Depends(get_ccxt_client_factory),
    fx_rate_provider: FxRateProvider = Depends(get_fx_rate_provider),
    registry_builder: RegistryBuilder | None = Depends(get_registry_builder),
) -> dict[str, Any]:
    _, owner_id = _require_human(authorization)
    reporting_currency = str(currency or "USD").strip().upper()
    if reporting_currency not in _SUPPORTED_CURRENCIES:
        raise HTTPException(
            422,
            {
                "code": "invalid_currency",
                "message": "Supported reporting currencies are USD and VND.",
            },
        )

    if not is_sdk_enabled():
        return _legacy_paper_portfolio_summary(
            owner_id, reporting_currency, fx_rate_provider
        )

    vault = vault_factory(owner_id)
    if registry_builder is not None:
        registry = registry_builder(owner_id, vault)
    else:
        registry = _build_default_registry(
            owner_id,
            vault,
            quote_provider=quote_provider,
            binance_transport=binance_transport,
            vn_transport=vn_transport,
            alpaca_transport=alpaca_transport,
            ccxt_client_factory=ccxt_client_factory,
        )

    aggregator = PortfolioAggregator(
        registry,
        fx_rate=fx_rate_provider,
        legacy_summary_fn=lambda: _legacy_paper_portfolio_summary(
            owner_id, reporting_currency, fx_rate_provider
        ),
    )
    summary = aggregator.aggregate(reporting_currency=reporting_currency)
    aggregator.save_snapshot(owner_id, summary)

    return {
        "reportingCurrency": summary.get("reportingCurrency", reporting_currency),
        "fallbackMode": bool(
            summary.get("fallbackMode", summary.get("fallbackUsed", False))
        ),
        **fx_provider_metadata(fx_rate_provider),
        "realSummary": summary.get("realSummary"),
        "virtualSummary": summary.get("virtualSummary"),
        "accounts": summary.get("accounts", []),
        "degradedAccounts": summary.get("degradedAccounts", []),
        "crossProviderExposure": summary.get(
            "crossProviderExposure", summary.get("exposures", [])
        ),
        "asOfMs": summary.get("asOfMs", int(time.time() * 1000)),
    }


@router.get("/portfolio/history")
def get_portfolio_history(
    limit: int = Query(default=100, ge=1, le=1000),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    _, owner_id = _require_human(authorization)
    aggregator = PortfolioAggregator(ConnectorRegistry())
    snapshots = aggregator.list_snapshots(owner_id, limit=limit)
    return {"snapshots": snapshots}


@router.get("/portfolio/holdings")
def get_portfolio_holdings(
    providerId: str | None = Query(default=None),
    accountId: str | None = Query(default=None),
    assetClass: str | None = Query(default=None),
    tradeMode: str | None = Query(default=None),
    currency: str = Query(default="USD"),
    authorization: str | None = Header(default=None),
    vault_factory: VaultFactory = Depends(get_vault_factory),
    quote_provider: QuoteProvider = Depends(get_paper_quote_provider),
    binance_transport: BinanceHttpTransport | None = Depends(get_binance_transport),
    vn_transport: VnHttpTransport | None = Depends(get_vn_transport),
    alpaca_transport: AlpacaHttpTransport | None = Depends(get_alpaca_transport),
    ccxt_client_factory: CcxtClientFactory | None = Depends(get_ccxt_client_factory),
    fx_rate_provider: FxRateProvider = Depends(get_fx_rate_provider),
    registry_builder: RegistryBuilder | None = Depends(get_registry_builder),
) -> dict[str, Any]:
    _, owner_id = _require_human(authorization)
    reporting_currency = str(currency or "USD").strip().upper()
    if reporting_currency not in _SUPPORTED_CURRENCIES:
        raise HTTPException(
            422,
            {
                "code": "invalid_currency",
                "message": "Supported reporting currencies are USD and VND.",
            },
        )

    if not is_sdk_enabled():
        legacy = _legacy_paper_portfolio_summary(
            owner_id, reporting_currency, fx_rate_provider
        )
        virtual_eq = float((legacy.get("virtualSummary") or {}).get("equity", 0.0))
        return {
            "reportingCurrency": reporting_currency,
            "asOfMs": legacy.get("asOfMs", int(time.time() * 1000)),
            "holdings": [],
            "count": 0,
            "realTotalEquity": 0.0,
            "virtualTotalEquity": virtual_eq,
            "realTotalExposure": 0.0,
            "virtualTotalExposure": 0.0,
            "degradedAccounts": [],
            "fallbackMode": True,
        }

    vault = vault_factory(owner_id)
    if registry_builder is not None:
        registry = registry_builder(owner_id, vault)
    else:
        registry = _build_default_registry(
            owner_id,
            vault,
            quote_provider=quote_provider,
            binance_transport=binance_transport,
            vn_transport=vn_transport,
            alpaca_transport=alpaca_transport,
            ccxt_client_factory=ccxt_client_factory,
        )

    aggregator = PortfolioAggregator(registry, fx_rate=fx_rate_provider)
    want_us_stock = str(assetClass or "").strip().lower() == "us_stock"
    result = aggregator.aggregate_holdings(
        reporting_currency=reporting_currency,
        provider_id=providerId,
        account_id=accountId,
        asset_class=None if want_us_stock else assetClass,
        trade_mode=tradeMode,
    )
    normalized_holdings: list[dict[str, Any]] = []
    for item in result.get("holdings", []):
        extra = item.get("extra") if isinstance(item.get("extra"), dict) else {}
        if (
            str(item.get("providerId", "")).lower() == "alpaca"
            and item.get("assetClass") != "cash"
        ) or extra.get("assetClass") == "us_stock" or extra.get("asset_class") == "us_stock":
            notional = extra.get("notionalExposure")
            mv = float(notional) if isinstance(notional, (int, float)) and notional > 0 else item.get("marketValue", 0.0)
            item = {**item, "assetClass": "us_stock", "marketValue": mv}
        if want_us_stock and item.get("assetClass") != "us_stock":
            continue
        normalized_holdings.append(item)
    result["holdings"] = normalized_holdings
    result["count"] = len(normalized_holdings)
    result["fallbackMode"] = False
    result.update(fx_provider_metadata(fx_rate_provider))
    return result


@router.get("/portfolio/allocation")
def get_portfolio_allocation(
    currency: str = Query(default="USD"),
    authorization: str | None = Header(default=None),
    vault_factory: VaultFactory = Depends(get_vault_factory),
    quote_provider: QuoteProvider = Depends(get_paper_quote_provider),
    binance_transport: BinanceHttpTransport | None = Depends(get_binance_transport),
    vn_transport: VnHttpTransport | None = Depends(get_vn_transport),
    alpaca_transport: AlpacaHttpTransport | None = Depends(get_alpaca_transport),
    ccxt_client_factory: CcxtClientFactory | None = Depends(get_ccxt_client_factory),
    fx_rate_provider: FxRateProvider = Depends(get_fx_rate_provider),
    registry_builder: RegistryBuilder | None = Depends(get_registry_builder),
) -> dict[str, Any]:
    _, owner_id = _require_human(authorization)
    reporting_currency = str(currency or "USD").strip().upper()
    if reporting_currency not in _SUPPORTED_CURRENCIES:
        raise HTTPException(
            422,
            {
                "code": "invalid_currency",
                "message": "Supported reporting currencies are USD and VND.",
            },
        )

    if not is_sdk_enabled():
        return {
            "reportingCurrency": reporting_currency,
            "asOfMs": int(time.time() * 1000),
            "byAssetClass": [],
            "byProvider": [],
            "byUnderlying": [],
            "real": {"byAssetClass": [], "byProvider": [], "byUnderlying": []},
            "virtual": {"byAssetClass": [], "byProvider": [], "byUnderlying": []},
            "degradedAccounts": [],
            "fallbackMode": True,
        }

    vault = vault_factory(owner_id)
    if registry_builder is not None:
        registry = registry_builder(owner_id, vault)
    else:
        registry = _build_default_registry(
            owner_id,
            vault,
            quote_provider=quote_provider,
            binance_transport=binance_transport,
            vn_transport=vn_transport,
            alpaca_transport=alpaca_transport,
            ccxt_client_factory=ccxt_client_factory,
        )

    aggregator = PortfolioAggregator(registry, fx_rate=fx_rate_provider)
    result = aggregator.aggregate_allocation(reporting_currency=reporting_currency)
    result["fallbackMode"] = False
    result.update(fx_provider_metadata(fx_rate_provider))
    return result


class EmergencyFlattenBody(BaseModel):
    confirmFlatten: bool = False
    accountKey: str | None = Field(default=None, max_length=160)
    activateKillSwitch: bool = True
    reason: str = Field(default="emergency_flatten", max_length=240)


@router.post("/portfolio/emergency-flatten")
def emergency_flatten_portfolio(
    body: EmergencyFlattenBody,
    authorization: str | None = Header(default=None),
    vault_factory: VaultFactory = Depends(get_vault_factory),
    quote_provider: QuoteProvider = Depends(get_paper_quote_provider),
    binance_transport: BinanceHttpTransport | None = Depends(get_binance_transport),
    vn_transport: VnHttpTransport | None = Depends(get_vn_transport),
    alpaca_transport: AlpacaHttpTransport | None = Depends(get_alpaca_transport),
    ccxt_client_factory: CcxtClientFactory | None = Depends(get_ccxt_client_factory),
    registry_builder: RegistryBuilder | None = Depends(get_registry_builder),
) -> dict[str, Any]:
    """Human-only 1-click Emergency Flatten across one or all connected broker accounts (#12)."""
    _, owner_id = _require_human(authorization)
    if not body.confirmFlatten:
        raise HTTPException(
            422,
            {
                "code": "flatten_confirmation_required",
                "message": "Emergency Flatten requires explicit confirmFlatten=true.",
            },
        )
    started = time.perf_counter()
    if body.activateKillSwitch:
        from BE.execution_routes import get_autonomous_guard

        get_autonomous_guard().set_kill_switch(owner_id, active=True, reason=body.reason)

    vault = vault_factory(owner_id)
    if registry_builder is not None:
        registry = registry_builder(owner_id, vault)
    else:
        registry = _build_default_registry(
            owner_id,
            vault,
            quote_provider=quote_provider,
            binance_transport=binance_transport,
            vn_transport=vn_transport,
            alpaca_transport=alpaca_transport,
            ccxt_client_factory=ccxt_client_factory,
        )

    connectors = (
        [c for c in [registry.get(body.accountKey)] if c is not None]
        if body.accountKey
        else registry.all()
    )
    flattened_accounts: list[str] = []
    closed_positions = 0
    cancelled_orders = 0
    errors: list[dict[str, str]] = []

    for conn in connectors:
        acct_key = f"{conn.provider_id}:{conn.account_id}"
        flattened_accounts.append(acct_key)
        try:
            for order in conn.get_open_orders():
                try:
                    oid = getattr(order, "order_id", None) or getattr(order, "broker_order_id", "")
                    conn.cancel_order(str(oid))
                    cancelled_orders += 1
                except Exception as exc:
                    errors.append({"accountKey": acct_key, "action": "cancel_order", "error": str(exc)})
        except Exception as exc:
            errors.append({"accountKey": acct_key, "action": "get_open_orders", "error": str(exc)})
        try:
            for pos in conn.get_positions():
                try:
                    conn.close_position(pos.position_id, quantity=None)
                    closed_positions += 1
                except Exception as exc:
                    errors.append({"accountKey": acct_key, "action": "close_position", "error": str(exc)})
        except Exception as exc:
            errors.append({"accountKey": acct_key, "action": "get_positions", "error": str(exc)})

    elapsed_ms = round((time.perf_counter() - started) * 1000.0, 3)
    return {
        "status": "flattened",
        "flattenedAccounts": flattened_accounts,
        "closedPositions": closed_positions,
        "cancelledOrders": cancelled_orders,
        "killSwitchActivated": body.activateKillSwitch,
        "errors": errors,
        "elapsedMs": elapsed_ms,
    }
