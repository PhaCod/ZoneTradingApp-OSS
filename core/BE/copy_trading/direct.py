"""One-shot execution for frontend-selected MT5 accounts."""

from __future__ import annotations

import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor, wait
from typing import Any, Callable

from fastapi import HTTPException

from BE import mt5_instances, symbol_mapping
from BE.copy_trading import store
from BE.copy_trading.execution import (
    PAPER_LOGIN,
    PAPER_SERVER,
    LegResult,
    LegSkip,
    leg_from_call,
    live_gate,
    run_live,
    trade_input,
)
from BE.copy_trading.models import DirectOrderInput
from BE.live_trading import TradeInput

_record_lock = threading.Lock()
_executor = ThreadPoolExecutor(max_workers=8, thread_name_prefix="direct-order")


def _decode_record(row: dict[str, Any]) -> dict[str, Any]:
    try:
        record = json.loads(row["payload"])
    except (TypeError, json.JSONDecodeError) as error:
        raise RuntimeError("Stored direct order record is invalid.") from error
    if not isinstance(record, dict):
        raise RuntimeError("Stored direct order record is invalid.")
    return record | {"fingerprint": row["fingerprint"]}


def _source(principal: Any, symbol: str) -> tuple[str | None, str]:
    provider, code = symbol_mapping.split_symbol(symbol)
    if provider is None:
        return provider, code
    instance_id = mt5_instances.instance_id_from_provider(provider)
    if instance_id is None:
        from BE.market_data.registry import active_registry

        if provider in active_registry().external_ids():
            raise HTTPException(
                409,
                {
                    "code": "source_not_tradable",
                    "message": "This market data source cannot be used for MT5 orders.",
                },
            )
    if provider != "mt5" and instance_id is None:
        raise HTTPException(
            409,
            {"code": "source_not_tradable", "message": "Unknown chart data source."},
        )
    if instance_id and not principal.may_read_instance(instance_id):
        raise HTTPException(
            409,
            {
                "code": "source_not_tradable",
                "message": "Symbol belongs to another data source.",
            },
        )
    return provider, code


def _target_call(
    target: Any,
    body: DirectOrderInput,
    *,
    principal: Any,
    mode: str,
    paper_trade: Callable[[TradeInput], dict[str, Any]],
    leg: LegResult,
):
    instance_id = target.instanceId
    if target.tradeSymbol is None:
        raise LegSkip(
            "route_not_configured",
            "Connect this chart source to a symbol on the trading account.",
        )
    if mode == "live":
        account = live_gate(principal, instance_id)
        order = trade_input(
            requestId=leg.requestId,
            login=int(account["login"]),
            server=str(account["server"]),
            action="place",
            symbol=body.symbol,
            tradeSymbol=target.tradeSymbol,
            side=body.side,
            kind=body.kind,
            quantity=body.quantity,
            price=body.price if body.kind != "MARKET" else None,
            stopLoss=body.stopLoss,
            takeProfit=body.takeProfit,
        )
        order = mt5_instances._local_body(order, instance_id, principal)
        leg.extra["mappedSymbol"] = order.symbol
        leg.symbol = order.symbol
        return lambda: run_live(instance_id, order)

    leg.extra["mappedSymbol"] = target.tradeSymbol
    leg.symbol = body.symbol
    order = trade_input(
        requestId=leg.requestId,
        login=PAPER_LOGIN,
        server=PAPER_SERVER,
        action="place",
        symbol=body.symbol,
        side=body.side,
        kind=body.kind,
        quantity=body.quantity,
        price=body.price if body.kind != "MARKET" else None,
        stopLoss=body.stopLoss,
        takeProfit=body.takeProfit,
    )

    return lambda: paper_trade(order)


def place(
    body: DirectOrderInput,
    *,
    principal: Any,
    mode: str,
    paper_trade: Callable[[TradeInput], dict[str, Any]],
) -> dict[str, Any]:
    if body.expectedMode is not None and body.expectedMode != mode:
        raise HTTPException(
            409,
            {
                "code": "trading_mode_changed",
                "message": "Trading mode changed. Review the order again.",
                "expectedMode": body.expectedMode,
                "currentMode": mode,
            },
        )
    _source(principal, body.symbol)

    owner_id = principal.access.user_id
    fingerprint = json.dumps(
        {"mode": mode, **body.model_dump(exclude={"timeoutSeconds"})},
        sort_keys=True,
    )
    created_at = int(time.time() * 1000)
    legs = [
        LegResult(
            instanceId=target.instanceId,
            status="pending",
            requestId=f"{body.requestId}.{target.instanceId}",
            extra={"mappedSymbol": target.tradeSymbol},
        )
        for target in body.targets
    ]
    record = {
        "requestId": body.requestId,
        "mode": mode,
        "symbol": body.symbol,
        "side": body.side,
        "kind": body.kind,
        "quantity": body.quantity,
        "createdAt": created_at,
        "legs": [leg.payload() for leg in legs],
    }
    stored, created = store.reserve_direct_order(
        body.requestId,
        owner_id,
        fingerprint,
        {"payload": json.dumps(record, separators=(",", ":")), "createdAt": created_at},
    )
    if not created:
        previous = _decode_record(stored)
        if previous.pop("fingerprint", None) != fingerprint:
            raise HTTPException(
                409,
                {
                    "code": "request_id_reused",
                    "message": "Request ID was already used for a different order.",
                },
            )
        return previous

    futures = {}
    for target, leg in zip(body.targets, legs):
        try:
            if not principal.may_trade(target.instanceId):
                raise LegSkip(
                    "instance_not_granted",
                    "This trading account is no longer assigned to you.",
                )
            handle = mt5_instances.get_handle(target.instanceId)
            if handle is not None and handle.descriptor().get("role") not in (
                mt5_instances.TRADE_ROLES
            ):
                raise LegSkip("instance_not_tradable", "MT5 account is data only.")
            if mode == "paper" and handle is None:
                raise LegSkip("unknown_instance", "Unknown MT5 account.")
            call = _target_call(
                target,
                body,
                principal=principal,
                mode=mode,
                paper_trade=paper_trade,
                leg=leg,
            )
        except LegSkip as skip:
            leg.status, leg.code, leg.message = "skipped", skip.code, skip.message
            continue
        except HTTPException as error:
            detail = error.detail if isinstance(error.detail, dict) else {}
            leg.status = "skipped"
            leg.code = str(detail.get("code") or f"http_{error.status_code}")
            leg.message = str(detail.get("message") or error.detail)
            if "candidates" in detail:
                leg.extra["candidates"] = detail["candidates"]
            continue

        future = _executor.submit(leg_from_call, leg, call)
        futures[future] = leg

    if futures:
        done, _ = wait(list(futures), timeout=body.timeoutSeconds)
        for future in done:
            future.result()

    def persist() -> None:
        with _record_lock:
            row = store.get_direct_order(owner_id, body.requestId)
            if row is None:
                return
            current = _decode_record(row)
            current.pop("fingerprint", None)
            current["legs"] = [item.payload() for item in legs]
            store.save_direct_order(
                owner_id,
                body.requestId,
                json.dumps(current, separators=(",", ":")),
            )

    for future, leg in futures.items():
        if future.done():
            future.result()
        else:
            future.add_done_callback(lambda _future, persist=persist: persist())
    persist()
    return record | {"legs": [item.payload() for item in legs]}


def get(request_id: str, *, principal: Any) -> dict[str, Any]:
    row = store.get_direct_order(principal.access.user_id, request_id)
    if row is None:
        raise HTTPException(
            404,
            {"code": "order_not_found", "message": "Direct order not found."},
        )
    record = _decode_record(row)
    record.pop("fingerprint", None)
    return record
