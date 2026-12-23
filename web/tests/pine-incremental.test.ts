import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import {
  createCrosshairSyncLink,
  createTimeRangeLink,
  type ChartCrosshairPoint,
  type ChartTimeRange,
} from '../src/features/chart/timeRangeLink.ts';
import type { Bars, RunMeta } from '../src/features/pine/compiler/runtime/core.ts';
import type * as InterpreterModule from '../src/features/pine/compiler/runtime/interpreter.ts';
import type * as SessionModule from '../src/features/pine/compiler/session.ts';
import type { PineBars, PineOutputs } from '../src/features/pine/runtime/types.ts';

// Node 24's built-in TS stripper rejects `private declare(` in analyzer.ts;
// transpile live Pine compiler TypeScript sources in-process via TypeScript.
registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && url.endsWith('.ts') && url.includes('/features/pine/')) {
      const source = readFileSync(fileURLToPath(url), 'utf8');
      const { outputText } = ts.transpileModule(source, {
        fileName: fileURLToPath(url),
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
        },
      });

      return { format: 'module', source: outputText, shortCircuit: true };
    }

    return nextLoad(url, context);
  },
});

const { IncrementalPineRunner, runPine } = (await import(
  '../src/features/pine/compiler/runtime/interpreter.ts'
)) as typeof InterpreterModule;
const { EnginePineSession } = (await import(
  '../src/features/pine/compiler/session.ts'
)) as typeof SessionModule;

const BASE_TIME_MS = Date.UTC(2025, 0, 1, 0, 0, 0);
const TF_SEC = 3600;

function makeBars(count: number, seed = 1): Bars {
  const t: number[] = [];
  const o: number[] = [];
  const h: number[] = [];
  const l: number[] = [];
  const c: number[] = [];
  const v: number[] = [];
  let price = 100 + seed * 5;
  for (let i = 0; i < count; i++) {
    const wave =
      Math.sin((i + seed) * 0.17) * 2.4 +
      Math.cos((i + seed) * 0.05) * 1.6 +
      ((i % 7) - 3) * 0.25;
    const open = price;
    const close = Math.max(10, open + wave);
    const high = Math.max(open, close) + 0.6 + ((i * 13) % 5) * 0.15;
    const low = Math.max(1, Math.min(open, close) - 0.5 - ((i * 11) % 5) * 0.15);
    t.push(BASE_TIME_MS + i * TF_SEC * 1000);
    o.push(Number(open.toFixed(4)));
    h.push(Number(high.toFixed(4)));
    l.push(Number(low.toFixed(4)));
    c.push(Number(close.toFixed(4)));
    v.push(1000 + ((i * 97) % 500));
    price = close;
  }

  return { t, o, h, l, c, v };
}

function cloneBars(bars: Bars): Bars {
  return {
    t: [...bars.t],
    o: [...bars.o],
    h: [...bars.h],
    l: [...bars.l],
    c: [...bars.c],
    v: [...bars.v],
  };
}

function mutateLastBar(bars: Bars, deltaClose: number, extraHigh = 0.8, extraLow = 0.4): Bars {
  const next = cloneBars(bars);
  const last = next.t.length - 1;
  const close = Number((next.c[last]! + deltaClose).toFixed(4));
  next.c[last] = close;
  next.h[last] = Math.max(next.h[last]!, close + extraHigh);
  next.l[last] = Math.min(next.l[last]!, Math.max(1, close - extraLow));
  next.v[last] = next.v[last]! + 123;

  return next;
}

function appendBars(bars: Bars, count: number): Bars {
  const next = cloneBars(bars);
  for (let k = 0; k < count; k++) {
    const prev = next.t.length - 1;
    const open = next.c[prev]!;
    const delta = ((k % 2 === 0 ? 1 : -1) * (1.7 + k * 0.35));
    const close = Math.max(10, Number((open + delta).toFixed(4)));
    next.t.push(next.t[prev]! + TF_SEC * 1000);
    next.o.push(open);
    next.h.push(Math.max(open, close) + 0.9);
    next.l.push(Math.max(1, Math.min(open, close) - 0.7));
    next.c.push(close);
    next.v.push(1250 + k * 50);
  }

  return next;
}

/** Deep exact equality using Object.is for every number (including NaN / -0). */
function assertExactParity(actual: unknown, expected: unknown, path = 'root'): void {
  if (typeof actual === 'number' || typeof expected === 'number') {
    assert.ok(
      Object.is(actual, expected),
      `Numeric mismatch at ${path}: actual=${String(actual)} expected=${String(expected)}`,
    );

    return;
  }
  if (actual instanceof Float64Array || expected instanceof Float64Array) {
    assert.ok(
      actual instanceof Float64Array && expected instanceof Float64Array,
      `Float64Array type mismatch at ${path}`,
    );
    assert.equal(actual.length, expected.length, `Length mismatch at ${path}`);
    for (let i = 0; i < actual.length; i++) {
      assert.ok(
        Object.is(actual[i], expected[i]),
        `Float64Array mismatch at ${path}[${i}]: actual=${actual[i]} expected=${expected[i]}`,
      );
    }

    return;
  }
  if (actual instanceof Uint8Array || expected instanceof Uint8Array) {
    assert.ok(
      actual instanceof Uint8Array && expected instanceof Uint8Array,
      `Uint8Array type mismatch at ${path}`,
    );
    assert.equal(actual.length, expected.length, `Length mismatch at ${path}`);
    for (let i = 0; i < actual.length; i++) {
      assert.equal(actual[i], expected[i], `Uint8Array mismatch at ${path}[${i}]`);
    }

    return;
  }
  if (Array.isArray(actual) || Array.isArray(expected)) {
    assert.ok(
      Array.isArray(actual) && Array.isArray(expected),
      `Array type mismatch at ${path}`,
    );
    assert.equal(actual.length, expected.length, `Array length mismatch at ${path}`);
    for (let i = 0; i < actual.length; i++) {
      assertExactParity(actual[i], expected[i], `${path}[${i}]`);
    }

    return;
  }
  if (
    actual !== null &&
    expected !== null &&
    typeof actual === 'object' &&
    typeof expected === 'object'
  ) {
    const aKeys = Object.keys(actual as Record<string, unknown>).sort();
    const bKeys = Object.keys(expected as Record<string, unknown>).sort();
    assert.deepEqual(aKeys, bKeys, `Object keys mismatch at ${path}`);
    for (const key of aKeys) {
      assertExactParity(
        (actual as Record<string, unknown>)[key],
        (expected as Record<string, unknown>)[key],
        `${path}.${key}`,
      );
    }

    return;
  }
  assert.ok(
    Object.is(actual, expected),
    `Value mismatch at ${path}: actual=${String(actual)} expected=${String(expected)}`,
  );
}

const DEFAULT_META: RunMeta = {
  ticker: 'BTCUSDT',
  tickerid: 'BINANCE:BTCUSDT',
  tfSeconds: TF_SEC,
  timezone: 'UTC',
  mintick: 0.01,
  lastBarRealtime: true,
};

const REPRESENTATIVE_SCRIPTS: { name: string; source: string }[] = [
  {
    name: '1. EMA + SMA crossover',
    source: `//@version=5
indicator("EMA SMA Cross", overlay=true)
fast = ta.ema(close, 9)
slow = ta.sma(close, 21)
bull = ta.crossover(fast, slow)
bear = ta.crossunder(fast, slow)
plot(fast, "Fast EMA", color=color.blue)
plot(slow, "Slow SMA", color=color.orange)
plotshape(bull, "Bull", style=shape.triangleup, location=location.belowbar, color=color.green)
plotshape(bear, "Bear", style=shape.triangledown, location=location.abovebar, color=color.red)
bgcolor(fast > slow ? color.new(color.green, 90) : color.new(color.red, 90))
`,
  },
  {
    name: '2. RSI(14)',
    source: `//@version=5
indicator("RSI 14", overlay=false)
r = ta.rsi(close, 14)
pRsi = plot(r, "RSI", color=color.purple)
hOver = hline(70, "Overbought", color=color.red)
hUnder = hline(30, "Oversold", color=color.green)
fill(hOver, hUnder, color=color.new(color.purple, 92))
`,
  },
  {
    name: '3. MACD(12, 26, 9)',
    source: `//@version=5
indicator("MACD", overlay=false)
[macdLine, signalLine, histLine] = ta.macd(close, 12, 26, 9)
plot(macdLine, "MACD", color=color.blue)
plot(signalLine, "Signal", color=color.orange)
plot(histLine, "Hist", style=plot.style_histogram, color=histLine >= 0 ? color.teal : color.red)
`,
  },
  {
    name: '4. Supertrend / ATR bands',
    source: `//@version=5
indicator("Supertrend ATR", overlay=true)
[st, dir] = ta.supertrend(3.0, 10)
atrVal = ta.atr(14)
upperBand = hl2 + 2.0 * atrVal
lowerBand = hl2 - 2.0 * atrVal
pSt = plot(st, "Supertrend", color=dir < 0 ? color.green : color.red)
pUp = plot(upperBand, "Upper ATR", color=color.gray)
pLo = plot(lowerBand, "Lower ATR", color=color.gray)
fill(pUp, pLo, color=color.new(color.blue, 94))
`,
  },
  {
    name: '5. Strategy with entry/close + var counter',
    source: `//@version=5
strategy("Cross Strategy", overlay=true, initial_capital=10000, default_qty_type=strategy.fixed, default_qty_value=2, commission_type=strategy.commission.percent, commission_value=0.05)
var int signalCount = 0
fast = ta.ema(close, 5)
slow = ta.ema(close, 13)
if ta.crossover(fast, slow)
    signalCount += 1
    strategy.entry("Long", strategy.long)
if ta.crossunder(fast, slow)
    signalCount += 1
    strategy.close("Long")
plot(fast, "Fast")
plot(slow, "Slow")
plot(signalCount, "Signals")
`,
  },
];

for (const script of REPRESENTATIVE_SCRIPTS) {
  test(`incremental parity (0 error): ${script.name}`, () => {
    const runner = new IncrementalPineRunner();
    const initialBars = makeBars(180, 3);

    // 1. Initial full run
    const initInc = runner.run(script.source, { bars: initialBars, meta: DEFAULT_META });
    const initFull = runPine(script.source, { bars: initialBars, meta: DEFAULT_META });
    assert.equal(initInc.ok, true);
    assert.equal(initInc.incremental?.hit, false);
    assert.equal(initInc.incremental?.barsExecuted, initialBars.t.length);
    assertExactParity(initInc.outputs, initFull.outputs, 'initial');

    // 2. Live tick update #1 on bar N-1
    const tick1 = mutateLastBar(initialBars, 3.25);
    const tick1Inc = runner.run(script.source, { bars: tick1, meta: DEFAULT_META });
    const tick1Full = runPine(script.source, { bars: tick1, meta: DEFAULT_META });
    assert.equal(tick1Inc.ok, true);
    assert.equal(tick1Inc.incremental?.hit, true);
    assert.equal(tick1Inc.incremental?.barsExecuted, 1);
    assertExactParity(tick1Inc.outputs, tick1Full.outputs, 'tick1');

    // 3. Live tick update #2 on bar N-1 (opposite direction)
    const tick2 = mutateLastBar(initialBars, -4.1);
    const tick2Inc = runner.run(script.source, { bars: tick2, meta: DEFAULT_META });
    const tick2Full = runPine(script.source, { bars: tick2, meta: DEFAULT_META });
    assert.equal(tick2Inc.ok, true);
    assert.equal(tick2Inc.incremental?.hit, true);
    assert.equal(tick2Inc.incremental?.barsExecuted, 1);
    assertExactParity(tick2Inc.outputs, tick2Full.outputs, 'tick2');

    // 4. Append 1 new bar (bar N)
    const appended1 = appendBars(tick2, 1);
    const app1Inc = runner.run(script.source, { bars: appended1, meta: DEFAULT_META });
    const app1Full = runPine(script.source, { bars: appended1, meta: DEFAULT_META });
    assert.equal(app1Inc.ok, true);
    assert.equal(app1Inc.incremental?.hit, true);
    assert.equal(app1Inc.incremental?.barsExecuted, 2);
    assertExactParity(app1Inc.outputs, app1Full.outputs, 'append1');

    // 5. Tick update on the newly appended bar N
    const tickAfterAppend = mutateLastBar(appended1, 2.75);
    const tickAfterInc = runner.run(script.source, {
      bars: tickAfterAppend,
      meta: DEFAULT_META,
    });
    const tickAfterFull = runPine(script.source, {
      bars: tickAfterAppend,
      meta: DEFAULT_META,
    });
    assert.equal(tickAfterInc.ok, true);
    assert.equal(tickAfterInc.incremental?.hit, true);
    assert.equal(tickAfterInc.incremental?.barsExecuted, 1);
    assertExactParity(tickAfterInc.outputs, tickAfterFull.outputs, 'tickAfterAppend');

    // 6. Append 3 bars at once
    const appended3 = appendBars(tickAfterAppend, 3);
    const app3Inc = runner.run(script.source, { bars: appended3, meta: DEFAULT_META });
    const app3Full = runPine(script.source, { bars: appended3, meta: DEFAULT_META });
    assert.equal(app3Inc.ok, true);
    assert.equal(app3Inc.incremental?.hit, true);
    assert.equal(app3Inc.incremental?.barsExecuted, 4);
    assertExactParity(app3Inc.outputs, app3Full.outputs, 'append3');
  });
}

test('incremental fallback: source, inputs, meta, historical bar edit, and tail-dependent globals', () => {
  const sourceA = `//@version=5
indicator("Param EMA", overlay=true)
len = input.int(10, "Length")
plot(ta.ema(close, len), "EMA")
`;
  const sourceB = `//@version=5
indicator("Param SMA", overlay=true)
len = input.int(10, "Length")
plot(ta.sma(close, len), "SMA")
`;
  const runner = new IncrementalPineRunner();
  const bars = makeBars(120, 7);

  // Warmup
  const r0 = runner.run(sourceA, { bars, meta: DEFAULT_META });
  assert.equal(r0.incremental?.hit, false);

  // Inputs change -> full fallback
  const rInputs = runner.run(sourceA, {
    bars,
    meta: DEFAULT_META,
    inputs: { 'int:Length:0': 20 },
  });
  assert.equal(rInputs.incremental?.hit, false);
  assertExactParity(
    rInputs.outputs,
    runPine(sourceA, { bars, meta: DEFAULT_META, inputs: { 'int:Length:0': 20 } })
      .outputs,
    'inputs-change',
  );

  // Symbol change -> full fallback
  const altMeta = { ...DEFAULT_META, ticker: 'ETHUSDT', tickerid: 'BINANCE:ETHUSDT' };
  const rSymbol = runner.run(sourceA, {
    bars,
    meta: altMeta,
    inputs: { 'int:Length:0': 20 },
  });
  assert.equal(rSymbol.incremental?.hit, false);

  // Historical bar < checkpointBar mutated -> full fallback with 0 drift
  const editedHistory = cloneBars(bars);
  editedHistory.c[10] = editedHistory.c[10]! + 15;
  const rHist = runner.run(sourceA, {
    bars: editedHistory,
    meta: altMeta,
    inputs: { 'int:Length:0': 20 },
  });
  assert.equal(rHist.incremental?.hit, false);
  assertExactParity(
    rHist.outputs,
    runPine(sourceA, {
      bars: editedHistory,
      meta: altMeta,
      inputs: { 'int:Length:0': 20 },
    }).outputs,
    'history-edit',
  );

  // Source change -> full fallback
  const rSource = runner.run(sourceB, { bars, meta: DEFAULT_META });
  assert.equal(rSource.incremental?.hit, false);
  assertExactParity(
    rSource.outputs,
    runPine(sourceB, { bars, meta: DEFAULT_META }).outputs,
    'source-change',
  );

  // Tail-dependent global (last_bar_index) on historical bars -> opts out safely
  const tailSource = `//@version=5
indicator("Tail Dep")
plot(last_bar_index - bar_index, "Dist")
`;
  const tailRunner = new IncrementalPineRunner();
  const t0 = tailRunner.run(tailSource, { bars, meta: DEFAULT_META });
  assert.equal(t0.incremental?.hit, false);
  const appended = appendBars(bars, 1);
  const t1 = tailRunner.run(tailSource, { bars: appended, meta: DEFAULT_META });
  assert.equal(t1.incremental?.hit, false);
  assertExactParity(
    t1.outputs,
    runPine(tailSource, { bars: appended, meta: DEFAULT_META }).outputs,
    'tail-dependent-fallback',
  );
});

test('2,200-bar incremental benchmark: evaluates only tail bar(s) with exact parity', () => {
  const source = REPRESENTATIVE_SCRIPTS[2]!.source; // MACD(12, 26, 9)
  const runner = new IncrementalPineRunner();
  const bars = makeBars(2200, 11);

  const fullStart = performance.now();
  const initial = runner.run(source, { bars, meta: DEFAULT_META });
  const fullMs = performance.now() - fullStart;
  assert.equal(initial.ok, true);
  assert.equal(initial.incremental?.hit, false);
  assert.equal(initial.incremental?.barsExecuted, 2200);

  // Run 10 live ticks on bar 2199 and compare timing & exact parity
  let tickTotalMs = 0;
  let lastTickBars = bars;
  let lastTickOut: PineOutputs | null = null;
  for (let i = 1; i <= 10; i++) {
    lastTickBars = mutateLastBar(bars, (i % 2 === 0 ? 1 : -1) * i * 0.4);
    const t0 = performance.now();
    const res = runner.run(source, { bars: lastTickBars, meta: DEFAULT_META });
    tickTotalMs += performance.now() - t0;
    assert.equal(res.ok, true);
    assert.equal(res.incremental?.hit, true);
    assert.equal(res.incremental?.barsExecuted, 1);
    lastTickOut = res.outputs;
  }
  const avgTickMs = tickTotalMs / 10;
  const fullCheck = runPine(source, { bars: lastTickBars, meta: DEFAULT_META });
  assertExactParity(lastTickOut, fullCheck.outputs, '2200-bar-tick');
  assert.ok(
    avgTickMs < fullMs,
    `Expected incremental tick (${avgTickMs.toFixed(2)}ms) to be faster than full 2200-bar run (${fullMs.toFixed(2)}ms)`,
  );

  // Append 1 bar -> evaluates only 2 bars (2199 and 2200)
  const appended = appendBars(lastTickBars, 1);
  const appRes = runner.run(source, { bars: appended, meta: DEFAULT_META });
  assert.equal(appRes.ok, true);
  assert.equal(appRes.incremental?.hit, true);
  assert.equal(appRes.incremental?.barsExecuted, 2);
  assertExactParity(
    appRes.outputs,
    runPine(source, { bars: appended, meta: DEFAULT_META }).outputs,
    '2200-bar-append',
  );
});

test('EnginePineSession uses incremental execution transparently with 0 parity drift', () => {
  const session = new EnginePineSession();
  const source = REPRESENTATIVE_SCRIPTS[0]!.source;
  const msBars = makeBars(200, 5);
  const toSecBars = (b: Bars): PineBars => ({
    ...b,
    t: b.t.map((ms) => Math.floor(ms / 1000)),
  });

  const first = session.execute({
    rid: 1,
    type: 'run',
    source,
    bars: toSecBars(msBars),
    meta: { ticker: 'BTCUSDT', tfSeconds: TF_SEC },
    lastForming: true,
  });
  assert.equal(first.ok, true);
  assert.equal(session.lastIncrementalStats?.hit, false);

  const tickBars = mutateLastBar(msBars, 2.5);
  const second = session.execute({
    rid: 2,
    type: 'run',
    source,
    bars: toSecBars(tickBars),
    meta: { ticker: 'BTCUSDT', tfSeconds: TF_SEC },
    lastForming: true,
  });
  assert.equal(second.ok, true);
  assert.equal(session.lastIncrementalStats?.hit, true);
  assert.equal(session.lastIncrementalStats?.barsExecuted, 1);

  const fresh = new EnginePineSession().execute({
    rid: 3,
    type: 'run',
    source,
    bars: toSecBars(tickBars),
    meta: { ticker: 'BTCUSDT', tfSeconds: TF_SEC },
    lastForming: true,
  });
  assertExactParity(second.outputs, fresh.outputs, 'session-tick');
});

test('Replay mode timenow returns simulated bars.t[last], never wall-clock meta.now', () => {
  const source = `//@version=5
indicator("Replay Timenow")
plot(timenow, "Now")
`;
  const bars = makeBars(25, 2);
  const lastBarMs = bars.t[bars.t.length - 1]!;
  const futureWallClockMs = Date.UTC(2030, 5, 15, 12, 0, 0);

  // Replay ON: timenow MUST equal bars.t[last], ignoring future meta.now
  const replayRes = runPine(source, {
    bars,
    meta: {
      ...DEFAULT_META,
      now: futureWallClockMs,
      replay: true,
    },
  });
  assert.equal(replayRes.ok, true);
  const replayValues = replayRes.outputs!.plots[0]!.values;
  for (let i = 0; i < replayValues.length; i++) {
    assert.equal(replayValues[i], lastBarMs);
  }

  // Replay OFF: timenow returns meta.now
  const liveRes = runPine(source, {
    bars,
    meta: {
      ...DEFAULT_META,
      now: futureWallClockMs,
      replay: false,
    },
  });
  assert.equal(liveRes.ok, true);
  const liveValues = liveRes.outputs!.plots[0]!.values;
  for (let i = 0; i < liveValues.length; i++) {
    assert.equal(liveValues[i], futureWallClockMs);
  }

  // Verify EnginePineSession threads PineMeta.replay correctly
  const session = new EnginePineSession();
  const sessionRes = session.execute({
    rid: 10,
    type: 'run',
    source,
    bars: { ...bars, t: bars.t.map((ms) => Math.floor(ms / 1000)) },
    meta: {
      ticker: 'BTCUSDT',
      tfSeconds: TF_SEC,
      now: Math.floor(futureWallClockMs / 1000),
      replay: true,
    },
  });
  assert.equal(sessionRes.ok, true);
  assert.equal(sessionRes.outputs!.plots[0]!.values[bars.t.length - 1], lastBarMs);
});

test('multi-pane crosshair & time-range sync coalesce via rAF, dedupe, and cancelAnimationFrame on cleanup', () => {
  const origRaf = globalThis.requestAnimationFrame;
  const origCancel = globalThis.cancelAnimationFrame;
  let nextId = 1;
  const queued = new Map<number, () => void>();
  const cancelled: number[] = [];

  globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
    const id = nextId++;
    queued.set(id, () => cb(performance.now()));

    return id;
  };
  globalThis.cancelAnimationFrame = (id: number) => {
    cancelled.push(id);
    queued.delete(id);
  };

  try {
    // 1. Crosshair sync coalescing & dedupe
    const crosshair = createCrosshairSyncLink();
    const received: ChartCrosshairPoint[] = [];
    const unsub = crosshair.subscribe((pt) => received.push(pt));

    for (let i = 0; i < 50; i++) {
      crosshair.publish({ time: 1700000000 + i, price: 100 + i * 0.5, sourceId: 'main' });
    }
    assert.equal(queued.size, 1, '50 rapid moves should schedule only 1 rAF');
    assert.equal(received.length, 0, 'should not fire synchronously before rAF');

    // Flush the single frame
    const firstCb = [...queued.values()][0]!;
    queued.clear();
    firstCb();
    assert.equal(received.length, 1);
    assert.deepEqual(received[0], {
      time: 1700000049,
      price: 124.5,
      sourceId: 'main',
    });

    // Duplicate publish is ignored (0 new rAFs)
    crosshair.publish({ time: 1700000049, price: 124.5, sourceId: 'main' });
    assert.equal(queued.size, 0, 'duplicate crosshair point should be deduped');

    // Unsubscribing last listener cancels pending rAF
    crosshair.publish({ time: 1700000050, price: 125, sourceId: 'main' });
    assert.equal(queued.size, 1);
    const pendingId = [...queued.keys()][0]!;
    unsub();
    assert.ok(cancelled.includes(pendingId), 'unsubscribe should cancel pending rAF');
    assert.equal(queued.size, 0);

    // 2. TimeRangeLink coalescing, dedupe, and dispose()
    const rangeLink = createTimeRangeLink();
    const ranges: ChartTimeRange[] = [];
    rangeLink.subscribe((r) => ranges.push(r));
    rangeLink.publish({ from: 10, to: 100 });
    rangeLink.publish({ from: 20, to: 110 });
    assert.equal(queued.size, 1);
    const rangeCb = [...queued.values()][0]!;
    queued.clear();
    rangeCb();
    assert.deepEqual(ranges, [{ from: 20, to: 110 }]);

    rangeLink.publish({ from: 30, to: 120 });
    assert.equal(queued.size, 1);
    const disposeId = [...queued.keys()][0]!;
    rangeLink.dispose();
    assert.ok(cancelled.includes(disposeId), 'dispose() should cancel pending rAF');
    assert.equal(queued.size, 0);
  } finally {
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancel;
  }
});
