"""PaperConnector wrapping BE.paper_broker with SQLite or in-memory storage."""

from __future__ import annotations

import hashlib
import threading
import time
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4

from fastapi import HTTPException

from BE.live_trading import TradeInput
from BE.paper_broker import execute_paper, mark_book, new_book, validate_quote
from zonetrading_sdk.capabilities import PAPER_CAPABILITIES, ExecutionCapabilities
from zonetrading_sdk.errors import (
    BrokerUnavailableError,
    CanonicalBrokerError,
    InvalidQuantityError,
    OrderNotFoundError,
    StopsTooCloseError,
)
from zonetrading_sdk.models import (
    AccountSnapshot,
    CanonicalOrder,
    CanonicalPosition,
    ExecutionReceipt,
    OrderModifyRequest,
    OrderRequest,
    SymbolSpec,
)

QuoteProvider = Callable[[str], tuple[dict[str, float], dict[str, Any]]]


def _iso_to_ms(value: Any) -> int:
    if not value or not isinstance(value, str):
        return 0
    try:
        dt = datetime.fromisoformat(value)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp() * 1000)
    except ValueError:
        return 0


def _paper_request_id(client_order_id: str) -> str:
    raw = str(client_order_id or "").strip()
    if 8 <= len(raw) <= 80:
        return raw
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]
    return f"sdk-{digest}"


def _translate_paper_http_error(error: HTTPException) -> CanonicalBrokerError:
    status = int(error.status_code)
    detail = error.detail
    message = (
        detail.get("message", str(detail))
        if isinstance(detail, dict)
        else str(detail)
    )
    lower = message.lower()
    if status == 404:
        return OrderNotFoundError(message)
    if status == 503:
        return BrokerUnavailableError(message)
    if status == 409:
        return CanonicalBrokerError(
            message, code="IDEMPOTENCY_CONFLICT", status_code=409
        )
    if status == 422:
        if any(word in lower for word in ("lot", "quantity", "volume")):
            return InvalidQuantityError(message)
        if any(
            word in lower
            for word in ("stop loss", "take profit", "wrong side", "bracket")
        ):
            return StopsTooCloseError(message)
        return CanonicalBrokerError(message, code="INVALID_ORDER", status_code=422)
    return CanonicalBrokerError(message, code="PAPER_ERROR", status_code=status)


def _default_quote_provider(symbol: str) -> tuple[dict[str, float], dict[str, Any]]:
    from BE.agent_routes import _default_paper_quote_provider

    return _default_paper_quote_provider(symbol)


class PaperConnector:
    """BrokerConnector backed by ``BE.paper_broker``. Always reports ``PAPER``."""

    provider_id: str = "paper"

    def __init__(
        self,
        *,
        account_id: str = "default",
        owner_id: str | None = None,
        quote_provider: QuoteProvider | None = None,
        book: dict[str, Any] | None = None,
        in_memory: bool = False,
        label: str = "ZoneTrading Paper",
    ) -> None:
        self.account_id = account_id
        self.label = label
        self._owner_id = owner_id
        self._quote_provider: QuoteProvider = quote_provider or _default_quote_provider
        self._in_memory = in_memory or book is not None or owner_id is None
        self._book: dict[str, Any] | None = (
            book if book is not None else (new_book() if self._in_memory else None)
        )
        self._lock = threading.RLock()
        self._connected = True

    def capabilities(self) -> ExecutionCapabilities:
        return PAPER_CAPABILITIES

    def connect(self) -> None:
        self._connected = True

    def disconnect(self) -> None:
        self._connected = False

    def health(self) -> dict[str, Any]:
        return {
            "ok": self._connected,
            "status": "connected" if self._connected else "disconnected",
            "providerId": self.provider_id,
            "accountId": self.account_id,
            "tradeMode": "PAPER",
        }

    def _refresh_book(self, book: dict[str, Any]) -> None:
        symbols = {
            item["symbolName"] for item in book.get("positions", []) + book.get("orders", [])
        }
        quotes: dict[str, dict[str, float]] = {}
        for symbol in symbols:
            try:
                quote, _ = self._quote_provider(symbol)
                quotes[symbol] = validate_quote(quote)
            except Exception:
                continue
        if quotes:
            mark_book(book, quotes)

    def _with_book(
        self, fn: Callable[[dict[str, Any]], Any], *, write: bool = False
    ) -> Any:
        if not self._connected:
            raise BrokerUnavailableError("PaperConnector is disconnected.")
        with self._lock:
            if self._in_memory:
                if self._book is None:
                    self._book = new_book()
                return fn(self._book)
            from BE.trading_sessions import read_book, trading_connection, write_book

            assert self._owner_id is not None
            with trading_connection() as db:
                if write:
                    db.execute("BEGIN IMMEDIATE")
                book = read_book(db, self._owner_id)
                result = fn(book)
                if write:
                    write_book(db, self._owner_id, book)
                return result

    def get_reference_price(self, symbol: str) -> float | None:
        try:
            quote, _ = self._quote_provider(symbol)
            valid = validate_quote(quote)
            return (float(valid["bid"]) + float(valid["ask"])) / 2.0
        except Exception:
            return None

    def get_account_snapshot(self) -> AccountSnapshot:
        def _read(book: dict[str, Any]) -> AccountSnapshot:
            self._refresh_book(book)
            balance = float(book.get("balance", 100000.0))
            floating = sum(
                float(pos.get("unrealizedPnl", 0.0) or 0.0)
                for pos in book.get("positions", [])
            )
            equity = balance + floating
            return AccountSnapshot(
                provider_id=self.provider_id,
                account_id=self.account_id,
                trade_mode="PAPER",
                currency="USD",
                balance=balance,
                equity=equity,
                margin=0.0,
                free_margin=equity,
                unrealized_pnl=floating,
                leverage=1,
                trading_allowed=self._connected,
                as_of_ms=int(time.time() * 1000),
            )

        return self._with_book(_read, write=False)

    def get_positions(self) -> list[CanonicalPosition]:
        def _read(book: dict[str, Any]) -> list[CanonicalPosition]:
            self._refresh_book(book)
            result: list[CanonicalPosition] = []
            for pos in book.get("positions", []):
                result.append(
                    CanonicalPosition(
                        position_id=str(pos["id"]),
                        symbol=str(pos["symbolName"]),
                        side="LONG" if pos["side"] == "LONG" else "SHORT",
                        quantity=float(pos["quantity"]),
                        entry_price=float(pos["entryPrice"]),
                        current_price=float(pos.get("currentPrice", pos["entryPrice"])),
                        stop_loss=(
                            float(pos["stopLoss"])
                            if pos.get("stopLoss") is not None
                            else None
                        ),
                        take_profit=(
                            float(pos["takeProfit"])
                            if pos.get("takeProfit") is not None
                            else None
                        ),
                        unrealized_pnl=float(pos.get("unrealizedPnl", 0.0) or 0.0),
                        commission=0.0,
                        swap=float(pos.get("swap", 0.0) or 0.0),
                        opened_at_ms=_iso_to_ms(pos.get("openedAt")),
                    )
                )
            return result

        return self._with_book(_read, write=False)

    def get_open_orders(self) -> list[CanonicalOrder]:
        def _read(book: dict[str, Any]) -> list[CanonicalOrder]:
            self._refresh_book(book)
            result: list[CanonicalOrder] = []
            for order in book.get("orders", []):
                result.append(
                    CanonicalOrder(
                        order_id=str(order["id"]),
                        client_order_id=None,
                        symbol=str(order["symbolName"]),
                        side="BUY" if order["side"] == "BUY" else "SELL",
                        order_type=order.get("type", "LIMIT"),
                        quantity=float(order["quantity"]),
                        filled_quantity=float(order.get("filledQuantity", 0.0) or 0.0),
                        price=(
                            float(order["price"])
                            if order.get("price") is not None
                            else None
                        ),
                        stop_loss=(
                            float(order["stopLoss"])
                            if order.get("stopLoss") is not None
                            else None
                        ),
                        take_profit=(
                            float(order["takeProfit"])
                            if order.get("takeProfit") is not None
                            else None
                        ),
                        status=order.get("status", "PENDING"),
                        created_at_ms=_iso_to_ms(order.get("createdAt")),
                        updated_at_ms=_iso_to_ms(order.get("updatedAt")),
                    )
                )
            return result

        return self._with_book(_read, write=False)

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        try:
            _quote, instrument = self._quote_provider(symbol)
        except HTTPException as error:
            raise _translate_paper_http_error(error) from error
        except CanonicalBrokerError:
            raise
        except Exception as error:
            raise BrokerUnavailableError(
                f"Failed to fetch symbol spec for '{symbol}': {error}"
            ) from error
        return SymbolSpec(
            symbol=symbol,
            min_qty=float(instrument.get("minLot", 0.01)),
            qty_step=float(instrument.get("lotStep", 0.01)),
            max_qty=float(instrument.get("maxLot", 1000.0)),
            tick_size=float(instrument.get("tickSize", 0.01)),
            contract_size=float(instrument.get("valuePerPrice", 1.0)),
            stops_level=float(instrument.get("stopsLevel", 0.0)),
            quote_currency=str(instrument.get("quoteCurrency", "USD")),
            price_band_low=(
                float(instrument["priceBandLow"])
                if instrument.get("priceBandLow") is not None
                else None
            ),
            price_band_high=(
                float(instrument["priceBandHigh"])
                if instrument.get("priceBandHigh") is not None
                else None
            ),
        )

    def place_order(self, req: OrderRequest) -> ExecutionReceipt:
        started = time.monotonic()
        paper_req_id = _paper_request_id(req.client_order_id)

        def _execute(book: dict[str, Any]) -> ExecutionReceipt:
            try:
                quote, instrument = self._quote_provider(req.symbol)
                self._refresh_book(book)
                trade_input = TradeInput(
                    requestId=paper_req_id,
                    login=1,
                    server="ZoneTrading Paper",
                    action="place",
                    symbol=req.symbol,
                    side=req.side,
                    kind=req.order_type,
                    quantity=req.quantity,
                    price=req.price,
                    stopLoss=req.stop_loss,
                    takeProfit=req.take_profit,
                )
                raw = execute_paper(book, trade_input, quote, instrument)
            except HTTPException as error:
                raise _translate_paper_http_error(error) from error

            latency_ms = int((time.monotonic() - started) * 1000)
            is_market = req.order_type == "MARKET"
            return ExecutionReceipt(
                client_order_id=req.client_order_id,
                broker_order_id=str(raw["order"]),
                status="FILLED" if is_market else "PENDING",
                filled_qty=float(raw["volume"]) if is_market else 0.0,
                avg_fill_price=float(raw["price"]) if is_market else float(req.price or 0.0),
                commission=0.0,
                retcode=int(raw.get("retcode", 10009)),
                message=str(raw.get("comment", "Paper execution")),
                latency_ms=latency_ms,
                raw=dict(raw),
            )

        return self._with_book(_execute, write=True)

    def modify_order(
        self, order_id: str, mod: OrderModifyRequest
    ) -> ExecutionReceipt:
        started = time.monotonic()
        req_id = f"sdk-mod-{uuid4().hex[:16]}"

        def _execute(book: dict[str, Any]) -> ExecutionReceipt:
            position = next(
                (item for item in book.get("positions", []) if str(item["id"]) == str(order_id)),
                None,
            )
            order = next(
                (item for item in book.get("orders", []) if str(item["id"]) == str(order_id)),
                None,
            )
            target = position or order
            if target is None:
                raise OrderNotFoundError(
                    f"Paper position or order '{order_id}' not found."
                )
            action = "modify-position" if position is not None else "modify-order"
            try:
                ticket_int = int(order_id)
            except (TypeError, ValueError) as error:
                raise OrderNotFoundError(f"Invalid paper ticket '{order_id}'.") from error

            kwargs: dict[str, Any] = {
                "requestId": req_id,
                "login": 1,
                "server": "ZoneTrading Paper",
                "action": action,
                "ticket": ticket_int,
            }
            if mod.has_field("price") and mod.price is not None:
                kwargs["price"] = mod.price
            if mod.has_field("stop_loss"):
                kwargs["stopLoss"] = mod.stop_loss
            if mod.has_field("take_profit"):
                kwargs["takeProfit"] = mod.take_profit

            try:
                quote, instrument = self._quote_provider(target["symbolName"])
                trade_input = TradeInput(**kwargs)
                raw = execute_paper(book, trade_input, quote, instrument)
            except HTTPException as error:
                raise _translate_paper_http_error(error) from error

            latency_ms = int((time.monotonic() - started) * 1000)
            return ExecutionReceipt(
                client_order_id=req_id,
                broker_order_id=str(raw["order"]),
                status="OPEN" if position is not None else "PENDING",
                filled_qty=0.0,
                avg_fill_price=float(raw.get("price", 0.0)),
                commission=0.0,
                retcode=int(raw.get("retcode", 10009)),
                message=str(raw.get("comment", "Paper modify")),
                latency_ms=latency_ms,
                raw=dict(raw),
            )

        return self._with_book(_execute, write=True)

    def cancel_order(self, order_id: str) -> ExecutionReceipt:
        started = time.monotonic()
        req_id = f"sdk-can-{uuid4().hex[:16]}"

        def _execute(book: dict[str, Any]) -> ExecutionReceipt:
            order = next(
                (item for item in book.get("orders", []) if str(item["id"]) == str(order_id)),
                None,
            )
            if order is None:
                raise OrderNotFoundError(f"Paper pending order '{order_id}' not found.")
            try:
                ticket_int = int(order_id)
            except (TypeError, ValueError) as error:
                raise OrderNotFoundError(f"Invalid paper ticket '{order_id}'.") from error

            try:
                quote, instrument = self._quote_provider(order["symbolName"])
                trade_input = TradeInput(
                    requestId=req_id,
                    login=1,
                    server="ZoneTrading Paper",
                    action="cancel",
                    ticket=ticket_int,
                )
                raw = execute_paper(book, trade_input, quote, instrument)
            except HTTPException as error:
                raise _translate_paper_http_error(error) from error

            latency_ms = int((time.monotonic() - started) * 1000)
            return ExecutionReceipt(
                client_order_id=req_id,
                broker_order_id=str(raw["order"]),
                status="CANCELLED",
                filled_qty=0.0,
                avg_fill_price=0.0,
                commission=0.0,
                retcode=int(raw.get("retcode", 10009)),
                message=str(raw.get("comment", "Paper cancel")),
                latency_ms=latency_ms,
                raw=dict(raw),
            )

        return self._with_book(_execute, write=True)

    def close_position(
        self, position_id: str, quantity: float | None = None
    ) -> ExecutionReceipt:
        started = time.monotonic()
        req_id = f"sdk-cls-{uuid4().hex[:16]}"

        def _execute(book: dict[str, Any]) -> ExecutionReceipt:
            position = next(
                (
                    item
                    for item in book.get("positions", [])
                    if str(item["id"]) == str(position_id)
                ),
                None,
            )
            if position is None:
                raise OrderNotFoundError(f"Paper position '{position_id}' not found.")
            try:
                ticket_int = int(position_id)
            except (TypeError, ValueError) as error:
                raise OrderNotFoundError(
                    f"Invalid paper position '{position_id}'."
                ) from error

            original_qty = float(position["quantity"])
            try:
                quote, instrument = self._quote_provider(position["symbolName"])
                trade_input = TradeInput(
                    requestId=req_id,
                    login=1,
                    server="ZoneTrading Paper",
                    action="close",
                    ticket=ticket_int,
                    quantity=quantity,
                )
                raw = execute_paper(book, trade_input, quote, instrument)
            except HTTPException as error:
                raise _translate_paper_http_error(error) from error

            closed_qty = float(raw.get("volume", quantity or original_qty))
            is_partial = closed_qty < original_qty - 1e-8
            latency_ms = int((time.monotonic() - started) * 1000)
            return ExecutionReceipt(
                client_order_id=req_id,
                broker_order_id=str(raw["order"]),
                status="PARTIAL" if is_partial else "FILLED",
                filled_qty=closed_qty,
                avg_fill_price=float(raw.get("price", 0.0)),
                commission=0.0,
                retcode=int(raw.get("retcode", 10009)),
                message=str(raw.get("comment", "Paper close")),
                latency_ms=latency_ms,
                raw=dict(raw),
            )

        return self._with_book(_execute, write=True)

    def reconcile_order(
        self, client_order_id: str, symbol: str | None = None
    ) -> ExecutionReceipt | None:
        paper_req_id = _paper_request_id(client_order_id)

        def _read(book: dict[str, Any]) -> ExecutionReceipt | None:
            entry = book.get("receipts", {}).get(paper_req_id)
            if not entry or not isinstance(entry.get("result"), dict):
                return None
            raw = entry["result"]
            return ExecutionReceipt(
                client_order_id=client_order_id,
                broker_order_id=str(raw.get("order", "")),
                status="FILLED",
                filled_qty=float(raw.get("volume", 0.0)),
                avg_fill_price=float(raw.get("price", 0.0)),
                commission=0.0,
                retcode=int(raw.get("retcode", 10009)),
                message="Reconciled from paper receipts",
                latency_ms=0,
                raw=dict(raw),
            )

        return self._with_book(_read, write=False)
