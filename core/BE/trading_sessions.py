"""Account-scoped paper/live routing with default-deny broker access."""

import json
import time
from contextlib import contextmanager
from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field

from BE.access_control import require_trade_target
from BE.live_trading import TradeInput, check_origin
from BE.market_data.guard import provider_ids_for_source, require_tradable_source
from BE.market_data.provider import MarketDataError
from BE.market_data.registry import active_registry
from BE.market_data.symbols import MT5_SOURCE, canonical_instrument_id
from BE.paper_broker import execute_paper, mark_book, new_book, validate_quote
from BE.trading_access import has_live_access, require_live_access
from BE.user_sync import _current_user
from BE.workspace_identity import WorkspaceOwner, workspace_owner
from BE.workspace_storage import connection

router = APIRouter(prefix="/trading", tags=["trading"])


@contextmanager
def trading_connection():
    with connection() as db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS paper_trading_accounts (
                owner_id TEXT PRIMARY KEY, payload TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS trading_modes (
                owner_id TEXT PRIMARY KEY, mode TEXT NOT NULL
            );
        """)
        yield db


def live_allowed(authorization):
    return bool(
        authorization and has_live_access(_current_user(authorization)["email"])
    )


def require_live_default(authorization):
    """Live on the default terminal: live access plus its ``default`` grant."""

    user = require_live_access(authorization)
    require_trade_target(authorization, "default")
    return user


def current_mode(owner_id, allowed):
    with trading_connection() as db:
        row = db.execute(
            "SELECT mode FROM trading_modes WHERE owner_id=?", (owner_id,)
        ).fetchone()
        return "live" if row and row["mode"] == "live" and allowed else "paper"


def _read_registry_paper_quote(symbol: str):
    """Fetch a Paper quote for a non-MT5 symbol directly from MarketDataRegistry (0 MT5 calls)."""
    registry = active_registry()
    provider, source, code = registry.resolve(symbol)
    if provider is None or not provider.available():
        raise HTTPException(
            503,
            {
                "code": "paper_quote_unavailable",
                "message": f"No live market quote provider available for '{symbol}' (source '{source}').",
            },
        )
    try:
        tick = provider.get_tick(code)
    except MarketDataError as error:
        raise HTTPException(
            status_code=error.status_code, detail=error.detail()
        ) from error
    raw_bid = tick.get("bid") if isinstance(tick, dict) else None
    raw_ask = tick.get("ask") if isinstance(tick, dict) else None
    raw_last = (
        (tick.get("last") or tick.get("price") or tick.get("close"))
        if isinstance(tick, dict)
        else None
    )
    bid = raw_bid if isinstance(raw_bid, (int, float)) and raw_bid > 0 else raw_last
    ask = raw_ask if isinstance(raw_ask, (int, float)) and raw_ask > 0 else raw_last
    if bid is None or ask is None:
        raise HTTPException(503, "A fresh market quote is unavailable.")
    quote = validate_quote({"bid": float(bid), "ask": float(ask)})
    return quote, {
        "minLot": 0.0001,
        "lotStep": 0.0001,
        "maxLot": 1_000_000.0,
        "tickSize": 0.0,
        "valuePerPrice": 1.0,
    }


def market_provider():
    from BE.managed_market import market_read

    @market_read
    def read(symbol):
        # Non-MT5 sources read live quotes directly from MarketDataRegistry with 0 MT5 calls.
        if active_registry().is_external(symbol):
            return _read_registry_paper_quote(symbol)
        from BE.app import mt5, _mt5_lock, ensure_connection, resolve_symbol

        with _mt5_lock.foreground():
            ensure_connection()
            actual = resolve_symbol(symbol)
            info = mt5.symbol_info(actual)
            tick = mt5.symbol_info_tick(actual)
            if not info or not tick or time.time() * 1000 - tick.time_msc > 30000:
                raise HTTPException(503, "A fresh market quote is unavailable.")
            quote = validate_quote({"bid": float(tick.bid), "ask": float(tick.ask)})
            return quote, {
                "minLot": float(info.volume_min),
                "lotStep": float(info.volume_step),
                "maxLot": float(info.volume_max),
                "tickSize": float(info.trade_tick_size or info.point),
                "valuePerPrice": (
                    float(info.trade_tick_value / info.trade_tick_size)
                    if info.trade_tick_size and info.trade_tick_value
                    else float(info.trade_contract_size)
                ),
            }

    return read


def _canonical_instrument_for_broker(provider_id: str, connector, code: str) -> str:
    pid = str(provider_id or "").strip().lower()
    if pid == "binance":
        market = "spot"
    elif pid == "binance-futures":
        market = "futures"
    elif pid in ("vn-dnse", "vn-ssi", "vn-stock", "alpaca"):
        market = "stock"
    else:
        market = str(getattr(connector, "_market", None) or "spot").strip().lower()
    return canonical_instrument_id(pid, market, code)


def _resolve_live_broker_connector(owner_id: str, source: str):
    """Return ``(account_key, connector)`` if ``owner_id`` has an unlocked Vault broker for ``source``."""
    from BE import connections_routes, execution_routes

    matching_providers = set(provider_ids_for_source(source))
    if not matching_providers:
        return None

    vault = connections_routes.get_vault_factory()(owner_id)
    if vault.is_locked:
        return None

    matched_meta = next(
        (
            item
            for item in vault.list_accounts()
            if str(item.get("providerId") or "").strip().lower() in matching_providers
        ),
        None,
    )
    if matched_meta is None:
        return None

    pid = str(matched_meta["providerId"]).strip().lower()
    aid = str(matched_meta["accountId"])
    account_key = f"{pid}:{aid}"

    exec_router = execution_routes.get_execution_router()
    existing = exec_router.registry.get(account_key)
    if existing is not None:
        return account_key, existing

    registry_builder = connections_routes.get_registry_builder()
    if registry_builder is not None:
        built_registry = registry_builder(owner_id, vault)
        connector = built_registry.get(account_key)
        if connector is None:
            for candidate_pid in provider_ids_for_source(source):
                found = built_registry.by_provider(candidate_pid)
                if found:
                    connector = found[0]
                    account_key = f"{connector.provider_id}:{connector.account_id}"
                    break
        if connector is not None:
            return account_key, connector

    record = vault.get_credential(pid, aid)
    if record is None:
        return None
    connector = connections_routes._build_connector_from_record(
        record,
        binance_transport=connections_routes.get_binance_transport(),
        vn_transport=connections_routes.get_vn_transport(),
        alpaca_transport=connections_routes.get_alpaca_transport(),
        ccxt_client_factory=connections_routes.get_ccxt_client_factory(),
    )
    return account_key, connector


def _execute_live_multibroker_order(
    body: TradeInput,
    owner: WorkspaceOwner,
    authorization: str | None,
    source: str,
    code: str,
):
    """Route a live non-MT5 Chart UI order through ExecutionRouter with all safety gates."""
    from BE import agent_auth, execution_routes as _exec_routes
    from zonetrading_sdk.errors import CanonicalBrokerError
    from zonetrading_sdk.execution.router import _write_order_audit_row
    from zonetrading_sdk.models import OrderRequest

    # Human JWT + explicit live access are mandatory for live multi-broker execution.
    agent_auth.require_human_principal(authorization)
    require_live_access(authorization)

    resolved = _resolve_live_broker_connector(owner.id, source)
    require_tradable_source(body.symbol, "live", has_live_connector=resolved is not None)
    assert resolved is not None
    account_key, connector = resolved

    if body.action != "place":
        raise HTTPException(
            400,
            {
                "code": "unsupported_action",
                "message": f"Action '{body.action}' is not supported for live multi-broker chart orders.",
            },
        )

    policy_owner = owner.id[5:] if owner.id.startswith("user:") else owner.id
    exec_router = _exec_routes.get_execution_router()
    instrument_id = _canonical_instrument_for_broker(
        connector.provider_id, connector, code
    )

    # Kill Switch gate (#40): block all live orders with 423 when active.
    if exec_router.autonomous_guard.is_kill_switch_active(policy_owner):
        _write_order_audit_row(
            request_id=body.requestId,
            account_id=str(getattr(connector, "account_id", "0")),
            account_key=account_key,
            trade_mode=body.expectedTradeMode or "REAL",
            action="sdk.order.submit",
            symbol=instrument_id,
            side=body.side or "BUY",
            quantity=float(body.quantity or 0.0),
            price=body.price,
            status="blocked",
            retcode=423,
            ticket=None,
            latency_ms=0,
            detail=json.dumps(
                {
                    "actor_type": "human",
                    "actor_id": policy_owner,
                    "code": "kill_switch_active",
                    "instrument_id": instrument_id,
                    "message": "Emergency kill switch is active; live orders are blocked.",
                }
            ),
        )
        raise HTTPException(
            status_code=423,
            detail={
                "code": "kill_switch_active",
                "message": "Emergency kill switch is active; live orders are blocked.",
                "ownerId": policy_owner,
            },
        )

    expected_mode = body.expectedTradeMode
    if expected_mode is None:
        try:
            snap = connector.get_account_snapshot()
            expected_mode = snap.trade_mode
        except Exception:
            expected_mode = "REAL"

    order_symbol = (
        instrument_id if exec_router.instrument_registry is not None else code
    )
    req = OrderRequest(
        client_order_id=body.requestId,
        symbol=order_symbol,
        side=body.side or "BUY",
        order_type=body.kind,
        quantity=float(body.quantity or 0.0),
        price=body.price,
        stop_loss=body.stopLoss,
        take_profit=body.takeProfit,
        expected_trade_mode=expected_mode,
        comment=f"chart:{instrument_id}",
    )
    try:
        receipt = _exec_routes.dispatch_via_router(
            policy_owner,
            account_key,
            req,
            connector=connector,
            actor_type="human",
            actor_id=policy_owner,
        )
    except CanonicalBrokerError as exc:
        raise exc.to_http_exception() from exc

    return {
        "requestId": body.requestId,
        "order": receipt.broker_order_id,
        "deal": receipt.broker_order_id,
        "volume": receipt.filled_qty,
        "price": receipt.avg_fill_price,
        "retcode": int(receipt.retcode) if receipt.retcode is not None else 0,
        "comment": receipt.message,
        "instrumentId": instrument_id,
        "accountKey": account_key,
        "providerId": connector.provider_id,
    }


def live_provider():
    from BE.app import live_trading

    return live_trading


def read_book(db, owner_id):
    row = db.execute(
        "SELECT payload FROM paper_trading_accounts WHERE owner_id=?", (owner_id,)
    ).fetchone()
    return json.loads(row["payload"]) if row else new_book()


def write_book(db, owner_id, book):
    db.execute(
        "INSERT INTO paper_trading_accounts(owner_id,payload) VALUES(?,?) ON CONFLICT(owner_id) DO UPDATE SET payload=excluded.payload",
        (owner_id, json.dumps(book, allow_nan=False)),
    )


def refresh_book(book, market):
    symbols = {item["symbolName"] for item in book["positions"] + book["orders"]}
    quotes = {}
    for symbol in symbols:
        try:
            quote, _ = market(symbol)
            quotes[symbol] = validate_quote(quote)
        except HTTPException:
            pass
    mark_book(book, quotes)


def paper_snapshot(book, allowed=False):
    floating = sum(item["unrealizedPnl"] for item in book["positions"])
    return {
        "eventType": "TradingSnapshot",
        "asOf": int(time.time() * 1000),
        "mode": "paper",
        "liveAllowed": allowed,
        "account": {
            "login": 1,
            "server": "ZoneTrading Paper",
            "company": "ZoneTrading",
            "brokerLogoUrl": None,
            "tradeMode": 0,
            "currency": "USD",
            "balance": book["balance"],
            "equity": book["balance"] + floating,
            "margin": 0,
            "freeMargin": book["balance"] + floating,
            "tradingAllowed": True,
        },
        "positions": book["positions"],
        "orders": book["orders"],
    }


@router.get("/session")
def session(
    owner: WorkspaceOwner = Depends(workspace_owner),
    authorization: str | None = Header(default=None),
):
    allowed = live_allowed(authorization)
    return {"mode": current_mode(owner.id, allowed), "liveAllowed": allowed}


class ModeInput(BaseModel):
    mode: Literal["paper", "live"]


@router.put("/session")
def change_mode(
    body: ModeInput,
    owner: WorkspaceOwner = Depends(workspace_owner),
    authorization: str | None = Header(default=None),
    origin: str | None = Header(default=None),
):
    if isinstance(origin, str):
        check_origin(origin)
    allowed = live_allowed(authorization)
    if body.mode == "live":
        require_live_access(authorization)
    with trading_connection() as db:
        db.execute(
            "INSERT INTO trading_modes(owner_id,mode) VALUES(?,?) ON CONFLICT(owner_id) DO UPDATE SET mode=excluded.mode",
            (owner.id, body.mode),
        )
    return {"mode": body.mode, "liveAllowed": allowed}


@router.get("/state")
def state(
    owner: WorkspaceOwner = Depends(workspace_owner),
    authorization: str | None = Header(default=None),
    market=Depends(market_provider),
):
    allowed = live_allowed(authorization)
    if current_mode(owner.id, allowed) == "live":
        from BE.mt5_instances import account_trade_target, authorized_live_target

        target = account_trade_target(authorization)
        if target != "default":
            return {
                **authorized_live_target(target, authorization).snapshot(),
                "mode": "live",
                "liveAllowed": True,
                "instanceId": target,
            }
        require_live_default(authorization)
        return {**live_provider().snapshot(), "mode": "live", "liveAllowed": True}
    with trading_connection() as db:
        db.execute("BEGIN IMMEDIATE")
        book = read_book(db, owner.id)
        refresh_book(book, market)
        write_book(db, owner.id, book)
        return paper_snapshot(book, allowed)


@router.post("/trade")
def trade(
    body: TradeInput,
    owner: WorkspaceOwner = Depends(workspace_owner),
    authorization: str | None = Header(default=None),
    market=Depends(market_provider),
    origin: str | None = Header(default=None),
):
    if isinstance(origin, str):
        check_origin(origin)
    allowed = live_allowed(authorization)
    mode = current_mode(owner.id, allowed)
    if mode == "live" and body.symbol and active_registry().is_external(body.symbol):
        source, code = active_registry().parse(body.symbol)
        return _execute_live_multibroker_order(body, owner, authorization, source, code)
    # Authoritative source guard: never route an order for a read-only source.
    require_tradable_source(body.symbol, mode)
    if mode == "live":
        require_live_default(authorization)
        return live_provider().execute(body)
    from BE import execution_routes as _exec_routes

    if (
        _exec_routes.is_unified_router_enabled()
        and body.action == "place"
        and not body.targets
        and body.breakEvenTrigger is None
    ):
        if body.login != 1 or body.server != "ZoneTrading Paper":
            raise HTTPException(409, "Trading account changed. Review the order again.")
        if not body.symbol:
            raise HTTPException(404, "Choose a valid paper instrument or ticket.")
        from zonetrading_sdk.connectors.paper import PaperConnector
        from zonetrading_sdk.errors import CanonicalBrokerError
        from zonetrading_sdk.models import OrderRequest

        policy_owner = owner.id[5:] if owner.id.startswith("user:") else owner.id
        paper_conn = PaperConnector(
            account_id="default",
            owner_id=owner.id,
            quote_provider=market,
        )
        req = OrderRequest(
            client_order_id=body.requestId,
            symbol=body.symbol,
            side=body.side or "BUY",
            order_type=body.kind,
            quantity=float(body.quantity or 0.0),
            price=body.price,
            stop_loss=body.stopLoss,
            take_profit=body.takeProfit,
            expected_trade_mode="PAPER",
        )
        try:
            receipt = _exec_routes.dispatch_via_router(
                policy_owner,
                "paper:default",
                req,
                connector=paper_conn,
                actor_type="human",
                actor_id=policy_owner,
            )
        except CanonicalBrokerError as exc:
            raise exc.to_http_exception() from exc
        if isinstance(receipt.raw, dict) and receipt.raw:
            return dict(receipt.raw)
        return {
            "requestId": body.requestId,
            "order": receipt.broker_order_id,
            "deal": receipt.broker_order_id,
            "volume": receipt.filled_qty,
            "price": receipt.avg_fill_price,
            "retcode": receipt.retcode,
            "comment": receipt.message,
        }
    with trading_connection() as db:
        db.execute("BEGIN IMMEDIATE")
        book = read_book(db, owner.id)
        receipt = book["receipts"].get(body.requestId)
        if receipt:
            if receipt["fingerprint"] != body.model_dump_json():
                raise HTTPException(409, "Request ID already used for another order.")
            return receipt["result"]
        if body.login != 1 or body.server != "ZoneTrading Paper":
            raise HTTPException(409, "Trading account changed. Review the order again.")
        item = next(
            (
                item
                for item in book["positions"] + book["orders"]
                if item["id"] == str(body.ticket)
            ),
            None,
        )
        symbol = (
            body.symbol
            if body.action == "place"
            else item["symbolName"] if item else None
        )
        if not symbol:
            raise HTTPException(404, "Choose a valid paper instrument or ticket.")
        quote, instrument = market(symbol)
        refresh_book(book, market)
        result = execute_paper(book, body, quote, instrument)
        mark_book(book, {symbol: quote})
        write_book(db, owner.id, book)
        return result


class PaperResetInput(BaseModel):
    balance: float = Field(
        default=100_000.0, ge=100, le=100_000_000, allow_inf_nan=False
    )


@router.post("/paper/reset")
def reset_paper(
    body: PaperResetInput,
    owner: WorkspaceOwner = Depends(workspace_owner),
    authorization: str | None = Header(default=None),
):
    """Start the paper account over: new balance, no positions, orders or history.

    The ticket counter continues so a ticket number is never reused.
    """
    allowed = live_allowed(authorization)
    with trading_connection() as db:
        db.execute("BEGIN IMMEDIATE")
        previous = read_book(db, owner.id)
        book = new_book()
        book["balance"] = round(float(body.balance), 2)
        book["nextTicket"] = max(int(previous.get("nextTicket", 1)), 1)
        write_book(db, owner.id, book)
        return paper_snapshot(book, allowed)


@router.get("/history")
def history(
    owner: WorkspaceOwner = Depends(workspace_owner),
    authorization: str | None = Header(default=None),
):
    if current_mode(owner.id, live_allowed(authorization)) == "live":
        from BE.mt5_instances import account_trade_target, instance_history

        target = account_trade_target(authorization)
        if target != "default":
            return instance_history(target, authorization)
        require_live_default(authorization)
        from BE.app import broker_history

        return broker_history(100)
    with trading_connection() as db:
        return read_book(db, owner.id)["history"]


# App-managed MT5 instances (desktop launcher); no routes act without handles.
from BE.mt5_instances import build_router as _build_instances_router  # noqa: E402

router.include_router(
    _build_instances_router(
        live_allowed=live_allowed,
        current_mode=current_mode,
        paper_state=state,
        paper_trade=trade,
        market_provider=market_provider,
    )
)

# Direct trading, symbol mapping and the account summary (desktop instances).
from BE.copy_trading.router import build_router as _build_trading_router  # noqa: E402

router.include_router(
    _build_trading_router(
        live_allowed=live_allowed,
        current_mode=current_mode,
        paper_trade=trade,
        market_provider=market_provider,
    )
)

# Prop-firm account levels: per-account rules and read-only deal metrics.
from BE.challenge_levels import build_router as _build_challenge_router  # noqa: E402

router.include_router(_build_challenge_router())
