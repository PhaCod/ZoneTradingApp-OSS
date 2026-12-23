export type StrategyLifecycleStatus =
  | 'draft'
  | 'validated'
  | 'backtested'
  | 'paper_running'
  | 'live_proposed'
  | 'live_running'
  | 'paused'
  | 'stopped';

export const LIFECYCLE_STAGES = [
  'draft',
  'validated',
  'backtested',
  'paper_running',
  'live_proposed',
] as const;

export type StrategySourceActor = 'codex' | 'claude' | 'internal_ai' | 'manual' | 'agent' | 'user';

export type StrategyMarketCategory = 'crypto' | 'vn_stock' | 'forex_mt5';

export type ExecutionMode = 'PAPER' | 'DEMO' | 'REAL';

export type BacktestMode = 'single_pine' | 'multi_asset' | 'walk_forward' | 'param_sweep';

export type OverfitRiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export interface StrategyRiskConfig {
  maxLot?: number;
  maxDailyLossPct?: number;
  allowedSymbols?: string[];
}

export interface StrategyVersion {
  id: string;
  strategyId: string;
  versionNumber: number;
  sourceCode: string;
  params: Record<string, unknown>;
  notes?: string;
  createdAt: string;
}

export interface EquityCurvePoint {
  time: number;
  equity: number;
  drawdownPct?: number;
}

export interface BacktestTrade {
  id?: string;
  symbol?: string;
  side: 'BUY' | 'SELL' | string;
  entryTime?: number | string;
  exitTime?: number | string;
  entryPrice?: number;
  exitPrice?: number;
  quantity?: number;
  pnl?: number;
  pnlPct?: number;
  reason?: string;
}

export interface BacktestMetrics {
  netProfit?: number;
  netProfitPct?: number;
  winRate?: number;
  profitFactor?: number;
  sharpe?: number;
  sharpeRatio?: number;
  maxDrawdownPct?: number;
  expectancy?: number;
  totalTrades?: number;
  overfitRisk?: OverfitRiskLevel;
  deflatedSharpe?: number;
  monteCarloDd95?: number;
}

export interface BacktestRun {
  id: string;
  strategyId: string;
  strategyVersionId?: string | null;
  mode: BacktestMode | string;
  symbolOrBasket: string;
  timeframe: string;
  metrics: BacktestMetrics;
  equityCurve: EquityCurvePoint[];
  trades: BacktestTrade[];
  createdAt: string;
}

export interface StrategyOrder {
  id: string;
  strategyId: string;
  strategyVersionId?: string | null;
  deploymentId?: string | null;
  executionMode: ExecutionMode | string;
  brokerAccount: string;
  symbol: string;
  timeframe?: string;
  side: 'BUY' | 'SELL' | string;
  orderType?: string;
  quantity: number;
  entryPrice?: number | null;
  exitPrice?: number | null;
  fee?: number | null;
  slippage?: number | null;
  pnl?: number | null;
  signalReason?: string | null;
  status: string;
  orderTag?: string | null;
  createdAt: string;
  closedAt?: string | null;
}

export interface StrategyOrderStats {
  totalOrders: number;
  filledOrders?: number;
  realOrders?: number;
  paperOrders?: number;
  demoOrders?: number;
  netPnl?: number;
  winRate?: number;
}

export interface StrategyRecord {
  id: string;
  name: string;
  description?: string;
  sourceType?: 'pine' | 'python' | string;
  symbol: string;
  symbols?: string[];
  timeframe: string;
  lifecycleStatus: StrategyLifecycleStatus | string;
  createdByActor: StrategySourceActor | string;
  createdByLabel?: string;
  latestVersionNumber?: number;
  sourceCode?: string;
  params?: Record<string, unknown>;
  riskConfig?: StrategyRiskConfig;
  latestBacktest?: BacktestRun | null;
  orderStats?: StrategyOrderStats | null;
  createdAt: string;
  updatedAt: string;
}

export interface StrategyDetail extends StrategyRecord {
  versions: StrategyVersion[];
  backtests?: BacktestRun[];
  orders?: StrategyOrder[];
}

export interface StrategiesListResponse {
  strategies: StrategyRecord[];
  count: number;
}

export interface BacktestHistoryResponse {
  backtests: BacktestRun[];
  count: number;
}

export interface StrategyOrdersResponse {
  orders: StrategyOrder[];
  count: number;
}

export type StrategyWsEventType =
  | 'strategy_updated'
  | 'backtest_completed'
  | 'strategy_order_updated';

export interface StrategyWsEvent {
  type: StrategyWsEventType;
  strategyId?: string;
  payload?: Record<string, unknown>;
  ts?: string;
}

export interface CreateStrategyPayload {
  name: string;
  symbol: string;
  timeframe: string;
  engine?: 'pine' | 'python_sdk' | string;
  lifecycleStatus?: string;
  sourceCode?: string;
  params?: Record<string, unknown>;
  notes?: string;
  createdByLabel?: string;
}

export interface RunBacktestPayload {
  source: string;
  symbol: string;
  timeframe: string;
  limit?: number;
  capital?: number;
  slippage?: number;
  strategyId?: string;
  strategyVersionId?: string;
  inputs?: Record<string, unknown>;
}

export interface RunBacktestResponse {
  ok: boolean;
  metrics?: BacktestMetrics;
  equityCurve?: EquityCurvePoint[];
  trades?: BacktestTrade[];
  diagnostics?: {
    errors?: string[];
    warnings?: string[];
  };
  durationMs?: number;
  timedOut?: boolean;
  backtestRunId?: string;
}

export interface WalkForwardPayload {
  symbol: string;
  timeframe: string;
  limit?: number;
  numWindows?: number;
  trainRatio?: number;
  minTrades?: number;
  strategy?: 'ema_crossover' | 'rsi_reversion';
  initialCapital?: number;
}

export interface WalkForwardResponse {
  symbol?: string;
  timeframe?: string;
  totalBars: number;
  numWindows: number;
  trainRatio: number;
  inSampleMetrics: BacktestMetrics;
  outOfSampleMetrics: BacktestMetrics;
  overfitRisk:
    | OverfitRiskLevel
    | {
        level?: OverfitRiskLevel;
        riskLevel?: OverfitRiskLevel;
        score?: number;
        reasons?: string[];
        warnings?: string[];
      };
}

export interface MonteCarloPayload {
  tradePnls: number[];
  initialCapital?: number;
  simulations?: number;
  seed?: number;
}

export interface MonteCarloResponse {
  tradeCount: number;
  initialCapital: number;
  seed: number;
  simulations?: number;
  dd50Pct?: number;
  dd95Pct?: number;
  dd99Pct?: number;
  medianDrawdownPct?: number;
  p95DrawdownPct?: number;
  p99DrawdownPct?: number;
  ruinProbability?: number;
}

export interface PineValidateResponse {
  ok: boolean;
  decl?: Record<string, unknown> | null;
  diagnostics?: {
    errors?: string[];
    warnings?: string[];
  };
  durationMs?: number;
}

export interface LookaheadCheckResult {
  clean: boolean;
  hasLookaheadBias: boolean;
  staticWarnings: string[];
  validationErrors: string[];
  validationWarnings: string[];
  durationMs?: number;
}

export type RuntimeMode = 'BACKTEST' | 'PAPER_FORWARD' | 'LIVE_CONTROLLED';
export type RuntimeDeploymentStatus = 'RUNNING' | 'PAUSED' | 'HALTED' | 'STOPPED';

export interface RuntimeCircuitBreakerStatus {
  deploymentId: string;
  halted: boolean;
  haltCode: string;
  haltReason: string;
  trippedAt?: number | null;
  consecutiveErrors: number;
  totalErrors: number;
  lastError?: string | null;
  lastFeedTs?: number;
  feedAgeSec?: number;
  maxConsecutiveErrors: number;
  maxStaleFeedSec: number;
  maxMemoryMb?: number;
}

export interface RuntimeSignalEvent {
  id?: string;
  clientOrderId?: string;
  symbol?: string;
  side?: string;
  code?: string;
  guard?: string;
  status?: 'DISPATCHED' | 'BLOCKED' | string;
  message?: string;
  reason?: string;
  timestamp?: string | number;
}

export interface RuntimeDeployment {
  deploymentId: string;
  ownerId?: string;
  mode: RuntimeMode | string;
  accountKey: string;
  expectedTradeMode?: string;
  strategyId?: string | null;
  strategyVersionId?: string | null;
  status: RuntimeDeploymentStatus | string;
  workerAlive?: boolean;
  workerPid?: number | null;
  lastRssBytes?: number;
  ticksProcessed: number;
  intentsEmitted: number;
  ordersDispatched: number;
  blockedOrdersCount: number;
  simulatedTradesCount?: number;
  circuitBreaker: RuntimeCircuitBreakerStatus;
  blockedOrders?: RuntimeSignalEvent[];
  recentSignals?: RuntimeSignalEvent[];
  createdAt?: number | string;
}

export interface RuntimeDeploymentsListResponse {
  deployments: RuntimeDeployment[];
  count: number;
}

export interface StartRuntimeDeploymentPayload {
  mode: 'PAPER_FORWARD' | 'LIVE_CONTROLLED';
  accountKey: string;
  strategy?: string;
  params?: Record<string, unknown>;
  strategyId?: string;
  strategyVersionId?: string;
  expectedTradeMode?: 'PAPER' | 'DEMO' | 'LIVE';
  maxConsecutiveErrors?: number;
  maxStaleFeedSec?: number;
}

export interface RuntimeDeploymentMutationResponse {
  status: string;
  deployment: RuntimeDeployment;
}
