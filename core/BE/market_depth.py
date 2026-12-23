"""Read broker depth without fabricating order-book volumes."""

from math import isfinite
from fastapi import APIRouter, Depends
from BE.managed_market import market_read

router = APIRouter(prefix="/mt5", tags=["market"])


def serialize_depth(items):
    levels = []
    for item in items or ():
        price = float(item.price)
        volume = float(getattr(item, "volume_dbl", item.volume))
        if item.type not in {1, 2} or not isfinite(price) or not isfinite(volume):
            continue
        if price <= 0 or volume <= 0:
            continue
        levels.append(
            {
                "price": price,
                "volume": volume,
                "side": "ask" if item.type == 1 else "bid",
            }
        )
    return sorted(levels, key=lambda level: -level["price"])


@market_read
def read_depth(symbol: str):
    from BE.app import mt5, _mt5_lock, ensure_connection, resolve_symbol

    with _mt5_lock.background():
        ensure_connection()
        actual = resolve_symbol(symbol)
        subscribed = mt5.market_book_add(actual)
        if not subscribed:
            return {"symbol": actual, "levels": [], "available": False}
        try:
            levels = serialize_depth(mt5.market_book_get(actual))
            return {"symbol": actual, "levels": levels, "available": bool(levels)}
        finally:
            mt5.market_book_release(actual)


def depth_reader():
    return read_depth


@router.get("/depth/{symbol:path}")
def market_depth(symbol: str, reader=Depends(depth_reader)):
    return reader(symbol)
