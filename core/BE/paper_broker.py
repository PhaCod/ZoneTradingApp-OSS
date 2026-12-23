"""Persistent paper execution. This module never imports or sends broker orders."""

from copy import deepcopy
from datetime import datetime, timezone
from math import isfinite

from fastapi import HTTPException


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def new_book():
    return {
        "version": 1,
        "balance": 100000.0,
        "nextTicket": 1,
        "positions": [],
        "orders": [],
        "history": [],
        "receipts": {},
    }


def validate_quote(value):
    if not value or any(
        not isinstance(value.get(key), (int, float))
        or not isfinite(value[key])
        or value[key] <= 0
        for key in ("bid", "ask")
    ):
        raise HTTPException(
            503, "A current market quote is required for paper execution."
        )
    if value["ask"] < value["bid"]:
        raise HTTPException(503, "Market spread is invalid.")
    return value


def validate_volume(quantity, instrument, available=None):
    minimum = float(instrument.get("minLot", 0.01))
    step = float(instrument.get("lotStep", 0.01))
    maximum = float(instrument.get("maxLot", 1000))
    if not quantity or quantity < minimum - 1e-8 or quantity > maximum + 1e-8:
        raise HTTPException(422, "Quantity is outside the instrument lot limits.")
    if abs(quantity / step - round(quantity / step)) > 1e-6:
        raise HTTPException(422, "Quantity must match the instrument lot step.")
    if available is not None:
        if quantity > available + 1e-8:
            raise HTTPException(422, "Quantity exceeds the remaining position.")
        remaining = round(available - quantity, 8)
        if 1e-8 < remaining < minimum - 1e-8:
            raise HTTPException(
                422,
                "Partial close would leave a remainder below the instrument minimum lot.",
            )


def validate_price(price, instrument):
    if price is None:
        return
    if not isinstance(price, (int, float)) or not isfinite(price) or price <= 0:
        raise HTTPException(422, "Price must be a positive finite number.")
    step = float(instrument.get("tickSize") or 0)
    if step > 0 and abs(price / step - round(price / step)) > 1e-5:
        raise HTTPException(422, f"Price must follow the instrument tick size ({step}).")


def _apply_slippage(price, side, instrument):
    slippage = float(instrument.get("slippage") or 0.0)
    if slippage <= 0:
        return price
    # Adverse slippage: BUY / cover SHORT pays higher; SELL / close LONG receives lower.
    return round(price + slippage if side in {"BUY", "SHORT_CLOSE"} else price - slippage, 8)


def _contract_multiplier(instrument):
    if instrument.get("contractMultiplier") is not None:
        return float(instrument["contractMultiplier"])
    if instrument.get("contract_multiplier") is not None:
        return float(instrument["contract_multiplier"])
    return float(instrument.get("valuePerPrice", 1))


def _compute_margin(price, quantity, instrument):
    initial_margin = float(
        instrument.get("initialMargin") or instrument.get("initial_margin") or 0.0
    )
    if initial_margin > 0:
        return round(initial_margin * quantity, 8)
    value_per_price = _contract_multiplier(instrument)
    margin_rate = float(instrument.get("marginRate") or 0.0)
    if margin_rate > 0:
        return round(price * quantity * value_per_price * margin_rate, 8)
    leverage = float(instrument.get("leverage") or 0.0)
    if leverage > 0:
        return round((price * quantity * value_per_price) / leverage, 8)
    return 0


def _free_margin(book):
    unrealized = sum(float(p.get("unrealizedPnl") or 0.0) for p in book.get("positions", []))
    used_margin = sum(float(p.get("margin") or 0.0) for p in book.get("positions", []))
    return float(book.get("balance", 0.0)) + unrealized - used_margin


def _compute_commission(quantity, instrument):
    per_lot = float(instrument.get("commissionPerLot") or 0.0)
    if per_lot <= 0:
        return 0
    return round(per_lot * quantity, 8)


def validate_brackets(side, entry, stop, target, instrument=None):
    if instrument is not None:
        if stop:
            validate_price(stop, instrument)
        if target:
            validate_price(target, instrument)
    sign = 1 if side in {"BUY", "LONG"} else -1
    if stop and (stop - entry) * sign >= 0:
        raise HTTPException(422, "Stop loss must be on the loss side of entry.")
    if target and (target - entry) * sign <= 0:
        raise HTTPException(422, "Take profit must be on the profit side of entry.")


def validate_pending(side, kind, entry, quote, instrument=None):
    if instrument is not None:
        validate_price(entry, instrument)
    reference = quote["ask"] if side == "BUY" else quote["bid"]
    distance = (entry - reference) * (1 if side == "BUY" else -1)
    if (kind == "LIMIT" and distance >= 0) or (kind == "STOP" and distance <= 0):
        raise HTTPException(422, "Pending entry is on the wrong side of the market.")


def validate_be_trigger(side, entry, trigger, instrument=None):
    if trigger and instrument is not None:
        validate_price(trigger, instrument)
    if trigger and (trigger - entry) * (1 if side in {"BUY", "LONG"} else -1) <= 0:
        raise HTTPException(
            422, "Break-even trigger must be beyond entry in the profitable direction."
        )


def validate_partial_targets(targets, side, entry, quantity, instrument, final_tp=None):
    minimum = float(instrument.get("minLot", 0.01))
    sign = 1 if side in {"BUY", "LONG"} else -1
    result = []
    ids = set()
    remaining = float(quantity)
    for item in targets or []:
        level = item.model_dump() if hasattr(item, "model_dump") else dict(item)
        if level["id"] in ids:
            raise HTTPException(422, "Partial target IDs must be unique.")
        ids.add(level["id"])
        validate_volume(level["quantity"], instrument)
        validate_price(level["price"], instrument)
        validate_brackets(side, entry, None, level["price"])
        if final_tp and (level["price"] - final_tp) * sign >= 0:
            raise HTTPException(422, "Partial TP must be before the final take profit.")
        remaining = round(remaining - float(level["quantity"]), 8)
        if remaining < -1e-8 or (1e-8 < remaining < minimum - 1e-8):
            raise HTTPException(
                422,
                "Partial targets exceed position quantity or leave less than minimum lot.",
            )
        result.append({**level, "status": "active"})
    return result


def next_ticket(book):
    ticket = str(book["nextTicket"])
    book["nextTicket"] += 1
    return ticket


def position_from_order(order, price, instrument):
    fill_price = _apply_slippage(price, order["side"], instrument)
    multiplier = _contract_multiplier(instrument)
    return {
        "id": order["id"],
        "accountId": "1",
        "symbolName": order["symbolName"],
        "side": "LONG" if order["side"] == "BUY" else "SHORT",
        "quantity": order["quantity"],
        "entryPrice": fill_price,
        "currentPrice": fill_price,
        "stopLoss": order.get("stopLoss"),
        "takeProfit": order.get("takeProfit"),
        "partialTakeProfits": deepcopy(order.get("partialTakeProfits", [])),
        "breakEvenTrigger": order.get("breakEvenTrigger"),
        "contractSize": multiplier,
        "contractMultiplier": multiplier,
        "notionalExposure": round(fill_price * order["quantity"] * multiplier, 8),
        "instrument": instrument,
        "unrealizedPnl": 0,
        "margin": _compute_margin(fill_price, order["quantity"], instrument),
        "openedAt": now_iso(),
        "swap": 0,
        "comment": order.get("comment"),
    }


def paper_comment(group):
    """Grid/cluster tags use the same "g:<group>" comment marker as live MT5."""
    return f"Paper trade g:{group}" if group else "Paper trade"


def close_position(book, position, quantity, price):
    instrument = position["instrument"]
    sign = 1 if position["side"] == "LONG" else -1
    exit_price = _apply_slippage(
        price, "LONG_CLOSE" if sign == 1 else "SHORT_CLOSE", instrument
    )
    pnl = (
        (exit_price - position["entryPrice"])
        * sign
        * quantity
        * _contract_multiplier(instrument)
    )
    commission = _compute_commission(quantity, instrument)
    book["balance"] += pnl - commission
    book["history"].insert(
        0,
        {
            "id": next_ticket(book),
            "symbolName": position["symbolName"],
            "side": position["side"],
            "quantity": quantity,
            "entryPrice": position["entryPrice"],
            "exitPrice": exit_price,
            "realizedPnl": pnl,
            "commission": commission,
            "swap": 0,
            "openedAt": position["openedAt"],
            "closedAt": now_iso(),
            "isPartialClose": quantity < position["quantity"] - 1e-8,
        },
    )
    position["quantity"] = round(position["quantity"] - quantity, 8)
    if position["quantity"] <= 1e-8:
        book["positions"].remove(position)
    else:
        position["margin"] = _compute_margin(
            position["entryPrice"], position["quantity"], instrument
        )
        minimum = float(instrument.get("minLot", 0.01))
        remaining = position["quantity"]
        for target in sorted(
            position.get("partialTakeProfits", []),
            key=lambda item: item["price"] * sign,
        ):
            if target["status"] == "active":
                lots = round(min(float(target["quantity"]), remaining), 8)
                if lots < minimum - 1e-8:
                    target["quantity"] = 0
                    target["status"] = "cancelled"
                    continue
                if 1e-8 < remaining - lots < minimum - 1e-8:
                    lots = remaining
                target["quantity"] = lots
                remaining = round(remaining - lots, 8)
    book["history"] = book["history"][:10000]


def mark_book(book, quotes):
    for order in list(book["orders"]):
        quote = quotes.get(order["symbolName"])
        if not quote:
            continue
        entry = quote["ask"] if order["side"] == "BUY" else quote["bid"]
        sign = 1 if order["side"] == "BUY" else -1
        reached = (entry - order["price"]) * sign
        if (order["type"] == "LIMIT" and reached <= 0) or (
            order["type"] == "STOP" and reached >= 0
        ):
            book["orders"].remove(order)
            book["positions"].append(
                position_from_order(order, entry, order["instrument"])
            )
    for position in list(book["positions"]):
        quote = quotes.get(position["symbolName"])
        if not quote:
            continue
        sign = 1 if position["side"] == "LONG" else -1
        price = quote["bid"] if sign == 1 else quote["ask"]
        position["currentPrice"] = price
        trigger = position.get("breakEvenTrigger")
        if trigger and (price - trigger) * sign >= 0:
            current = position.get("stopLoss")
            position["stopLoss"] = (
                max(current or 0, position["entryPrice"])
                if sign == 1
                else min(current or float("inf"), position["entryPrice"])
            )
            position["breakEvenTrigger"] = None
            position["breakEvenTriggerStatus"] = "done"
        stop, target = position.get("stopLoss"), position.get("takeProfit")
        if (stop and (price - stop) * sign <= 0) or (
            target and (price - target) * sign >= 0
        ):
            close_position(book, position, position["quantity"], price)
            continue
        for target in sorted(
            position.get("partialTakeProfits", []),
            key=lambda item: item["price"] * sign,
        ):
            if target["status"] == "active" and (price - target["price"]) * sign >= 0:
                target["status"] = "done"
                close_position(
                    book, position, min(position["quantity"], target["quantity"]), price
                )
                if position not in book["positions"]:
                    break
        if position in book["positions"]:
            mult = _contract_multiplier(position["instrument"])
            position["unrealizedPnl"] = (
                (price - position["entryPrice"])
                * sign
                * position["quantity"]
                * mult
            )
            position["notionalExposure"] = round(price * position["quantity"] * mult, 8)


def execute_paper(book, body, quote, instrument):
    previous = book["receipts"].get(body.requestId)
    fingerprint = body.model_dump_json()
    if previous:
        if previous["fingerprint"] != fingerprint:
            raise HTTPException(
                409, "This request ID was already used for another order."
            )
        return previous["result"]
    if body.server != "ZoneTrading Paper" or body.login != 1:
        raise HTTPException(409, "Trading account changed. Review the order again.")
    quote = validate_quote(quote)
    price, quantity, ticket = 0, body.quantity or 0, str(body.ticket or "")
    if body.action == "place":
        if not body.symbol or not body.side:
            raise HTTPException(422, "Choose an instrument and order side.")
        validate_volume(quantity, instrument)
        price = quote["ask"] if body.side == "BUY" else quote["bid"]
        entry = price if body.kind == "MARKET" else body.price
        if not entry:
            raise HTTPException(422, "Pending orders require an entry price.")
        if body.kind != "MARKET":
            validate_pending(body.side, body.kind, entry, quote, instrument)
        validate_brackets(body.side, entry, body.stopLoss, body.takeProfit, instrument)
        validate_be_trigger(body.side, entry, body.breakEvenTrigger, instrument)
        targets = validate_partial_targets(
            body.targets, body.side, entry, quantity, instrument, body.takeProfit
        )
        ticket = next_ticket(book)
        order = {
            "id": ticket,
            "accountId": "1",
            "symbolName": body.symbol,
            "side": body.side,
            "type": body.kind,
            "quantity": quantity,
            "price": entry,
            "stopPrice": entry if body.kind == "STOP" else None,
            "stopLoss": body.stopLoss,
            "takeProfit": body.takeProfit,
            "partialTakeProfits": targets,
            "breakEvenTrigger": body.breakEvenTrigger,
            "status": "PENDING",
            "filledQuantity": 0,
            "avgFillPrice": None,
            "comment": paper_comment(getattr(body, "group", None)),
            "createdAt": now_iso(),
            "updatedAt": now_iso(),
            "instrument": instrument,
        }
        if body.kind == "MARKET":
            required_margin = _compute_margin(price, quantity, instrument)
            enforce_margin = bool(
                instrument.get("initialMargin")
                or instrument.get("initial_margin")
                or instrument.get("enforceMarginCheck")
            )
            if enforce_margin and required_margin > _free_margin(book) + 1e-8:
                raise HTTPException(
                    422,
                    f"Insufficient free margin for paper order (required={required_margin}).",
                )
            book["positions"].append(position_from_order(order, price, instrument))
        else:
            book["orders"].append(order)
    else:
        position = next(
            (item for item in book["positions"] if item["id"] == ticket), None
        )
        order = next((item for item in book["orders"] if item["id"] == ticket), None)
        item = order if body.action in {"cancel", "modify-order"} else position or order
        if not item:
            raise HTTPException(404, "Paper position or order no longer exists.")
        instrument = item["instrument"]
        if body.action == "close":
            if not position:
                raise HTTPException(422, "Only open positions can be closed.")
            quantity = body.quantity or position["quantity"]
            validate_volume(quantity, instrument, position["quantity"])
            price = quote["bid"] if position["side"] == "LONG" else quote["ask"]
            close_position(book, position, quantity, price)
        elif body.action == "cancel":
            book["orders"].remove(item)
        elif body.action in {"modify-order", "modify-position"}:
            if (body.action == "modify-position" and not position) or (
                body.action == "modify-order" and not order
            ):
                raise HTTPException(
                    422, "Choose the matching position or pending order."
                )
            stop = (
                body.stopLoss
                if "stopLoss" in body.model_fields_set
                else item.get("stopLoss")
            )
            target = (
                body.takeProfit
                if "takeProfit" in body.model_fields_set
                else item.get("takeProfit")
            )
            entry = body.price or item.get("entryPrice", item.get("price"))
            if order:
                validate_pending(item["side"], item["type"], entry, quote, instrument)
            reference = (
                entry
                if order
                else quote["bid"] if item["side"] == "LONG" else quote["ask"]
            )
            validate_brackets(item["side"], reference, stop, target, instrument)
            item.update({"stopLoss": stop or None, "takeProfit": target or None})
            if order and body.price:
                item["price"] = body.price
                item["stopPrice"] = body.price if item["type"] == "STOP" else None
            if body.targets is not None:
                item["partialTakeProfits"] = validate_partial_targets(
                    body.targets, item["side"], entry, item["quantity"], instrument, target
                )
        elif body.action == "set-targets":
            item["partialTakeProfits"] = validate_partial_targets(
                body.targets,
                item["side"],
                item.get("entryPrice", item.get("price")),
                item["quantity"],
                instrument,
                item.get("takeProfit"),
            )
        elif body.action == "set-be-trigger":
            validate_be_trigger(
                item["side"],
                item.get("entryPrice", item.get("price")),
                body.breakEvenTrigger,
                instrument,
            )
            item["breakEvenTrigger"] = body.breakEvenTrigger
            item["breakEvenTriggerStatus"] = (
                "active" if body.breakEvenTrigger else "disabled"
            )
    result = {
        "order": ticket,
        "deal": ticket,
        "volume": quantity,
        "price": price,
        "retcode": 10009,
        "comment": "Paper execution",
        "mode": "paper",
    }
    book["receipts"][body.requestId] = {"fingerprint": fingerprint, "result": result}
    while len(book["receipts"]) > 1000:
        del book["receipts"][next(iter(book["receipts"]))]
    return result
