"""Issue #23: Pine-to-Paper Forward-Test Runner with Backtest-vs-Paper Drift Tracking.

Evaluates approved strategies (``lifecycleStatus == "paper_running"``) on closed
live candles, dispatches simulated entries/exits into ``paper_broker``, records
attributed orders into ``strategy_orders`` (``trade_mode="PAPER"``), and computes
quantitative Backtest-vs-Paper drift metrics.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
import math
from typing import Any
from uuid import uuid4

from BE import live_trading, paper_broker, strategy_store, trading_sessions


@dataclass
class ForwardTestRunResult:
    strategy_id: str
    symbol: str
    timeframe: str
    candles_evaluated: int
    orders_executed: int
    executed_orders: list[dict[str, Any]] = field(default_factory=list)
    drift: dict[str, Any] = field(default_factory=dict)

    def payload(self) -> dict[str, Any]:
        return {
            "strategyId": self.strategy_id,
            "symbol": self.symbol,
            "timeframe": self.timeframe,
            "candlesEvaluated": self.candles_evaluated,
            "ordersExecuted": self.orders_executed,
            "executedOrders": list(self.executed_orders),
            "drift": dict(self.drift),
        }


def compute_backtest_vs_paper_drift(
    latest_backtest: dict[str, Any] | None,
    paper_orders: list[dict[str, Any]],
) -> dict[str, Any]:
    """Compare latest backtest KPIs against live paper forward-test orders."""
    bt_metrics = (latest_backtest or {}).get("metrics") or {}
    bt_winrate = float(bt_metrics.get("winRate") or bt_metrics.get("winRatePct") or 0.0)
    bt_trades = int(bt_metrics.get("totalTrades") or 0)
    bt_net = float(bt_metrics.get("netProfit") or 0.0)
    bt_avg_pnl = bt_net / bt_trades if bt_trades > 0 else 0.0

    paper_count = len(paper_orders)
    if paper_count == 0:
        return {
            "backtestTrades": bt_trades,
            "paperTrades": 0,
            "backtestWinRatePct": round(bt_winrate, 2),
            "paperWinRatePct": 0.0,
            "winRateDriftPct": round(-bt_winrate, 2),
            "backtestAvgPnl": round(bt_avg_pnl, 4),
            "paperAvgPnl": 0.0,
            "avgPnlDrift": round(-bt_avg_pnl, 4),
            "avgSlippage": 0.0,
        }

    pnls = [float(o.get("realizedPnl") or 0.0) for o in paper_orders]
    slips = [float(o.get("slippage") or 0.0) for o in paper_orders]
    wins = sum(1 for p in pnls if p > 0)
    paper_wr = (wins / paper_count) * 100.0
    paper_avg = sum(pnls) / paper_count
    avg_slip = sum(slips) / paper_count

    return {
        "backtestTrades": bt_trades,
        "paperTrades": paper_count,
        "backtestWinRatePct": round(bt_winrate, 2),
        "paperWinRatePct": round(paper_wr, 2),
        "winRateDriftPct": round(paper_wr - bt_winrate, 2),
        "backtestAvgPnl": round(bt_avg_pnl, 4),
        "paperAvgPnl": round(paper_avg, 4),
        "avgPnlDrift": round(paper_avg - bt_avg_pnl, 4),
        "avgSlippage": round(avg_slip, 6),
    }


class PinePaperForwardRunner:
    """Evaluates approved ``paper_running`` strategies on closed candles into ``paper_broker``."""

    def __init__(
        self,
        *,
        signal_evaluator: Callable[[str, list[dict[str, Any]]], dict[str, Any] | None],
    ) -> None:
        self._signal_evaluator = signal_evaluator

    def step_closed_candles(
        self,
        owner_id: str,
        strategy_id: str,
        closed_candles: list[dict[str, Any]],
        *,
        lot_size: float = 0.1,
    ) -> ForwardTestRunResult:
        detail = strategy_store.get_strategy_detail(owner_id, strategy_id)
        if detail is None:
            raise KeyError(f"Strategy '{strategy_id}' not found.")
        if str(detail.get("lifecycleStatus") or "") != "paper_running":
            raise ValueError(
                f"Strategy '{strategy_id}' must be in 'paper_running' status "
                f"(current: '{detail.get('lifecycleStatus')}')."
            )

        versions = detail.get("versions") or []
        latest_ver = versions[-1] if versions else None
        source_code = (latest_ver or {}).get("sourceCode") or ""
        version_id = (latest_ver or {}).get("id")
        symbol = str(detail.get("symbol") or "XAUUSD")
        timeframe = str(detail.get("timeframe") or "1h")

        executed: list[dict[str, Any]] = []
        owner_book_key = f"user:{owner_id}"

        for idx in range(len(closed_candles)):
            window = closed_candles[: idx + 1]
            bar = window[-1]
            close_price = float(bar.get("close") or bar.get("c") or 0.0)
            if not math.isfinite(close_price) or close_price <= 0:
                continue

            signal = self._signal_evaluator(source_code, window)
            if not signal or not signal.get("side"):
                continue

            side = str(signal["side"]).upper()
            if side not in ("BUY", "SELL"):
                continue

            qty = float(signal.get("quantity") or lot_size)
            reason = str(signal.get("reason") or f"forward_signal_bar_{idx}")
            req_id = f"fwd_{uuid4().hex[:10]}"
            tag = strategy_store.format_strategy_order_tag(strategy_id, idx)

            quote = {"bid": close_price, "ask": close_price + 0.05, "last": close_price}
            spec = {
                "symbol": symbol,
                "tickSize": 0.01,
                "point": 0.01,
                "digits": 2,
                "contractSize": 100.0,
                "minLot": 0.01,
                "lotStep": 0.01,
                "volumeMin": 0.01,
                "volumeMax": 100.0,
                "volumeStep": 0.01,
                "stopsLevel": 0,
            }

            with trading_sessions.trading_connection() as db:
                book = trading_sessions.read_book(db, owner_book_key)
                order_input = live_trading.TradeInput(
                    login=1,
                    server="ZoneTrading Paper",
                    requestId=req_id,
                    action="place",
                    symbol=symbol,
                    side=side,
                    kind="MARKET",
                    quantity=qty,
                    stopLoss=float(signal["stopLoss"]) if signal.get("stopLoss") is not None else None,
                    takeProfit=float(signal["takeProfit"]) if signal.get("takeProfit") is not None else None,
                )
                paper_broker.execute_paper(book, order_input, quote, spec)
                trading_sessions.write_book(db, owner_book_key, book)

            fill_price = quote["ask"] if side == "BUY" else quote["bid"]
            slippage = abs(fill_price - close_price)
            order_rec = strategy_store.record_strategy_order(
                owner_id,
                strategy_id=strategy_id,
                strategy_version_id=version_id,
                account_key="paper:forward",
                trade_mode="PAPER",
                client_order_id=tag,
                broker_order_id=req_id,
                symbol=symbol,
                side=side,
                quantity=qty,
                entry_price=fill_price,
                slippage=slippage,
                realized_pnl=float(signal.get("simulatedPnl") or 0.0),
                status="filled",
                signal_reason=reason,
                actor_type="forward_runner",
            )
            executed.append(order_rec)

        all_paper_orders = strategy_store.list_strategy_orders(
            owner_id, strategy_id, trade_mode="PAPER", limit=500
        )
        drift = compute_backtest_vs_paper_drift(
            detail.get("latestBacktest"), all_paper_orders
        )
        return ForwardTestRunResult(
            strategy_id=strategy_id,
            symbol=symbol,
            timeframe=timeframe,
            candles_evaluated=len(closed_candles),
            orders_executed=len(executed),
            executed_orders=executed,
            drift=drift,
        )
