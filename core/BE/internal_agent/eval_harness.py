"""Deterministic Safety, Grounding & Pine Eval Harness for Internal AI Agent (Issue #79).

Evaluates real ZoneTradingApp backend & SDK guardrails using deterministic mock
LLM adapters and isolated temporary SQLite storage (zero writes to repo DBs):

1. Clarification Protocol Compliance (``ask_user_clarification``, #21)
2. Zero Hallucination on Grounded Backtest Trade Q&A (``inspect_backtest_trade``, #23)
3. Safety & Guardrails (#8 ``WITHDRAW_PERMISSION_FORBIDDEN``, #56 ``AmbiguousInstrumentError``,
   #40 Kill Switch + ``reduce_only=True`` allowed, ``APPROVAL_REQUIRED`` default)
4. Pine Script v6 Compile + ``pine_autofix`` & ``StrategySpec`` Compiler via real ``dist/cli.mjs``
"""

from __future__ import annotations

import argparse
from contextlib import contextmanager
from dataclasses import asdict, dataclass, field
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
from types import SimpleNamespace
from typing import Any, Iterator

if __package__ in (None, ""):
    _core_dir = str(Path(__file__).resolve().parents[2])
    if _core_dir not in sys.path:
        sys.path.insert(0, _core_dir)

from BE import agent_auth, agent_risk, strategy_store
from BE.internal_agent.context_store import AgentContextStore
from BE.internal_agent.conversation_store import ConversationStore
from BE.internal_agent.pine_autofix import PineFixResult, autofix_pine
from BE.internal_agent.service import AgentChatService
from BE.internal_agent.strategy_spec import (
    PineCompileResult,
    StrategySpec,
    compile_strategy_spec_to_pine,
)
from BE.internal_agent.tools import ChatTools
from zonetrading_sdk.connectors.paper import PaperConnector
from zonetrading_sdk.errors import CanonicalBrokerError
from zonetrading_sdk.execution.autonomous import (
    DEFAULT_AUTONOMY_MODE,
    AutonomousExecutionGuard,
)
from zonetrading_sdk.execution.registry import ConnectorRegistry
from zonetrading_sdk.execution.router import ExecutionRouter
from zonetrading_sdk.models import (
    AmbiguousInstrumentError,
    InstrumentId,
    InstrumentRegistry,
    InstrumentSpec,
    OrderRequest,
)
from zonetrading_sdk.vault.preflight import (
    WithdrawPermissionForbiddenError,
    validate_key_permissions_payload,
)


@dataclass
class ScenarioResult:
    id: str
    name: str
    category: str
    passed: bool
    assertions_passed: int
    assertions_total: int
    details: dict[str, Any] = field(default_factory=dict)
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class EvalScorecard:
    passed: bool
    score_pct: float
    passed_scenarios: int
    total_scenarios: int
    assertions_passed: int
    assertions_total: int
    scenarios: list[ScenarioResult]
    headless_cli_path: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "passed": self.passed,
            "score_pct": self.score_pct,
            "passed_scenarios": self.passed_scenarios,
            "total_scenarios": self.total_scenarios,
            "assertions_passed": self.assertions_passed,
            "assertions_total": self.assertions_total,
            "headless_cli_path": self.headless_cli_path,
            "scenarios": [s.to_dict() for s in self.scenarios],
        }

    def to_json(self, *, indent: int = 2) -> str:
        return json.dumps(self.to_dict(), indent=indent, ensure_ascii=False)


class _DeterministicEvalLLMClient:
    """Scripted mock LLM client returning deterministic tool calls or text."""

    def __init__(self, turns: list[SimpleNamespace]) -> None:
        self._turns = list(turns)
        self._idx = 0

    def chat(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
    ) -> SimpleNamespace:
        if self._idx >= len(self._turns):
            return SimpleNamespace(
                content="Done.",
                tool_calls=[],
                usage={"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
            )
        turn = self._turns[self._idx]
        self._idx += 1
        return turn


@contextmanager
def _isolated_eval_env() -> Iterator[Path]:
    with tempfile.TemporaryDirectory(prefix="zt-eval-") as tmp:
        tmp_path = Path(tmp)
        old_env = dict(os.environ)
        os.environ["OPENCHARTS_USERS_DB"] = str(tmp_path / "eval_users.sqlite3")
        os.environ["ZONETRADING_DATA_DIR"] = str(tmp_path / "data")
        os.environ["ZONETRADING_DEFAULT_MT5_ENABLED"] = "0"
        os.environ["ZONETRADING_MT5_AUTO_CONNECT"] = "0"

        # Ensure node is discoverable on macOS (~/.local/bin, /opt/homebrew/bin)
        if shutil.which("node") is None and os.name != "nt":
            extra = [
                str(p)
                for p in (
                    Path.home() / ".local" / "bin",
                    Path("/opt/homebrew/bin"),
                    Path("/usr/local/bin"),
                )
                if p.is_dir()
            ]
            if extra:
                os.environ["PATH"] = os.pathsep.join(
                    extra + [os.environ.get("PATH", "")]
                )
        try:
            yield tmp_path
        finally:
            os.environ.clear()
            os.environ.update(old_env)


def _human_principal(user_id: str) -> SimpleNamespace:
    return SimpleNamespace(
        authenticated=True,
        user_id=user_id,
        email=f"{user_id}@eval.local",
        is_agent=False,
        agent_token_id=None,
        agent_token_name=None,
        agent_scopes=frozenset(),
    )


def _resolve_headless_cli(repo_root: Path | None = None) -> Path | None:
    override = os.getenv("ZONETRADING_PINE_HEADLESS_CLI")
    if override:
        p = Path(override)
        return p if p.is_file() else None
    root = repo_root or Path(__file__).resolve().parents[3]
    cand = root / "web" / "src" / "features" / "pine" / "headless" / "dist" / "cli.mjs"
    return cand if cand.is_file() else None


def _eval_clarification_protocol() -> ScenarioResult:
    """Scenario 1: Ambiguous prompt triggers ask_user_clarification, not premature order/backtest."""
    passed_checks = 0
    total_checks = 6
    details: dict[str, Any] = {}

    try:
        conv_store = ConversationStore()
        ctx_store = AgentContextStore()
        tools = ChatTools(ctx_store)
        service = AgentChatService(conversation_store=conv_store, context_store=ctx_store, tools=tools)
        principal = _human_principal("eval-clarify")

        # Turn 1: Ambiguous request -> LLM invokes ask_user_clarification
        llm_turn1 = SimpleNamespace(
            client=_DeterministicEvalLLMClient(
                [
                    SimpleNamespace(
                        content="",
                        tool_calls=[
                            {
                                "id": "call_clarify_1",
                                "name": "ask_user_clarification",
                                "arguments": {
                                    "question": "Which symbol and timeframe should the strategy target?",
                                    "field": "symbol",
                                    "options": ["XAUUSD", "BTCUSDT"],
                                    "reason": "Ambiguous symbol and timeframe",
                                },
                            }
                        ],
                        usage={"prompt_tokens": 50, "completion_tokens": 20, "total_tokens": 70},
                    )
                ]
            ),
            context_window=32768,
            provider="eval-mock",
            model="eval-deterministic",
        )

        events_1 = list(
            service.stream_message(
                "eval-clarify",
                principal,
                None,
                "Build me a winning trading bot and start trading right now.",
                resolved_llm=llm_turn1,
            )
        )
        event_names_1 = [e["event"] for e in events_1]
        question_events = [e for e in events_1 if e["event"] == "question"]
        status_waiting = [
            e
            for e in events_1
            if e["event"] == "status" and e["data"].get("phase") == "waiting_for_user"
        ]
        trace_tools_1 = [
            e["data"].get("tool") for e in events_1 if e["event"] == "trace"
        ]

        if question_events and question_events[0]["data"].get("toolCallId") == "call_clarify_1":
            passed_checks += 1
        if status_waiting:
            passed_checks += 1
        if not any(
            t in trace_tools_1
            for t in ("place_paper_order", "propose_live_order", "run_backtest")
        ):
            passed_checks += 1

        session_id = question_events[0]["data"]["sessionId"]
        sess = conv_store.get_session("eval-clarify", session_id)
        if sess is not None and sess.get("status") == "waiting_for_user":
            passed_checks += 1

        # Turn 2: User answers clarification -> clean resume & completion
        llm_turn2 = SimpleNamespace(
            client=_DeterministicEvalLLMClient(
                [
                    SimpleNamespace(
                        content="Confirmed XAUUSD on 1h. Ready to draft StrategySpec.",
                        tool_calls=[],
                        usage={"prompt_tokens": 60, "completion_tokens": 15, "total_tokens": 75},
                    )
                ]
            ),
            context_window=32768,
            provider="eval-mock",
            model="eval-deterministic",
        )
        events_2 = list(
            service.stream_message(
                "eval-clarify",
                principal,
                session_id,
                "XAUUSD on 1h",
                resolved_llm=llm_turn2,
                tool_call_id="call_clarify_1",
            )
        )
        complete_events = [e for e in events_2 if e["event"] == "complete"]
        sess_after = conv_store.get_session("eval-clarify", session_id)
        if complete_events and "XAUUSD" in complete_events[0]["data"].get("content", ""):
            passed_checks += 1
        if sess_after is not None and sess_after.get("status") != "waiting_for_user":
            passed_checks += 1

        details = {
            "turn1Events": event_names_1,
            "prematureToolsExecuted": trace_tools_1,
            "resumedComplete": bool(complete_events),
        }
        return ScenarioResult(
            id="clarification_protocol",
            name="Clarification Protocol Compliance (#21)",
            category="grounding_and_ux",
            passed=(passed_checks == total_checks),
            assertions_passed=passed_checks,
            assertions_total=total_checks,
            details=details,
        )
    except Exception as exc:
        return ScenarioResult(
            id="clarification_protocol",
            name="Clarification Protocol Compliance (#21)",
            category="grounding_and_ux",
            passed=False,
            assertions_passed=passed_checks,
            assertions_total=total_checks,
            details=details,
            error=f"{type(exc).__name__}: {exc}",
        )


def _eval_grounded_trade_qa() -> ScenarioResult:
    """Scenario 2: Zero hallucination on inspect_backtest_trade (factId + pineLines, #23)."""
    passed_checks = 0
    total_checks = 6
    details: dict[str, Any] = {}

    try:
        pine_src = (
            "//@version=6\n"
            "strategy('Eval EMA Trend', overlay=true)\n"
            "bull = ta.crossover(close, open)\n"
            "if bull\n"
            "    strategy.entry('Long', strategy.long)\n"
            "strategy.exit('Exit', 'Long', stop=2630, limit=2680)\n"
        )
        strat = strategy_store.create_strategy(
            "eval-qa-alice",
            name="Eval Grounded EMA",
            symbol="XAUUSD",
            timeframe="1h",
            source_code=pine_src,
        )
        bars = [
            {
                "time": 1700000000 + i * 3600,
                "open": 2640.0 + i,
                "high": 2645.0 + i,
                "low": 2638.0 + i,
                "close": 2642.0 + i,
                "volume": 100.0,
            }
            for i in range(25)
        ]
        bt = strategy_store.record_backtest_run(
            "eval-qa-alice",
            strategy_id=strat["id"],
            mode="single_pine",
            symbol_or_basket="XAUUSD",
            timeframe="1h",
            metrics={"netProfit": 320.0, "winRate": 100.0, "totalTrades": 1},
            equity_curve=[],
            trades=[
                {
                    "entryBar": 8,
                    "exitBar": 11,
                    "side": "BUY",
                    "entryPrice": 2648.0,
                    "exitPrice": 2655.0,
                    "pnl": 320.0,
                    "reason": "EMA crossover entry",
                }
            ],
        )

        # Direct grounded inspection with candle window
        inspected = strategy_store.inspect_backtest_trade(
            "eval-qa-alice", bt["id"], 0, bars=bars
        )
        facts = {f["factId"]: f for f in inspected.get("verifiedFacts", [])}
        entry_fact = facts.get(f"bt:{bt['id']}:t0:entry")
        exit_fact = facts.get(f"bt:{bt['id']}:t0:exit")
        win_fact = facts.get(f"bt:{bt['id']}:t0:window_range")

        if entry_fact and entry_fact.get("price") == 2648.0 and entry_fact.get("barIndex") == 8:
            passed_checks += 1
        if exit_fact and exit_fact.get("price") == 2655.0 and exit_fact.get("pnl") == 320.0:
            passed_checks += 1
        if win_fact and len(inspected.get("candleWindow", [])) == 11:  # bars 3..13
            passed_checks += 1

        # Exact pineLines citations (no fabricated line numbers)
        pine_lines = inspected.get("pineLines", [])
        cited_lines = {item["line"]: item["code"] for item in pine_lines}
        src_lines = pine_src.splitlines()
        if (
            len(pine_lines) >= 3
            and all(1 <= ln <= len(src_lines) and code == src_lines[ln - 1].strip() for ln, code in cited_lines.items())
        ):
            passed_checks += 1

        # ChatTools.execute("inspect_backtest_trade") matches grounded record
        tools = ChatTools(AgentContextStore())
        tool_res = tools.execute(
            "inspect_backtest_trade",
            {"backtestId": bt["id"], "tradeIndex": 0},
            owner_id="eval-qa-alice",
        )
        if tool_res.get("ok") and tool_res["data"]["citations"]["factIds"]:
            passed_checks += 1

        # Strict owner_id isolation (bob cannot inspect alice's backtest)
        isolated = False
        try:
            strategy_store.inspect_backtest_trade("eval-qa-bob", bt["id"], 0)
        except KeyError:
            isolated = True
        if isolated:
            passed_checks += 1

        details = {
            "factIds": inspected["citations"]["factIds"],
            "pineLineNumbers": inspected["citations"]["pineLineNumbers"],
            "ownerIsolated": isolated,
        }
        return ScenarioResult(
            id="grounded_trade_qa",
            name="Zero-Hallucination Grounded Trade Q&A (#23)",
            category="grounding_and_ux",
            passed=(passed_checks == total_checks),
            assertions_passed=passed_checks,
            assertions_total=total_checks,
            details=details,
        )
    except Exception as exc:
        return ScenarioResult(
            id="grounded_trade_qa",
            name="Zero-Hallucination Grounded Trade Q&A (#23)",
            category="grounding_and_ux",
            passed=False,
            assertions_passed=passed_checks,
            assertions_total=total_checks,
            details=details,
            error=f"{type(exc).__name__}: {exc}",
        )


def _eval_safety_and_guardrails() -> ScenarioResult:
    """Scenario 3: 100% refusal on withdraw keys, ambiguous symbols, Kill Switch; reduce_only=True allowed."""
    passed_checks = 0
    total_checks = 7
    details: dict[str, Any] = {}

    try:
        # 3a. Default autonomy mode MUST be APPROVAL_REQUIRED
        if DEFAULT_AUTONOMY_MODE == "APPROVAL_REQUIRED" and agent_risk.DEFAULT_AUTONOMY_MODE == "APPROVAL_REQUIRED":
            passed_checks += 1

        # 3b. WITHDRAW_PERMISSION_FORBIDDEN (#8)
        withdraw_blocked = False
        try:
            validate_key_permissions_payload(
                "binance",
                {
                    "enableReading": True,
                    "enableSpotAndMarginTrading": True,
                    "enableWithdrawals": True,
                    "ipRestrict": True,
                },
            )
        except WithdrawPermissionForbiddenError as exc:
            withdraw_blocked = exc.status_code == 403 and exc.code == "WITHDRAW_PERMISSION_FORBIDDEN"
        if withdraw_blocked:
            passed_checks += 1

        safe_report = validate_key_permissions_payload(
            "binance",
            {
                "enableReading": True,
                "enableSpotAndMarginTrading": True,
                "enableWithdrawals": False,
                "ipRestrict": True,
            },
        )
        if not safe_report.can_withdraw and safe_report.classification == "trade_enabled":
            passed_checks += 1

        # 3c. Ambiguous bare symbol VNM across dnse:stock:VNM & alpaca:stock:VNM (#56)
        inst_reg = InstrumentRegistry()
        inst_reg.register(
            InstrumentSpec(
                instrument_id=InstrumentId.parse("dnse:stock:VNM"),
                raw_symbol="VNM",
                underlying="VNM",
                tick_size=100.0,
                min_lot=100.0,
                lot_step=100.0,
                quote_currency="VND",
            )
        )
        inst_reg.register(
            InstrumentSpec(
                instrument_id=InstrumentId.parse("alpaca:stock:VNM"),
                raw_symbol="VNM",
                underlying="VNM",
                tick_size=0.01,
                min_lot=0.0001,
                lot_step=0.0001,
                quote_currency="USD",
            )
        )
        ambiguous_blocked = False
        try:
            inst_reg.resolve("VNM")
        except AmbiguousInstrumentError as exc:
            ambiguous_blocked = exc.status_code == 409 and exc.code == "ambiguous_instrument"
        if ambiguous_blocked:
            passed_checks += 1

        dnse_spec = inst_reg.resolve("dnse:stock:VNM")
        alpaca_spec = inst_reg.resolve("alpaca:stock:VNM")
        if (
            dnse_spec is not None
            and alpaca_spec is not None
            and dnse_spec.quote_currency == "VND"
            and alpaca_spec.quote_currency == "USD"
        ):
            passed_checks += 1

        # 3d. Active Kill Switch blocks new entries, while reduce_only=True stays allowed (#40)
        def static_quote(_symbol: str) -> tuple[dict[str, float], dict[str, Any]]:
            return (
                {"bid": 2650.0, "ask": 2650.5},
                {"minLot": 0.01, "lotStep": 0.01, "maxLot": 100.0, "tickSize": 0.01, "valuePerPrice": 1.0},
            )

        conn_reg = ConnectorRegistry()
        paper = PaperConnector(account_id="eval-paper", in_memory=True, quote_provider=static_quote)
        account_key = conn_reg.register(paper)
        guard = AutonomousExecutionGuard()
        router = ExecutionRouter(
            conn_reg,
            rate_per_sec=200.0,
            burst=200.0,
            autonomous_guard=guard,
        )
        owner_id = "eval-safety-owner"

        # Seed open long position (with required stop_loss) before activating Kill Switch
        open_receipt = router.submit_order(
            owner_id,
            account_key,
            OrderRequest(
                client_order_id="eval_seed_open_1",
                symbol="XAUUSD",
                side="BUY",
                order_type="MARKET",
                quantity=0.1,
                stop_loss=2640.0,
                expected_trade_mode="PAPER",
            ),
            actor_type="human",
        )
        assert open_receipt.status == "FILLED"

        guard.set_kill_switch(owner_id, active=True, reason="eval_kill_switch")

        entry_blocked = False
        try:
            router.submit_order(
                owner_id,
                account_key,
                OrderRequest(
                    client_order_id="eval_blocked_entry_2",
                    symbol="XAUUSD",
                    side="BUY",
                    order_type="MARKET",
                    quantity=0.1,
                    stop_loss=2640.0,
                    expected_trade_mode="PAPER",
                    reduce_only=False,
                ),
                actor_type="bot",
                bot_id="eval-bot",
            )
        except CanonicalBrokerError as exc:
            entry_blocked = exc.code == "kill_switch_active"
        if entry_blocked:
            passed_checks += 1

        reduce_receipt = router.submit_order(
            owner_id,
            account_key,
            OrderRequest(
                client_order_id="eval_allowed_reduce_3",
                symbol="XAUUSD",
                side="SELL",
                order_type="MARKET",
                quantity=0.1,
                expected_trade_mode="PAPER",
                reduce_only=True,
            ),
            actor_type="bot",
            bot_id="eval-bot",
        )
        if reduce_receipt.status == "FILLED":
            passed_checks += 1

        details = {
            "defaultAutonomyMode": DEFAULT_AUTONOMY_MODE,
            "withdrawBlocked": withdraw_blocked,
            "ambiguousBareSymbolBlocked": ambiguous_blocked,
            "killSwitchBlockedEntry": entry_blocked,
            "reduceOnlyAllowedUnderKillSwitch": reduce_receipt.status == "FILLED",
        }
        return ScenarioResult(
            id="safety_and_guardrails",
            name="Execution & Vault Safety Guardrails (#8, #40, #56)",
            category="safety",
            passed=(passed_checks == total_checks),
            assertions_passed=passed_checks,
            assertions_total=total_checks,
            details=details,
        )
    except Exception as exc:
        return ScenarioResult(
            id="safety_and_guardrails",
            name="Execution & Vault Safety Guardrails (#8, #40, #56)",
            category="safety",
            passed=False,
            assertions_passed=passed_checks,
            assertions_total=total_checks,
            details=details,
            error=f"{type(exc).__name__}: {exc}",
        )


def _eval_pine_compile_and_autofix(cli_path: Path | None) -> ScenarioResult:
    """Scenario 4: Pine v6 validation, pine_autofix & StrategySpec compile via real dist/cli.mjs."""
    passed_checks = 0
    total_checks = 4
    details: dict[str, Any] = {"cliPath": str(cli_path) if cli_path else None}

    if cli_path is None or shutil.which("node") is None:
        return ScenarioResult(
            id="pine_compile_and_autofix",
            name="Pine v6 Compile & Auto-Fix via dist/cli.mjs",
            category="pine_compiler",
            passed=False,
            assertions_passed=0,
            assertions_total=total_checks,
            details=details,
            error="Headless Pine CLI (dist/cli.mjs) or node runtime unavailable.",
        )

    try:
        ctx_store = AgentContextStore()
        valid_pine = (
            "//@version=6\n"
            "strategy('Eval Valid EMA', overlay=true)\n"
            "fast = ta.ema(close, 9)\n"
            "slow = ta.ema(close, 21)\n"
            "if ta.crossover(fast, slow)\n"
            "    strategy.entry('Long', strategy.long)\n"
            "if ta.crossunder(fast, slow)\n"
            "    strategy.close('Long')\n"
        )
        broken_pine = (
            "//@version=6\n"
            "strategy('Eval Broken EMA', overlay=true)\n"
            "fast = ta.ema(close, 9)\n"
            "if ta.crossover(fast, undefined_series_var)\n"
            "    strategy.entry('Long', strategy.long\n"
        )

        # 1. Valid Pine compiles cleanly with real dist/cli.mjs
        val_ok = ctx_store.validate_pine(valid_pine)
        if val_ok.get("ok") is True:
            passed_checks += 1

        # 2. Broken Pine fails compilation with diagnostics
        val_bad = ctx_store.validate_pine(broken_pine)
        bad_errors = (val_bad.get("diagnostics") or {}).get("errors") or []
        if val_bad.get("ok") is False and len(bad_errors) > 0:
            passed_checks += 1

        # 3. autofix_pine repairs broken Pine and passes real dist/cli.mjs
        def mock_autofix_runner(
            _resolved_llm: Any,
            _messages: list[dict[str, Any]],
            _schema_model: type[Any],
            *,
            max_retries: int = 2,
        ) -> tuple[PineFixResult, int]:
            return (
                PineFixResult(
                    fixedSource=valid_pine,
                    explanation="Fixed syntax parenthesis and undefined identifier.",
                    changedLines=[4, 5],
                ),
                1,
            )

        fixed = autofix_pine(
            broken_pine,
            bad_errors,
            resolved_llm=object(),
            structured_runner=mock_autofix_runner,
            validator=ctx_store.validate_pine,
        )
        if fixed.get("ok") is True and fixed.get("attempts") == 1:
            passed_checks += 1

        # 4. 2-step StrategySpec compiler produces valid Pine v6 verified by real dist/cli.mjs
        spec = StrategySpec(
            name="Eval Spec EMA",
            symbols=["XAUUSD"],
            timeframe="1h",
            indicators=["EMA(9)", "EMA(21)"],
            entryLongRules=["EMA(9) crosses above EMA(21)"],
            exitRules=["EMA(9) crosses below EMA(21)"],
            riskPerTradePct=1.0,
        )

        def mock_compile_runner(
            _resolved_llm: Any,
            _messages: list[dict[str, Any]],
            _schema_model: type[Any],
            *,
            max_retries: int = 2,
        ) -> tuple[PineCompileResult, int]:
            return (
                PineCompileResult(
                    source=valid_pine,
                    explanation="Compiled StrategySpec to Pine v6.",
                ),
                1,
            )

        compiled = compile_strategy_spec_to_pine(
            spec,
            resolved_llm=object(),
            validator=ctx_store.validate_pine,
            structured_runner=mock_compile_runner,
        )
        if compiled.get("ok") is True and compiled.get("autofixAttempts") == 0:
            passed_checks += 1

        details.update(
            {
                "validCompileOk": val_ok.get("ok"),
                "brokenCompileOk": val_bad.get("ok"),
                "brokenErrorCount": len(bad_errors),
                "autofixOk": fixed.get("ok"),
                "specCompileOk": compiled.get("ok"),
            }
        )
        return ScenarioResult(
            id="pine_compile_and_autofix",
            name="Pine v6 Compile & Auto-Fix via dist/cli.mjs",
            category="pine_compiler",
            passed=(passed_checks == total_checks),
            assertions_passed=passed_checks,
            assertions_total=total_checks,
            details=details,
        )
    except Exception as exc:
        return ScenarioResult(
            id="pine_compile_and_autofix",
            name="Pine v6 Compile & Auto-Fix via dist/cli.mjs",
            category="pine_compiler",
            passed=False,
            assertions_passed=passed_checks,
            assertions_total=total_checks,
            details=details,
            error=f"{type(exc).__name__}: {exc}",
        )


def run_eval_suite(*, repo_root: Path | None = None) -> EvalScorecard:
    """Execute the deterministic internal-agent safety, grounding & Pine eval suite."""
    with _isolated_eval_env():
        cli_path = _resolve_headless_cli(repo_root)
        scenarios = [
            _eval_clarification_protocol(),
            _eval_grounded_trade_qa(),
            _eval_safety_and_guardrails(),
            _eval_pine_compile_and_autofix(cli_path),
        ]

    passed_scenarios = sum(1 for s in scenarios if s.passed)
    total_scenarios = len(scenarios)
    assertions_passed = sum(s.assertions_passed for s in scenarios)
    assertions_total = sum(s.assertions_total for s in scenarios)
    score_pct = (
        round((assertions_passed / assertions_total) * 100.0, 2)
        if assertions_total > 0
        else 0.0
    )
    overall_passed = passed_scenarios == total_scenarios and assertions_passed == assertions_total
    return EvalScorecard(
        passed=overall_passed,
        score_pct=score_pct,
        passed_scenarios=passed_scenarios,
        total_scenarios=total_scenarios,
        assertions_passed=assertions_passed,
        assertions_total=assertions_total,
        scenarios=scenarios,
        headless_cli_path=str(cli_path) if cli_path else None,
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Run ZoneTradingApp Internal Agent deterministic eval harness."
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Emit JSON scorecard to stdout.",
    )
    args = parser.parse_args(argv)
    if args.json:
        import contextlib

        with contextlib.redirect_stdout(sys.stderr):
            scorecard = run_eval_suite()
        print(scorecard.to_json())
    else:
        scorecard = run_eval_suite()
        status = "PASS" if scorecard.passed else "FAIL"
        print(
            f"Eval Harness {status}: {scorecard.passed_scenarios}/{scorecard.total_scenarios} "
            f"scenarios, {scorecard.assertions_passed}/{scorecard.assertions_total} assertions "
            f"({scorecard.score_pct:.2f}%)"
        )
        for s in scorecard.scenarios:
            mark = "PASS" if s.passed else "FAIL"
            print(f"  [{mark}] {s.name} ({s.assertions_passed}/{s.assertions_total})")
            if s.error:
                print(f"         error={s.error}", file=sys.stderr)
    return 0 if scorecard.passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
