"""Mt5Connector wrapping BE.live_trading.LiveTrading and BE.mt5_instances.

All MetaTrader5 / BE.mt5_instances imports are strictly lazy so that
``zonetrading_sdk`` imports cleanly even when the ``MetaTrader5`` package is
absent.
"""

from __future__ import annotations

import hashlib
import re
import time
from typing import Any
from uuid import uuid4

from fastapi import HTTPException

from zonetrading_sdk.capabilities import MT5_CAPABILITIES, ExecutionCapabilities
from zonetrading_sdk.errors import (
    AuthExpiredError,
    BrokerUnavailableError,
    CanonicalBrokerError,
    InvalidQuantityError,
    OrderNotFoundError,
    OrderUnknownError,
    StopsTooCloseError,
    TradeModeMismatchError,
    normalize_mt5_retcode,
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

_MT5_TRADE_MODES: dict[int, str] = {0: "DEMO", 1: "CONTEST", 2: "REAL"}
_RETCODE_RE = re.compile(r"\((\d{5})\)")


def _mt5_request_id(client_order_id: str) -> str:
    raw = str(client_order_id or "").strip()
    if 8 <= len(raw) <= 80:
        return raw
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]
    return f"sdk-{digest}"


def _translate_mt5_http_error(error: HTTPException) -> CanonicalBrokerError:
    status = int(error.status_code)
    detail = error.detail
    message = (
        detail.get("message", str(detail))
        if isinstance(detail, dict)
        else str(detail)
    )
    match = _RETCODE_RE.search(message)
    if match:
        return normalize_mt5_retcode(int(match.group(1)), message)

    lower = message.lower()
    if status == 502 or "result unknown" in lower:
        return OrderUnknownError(message)
    if status == 404:
        return OrderNotFoundError(message)
    if status == 403 or "algo trading" in lower or "disabled" in lower:
        return AuthExpiredError(message)
    if status == 503:
        return BrokerUnavailableError(message)
    if status == 409:
        if "trade mode" in lower:
            return TradeModeMismatchError(message)
        if "request id" in lower:
            return CanonicalBrokerError(
                message, code="IDEMPOTENCY_CONFLICT", status_code=409
            )
        return CanonicalBrokerError(message, code="MT5_CONFLICT", status_code=409)
    if any(word in lower for word in ("volume", "lot")):
        return InvalidQuantityError(message)
    if any(word in lower for word in ("stop distance", "wrong side", "sl ", "tp ")):
        return StopsTooCloseError(message)
    return CanonicalBrokerError(message, code="MT5_ERROR", status_code=status)


def _map_trade_mode(raw: Any) -> str:
    if isinstance(raw, int) and not isinstance(raw, bool):
        return _MT5_TRADE_MODES.get(raw, "DEMO")
    if isinstance(raw, str):
        upper = raw.strip().upper()
        if upper in ("DEMO", "CONTEST", "REAL"):
            return upper
    return "DEMO"


class Mt5Connector:
    """BrokerConnector wrapping ``BE.live_trading.LiveTrading``."""

    provider_id: str = "mt5"

    def __init__(
        self,
        *,
        live_trading: Any | None = None,
        instance_id: str | None = None,
        account_id: str | None = None,
        label: str | None = None,
    ) -> None:
        self._live_trading = live_trading
        self._instance_id = instance_id
        self.account_id = account_id or instance_id or "default"
        self.label = label or (
            f"MT5 · {instance_id}" if instance_id else "MT5 Default"
        )
        self._connected = True

    def _trader(self) -> Any:
        if self._live_trading is not None:
            return self._live_trading
        if self._instance_id is not None:
            from BE import mt5_instances

            try:
                self._live_trading = mt5_instances.trader(self._instance_id)
                return self._live_trading
            except HTTPException as error:
                raise _translate_mt5_http_error(error) from error
        raise BrokerUnavailableError(
            "Mt5Connector requires a LiveTrading instance or instance_id."
        )

    def capabilities(self) -> ExecutionCapabilities:
        return MT5_CAPABILITIES

    def connect(self) -> None:
        trader = self._trader()
        try:
            trader.ensure()
        except HTTPException as error:
            raise _translate_mt5_http_error(error) from error
        except Exception as error:
            raise BrokerUnavailableError(f"MT5 connect failed: {error}") from error
        self._connected = True

    def disconnect(self) -> None:
        self._connected = False

    def health(self) -> dict[str, Any]:
        if not self._connected:
            return {
                "ok": False,
                "status": "disconnected",
                "providerId": self.provider_id,
                "accountId": self.account_id,
            }
        try:
            snap = self.get_account_snapshot()
            return {
                "ok": True,
                "status": "connected",
                "providerId": self.provider_id,
                "accountId": self.account_id,
                "tradeMode": snap.trade_mode,
                "tradingAllowed": snap.trading_allowed,
            }
        except CanonicalBrokerError as error:
            return {
                "ok": False,
                "status": "unavailable",
                "providerId": self.provider_id,
                "accountId": self.account_id,
                "reason": error.code,
            }

    def get_reference_price(self, symbol: str) -> float | None:
        try:
            trader = self._trader()
            resolved = trader.resolve(symbol)
            tick = trader.mt5.symbol_info_tick(resolved)
            if tick is None:
                return None
            bid = float(getattr(tick, "bid", 0.0) or 0.0)
            ask = float(getattr(tick, "ask", 0.0) or 0.0)
            if bid > 0 and ask >= bid:
                return (bid + ask) / 2.0
            return None
        except Exception:
            return None

    def get_account_snapshot(self) -> AccountSnapshot:
        from BE.live_trading import trading_block_reason

        trader = self._trader()
        try:
            trader.ensure()
            info = trader.mt5.account_info()
            terminal = trader.mt5.terminal_info()
        except HTTPException as error:
            raise _translate_mt5_http_error(error) from error
        except Exception as error:
            raise BrokerUnavailableError(f"MT5 account_info failed: {error}") from error
        if info is None:
            raise BrokerUnavailableError("MT5 account_info returned None.")

        trade_mode = _map_trade_mode(getattr(info, "trade_mode", 0))
        blocked = trading_block_reason(info, terminal) if terminal is not None else None
        balance = float(getattr(info, "balance", 0.0) or 0.0)
        equity = float(getattr(info, "equity", balance) or balance)
        margin = float(getattr(info, "margin", 0.0) or 0.0)
        free_margin = float(getattr(info, "margin_free", equity - margin) or 0.0)
        profit = float(getattr(info, "profit", equity - balance) or 0.0)
        leverage = int(getattr(info, "leverage", 1) or 1)
        currency = str(getattr(info, "currency", "USD") or "USD")
        account_id = str(getattr(info, "login", self.account_id))

        return AccountSnapshot(
            provider_id=self.provider_id,
            account_id=account_id,
            trade_mode=trade_mode,  # type: ignore[arg-type]
            currency=currency,
            balance=balance,
            equity=equity,
            margin=margin,
            free_margin=free_margin,
            unrealized_pnl=profit,
            leverage=leverage,
            trading_allowed=blocked is None,
            as_of_ms=int(time.time() * 1000),
        )

    def get_positions(self) -> list[CanonicalPosition]:
        trader = self._trader()
        try:
            trader.ensure()
            rows = trader.mt5.positions_get()
        except HTTPException as error:
            raise _translate_mt5_http_error(error) from error
        except Exception as error:
            raise BrokerUnavailableError(f"MT5 positions_get failed: {error}") from error
        if rows is None:
            raise BrokerUnavailableError("MT5 positions_get returned None.")

        buy_type = int(getattr(trader.mt5, "POSITION_TYPE_BUY", 0))
        positions: list[CanonicalPosition] = []
        for row in rows:
            is_buy = int(getattr(row, "type", 0)) == buy_type
            sl = float(getattr(row, "sl", 0.0) or 0.0)
            tp = float(getattr(row, "tp", 0.0) or 0.0)
            opened = int(float(getattr(row, "time", 0) or 0) * 1000)
            positions.append(
                CanonicalPosition(
                    position_id=str(getattr(row, "ticket", "")),
                    symbol=str(getattr(row, "symbol", "")),
                    side="LONG" if is_buy else "SHORT",
                    quantity=float(getattr(row, "volume", 0.0) or 0.0),
                    entry_price=float(getattr(row, "price_open", 0.0) or 0.0),
                    current_price=float(
                        getattr(row, "price_current", getattr(row, "price_open", 0.0))
                        or 0.0
                    ),
                    stop_loss=sl if sl > 0 else None,
                    take_profit=tp if tp > 0 else None,
                    unrealized_pnl=float(getattr(row, "profit", 0.0) or 0.0),
                    commission=float(getattr(row, "commission", 0.0) or 0.0),
                    swap=float(getattr(row, "swap", 0.0) or 0.0),
                    opened_at_ms=opened,
                )
            )
        return positions

    def get_open_orders(self) -> list[CanonicalOrder]:
        trader = self._trader()
        try:
            trader.ensure()
            rows = trader.mt5.orders_get()
        except HTTPException as error:
            raise _translate_mt5_http_error(error) from error
        except Exception as error:
            raise BrokerUnavailableError(f"MT5 orders_get failed: {error}") from error
        if rows is None:
            raise BrokerUnavailableError("MT5 orders_get returned None.")

        type_map = {
            2: ("BUY", "LIMIT"),
            3: ("SELL", "LIMIT"),
            4: ("BUY", "STOP"),
            5: ("SELL", "STOP"),
            6: ("BUY", "STOP"),
            7: ("SELL", "STOP"),
        }
        orders: list[CanonicalOrder] = []
        for row in rows:
            side, order_type = type_map.get(int(getattr(row, "type", 2)), ("BUY", "LIMIT"))
            sl = float(getattr(row, "sl", 0.0) or 0.0)
            tp = float(getattr(row, "tp", 0.0) or 0.0)
            created_ms = int(float(getattr(row, "time_setup", 0) or 0) * 1000)
            orders.append(
                CanonicalOrder(
                    order_id=str(getattr(row, "ticket", "")),
                    client_order_id=None,
                    symbol=str(getattr(row, "symbol", "")),
                    side=side,  # type: ignore[arg-type]
                    order_type=order_type,  # type: ignore[arg-type]
                    quantity=float(getattr(row, "volume_current", 0.0) or 0.0),
                    filled_quantity=max(
                        0.0,
                        float(getattr(row, "volume_initial", 0.0) or 0.0)
                        - float(getattr(row, "volume_current", 0.0) or 0.0),
                    ),
                    price=float(getattr(row, "price_open", 0.0) or 0.0),
                    stop_loss=sl if sl > 0 else None,
                    take_profit=tp if tp > 0 else None,
                    status="PENDING",
                    created_at_ms=created_ms,
                    updated_at_ms=created_ms,
                )
            )
        return orders

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        trader = self._trader()
        try:
            trader.ensure()
            resolved = trader.resolve(symbol)
            info = trader.mt5.symbol_info(resolved)
        except HTTPException as error:
            raise _translate_mt5_http_error(error) from error
        except Exception as error:
            raise BrokerUnavailableError(f"MT5 symbol_info failed: {error}") from error
        if info is None:
            raise CanonicalBrokerError(
                f"MT5 symbol '{symbol}' not found.",
                code="SYMBOL_NOT_FOUND",
                status_code=404,
            )

        point = float(getattr(info, "point", 0.0) or 0.0)
        tick_size = float(getattr(info, "trade_tick_size", 0.0) or point or 0.01)
        stops_level = float(getattr(info, "trade_stops_level", 0) or 0) * point
        return SymbolSpec(
            symbol=str(getattr(info, "name", resolved)),
            min_qty=float(getattr(info, "volume_min", 0.01) or 0.01),
            qty_step=float(getattr(info, "volume_step", 0.01) or 0.01),
            max_qty=float(getattr(info, "volume_max", 100.0) or 100.0),
            tick_size=tick_size,
            contract_size=float(getattr(info, "trade_contract_size", 1.0) or 1.0),
            stops_level=stops_level,
            quote_currency=str(getattr(info, "currency_profit", "USD") or "USD"),
        )

    def _account_identity(self) -> tuple[int, str]:
        trader = self._trader()
        trader.ensure()
        account = trader.mt5.account_info()
        if account is None:
            raise BrokerUnavailableError("MT5 account_info unavailable.")
        return int(account.login), str(account.server)

    def place_order(self, req: OrderRequest) -> ExecutionReceipt:
        from BE.live_trading import TradeInput

        started = time.monotonic()
        trader = self._trader()
        try:
            login, server = self._account_identity()
            expected_mode = (
                req.expected_trade_mode
                if req.expected_trade_mode in ("DEMO", "CONTEST", "REAL")
                else None
            )
            trade_input = TradeInput(
                requestId=_mt5_request_id(req.client_order_id),
                login=login,
                server=server,
                action="place",
                symbol=req.symbol,
                side=req.side,
                kind=req.order_type,
                quantity=req.quantity,
                price=req.price,
                stopLoss=req.stop_loss,
                takeProfit=req.take_profit,
                expectedTradeMode=expected_mode,  # type: ignore[arg-type]
            )
            raw = trader.execute(trade_input)
        except HTTPException as error:
            raise _translate_mt5_http_error(error) from error

        latency_ms = int((time.monotonic() - started) * 1000)
        retcode = int(raw.get("retcode", 10009))
        status = (
            "PENDING"
            if retcode == 10008 or req.order_type != "MARKET"
            else ("PARTIAL" if retcode == 10010 else "FILLED")
        )
        return ExecutionReceipt(
            client_order_id=req.client_order_id,
            broker_order_id=str(raw.get("order", "")),
            status=status,  # type: ignore[arg-type]
            filled_qty=float(raw.get("volume", 0.0)) if status != "PENDING" else 0.0,
            avg_fill_price=float(raw.get("price", 0.0)),
            commission=0.0,
            retcode=retcode,
            message=str(raw.get("comment", "")),
            latency_ms=latency_ms,
            raw=dict(raw),
        )

    def modify_order(
        self, order_id: str, mod: OrderModifyRequest
    ) -> ExecutionReceipt:
        from BE.live_trading import TradeInput

        started = time.monotonic()
        trader = self._trader()
        req_id = f"sdk-mod-{uuid4().hex[:16]}"
        try:
            ticket_int = int(order_id)
        except (TypeError, ValueError) as error:
            raise OrderNotFoundError(f"Invalid MT5 ticket '{order_id}'.") from error

        try:
            login, server = self._account_identity()
            is_position = bool(trader.mt5.positions_get(ticket=ticket_int))
            action = "modify-position" if is_position else "modify-order"
            kwargs: dict[str, Any] = {
                "requestId": req_id,
                "login": login,
                "server": server,
                "action": action,
                "ticket": ticket_int,
            }
            if mod.has_field("price") and mod.price is not None:
                kwargs["price"] = mod.price
            if mod.has_field("stop_loss"):
                kwargs["stopLoss"] = mod.stop_loss
            if mod.has_field("take_profit"):
                kwargs["takeProfit"] = mod.take_profit
            raw = trader.execute(TradeInput(**kwargs))
        except HTTPException as error:
            raise _translate_mt5_http_error(error) from error

        latency_ms = int((time.monotonic() - started) * 1000)
        return ExecutionReceipt(
            client_order_id=req_id,
            broker_order_id=str(raw.get("order", order_id)),
            status="OPEN" if is_position else "PENDING",
            filled_qty=0.0,
            avg_fill_price=float(raw.get("price", 0.0)),
            commission=0.0,
            retcode=int(raw.get("retcode", 10009)),
            message=str(raw.get("comment", "")),
            latency_ms=latency_ms,
            raw=dict(raw),
        )

    def cancel_order(self, order_id: str) -> ExecutionReceipt:
        from BE.live_trading import TradeInput

        started = time.monotonic()
        trader = self._trader()
        req_id = f"sdk-can-{uuid4().hex[:16]}"
        try:
            ticket_int = int(order_id)
        except (TypeError, ValueError) as error:
            raise OrderNotFoundError(f"Invalid MT5 ticket '{order_id}'.") from error

        try:
            login, server = self._account_identity()
            raw = trader.execute(
                TradeInput(
                    requestId=req_id,
                    login=login,
                    server=server,
                    action="cancel",
                    ticket=ticket_int,
                )
            )
        except HTTPException as error:
            raise _translate_mt5_http_error(error) from error

        latency_ms = int((time.monotonic() - started) * 1000)
        return ExecutionReceipt(
            client_order_id=req_id,
            broker_order_id=str(raw.get("order", order_id)),
            status="CANCELLED",
            filled_qty=0.0,
            avg_fill_price=0.0,
            commission=0.0,
            retcode=int(raw.get("retcode", 10009)),
            message=str(raw.get("comment", "")),
            latency_ms=latency_ms,
            raw=dict(raw),
        )

    def close_position(
        self, position_id: str, quantity: float | None = None
    ) -> ExecutionReceipt:
        from BE.live_trading import TradeInput

        started = time.monotonic()
        trader = self._trader()
        req_id = f"sdk-cls-{uuid4().hex[:16]}"
        try:
            ticket_int = int(position_id)
        except (TypeError, ValueError) as error:
            raise OrderNotFoundError(
                f"Invalid MT5 position '{position_id}'."
            ) from error

        try:
            login, server = self._account_identity()
            rows = trader.mt5.positions_get(ticket=ticket_int)
            original_qty = float(rows[0].volume) if rows else 0.0
            raw = trader.execute(
                TradeInput(
                    requestId=req_id,
                    login=login,
                    server=server,
                    action="close",
                    ticket=ticket_int,
                    quantity=quantity,
                )
            )
        except HTTPException as error:
            raise _translate_mt5_http_error(error) from error

        closed_qty = float(raw.get("volume", quantity or original_qty))
        is_partial = original_qty > 0 and closed_qty < original_qty - 1e-8
        latency_ms = int((time.monotonic() - started) * 1000)
        return ExecutionReceipt(
            client_order_id=req_id,
            broker_order_id=str(raw.get("order", position_id)),
            status="PARTIAL" if is_partial else "FILLED",
            filled_qty=closed_qty,
            avg_fill_price=float(raw.get("price", 0.0)),
            commission=0.0,
            retcode=int(raw.get("retcode", 10009)),
            message=str(raw.get("comment", "")),
            latency_ms=latency_ms,
            raw=dict(raw),
        )

    def reconcile_order(
        self, client_order_id: str, symbol: str | None = None
    ) -> ExecutionReceipt | None:
        trader = self._trader()
        mt5_req_id = _mt5_request_id(client_order_id)
        cached = getattr(trader, "results", {}).get(mt5_req_id)
        if cached and isinstance(cached[1], dict):
            raw = cached[1]
            return ExecutionReceipt(
                client_order_id=client_order_id,
                broker_order_id=str(raw.get("order", "")),
                status="FILLED",
                filled_qty=float(raw.get("volume", 0.0)),
                avg_fill_price=float(raw.get("price", 0.0)),
                commission=0.0,
                retcode=int(raw.get("retcode", 10009)),
                message="Reconciled from MT5 execution cache",
                latency_ms=0,
                raw=dict(raw),
            )
        return None
