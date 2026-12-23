# ZoneTrading Quant & Portfolio Investment SDK — Contract (Gate 0)

> **Status:** Draft for Gate 0 Review (`feat/sdk-quant-investment-suite`)
> **Owner:** Lead Orchestrator (Coordinator)
> **Scope:** Canonical data contracts, numerical/financial safety invariants, REST API surface, and Wave 1–3 Disjoint File Ownership for upgrading `core/zonetrading_sdk/` into a zero-heavy-dependency Quant Trading & Portfolio Investing Library.

---

## 0. Global Invariants & Constraints (Mandatory for All Workers)

1. **Zero Heavy Mandatory Dependencies:**
   - All core math, statistics, optimization, corporate actions, screening, and multi-asset backtesting modules MUST use **Python stdlib only** (`math`, `statistics`, `dataclasses`, `datetime`, `decimal`, `gzip`, `json`, `random`, `pathlib`, `typing`, etc.).
   - No mandatory `numpy`, `pandas`, `scipy`, `ccxt`, or `MetaTrader5` imports.
   - `core/zonetrading_sdk/storage/parquet_cache.py` MUST default to stdlib **JSONL / gzip** (`.jsonl.gz`), and only **lazy-import** `pyarrow` / `duckdb` inside optional adapter methods if installed.
2. **Numerical Safety (Zero `NaN` / `Inf`):**
   - Every numeric output in dataclasses and `.payload()` dicts MUST be a finite `float` (`math.isfinite(x) == True`) or `None` when mathematically undefined (e.g., zero variance, empty input, division by zero).
   - `json.dumps(result.payload(), allow_nan=False)` MUST always succeed.
3. **Financial & Account Safety:**
   - **Strict `REAL` vs `VIRTUAL` (`DEMO` / `PAPER` / `CONTEST`) separation:** Never mix real and virtual equity in optimization, rebalancing, or risk aggregation unless explicitly requested on a single segregated bucket.
   - **Broker Capability & Market Rules:** Never emit `SELL` short orders for `supports_short=False` instruments (e.g., VN equities); always round quantities to `SymbolSpec.qty_step` (e.g., lot `100` for VN-Stock, `min_qty=100`).
   - **Zero Live Side-Effects in Tests:** All unit/integration tests run on synthetic data, `PaperEngine`, or mock transports. Never touch live MT5 or live exchange endpoints; never commit `.env` or secrets.
4. **Conventions:**
   - Every module begins with `from __future__ import annotations`.
   - Public schema types are `@dataclass(frozen=True)` with snake_case attributes in Python and a `.payload() -> dict[str, Any]` method returning **camelCase** JSON-safe dicts (matching `core/zonetrading_sdk/models.py` and `ohlc/models.py`).
   - Timestamps are **UTC epoch seconds (`int`)** for bar/series timestamps (`timeSec`), and **UTC epoch milliseconds (`int`)** for order/execution timestamps (`asOfMs` / `createdAtMs`), consistent with `ohlc/models.py` and `models.py`.

---

## 1. Corporate Actions & Adjusted OHLC (`equities/corporate_actions.py`)

### 1.1 `CorporateAction`
```python
CorporateActionKind = Literal["split", "cash_dividend", "stock_dividend", "rights_issue"]

@dataclass(frozen=True)
class CorporateAction:
    symbol: str
    kind: CorporateActionKind
    ex_date_sec: int            # UTC epoch seconds (start of ex-date session)
    ratio: float = 1.0          # split: 2.0 means 2-for-1 (price / 2, volume * 2)
                                # stock_dividend: 0.2 means +20% shares (factor = 1 / 1.2)
                                # rights_issue: new_shares_per_old_share (e.g. 0.5)
    cash_amount: float = 0.0    # cash_dividend: cash per share in quote currency
    subscription_price: float = 0.0  # rights_issue: issue price per new share
    currency: str = "VND"
    note: str = ""
```
**`.payload()` keys:** `symbol`, `kind`, `exDateSec`, `ratio`, `cashAmount`, `subscriptionPrice`, `currency`, `note`.

### 1.2 `AdjustedBar`
Extends/wraps `CanonicalBar` (from `zonetrading_sdk.ohlc.models`) without mutating raw bars:
```python
@dataclass(frozen=True)
class AdjustedBar:
    time_sec: int
    open: float
    high: float
    low: float
    close: float
    volume: float
    raw_close: float
    adjustment_factor: float    # Cumulative backward multiplier applied to pre-ex-date OHLC
    source: str = ""
    timeframe: str = ""
    closed: bool = True
```
**Adjustment Math (Backward-Adjusted, TradingView/CRSP standard):**
For all bars with `bar.time_sec < action.ex_date_sec`, let `P_prev` be the last bar close strictly before `ex_date_sec`:
- `split` (`ratio > 0`): `price_factor = 1.0 / ratio`, `volume_factor = ratio`.
- `stock_dividend` (`ratio > 0`, e.g., `0.2` for 20%): `price_factor = 1.0 / (1.0 + ratio)`, `volume_factor = 1.0 + ratio`.
- `cash_dividend` (`0 < cash_amount < P_prev`): `price_factor = (P_prev - cash_amount) / P_prev`, `volume_factor = 1.0` (if `cash_amount >= P_prev`, clamp safely or skip with warning; never produce negative/NaN price).
- `rights_issue` (`ratio > 0`, `subscription_price >= 0`): Theoretical Ex-Rights Price `TERP = (P_prev + ratio * subscription_price) / (1.0 + ratio)`, `price_factor = TERP / P_prev`, `volume_factor = P_prev / TERP`.
- Multiple actions are applied chronologically (cumulative product of factors), preserving OHLC invariants (`low <= min(open, close) <= max(open, close) <= high`).

**Primary Function:**
- `adjust_bars(bars: Sequence[CanonicalBar], actions: Sequence[CorporateAction]) -> list[AdjustedBar]`

---

## 2. Benchmark, Portfolio Risk, Regime & Deflated Sharpe (`quant/`)

### 2.1 `BenchmarkReport` (`quant/benchmark.py`)
Compares periodic strategy returns `strategy_returns: Sequence[float]` against benchmark returns `benchmark_returns: Sequence[float]` (e.g., VN-Index, S&P500, BTC Buy & Hold).
```python
@dataclass(frozen=True)
class BenchmarkReport:
    observations: int
    periods_per_year: float
    risk_free_rate_annual: float
    strategy_total_return: float
    benchmark_total_return: float
    strategy_cagr: float | None
    benchmark_cagr: float | None
    alpha_annual: float | None         # Jensen's Alpha (annualized)
    beta: float | None                 # Cov(Rs, Rb) / Var(Rb)
    r_squared: float | None            # corr(Rs, Rb)^2
    tracking_error_annual: float | None
    information_ratio: float | None    # Annualized active return / tracking error
    treynor_ratio: float | None        # (Rp_ann - Rf) / beta
    capture_ratio_up: float | None     # Strategy geom/avg return on Rb > 0 vs Rb > 0
    capture_ratio_down: float | None   # Strategy return on Rb < 0 vs Rb < 0
```
**`.payload()` keys:** `observations`, `periodsPerYear`, `riskFreeRateAnnual`, `strategyTotalReturn`, `benchmarkTotalReturn`, `strategyCagr`, `benchmarkCagr`, `alpha`, `beta`, `rSquared`, `trackingError`, `informationRatio`, `treynorRatio`, `captureRatioUp`, `captureRatioDown`.

**Primary Functions:**
- `equity_to_returns(equity_curve: Sequence[float]) -> list[float]`
- `compute_benchmark_report(strategy_returns: Sequence[float], benchmark_returns: Sequence[float], *, periods_per_year: float = 252.0, risk_free_rate_annual: float = 0.0) -> BenchmarkReport`

### 2.2 `PortfolioRiskReport` (`quant/risk_analytics.py`)
```python
@dataclass(frozen=True)
class VarCvarMetric:
    confidence: float                  # e.g. 0.95 or 0.99
    historical_var_pct: float          # Positive loss % (e.g. 2.5 means -2.5% loss)
    historical_cvar_pct: float         # Expected Shortfall (positive loss %)
    parametric_var_pct: float          # Normal-approx VaR (positive loss %)

@dataclass(frozen=True)
class StressScenarioResult:
    name: str                          # e.g. "equity_shock_minus_10pct"
    shock_pct: float                   # e.g. -10.0
    vol_multiplier: float              # e.g. 2.0
    estimated_pnl_pct: float
    estimated_pnl_value: float
    stressed_var_95_pct: float

@dataclass(frozen=True)
class PortfolioRiskReport:
    symbols: tuple[str, ...]
    weights: dict[str, float]
    portfolio_volatility_annual: float | None
    correlation_matrix: dict[str, dict[str, float]]
    covariance_matrix: dict[str, dict[str, float]]
    var_95: VarCvarMetric
    var_99: VarCvarMetric
    stress_tests: tuple[StressScenarioResult, ...]
```
**`.payload()` keys:** `symbols`, `weights`, `portfolioVolatilityAnnual`, `correlationMatrix`, `covarianceMatrix`, `var95`, `var99`, `stressTests`.

**Primary Functions:**
- `correlation_matrix(return_series: Mapping[str, Sequence[float]]) -> dict[str, dict[str, float]]`
- `covariance_matrix(return_series: Mapping[str, Sequence[float]], *, ddof: int = 1) -> dict[str, dict[str, float]]`
- `historical_var_cvar(returns: Sequence[float], *, confidence: float = 0.95) -> tuple[float, float]`
- `parametric_var(returns: Sequence[float], *, confidence: float = 0.95) -> float`
- `stress_test_scenarios(returns: Sequence[float], *, portfolio_value: float = 100000.0, scenarios: Sequence[dict[str, Any]] | None = None) -> list[StressScenarioResult]`
- `compute_portfolio_risk_report(return_series: Mapping[str, Sequence[float]], weights: Mapping[str, float], *, portfolio_value: float = 100000.0, periods_per_year: float = 252.0) -> PortfolioRiskReport`

### 2.3 `RegimeState` & `DeflatedSharpeReport` (`quant/regime.py`)
```python
RegimeLabel = Literal["TREND_UP", "TREND_DOWN", "SIDEWAY", "HIGH_VOL"]

@dataclass(frozen=True)
class RegimeState:
    label: RegimeLabel
    adx: float | None
    trend_slope: float | None          # Normalized linear regression slope of close
    volatility_pct: float | None       # Rolling return std (annualized or per-bar %)
    volatility_percentile: float | None  # 0..100 percentile vs lookback window
    confidence: float                  # 0.0..1.0

@dataclass(frozen=True)
class DeflatedSharpeReport:
    observed_sharpe: float
    benchmark_sharpe: float            # Expected max Sharpe under null given `trials`
    deflated_sharpe_prob: float        # DSR probability in [0.0, 1.0] (Bailey & López de Prado)
    trials: int
    observations: int
    skewness: float
    excess_kurtosis: float
    is_statistically_significant: bool # True when deflated_sharpe_prob >= 0.95
```
**Primary Functions:**
- `detect_market_regime(bars: Sequence[CanonicalBar | Mapping[str, Any]], *, adx_period: int = 14, slope_period: int = 20, vol_period: int = 20, vol_lookback: int = 100) -> RegimeState`
- `deflated_sharpe_ratio(sharpe: float, *, trials: int, n_obs: int, skew: float = 0.0, kurtosis: float = 3.0) -> DeflatedSharpeReport`
  *(Note: `kurtosis` accepts Pearson kurtosis where Normal = `3.0`; `excess_kurtosis = kurtosis - 3.0`.)*

---

## 3. Portfolio Optimization & Rebalancing (`portfolio/`)

### 3.1 `AllocationPlan` (`portfolio/optimizer.py`)
```python
AllocationMethod = Literal[
    "equal_weight",
    "inverse_volatility",
    "risk_parity",
    "min_variance",
    "max_sharpe",
]

@dataclass(frozen=True)
class AllocationPlan:
    method: AllocationMethod
    weights: dict[str, float]          # Guaranteed sum(weights.values()) == 1.0 (±1e-6), all >= min_weight
    expected_return_annual: float | None
    expected_volatility_annual: float | None
    expected_sharpe: float | None
    risk_contributions: dict[str, float]  # Fraction of total variance per symbol (sum == 1.0 when vol > 0)
    iterations: int = 0
    converged: bool = True
```
**Primary Functions:**
- `equal_weight(symbols: Sequence[str]) -> AllocationPlan`
- `inverse_volatility(return_series: Mapping[str, Sequence[float]], *, min_weight: float = 0.0, max_weight: float = 1.0) -> AllocationPlan`
- `risk_parity(return_series: Mapping[str, Sequence[float]], *, min_weight: float = 0.0, max_weight: float = 1.0, max_iter: int = 500, tol: float = 1e-8) -> AllocationPlan`
- `min_variance(return_series: Mapping[str, Sequence[float]], *, min_weight: float = 0.0, max_weight: float = 1.0, max_iter: int = 500, tol: float = 1e-8) -> AllocationPlan`
- `max_sharpe(return_series: Mapping[str, Sequence[float]], *, risk_free_rate_annual: float = 0.0, periods_per_year: float = 252.0, min_weight: float = 0.0, max_weight: float = 1.0, max_iter: int = 500) -> AllocationPlan`

### 3.2 `RebalanceOrderProposal` & `RebalancePlan` (`portfolio/rebalancer.py`)
```python
@dataclass(frozen=True)
class RebalanceOrderProposal:
    symbol: str
    side: Literal["BUY", "SELL"]
    quantity: float                    # Rounded down to SymbolSpec.qty_step; >= min_qty
    estimated_price: float
    estimated_notional: float
    current_weight: float
    target_weight: float
    drift: float                       # current_weight - target_weight
    provider_id: str = ""
    account_id: str = ""
    action_hint: Literal["open_or_add", "close_partial", "close_full"] = "open_or_add"
    warnings: tuple[str, ...] = ()

@dataclass(frozen=True)
class RebalancePlan:
    total_equity: float
    reporting_currency: str
    drift_threshold: float
    max_abs_drift: float
    needs_rebalance: bool
    current_weights: dict[str, float]
    target_weights: dict[str, float]
    orders: tuple[RebalanceOrderProposal, ...]
    skipped: tuple[dict[str, Any], ...]  # Symbols skipped (below drift, below min_qty, or short blocked)
```
**Compatibility with `BE.agent_proposals` (without mutating `BE.agent_risk.py`):**
- `RebalancePlan.to_portfolio_adjustment_payload() -> dict[str, Any]`
  Emits `{"changes": [...]}` containing ONLY reduce/exit legs mapped to `BE.agent_risk.ALLOWED_ADJUSTMENT_ACTIONS` (`"close_partial"` or `"close_full"`), ready for `agent_proposals.create_proposal(..., kind="portfolio_adjustment", payload=...)`.
- `RebalancePlan.to_live_order_payloads() -> list[dict[str, Any]]`
  Emits `live_order` payloads (`symbol`, `side="BUY"`, `orderType="MARKET"`, `quantity`, `providerId`, `accountId`, `rationale`) for BUY/increase legs, ready for `agent_proposals.create_proposal(..., kind="live_order", payload=...)`.
- **VN-Stock / Long-Only Enforcement:** If `supports_short=False` (or `symbol_spec` / capability disallows shorting), a SELL order is strictly capped at `current_qty` (never turns a long position negative) and rounded to `qty_step` (e.g., `100` shares).

---

## 4. Equities Fundamentals & Universe Screener (`equities/`)

### 4.1 `FundamentalSnapshot` (`equities/fundamentals.py`)
```python
@dataclass(frozen=True)
class FundamentalSnapshot:
    symbol: str
    pe: float | None = None
    pb: float | None = None
    roe: float | None = None                 # Ratio or % consistently documented: decimal (0.18 = 18%)
    roa: float | None = None
    eps_growth: float | None = None
    revenue_growth: float | None = None
    debt_to_equity: float | None = None
    free_cash_flow: float | None = None
    market_cap: float | None = None
    avg_daily_value: float | None = None     # Liquidity filter (e.g., VND or USD/day)
    sector: str = ""
    currency: str = "VND"
    as_of_sec: int = 0

@dataclass(frozen=True)
class FactorScore:
    symbol: str
    value_score: float | None                # Normalized 0..100
    quality_score: float | None              # Normalized 0..100
    growth_score: float | None               # Normalized 0..100
    momentum_score: float | None             # Normalized 0..100
    composite_score: float                   # Weighted average 0..100
```
**Primary Function:**
- `score_universe_factors(snapshots: Sequence[FundamentalSnapshot], *, momentum_returns: Mapping[str, float] | None = None, weights: Mapping[str, float] | None = None) -> list[FactorScore]`

### 4.2 `ScreenerRule` & `UniverseScreener` (`equities/screener.py`)
```python
ScreenerOperator = Literal["gt", "gte", "lt", "lte", "eq", "between"]
ScreenerDomain = Literal["fundamental", "technical", "liquidity", "factor"]

@dataclass(frozen=True)
class ScreenerRule:
    field: str                               # e.g. "pe", "roe", "rsi_14", "sma_20_above_sma_50", "avg_daily_value", "composite_score"
    operator: ScreenerOperator
    value: float                             # Lower bound for "between"
    upper_value: float | None = None         # Upper bound for "between"
    domain: ScreenerDomain = "fundamental"
    required: bool = True                    # If False, missing metric does not fail rule

@dataclass(frozen=True)
class ScreenerCandidate:
    symbol: str
    passed: bool
    composite_score: float
    matched_rules: tuple[str, ...]
    failed_rules: tuple[str, ...]
    metrics: dict[str, float | None]         # Merged fundamental + technical + factor values
```
**Built-in Technical Metrics** (computed via `zonetrading_sdk.indicators.ta`):
- `close`, `sma_20`, `sma_50`, `ema_20`, `rsi_14`, `atr_14`, `return_20d`, `return_60d`, `avg_daily_value` (fallback `close * volume` mean if not provided in `FundamentalSnapshot`), `price_above_sma_50` (`1.0`/`0.0`), `sma_20_above_sma_50` (`1.0`/`0.0`).

---

## 5. Multi-Asset Backtester & Historical Cache (`backtest/` & `storage/`)

### 5.1 `MultiAssetBacktestRequest` & `MultiAssetBacktestResult` (`backtest/multi_asset.py`)
```python
@dataclass(frozen=True)
class MultiAssetBacktestRequest:
    bars_by_symbol: Mapping[str, Sequence[CanonicalBar]]
    symbol_specs: Mapping[str, SymbolSpec] = field(default_factory=dict)
    initial_balance: float = 100_000.0
    leverage: float = 1.0
    stop_out_margin_level_pct: float = 50.0
    commission_type: Literal["percent", "cash_per_lot", "cash_per_order"] = "percent"
    commission_value: float = 0.001
    slippage_bps: float = 0.0
    default_spread_bps: float = 0.0
    funding_rate_8h: float = 0.0
    currency: str = "USD"
    benchmark_symbol: str | None = None      # Optional symbol in bars_by_symbol or external series
    benchmark_bars: Sequence[CanonicalBar] | None = None
    periods_per_year: float = 252.0
    trials: int = 1                          # Number of parameter trials for DSR / overfit check

@dataclass(frozen=True)
class MultiAssetBacktestResult:
    symbols: tuple[str, ...]
    bar_count: int
    final_equity: float
    final_balance: float
    equity_curve: tuple[dict[str, Any], ...] # [{"timeSec": int, "equity": float, "balance": float, "freeMargin": float}]
    trades: tuple[dict[str, Any], ...]       # Closed trades from PaperEngine
    rejected_orders: tuple[dict[str, Any], ...]  # Margin/validation rejections recorded without crashing
    metrics: dict[str, Any]                  # Output of quant.metrics.compute_performance_metrics
    benchmark_report: BenchmarkReport | None
    risk_report: PortfolioRiskReport | None
    overfit_risk: dict[str, Any]             # Output of quant.validation.assess_overfit_risk + DSR
```
**Execution Semantics:**
- Event-driven chronological loop over the sorted union of unique `time_sec` across `bars_by_symbol`.
- At each timestamp `t`:
  1. Update `PaperEngine.on_price_update(symbol, bar)` for every symbol that has a bar at `t` (triggers SL/TP, pending fills, margin/stop-out).
  2. Invoke `strategy(context)` where `context` provides current `time_sec`, latest bars per symbol, history slice (no look-ahead!), and `engine.get_account_snapshot()` / `engine.get_positions()`.
  3. Execute returned `OrderRequest` list sequentially on the shared `PaperEngine`; if `InsufficientMarginError` or `InvalidQuantityError` occurs, record into `rejected_orders` and continue deterministically.
  4. Snapshot `equity_curve` point at `t`.

### 5.2 Historical Bar Cache (`storage/parquet_cache.py`)
- Default backend: stdlib `gzip` + JSONL (`<root>/<source>/<symbol>/<timeframe>.jsonl.gz`), zero external dependencies.
- Optional backend: `"parquet"` / `"duckdb"` via lazy import (`import pyarrow`, `import duckdb`); raises clear `ImportError` only if caller explicitly asks for `backend="parquet"`/`"duckdb"` without installing them, while `backend="auto"` transparently uses Parquet if available else JSONL-gzip.
- Methods: `save_bars(source, symbol, timeframe, bars)`, `load_bars(source, symbol, timeframe, start_sec=None, end_sec=None) -> list[CanonicalBar]`, `list_cached() -> list[dict[str, Any]]`.

---

## 6. REST API Surface (`core/BE/quant_routes.py`)

Prefix: `/api/quant`, registered in `core/BE/app.py` (`app.include_router(quant_router)`).
Auth: Accepts **Human JWT** OR **Scoped Agent PAT** (`agent_auth.resolve_principal` + scope enforcement).

| Endpoint | Method | Required Scope (if Agent) | Purpose |
| --- | :---: | --- | --- |
| `/api/quant/benchmark-risk` | `POST` | `read:portfolio` or `run:backtest` | Computes `BenchmarkReport`, `PortfolioRiskReport`, optional `RegimeState` & `DeflatedSharpeReport` from submitted return/equity series. |
| `/api/quant/rebalance/plan` | `POST` | `read:portfolio` (and `propose:live` if `createProposal=true`) | Runs optimizer (`method`) + `RebalancePlan`. If `createProposal=true`, pushes reduce legs as `portfolio_adjustment` proposal and/or buy legs as `live_order` proposals into `BE.agent_proposals` (never executes live directly). |
| `/api/quant/screen` | `POST` | `read:market` or `run:backtest` | Runs `UniverseScreener` on submitted `FundamentalSnapshot` + optional OHLC bars + `ScreenerRule` list, returning ranked `ScreenerCandidate` list. |

---

## 7. Wave 1–3 Disjoint File Ownership Matrix

| Wave | Worker | Write Scope (Exclusive) | Read-Only Dependencies |
| :---: | --- | --- | --- |
| **1** | `quant-risk-benchmark` | `core/zonetrading_sdk/quant/{benchmark,risk_analytics,regime}.py`<br>`core/zonetrading_sdk/tests/test_quant_advanced.py` | `quant/metrics.py`, `ohlc/models.py` |
| **1** | `portfolio-optimizer-rebalancer` | `core/zonetrading_sdk/portfolio/{optimizer,rebalancer}.py`<br>`core/zonetrading_sdk/tests/test_portfolio_optimizer.py` | `models.py`, `capabilities.py`, `portfolio/aggregator.py`, `quant/sizing.py` |
| **1** | `equities-corp-actions-screener` | `core/zonetrading_sdk/equities/{__init__,corporate_actions,fundamentals,screener}.py`<br>`core/zonetrading_sdk/tests/test_equities_screener.py` | `ohlc/models.py`, `indicators/ta.py` |
| **2** | `multi-asset-backtester` | `core/zonetrading_sdk/backtest/{__init__,multi_asset}.py`<br>`core/zonetrading_sdk/storage/{__init__,parquet_cache}.py`<br>`core/zonetrading_sdk/tests/test_multi_asset_backtest.py` | `paper/engine.py`, `quant/*`, `ohlc/models.py` |
| **2** | `quant-api-exports` | `core/BE/quant_routes.py`<br>`core/BE/test_quant_routes.py`<br>`core/BE/app.py` (+2 lines)<br>`core/zonetrading_sdk/__init__.py`<br>`core/zonetrading_sdk/quant/__init__.py`<br>`core/zonetrading_sdk/portfolio/__init__.py` | Wave 1 & 2 modules, `BE/agent_auth.py`, `BE/agent_proposals.py` |
| **3** | `qa-quant-auditor` | **Read-only** (no feature edits; runs tests + audit report) | Entire repo |
