import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildAnalysisFacts,
  clampTimeoutMs,
  computeMarketFactsHeadless,
  runHeadlessBacktest,
  runPine,
  type BacktestMeta,
  type BacktestResponse,
  type ClosedTrade,
} from '../src/features/pine/headless/dist/index.mjs';
import type { PineBars } from '../src/features/pine/runtime/types.ts';

const TEST_DIR = fileURLToPath(new URL('.', import.meta.url));
const CLI_BUNDLE_PATH = resolve(
  TEST_DIR,
  '../src/features/pine/headless/dist/cli.mjs',
);

const BASE_EPOCH_SEC = 1_704_067_200; // 2024-01-01T00:00:00Z
const TF_SECONDS = 3_600; // 1h

function generateSyntheticBars(count = 180): PineBars {
  const t: number[] = [];
  const o: number[] = [];
  const h: number[] = [];
  const l: number[] = [];
  const c: number[] = [];
  const v: number[] = [];

  let prevClose = 2000;
  for (let i = 0; i < count; i++) {
    const time = BASE_EPOCH_SEC + i * TF_SECONDS;
    // Multi-frequency wave + gentle trend so EMA crossovers, RSI swings and breakouts all trigger.
    const target =
      2000 +
      i * 0.35 +
      Math.sin(i / 5.5) * 42 +
      Math.cos(i / 13) * 28 +
      Math.sin(i / 2.2) * 9;
    const open = Number(prevClose.toFixed(2));
    const close = Number(target.toFixed(2));
    const bodyHigh = Math.max(open, close);
    const bodyLow = Math.min(open, close);
    const wick = 4 + (i % 5) * 1.25;
    const high = Number((bodyHigh + wick).toFixed(2));
    const low = Number((bodyLow - wick).toFixed(2));
    const volume = 1000 + ((i * 137) % 900);

    t.push(time);
    o.push(open);
    h.push(high);
    l.push(low);
    c.push(close);
    v.push(volume);
    prevClose = close;
  }

  return { t, o, h, l, c, v };
}

const DEFAULT_META: BacktestMeta = {
  ticker: 'XAUUSD',
  tickerid: 'binance-futures:XAUUSDT',
  tfSeconds: TF_SECONDS,
  timezone: 'Etc/UTC',
  currency: 'USD',
  mintick: 0.01,
  pointValue: 1,
};

const STRATEGY_EMA_CROSS = `//@version=6
strategy("EMA Cross Parity", shorttitle="EMAX", overlay=true, initial_capital=100000, default_qty_type=strategy.fixed, default_qty_value=2)
fast = ta.ema(close, 5)
slow = ta.ema(close, 14)
if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
if ta.crossunder(fast, slow)
    strategy.entry("Short", strategy.short)
`;

const STRATEGY_RSI_SLTP = `//@version=6
strategy("RSI MeanRev SLTP", shorttitle="RSIMR", overlay=true, initial_capital=50000, default_qty_type=strategy.fixed, default_qty_value=1)
r = ta.rsi(close, 7)
if ta.crossover(r, 35)
    strategy.entry("Long", strategy.long)
    strategy.exit("ExitL", "Long", profit=1800, loss=1200)
if ta.crossunder(r, 65)
    strategy.entry("Short", strategy.short)
    strategy.exit("ExitS", "Short", profit=1800, loss=1200)
`;

const STRATEGY_BREAKOUT_PYRAMID = `//@version=6
strategy("Breakout Pyramid", shorttitle="BRKP", overlay=true, initial_capital=75000, pyramiding=3, commission_type=strategy.commission.percent, commission_value=0.05, slippage=1, default_qty_type=strategy.percent_of_equity, default_qty_value=10)
hi = ta.highest(high, 10)[1]
lo = ta.lowest(low, 10)[1]
if not na(hi) and close > hi
    strategy.entry("BreakLong", strategy.long)
if not na(lo) and close < lo
    strategy.close_all(comment="Breakdown")
`;

function assertExactParity(name: string, source: string, bars: PineBars): BacktestResponse {
  const headless = runHeadlessBacktest({
    mode: 'backtest',
    source,
    bars,
    meta: DEFAULT_META,
  });

  const direct = runPine(source, {
    bars: {
      ...bars,
      t: bars.t.map((sec) => sec * 1000),
    },
    meta: {
      ticker: DEFAULT_META.ticker!,
      tickerid: DEFAULT_META.tickerid,
      tfSeconds: DEFAULT_META.tfSeconds!,
      timezone: DEFAULT_META.timezone,
      currency: DEFAULT_META.currency,
      mintick: DEFAULT_META.mintick,
      lastBarRealtime: false,
    },
    timeoutMs: 10_000,
  });

  assert.equal(direct.ok, true, `${name}: direct runPine should succeed`);
  assert.equal(headless.ok, true, `${name}: headless backtest should succeed`);
  assert.equal(headless.timedOut, false, `${name}: should not time out`);
  assert.ok(direct.outputs?.strategy, `${name}: direct strategy output expected`);
  assert.ok(headless.metrics, `${name}: headless metrics expected`);

  const summary = direct.outputs.strategy.summary;
  const rawTrades = direct.outputs.strategy.trades as unknown as ClosedTrade[];

  assert.ok(rawTrades.length >= 2, `${name}: expected at least 2 closed trades, got ${rawTrades.length}`);

  // 0 numeric drift on all Broker summary metrics
  assert.equal(headless.metrics.initialCapital, summary.initialCapital);
  assert.equal(headless.metrics.finalEquity, summary.equity);
  assert.equal(headless.metrics.netProfit, summary.netProfit);
  assert.equal(headless.metrics.grossProfit, summary.grossProfit);
  assert.equal(headless.metrics.grossLoss, summary.grossLoss);
  assert.equal(headless.metrics.openProfit, summary.openProfit);
  assert.equal(headless.metrics.totalTrades, summary.closedTrades);
  assert.equal(headless.metrics.winTrades, summary.winTrades);
  assert.equal(headless.metrics.lossTrades, summary.lossTrades);
  assert.equal(headless.metrics.maxDrawdown, summary.maxDrawdown);

  // 0 numeric drift on every trade + unified UTC epoch seconds rule
  assert.equal(headless.trades.length, rawTrades.length);
  for (let i = 0; i < rawTrades.length; i++) {
    const expected = rawTrades[i]!;
    const actual = headless.trades[i]!;
    assert.equal(actual.entryId, expected.entryId);
    assert.equal(actual.exitId, expected.exitId);
    assert.equal(actual.dir, expected.dir);
    assert.equal(actual.side, expected.dir === 1 ? 'LONG' : 'SHORT');
    assert.equal(actual.qty, expected.qty);
    assert.equal(actual.entryPrice, expected.entryPrice);
    assert.equal(actual.exitPrice, expected.exitPrice);
    assert.equal(actual.entryBar, expected.entryBar);
    assert.equal(actual.exitBar, expected.exitBar);
    assert.equal(actual.entryTime, Math.trunc(expected.entryTime / 1000));
    assert.equal(actual.exitTime, Math.trunc(expected.exitTime / 1000));
    assert.equal(actual.entryTime, bars.t[actual.entryBar]);
    assert.equal(actual.exitTime, bars.t[actual.exitBar]);
    assert.equal(actual.profit, expected.profit);
    assert.equal(actual.commission, expected.commission);
    assert.equal(actual.maxRunup, expected.maxRunup);
    assert.equal(actual.maxDrawdown, expected.maxDrawdown);
    assert.equal(actual.comment, expected.comment);
    assert.equal(actual.exitComment, expected.exitComment);
  }

  // Open trades timestamps in UTC epoch seconds
  for (const openTrade of headless.openTrades) {
    assert.equal(openTrade.time, bars.t[openTrade.bar]);
  }

  // Equity curve alignment and timestamp rule
  assert.equal(headless.equityCurve.length, bars.t.length);
  for (let i = 0; i < bars.t.length; i++) {
    assert.equal(headless.equityCurve[i]!.bar, i);
    assert.equal(headless.equityCurve[i]!.time, bars.t[i]);
    assert.ok(Number.isFinite(headless.equityCurve[i]!.equity));
    assert.ok(headless.equityCurve[i]!.drawdown >= 0);
  }
  assert.equal(headless.equityCurve.at(-1)!.equity, headless.metrics.finalEquity);

  return headless;
}

test('parity: EMA crossover long/short has 0 numeric drift vs direct runPine', () => {
  const bars = generateSyntheticBars(180);
  const res = assertExactParity('EMA Cross', STRATEGY_EMA_CROSS, bars);
  assert.equal(res.decl?.kind, 'strategy');
  assert.equal(res.decl?.title, 'EMA Cross Parity');
  assert.equal(res.decl?.shorttitle, 'EMAX');
});

test('parity: RSI mean-reversion with strategy.exit SL/TP has 0 numeric drift vs direct runPine', () => {
  const bars = generateSyntheticBars(180);
  const res = assertExactParity('RSI SL/TP', STRATEGY_RSI_SLTP, bars);
  assert.ok(res.trades.some((trade) => trade.exitId === 'ExitL' || trade.exitId === 'ExitS'));
});

test('parity: breakout with pyramiding, commission, and slippage has 0 numeric drift vs direct runPine', () => {
  const bars = generateSyntheticBars(180);
  const res = assertExactParity('Breakout Pyramid', STRATEGY_BREAKOUT_PYRAMID, bars);
  assert.ok(res.trades.every((trade) => trade.commission > 0));
});

test('optional overrides (capital, commission, slippage) match explicit strategy declaration', () => {
  const bars = generateSyntheticBars(140);
  const overridden = runHeadlessBacktest({
    mode: 'backtest',
    source: STRATEGY_EMA_CROSS,
    bars,
    meta: DEFAULT_META,
    capital: 25_000,
    commission: { type: 'percent', value: 0.1 },
    slippage: 2,
  });

  const explicitSource = STRATEGY_EMA_CROSS.replace(
    'initial_capital=100000',
    'initial_capital=25000, commission_type=strategy.commission.percent, commission_value=0.1, slippage=2',
  );
  const explicit = runHeadlessBacktest({
    mode: 'backtest',
    source: explicitSource,
    bars,
    meta: DEFAULT_META,
  });

  assert.equal(overridden.ok, true);
  assert.equal(explicit.ok, true);
  assert.equal(overridden.metrics?.initialCapital, 25_000);
  assert.equal(overridden.metrics?.netProfit, explicit.metrics?.netProfit);
  assert.equal(overridden.metrics?.grossProfit, explicit.metrics?.grossProfit);
  assert.equal(overridden.metrics?.grossLoss, explicit.metrics?.grossLoss);
  assert.equal(overridden.metrics?.maxDrawdown, explicit.metrics?.maxDrawdown);
  assert.deepEqual(overridden.trades, explicit.trades);
});

test('mode: validate accepts valid scripts and reports compile errors cleanly', () => {
  const bars = generateSyntheticBars(60);
  const okRes = runHeadlessBacktest({
    mode: 'validate',
    source: STRATEGY_EMA_CROSS,
    bars,
    meta: DEFAULT_META,
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.timedOut, false);
  assert.equal(okRes.decl?.kind, 'strategy');
  assert.equal(okRes.diagnostics.errors.length, 0);

  const badRes = runHeadlessBacktest({
    mode: 'validate',
    source: '//@version=6\nstrategy("Broken")\nif (\n    x = 1',
    bars,
    meta: DEFAULT_META,
  });
  assert.equal(badRes.ok, false);
  assert.equal(badRes.timedOut, false);
  assert.ok(badRes.diagnostics.errors.length > 0);
});

test('mode: market-facts matches buildAnalysisFacts deterministically', () => {
  const bars = generateSyntheticBars(80);
  const candles = bars.t.map((time, i) => ({
    time,
    open: bars.o[i]!,
    high: bars.h[i]!,
    low: bars.l[i]!,
    close: bars.c[i]!,
    volume: bars.v[i]!,
  }));

  const headless = computeMarketFactsHeadless({
    mode: 'market-facts',
    paneId: 'pane-1',
    symbol: 'XAUUSD',
    timeframe: '1h',
    candles,
  });

  const expected = buildAnalysisFacts({
    targetPaneId: 'pane-1',
    workspace: {
      panes: [
        {
          paneId: 'pane-1',
          symbol: 'XAUUSD',
          timeframe: '1h',
          replay: false,
          candles,
        },
      ],
    },
  });

  assert.equal(headless.ok, true);
  assert.deepEqual(headless.analysisFacts, expected);
  assert.equal(headless.analysisFacts?.panes[0]?.closedBars, candles.length - 1);
  assert.ok((headless.analysisFacts?.panes[0]?.facts.length ?? 0) > 0);
});

test('timeout guard terminates infinite while true loop cleanly', () => {
  assert.equal(clampTimeoutMs(undefined), 10_000);
  assert.equal(clampTimeoutMs(100), 500);
  assert.equal(clampTimeoutMs(99_999), 30_000);

  const bars = generateSyntheticBars(20);
  const infiniteSource = `//@version=6
strategy("Infinite Loop Guard")
var x = 0
while true
    x += 1
if x > 0
    strategy.entry("L", strategy.long)
`;

  const res = runHeadlessBacktest({
    mode: 'backtest',
    source: infiniteSource,
    bars,
    meta: DEFAULT_META,
    timeoutMs: 500,
  });

  assert.equal(res.ok, false);
  assert.equal(res.timedOut, true);
  assert.ok(res.diagnostics.errors.length > 0);
});

test('CLI bundle dist/cli.mjs executes backtest, validate, market-facts, timeout, and malformed stdin', () => {
  const bars = generateSyntheticBars(120);

  const runCli = (stdinText: string) =>
    spawnSync(process.execPath, [CLI_BUNDLE_PATH], {
      input: stdinText,
      encoding: 'utf8',
      timeout: 15_000,
    });

  // 1. Backtest mode via subprocess
  const btProc = runCli(
    JSON.stringify({
      mode: 'backtest',
      source: STRATEGY_EMA_CROSS,
      bars,
      meta: DEFAULT_META,
    }),
  );
  assert.equal(btProc.status, 0, `CLI stderr: ${btProc.stderr}`);
  const btOut = JSON.parse(btProc.stdout) as BacktestResponse;
  const btDirect = runHeadlessBacktest({
    mode: 'backtest',
    source: STRATEGY_EMA_CROSS,
    bars,
    meta: DEFAULT_META,
  });
  assert.equal(btOut.ok, true);
  assert.equal(btOut.metrics?.netProfit, btDirect.metrics?.netProfit);
  assert.deepEqual(btOut.trades, btDirect.trades);

  // 2. Validate mode via subprocess
  const valProc = runCli(
    JSON.stringify({
      mode: 'validate',
      source: STRATEGY_RSI_SLTP,
      bars,
      meta: DEFAULT_META,
    }),
  );
  assert.equal(valProc.status, 0, `CLI stderr: ${valProc.stderr}`);
  const valOut = JSON.parse(valProc.stdout) as BacktestResponse;
  assert.equal(valOut.ok, true);
  assert.equal(valOut.decl?.title, 'RSI MeanRev SLTP');

  // 3. Market-facts mode via subprocess
  const candles = bars.t.map((time, i) => ({
    time,
    open: bars.o[i]!,
    high: bars.h[i]!,
    low: bars.l[i]!,
    close: bars.c[i]!,
    volume: bars.v[i]!,
  }));
  const mfProc = runCli(
    JSON.stringify({
      mode: 'market-facts',
      paneId: 'pane-cli',
      symbol: 'XAUUSD',
      timeframe: '1h',
      candles,
    }),
  );
  assert.equal(mfProc.status, 0, `CLI stderr: ${mfProc.stderr}`);
  const mfOut = JSON.parse(mfProc.stdout) as { ok: boolean; analysisFacts?: { panes: unknown[] } };
  assert.equal(mfOut.ok, true);
  assert.equal(mfOut.analysisFacts?.panes.length, 1);

  // 4. Infinite loop exits 0 with structured timedOut=true response
  const timeoutProc = runCli(
    JSON.stringify({
      mode: 'backtest',
      source: '//@version=6\nstrategy("Inf")\nwhile true\n    x = 1',
      bars: generateSyntheticBars(10),
      meta: DEFAULT_META,
      timeoutMs: 500,
    }),
  );
  assert.equal(timeoutProc.status, 0, `CLI stderr: ${timeoutProc.stderr}`);
  const timeoutOut = JSON.parse(timeoutProc.stdout) as BacktestResponse;
  assert.equal(timeoutOut.ok, false);
  assert.equal(timeoutOut.timedOut, true);

  // 5. Malformed stdin exits non-zero
  const badProc = runCli('{not valid json');
  assert.notEqual(badProc.status, 0);
});
