"""Source-neutral market data routes.

``/api/market/*`` resolves a symbol id through the registry. MT5 ids are bare,
so these routes return the same payloads as the legacy ``/api/mt5/*`` routes,
which stay mounted unchanged, plus a ``source`` field.

App-managed MT5 instance providers (``mt5-<id>``) are filtered per caller by
``BE.access_control``: hidden from listings and refused with 403
``data_source_not_granted`` unless granted. Other sources are unaffected.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from BE.access_control import (
    Principal,
    market_principal,
    require_data_source,
)
from BE import broker_sources

from BE.market_data.local_cache import (
    BackfillQueue,
    ForwardAutoSync,
    LocalMarketDataCache,
    local_cache_enabled,
)
from BE.market_data.provider import MarketDataError, MarketDataProvider
from BE.market_data.registry import MarketDataRegistry
from BE.market_data.symbols import MT5_SOURCE

logger = logging.getLogger("MT5_Bridge")


def http_error(error: MarketDataError) -> HTTPException:
    return HTTPException(status_code=error.status_code, detail=error.detail())


def _call(action: Callable[[], Any]) -> Any:
    try:
        return action()
    except MarketDataError as error:
        raise http_error(error) from error


def _provider(registry: MarketDataRegistry, source: str) -> MarketDataProvider:
    provider = registry.get(source.strip().lower())
    if provider is None:
        raise HTTPException(
            404, {"code": "unknown_source", "message": "Unknown market data source."}
        )
    return provider


def _with_symbol_identity(
    registry: MarketDataRegistry, provider: MarketDataProvider, item: dict[str, Any]
) -> dict[str, Any]:
    code = str(item.get("code") or item.get("name") or "")
    broker = broker_sources.metadata(provider.id)
    return {
        **item,
        "id": registry.format(provider.id, code),
        "code": code,
        "source": provider.id,
        **{
            key: broker[key]
            for key in ("server", "brokerKey", "sourceLabel", "logoUrl")
            if broker.get(key)
        },
    }


class CacheSyncBody(BaseModel):
    symbolId: str = Field(min_length=1, max_length=120)
    timeframe: str = Field(default="1h", min_length=1, max_length=16)
    autoSyncEnabled: bool | None = None
    syncNow: bool = False
    backfillFromMs: int | None = None
    backfillToMs: int | None = None


def build_market_router(
    registry: MarketDataRegistry,
    *,
    local_cache: LocalMarketDataCache | None = None,
) -> APIRouter:
    router = APIRouter(prefix="/api/market", tags=["market-data"])
    cache = local_cache if local_cache is not None else LocalMarketDataCache()
    auto_sync = ForwardAutoSync(cache)
    backfill_queue = BackfillQueue(cache)

    @router.get("/sources")
    def sources(
        principal: Principal = Depends(market_principal),
    ) -> list[dict[str, Any]]:
        return [
            {
                **registry.source_payload(item),
                **broker_sources.metadata(item.id),
            }
            for item in broker_sources.visible_providers(
                registry.providers(), principal
            )
        ]

    @router.get("/symbols")
    def symbols(
        source: str | None = None,
        principal: Principal = Depends(market_principal),
    ) -> list[dict[str, Any]]:
        if source:
            require_data_source(principal, source)
            providers = [_provider(registry, source)]
        else:
            providers = broker_sources.visible_providers(
                registry.providers(), principal
            )
        result: list[dict[str, Any]] = []
        failure: HTTPException | None = None
        for provider in providers:
            try:
                rows = _call(provider.list_symbols)
            except HTTPException as error:
                # One failing source must not hide the others.
                failure = failure or error
                logger.info(
                    "Market source %s symbols unavailable (%s)",
                    provider.id,
                    error.status_code,
                )
                continue
            result.extend(
                _with_symbol_identity(registry, provider, row) for row in rows
            )
        if not result and failure is not None:
            raise failure
        return result

    @router.get("/candles/{symbol_id:path}")
    def candles(
        symbol_id: str,
        timeframe: str = Query("1m"),
        limit: int = Query(100, ge=1, le=100000),
        from_ms: int | None = Query(None, alias="from"),
        to_ms: int | None = Query(None, alias="to"),
        strict: bool = False,
        principal: Principal = Depends(market_principal),
    ) -> dict[str, Any]:
        provider, source, code = registry.resolve(symbol_id)
        require_data_source(principal, source)
        if provider is None:
            raise HTTPException(
                404,
                {"code": "unknown_source", "message": "Unknown market data source."},
            )
        if local_cache_enabled():
            payload = _call(
                lambda: cache.get_candles_cached(
                    provider,
                    source,
                    code,
                    timeframe,
                    limit=limit,
                    from_ms=from_ms,
                    to_ms=to_ms,
                    strict=strict,
                )
            )
        else:
            payload = _call(
                lambda: provider.get_candles(
                    code,
                    timeframe,
                    limit=limit,
                    from_ms=from_ms,
                    to_ms=to_ms,
                    strict=strict,
                )
            )
        if source != MT5_SOURCE:
            payload = {**payload, "symbol": registry.format(source, payload["symbol"])}
        return {**payload, "source": source}

    @router.get("/cache/index")
    def cache_index(
        source: str | None = None,
        principal: Principal = Depends(market_principal),
    ) -> dict[str, Any]:
        if source:
            require_data_source(principal, source)
        return {
            "enabled": local_cache_enabled(),
            "entries": cache.list_index(source=source),
            "pendingBackfills": backfill_queue.pending_count(),
        }

    @router.post("/cache/sync")
    def cache_sync(
        body: CacheSyncBody,
        principal: Principal = Depends(market_principal),
    ) -> dict[str, Any]:
        provider, source, code = registry.resolve(body.symbolId)
        require_data_source(principal, source)
        if provider is None:
            raise HTTPException(
                404,
                {"code": "unknown_source", "message": "Unknown market data source."},
            )
        updated = None
        if body.autoSyncEnabled is not None:
            updated = cache.set_auto_sync(source, code, body.timeframe, body.autoSyncEnabled)
        queued = None
        if body.backfillFromMs is not None and body.backfillToMs is not None:
            queued = backfill_queue.enqueue(
                source,
                code,
                body.timeframe,
                from_ms=body.backfillFromMs,
                to_ms=body.backfillToMs,
            )
        synced = auto_sync.sync_once(registry) if body.syncNow else None
        return {
            "ok": True,
            "updated": updated,
            "queuedBackfill": queued,
            "synced": synced,
        }

    @router.delete("/cache/{symbol_id:path}")
    def cache_delete(
        symbol_id: str,
        timeframe: str | None = None,
        principal: Principal = Depends(market_principal),
    ) -> dict[str, Any]:
        _provider_obj, source, code = registry.resolve(symbol_id)
        require_data_source(principal, source)
        deleted = cache.delete_cache(source, code, timeframe)
        return {"deleted": deleted, "source": source, "symbol": code, "timeframe": timeframe}

    @router.get("/tick/{symbol_id:path}")
    def tick(
        symbol_id: str, principal: Principal = Depends(market_principal)
    ) -> dict[str, Any]:
        provider, source, code = registry.resolve(symbol_id)
        require_data_source(principal, source)
        if provider is None:
            raise HTTPException(
                404,
                {"code": "unknown_source", "message": "Unknown market data source."},
            )
        payload = _call(lambda: provider.get_tick(code))
        if source != MT5_SOURCE:
            payload = {**payload, "symbol": registry.format(source, payload["symbol"])}
        return {**payload, "requestedSymbol": symbol_id, "source": source}

    def _order_flow(symbol_id: str, principal: Principal):
        """Recorded exchange order flow; MT5 sources keep their /api/mt5 routes."""
        provider, source, code = registry.resolve(symbol_id)
        require_data_source(principal, source)
        if provider is None or not hasattr(provider, "stream_url"):
            raise HTTPException(
                501,
                {
                    "code": "capability_unsupported",
                    "message": "Order flow for this source is served by /api/mt5.",
                },
            )
        return provider, source, code

    @router.get("/footprint/{symbol_id:path}")
    def footprint(
        symbol_id: str,
        from_ms: int = Query(alias="from"),
        to_ms: int = Query(alias="to"),
        step: float = Query(gt=0),
        principal: Principal = Depends(market_principal),
    ) -> dict[str, Any]:
        from math import isfinite

        from BE.market_data.trade_tape import trade_recorder

        provider, source, code = _order_flow(symbol_id, principal)
        if not isfinite(step) or not 0 < to_ms - from_ms <= 3_600_000:
            raise HTTPException(400, "Footprint windows must be between 1 ms and 1 hour")
        payload = trade_recorder().footprint(source, code.upper(), from_ms, to_ms, step)
        return {"symbol": symbol_id, **payload}

    @router.get("/liquidity/{symbol_id:path}")
    def liquidity(
        symbol_id: str,
        from_ms: int = Query(alias="from"),
        to_ms: int = Query(alias="to"),
        timeframe: int = Query(60, ge=1, le=604800),
        step: float = Query(..., gt=0),
        anchor: int = 0,
        until: int | None = None,
        principal: Principal = Depends(market_principal),
    ) -> dict[str, Any]:
        from BE.liquidity_heatmap import liquidity_payload, liquidity_service

        _order_flow(symbol_id, principal)
        return liquidity_payload(
            liquidity_service(), symbol_id, from_ms, to_ms, timeframe, step, anchor, until
        )

    @router.get("/depth/{symbol_id:path}")
    def depth(
        symbol_id: str, principal: Principal = Depends(market_principal)
    ) -> dict[str, Any]:
        provider, _source, code = _order_flow(symbol_id, principal)
        return {**_call(lambda: provider.get_depth(code)), "symbol": symbol_id}

    def _pin_recorded_symbols() -> None:
        from BE.market_data.trade_tape import pinned_symbols, trade_recorder

        if any(registry.get(source) for source, _code in pinned_symbols()):
            trade_recorder().pin()

    router.add_event_handler("startup", _pin_recorded_symbols)

    @router.get("/health")
    def health(
        source: str = MT5_SOURCE, principal: Principal = Depends(market_principal)
    ) -> dict[str, Any]:
        require_data_source(principal, source)
        provider = _provider(registry, source)
        return {**_call(provider.health), "source": provider.id}

    return router
