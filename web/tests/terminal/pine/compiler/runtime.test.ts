import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  runPine,
  type RunOptions,
} from '../../../../src/features/pine/compiler/runtime/interpreter.ts';

const CORPUS = join(import.meta.dirname, '../corpus');

// Deterministic 15-minute series (same shape as the AI corpus fixture).
const BASE_START = 1_700_006_400;
const COUNT = 640;
const candles = Array.from({ length: COUNT }, (_, index) => {
  const drift = Math.sin(index / 12) * 25 + Math.sin(index / 2.5) * 6 + index * 0.03;
  const open = 2000 + drift + Math.sin(index * 1.7) * 0.8;
  const close = 2000 + drift + Math.cos(index * 1.3) * 0.8;

  return {
    time: BASE_START + index * 900,
    open,
    high: Math.max(open, close) + 0.4 + (index % 7) * 0.05,
    low: Math.min(open, close) - 0.4 - (index % 5) * 0.05,
    close,
    volume: 50 + ((index * 37) % 113),
  };
});
const meta = {
  ticker: 'XAUUSD',
  tickerid: 'XAUUSD',
  tfSeconds: 900,
  timezone: 'UTC',
  mintick: 0.01,
};
const options: RunOptions = {
  bars: {
    t: candles.map((bar) => bar.time * 1000),
    o: candles.map((bar) => bar.open),
    h: candles.map((bar) => bar.high),
    l: candles.map((bar) => bar.low),
    c: candles.map((bar) => bar.close),
    v: candles.map((bar) => bar.volume),
  },
  meta: { ...meta, now: (BASE_START + COUNT * 900) * 1000 },
};

const run = (source: string) => runPine(source, options);
const plot = (source: string, index = 0) => run(source).outputs!.plots[index]!.values;
const v = (version: number, body: string) =>
  `//@version=${version}\nindicator("t")\n${body.replace(/^\n/, '')}`;
const closes = options.bars.c;

/** Corpus scripts that must stop with a runtime error, as on TradingView. */
const EXPECTED_ERRORS: Record<string, string> = {
  '60-ai-runtime-only-error.pine': 'array.get: index -1 out of bounds (array size 0)',
  // Phase 3: indicator(timeframe=…) resampling arrives with request.security.
  '76-indicator-timeframe-param.pine': 'declaration timeframe 15 on 15',
};
const NOT_RUNNABLE = new Set([
  '54-ai-markdown-fence.pine',
  '55-ai-smart-quotes.pine',
  '56-ai-nbsp-indent.pine',
  '57-ai-v4-names-in-v5.pine',
  '58-ai-double-escaped-newlines.pine',
  '59-ai-two-space-indent.pine',
  '61-ai-c-style-operators.pine',
  '62-ai-block-comments.pine',
  '64-ai-v6-when.pine',
  '71-ai-js-python-isms.pine',
]);
const corpus = readdirSync(CORPUS).filter(
  (name) => name.endsWith('.pine') && !NOT_RUNNABLE.has(name),
);

describe('Pine runtime corpus', () => {
  it.each(corpus)('runs %s', (name) => {
    const result = run(readFileSync(join(CORPUS, name), 'utf8'));
    expect(result.diagnostics.filter((item) => item.severity === 'error')).toEqual([]);
    const expected = EXPECTED_ERRORS[name];
    if (expected) {
      expect(result.errors[0]?.message).toContain(expected);
    } else {
      expect(result.errors).toEqual([]);
    }
  });
});

describe('Pine runtime semantics', () => {
  it('evaluates ta.sma, ta.ema and ta.rsi like their published formulas', () => {
    const [sma, ema, rsi] = run(
      v(5, 'plot(ta.sma(close, 5))\nplot(ta.ema(close, 5))\nplot(ta.rsi(close, 14))'),
    ).outputs!.plots.map((item) => item.values);
    const expectedSma = closes.slice(10, 15).reduce((a, b) => a + b, 0) / 5;
    expect(sma![14]).toBeCloseTo(expectedSma, 9);
    expect(Number.isNaN(sma![3]!)).toBe(true);
    let average = closes.slice(0, 5).reduce((a, b) => a + b, 0) / 5;
    for (let index = 5; index <= 20; index++) {
      average = (2 / 6) * closes[index]! + (4 / 6) * average;
    }
    expect(ema![20]).toBeCloseTo(average, 9);
    let gain = 0;
    let loss = 0;
    for (let index = 1; index <= 14; index++) {
      const change = closes[index]! - closes[index - 1]!;
      gain += Math.max(change, 0);
      loss += Math.max(-change, 0);
    }
    gain /= 14;
    loss /= 14;
    for (let index = 15; index <= 30; index++) {
      const change = closes[index]! - closes[index - 1]!;
      gain = (gain * 13 + Math.max(change, 0)) / 14;
      loss = (loss * 13 + Math.max(-change, 0)) / 14;
    }
    expect(rsi![30]).toBeCloseTo(100 - 100 / (1 + gain / loss), 9);
  });

  it('keeps history, var state and per-call-site function instances', () => {
    const values = run(
      v(
        5,
        `
var count = 0
count += 1
f(x) =>
    var total = 0.0
    total += x
    total
a = f(1)
b = f(10)
plot(count)
plot(a + b)
plot(close[3])
plot(ta.sma(close, 3)[1])`,
      ),
    ).outputs!.plots.map((item) => item.values);
    expect(values[0]![99]).toBe(100);
    expect(values[1]![9]).toBe(110);
    expect(values[2]![10]).toBe(closes[7]);
    expect(values[3]![10]).toBeCloseTo((closes[7]! + closes[8]! + closes[9]!) / 3, 9);
  });

  it('runs loops, switch, tuples, collections, UDT methods and enums', () => {
    const values = plot(
      v(
        6,
        `
type Box
    float top
    float bottom = 1
method height(Box this) => this.top - this.bottom
enum Mode
    fast
    slow = "Slow"
pair() => [2, 3]
[p, q] = pair()
total = 0
for i = 0 to 4
    if i == 3
        continue
    total += i
arr = array.new<float>()
for x in array.from(1, 2, 3)
    arr.push(x * 2)
m = map.new<string, float>()
m.put("k", 5)
mode = Mode.slow
picked = switch mode
    Mode.fast => 1
    Mode.slow => 2
    => 3
b = Box.new(10)
plot(total * 1000 + arr.sum() * 100 + m.get("k") * 10 + picked + b.height() + p * q)`,
      ),
    );
    // total 0+1+2+4=7, arr sum 12, map 5, switch 2, height 9, tuple 6.
    expect(values[0]).toBe(7000 + 1200 + 50 + 2 + 9 + 6);
  });

  it('applies version-specific integer division and short-circuit rules', () => {
    expect(plot(v(4, 'plot(7 / 2)').replace('indicator', 'study'))[0]).toBe(3);
    expect(plot(v(5, 'n = input.int(7)\nplot(n / 2)'))[0]).toBe(3.5);
    expect(plot(v(5, 'plot(7 / 2)'))[0]).toBe(3);
    expect(plot(v(6, 'plot(7 / 2)'))[0]).toBe(3.5);
    // Only v6 short-circuits `and`; earlier versions evaluate both operands.
    const calls = (version: number) =>
      plot(
        v(
          version,
          'var a = array.new_int()\nbump() =>\n    array.push(a, 1)\n    true\nx = false and bump()\nplot(array.size(a))',
        ),
      )[5];
    expect(calls(6)).toBe(0);
    expect(calls(5)).toBe(6);
  });

  it('runs v4 scripts with legacy names', () => {
    const values = plot(
      '//@version=4\nstudy("Legacy")\nlen = input(5, "Length")\nsrc = input(close, "Source", type=input.source)\nplot(sma(src, len))\n',
    );
    expect(values[14]).toBeCloseTo(
      closes.slice(10, 15).reduce((a, b) => a + b, 0) / 5,
      9,
    );
  });

  it('reports runtime errors with their line', () => {
    const result = run(v(5, 'a = array.new_float(0)\nx = a.get(2)\nplot(x)'));
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toMatchObject({ line: 4, bar: 0 });
  });

  it('stops runaway loops', () => {
    const result = runPine(v(5, 'i = 0\nwhile true\n    i += 1\nplot(i)'), {
      ...options,
      maxLoopIterations: 1000,
    });
    expect(result.errors[0]?.message).toContain('Loop takes too long');
  });
});
