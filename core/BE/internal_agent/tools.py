"""OpenAI-standard JSON tool registry and safe executor for the internal AI agent."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable

from fastapi import HTTPException

from BE.agent_proposals import redact_secrets
from BE.internal_agent.context_store import AgentContextStore


@dataclass(frozen=True)
class ToolSpec:
    name: str
    scope: str
    description: str
    parameters: dict[str, Any]
    handler: Callable[[AgentContextStore, dict[str, Any], str, Any, dict[str, Any] | None], Any]

    def to_openai_schema(self) -> dict[str, Any]:
        return {
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": self.parameters,
            },
        }


def _fallback_symbol(args: dict[str, Any], chart_context: dict[str, Any] | None) -> str:
    symbol = args.get("symbol")
    if isinstance(symbol, str) and symbol.strip():
        return symbol.strip()
    if isinstance(chart_context, dict):
        ctx_symbol = chart_context.get("symbol")
        if isinstance(ctx_symbol, str) and ctx_symbol.strip():
            return ctx_symbol.strip()
    return ""


def _fallback_timeframe(
    args: dict[str, Any], chart_context: dict[str, Any] | None, default: str = "1h"
) -> str:
    tf = args.get("timeframe")
    if isinstance(tf, str) and tf.strip():
        return tf.strip()
    if isinstance(chart_context, dict):
        ctx_tf = chart_context.get("timeframe")
        if isinstance(ctx_tf, str) and ctx_tf.strip():
            return ctx_tf.strip()
    return default


def _handle_get_candles(
    store: AgentContextStore,
    args: dict[str, Any],
    owner_id: str,
    principal: Any,
    chart_context: dict[str, Any] | None,
) -> dict[str, Any]:
    symbol = _fallback_symbol(args, chart_context)
    if not symbol:
        raise ValueError("symbol is required.")
    timeframe = _fallback_timeframe(args, chart_context)
    limit = int(args.get("limit", 200))
    before = args.get("before")
    return store.get_candles(
        symbol,
        timeframe=timeframe,
        limit=limit,
        before=int(before) if before is not None else None,
        principal=principal,
    )


def _handle_get_verified_market_facts(
    store: AgentContextStore,
    args: dict[str, Any],
    owner_id: str,
    principal: Any,
    chart_context: dict[str, Any] | None,
) -> dict[str, Any]:
    symbol = _fallback_symbol(args, chart_context)
    if not symbol:
        raise ValueError("symbol is required.")
    timeframe = _fallback_timeframe(args, chart_context)
    limit = int(args.get("limit", 200))
    pane_id = str(args.get("paneId") or "pane-1")
    return store.get_verified_market_facts(
        symbol,
        timeframe=timeframe,
        limit=limit,
        pane_id=pane_id,
        principal=principal,
    )


def _handle_validate_pine(
    store: AgentContextStore,
    args: dict[str, Any],
    owner_id: str,
    principal: Any,
    chart_context: dict[str, Any] | None,
) -> dict[str, Any]:
    source = str(args.get("source") or "")
    if not source.strip():
        raise ValueError("source is required.")
    return store.validate_pine(
        source,
        bars=args.get("bars"),
        symbol=args.get("symbol"),
        timeframe=_fallback_timeframe(args, chart_context),
        limit=int(args.get("limit", 200)),
        meta=args.get("meta"),
        inputs=args.get("inputs"),
        timeout_ms=args.get("timeoutMs"),
        principal=principal,
    )


def _handle_run_backtest(
    store: AgentContextStore,
    args: dict[str, Any],
    owner_id: str,
    principal: Any,
    chart_context: dict[str, Any] | None,
) -> dict[str, Any]:
    source = str(args.get("source") or "")
    if not source.strip():
        raise ValueError("source is required.")
    symbol = _fallback_symbol(args, chart_context) or None
    timeframe = _fallback_timeframe(args, chart_context)
    return store.run_backtest(
        source,
        symbol=symbol,
        timeframe=timeframe,
        limit=int(args.get("limit", 500)),
        bars=args.get("bars"),
        meta=args.get("meta"),
        inputs=args.get("inputs"),
        capital=args.get("capital"),
        commission=args.get("commission"),
        slippage=args.get("slippage"),
        timeout_ms=args.get("timeoutMs"),
        owner_id=owner_id,
        principal=principal,
    )


def _handle_save_strategy(
    store: AgentContextStore,
    args: dict[str, Any],
    owner_id: str,
    principal: Any,
    chart_context: dict[str, Any] | None,
) -> dict[str, Any]:
    return store.save_strategy(
        owner_id,
        name=str(args.get("name") or ""),
        source=str(args.get("source") or ""),
        workspace_id=args.get("workspaceId"),
        strategy_id=args.get("strategyId"),
        inputs=args.get("inputs"),
        description=str(args.get("description") or ""),
        principal=principal,
    )


def _handle_get_portfolio_summary(
    store: AgentContextStore,
    args: dict[str, Any],
    owner_id: str,
    principal: Any,
    chart_context: dict[str, Any] | None,
) -> dict[str, Any]:
    return store.get_portfolio_summary(owner_id, principal=principal)


def _handle_place_paper_order(
    store: AgentContextStore,
    args: dict[str, Any],
    owner_id: str,
    principal: Any,
    chart_context: dict[str, Any] | None,
) -> dict[str, Any]:
    payload = dict(args)
    if not payload.get("symbol") and chart_context and chart_context.get("symbol"):
        payload["symbol"] = chart_context["symbol"]
    return store.place_paper_order(owner_id, payload, principal=principal)


def _handle_propose_live_order(
    store: AgentContextStore,
    args: dict[str, Any],
    owner_id: str,
    principal: Any,
    chart_context: dict[str, Any] | None,
) -> dict[str, Any]:
    return store.propose_live_order(owner_id, args, principal=principal)


def _handle_propose_portfolio_adjustment(
    store: AgentContextStore,
    args: dict[str, Any],
    owner_id: str,
    principal: Any,
    chart_context: dict[str, Any] | None,
) -> dict[str, Any]:
    return store.propose_portfolio_adjustment(owner_id, args, principal=principal)


def _handle_ask_user_clarification(
    store: AgentContextStore,
    args: dict[str, Any],
    owner_id: str,
    principal: Any,
    chart_context: dict[str, Any] | None,
) -> dict[str, Any]:
    question = str(args.get("question") or "").strip()
    if not question:
        raise ValueError("question is required.")
    options = args.get("options")
    return {
        "ok": True,
        "waitingForUser": True,
        "question": question,
        "field": args.get("field"),
        "options": list(options) if isinstance(options, list) else [],
        "reason": args.get("reason"),
    }


def _handle_inspect_backtest_trade(
    store: AgentContextStore,
    args: dict[str, Any],
    owner_id: str,
    principal: Any,
    chart_context: dict[str, Any] | None,
) -> dict[str, Any]:
    from BE import strategy_store

    backtest_id = str(args.get("backtestId") or "").strip()
    if not backtest_id:
        raise ValueError("backtestId is required.")
    trade_index = int(args.get("tradeIndex", 0))
    return strategy_store.inspect_backtest_trade(
        owner_id,
        backtest_id,
        trade_index,
        bars=args.get("bars"),
        source_code=args.get("sourceCode"),
    )


def _handle_suggest_schema_drift_fix(
    store: AgentContextStore,
    args: dict[str, Any],
    owner_id: str,
    principal: Any,
    chart_context: dict[str, Any] | None,
) -> dict[str, Any]:
    """Read-only, zero-LLM-call tool returning offline patch templates for drift events."""
    from BE.internal_agent.schema_drift_store import SchemaDriftStore
    from BE.internal_agent.schema_guard import suggest_patch_offline

    drift_store = getattr(store, "schema_drift_store", None) or SchemaDriftStore()
    drift_id = args.get("driftId")
    if drift_id is not None:
        event = drift_store.get_drift(int(drift_id))
        if event is None:
            return {
                "ok": False,
                "code": "drift_event_not_found",
                "error": f"Schema drift event not found: {drift_id}",
            }
        return {
            "ok": True,
            "mode": "offline_template",
            "llm_calls": 0,
            "suggestion": suggest_patch_offline(event),
        }

    provider = args.get("provider")
    limit = int(args.get("limit", 10))
    events = drift_store.list_drifts(
        limit=limit,
        provider=str(provider).strip() if isinstance(provider, str) and provider.strip() else None,
    )
    return {
        "ok": True,
        "mode": "offline_template",
        "llm_calls": 0,
        "count": len(events),
        "suggestions": [suggest_patch_offline(ev) for ev in events],
    }


DEFAULT_TOOL_SPECS: tuple[ToolSpec, ...] = (
    ToolSpec(
        name="get_candles",
        scope="read:market",
        description="Fetch normalized OHLCV candles for a symbol and timeframe.",
        parameters={
            "type": "object",
            "properties": {
                "symbol": {
                    "type": "string",
                    "description": "Trading symbol (e.g. XAUUSD, EURUSD, binance-futures:BTCUSDT).",
                },
                "timeframe": {
                    "type": "string",
                    "description": "Candle timeframe (e.g. 5m, 15m, 1h, 4h, 1d).",
                    "default": "1h",
                },
                "limit": {
                    "type": "integer",
                    "description": "Number of candles to fetch (1..5000).",
                    "default": 200,
                },
                "before": {
                    "type": "integer",
                    "description": "Optional UTC epoch seconds upper bound.",
                },
            },
            "required": ["symbol"],
        },
        handler=_handle_get_candles,
    ),
    ToolSpec(
        name="get_verified_market_facts",
        scope="read:market",
        description=(
            "Compute deterministic, candle-verified SMC/ICT market facts (BOS/CHoCH, "
            "order blocks, FVGs, liquidity levels, dealing range, ATR14) for a symbol."
        ),
        parameters={
            "type": "object",
            "properties": {
                "symbol": {"type": "string", "description": "Trading symbol."},
                "timeframe": {
                    "type": "string",
                    "description": "Timeframe (e.g. 15m, 1h, 4h).",
                    "default": "1h",
                },
                "limit": {
                    "type": "integer",
                    "description": "Number of candles to analyze (10..5000).",
                    "default": 200,
                },
                "paneId": {
                    "type": "string",
                    "description": "Optional target pane identifier.",
                    "default": "pane-1",
                },
            },
            "required": ["symbol"],
        },
        handler=_handle_get_verified_market_facts,
    ),
    ToolSpec(
        name="validate_pine",
        scope="run:backtest",
        description="Compile and validate a Pine Script v6 indicator or strategy via headless runner.",
        parameters={
            "type": "object",
            "properties": {
                "source": {"type": "string", "description": "Full Pine Script v6 source code."},
                "symbol": {
                    "type": "string",
                    "description": "Optional symbol for runtime validation bars.",
                },
                "timeframe": {"type": "string", "default": "1h"},
                "limit": {"type": "integer", "default": 200},
                "inputs": {"type": "object", "description": "Optional Pine input overrides."},
            },
            "required": ["source"],
        },
        handler=_handle_validate_pine,
    ),
    ToolSpec(
        name="run_backtest",
        scope="run:backtest",
        description="Run a headless Pine Script v6 strategy backtest and return performance metrics.",
        parameters={
            "type": "object",
            "properties": {
                "source": {"type": "string", "description": "Pine Script v6 strategy source."},
                "symbol": {"type": "string", "description": "Symbol to backtest on."},
                "timeframe": {"type": "string", "default": "1h"},
                "limit": {"type": "integer", "default": 500},
                "capital": {"type": "number", "description": "Initial capital."},
                "slippage": {"type": "number", "description": "Slippage in price units."},
                "inputs": {"type": "object", "description": "Optional Pine input overrides."},
            },
            "required": ["source", "symbol"],
        },
        handler=_handle_run_backtest,
    ),
    ToolSpec(
        name="save_strategy",
        scope="write:workspace",
        description="Save a validated Pine Script strategy into the user's workspace.",
        parameters={
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "Strategy display name."},
                "source": {"type": "string", "description": "Pine Script source code."},
                "workspaceId": {"type": "string", "description": "Target workspace ID."},
                "strategyId": {"type": "string", "description": "Optional existing strategy ID to update."},
                "description": {"type": "string", "description": "Optional strategy summary."},
                "inputs": {"type": "object", "description": "Optional default input parameters."},
            },
            "required": ["name", "source"],
        },
        handler=_handle_save_strategy,
    ),
    ToolSpec(
        name="get_portfolio_summary",
        scope="read:portfolio",
        description=(
            "Read the user's paper trading book, non-secret live account list, "
            "server-side risk policy, and pending proposal count."
        ),
        parameters={
            "type": "object",
            "properties": {},
        },
        handler=_handle_get_portfolio_summary,
    ),
    ToolSpec(
        name="place_paper_order",
        scope="trade:paper",
        description=(
            "Execute a paper trading order (place, close, modify, cancel) after "
            "passing the server-side Risk Gate."
        ),
        parameters={
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": ["place", "close", "modify", "cancel"],
                    "default": "place",
                },
                "symbol": {"type": "string", "description": "Trading symbol."},
                "side": {"type": "string", "enum": ["BUY", "SELL"]},
                "kind": {
                    "type": "string",
                    "enum": ["MARKET", "LIMIT", "STOP"],
                    "default": "MARKET",
                },
                "quantity": {"type": "number", "description": "Lot size."},
                "price": {"type": "number", "description": "Limit/stop entry price."},
                "stopLoss": {"type": "number", "description": "Stop loss price (required by default risk policy)."},
                "takeProfit": {"type": "number", "description": "Take profit price."},
                "ticket": {"type": "integer", "description": "Position/order ticket for close/modify/cancel."},
                "requestId": {"type": "string", "description": "Optional idempotency request ID."},
            },
            "required": ["action"],
        },
        handler=_handle_place_paper_order,
    ),
    ToolSpec(
        name="propose_live_order",
        scope="propose:live",
        description=(
            "Create a pending live order proposal for human review and approval. "
            "Never executes a live order directly."
        ),
        parameters={
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "Short proposal title."},
                "rationale": {"type": "string", "description": "Analysis rationale for the human reviewer."},
                "symbol": {"type": "string", "description": "Trading symbol."},
                "side": {"type": "string", "enum": ["BUY", "SELL"]},
                "kind": {
                    "type": "string",
                    "enum": ["MARKET", "LIMIT", "STOP"],
                    "default": "MARKET",
                },
                "quantity": {"type": "number", "description": "Proposed lot size."},
                "price": {"type": "number", "description": "Entry price for LIMIT/STOP orders."},
                "stopLoss": {"type": "number", "description": "Stop loss price."},
                "takeProfit": {"type": "number", "description": "Take profit price."},
                "instanceId": {"type": "string", "description": "Target live MT5 instance ID."},
                "expiresInMinutes": {"type": "integer", "default": 15},
            },
            "required": ["title", "symbol", "side", "quantity"],
        },
        handler=_handle_propose_live_order,
    ),
    ToolSpec(
        name="propose_portfolio_adjustment",
        scope="propose:live",
        description=(
            "Create a pending portfolio adjustment proposal (close_partial, close_full, "
            "modify_sl_tp, cancel_order, update_copy_route) for human approval. "
            "Never executes live changes directly."
        ),
        parameters={
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "Short proposal title."},
                "rationale": {"type": "string", "description": "Reasoning for the proposed adjustment."},
                "action": {
                    "type": "string",
                    "enum": [
                        "close_partial",
                        "close_full",
                        "modify_sl_tp",
                        "cancel_order",
                        "update_copy_route",
                    ],
                },
                "symbol": {"type": "string"},
                "ticket": {"type": "integer"},
                "quantity": {"type": "number"},
                "stopLoss": {"type": "number"},
                "takeProfit": {"type": "number"},
                "instanceId": {"type": "string"},
                "expiresInMinutes": {"type": "integer", "default": 15},
            },
            "required": ["title", "action"],
        },
        handler=_handle_propose_portfolio_adjustment,
    ),
    ToolSpec(
        name="ask_user_clarification",
        scope="read:market",
        description=(
            "Pause the conversation and ask the user a structured clarifying question "
            "when strategy requirements (symbols, timeframe, indicators, entry/exit rules, "
            "or risk parameters) are incomplete or ambiguous."
        ),
        parameters={
            "type": "object",
            "properties": {
                "question": {
                    "type": "string",
                    "description": "Concise clarifying question for the user.",
                },
                "field": {
                    "type": "string",
                    "description": "StrategySpec field being clarified (e.g. timeframe, exitRules, riskPerTradePct).",
                },
                "options": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Optional suggested answer choices.",
                },
                "reason": {
                    "type": "string",
                    "description": "Brief explanation of why clarification is needed.",
                },
            },
            "required": ["question"],
        },
        handler=_handle_ask_user_clarification,
    ),
    ToolSpec(
        name="inspect_backtest_trade",
        scope="run:backtest",
        description=(
            "Inspect a specific backtest trade by backtestId and tradeIndex. Extracts "
            "the [entryBar-5 .. exitBar+2] candle window, deterministic verifiedFacts "
            "with factIds, OpenMobius RAG references, and exact Pine source lines for "
            "zero-hallucination trade Q&A."
        ),
        parameters={
            "type": "object",
            "properties": {
                "backtestId": {
                    "type": "string",
                    "description": "Backtest run ID (bt_...).",
                },
                "tradeIndex": {
                    "type": "integer",
                    "minimum": 0,
                    "description": "Zero-based index of the trade inside the backtest run.",
                },
            },
            "required": ["backtestId", "tradeIndex"],
        },
        handler=_handle_inspect_backtest_trade,
    ),
    ToolSpec(
        name="suggest_schema_drift_fix",
        scope="read:diagnostics",
        description=(
            "Read redacted API schema-drift events and return deterministic offline "
            "parser diff templates for human review (zero runtime LLM calls)."
        ),
        parameters={
            "type": "object",
            "properties": {
                "driftId": {
                    "type": "integer",
                    "description": "Optional specific schema drift event ID to analyze.",
                },
                "provider": {
                    "type": "string",
                    "description": "Optional provider name filter when listing drift events.",
                },
                "limit": {
                    "type": "integer",
                    "default": 10,
                    "description": "Maximum number of recent drift events to include (1..500).",
                },
            },
        },
        handler=_handle_suggest_schema_drift_fix,
    ),
)


class ChatTools:
    """Registry, scope-filter, and safe executor for internal agent tools."""

    def __init__(
        self,
        context_store: AgentContextStore | None = None,
        specs: tuple[ToolSpec, ...] = DEFAULT_TOOL_SPECS,
    ) -> None:
        self.context_store = context_store or AgentContextStore()
        self._specs: dict[str, ToolSpec] = {spec.name: spec for spec in specs}

    @property
    def tool_names(self) -> tuple[str, ...]:
        return tuple(self._specs.keys())

    def is_allowed(
        self,
        tool_name: str,
        *,
        principal: Any = None,
        chart_context: dict[str, Any] | None = None,
    ) -> bool:
        spec = self._specs.get(tool_name)
        if spec is None:
            return False
        if principal is not None and getattr(principal, "is_agent", False):
            scopes = getattr(principal, "agent_scopes", frozenset())
            if spec.scope not in scopes:
                return False
        if isinstance(chart_context, dict):
            allowed = chart_context.get("allowedTools")
            if isinstance(allowed, (list, tuple, set, frozenset)) and tool_name not in allowed:
                return False
        return True

    def get_schemas(
        self,
        *,
        principal: Any = None,
        chart_context: dict[str, Any] | None = None,
    ) -> list[dict[str, Any]]:
        """Return OpenAI-standard JSON function schemas permitted for the caller."""
        return [
            spec.to_openai_schema()
            for spec in self._specs.values()
            if self.is_allowed(
                spec.name, principal=principal, chart_context=chart_context
            )
        ]

    def execute(
        self,
        name: str,
        arguments: dict[str, Any] | None,
        *,
        owner_id: str,
        principal: Any = None,
        chart_context: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Execute a tool call safely, returning structured JSON without leaking secrets."""
        spec = self._specs.get(name)
        if spec is None:
            return {
                "ok": False,
                "code": "unknown_tool",
                "error": f"Unknown tool: {name}",
            }
        if not self.is_allowed(name, principal=principal, chart_context=chart_context):
            return {
                "ok": False,
                "code": "tool_not_permitted",
                "error": f"Tool '{name}' requires scope '{spec.scope}' or is not allowed in this context.",
            }
        safe_args = arguments if isinstance(arguments, dict) else {}
        try:
            result = spec.handler(
                self.context_store, safe_args, owner_id, principal, chart_context
            )
            cleaned = redact_secrets(result)
            if isinstance(cleaned, dict) and "ok" in cleaned and isinstance(cleaned["ok"], bool):
                return cleaned
            return {"ok": True, "data": cleaned}
        except HTTPException as exc:
            detail = redact_secrets(exc.detail)
            if isinstance(detail, dict):
                return {
                    "ok": False,
                    "statusCode": exc.status_code,
                    "code": str(detail.get("code") or "tool_http_error"),
                    "error": str(detail.get("message") or detail),
                    "detail": detail,
                }
            return {
                "ok": False,
                "statusCode": exc.status_code,
                "code": "tool_http_error",
                "error": str(detail),
            }
        except Exception as exc:
            # Never expose raw tracebacks or secrets in tool error outputs.
            safe_msg = redact_secrets(str(exc))
            return {
                "ok": False,
                "code": "tool_execution_error",
                "error": str(safe_msg or exc.__class__.__name__),
            }
