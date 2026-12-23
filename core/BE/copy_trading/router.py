"""Direct trading, symbol mapping and account summary routes.

Mounted under ``/api/trading`` by ``BE.trading_sessions``:

- ``/api/trading/copy/...``: direct orders, account routes, instance list and
  symbol mapping.
- ``/api/trading/summary``: data sources and trade accounts for the web panel.

Every route needs a signed-in, unlocked account. Direct orders target only MT5
instances currently granted to the owner for trading.
"""

from __future__ import annotations

from typing import Any, Callable

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request

from BE import broker_sources, mt5_instances, symbol_mapping, trade_routes
from BE.access_control import principal_for, source_allowed
from BE.copy_trading import direct, store
from BE.copy_trading.models import (
    ConfirmInput,
    DirectOrderInput,
    MappingInput,
    SuggestInput,
)
from BE.live_trading import check_origin
from BE.workspace_identity import workspace_owner


def _error(status: int, code: str, message: str, **extra: Any) -> HTTPException:
    return HTTPException(status, {"code": code, "message": message, **extra})


def _account(authorization: str | None):
    principal = principal_for(authorization)
    if not principal.authenticated:
        raise _error(401, "sign_in_required", "Sign in to use trading accounts.")
    return principal


def _mapping_info(instance_id: str, user_id: str) -> dict[str, Any]:
    return {
        "instance": symbol_mapping.load_rules(instance_id),
        "user": symbol_mapping.load_rules(instance_id, user_id),
    }


def build_router(
    *,
    live_allowed: Callable[[str | None], bool],
    current_mode: Callable[[str, bool], str],
    paper_trade: Callable[..., Any],
    market_provider: Callable[[], Any],
) -> APIRouter:
    router = APIRouter(
        tags=["trading"],
        on_startup=[store.initialize],
    )

    def mode_for(owner, authorization) -> str:
        return current_mode(owner.id, live_allowed(authorization))

    # -- instances & summary ----------------------------------------------------
    def instance_rows(principal, detailed: bool) -> list[dict[str, Any]]:
        rows = []
        visible = set(principal.trade_targets) | set(principal.data_sources)
        for handle in mt5_instances.handles():
            if handle.id not in visible:
                continue
            descriptor = handle.descriptor()
            row = mt5_instances.public_descriptor(
                handle, detailed and principal.may_trade(handle.id), principal
            )
            broker = broker_sources.metadata(row["providerId"])
            row.update(
                {
                    key: broker[key]
                    for key in ("server", "brokerKey", "sourceLabel", "logoUrl")
                    if broker.get(key)
                }
            )
            account = descriptor.get("account") or {}
            if "account" in row:
                row["account"]["equity"] = account.get("equity")
            row["roles"] = [
                name
                for name, allowed in (
                    ("trade", row.get("tradeAllowed")),
                    ("data", row.get("dataAllowed")),
                )
                if allowed
            ]
            row["defaultDataSource"] = principal.data_source == handle.id
            if row.get("tradeAllowed"):
                row["symbolMapping"] = _mapping_info(
                    handle.id, principal.access.user_id
                )
            rows.append(row)
        return rows

    @router.get("/copy/instances")
    def copy_instances(authorization: str | None = Header(default=None)):
        principal = _account(authorization)
        return {"instances": instance_rows(principal, live_allowed(authorization))}

    @router.get("/summary")
    def summary(
        owner=Depends(workspace_owner),
        authorization: str | None = Header(default=None),
    ):
        principal = _account(authorization)
        allowed = live_allowed(authorization)
        rows = instance_rows(principal, allowed)
        by_id = {row["id"]: row for row in rows}
        sources = []
        for source in principal.data_sources:
            row = by_id.get(source)
            sources.append(
                {
                    "id": source,
                    "providerId": "mt5" if source == "default" else f"mt5-{source}",
                    "name": (row.get("sourceLabel") or row["name"]) if row else source,
                    "connected": row["connected"] if row else None,
                    "default": source == principal.data_source,
                    **(
                        {
                            key: row[key]
                            for key in ("server", "brokerKey", "logoUrl")
                            if row.get(key)
                        }
                        if row
                        else {}
                    ),
                }
            )
        accounts = [
            {
                "instanceId": row["id"],
                "name": row.get("sourceLabel") or row["name"],
                "role": row["role"],
                "status": row["status"],
                "connected": row["connected"],
                "algoTradingEnabled": row["algoTradingEnabled"],
                "server": row.get("server"),
                "brokerKey": row.get("brokerKey"),
                "logoUrl": row.get("logoUrl"),
                "account": row.get("account"),
                "symbolMapping": row.get("symbolMapping"),
            }
            for row in rows
            if row.get("tradeAllowed")
        ]
        return {
            "user": {
                "displayName": principal.access.display_name,
                "liveTrading": bool(principal.access.live_allowed),
                "mode": current_mode(owner.id, allowed),
                "tradeInstances": list(principal.trade_targets),
            },
            "dataSources": sources,
            "tradeAccounts": accounts,
            "defaultTerminalGranted": principal.may_trade("default"),
        }

    @router.get("/copy/routes")
    def get_trade_routes(authorization: str | None = Header(default=None)):
        principal = _account(authorization)
        return trade_routes.get_routes(principal.access.user_id)

    @router.put("/copy/routes")
    def put_trade_routes(
        body: trade_routes.RoutesInput,
        authorization: str | None = Header(default=None),
    ):
        principal = _account(authorization)
        return trade_routes.save_routes(principal.access.user_id, body)

    # -- direct orders -----------------------------------------------------------
    def paper_for(owner, authorization, market):
        return lambda order: paper_trade(order, owner, authorization, market)

    @router.post("/copy/orders")
    def direct_order(
        body: DirectOrderInput,
        request: Request,
        owner=Depends(workspace_owner),
        authorization: str | None = Header(default=None),
        market=Depends(market_provider),
    ):
        check_origin(request.headers.get("origin"))
        principal = _account(authorization)
        return direct.place(
            body,
            principal=principal,
            mode=mode_for(owner, authorization),
            paper_trade=paper_for(owner, authorization, market),
        )

    @router.get("/copy/orders/{request_id}")
    def get_direct_order(
        request_id: str,
        authorization: str | None = Header(default=None),
    ):
        return direct.get(request_id, principal=_account(authorization))

    # -- symbol mapping -------------------------------------------------------------
    def mapping_target(instance_id: str, principal):
        if not principal.may_trade(instance_id):
            raise _error(
                403,
                "instance_not_granted",
                "This trading account is not assigned to you.",
                instanceId=instance_id,
            )
        handle = mt5_instances.get_handle(instance_id)
        if handle is None:
            raise _error(404, "unknown_instance", "Unknown MT5 instance.")
        return handle

    def connected(handle):
        if not handle.descriptor().get("connected"):
            raise _error(503, "instance_unavailable", "MT5 instance offline.")
        return handle

    @router.get("/copy/mapping/{instance_id}")
    def get_mapping(instance_id: str, authorization: str | None = Header(default=None)):
        principal = _account(authorization)
        mapping_target(instance_id, principal)
        return {
            "instanceId": instance_id,
            **_mapping_info(instance_id, principal.access.user_id),
        }

    @router.put("/copy/mapping/{instance_id}")
    def put_mapping(
        instance_id: str,
        body: MappingInput,
        authorization: str | None = Header(default=None),
    ):
        principal = _account(authorization)
        mapping_target(instance_id, principal)
        symbol_mapping.save_rules(
            instance_id, body.model_dump(), principal.access.user_id
        )
        return {
            "instanceId": instance_id,
            **_mapping_info(instance_id, principal.access.user_id),
        }

    @router.post("/copy/mapping/{instance_id}/suggest")
    def suggest(
        instance_id: str,
        body: SuggestInput,
        authorization: str | None = Header(default=None),
    ):
        principal = _account(authorization)
        handle = connected(mapping_target(instance_id, principal))
        names = symbol_mapping.trade_symbols(handle)
        user_id = principal.access.user_id
        rows = []
        for raw in body.symbols:
            _, code = symbol_mapping.split_symbol(raw)
            planned = symbol_mapping.resolve(handle, code, user_id, validate=False)
            rows.append(
                {
                    "symbol": raw,
                    "dataSymbol": code,
                    "current": planned,
                    "currentExists": planned["tradeSymbol"].casefold()
                    in {name.casefold() for name in names},
                    **symbol_mapping.suggest(code, names),
                    "requiresConfirmation": False,
                }
            )
            rows[-1]["requiresConfirmation"] = rows[-1]["status"] == "ambiguous"
        return {"instanceId": instance_id, "suggestions": rows}

    @router.post("/copy/mapping/{instance_id}/confirm")
    def confirm(
        instance_id: str,
        body: ConfirmInput,
        authorization: str | None = Header(default=None),
    ):
        principal = _account(authorization)
        handle = connected(mapping_target(instance_id, principal))
        if not symbol_mapping.symbol_exists(handle, body.tradeSymbol):
            raise _error(
                422,
                "mapped_symbol_missing",
                "The mapped symbol does not exist on the trading account.",
                tradeSymbol=body.tradeSymbol,
            )
        _, code = symbol_mapping.split_symbol(body.dataSymbol)
        symbol_mapping.add_pair(
            instance_id, code, body.tradeSymbol, principal.access.user_id
        )
        return {
            "instanceId": instance_id,
            **_mapping_info(instance_id, principal.access.user_id),
        }

    @router.get("/copy/mapping/{instance_id}/resolve")
    def resolve(
        instance_id: str,
        symbol: str = Query(min_length=1, max_length=80),
        trade_symbol: str | None = Query(
            default=None, min_length=1, max_length=64, alias="tradeSymbol"
        ),
        authorization: str | None = Header(default=None),
    ):
        """Validate a FE-selected symbol or resolve the legacy stored mapping."""

        principal = _account(authorization)
        handle = connected(mapping_target(instance_id, principal))
        provider, code = symbol_mapping.split_symbol(symbol)
        if provider is not None and not source_allowed(principal, provider):
            raise _error(
                403,
                "data_source_not_granted",
                "Data source not granted.",
                source=provider,
            )
        if trade_symbol is not None:
            if not symbol_mapping.SYMBOL.fullmatch(trade_symbol):
                raise _error(
                    422,
                    "invalid_symbol_mapping",
                    "Invalid destination symbol.",
                    field="tradeSymbol",
                )
            if not symbol_mapping.symbol_exists(handle, trade_symbol):
                raise _error(
                    422,
                    "mapped_symbol_missing",
                    "The selected symbol does not exist on the trading account.",
                    instanceId=instance_id,
                    dataSymbol=code,
                    tradeSymbol=trade_symbol,
                )
            mapped = {
                "dataSymbol": code,
                "tradeSymbol": trade_symbol,
                "rule": "frontend",
            }
        elif provider == mt5_instances.provider_id(instance_id):
            mapped = {"dataSymbol": code, "tradeSymbol": code, "rule": "same-instance"}
        else:
            mapped = symbol_mapping.resolve(handle, code, principal.access.user_id)
        data_tick = None
        try:
            from BE.market_data.registry import active_registry

            source = provider or "mt5"
            data_tick = active_registry().get(source).get_tick(code)
        except Exception:  # noqa: BLE001 - price comparison is best effort
            data_tick = None
        try:
            trade_tick = handle.call(
                "tick", {"symbol": mapped["tradeSymbol"]}, timeout=10
            )
        except Exception:  # noqa: BLE001
            trade_tick = None
        return {
            "instanceId": instance_id,
            "symbol": symbol,
            **mapped,
            "exists": True,
            "price": symbol_mapping.price_difference(data_tick, trade_tick),
        }

    return router


__all__ = ["build_router"]
