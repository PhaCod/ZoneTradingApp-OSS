"""Issue #22: Strategy diagnostics, Before-vs-After comparison, and Anti-Overfit suite.

Pure Python stdlib (zero heavy dependencies). Reuses ``validation.py`` and ``sweep.py``
for IS/OOS 70/30 split, Walk-Forward rolling windows, Monte Carlo 95th percentile DD,
Overfit Risk Badge (LOW | MEDIUM | HIGH), and Budgeted Parameter Sweep.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from datetime import datetime, timezone
import math
from typing import Any

from zonetrading_sdk.quant.sweep import parameter_sweep
from zonetrading_sdk.quant.validation import (
    assess_overfit_risk,
    monte_carlo_drawdown,
    split_is_oos,
    walk_forward_windows,
)

_WEEKDAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")


def _safe_float(value: Any, default: float = 0.0) -> float:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    return num if math.isfinite(num) else default


def _parse_trade_dt(raw_time: Any) -> datetime | None:
    if raw_time is None:
        return None
    if isinstance(raw_time, (int, float)):
        ts = float(raw_time)
        if not math.isfinite(ts) or ts <= 0:
            return None
        if ts > 1e12:
            ts /= 1000.0
        return datetime.fromtimestamp(ts, tz=timezone.utc)
    if isinstance(raw_time, str) and raw_time.strip():
        text = raw_time.strip().replace("Z", "+00:00")
        try:
            dt = datetime.fromisoformat(text)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.astimezone(timezone.utc)
        except ValueError:
            return None
    return None


def classify_trading_session(dt: datetime | None) -> str:
    """Classify UTC hour into Asia (00-07), London (07-13), NY (13-21), or Off-Hours."""
    if dt is None:
        return "Unknown"
    hour = dt.hour
    if 0 <= hour < 7:
        return "Asia"
    if 7 <= hour < 13:
        return "London"
    if 13 <= hour < 21:
        return "NY"
    return "Off-Hours"


def _summarize_bucket(pnls: list[float]) -> dict[str, Any]:
    count = len(pnls)
    if count == 0:
        return {
            "trades": 0,
            "netPnl": 0.0,
            "winRatePct": 0.0,
            "avgPnl": 0.0,
        }
    wins = sum(1 for p in pnls if p > 0)
    net = sum(pnls)
    return {
        "trades": count,
        "netPnl": round(net, 4),
        "winRatePct": round((wins / count) * 100.0, 2),
        "avgPnl": round(net / count, 4),
    }


def compute_strategy_diagnostics(trades: Sequence[dict[str, Any]]) -> dict[str, Any]:
    """Compute session breakdown (Asia/London/NY), weekday performance, MFE/MAE,
    and max consecutive losses from a sequence of trade dicts.
    """
    session_pnls: dict[str, list[float]] = {
        "Asia": [],
        "London": [],
        "NY": [],
        "Off-Hours": [],
    }
    weekday_pnls: dict[str, list[float]] = {day: [] for day in _WEEKDAYS}

    mfe_values: list[float] = []
    mae_values: list[float] = []
    all_pnls: list[float] = []

    max_consec_losses = 0
    cur_consec_losses = 0

    for tr in trades:
        if not isinstance(tr, dict):
            continue
        pnl = _safe_float(tr.get("pnl", tr.get("netProfit", 0.0)))
        all_pnls.append(pnl)

        if pnl < 0:
            cur_consec_losses += 1
            if cur_consec_losses > max_consec_losses:
                max_consec_losses = cur_consec_losses
        else:
            cur_consec_losses = 0

        dt = _parse_trade_dt(
            tr.get("entryTime")
            or tr.get("entry_time")
            or tr.get("time")
            or tr.get("openedAt")
        )
        sess = classify_trading_session(dt)
        session_pnls.setdefault(sess, []).append(pnl)
        if dt is not None:
            weekday_pnls[_WEEKDAYS[dt.weekday()]].append(pnl)

        if "mfe" in tr and tr["mfe"] is not None:
            mfe_values.append(_safe_float(tr["mfe"]))
        if "mae" in tr and tr["mae"] is not None:
            mae_values.append(_safe_float(tr["mae"]))

    total = len(all_pnls)
    wins = [p for p in all_pnls if p > 0]
    losses = [p for p in all_pnls if p < 0]
    gross_profit = sum(wins)
    gross_loss = abs(sum(losses))
    profit_factor = (
        round(gross_profit / gross_loss, 4)
        if gross_loss > 1e-12
        else (999.0 if gross_profit > 0 else 0.0)
    )

    return {
        "totalTrades": total,
        "netPnl": round(sum(all_pnls), 4),
        "winRatePct": round((len(wins) / total) * 100.0, 2) if total else 0.0,
        "profitFactor": profit_factor,
        "maxConsecutiveLosses": max_consec_losses,
        "mfe": {
            "avg": round(sum(mfe_values) / len(mfe_values), 4) if mfe_values else 0.0,
            "max": round(max(mfe_values), 4) if mfe_values else 0.0,
            "count": len(mfe_values),
        },
        "mae": {
            "avg": round(sum(mae_values) / len(mae_values), 4) if mae_values else 0.0,
            "max": round(max(mae_values), 4) if mae_values else 0.0,
            "count": len(mae_values),
        },
        "bySession": {k: _summarize_bucket(v) for k, v in session_pnls.items()},
        "byWeekday": {k: _summarize_bucket(v) for k, v in weekday_pnls.items()},
    }


def compare_before_after(
    before_trades: Sequence[dict[str, Any]],
    after_trades: Sequence[dict[str, Any]],
) -> dict[str, Any]:
    """Generate a structured Before-vs-After refinement comparison table."""
    before = compute_strategy_diagnostics(before_trades)
    after = compute_strategy_diagnostics(after_trades)
    return {
        "before": before,
        "after": after,
        "delta": {
            "totalTrades": after["totalTrades"] - before["totalTrades"],
            "netPnl": round(after["netPnl"] - before["netPnl"], 4),
            "winRatePct": round(after["winRatePct"] - before["winRatePct"], 2),
            "profitFactor": round(after["profitFactor"] - before["profitFactor"], 4),
            "maxConsecutiveLosses": after["maxConsecutiveLosses"] - before["maxConsecutiveLosses"],
        },
    }


def run_anti_overfit_suite(
    bars: Sequence[Any],
    evaluator: Callable[[Sequence[Any], dict[str, Any]], dict[str, Any]],
    *,
    base_params: dict[str, Any] | None = None,
    param_grid: dict[str, list[Any]] | None = None,
    in_sample_ratio: float = 0.7,
    num_wf_windows: int = 4,
    monte_carlo_iterations: int = 500,
    max_combinations: int = 100,
    max_wall_clock_seconds: float = 60.0,
    initial_capital: float = 10_000.0,
    seed: int = 42,
) -> dict[str, Any]:
    """Run full IS/OOS 70/30 split, Walk-Forward rolling windows, Monte Carlo DD95,
    Overfit Risk Badge (LOW|MEDIUM|HIGH), and optional Budgeted Parameter Sweep
    (hard-clamped maxCombinations <= 100, maxWallClockSeconds <= 60).
    """
    params = dict(base_params or {})
    clamped_combos = max(1, min(100, int(max_combinations)))
    clamped_timeout = max(0.1, min(60.0, float(max_wall_clock_seconds)))

    is_bars, oos_bars = split_is_oos(bars, in_sample_ratio=in_sample_ratio)
    is_metrics = evaluator(is_bars, params) if is_bars else {}
    oos_metrics = evaluator(oos_bars, params) if oos_bars else {}

    wf_slices = walk_forward_windows(bars, num_windows=num_wf_windows, train_ratio=in_sample_ratio)
    wf_results: list[dict[str, Any]] = []
    for win in wf_slices:
        tr_m = evaluator(win["train"], params)
        te_m = evaluator(win["test"], params)
        wf_results.append(
            {
                "windowIndex": win["windowIndex"],
                "trainBars": len(win["train"]),
                "testBars": len(win["test"]),
                "trainMetrics": tr_m,
                "testMetrics": te_m,
            }
        )

    # Monte Carlo trade-order shuffle on OOS (or IS if OOS has no trades list)
    oos_trades = oos_metrics.get("trades") or is_metrics.get("trades") or []
    trade_pnls = [
        _safe_float(t.get("pnl", t) if isinstance(t, dict) else t) for t in oos_trades
    ]
    mc_report = monte_carlo_drawdown(
        trade_pnls,
        initial_capital=initial_capital,
        simulations=monte_carlo_iterations,
        seed=seed,
    )

    sweep_report: dict[str, Any] | None = None
    if param_grid:
        sweep_report = parameter_sweep(
            param_grid,
            lambda p: evaluator(is_bars or bars, p),
            max_combinations=clamped_combos,
            timeout_sec=clamped_timeout,
        )

    overfit = assess_overfit_risk(is_metrics, oos_metrics)

    return {
        "inSampleBars": len(is_bars),
        "outOfSampleBars": len(oos_bars),
        "inSampleMetrics": is_metrics,
        "outOfSampleMetrics": oos_metrics,
        "walkForward": wf_results,
        "monteCarlo": mc_report,
        "overfitRisk": overfit,
        "sweep": sweep_report,
    }
