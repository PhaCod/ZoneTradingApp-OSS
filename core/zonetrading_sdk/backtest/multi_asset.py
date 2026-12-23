"""Event-driven multi-asset backtester built on the shared PaperEngine."""

from __future__ import annotations

from bisect import bisect_right
import math
import statistics
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from typing import Any, Literal

from zonetrading_sdk.errors import (
    CanonicalBrokerError,
    InsufficientMarginError,
    InvalidQuantityError,
)
from zonetrading_sdk.models import (
    AccountSnapshot,
    CanonicalOrder,
    CanonicalPosition,
    OrderRequest,
    SymbolSpec,
)
from zonetrading_sdk.ohlc.models import CanonicalBar
from zonetrading_sdk.paper.engine import (
    CommissionType,
    PaperEngine,
    PaperEngineConfig,
)
from zonetrading_sdk.quant.benchmark import (
    BenchmarkReport,
    compute_benchmark_report,
    equity_to_returns,
)
from zonetrading_sdk.quant.metrics import compute_performance_metrics
from zonetrading_sdk.quant.regime import deflated_sharpe_ratio
from zonetrading_sdk.quant.risk_analytics import (
    PortfolioRiskReport,
    compute_portfolio_risk_report,
)
from zonetrading_sdk.quant.validation import assess_overfit_risk, split_is_oos


def _to_finite(value: float | None) -> float | None:
    if value is None:
        return None
    val = float(value)
    if not math.isfinite(val):
        return None
    return val


def _to_finite_or_zero(value: float | None) -> float:
    res = _to_finite(value)
    return 0.0 if res is None else res


def _sanitize_json(value: Any) -> Any:
    """Recursively sanitize structures so json.dumps(..., allow_nan=False) always succeeds."""

    if isinstance(value, bool) or value is None or isinstance(value, (int, str)):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, Mapping):
        return {str(k): _sanitize_json(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_sanitize_json(item) for item in value]
    return value


def _default_spec(symbol: str, currency: str) -> SymbolSpec:
    return SymbolSpec(
        symbol=symbol,
        min_qty=0.0001,
        qty_step=0.0001,
        max_qty=1_000_000_000.0,
        tick_size=0.0001,
        contract_size=1.0,
        quote_currency=currency,
    )


def _bar_to_quote(bar: CanonicalBar) -> dict[str, float]:
    return {
        "close": float(bar.close),
        "high": float(bar.high),
        "low": float(bar.low),
    }


def _bar_open_quote(bar: CanonicalBar) -> dict[str, float]:
    px = float(bar.open)
    return {"close": px, "high": px, "low": px}


FillTiming = Literal["bar_close", "next_open"]
MarketKind = Literal["auto", "crypto", "equities"]

_CRYPTO_SOURCE_TOKENS = ("binance", "okx", "bybit", "ccxt", "bitget", "gate", "coinbase", "kraken")
_CRYPTO_SYMBOL_TOKENS = ("USDT", "USDC", "BUSD", "PERP", "BTC", "ETH", "SOL")


def _infer_market_kind(
    sorted_bars: Mapping[str, tuple[CanonicalBar, ...]],
    market: MarketKind = "auto",
) -> Literal["crypto", "equities"]:
    if market in ("crypto", "equities"):
        return market
    for sym, bars in sorted_bars.items():
        upper_sym = sym.upper()
        if any(tok in upper_sym for tok in _CRYPTO_SYMBOL_TOKENS):
            return "crypto"
        if bars:
            src = str(bars[0].source or "").lower()
            if any(tok in src for tok in _CRYPTO_SOURCE_TOKENS):
                return "crypto"
    return "equities"


def _timeframe_str_to_seconds(tf: str) -> float | None:
    raw = str(tf or "").strip().lower()
    if not raw:
        return None
    multipliers = {"s": 1.0, "m": 60.0, "h": 3600.0, "d": 86400.0, "w": 604800.0}
    unit = raw[-1]
    if unit in multipliers:
        try:
            num = float(raw[:-1] or "1")
            if num > 0 and math.isfinite(num):
                return num * multipliers[unit]
        except ValueError:
            return None
    if raw == "1mo":
        return 30.0 * 86400.0
    return None


def infer_periods_per_year(
    sorted_bars: Mapping[str, tuple[CanonicalBar, ...]],
    *,
    market: MarketKind = "auto",
) -> float:
    """Infer annualization ``periods_per_year`` from bar spacing/timeframe and market type.

    - ``crypto``: 365 days/year, 24h/day (e.g. 1d=365, 4h=2190, 1h=8760).
    - ``equities``: 252 days/year, 6.5h/day for intraday (e.g. 1d=252, 1h=1638).
    """
    resolved_market = _infer_market_kind(sorted_bars, market)
    days_per_year = 365.0 if resolved_market == "crypto" else 252.0
    secs_per_session = 86400.0 if resolved_market == "crypto" else 23400.0

    deltas: list[float] = []
    tf_fallback: float | None = None
    for bars in sorted_bars.values():
        if tf_fallback is None and bars:
            tf_fallback = _timeframe_str_to_seconds(bars[0].timeframe)
        for i in range(1, len(bars)):
            diff = float(bars[i].time_sec - bars[i - 1].time_sec)
            if diff > 0 and math.isfinite(diff):
                deltas.append(diff)

    if deltas:
        tf_sec = float(statistics.median(deltas))
    elif tf_fallback is not None:
        tf_sec = tf_fallback
    else:
        return days_per_year

    if tf_sec >= 86400.0:
        bars_per_day = 86400.0 / tf_sec
    else:
        bars_per_day = secs_per_session / tf_sec
    return max(1.0, days_per_year * bars_per_day)


def _prepare_funding_series(
    raw: Mapping[str, Sequence[tuple[int, float]]] | None,
) -> dict[str, tuple[list[int], list[float]]]:
    if not raw:
        return {}
    prepared: dict[str, tuple[list[int], list[float]]] = {}
    for sym, points in raw.items():
        by_ts: dict[int, float] = {}
        for ts, rate in points:
            r = float(rate)
            if math.isfinite(r):
                by_ts[int(ts)] = r
        if by_ts:
            ordered_ts = sorted(by_ts.keys())
            prepared[str(sym)] = (ordered_ts, [by_ts[ts] for ts in ordered_ts])
    return prepared


def _lookup_causal_funding_rate(
    prepared: Mapping[str, tuple[list[int], list[float]]],
    symbol: str,
    time_sec: int,
    fallback_rate: float,
) -> float:
    series = prepared.get(symbol)
    if not series:
        return float(fallback_rate)
    timestamps, rates = series
    idx = bisect_right(timestamps, int(time_sec)) - 1
    if idx < 0:
        return float(fallback_rate)
    return float(rates[idx])


def _dedupe_and_sort_bars(bars: Sequence[CanonicalBar]) -> tuple[CanonicalBar, ...]:
    by_ts: dict[int, CanonicalBar] = {}
    for bar in bars:
        by_ts[int(bar.time_sec)] = bar
    return tuple(by_ts[ts] for ts in sorted(by_ts.keys()))


def _sample_skew_kurtosis(returns: Sequence[float]) -> tuple[float, float]:
    """Compute sample skewness and Pearson kurtosis (Normal = 3.0) using stdlib only."""

    clean = [float(r) for r in returns if math.isfinite(float(r))]
    n = len(clean)
    if n < 4:
        return (0.0, 3.0)
    mean_r = statistics.fmean(clean)
    diffs = [r - mean_r for r in clean]
    m2 = sum(d * d for d in diffs) / n
    if m2 <= 1e-18:
        return (0.0, 3.0)
    m3 = sum(d * d * d for d in diffs) / n
    m4 = sum(d * d * d * d for d in diffs) / n
    skew = m3 / (m2 ** 1.5)
    kurt = m4 / (m2 * m2)
    return (
        _to_finite_or_zero(skew),
        kurt if math.isfinite(kurt) and kurt > 0.0 else 3.0,
    )


class _HistorySlice(Sequence[CanonicalBar]):
    """Read-only O(1) prefix view of a symbol's bar history (strictly no look-ahead)."""

    __slots__ = ("_bars", "_end")

    def __init__(self, bars: tuple[CanonicalBar, ...], end: int) -> None:
        self._bars = bars
        self._end = max(0, min(end, len(bars)))

    def __len__(self) -> int:
        return self._end

    def __getitem__(self, index: int | slice) -> Any:
        if isinstance(index, slice):
            start, stop, step = index.indices(self._end)
            return self._bars[start:stop:step]
        if index < 0:
            index += self._end
        if index < 0 or index >= self._end:
            raise IndexError("History slice index out of range.")
        return self._bars[index]


@dataclass(frozen=True)
class BacktestContext:
    """Point-in-time market and account view passed to a multi-asset strategy."""

    time_sec: int
    latest_bars: Mapping[str, CanonicalBar]
    history: Mapping[str, Sequence[CanonicalBar]]
    account: AccountSnapshot
    positions: tuple[CanonicalPosition, ...]
    open_orders: tuple[CanonicalOrder, ...]
    symbol_specs: Mapping[str, SymbolSpec] = field(default_factory=dict)


@dataclass(frozen=True)
class MultiAssetBacktestRequest:
    """Configuration and historical bar inputs for a multi-asset backtest run."""

    bars_by_symbol: Mapping[str, Sequence[CanonicalBar]]
    symbol_specs: Mapping[str, SymbolSpec] = field(default_factory=dict)
    initial_balance: float = 100_000.0
    leverage: float = 1.0
    stop_out_margin_level_pct: float = 50.0
    commission_type: CommissionType = "percent"
    commission_value: float = 0.001
    slippage_bps: float = 0.0
    default_spread_bps: float = 0.0
    funding_rate_8h: float = 0.0
    funding_rates_by_symbol: Mapping[str, Sequence[tuple[int, float]]] | None = None
    fill_timing: FillTiming = "bar_close"
    market_type: MarketKind = "auto"
    currency: str = "USD"
    benchmark_symbol: str | None = None
    benchmark_bars: Sequence[CanonicalBar] | None = None
    periods_per_year: float | None = None
    trials: int = 1

    def payload(self) -> dict[str, Any]:
        return {
            "symbols": list(self.bars_by_symbol.keys()),
            "initialBalance": _to_finite_or_zero(self.initial_balance),
            "leverage": _to_finite_or_zero(self.leverage),
            "stopOutMarginLevelPct": _to_finite_or_zero(self.stop_out_margin_level_pct),
            "commissionType": self.commission_type,
            "commissionValue": _to_finite_or_zero(self.commission_value),
            "slippageBps": _to_finite_or_zero(self.slippage_bps),
            "defaultSpreadBps": _to_finite_or_zero(self.default_spread_bps),
            "fundingRate8h": _to_finite_or_zero(self.funding_rate_8h),
            "fillTiming": self.fill_timing,
            "marketType": self.market_type,
            "currency": self.currency,
            "benchmarkSymbol": self.benchmark_symbol,
            "periodsPerYear": _to_finite(self.periods_per_year),
            "trials": int(self.trials),
        }


@dataclass(frozen=True)
class MultiAssetBacktestResult:
    """Complete deterministic output of a multi-asset backtest run."""

    symbols: tuple[str, ...]
    bar_count: int
    final_equity: float
    final_balance: float
    equity_curve: tuple[dict[str, Any], ...]
    trades: tuple[dict[str, Any], ...]
    rejected_orders: tuple[dict[str, Any], ...]
    metrics: dict[str, Any]
    benchmark_report: BenchmarkReport | None
    risk_report: PortfolioRiskReport | None
    overfit_risk: dict[str, Any]
    orders: tuple[dict[str, Any], ...] = ()

    def payload(self) -> dict[str, Any]:
        """Serialize result to camelCase JSON-safe dict (guaranteed no NaN/Inf)."""

        return {
            "symbols": list(self.symbols),
            "barCount": int(self.bar_count),
            "finalEquity": _to_finite_or_zero(self.final_equity),
            "finalBalance": _to_finite_or_zero(self.final_balance),
            "equityCurve": [_sanitize_json(pt) for pt in self.equity_curve],
            "trades": [_sanitize_json(t) for t in self.trades],
            "rejectedOrders": [_sanitize_json(r) for r in self.rejected_orders],
            "metrics": _sanitize_json(self.metrics),
            "benchmarkReport": (
                self.benchmark_report.payload()
                if self.benchmark_report is not None
                else None
            ),
            "riskReport": (
                self.risk_report.payload()
                if self.risk_report is not None
                else None
            ),
            "overfitRisk": _sanitize_json(self.overfit_risk),
            "orders": [_sanitize_json(o) for o in self.orders],
        }


StrategyCallback = Callable[[BacktestContext], Sequence[OrderRequest] | None]


class MultiAssetBacktester:
    """Chronological event-driven multi-asset backtester sharing a single PaperEngine."""

    def run(
        self,
        request: MultiAssetBacktestRequest,
        strategy: StrategyCallback | Any,
    ) -> MultiAssetBacktestResult:
        """Execute ``strategy`` (callback or ``StrategyBase``) over all symbols without look-ahead."""

        from zonetrading_sdk.runtime.strategy import StrategyBase

        if isinstance(strategy, StrategyBase) or (
            isinstance(strategy, Sequence)
            and not isinstance(strategy, (str, bytes))
            and len(strategy) > 0
            and all(isinstance(s, StrategyBase) for s in strategy)
        ):
            return self.run_strategy(request, strategy)

        if request.fill_timing not in ("bar_close", "next_open"):
            raise ValueError(
                f"Unsupported fill_timing {request.fill_timing!r}; expected 'bar_close' or 'next_open'."
            )

        symbols = tuple(request.bars_by_symbol.keys())
        sorted_bars: dict[str, tuple[CanonicalBar, ...]] = {
            sym: _dedupe_and_sort_bars(request.bars_by_symbol[sym])
            for sym in symbols
        }
        specs: dict[str, SymbolSpec] = {
            sym: request.symbol_specs.get(sym) or _default_spec(sym, request.currency)
            for sym in symbols
        }
        funding_series = _prepare_funding_series(request.funding_rates_by_symbol)
        pending_market_orders: list[tuple[int, OrderRequest]] = []

        timeline = sorted(
            {bar.time_sec for bars in sorted_bars.values() for bar in bars}
        )

        engine = PaperEngine(
            PaperEngineConfig(
                initial_balance=request.initial_balance,
                leverage=request.leverage,
                stop_out_margin_level_pct=request.stop_out_margin_level_pct,
                commission_type=request.commission_type,
                commission_value=request.commission_value,
                slippage_bps=request.slippage_bps,
                default_spread_bps=request.default_spread_bps,
                funding_rate_8h=request.funding_rate_8h,
                currency=request.currency,
            )
        )

        cursors: dict[str, int] = {sym: 0 for sym in symbols}
        latest_bars: dict[str, CanonicalBar] = {}
        pos_opened_at_ms: dict[str, int] = {}
        order_created_at_ms: dict[str, int] = {}
        normalized_trades: list[dict[str, Any]] = []
        seen_closed_count = 0
        rejected_orders: list[dict[str, Any]] = []
        equity_curve: list[dict[str, Any]] = []
        prev_funding_bucket: int | None = None

        def _harvest_closed_trades(sim_ms: int) -> None:
            nonlocal seen_closed_count
            all_closed = engine.closed_trades()
            while seen_closed_count < len(all_closed):
                raw_trade = dict(all_closed[seen_closed_count])
                seen_closed_count += 1
                pos_id = str(raw_trade.get("positionId", ""))
                raw_trade["openedAtMs"] = pos_opened_at_ms.get(pos_id, sim_ms)
                raw_trade["closedAtMs"] = sim_ms
                normalized_trades.append(_sanitize_json(raw_trade))

        def _record_rejection(
            time_sec: int,
            req: OrderRequest,
            *,
            code: str,
            error_type: str,
            reason: str,
        ) -> None:
            rejected_orders.append(
                {
                    "timeSec": int(time_sec),
                    "clientOrderId": req.client_order_id,
                    "symbol": req.symbol,
                    "side": req.side,
                    "orderType": req.order_type,
                    "quantity": _to_finite_or_zero(req.quantity),
                    "code": code,
                    "errorType": error_type,
                    "reason": reason,
                }
            )

        for t in timeline:
            sim_ms = int(t) * 1000
            step_quotes: dict[str, dict[str, float]] = {}
            step_specs: dict[str, SymbolSpec] = {}

            for sym in symbols:
                bars = sorted_bars[sym]
                idx = cursors[sym]
                if idx < len(bars) and bars[idx].time_sec == t:
                    bar = bars[idx]
                    cursors[sym] = idx + 1
                    latest_bars[sym] = bar
                    step_quotes[sym] = _bar_to_quote(bar)
                    step_specs[sym] = specs[sym]

            # 1. Mark-to-market all symbols with bars at timestamp t
            if step_quotes:
                mtm = engine.mark_to_market(step_quotes, specs=step_specs)
                for filled in mtm.get("filledOrders", ()):
                    pos_id = str(filled.get("positionId", ""))
                    if pos_id:
                        pos_opened_at_ms[pos_id] = sim_ms
                for rej in mtm.get("rejectedOrders", ()):
                    rej_entry = dict(rej)
                    rej_entry.setdefault("timeSec", int(t))
                    rejected_orders.append(_sanitize_json(rej_entry))
                _harvest_closed_trades(sim_ms)

            # 1b. Fill queued next_open MARKET orders from previous bar(s) at open[t]
            if pending_market_orders:
                still_pending: list[tuple[int, OrderRequest]] = []
                filled_next_open_symbols: set[str] = set()
                for _sig_t, order_req in pending_market_orders:
                    if order_req.symbol not in step_quotes:
                        still_pending.append((_sig_t, order_req))
                        continue
                    open_quote = _bar_open_quote(latest_bars[order_req.symbol])
                    spec = specs.get(order_req.symbol) or _default_spec(
                        order_req.symbol, request.currency
                    )
                    try:
                        if order_req.reduce_only and order_req.order_type == "MARKET":
                            self._execute_reduce_only(
                                engine=engine,
                                order_req=order_req,
                                quote=open_quote,
                                spec=spec,
                            )
                        else:
                            receipt = engine.place_order(order_req, open_quote, spec)
                            if receipt.status == "FILLED":
                                pos_opened_at_ms[receipt.broker_order_id] = sim_ms
                                filled_next_open_symbols.add(order_req.symbol)
                            elif receipt.status == "PENDING":
                                order_created_at_ms[receipt.broker_order_id] = sim_ms
                    except (
                        InsufficientMarginError,
                        InvalidQuantityError,
                        CanonicalBrokerError,
                    ) as exc:
                        _record_rejection(
                            t,
                            order_req,
                            code=getattr(exc, "code", type(exc).__name__),
                            error_type=type(exc).__name__,
                            reason=str(exc),
                        )
                    _harvest_closed_trades(sim_ms)
                if filled_next_open_symbols:
                    remark_quotes = {
                        sym: step_quotes[sym]
                        for sym in filled_next_open_symbols
                        if sym in step_quotes
                    }
                    if remark_quotes:
                        remark_specs = {
                            sym: step_specs[sym]
                            for sym in remark_quotes
                            if sym in step_specs
                        }
                        remark_mtm = engine.mark_to_market(remark_quotes, specs=remark_specs)
                        for rej in remark_mtm.get("rejectedOrders", ()):
                            rej_entry = dict(rej)
                            rej_entry.setdefault("timeSec", int(t))
                            rejected_orders.append(_sanitize_json(rej_entry))
                        _harvest_closed_trades(sim_ms)
                pending_market_orders = still_pending

            # Optional 8-hour funding accrual (causal funding_rates_by_symbol -> funding_rate_8h fallback)
            if request.funding_rate_8h != 0.0 or funding_series:
                bucket = int(t) // 28800
                if prev_funding_bucket is not None and bucket > prev_funding_bucket:
                    for b in range(prev_funding_bucket + 1, bucket + 1):
                        funding_ts = b * 28800
                        for sym, bar in latest_bars.items():
                            rate = _lookup_causal_funding_rate(
                                funding_series,
                                sym,
                                funding_ts,
                                request.funding_rate_8h,
                            )
                            if rate != 0.0:
                                engine.apply_funding(sym, float(bar.close), funding_rate=rate)
                prev_funding_bucket = bucket

            # 2. Build point-in-time BacktestContext (strictly no look-ahead)
            snap_before = replace(engine.snapshot(), as_of_ms=sim_ms)
            positions_tuple = tuple(
                replace(
                    p,
                    opened_at_ms=pos_opened_at_ms.get(p.position_id, sim_ms),
                )
                for p in engine.positions()
            )
            orders_tuple = tuple(
                replace(
                    o,
                    created_at_ms=order_created_at_ms.get(o.order_id, sim_ms),
                    updated_at_ms=order_created_at_ms.get(o.order_id, sim_ms),
                )
                for o in engine.open_orders()
            )
            history_view: dict[str, Sequence[CanonicalBar]] = {
                sym: _HistorySlice(sorted_bars[sym], cursors[sym])
                for sym in symbols
            }
            ctx = BacktestContext(
                time_sec=int(t),
                latest_bars=dict(latest_bars),
                history=history_view,
                account=snap_before,
                positions=positions_tuple,
                open_orders=orders_tuple,
                symbol_specs=specs,
            )

            # 3. Invoke strategy and execute orders on shared PaperEngine
            submitted = strategy(ctx)
            if submitted:
                for order_req in submitted:
                    if request.fill_timing == "next_open" and order_req.order_type == "MARKET":
                        pending_market_orders.append((int(t), order_req))
                        continue
                    bar_for_sym = latest_bars.get(order_req.symbol)
                    if bar_for_sym is None:
                        _record_rejection(
                            t,
                            order_req,
                            code="NO_MARKET_DATA",
                            error_type="CanonicalBrokerError",
                            reason=f"No market bar available for symbol '{order_req.symbol}' at time_sec={t}.",
                        )
                        continue

                    quote = _bar_to_quote(bar_for_sym)
                    spec = specs.get(order_req.symbol) or _default_spec(
                        order_req.symbol, request.currency
                    )
                    try:
                        if order_req.reduce_only and order_req.order_type == "MARKET":
                            self._execute_reduce_only(
                                engine=engine,
                                order_req=order_req,
                                quote=quote,
                                spec=spec,
                            )
                        else:
                            receipt = engine.place_order(order_req, quote, spec)
                            if receipt.status == "FILLED":
                                pos_opened_at_ms[receipt.broker_order_id] = sim_ms
                            elif receipt.status == "PENDING":
                                order_created_at_ms[receipt.broker_order_id] = sim_ms
                    except (
                        InsufficientMarginError,
                        InvalidQuantityError,
                        CanonicalBrokerError,
                    ) as exc:
                        _record_rejection(
                            t,
                            order_req,
                            code=getattr(exc, "code", type(exc).__name__),
                            error_type=type(exc).__name__,
                            reason=str(exc),
                        )
                    _harvest_closed_trades(sim_ms)

            # 4. Snapshot equity curve at timestamp t
            snap_after = engine.snapshot()
            equity_curve.append(
                {
                    "timeSec": int(t),
                    "equity": _to_finite_or_zero(snap_after.equity),
                    "balance": _to_finite_or_zero(snap_after.balance),
                    "freeMargin": _to_finite_or_zero(snap_after.free_margin),
                }
            )

        final_snap = engine.snapshot()
        final_equity = _to_finite_or_zero(final_snap.equity)
        final_balance = _to_finite_or_zero(final_snap.balance)

        if request.periods_per_year is None:
            ppy = infer_periods_per_year(sorted_bars, market=request.market_type)
        else:
            ppy = float(request.periods_per_year)
            if not math.isfinite(ppy) or ppy <= 0.0:
                ppy = infer_periods_per_year(sorted_bars, market=request.market_type)
        ppy_int = max(1, int(round(ppy)))

        metrics = compute_performance_metrics(
            normalized_trades,
            equity_curve,
            initial_capital=request.initial_balance,
            periods_per_year=ppy_int,
        )

        benchmark_report = self._compute_benchmark(
            request=request,
            sorted_bars=sorted_bars,
            equity_curve=equity_curve,
            periods_per_year=ppy,
        )

        risk_report = self._compute_risk(
            symbols=symbols,
            sorted_bars=sorted_bars,
            timeline=timeline,
            open_positions=engine.positions(),
            final_equity=final_equity,
            periods_per_year=ppy,
        )

        overfit_risk = self._compute_overfit(
            trades=normalized_trades,
            equity_curve=equity_curve,
            metrics=metrics,
            initial_balance=request.initial_balance,
            periods_per_year=ppy,
            trials=request.trials,
        )

        return MultiAssetBacktestResult(
            symbols=symbols,
            bar_count=len(timeline),
            final_equity=final_equity,
            final_balance=final_balance,
            equity_curve=tuple(equity_curve),
            trades=tuple(normalized_trades),
            rejected_orders=tuple(rejected_orders),
            metrics=_sanitize_json(metrics),
            benchmark_report=benchmark_report,
            risk_report=risk_report,
            overfit_risk=_sanitize_json(overfit_risk),
        )

    def run_strategy(
        self,
        request: MultiAssetBacktestRequest,
        strategy: Any,
    ) -> MultiAssetBacktestResult:
        """Execute one or more ``StrategyBase`` actors on ``TradingNode(mode='BACKTEST')``."""

        from zonetrading_sdk.runtime.node import TradingNode, TradingNodeConfig
        from zonetrading_sdk.runtime.strategy import StrategyBase

        strategies: list[StrategyBase]
        if isinstance(strategy, StrategyBase):
            strategies = [strategy]
        elif isinstance(strategy, Sequence) and not isinstance(strategy, (str, bytes)):
            strategies = list(strategy)
        else:
            raise TypeError(
                f"Expected StrategyBase or sequence of StrategyBase, got {type(strategy).__name__}."
            )

        symbols = tuple(request.bars_by_symbol.keys())
        sorted_bars: dict[str, tuple[CanonicalBar, ...]] = {
            sym: _dedupe_and_sort_bars(request.bars_by_symbol[sym])
            for sym in symbols
        }
        timeline = sorted(
            {bar.time_sec for bars in sorted_bars.values() for bar in bars}
        )

        node = TradingNode(
            TradingNodeConfig(
                mode="BACKTEST",
                paper_config=PaperEngineConfig(
                    initial_balance=request.initial_balance,
                    leverage=request.leverage,
                    stop_out_margin_level_pct=request.stop_out_margin_level_pct,
                    commission_type=request.commission_type,
                    commission_value=request.commission_value,
                    slippage_bps=request.slippage_bps,
                    default_spread_bps=request.default_spread_bps,
                    funding_rate_8h=request.funding_rate_8h,
                    currency=request.currency,
                ),
                symbol_specs=request.symbol_specs,
                strict_causality=True,
            )
        )
        for strat in strategies:
            node.add_strategy(strat)

        node_res = node.run_bars(
            request.bars_by_symbol,
            symbol_specs=request.symbol_specs,
        )

        normalized_trades = [_sanitize_json(t) for t in node_res.trades]
        equity_curve = [_sanitize_json(pt) for pt in node_res.equity_curve]
        rejected_orders = [_sanitize_json(r) for r in node_res.rejected_orders]
        orders = tuple(_sanitize_json(o.payload()) for o in node_res.orders)

        final_equity = _to_finite_or_zero(node_res.final_equity)
        final_balance = _to_finite_or_zero(node_res.final_balance)

        if request.periods_per_year is None:
            ppy = infer_periods_per_year(sorted_bars, market=request.market_type)
        else:
            ppy = float(request.periods_per_year)
            if not math.isfinite(ppy) or ppy <= 0.0:
                ppy = infer_periods_per_year(sorted_bars, market=request.market_type)
        ppy_int = max(1, int(round(ppy)))

        metrics = compute_performance_metrics(
            normalized_trades,
            equity_curve,
            initial_capital=request.initial_balance,
            periods_per_year=ppy_int,
        )

        benchmark_report = self._compute_benchmark(
            request=request,
            sorted_bars=sorted_bars,
            equity_curve=equity_curve,
            periods_per_year=ppy,
        )

        open_positions = node.get_positions()
        risk_report = self._compute_risk(
            symbols=symbols,
            sorted_bars=sorted_bars,
            timeline=timeline,
            open_positions=open_positions,
            final_equity=final_equity,
            periods_per_year=ppy,
        )

        overfit_risk = self._compute_overfit(
            trades=normalized_trades,
            equity_curve=equity_curve,
            metrics=metrics,
            initial_balance=request.initial_balance,
            periods_per_year=ppy,
            trials=request.trials,
        )

        return MultiAssetBacktestResult(
            symbols=symbols,
            bar_count=node_res.bar_count,
            final_equity=final_equity,
            final_balance=final_balance,
            equity_curve=tuple(equity_curve),
            trades=tuple(normalized_trades),
            rejected_orders=tuple(rejected_orders),
            metrics=_sanitize_json(metrics),
            benchmark_report=benchmark_report,
            risk_report=risk_report,
            overfit_risk=_sanitize_json(overfit_risk),
            orders=orders,
        )

    @staticmethod
    def _execute_reduce_only(
        *,
        engine: PaperEngine,
        order_req: OrderRequest,
        quote: dict[str, float],
        spec: SymbolSpec,
    ) -> None:
        if not math.isfinite(order_req.quantity) or order_req.quantity <= 0.0:
            raise InvalidQuantityError(
                f"Reduce-only quantity must be positive, got {order_req.quantity}."
            )
        target_side = "LONG" if order_req.side == "SELL" else "SHORT"
        matching = [
            pos
            for pos in engine.positions()
            if pos.symbol == order_req.symbol and pos.side == target_side
        ]
        if not matching:
            raise CanonicalBrokerError(
                f"No open {target_side} position to reduce for {order_req.symbol}.",
                code="NO_POSITION_TO_REDUCE",
                status_code=422,
            )

        remaining = float(order_req.quantity)
        for pos in matching:
            if remaining <= 1e-12:
                break
            close_qty = min(pos.quantity, remaining)
            engine.close_position(pos.position_id, close_qty, quote, spec)
            remaining -= close_qty

    @staticmethod
    def _compute_benchmark(
        *,
        request: MultiAssetBacktestRequest,
        sorted_bars: Mapping[str, tuple[CanonicalBar, ...]],
        equity_curve: Sequence[dict[str, Any]],
        periods_per_year: float,
    ) -> BenchmarkReport | None:
        bench_bars: Sequence[CanonicalBar] | None = None
        if request.benchmark_bars is not None:
            bench_bars = _dedupe_and_sort_bars(request.benchmark_bars)
        elif (
            request.benchmark_symbol is not None
            and request.benchmark_symbol in sorted_bars
        ):
            bench_bars = sorted_bars[request.benchmark_symbol]

        if not bench_bars or len(equity_curve) < 2:
            return None

        bench_idx = 0
        last_bench_close: float | None = None
        aligned_equities: list[float] = []
        aligned_bench: list[float] = []

        for pt in equity_curve:
            t = int(pt["timeSec"])
            while bench_idx < len(bench_bars) and bench_bars[bench_idx].time_sec <= t:
                last_bench_close = float(bench_bars[bench_idx].close)
                bench_idx += 1
            if last_bench_close is not None and math.isfinite(last_bench_close) and last_bench_close > 0.0:
                aligned_equities.append(float(pt["equity"]))
                aligned_bench.append(last_bench_close)

        strat_returns = equity_to_returns(aligned_equities)
        bench_returns = equity_to_returns(aligned_bench)
        return compute_benchmark_report(
            strat_returns,
            bench_returns,
            periods_per_year=periods_per_year,
        )

    @staticmethod
    def _compute_risk(
        *,
        symbols: tuple[str, ...],
        sorted_bars: Mapping[str, tuple[CanonicalBar, ...]],
        timeline: Sequence[int],
        open_positions: Sequence[CanonicalPosition],
        final_equity: float,
        periods_per_year: float,
    ) -> PortfolioRiskReport | None:
        if not symbols:
            return None

        # Build forward-filled close series aligned to common timeline for each symbol
        aligned_closes: dict[str, list[float]] = {sym: [] for sym in symbols}
        cursors = {sym: 0 for sym in symbols}
        last_close: dict[str, float | None] = {sym: None for sym in symbols}

        for t in timeline:
            for sym in symbols:
                bars = sorted_bars[sym]
                idx = cursors[sym]
                while idx < len(bars) and bars[idx].time_sec <= t:
                    last_close[sym] = float(bars[idx].close)
                    idx += 1
                cursors[sym] = idx

            if all(last_close[sym] is not None for sym in symbols):
                for sym in symbols:
                    aligned_closes[sym].append(float(last_close[sym]))  # type: ignore[arg-type]

        return_series: dict[str, list[float]] = {}
        for sym in symbols:
            if len(aligned_closes[sym]) >= 2:
                return_series[sym] = equity_to_returns(aligned_closes[sym])
            else:
                return_series[sym] = equity_to_returns(
                    [float(b.close) for b in sorted_bars[sym]]
                )

        # Weight by final open position value if positions are open; else equal weights
        notional_by_sym: dict[str, float] = {sym: 0.0 for sym in symbols}
        for pos in open_positions:
            if pos.symbol in notional_by_sym:
                notional_by_sym[pos.symbol] += abs(
                    float(pos.quantity) * float(pos.current_price)
                )
        total_notional = sum(notional_by_sym.values())
        if total_notional > 1e-12:
            weights = {
                sym: notional_by_sym[sym] / total_notional for sym in symbols
            }
        else:
            eq_w = 1.0 / len(symbols)
            weights = {sym: eq_w for sym in symbols}

        return compute_portfolio_risk_report(
            return_series,
            weights,
            portfolio_value=max(0.0, final_equity),
            periods_per_year=periods_per_year,
        )

    @staticmethod
    def _compute_overfit(
        *,
        trades: Sequence[dict[str, Any]],
        equity_curve: Sequence[dict[str, Any]],
        metrics: Mapping[str, Any],
        initial_balance: float,
        periods_per_year: float,
        trials: int,
    ) -> dict[str, Any]:
        ppy_int = max(1, int(round(periods_per_year)))
        is_eq, oos_eq = split_is_oos(equity_curve, in_sample_ratio=0.7)

        if is_eq:
            split_ms = int(is_eq[-1]["timeSec"]) * 1000
            is_trades = [t for t in trades if int(t.get("closedAtMs", 0)) <= split_ms]
            oos_trades = [t for t in trades if int(t.get("closedAtMs", 0)) > split_ms]
            is_init = float(is_eq[0].get("equity", initial_balance))
            oos_init = float(oos_eq[0].get("equity", is_eq[-1].get("equity", initial_balance))) if oos_eq else is_init
        else:
            is_trades = []
            oos_trades = []
            is_init = float(initial_balance)
            oos_init = float(initial_balance)

        is_metrics = compute_performance_metrics(
            is_trades,
            is_eq,
            initial_capital=is_init,
            periods_per_year=ppy_int,
        )
        oos_metrics = compute_performance_metrics(
            oos_trades,
            oos_eq,
            initial_capital=oos_init,
            periods_per_year=ppy_int,
        )
        base_overfit = assess_overfit_risk(is_metrics, oos_metrics)

        eq_values = [float(pt["equity"]) for pt in equity_curve]
        strat_returns = equity_to_returns(eq_values)
        raw_ann_sharpe = metrics.get("sharpe")
        if raw_ann_sharpe is not None and math.isfinite(float(raw_ann_sharpe)):
            per_period_sharpe = float(raw_ann_sharpe) / math.sqrt(periods_per_year)
        else:
            per_period_sharpe = 0.0

        skew, kurtosis = _sample_skew_kurtosis(strat_returns)
        dsr = deflated_sharpe_ratio(
            per_period_sharpe,
            trials=max(1, int(trials)),
            n_obs=len(strat_returns),
            skew=skew,
            kurtosis=kurtosis,
        )

        return {
            **base_overfit,
            "deflatedSharpe": dsr.payload(),
        }


__all__ = [
    "BacktestContext",
    "MultiAssetBacktestRequest",
    "MultiAssetBacktestResult",
    "MultiAssetBacktester",
    "StrategyCallback",
]
