"""Read-only worker history with the existing Core closed-trade envelope."""

from datetime import datetime, timedelta, timezone


def read_instance_history(mt5, limit: int = 100):
    if not 1 <= limit <= 1000:
        raise ValueError("History limit must be between 1 and 1000")
    end = datetime.now(timezone.utc)
    rows = mt5.history_deals_get(end - timedelta(days=365), end)
    if rows is None:
        raise RuntimeError("MT5 history unavailable")
    closed = [
        row
        for row in rows
        if row.entry
        in (mt5.DEAL_ENTRY_OUT, mt5.DEAL_ENTRY_OUT_BY, mt5.DEAL_ENTRY_INOUT)
    ]
    closed.sort(key=lambda row: row.time, reverse=True)
    # Aggregate opening deals per position_id so scaled-in entries use VWAP
    # and opening commissions are allocated proportionally on partial closes.
    openings: dict[object, dict[str, float]] = {}
    for row in sorted(rows, key=lambda row: row.time):
        if row.entry == getattr(mt5, "DEAL_ENTRY_IN", 0):
            position = getattr(row, "position_id", None)
            if not position:
                continue
            vol = float(getattr(row, "volume", 0.0) or 0.0)
            price = float(getattr(row, "price", 0.0) or 0.0)
            comm = float(getattr(row, "commission", 0.0) or 0.0)
            acc = openings.get(position)
            if acc is None:
                openings[position] = {
                    "first_time": float(row.time),
                    "first_price": price,
                    "volume": vol,
                    "notional": price * vol,
                    "commission": comm,
                }
            else:
                acc["volume"] += vol
                acc["notional"] += price * vol
                acc["commission"] += comm

    def timestamp(seconds):
        return (
            datetime.fromtimestamp(seconds, timezone.utc)
            .isoformat()
            .replace("+00:00", "Z")
        )

    def serialize(row):
        position = getattr(row, "position_id", None)
        acc = openings.get(position) if position else None
        close_vol = float(row.volume)
        if acc is not None:
            entry_price = (
                acc["notional"] / acc["volume"]
                if acc["volume"] > 0
                else acc["first_price"]
            )
            opened_at = timestamp(acc["first_time"])
            open_comm = (
                acc["commission"] * (close_vol / acc["volume"])
                if acc["volume"] > 0
                else 0.0
            )
        else:
            entry_price = float(row.price)
            opened_at = timestamp(row.time)
            open_comm = 0.0
        commission = round(float(getattr(row, "commission", 0.0) or 0.0) + open_comm, 8)
        swap = float(getattr(row, "swap", 0.0) or 0.0)
        fee = float(getattr(row, "fee", 0.0) or 0.0)
        realized_pnl = float(row.profit)
        net_pnl = round(realized_pnl + swap + commission + fee, 8)
        return {
            "id": str(row.ticket),
            "symbolName": str(row.symbol),
            "side": "LONG" if row.type == mt5.DEAL_TYPE_SELL else "SHORT",
            "quantity": close_vol,
            "entryPrice": round(entry_price, 8),
            "exitPrice": float(row.price),
            "commission": commission,
            "swap": swap,
            "fee": fee,
            "realizedPnl": realized_pnl,
            "netPnl": net_pnl,
            "openedAt": opened_at,
            "closedAt": timestamp(row.time),
        }

    return [serialize(row) for row in closed[:limit]]
