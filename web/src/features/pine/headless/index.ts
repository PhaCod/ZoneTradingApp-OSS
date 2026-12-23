import type { JsonObject } from '../../../shared/types/json.ts';
import {
  buildAnalysisFacts,
  type AnalysisFacts,
} from '../../chart-assistant/model/market-facts.ts';
import { compilePine } from '../compiler/index.ts';
import { Broker, type ClosedTrade, type OpenTrade } from '../compiler/runtime/broker.ts';
import type { Bars, RunMeta } from '../compiler/runtime/core.ts';
import { runPine, type RunOptions, type RunResult } from '../compiler/runtime/interpreter.ts';

export { buildAnalysisFacts, compilePine, Broker, runPine };
export type { AnalysisFacts, ClosedTrade, OpenTrade, RunOptions, RunResult };
import type { CallExpression, Statement } from '../compiler/syntax/ast.ts';
import { PINE_BAR_LIMIT, PINE_SOURCE_LIMIT, PINE_VALIDATE_BARS } from '../runtime/limits.ts';
import { inferSymbolCurrencies } from '../runtime/output.ts';
import type { PineBars, PineDeclaration } from '../runtime/types.ts';

export type BacktestMode = 'backtest' | 'validate';

export interface CommissionOverride {
  type?: 'percent' | 'cash_per_contract' | 'cash_per_order' | string;
  value: number;
}

export interface BacktestMeta {
  ticker?: string;
  tickerid?: string;
  tfSeconds?: number;
  timezone?: string;
  currency?: string;
  basecurrency?: string;
  mintick?: number;
  pointValue?: number;
  now?: number;
  visibleLeft?: number;
  visibleRight?: number;
}

export interface BacktestRequest {
  mode?: BacktestMode;
  source: string;
  bars?: PineBars;
  meta?: BacktestMeta;
  inputs?: JsonObject;
  capital?: number;
  commission?: CommissionOverride;
  slippage?: number;
  timeoutMs?: number;
}

export interface BacktestDiagnostic {
  message: string;
  line?: number | null;
  column?: number | null;
  bar?: number | null;
}

export interface BacktestDecl {
  kind: PineDeclaration['kind'];
  title: string;
  shorttitle: string;
  overlay: boolean;
}

export interface BacktestTrade {
  entryId: string;
  exitId: string;
  side: 'LONG' | 'SHORT';
  dir: 1 | -1;
  qty: number;
  entryPrice: number;
  exitPrice: number;
  entryBar: number;
  exitBar: number;
  entryTime: number;
  exitTime: number;
  profit: number;
  commission: number;
  maxRunup: number;
  maxDrawdown: number;
  comment: string;
  exitComment: string;
}

export interface BacktestOpenTrade {
  entryId: string;
  side: 'LONG' | 'SHORT';
  dir: 1 | -1;
  qty: number;
  price: number;
  bar: number;
  time: number;
  comment: string;
}

export interface EquityCurvePoint {
  bar: number;
  time: number;
  equity: number;
  drawdown: number;
  drawdownPct: number;
}

export interface BacktestMetrics {
  initialCapital: number;
  finalEquity: number;
  netProfit: number;
  netProfitPct: number;
  grossProfit: number;
  grossLoss: number;
  openProfit: number;
  totalTrades: number;
  winTrades: number;
  lossTrades: number;
  winRate: number;
  profitFactor: number | null;
  maxDrawdown: number;
  maxDrawdownPct: number;
  sharpe: number;
}

export interface BacktestResponse {
  ok: boolean;
  timedOut: boolean;
  durationMs: number;
  decl: BacktestDecl | null;
  diagnostics: {
    errors: BacktestDiagnostic[];
    warnings: BacktestDiagnostic[];
  };
  trades: BacktestTrade[];
  openTrades: BacktestOpenTrade[];
  equityCurve: EquityCurvePoint[];
  metrics: BacktestMetrics | null;
}

export interface MarketFactsRequest {
  mode?: 'market-facts';
  paneId?: string;
  symbol: string;
  timeframe: string;
  replay?: boolean;
  candles: readonly unknown[];
}

export interface MarketFactsResponse {
  ok: boolean;
  analysisFacts?: AnalysisFacts;
  error?: string;
  durationMs: number;
}

export type HeadlessRequest = BacktestRequest | MarketFactsRequest;
export type HeadlessResponse = BacktestResponse | MarketFactsResponse;

const DEFAULT_TIMEOUT_MS = 10_000;
const MIN_TIMEOUT_MS = 500;
const MAX_TIMEOUT_MS = 30_000;
const SECONDS_PER_YEAR = 365.25 * 86_400;

export function clampTimeoutMs(timeoutMs?: number): number {
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs)) {
    return DEFAULT_TIMEOUT_MS;
  }

  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.trunc(timeoutMs)));
}

function msToEpochSeconds(ms: number): number {
  return Math.trunc(ms / 1000);
}

function isTimeoutMessage(message: string): boolean {
  return /took too long|takes too long/i.test(message);
}

function buildRunMeta(meta?: BacktestMeta): RunMeta {
  const ticker = meta?.ticker ?? '';
  const tfSeconds =
    typeof meta?.tfSeconds === 'number' && Number.isFinite(meta.tfSeconds) && meta.tfSeconds > 0
      ? meta.tfSeconds
      : 60;
  const inferred = meta?.currency
    ? null
    : inferSymbolCurrencies(meta?.tickerid ?? ticker);

  return {
    ...inferred,
    ticker,
    tickerid: meta?.tickerid,
    tfSeconds,
    timezone: meta?.timezone ?? 'Etc/UTC',
    currency: meta?.currency ?? inferred?.currency,
    basecurrency: meta?.basecurrency ?? inferred?.basecurrency,
    mintick: meta?.mintick,
    now: meta?.now === undefined ? undefined : meta.now * 1000,
    visibleLeft: meta?.visibleLeft === undefined ? undefined : meta.visibleLeft * 1000,
    visibleRight: meta?.visibleRight === undefined ? undefined : meta.visibleRight * 1000,
    lastBarRealtime: false,
  };
}

function validateBars(bars: PineBars | undefined, required: boolean): string | null {
  if (!bars) {
    return required ? 'bars is required for backtest mode.' : null;
  }
  const columns = [bars.t, bars.o, bars.h, bars.l, bars.c, bars.v];
  if (columns.some((col) => !Array.isArray(col))) {
    return 'bars must contain arrays t, o, h, l, c, v.';
  }
  const n = bars.t.length;
  if (required && n === 0) {
    return 'bars must contain at least 1 bar.';
  }
  if (n > PINE_BAR_LIMIT) {
    return `bars exceeds maximum limit of ${PINE_BAR_LIMIT} bars.`;
  }
  for (const col of columns) {
    if (col.length !== n) {
      return 'All OHLCV arrays in bars must have the same length.';
    }
    for (let i = 0; i < n; i++) {
      if (typeof col[i] !== 'number' || !Number.isFinite(col[i])) {
        return `bars contains a non-finite value at index ${i}.`;
      }
    }
  }
  for (let i = 1; i < n; i++) {
    if (bars.t[i]! <= bars.t[i - 1]!) {
      return 'bars.t must be strictly ascending UTC epoch seconds.';
    }
  }

  return null;
}

function toMsBars(bars: PineBars): Bars {
  return {
    t: bars.t.map((sec) => sec * 1000),
    o: bars.o,
    h: bars.h,
    l: bars.l,
    c: bars.c,
    v: bars.v,
  };
}

function sliceTailBars(bars: PineBars, maxBars: number): PineBars {
  if (bars.t.length <= maxBars) {
    return bars;
  }
  const from = bars.t.length - maxBars;

  return {
    t: bars.t.slice(from),
    o: bars.o.slice(from),
    h: bars.h.slice(from),
    l: bars.l.slice(from),
    c: bars.c.slice(from),
    v: bars.v.slice(from),
  };
}

function lineOffsets(source: string): number[] {
  const offsets = [0];
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) {
      offsets.push(i + 1);
    }
  }

  return offsets;
}

function spanToRange(
  offsets: number[],
  span: { line: number; column: number; endLine: number; endColumn: number },
): { start: number; end: number } {
  const startLineOffset = offsets[span.line - 1] ?? 0;
  const endLineOffset = offsets[span.endLine - 1] ?? 0;

  return {
    start: startLineOffset + (span.column - 1),
    end: endLineOffset + (span.endColumn - 1),
  };
}

function findStrategyCall(body: Statement[]): CallExpression | null {
  for (const stmt of body) {
    if (
      stmt.kind === 'expression' &&
      stmt.expression.kind === 'call' &&
      stmt.expression.callee.kind === 'identifier' &&
      stmt.expression.callee.name === 'strategy'
    ) {
      return stmt.expression;
    }
  }

  return null;
}

function normalizeCommissionTypeExpr(type: string | undefined): string {
  const normalized = (type ?? 'percent').trim().toLowerCase();
  if (
    normalized === 'cash_per_contract' ||
    normalized === 'strategy.commission.cash_per_contract'
  ) {
    return 'strategy.commission.cash_per_contract';
  }
  if (
    normalized === 'cash_per_order' ||
    normalized === 'strategy.commission.cash_per_order'
  ) {
    return 'strategy.commission.cash_per_order';
  }

  return 'strategy.commission.percent';
}

/**
 * Applies optional BacktestRequest overrides (`capital`, `commission`, `slippage`)
 * onto the `strategy(...)` call arguments while preserving all other strategy defaults.
 * When no overrides are provided, returns `source` verbatim for 100% parity with `runPine`.
 */
function applyStrategyOverrides(
  source: string,
  overrides: {
    capital?: number;
    commission?: CommissionOverride;
    slippage?: number;
  },
): string {
  const desired = new Map<string, string>();
  if (typeof overrides.capital === 'number' && Number.isFinite(overrides.capital)) {
    desired.set('initial_capital', String(overrides.capital));
  }
  if (overrides.commission) {
    if (overrides.commission.type !== undefined) {
      desired.set('commission_type', normalizeCommissionTypeExpr(overrides.commission.type));
    }
    if (
      typeof overrides.commission.value === 'number' &&
      Number.isFinite(overrides.commission.value)
    ) {
      desired.set('commission_value', String(overrides.commission.value));
    }
  }
  if (typeof overrides.slippage === 'number' && Number.isFinite(overrides.slippage)) {
    desired.set('slippage', String(Math.trunc(overrides.slippage)));
  }
  if (desired.size === 0) {
    return source;
  }

  const compiled = compilePine(source);
  if (!compiled.ok) {
    return source;
  }
  const call = findStrategyCall(compiled.script.body);
  if (!call) {
    return source;
  }

  const offsets = lineOffsets(source);
  const replacements: { start: number; end: number; text: string }[] = [];
  const handled = new Set<string>();

  for (const arg of call.args) {
    if (arg.name && desired.has(arg.name)) {
      const range = spanToRange(offsets, arg.value.span);
      replacements.push({
        start: range.start,
        end: range.end,
        text: desired.get(arg.name)!,
      });
      handled.add(arg.name);
    }
  }

  const missing: string[] = [];
  for (const [name, expr] of desired.entries()) {
    if (!handled.has(name)) {
      missing.push(`${name}=${expr}`);
    }
  }

  if (missing.length > 0) {
    const callRange = spanToRange(offsets, call.span);
    const closeParen = source.lastIndexOf(')', callRange.end);
    if (closeParen >= callRange.start) {
      const prefix = call.args.length > 0 ? ', ' : '';
      replacements.push({
        start: closeParen,
        end: closeParen,
        text: `${prefix}${missing.join(', ')}`,
      });
    }
  }

  if (replacements.length === 0) {
    return source;
  }

  // Apply edits from back to front so earlier offsets remain valid.
  replacements.sort((a, b) => b.start - a.start);
  let patched = source;
  for (const edit of replacements) {
    patched = patched.slice(0, edit.start) + edit.text + patched.slice(edit.end);
  }

  return patched;
}

function toDecl(decl: PineDeclaration | null): BacktestDecl | null {
  if (!decl) {
    return null;
  }

  return {
    kind: decl.kind,
    title: decl.title,
    shorttitle: decl.shorttitle ?? decl.title,
    overlay: decl.overlay,
  };
}

function collectDiagnostics(result: RunResult): {
  errors: BacktestDiagnostic[];
  warnings: BacktestDiagnostic[];
  timedOut: boolean;
} {
  const errors: BacktestDiagnostic[] = [];
  const warnings: BacktestDiagnostic[] = [];
  let timedOut = false;

  for (const diag of result.diagnostics) {
    const item: BacktestDiagnostic = {
      message: diag.message,
      line: diag.line,
      column: diag.column,
    };
    if (diag.severity === 'error') {
      errors.push(item);
    } else if (diag.severity === 'warning') {
      warnings.push(item);
    }
  }

  for (const err of result.errors) {
    if (isTimeoutMessage(err.message)) {
      timedOut = true;
    }
    errors.push({
      message: err.message,
      line: err.line,
      column: err.column,
      bar: err.bar,
    });
  }

  for (const warn of result.warnings) {
    warnings.push({
      message: warn.message,
      line: warn.line,
    });
  }

  return { errors, warnings, timedOut };
}

function finiteOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function extractTrades(
  rawClosed: JsonObject[],
  rawOpen: JsonObject[],
): { trades: BacktestTrade[]; openTrades: BacktestOpenTrade[] } {
  const trades: BacktestTrade[] = rawClosed.map((item) => {
    const trade = item as unknown as ClosedTrade;
    const dir: 1 | -1 = trade.dir === -1 ? -1 : 1;

    return {
      entryId: String(trade.entryId ?? ''),
      exitId: String(trade.exitId ?? ''),
      side: dir > 0 ? 'LONG' : 'SHORT',
      dir,
      qty: finiteOrZero(trade.qty),
      entryPrice: finiteOrZero(trade.entryPrice),
      exitPrice: finiteOrZero(trade.exitPrice),
      entryBar: Math.trunc(finiteOrZero(trade.entryBar)),
      exitBar: Math.trunc(finiteOrZero(trade.exitBar)),
      entryTime: msToEpochSeconds(finiteOrZero(trade.entryTime)),
      exitTime: msToEpochSeconds(finiteOrZero(trade.exitTime)),
      profit: finiteOrZero(trade.profit),
      commission: finiteOrZero(trade.commission),
      maxRunup: finiteOrZero(trade.maxRunup),
      maxDrawdown: finiteOrZero(trade.maxDrawdown),
      comment: String(trade.comment ?? ''),
      exitComment: String(trade.exitComment ?? ''),
    };
  });

  const openTrades: BacktestOpenTrade[] = rawOpen.map((item) => {
    const trade = item as unknown as OpenTrade;
    const dir: 1 | -1 = trade.dir === -1 ? -1 : 1;

    return {
      entryId: String(trade.entryId ?? ''),
      side: dir > 0 ? 'LONG' : 'SHORT',
      dir,
      qty: finiteOrZero(trade.qty),
      price: finiteOrZero(trade.price),
      bar: Math.trunc(finiteOrZero(trade.bar)),
      time: msToEpochSeconds(finiteOrZero(trade.time)),
      comment: String(trade.comment ?? ''),
    };
  });

  return { trades, openTrades };
}

function buildEquityCurveAndStats(
  bars: PineBars,
  initialCapital: number,
  finalEquity: number,
  trades: BacktestTrade[],
  openTrades: BacktestOpenTrade[],
  pointValue: number,
  tfSeconds: number,
): {
  equityCurve: EquityCurvePoint[];
  maxDrawdownPct: number;
  sharpe: number;
} {
  const n = bars.t.length;
  const equityCurve: EquityCurvePoint[] = [];
  if (n === 0) {
    return { equityCurve, maxDrawdownPct: 0, sharpe: 0 };
  }

  // Group realized profit by exitBar for O(N + T) equity curve construction.
  const realizedByBar = new Float64Array(n);
  for (const trade of trades) {
    if (trade.exitBar >= 0 && trade.exitBar < n) {
      realizedByBar[trade.exitBar] = realizedByBar[trade.exitBar]! + trade.profit;
    }
  }

  // Estimate entry commission portion for closed trades while open mid-trade.
  const closedEntryCommission = trades.map((trade) => {
    if (!trade.commission) {
      return 0;
    }
    const denom = trade.entryPrice + trade.exitPrice;

    return denom > 0 ? (trade.commission * trade.entryPrice) / denom : trade.commission / 2;
  });

  // Derive remaining entry commission across still-open trades from finalEquity when possible.
  const lastClose = bars.c[n - 1]!;
  const realizedTotal = trades.reduce((sum, trade) => sum + trade.profit, 0);
  const rawOpenGross = openTrades.reduce(
    (sum, trade) => sum + trade.dir * (lastClose - trade.price) * trade.qty * pointValue,
    0,
  );
  const impliedOpenCommission = Math.max(
    0,
    initialCapital + realizedTotal + rawOpenGross - finalEquity,
  );
  const openNotionalTotal = openTrades.reduce(
    (sum, trade) => sum + Math.abs(trade.price * trade.qty),
    0,
  );
  const openEntryCommission = openTrades.map((trade) => {
    if (impliedOpenCommission <= 0) {
      return 0;
    }
    if (openNotionalTotal > 0) {
      return (impliedOpenCommission * Math.abs(trade.price * trade.qty)) / openNotionalTotal;
    }

    return openTrades.length > 0 ? impliedOpenCommission / openTrades.length : 0;
  });

  let cumulativeRealized = 0;
  let peak = initialCapital;
  let maxDrawdownPct = 0;

  for (let bar = 0; bar < n; bar++) {
    cumulativeRealized += realizedByBar[bar]!;
    const close = bars.c[bar]!;

    let unrealized = 0;
    for (let i = 0; i < trades.length; i++) {
      const trade = trades[i]!;
      if (trade.entryBar <= bar && bar < trade.exitBar) {
        unrealized +=
          trade.dir * (close - trade.entryPrice) * trade.qty * pointValue -
          closedEntryCommission[i]!;
      }
    }
    for (let i = 0; i < openTrades.length; i++) {
      const trade = openTrades[i]!;
      if (trade.bar <= bar) {
        unrealized +=
          trade.dir * (close - trade.price) * trade.qty * pointValue - openEntryCommission[i]!;
      }
    }

    const equity =
      bar === n - 1 ? finalEquity : initialCapital + cumulativeRealized + unrealized;
    if (equity > peak) {
      peak = equity;
    }
    const drawdown = Math.max(0, peak - equity);
    const drawdownPct = peak > 0 ? (drawdown / peak) * 100 : 0;
    if (drawdownPct > maxDrawdownPct) {
      maxDrawdownPct = drawdownPct;
    }

    equityCurve.push({
      bar,
      time: bars.t[bar]!,
      equity,
      drawdown,
      drawdownPct,
    });
  }

  // Annualized Sharpe ratio from per-bar equity returns.
  let sharpe = 0;
  if (equityCurve.length >= 2) {
    const returns: number[] = [];
    for (let i = 1; i < equityCurve.length; i++) {
      const prev = equityCurve[i - 1]!.equity;
      const curr = equityCurve[i]!.equity;
      if (prev > 0) {
        returns.push((curr - prev) / prev);
      }
    }
    if (returns.length >= 2) {
      const mean = returns.reduce((sum, r) => sum + r, 0) / returns.length;
      const variance =
        returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / (returns.length - 1);
      const std = Math.sqrt(variance);
      if (std > 0 && Number.isFinite(std)) {
        const barsPerYear = SECONDS_PER_YEAR / Math.max(1, tfSeconds);
        const rawSharpe = (mean / std) * Math.sqrt(barsPerYear);
        sharpe = Number.isFinite(rawSharpe) ? rawSharpe : 0;
      }
    }
  }

  return { equityCurve, maxDrawdownPct, sharpe };
}

function buildMetrics(
  summary: ReturnType<Broker['export']>['summary'],
  bars: PineBars,
  trades: BacktestTrade[],
  openTrades: BacktestOpenTrade[],
  pointValue: number,
  tfSeconds: number,
): { metrics: BacktestMetrics; equityCurve: EquityCurvePoint[] } {
  const initialCapital = finiteOrZero(summary.initialCapital);
  const netProfit = finiteOrZero(summary.netProfit);
  const grossProfit = finiteOrZero(summary.grossProfit);
  const grossLoss = finiteOrZero(summary.grossLoss);
  const openProfit = finiteOrZero(summary.openProfit);
  const finalEquity = finiteOrZero(summary.equity);
  const totalTrades = Math.trunc(finiteOrZero(summary.closedTrades));
  const winTrades = Math.trunc(finiteOrZero(summary.winTrades));
  const lossTrades = Math.trunc(finiteOrZero(summary.lossTrades));
  const maxDrawdown = finiteOrZero(summary.maxDrawdown);

  const netProfitPct = initialCapital > 0 ? (netProfit / initialCapital) * 100 : 0;
  const winRate = totalTrades > 0 ? winTrades / totalTrades : 0;
  const profitFactor =
    grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? null : 0;

  const { equityCurve, maxDrawdownPct, sharpe } = buildEquityCurveAndStats(
    bars,
    initialCapital,
    finalEquity,
    trades,
    openTrades,
    pointValue,
    tfSeconds,
  );

  return {
    equityCurve,
    metrics: {
      initialCapital,
      finalEquity,
      netProfit,
      netProfitPct,
      grossProfit,
      grossLoss,
      openProfit,
      totalTrades,
      winTrades,
      lossTrades,
      winRate,
      profitFactor,
      maxDrawdown,
      maxDrawdownPct,
      sharpe,
    },
  };
}

function emptyFailure(
  message: string,
  durationMs: number,
  timedOut = false,
): BacktestResponse {
  return {
    ok: false,
    timedOut,
    durationMs,
    decl: null,
    diagnostics: {
      errors: [{ message }],
      warnings: [],
    },
    trades: [],
    openTrades: [],
    equityCurve: [],
    metrics: null,
  };
}

export function runHeadlessBacktest(req: BacktestRequest): BacktestResponse {
  const startedAt = performance.now();
  const mode: BacktestMode = req.mode === 'validate' ? 'validate' : 'backtest';
  const timeoutMs = clampTimeoutMs(req.timeoutMs);

  if (typeof req.source !== 'string' || !req.source.trim()) {
    return emptyFailure(
      'Pine source must be a non-empty string.',
      Math.round(performance.now() - startedAt),
    );
  }
  if (req.source.length > PINE_SOURCE_LIMIT) {
    return emptyFailure(
      `Pine source exceeds maximum limit of ${PINE_SOURCE_LIMIT} characters.`,
      Math.round(performance.now() - startedAt),
    );
  }

  const barError = validateBars(req.bars, mode === 'backtest');
  if (barError) {
    return emptyFailure(barError, Math.round(performance.now() - startedAt));
  }

  const meta = buildRunMeta(req.meta);
  const pointValue =
    typeof req.meta?.pointValue === 'number' &&
    Number.isFinite(req.meta.pointValue) &&
    req.meta.pointValue > 0
      ? req.meta.pointValue
      : 1;

  const effectiveSource =
    mode === 'backtest'
      ? applyStrategyOverrides(req.source, {
          capital: req.capital,
          commission: req.commission,
          slippage: req.slippage,
        })
      : req.source;

  if (mode === 'validate') {
    const compiled = compilePine(effectiveSource);
    const compileErrors: BacktestDiagnostic[] = compiled.diagnostics
      .filter((item) => item.severity === 'error')
      .map((item) => ({ message: item.message, line: item.line, column: item.column }));
    const compileWarnings: BacktestDiagnostic[] = compiled.diagnostics
      .filter((item) => item.severity === 'warning')
      .map((item) => ({ message: item.message, line: item.line, column: item.column }));

    if (!compiled.ok) {
      return {
        ok: false,
        timedOut: false,
        durationMs: Math.round(performance.now() - startedAt),
        decl: null,
        diagnostics: { errors: compileErrors, warnings: compileWarnings },
        trades: [],
        openTrades: [],
        equityCurve: [],
        metrics: null,
      };
    }

    const validationBars: PineBars =
      req.bars && req.bars.t.length > 0
        ? sliceTailBars(req.bars, PINE_VALIDATE_BARS)
        : { t: [0], o: [1], h: [1], l: [1], c: [1], v: [1] };

    const result = runPine(effectiveSource, {
      bars: toMsBars(validationBars),
      meta,
      inputs: req.inputs,
      timeoutMs,
    });
    const { errors, warnings, timedOut } = collectDiagnostics(result);

    return {
      ok: result.ok,
      timedOut,
      durationMs: Math.round(performance.now() - startedAt),
      decl: toDecl(result.decl),
      diagnostics: { errors, warnings },
      trades: [],
      openTrades: [],
      equityCurve: [],
      metrics: null,
    };
  }

  const bars = req.bars!;
  const result = runPine(effectiveSource, {
    bars: toMsBars(bars),
    meta,
    inputs: req.inputs,
    timeoutMs,
  });
  const { errors, warnings, timedOut } = collectDiagnostics(result);

  if (!result.ok) {
    return {
      ok: false,
      timedOut,
      durationMs: Math.round(performance.now() - startedAt),
      decl: toDecl(result.decl),
      diagnostics: { errors, warnings },
      trades: [],
      openTrades: [],
      equityCurve: [],
      metrics: null,
    };
  }

  const strategy = result.outputs?.strategy;
  if (!strategy) {
    return {
      ok: true,
      timedOut: false,
      durationMs: Math.round(performance.now() - startedAt),
      decl: toDecl(result.decl),
      diagnostics: { errors, warnings },
      trades: [],
      openTrades: [],
      equityCurve: [],
      metrics: null,
    };
  }

  const { trades, openTrades } = extractTrades(
    strategy.trades ?? [],
    strategy.open ?? [],
  );
  const { metrics, equityCurve } = buildMetrics(
    strategy.summary,
    bars,
    trades,
    openTrades,
    pointValue,
    meta.tfSeconds,
  );

  return {
    ok: true,
    timedOut: false,
    durationMs: Math.round(performance.now() - startedAt),
    decl: toDecl(result.decl),
    diagnostics: { errors, warnings },
    trades,
    openTrades,
    equityCurve,
    metrics,
  };
}

export function computeMarketFactsHeadless(
  req: MarketFactsRequest,
): MarketFactsResponse {
  const startedAt = performance.now();
  if (!req || typeof req !== 'object') {
    return {
      ok: false,
      error: 'Market facts request must be a JSON object.',
      durationMs: Math.round(performance.now() - startedAt),
    };
  }
  if (!Array.isArray(req.candles)) {
    return {
      ok: false,
      error: 'candles must be an array.',
      durationMs: Math.round(performance.now() - startedAt),
    };
  }
  const paneId =
    typeof req.paneId === 'string' && req.paneId.trim() ? req.paneId : 'pane-1';
  const symbol = typeof req.symbol === 'string' ? req.symbol : '';
  const timeframe = typeof req.timeframe === 'string' ? req.timeframe : '1h';

  const analysisFacts = buildAnalysisFacts({
    targetPaneId: paneId,
    workspace: {
      panes: [
        {
          paneId,
          symbol,
          timeframe,
          replay: Boolean(req.replay),
          candles: req.candles,
        },
      ],
    },
  });

  return {
    ok: true,
    analysisFacts,
    durationMs: Math.round(performance.now() - startedAt),
  };
}
