import type {
  BacktestMetrics,
  BacktestRun,
  EquityCurvePoint,
  ExecutionMode,
  OverfitRiskLevel,
  StrategyMarketCategory,
  StrategyOrder,
  StrategyRecord,
} from './types.ts';

export type NormalizedSourceKey = 'codex' | 'claude' | 'internal_ai' | 'manual';

export interface SourceBadgeMeta {
  key: NormalizedSourceKey;
  label: string;
  color: 'accent' | 'warning' | 'success' | 'default';
}

export function resolveSourceBadge(strategy: Pick<StrategyRecord, 'createdByActor' | 'createdByLabel'>): SourceBadgeMeta {
  const actor = (strategy.createdByActor || '').toLowerCase();
  const label = (strategy.createdByLabel || '').toLowerCase();

  if (actor === 'codex' || label.includes('codex')) {
    return { key: 'codex', label: 'Codex', color: 'accent' };
  }
  if (actor === 'claude' || label.includes('claude')) {
    return { key: 'claude', label: 'Claude', color: 'warning' };
  }
  if (actor === 'internal_ai' || actor === 'agent' || label.includes('internal') || label.includes('ai')) {
    return { key: 'internal_ai', label: 'Internal AI', color: 'success' };
  }

  return { key: 'manual', label: 'Manual', color: 'default' };
}

export function resolveMarketCategory(symbol: string): StrategyMarketCategory {
  const upper = (symbol || '').toUpperCase();
  if (
    upper.startsWith('BINANCE:') ||
    upper.startsWith('OKX:') ||
    upper.startsWith('BYBIT:') ||
    upper.includes('USDT') ||
    upper.includes('BTC') ||
    upper.includes('ETH') ||
    upper.includes('SOL')
  ) {
    return 'crypto';
  }
  if (
    upper.startsWith('VN:') ||
    upper.startsWith('HOSE:') ||
    upper.startsWith('HNX:') ||
    upper.startsWith('VN30') ||
    /^[A-Z]{3}$/.test(upper)
  ) {
    return 'vn_stock';
  }

  return 'forex_mt5';
}

export function formatLifecycleLabel(status: string): string {
  switch ((status || '').toLowerCase()) {
    case 'draft':
      return 'Draft';
    case 'validated':
      return 'Validated';
    case 'backtested':
      return 'Backtested';
    case 'paper_running':
      return 'Paper Running';
    case 'live_proposed':
      return 'Live Proposed';
    case 'live_running':
      return 'Live Running';
    case 'paused':
      return 'Paused';
    case 'stopped':
      return 'Stopped';
    default:
      return status || 'Draft';
  }
}

export function lifecycleChipColor(
  status: string,
): 'default' | 'accent' | 'success' | 'warning' | 'danger' {
  switch ((status || '').toLowerCase()) {
    case 'live_running':
      return 'danger';
    case 'live_proposed':
      return 'warning';
    case 'paper_running':
      return 'success';
    case 'backtested':
    case 'validated':
      return 'accent';
    case 'paused':
      return 'warning';
    case 'stopped':
      return 'default';
    default:
      return 'default';
  }
}

export function normalizeExecutionMode(mode: string | undefined): ExecutionMode {
  const upper = (mode || 'PAPER').toUpperCase();
  if (upper === 'REAL' || upper === 'LIVE') {
    return 'REAL';
  }
  if (upper === 'DEMO') {
    return 'DEMO';
  }

  return 'PAPER';
}

export function executionModeColor(mode: ExecutionMode): 'danger' | 'warning' | 'accent' {
  if (mode === 'REAL') {
    return 'danger';
  }
  if (mode === 'DEMO') {
    return 'warning';
  }

  return 'accent';
}

export function overfitRiskColor(level: OverfitRiskLevel | undefined): 'success' | 'warning' | 'danger' {
  if (level === 'HIGH') {
    return 'danger';
  }
  if (level === 'MEDIUM') {
    return 'warning';
  }

  return 'success';
}

export function formatMoney(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '—';
  }
  const sign = value > 0 ? '+' : '';

  return `${sign}$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatPct(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '—';
  }

  return `${value.toFixed(2)}%`;
}

export function formatNum(value: number | null | undefined, digits = 2): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '—';
  }

  return value.toFixed(digits);
}

export function buildChartDeepLink(params: {
  symbol: string;
  timeframe?: string;
  strategyId?: string;
  focusTime?: string | number | null;
}): string {
  const qs = new URLSearchParams();
  if (params.symbol) {
    qs.set('symbol', params.symbol);
  }
  if (params.timeframe) {
    qs.set('timeframe', params.timeframe);
  }
  if (params.strategyId) {
    qs.set('strategyId', params.strategyId);
  }
  if (params.focusTime !== undefined && params.focusTime !== null && String(params.focusTime) !== '') {
    qs.set('focusTime', String(params.focusTime));
  }

  return `/chart?${qs.toString()}`;
}

export interface DiffLine {
  type: 'same' | 'added' | 'removed';
  text: string;
}

export function computeSimpleLineDiff(leftCode: string, rightCode: string): DiffLine[] {
  const leftLines = (leftCode || '').split('\n');
  const rightLines = (rightCode || '').split('\n');
  const maxLen = Math.max(leftLines.length, rightLines.length);
  const result: DiffLine[] = [];

  for (let i = 0; i < maxLen; i += 1) {
    const a = leftLines[i];
    const b = rightLines[i];
    if (a === b && a !== undefined) {
      result.push({ type: 'same', text: a });
    } else {
      if (a !== undefined) {
        result.push({ type: 'removed', text: a });
      }
      if (b !== undefined) {
        result.push({ type: 'added', text: b });
      }
    }
  }

  return result;
}

export interface PerformanceComparisonRow {
  channel: 'Backtest' | 'Paper / Demo' | 'Live (REAL)';
  trades: number;
  winRatePct: number | null;
  netPnl: number | null;
  avgSlippage: number | null;
}

export function buildPerformanceComparison(
  latestBacktest: BacktestRun | null | undefined,
  orders: StrategyOrder[],
): PerformanceComparisonRow[] {
  const summarize = (
    channel: PerformanceComparisonRow['channel'],
    list: StrategyOrder[],
  ): PerformanceComparisonRow => {
    if (list.length === 0) {
      return { channel, trades: 0, winRatePct: null, netPnl: null, avgSlippage: null };
    }
    const pnls = list.map((o) => (typeof o.pnl === 'number' ? o.pnl : 0));
    const wins = pnls.filter((p) => p > 0).length;
    const netPnl = pnls.reduce((acc, v) => acc + v, 0);
    const slips = list
      .map((o) => o.slippage)
      .filter((s): s is number => typeof s === 'number' && Number.isFinite(s));
    const avgSlippage = slips.length > 0 ? slips.reduce((a, b) => a + b, 0) / slips.length : null;

    return {
      channel,
      trades: list.length,
      winRatePct: (wins / list.length) * 100,
      netPnl,
      avgSlippage,
    };
  };

  const btMetrics: BacktestMetrics | undefined = latestBacktest?.metrics;
  const backtestRow: PerformanceComparisonRow = {
    channel: 'Backtest',
    trades: btMetrics?.totalTrades ?? latestBacktest?.trades?.length ?? 0,
    winRatePct: typeof btMetrics?.winRate === 'number' ? btMetrics.winRate : null,
    netPnl: typeof btMetrics?.netProfit === 'number' ? btMetrics.netProfit : null,
    avgSlippage: 0,
  };

  const paperOrDemo = orders.filter((o) => normalizeExecutionMode(o.executionMode) !== 'REAL');
  const realOrders = orders.filter((o) => normalizeExecutionMode(o.executionMode) === 'REAL');

  return [
    backtestRow,
    summarize('Paper / Demo', paperOrDemo),
    summarize('Live (REAL)', realOrders),
  ];
}

export function buildEquityAndDrawdownPaths(
  curve: EquityCurvePoint[],
  width = 560,
  height = 140,
): { equityPath: string; drawdownPath: string; minEquity: number; maxEquity: number; maxDdPct: number } {
  if (!curve || curve.length === 0) {
    return { equityPath: '', drawdownPath: '', minEquity: 0, maxEquity: 0, maxDdPct: 0 };
  }
  const equities = curve.map((p) => p.equity);
  const minEquity = Math.min(...equities);
  const maxEquity = Math.max(...equities);
  const eqRange = Math.max(maxEquity - minEquity, 1);

  let peak = equities[0]!;
  const drawdowns = curve.map((p) => {
    if (typeof p.drawdownPct === 'number' && Number.isFinite(p.drawdownPct)) {
      return Math.abs(p.drawdownPct);
    }
    if (p.equity > peak) {
      peak = p.equity;
    }

    return peak > 0 ? ((peak - p.equity) / peak) * 100 : 0;
  });
  const maxDdPct = Math.max(...drawdowns, 1);

  const stepX = curve.length > 1 ? width / (curve.length - 1) : width;

  const equityPath = curve
    .map((pt, idx) => {
      const x = (idx * stepX).toFixed(1);
      const y = (height - ((pt.equity - minEquity) / eqRange) * (height - 16) - 8).toFixed(1);

      return `${idx === 0 ? 'M' : 'L'}${x},${y}`;
    })
    .join(' ');

  const drawdownPath = drawdowns
    .map((dd, idx) => {
      const x = (idx * stepX).toFixed(1);
      const y = ((dd / maxDdPct) * (height - 16) + 8).toFixed(1);

      return `${idx === 0 ? 'M' : 'L'}${x},${y}`;
    })
    .join(' ');

  return { equityPath, drawdownPath, minEquity, maxEquity, maxDdPct };
}

const LOOKAHEAD_STATIC_PATTERNS: ReadonlyArray<{ pattern: RegExp; message: string }> = [
  {
    pattern: /barmerge\.lookahead_on/i,
    message: 'request.security uses barmerge.lookahead_on (leaks future HTF bar close).',
  },
  {
    pattern: /\b(?:close|open|high|low|volume)\s*\[\s*-\s*\d+\s*\]/i,
    message: 'Negative series offset (future bar indexing) detected.',
  },
  {
    pattern: /\bshift\s*\(\s*-\s*\d+\s*\)/i,
    message: 'Negative shift(-k) leaks future bar values.',
  },
];

export function scanScriptForLookaheadPatterns(source: string): string[] {
  if (!source) {
    return [];
  }
  const warnings: string[] = [];
  for (const rule of LOOKAHEAD_STATIC_PATTERNS) {
    if (rule.pattern.test(source)) {
      warnings.push(rule.message);
    }
  }

  return warnings;
}

export function normalizeOverfitLevel(
  raw:
    | OverfitRiskLevel
    | { level?: OverfitRiskLevel; riskLevel?: OverfitRiskLevel }
    | undefined,
): OverfitRiskLevel {
  if (typeof raw === 'string') {
    const upper = raw.toUpperCase();
    if (upper === 'HIGH' || upper === 'MEDIUM' || upper === 'LOW') {
      return upper;
    }

    return 'LOW';
  }
  const nested = raw?.level ?? raw?.riskLevel;
  if (nested === 'HIGH' || nested === 'MEDIUM' || nested === 'LOW') {
    return nested;
  }

  return 'LOW';
}

export function runtimeStatusColor(
  status: string,
): 'success' | 'warning' | 'danger' | 'default' {
  switch ((status || '').toUpperCase()) {
    case 'RUNNING':
      return 'success';
    case 'PAUSED':
      return 'warning';
    case 'HALTED':
      return 'danger';
    default:
      return 'default';
  }
}

export function extractFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  return null;
}
