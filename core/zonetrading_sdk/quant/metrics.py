"""Zero-dependency performance metrics for ZoneTrading Quant SDK."""

from __future__ import annotations

import math
import statistics
from collections.abc import Iterable
from typing import Any


def _to_finite(value: float | None) -> float | None:
    if value is None:
        return None
    if math.isnan(value) or math.isinf(value):
        return None
    return float(value)


def _extract_pnl(trade: Any) -> float:
    if isinstance(trade, (int, float)):
        return float(trade)
    if isinstance(trade, dict):
        for key in (
            "netPnl",
            "net_pnl",
            "pnl",
            "realizedPnl",
            "realized_pnl",
            "profit",
        ):
            val = trade.get(key)
            if val is not None:
                return float(val)
        return 0.0
    for attr in ("net_pnl", "pnl", "realized_pnl", "profit"):
        val = getattr(trade, attr, None)
        if val is not None:
            return float(val)
    return 0.0


def _extract_excursion(trade: Any, keys: tuple[str, ...]) -> float | None:
    if isinstance(trade, dict):
        for key in keys:
            val = trade.get(key)
            if val is not None:
                num = float(val)
                if math.isfinite(num):
                    return abs(num)
        return None
    for key in keys:
        val = getattr(trade, key, None)
        if val is not None:
            num = float(val)
            if math.isfinite(num):
                return abs(num)
    return None


def _extract_equity_series(
    equity_curve: Iterable[Any] | None,
    pnls: list[float],
    initial_capital: float,
) -> list[float]:
    series: list[float] = []
    if equity_curve is not None:
        for point in equity_curve:
            val: Any = point
            if isinstance(point, dict):
                val = (
                    point.get("equity")
                    if point.get("equity") is not None
                    else point.get("value", point.get("balance"))
                )
            elif not isinstance(point, (int, float)):
                val = getattr(point, "equity", getattr(point, "value", None))
            if val is not None:
                num = float(val)
                if math.isfinite(num):
                    series.append(num)
    if not series:
        running = float(initial_capital)
        series = [running]
        for pnl in pnls:
            running += pnl
            series.append(running)
    return series


def compute_performance_metrics(
    trades: Iterable[Any],
    equity_curve: Iterable[Any] | None = None,
    *,
    initial_capital: float = 100000.0,
    periods_per_year: int = 252,
) -> dict[str, Any]:
    """Compute canonical trading performance metrics using Python stdlib only.

    Guarantees finite numbers or ``None`` for all fields (never ``NaN`` or ``Inf``).
    """

    trade_list = list(trades) if trades is not None else []
    pnls = [p for p in (_extract_pnl(t) for t in trade_list) if math.isfinite(p)]
    equities = _extract_equity_series(equity_curve, pnls, initial_capital)

    total_trades = len(pnls)
    win_trades = sum(1 for p in pnls if p > 0.0)
    loss_trades = sum(1 for p in pnls if p < 0.0)

    gross_profit = sum(p for p in pnls if p > 0.0)
    gross_loss = abs(sum(p for p in pnls if p < 0.0))

    if total_trades > 0:
        net_profit = sum(pnls)
    elif len(equities) >= 2:
        net_profit = equities[-1] - equities[0]
    else:
        net_profit = 0.0

    base_capital = float(initial_capital) if initial_capital > 0 else (
        equities[0] if equities and equities[0] > 0 else 0.0
    )
    net_profit_pct = (
        (net_profit / base_capital) * 100.0 if base_capital > 0.0 else 0.0
    )
    win_rate = (win_trades / total_trades) * 100.0 if total_trades > 0 else 0.0

    profit_factor: float | None
    if gross_loss > 0.0:
        profit_factor = gross_profit / gross_loss
    elif gross_profit > 0.0:
        profit_factor = None
    else:
        profit_factor = 0.0

    expectancy = net_profit / total_trades if total_trades > 0 else 0.0

    # Max drawdown (absolute & percentage)
    max_drawdown = 0.0
    max_drawdown_pct = 0.0
    if equities:
        peak = equities[0]
        for eq in equities:
            if eq > peak:
                peak = eq
            dd = peak - eq
            if dd > max_drawdown:
                max_drawdown = dd
            dd_pct = (dd / peak) * 100.0 if peak > 0.0 else 0.0
            if dd_pct > max_drawdown_pct:
                max_drawdown_pct = dd_pct

    # Period returns for Sharpe, Sortino, and Calmar
    returns: list[float] = []
    for idx in range(1, len(equities)):
        prev = equities[idx - 1]
        if prev > 0.0:
            r = (equities[idx] - prev) / prev
            if math.isfinite(r):
                returns.append(r)

    ann_factor = math.sqrt(float(periods_per_year)) if periods_per_year > 0 else 1.0

    sharpe: float | None
    sortino: float | None
    if len(returns) < 2:
        sharpe = 0.0
        sortino = 0.0
    else:
        mean_r = statistics.fmean(returns)
        std_r = statistics.stdev(returns)
        if std_r <= 1e-12:
            sharpe = 0.0 if abs(mean_r) <= 1e-12 else None
        else:
            sharpe = (mean_r / std_r) * ann_factor

        downside_sq = [r * r for r in returns if r < 0.0]
        downside_dev = math.sqrt(sum(downside_sq) / len(returns)) if downside_sq else 0.0
        if downside_dev <= 1e-12:
            sortino = None if mean_r > 1e-12 else 0.0
        else:
            sortino = (mean_r / downside_dev) * ann_factor

    # Calmar = Annualized Return (%) / Max Drawdown (%)
    calmar: float | None
    n_periods = len(equities) - 1
    if n_periods > 0 and equities[0] > 0.0 and periods_per_year > 0:
        end_ratio = equities[-1] / equities[0]
        try:
            if end_ratio > 0.0:
                cagr_pct = (
                    (end_ratio ** (float(periods_per_year) / n_periods)) - 1.0
                ) * 100.0
            else:
                cagr_pct = (
                    ((equities[-1] - equities[0]) / equities[0])
                    * (float(periods_per_year) / n_periods)
                    * 100.0
                )
        except OverflowError:
            cagr_pct = float("inf")
        if not math.isfinite(cagr_pct):
            calmar = None
        elif max_drawdown_pct > 1e-12:
            calmar = cagr_pct / max_drawdown_pct
        elif cagr_pct > 1e-12:
            calmar = None
        else:
            calmar = 0.0
    else:
        calmar = 0.0

    # Max consecutive losses
    max_consec_losses = 0
    current_losses = 0
    for pnl in pnls:
        if pnl < 0.0:
            current_losses += 1
            if current_losses > max_consec_losses:
                max_consec_losses = current_losses
        else:
            current_losses = 0

    # MFE / MAE excursions
    mfe_vals = [
        v
        for v in (
            _extract_excursion(
                t, ("mfe", "maxFavorableExcursion", "max_favorable_excursion")
            )
            for t in trade_list
        )
        if v is not None
    ]
    mae_vals = [
        v
        for v in (
            _extract_excursion(
                t, ("mae", "maxAdverseExcursion", "max_adverse_excursion")
            )
            for t in trade_list
        )
        if v is not None
    ]
    avg_mfe = statistics.fmean(mfe_vals) if mfe_vals else 0.0
    max_mfe = max(mfe_vals) if mfe_vals else 0.0
    avg_mae = statistics.fmean(mae_vals) if mae_vals else 0.0
    max_mae = max(mae_vals) if mae_vals else 0.0

    return {
        "netProfit": _to_finite(net_profit),
        "netProfitPct": _to_finite(net_profit_pct),
        "grossProfit": _to_finite(gross_profit),
        "grossLoss": _to_finite(gross_loss),
        "totalTrades": total_trades,
        "winTrades": win_trades,
        "lossTrades": loss_trades,
        "winRate": _to_finite(win_rate),
        "profitFactor": _to_finite(profit_factor),
        "expectancy": _to_finite(expectancy),
        "maxDrawdown": _to_finite(max_drawdown),
        "maxDrawdownPct": _to_finite(max_drawdown_pct),
        "sharpe": _to_finite(sharpe),
        "sortino": _to_finite(sortino),
        "calmar": _to_finite(calmar),
        "maxConsecutiveLosses": max_consec_losses,
        "avgMfe": _to_finite(avg_mfe),
        "avgMae": _to_finite(avg_mae),
        "maxMfe": _to_finite(max_mfe),
        "maxMae": _to_finite(max_mae),
    }
