import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  sma,
  ema,
  rsi,
  macd,
  bollingerBands,
  atr,
  stochastic,
  vwap,
} from '../src/features/indicators/calculations.ts';
import { normalizeCandles } from '../src/features/market-data/normalizeCandles.ts';
import { canUpdateChartTail } from '../src/features/chart/canUpdateChartTail.ts';
import { parseTimeframeInput } from '../src/features/chart/timeframes.ts';

const bars = Array.from({ length: 10 }, (_, i) => ({
  time: i + 1,
  open: i + 1,
  high: i + 3,
  low: i,
  close: i + 2,
  volume: 10,
}));

test('moving averages use warmup and stable seed values', () => {
  assert.deepEqual(sma(bars.slice(0, 4), 3), [
    { time: 3, value: 3 },
    { time: 4, value: 4 },
  ]);
  assert.deepEqual(ema(bars.slice(0, 4), 3), [
    { time: 3, value: 3 },
    { time: 4, value: 4 },
  ]);
  assert.deepEqual(sma([], 3), []);
});

test('oscillators, bands, ATR and VWAP preserve reference calculations', () => {
  assert.equal(rsi(bars, 3).at(-1)?.value, 100);
  assert.equal(rsi([...bars].reverse(), 3).at(-1)?.value, 0);
  assert.deepEqual(
    macd(bars, 2, 3, 2).histogram.map((point) => Math.round(point.value * 1e8)),
    [0, 0, 0, 0, 0, 0, 0],
  );
  const bands = bollingerBands(bars, 3, 2);
  assert.equal(bands.middle[0]?.value, 3);
  assert.ok(Math.abs(bands.upper[0]!.value - (3 + 2 * Math.sqrt(2 / 3))) < 1e-10);
  assert.equal(atr(bars, 3)[0]?.value, 3);
  assert.equal(stochastic(bars, 3, 2).k[0]?.value, 80);
  assert.equal(stochastic(bars, 3, 2).d[0]?.value, 80);
  assert.equal(vwap(bars.slice(0, 2)).at(-1)?.value, (5 / 3 + 8 / 3) / 2);
});

test('invalid indicator periods fail explicitly instead of producing NaN or indexing errors', () => {
  for (const period of [0, -2, 1.2, NaN, Infinity]) {
    for (const calculate of [sma, ema, rsi, atr]) {
      assert.throws(() => calculate(bars, period), RangeError);
    }
    assert.throws(() => stochastic(bars, period), RangeError);
    assert.throws(() => macd(bars, 2, 3, period), RangeError);
    assert.throws(() => bollingerBands(bars, period), RangeError);
  }
  assert.throws(() => bollingerBands(bars, 3, NaN), RangeError);
});

test('normalization sorts, deduplicates latest bar, and respects half-open millisecond ranges', () => {
  const corrected = { ...bars[1]!, close: 3.5 };
  assert.deepEqual(
    normalizeCandles([bars[2], bars[1], bars[0], corrected], {
      fromMs: 2000,
      toMs: 3000,
    }),
    [corrected],
  );
  for (const malformed of [
    null,
    { ...bars[0], volume: -1 },
    { ...bars[0], high: -10 },
    { ...bars[0], close: Infinity },
    { ...bars[0], time: 1.5 },
  ]) {
    assert.throws(() => normalizeCandles([malformed]));
  }
});

test('tail updates permit append/current-bar edits and reject history repair or rewind', () => {
  assert.equal(
    canUpdateChartTail(bars, [...bars.slice(0, -1), { ...bars.at(-1)!, close: 12 }]),
    true,
  );
  assert.equal(canUpdateChartTail(bars, [...bars, { ...bars.at(-1)!, time: 11 }]), true);
  assert.equal(canUpdateChartTail(bars, bars.slice(0, -1)), false);
  assert.equal(
    canUpdateChartTail(bars, [{ ...bars[0]!, close: 8 }, ...bars.slice(1)]),
    false,
  );
  assert.equal(canUpdateChartTail([], bars), false);
});

test('timeframe parsing preserves legacy aliases without inventing unsupported intervals', () => {
  for (const input of ['h1', '1H', '60']) {
    assert.equal(parseTimeframeInput(input), '1h');
  }
  assert.equal(parseTimeframeInput(' S30 '), '30s');
  assert.equal(parseTimeframeInput('M2'), '2m');
  assert.equal(parseTimeframeInput('12H'), '12h');
  for (const input of ['0', '-1h', '7m', '1M garbage', '']) {
    assert.equal(parseTimeframeInput(input), null);
  }
});
