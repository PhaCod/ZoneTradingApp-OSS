"""Safe domain adapter for the internal AI agent.

All reads and writes go through existing ZoneTradingApp backend services
(market data fetcher, headless Pine CLI, ``BE.chart_assistant_analysis``,
``BE.agent_risk``, ``BE.paper_broker``, ``BE.agent_proposals``,
``BE.trading_sessions``, and ``BE.workspace_storage``).

Safety invariants:
- Never imports ``MetaTrader5`` or ``BE.app``.
- Never sends live MT5 orders; live order & portfolio adjustment requests ONLY
  create ``pending`` proposals via ``BE.agent_proposals.create_proposal``.
- Never performs raw unvalidated DB mutations or leaks secrets.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any, Callable
from uuid import uuid4

from fastapi import HTTPException

from BE import agent_auth, agent_proposals, agent_risk, agent_routes
from BE.chart_assistant_analysis import verify_facts
from BE.live_trading import TradeInput
from BE.paper_broker import execute_paper
from BE.trading_sessions import (
    current_mode,
    read_book,
    refresh_book,
    trading_connection,
    write_book,
)

CandleFetcher = Callable[..., dict[str, Any]]
PaperQuoteProvider = Callable[[str], tuple[dict[str, float], dict[str, Any]]]
HeadlessRunner = Callable[..., dict[str, Any]]


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _paper_owner_key(owner_id: str) -> str:
    if owner_id.startswith(("user:", "guest:")):
        return owner_id
    return f"user:{owner_id}"


def _raw_owner_id(owner_id: str) -> str:
    if owner_id.startswith("user:"):
        return owner_id[5:]
    return owner_id


def _actor_identity(owner_id: str, principal: Any = None) -> tuple[str, str]:
    if principal is not None and getattr(principal, "is_agent", False):
        return "agent", str(getattr(principal, "agent_token_id", "") or "")
    if principal is not None and getattr(principal, "user_id", None):
        return "human", str(principal.user_id)
    return "agent", _raw_owner_id(owner_id)


class AgentContextStore:
    """Domain adapter exposing safe, validated ZoneTradingApp operations to agent tools."""

    def __init__(
        self,
        *,
        candle_fetcher: CandleFetcher | None = None,
        quote_provider: PaperQuoteProvider | None = None,
        headless_runner: HeadlessRunner | None = None,
    ) -> None:
        self._candle_fetcher = candle_fetcher
        self._quote_provider = quote_provider
        self._headless_runner = headless_runner

    def _get_candle_fetcher(self) -> CandleFetcher:
        return self._candle_fetcher or agent_routes.get_candle_fetcher()

    def _get_quote_provider(self) -> PaperQuoteProvider:
        return self._quote_provider or agent_routes.get_paper_quote_provider()

    def _run_headless(
        self, payload: dict[str, Any], *, timeout_ms: int | None = None
    ) -> dict[str, Any]:
        runner = self._headless_runner or agent_routes.run_headless_cli
        return runner(payload, timeout_ms=timeout_ms)

    # --- 1. Market Data -------------------------------------------------------

    def get_candles(
        self,
        symbol: str,
        timeframe: str = "1h",
        limit: int = 200,
        *,
        before: int | None = None,
        principal: Any = None,
    ) -> dict[str, Any]:
        safe_limit = max(1, min(5000, int(limit)))
        fetcher = self._get_candle_fetcher()
        fetched = fetcher(
            symbol,
            timeframe,
            limit=safe_limit,
            before=before,
            principal=principal,
        )
        bars, ordered = agent_routes._candles_to_bars(fetched.get("candles", []))
        latest = ordered[-1] if ordered else None
        return {
            "symbol": fetched.get("symbol", symbol),
            "timeframe": fetched.get("timeframe", timeframe),
            "source": fetched.get("source", "unknown"),
            "bars": bars,
            "count": len(bars["t"]),
            "latest": latest,
        }

    # --- 2. Verified Market Facts ---------------------------------------------

    def get_verified_market_facts(
        self,
        symbol: str,
        timeframe: str = "1h",
        limit: int = 200,
        *,
        pane_id: str = "pane-1",
        candles: list[dict[str, Any]] | None = None,
        principal: Any = None,
    ) -> dict[str, Any]:
        if candles is not None:
            raw_candles = candles
        else:
            safe_limit = max(10, min(5000, int(limit)))
            fetcher = self._get_candle_fetcher()
            fetched = fetcher(
                symbol,
                timeframe,
                limit=safe_limit,
                before=None,
                principal=principal,
            )
            raw_candles = fetched.get("candles", [])
        _bars, ordered_candles = agent_routes._candles_to_bars(raw_candles)
        if not ordered_candles:
            raise HTTPException(
                422,
                {
                    "code": "insufficient_candles",
                    "message": "At least one valid OHLCV candle is required to compute market facts.",
                },
            )
        cli_result = self._run_headless(
            {
                "mode": "market-facts",
                "paneId": pane_id,
                "symbol": symbol,
                "timeframe": timeframe,
                "candles": ordered_candles,
            }
        )
        if not cli_result.get("ok"):
            raise HTTPException(
                422,
                {
                    "code": "market_facts_failed",
                    "message": str(
                        cli_result.get("error") or "Failed to compute market facts."
                    ),
                },
            )
        verified, dropped_count = verify_facts(
            {
                "targetPaneId": pane_id,
                "candles": ordered_candles,
                "analysisFacts": cli_result.get("analysisFacts"),
            }
        )
        return {
            "symbol": symbol,
            "timeframe": timeframe,
            "verifiedFacts": verified,
            "droppedCount": dropped_count,
            "candleCount": len(ordered_candles),
        }

    # --- 3. Headless Pine Validation & Backtest -------------------------------

    def validate_pine(
        self,
        source: str,
        *,
        bars: dict[str, Any] | None = None,
        symbol: str | None = None,
        timeframe: str = "1h",
        limit: int = 200,
        meta: dict[str, Any] | None = None,
        inputs: dict[str, Any] | None = None,
        timeout_ms: int | None = None,
        principal: Any = None,
    ) -> dict[str, Any]:
        normalized_bars: dict[str, list[Any]] | None = None
        if bars is not None:
            normalized_bars = agent_routes._normalize_pine_bars(bars)
        elif symbol:
            fetcher = self._get_candle_fetcher()
            fetched = fetcher(
                symbol,
                timeframe,
                limit=max(1, min(5000, int(limit))),
                before=None,
                principal=principal,
            )
            normalized_bars, _ = agent_routes._candles_to_bars(
                fetched.get("candles", [])
            )

        cli_payload: dict[str, Any] = {
            "mode": "validate",
            "source": source,
        }
        if normalized_bars is not None:
            cli_payload["bars"] = normalized_bars
        if meta is not None:
            cli_payload["meta"] = meta
        elif symbol:
            cli_payload["meta"] = {
                "ticker": symbol,
                "tfSeconds": agent_routes._timeframe_to_seconds(timeframe),
            }
        if inputs is not None:
            cli_payload["inputs"] = inputs
        if timeout_ms is not None:
            cli_payload["timeoutMs"] = timeout_ms

        result = self._run_headless(cli_payload, timeout_ms=timeout_ms)
        return {
            "ok": bool(result.get("ok")),
            "decl": result.get("decl"),
            "diagnostics": result.get("diagnostics", {"errors": [], "warnings": []}),
            "durationMs": result.get("durationMs", 0),
        }

    def run_backtest(
        self,
        source: str,
        *,
        symbol: str | None = None,
        timeframe: str = "1h",
        limit: int = 500,
        bars: dict[str, Any] | None = None,
        meta: dict[str, Any] | None = None,
        inputs: dict[str, Any] | None = None,
        capital: float | None = None,
        commission: dict[str, Any] | None = None,
        slippage: float | None = None,
        timeout_ms: int | None = None,
        owner_id: str | None = None,
        principal: Any = None,
    ) -> dict[str, Any]:
        if bars is not None:
            normalized_bars = agent_routes._normalize_pine_bars(bars)
        else:
            if not symbol:
                raise HTTPException(
                    422,
                    {
                        "code": "missing_bars_or_symbol",
                        "message": "Either bars or symbol must be provided for backtest.",
                    },
                )
            fetcher = self._get_candle_fetcher()
            fetched = fetcher(
                symbol,
                timeframe,
                limit=max(1, min(50000, int(limit))),
                before=None,
                principal=principal,
            )
            normalized_bars, _ = agent_routes._candles_to_bars(
                fetched.get("candles", [])
            )

        resolved_meta = dict(meta or {})
        if symbol and "ticker" not in resolved_meta:
            resolved_meta["ticker"] = symbol
        if "tfSeconds" not in resolved_meta:
            resolved_meta["tfSeconds"] = agent_routes._timeframe_to_seconds(timeframe)

        cli_payload: dict[str, Any] = {
            "mode": "backtest",
            "source": source,
            "bars": normalized_bars,
            "meta": resolved_meta,
        }
        if inputs is not None:
            cli_payload["inputs"] = inputs
        if capital is not None:
            cli_payload["capital"] = capital
        if commission is not None:
            cli_payload["commission"] = commission
        if slippage is not None:
            cli_payload["slippage"] = slippage
        if timeout_ms is not None:
            cli_payload["timeoutMs"] = timeout_ms

        result = self._run_headless(cli_payload, timeout_ms=timeout_ms)

        if owner_id:
            raw_owner = _raw_owner_id(owner_id)
            actor_type, actor_id = _actor_identity(owner_id, principal)
            metrics = (
                result.get("metrics") if isinstance(result.get("metrics"), dict) else {}
            )
            agent_proposals.record_audit(
                raw_owner,
                actor_type=actor_type,
                actor_id=actor_id,
                action="backtest.run",
                status="ok" if result.get("ok") else "error",
                request_summary={
                    "symbol": symbol or resolved_meta.get("ticker"),
                    "timeframe": timeframe,
                    "barCount": len(normalized_bars["t"]),
                },
                response_summary={
                    "ok": bool(result.get("ok")),
                    "timedOut": bool(result.get("timedOut")),
                    "totalTrades": metrics.get("totalTrades"),
                    "netProfit": metrics.get("netProfit"),
                },
            )
        return result

    # --- 4. Workspace Strategy Save -------------------------------------------

    def save_strategy(
        self,
        owner_id: str,
        name: str,
        source: str,
        *,
        workspace_id: str | None = None,
        strategy_id: str | None = None,
        inputs: dict[str, Any] | None = None,
        description: str = "",
        principal: Any = None,
    ) -> dict[str, Any]:
        clean_name = str(name or "").strip()
        if not clean_name:
            raise HTTPException(422, "Strategy name is required.")
        if not str(source or "").strip():
            raise HTTPException(422, "Strategy source is required.")

        ws_id = (workspace_id or "default").strip() or "default"
        strat_id = (strategy_id or f"strat_{uuid4().hex[:12]}").strip()
        saved_at = _now_iso()
        owner_key = _paper_owner_key(owner_id)
        raw_owner = _raw_owner_id(owner_id)
        actor_type, actor_id = _actor_identity(owner_id, principal)

        with agent_routes._strategy_connection() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute(
                """SELECT revision FROM agent_strategies
                WHERE owner_id=? AND workspace_id=? AND strategy_id=?""",
                (owner_key, ws_id, strat_id),
            ).fetchone()
            revision = (int(row["revision"]) + 1) if row else 1
            db.execute(
                """INSERT INTO agent_strategies(
                    owner_id, workspace_id, strategy_id, revision, name, source,
                    inputs, description, saved_at
                ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(owner_id, workspace_id, strategy_id) DO UPDATE SET
                    revision=excluded.revision,
                    name=excluded.name,
                    source=excluded.source,
                    inputs=excluded.inputs,
                    description=excluded.description,
                    saved_at=excluded.saved_at""",
                (
                    owner_key,
                    ws_id,
                    strat_id,
                    revision,
                    clean_name,
                    source,
                    json.dumps(inputs or {}, allow_nan=False),
                    str(description or ""),
                    saved_at,
                ),
            )

        response = {
            "workspaceId": ws_id,
            "strategyId": strat_id,
            "name": clean_name,
            "revision": revision,
            "savedAt": saved_at,
        }
        agent_proposals.record_audit(
            raw_owner,
            actor_type=actor_type,
            actor_id=actor_id,
            action="workspace.strategy.save",
            resource_id=strat_id,
            status="ok",
            request_summary={"workspaceId": ws_id, "name": clean_name},
            response_summary=response,
        )
        return response

    # --- 5. Portfolio Summary -------------------------------------------------

    def get_portfolio_summary(
        self,
        owner_id: str,
        principal: Any = None,
    ) -> dict[str, Any]:
        owner_key = _paper_owner_key(owner_id)
        raw_owner = _raw_owner_id(owner_id)
        quote_provider = self._get_quote_provider()

        with trading_connection() as db:
            book = read_book(db, owner_key)
            if book.get("positions") or book.get("orders"):
                try:
                    refresh_book(book, quote_provider)
                except Exception:
                    # Keep summary available even if live quote feed is offline.
                    pass

        floating = sum(
            float(item.get("unrealizedPnl", 0.0) or 0.0)
            for item in book.get("positions", [])
        )
        access = getattr(principal, "access", None) if principal is not None else None
        user_live = bool(access and getattr(access, "live_allowed", False))
        policy = agent_risk.get_policy(raw_owner).to_dict()
        pending = agent_proposals.list_proposals(
            raw_owner, status="pending", limit=200
        )
        trade_targets = (
            list(getattr(principal, "trade_targets", ()))
            if principal is not None
            else []
        )
        may_trade = getattr(principal, "may_trade", None)
        live_accounts = [
            {
                "instanceId": inst_id,
                "tradable": bool(may_trade(inst_id)) if callable(may_trade) else False,
            }
            for inst_id in trade_targets
        ]
        return {
            "mode": current_mode(owner_key, user_live),
            "paper": {
                "balance": book["balance"],
                "equity": book["balance"] + floating,
                "positions": book["positions"],
                "orders": book["orders"],
            },
            "liveAccounts": live_accounts,
            "riskPolicy": policy,
            "pendingProposalsCount": len(pending),
        }

    # --- 6. Paper Trading -----------------------------------------------------

    def place_paper_order(
        self,
        owner_id: str,
        payload: dict[str, Any],
        *,
        principal: Any = None,
    ) -> dict[str, Any]:
        raw_owner = _raw_owner_id(owner_id)
        owner_key = _paper_owner_key(owner_id)
        actor_type, actor_id = _actor_identity(owner_id, principal)

        order_data = dict(payload or {})
        if not order_data.get("requestId"):
            order_data["requestId"] = f"agt_{uuid4().hex[:16]}"
        body = agent_routes.PaperOrderBody(**order_data)

        policy = agent_risk.get_policy(raw_owner)
        open_positions_count, daily_drawdown_pct = agent_routes._paper_book_metrics(
            owner_key
        )

        risk_action = (
            "modify"
            if body.action
            in {"modify-position", "modify-order", "set-targets", "set-be-trigger"}
            else body.action
        )
        risk_payload: dict[str, Any] = {
            "action": risk_action,
            "symbol": body.symbol,
            "side": body.side,
            "kind": body.kind,
            "quantity": body.quantity,
            "price": body.price,
        }
        if "stopLoss" in body.model_fields_set or body.stopLoss is not None:
            risk_payload["stopLoss"] = body.stopLoss
        if "takeProfit" in body.model_fields_set or body.takeProfit is not None:
            risk_payload["takeProfit"] = body.takeProfit

        risk_check = agent_risk.evaluate_paper_order(
            policy,
            risk_payload,
            open_positions_count=open_positions_count,
            daily_drawdown_pct=daily_drawdown_pct,
        )
        if not risk_check["passed"]:
            agent_proposals.record_audit(
                raw_owner,
                actor_type=actor_type,
                actor_id=actor_id,
                action="paper.order",
                status="rejected",
                request_summary={
                    "requestId": body.requestId,
                    "action": body.action,
                    "symbol": body.symbol,
                    "quantity": body.quantity,
                },
                response_summary={
                    "code": agent_auth.AGENT_RISK_REJECTED,
                    "violations": risk_check["violations"],
                },
            )
            raise agent_auth.agent_http_error(
                422,
                agent_auth.AGENT_RISK_REJECTED,
                "Paper order rejected by Risk Gate.",
                violations=risk_check["violations"],
            )

        ticket_int: int | None = None
        if body.ticket is not None:
            try:
                ticket_int = int(body.ticket)
            except (TypeError, ValueError) as error:
                raise HTTPException(
                    422, "ticket must be a positive integer."
                ) from error

        quote_provider = self._get_quote_provider()
        with trading_connection() as db:
            db.execute("BEGIN IMMEDIATE")
            book = read_book(db, owner_key)
            ticket_str = str(ticket_int) if ticket_int is not None else ""
            resolved_action = body.action
            if resolved_action == "modify":
                if any(entry["id"] == ticket_str for entry in book["positions"]):
                    resolved_action = "modify-position"
                elif any(entry["id"] == ticket_str for entry in book["orders"]):
                    resolved_action = "modify-order"
                else:
                    resolved_action = "modify-position"

            trade_kwargs: dict[str, Any] = {
                "requestId": body.requestId,
                "login": 1,
                "server": "ZoneTrading Paper",
                "action": resolved_action,
                "symbol": body.symbol,
                "side": body.side,
                "kind": body.kind,
                "ticket": ticket_int,
                "quantity": body.quantity,
                "price": body.price,
                "targets": body.targets,
                "breakEvenTrigger": body.breakEvenTrigger,
                "group": body.group,
            }
            if "stopLoss" in body.model_fields_set:
                trade_kwargs["stopLoss"] = body.stopLoss
            if "takeProfit" in body.model_fields_set:
                trade_kwargs["takeProfit"] = body.takeProfit
            trade_input = TradeInput(**trade_kwargs)

            item = next(
                (
                    entry
                    for entry in book["positions"] + book["orders"]
                    if entry["id"] == ticket_str
                ),
                None,
            )
            symbol = (
                body.symbol
                if body.action == "place"
                else (item["symbolName"] if item else body.symbol)
            )
            if not symbol:
                raise HTTPException(404, "Choose a valid paper instrument or ticket.")
            quote, instrument = quote_provider(symbol)
            refresh_book(book, quote_provider)
            receipt = execute_paper(book, trade_input, quote, instrument)
            write_book(db, owner_key, book)

        floating = sum(
            float(pos.get("unrealizedPnl", 0.0) or 0.0) for pos in book["positions"]
        )
        agent_proposals.record_audit(
            raw_owner,
            actor_type=actor_type,
            actor_id=actor_id,
            action="paper.order",
            resource_id=str(receipt["order"]),
            status="ok",
            request_summary={
                "requestId": body.requestId,
                "action": body.action,
                "symbol": symbol,
                "side": body.side,
                "kind": body.kind,
                "quantity": body.quantity,
            },
            response_summary={
                "order": receipt["order"],
                "price": receipt["price"],
                "volume": receipt["volume"],
                "mode": "paper",
            },
        )
        return {
            "receipt": receipt,
            "order": receipt["order"],
            "deal": receipt["deal"],
            "volume": receipt["volume"],
            "price": receipt["price"],
            "mode": "paper",
            "balance": book["balance"],
            "equity": book["balance"] + floating,
            "positions": book["positions"],
            "orders": book["orders"],
        }

    # --- 7. Human-in-the-Loop Proposals (NEVER executes live orders) ----------

    def propose_live_order(
        self,
        owner_id: str,
        payload: dict[str, Any],
        *,
        principal: Any = None,
    ) -> dict[str, Any]:
        raw_owner = _raw_owner_id(owner_id)
        owner_key = _paper_owner_key(owner_id)
        actor_type, _actor_id = _actor_identity(owner_id, principal)
        token_id = (
            getattr(principal, "agent_token_id", None)
            if principal is not None
            else None
        )
        open_positions_count, daily_drawdown_pct = agent_routes._paper_book_metrics(
            owner_key
        )

        data = dict(payload or {})
        order_payload = (
            dict(data["payload"])
            if isinstance(data.get("payload"), dict)
            else {
                k: v
                for k, v in data.items()
                if k not in {"title", "rationale", "expiresInMinutes"}
            }
        )
        symbol = str(order_payload.get("symbol") or "UNKNOWN")
        side = str(order_payload.get("side") or "").upper()
        title = str(
            data.get("title") or f"Live {side} {symbol}".strip()
        ).strip()
        rationale = str(data.get("rationale") or "")
        expires_in_minutes = int(
            data.get("expiresInMinutes", agent_proposals.DEFAULT_EXPIRES_IN_MINUTES)
        )

        return agent_proposals.create_proposal(
            raw_owner,
            kind="live_order",
            title=title,
            rationale=rationale,
            payload=order_payload,
            token_id=token_id,
            actor_type=actor_type,
            expires_in_minutes=expires_in_minutes,
            open_positions_count=open_positions_count,
            daily_drawdown_pct=daily_drawdown_pct,
        )

    def propose_portfolio_adjustment(
        self,
        owner_id: str,
        payload: dict[str, Any],
        *,
        principal: Any = None,
    ) -> dict[str, Any]:
        raw_owner = _raw_owner_id(owner_id)
        owner_key = _paper_owner_key(owner_id)
        actor_type, _actor_id = _actor_identity(owner_id, principal)
        token_id = (
            getattr(principal, "agent_token_id", None)
            if principal is not None
            else None
        )
        open_positions_count, daily_drawdown_pct = agent_routes._paper_book_metrics(
            owner_key
        )

        data = dict(payload or {})
        adj_payload = (
            dict(data["payload"])
            if isinstance(data.get("payload"), dict)
            else {
                k: v
                for k, v in data.items()
                if k not in {"title", "rationale", "expiresInMinutes"}
            }
        )
        action = str(adj_payload.get("action") or "adjustment")
        title = str(
            data.get("title") or f"Portfolio adjustment: {action}"
        ).strip()
        rationale = str(data.get("rationale") or "")
        expires_in_minutes = int(
            data.get("expiresInMinutes", agent_proposals.DEFAULT_EXPIRES_IN_MINUTES)
        )

        return agent_proposals.create_proposal(
            raw_owner,
            kind="portfolio_adjustment",
            title=title,
            rationale=rationale,
            payload=adj_payload,
            token_id=token_id,
            actor_type=actor_type,
            expires_in_minutes=expires_in_minutes,
            open_positions_count=open_positions_count,
            daily_drawdown_pct=daily_drawdown_pct,
        )
