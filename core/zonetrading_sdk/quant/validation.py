"""Zero-dependency validation, walk-forward, Monte Carlo, and overfit diagnostics."""

from __future__ import annotations

import math
import random
from collections.abc import Sequence
from typing import Any


def split_is_oos(
    bars: Sequence[Any],
    *,
    in_sample_ratio: float = 0.7,
) -> tuple[list[Any], list[Any]]:
    """Split an ordered bar sequence into chronological in-sample and out-of-sample slices."""

    if not (0.0 < in_sample_ratio < 1.0):
        raise ValueError("in_sample_ratio must be strictly between 0 and 1.")

    items = list(bars)
    n = len(items)
    if n == 0:
        return [], []
    if n == 1:
        return items[:], []

    split_idx = int(n * in_sample_ratio)
    split_idx = max(1, min(n - 1, split_idx))
    return items[:split_idx], items[split_idx:]


def walk_forward_windows(
    bars: Sequence[Any],
    *,
    num_windows: int = 4,
    train_ratio: float = 0.7,
) -> list[dict[str, Any]]:
    """Generate rolling walk-forward ``{windowIndex, train, test}`` windows without look-ahead."""

    if num_windows <= 0:
        raise ValueError("num_windows must be >= 1.")
    if not (0.0 < train_ratio < 1.0):
        raise ValueError("train_ratio must be strictly between 0 and 1.")

    items = list(bars)
    n = len(items)
    if n < 2:
        return []

    ratio_factor = train_ratio / (1.0 - train_ratio)
    test_size = max(1, int(n / (num_windows + ratio_factor)))
    train_size = max(1, int(round(test_size * ratio_factor)))

    if train_size + test_size > n:
        train_size = max(1, int(n * train_ratio))
        test_size = max(1, n - train_size)

    windows: list[dict[str, Any]] = []
    for idx in range(num_windows):
        start = idx * test_size
        train_end = start + train_size
        if train_end >= n:
            break
        test_end = n if idx == num_windows - 1 else min(n, train_end + test_size)
        if test_end <= train_end:
            break
        windows.append(
            {
                "windowIndex": idx,
                "train": items[start:train_end],
                "test": items[train_end:test_end],
            }
        )
    return windows


def _percentile(sorted_values: list[float], pct: float) -> float:
    if not sorted_values:
        return 0.0
    if len(sorted_values) == 1:
        return sorted_values[0]
    pos = (pct / 100.0) * (len(sorted_values) - 1)
    low = int(math.floor(pos))
    high = int(math.ceil(pos))
    if low == high:
        return sorted_values[low]
    weight = pos - low
    return sorted_values[low] * (1.0 - weight) + sorted_values[high] * weight


def _max_drawdown_pct_from_pnls(pnls: list[float], initial_capital: float) -> float:
    equity = float(initial_capital)
    peak = equity
    max_dd_pct = 0.0
    for pnl in pnls:
        equity += pnl
        if equity > peak:
            peak = equity
        if peak > 0.0:
            dd_pct = ((peak - equity) / peak) * 100.0
            if dd_pct > max_dd_pct:
                max_dd_pct = dd_pct
    return max_dd_pct


def monte_carlo_drawdown(
    trade_pnls: list[float],
    *,
    initial_capital: float = 100000.0,
    simulations: int = 1000,
    seed: int = 42,
) -> dict[str, Any]:
    """Bootstrap-shuffle trade PnLs to estimate drawdown distribution deterministically."""

    sims = max(0, int(simulations))
    clean_pnls = [float(p) for p in trade_pnls if math.isfinite(float(p))]
    if not clean_pnls or sims == 0 or initial_capital <= 0.0:
        return {
            "medianDrawdownPct": 0.0,
            "p95DrawdownPct": 0.0,
            "p99DrawdownPct": 0.0,
            "worstDrawdownPct": 0.0,
            "simulations": sims,
        }

    rng = random.Random(seed)
    drawdowns: list[float] = []
    buf = list(clean_pnls)
    for _ in range(sims):
        rng.shuffle(buf)
        drawdowns.append(_max_drawdown_pct_from_pnls(buf, initial_capital))

    drawdowns.sort()
    return {
        "medianDrawdownPct": round(_percentile(drawdowns, 50.0), 6),
        "p95DrawdownPct": round(_percentile(drawdowns, 95.0), 6),
        "p99DrawdownPct": round(_percentile(drawdowns, 99.0), 6),
        "worstDrawdownPct": round(drawdowns[-1], 6),
        "simulations": sims,
    }


def assess_overfit_risk(
    is_metrics: dict[str, Any],
    oos_metrics: dict[str, Any],
    *,
    min_trades: int = 30,
) -> dict[str, Any]:
    """Assess overfitting risk by comparing in-sample and out-of-sample metrics."""

    score = 0
    reasons: list[str] = []

    is_trades = int(is_metrics.get("totalTrades", 0) or 0)
    oos_trades = int(oos_metrics.get("totalTrades", 0) or 0)

    if oos_trades < min_trades:
        score += 30
        reasons.append(
            f"Out-of-sample totalTrades ({oos_trades}) is below min_trades ({min_trades})."
        )
    if is_trades < min_trades:
        score += 15
        reasons.append(
            f"In-sample totalTrades ({is_trades}) is below min_trades ({min_trades})."
        )

    oos_pf = oos_metrics.get("profitFactor")
    if oos_pf is not None and math.isfinite(float(oos_pf)):
        oos_pf_val = float(oos_pf)
        if oos_pf_val < 1.1:
            score += 40 if oos_pf_val < 1.0 else 30
            reasons.append(
                f"Out-of-sample profitFactor ({oos_pf_val:.2f}) is below 1.10."
            )

    degradation_flagged = False
    is_sharpe = is_metrics.get("sharpe")
    oos_sharpe = oos_metrics.get("sharpe")
    if (
        is_sharpe is not None
        and oos_sharpe is not None
        and math.isfinite(float(is_sharpe))
        and math.isfinite(float(oos_sharpe))
        and float(is_sharpe) > 0.0
    ):
        sharpe_drop = (float(is_sharpe) - float(oos_sharpe)) / float(is_sharpe)
        if sharpe_drop > 0.40:
            degradation_flagged = True
            score += 35
            reasons.append(
                f"Out-of-sample Sharpe degraded by {sharpe_drop * 100.0:.1f}% vs in-sample (>40%)."
            )

    is_pf = is_metrics.get("profitFactor")
    if (
        not degradation_flagged
        and is_pf is not None
        and oos_pf is not None
        and math.isfinite(float(is_pf))
        and math.isfinite(float(oos_pf))
        and float(is_pf) > 0.0
    ):
        pf_drop = (float(is_pf) - float(oos_pf)) / float(is_pf)
        if pf_drop > 0.40:
            score += 35
            reasons.append(
                f"Out-of-sample profitFactor degraded by {pf_drop * 100.0:.1f}% vs in-sample (>40%)."
            )

    score = max(0, min(100, score))
    if score >= 60:
        level = "HIGH"
    elif score >= 25:
        level = "MEDIUM"
    else:
        level = "LOW"

    return {
        "level": level,
        "score": score,
        "reasons": reasons,
    }
