import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IntrabarBar } from '../../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/common.ts';
import {
  createVolumeIntrabarProvider,
  type IntrabarLoader,
} from '../../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/volume-intrabar.ts';
import {
  clearVolumeProfileCache,
  pickResolution,
  profileSource,
} from '../../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/volume.ts';
import { chartCandles, geoCtx } from './fixtures.ts';

const minuteBars = (from: number, to: number, seconds = 60): IntrabarBar[] => {
  const out: IntrabarBar[] = [];
  for (let time = from; time < to; time += seconds) {
    out.push({ time, open: 100, high: 101, low: 99, close: 100.5, volume: 1 });
  }

  return out;
};

describe('pickResolution', () => {
  it('uses chart candles for chart, higher or equal timeframes', () => {
    expect(pickResolution('chart', 3600, 0, 86_400).seconds).toBeNull();
    expect(pickResolution('4h', 3600, 0, 86_400)).toMatchObject({
      seconds: null,
      note: 'higher',
    });
    expect(pickResolution('1h', 3600, 0, 86_400)).toMatchObject({
      seconds: null,
      note: null,
    });
  });

  it('accepts lower timeframes within the bar bound', () => {
    expect(pickResolution('5m', 3600, 0, 86_400).seconds).toBe(300);
    expect(pickResolution('1m', 3600, 0, 86_400 * 30)).toMatchObject({
      seconds: null,
      note: 'range',
    });
  });

  it('auto picks the finest minute timeframe that keeps the range bounded', () => {
    expect(pickResolution('auto', 3600, 0, 86_400).seconds).toBe(60);
    // 30 days: 43 200 one-minute bars exceed the auto bound; 10m keeps 4 320.
    expect(pickResolution('auto', 14_400, 0, 86_400 * 30).seconds).toBe(600);
    expect(pickResolution('auto', 60, 0, 3600).seconds).toBeNull();
  });

  it('never uses lower timeframes that straddle chart bars', () => {
    // 10m chart over 10 days: 3m would fit the bound but does not divide 10m.
    expect(pickResolution('auto', 600, 0, 86_400 * 10).seconds).toBe(300);
    expect(pickResolution('3m', 600, 0, 86_400)).toMatchObject({
      seconds: null,
      note: 'divisor',
    });
    expect(pickResolution('2m', 600, 0, 86_400).seconds).toBe(120);
  });
});

describe('volume intrabar provider', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setup = (cursor: number | null = null, symbol = 'EURUSD') => {
    const calls: Array<[string, number, number, number]> = [];
    const signals: AbortSignal[] = [];
    const load = vi.fn<IntrabarLoader>(async (sym, seconds, from, to, signal) => {
      calls.push([sym, seconds, from, to]);
      signals.push(signal);

      return minuteBars(from, to, seconds);
    });
    const state = { cursor, symbol };
    const provider = createVolumeIntrabarProvider({
      load,
      getSymbol: () => state.symbol,
      getCursor: () => state.cursor,
      debounceMs: 50,
    });

    return { provider, calls, signals, load, state };
  };

  it('debounces, coalesces drawings and caches by symbol/timeframe/range', async () => {
    const { provider, calls } = setup();
    const changed = vi.fn();
    provider.subscribe(changed);
    expect(provider.get(60, 0, 3600, 'a').status).toBe('loading');
    expect(provider.get(60, 0, 3600, 'b').status).toBe('loading');
    await vi.advanceTimersByTimeAsync(60);
    expect(calls).toEqual([['EURUSD', 60, 0, 3600]]);
    expect(changed).toHaveBeenCalledTimes(1);
    const ready = provider.get(60, 0, 3600, 'a');
    expect(ready.status).toBe('ready');
    expect(ready.bars).toHaveLength(60);
    expect(ready.coveredTo).toBe(3600);
    // Re-reads never refetch; a longer range fetches only the new tail.
    provider.get(60, 0, 3600, 'b');
    provider.get(60, 0, 4200, 'a');
    await vi.advanceTimersByTimeAsync(60);
    expect(calls).toEqual([
      ['EURUSD', 60, 0, 3600],
      ['EURUSD', 60, 3600, 4200],
    ]);
    expect(provider.get(60, 0, 4200, 'a').bars).toHaveLength(70);
  });

  it('aborts a request no drawing wants any more', async () => {
    const { provider, signals, load } = setup();
    load.mockImplementationOnce((_symbol, _seconds, _from, _to, signal) => {
      signals.push(signal);

      return new Promise(() => {});
    });
    provider.get(60, 0, 3600, 'a');
    await vi.advanceTimersByTimeAsync(60);
    expect(signals).toHaveLength(1);
    provider.get(60, 600, 3600, 'a');
    expect(signals[0]!.aborted).toBe(true);
  });

  it('skips superseded ranges during a drag', async () => {
    const { provider, calls } = setup();
    provider.get(60, 0, 3600, 'a');
    provider.get(60, 60, 3600, 'a');
    provider.get(60, 120, 3600, 'a');
    await vi.advanceTimersByTimeAsync(60);
    expect(calls).toEqual([['EURUSD', 60, 120, 3600]]);
  });

  it('never requests or returns bars past the replay cursor', async () => {
    const { provider, calls, state } = setup(1830);
    provider.get(60, 0, 3600, 'a');
    await vi.advanceTimersByTimeAsync(60);
    expect(calls).toEqual([['EURUSD', 60, 0, 1800]]);
    const data = provider.get(60, 0, 3600, 'a');
    expect(data.coveredTo).toBe(1800);
    expect(Math.max(...data.bars.map((bar) => bar.time + 60))).toBeLessThanOrEqual(1830);
    // Rewinding the cursor hides cached bars without a request.
    state.cursor = 600;
    const rewound = provider.get(60, 0, 3600, 'a');
    expect(rewound.status).toBe('ready');
    expect(rewound.bars.every((bar) => bar.time + 60 <= 600)).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('keys by symbol and reports bounded or failed ranges as errors', async () => {
    const { provider, calls, state, load } = setup();
    provider.get(60, 0, 600, 'a');
    state.symbol = 'GBPUSD';
    provider.get(60, 0, 600, 'a');
    await vi.advanceTimersByTimeAsync(60);
    expect(calls.map((call) => call[0])).toEqual(['GBPUSD']);
    expect(provider.get(1, 0, 86_400, 'b').status).toBe('error');
    load.mockRejectedValueOnce(new Error('offline'));
    provider.get(60, 0, 1200, 'c');
    await vi.advanceTimersByTimeAsync(60);
    expect(provider.get(60, 0, 1200, 'c').status).toBe('error');
  });

  it('pages through providers that cap one response (Binance: 1000 klines)', async () => {
    const { provider, calls, load } = setup();
    load.mockImplementation(async (sym, seconds, from, to) => {
      calls.push([sym, seconds, from, to]);

      return minuteBars(from, to, seconds).slice(0, 1000);
    });
    const changed = vi.fn();
    provider.subscribe(changed);
    provider.get(60, 0, 2500 * 60, 'a');
    await vi.advanceTimersByTimeAsync(60);
    // The first page covers only its 1000 bars, not the requested range.
    const partial = provider.get(60, 0, 2500 * 60, 'a');
    expect(partial.status).toBe('loading');
    expect(partial.coveredTo).toBe(1000 * 60);
    await vi.advanceTimersByTimeAsync(200);
    const ready = provider.get(60, 0, 2500 * 60, 'a');
    expect(calls.map((call) => call[2])).toEqual([0, 60_000, 120_000]);
    expect(ready.status).toBe('ready');
    expect(ready.bars).toHaveLength(2500);
    expect(new Set(ready.bars.map((bar) => bar.time)).size).toBe(2500);
  });

  it('treats an empty tail page as a closed-market gap and stops', async () => {
    const { provider, calls, load } = setup();
    // Data ends at 600 (market closed); the request reaches 3600.
    load.mockImplementation(async (sym, seconds, from, to) => {
      calls.push([sym, seconds, from, to]);

      return minuteBars(from, Math.min(to, 600), seconds);
    });
    provider.get(60, 0, 3600, 'a');
    await vi.advanceTimersByTimeAsync(500);
    const ready = provider.get(60, 0, 3600, 'a');
    expect(ready.status).toBe('ready');
    expect(ready.bars).toHaveLength(10);
    expect(calls).toEqual([
      ['EURUSD', 60, 0, 3600],
      ['EURUSD', 60, 600, 3600],
    ]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(2);
  });

  it('refetches an aggregated last bar when a page is truncated', async () => {
    const { provider, calls, load } = setup();
    // 2m bars are aggregated from 1m, so a short page may end mid-bar.
    load.mockImplementation(async (sym, seconds, from, to) => {
      calls.push([sym, seconds, from, to]);

      return minuteBars(from, to, seconds).slice(0, 5);
    });
    provider.get(120, 0, 1200, 'a');
    await vi.advanceTimersByTimeAsync(60);
    expect(provider.get(120, 0, 1200, 'a').coveredTo).toBe(480);
    await vi.advanceTimersByTimeAsync(200);
    expect(calls[1]).toEqual(['EURUSD', 120, 480, 1200]);
    const ready = provider.get(120, 0, 1200, 'a');
    expect(ready.status).toBe('ready');
    expect(ready.bars.map((bar) => bar.time)).toEqual([
      0, 120, 240, 360, 480, 600, 720, 840, 960, 1080,
    ]);
  });

  it('keeps anchored live reads on a single series key with tail-only fetches', async () => {
    const { provider, calls } = setup();
    provider.get(60, 0, 3600, 'a');
    await vi.advanceTimersByTimeAsync(60);
    // Each new chart bar extends `to`; `from` and the key stay the same.
    for (let end = 3660; end <= 3900; end += 60) {
      provider.get(60, 0, end, 'a');
      provider.get(60, 0, end, 'a');
      await vi.advanceTimersByTimeAsync(60);
    }
    expect(calls).toHaveLength(6);
    expect(calls.every(([, , from], i) => i === 0 || from === calls[i - 1]![3])).toBe(
      true,
    );
  });
});

describe('profileSource', () => {
  beforeEach(() => clearVolumeProfileCache());

  it('merges intrabar bars for covered chart bars and chart candles for the rest', () => {
    const candles = chartCandles(10, 0).map((bar) => ({ ...bar, time: bar.time * 60 }));
    const intrabar = vi.fn(() => ({
      status: 'loading' as const,
      bars: minuteBars(0, 3 * 3600),
      coveredTo: 3 * 3600,
    }));
    const g = geoCtx(candles, { intervalSec: 3600, intrabar });
    const source = profileSource(candles, '1m', g, 'd1', Number.POSITIVE_INFINITY);
    expect(source.seconds).toBe(60);
    expect(source.note).toBe('1m …');
    // 3 covered hours of minutes + 7 chart bars.
    expect(source.bars).toHaveLength(180 + 7);
    // The open-ended (anchored) range excludes the last, possibly forming bar.
    expect(intrabar).toHaveBeenCalledWith(60, 0, 9 * 3600, 'd1');
  });

  it('falls back to chart candles with a note while nothing is cached', () => {
    const candles = chartCandles(5, 0).map((bar) => ({ ...bar, time: bar.time * 60 }));
    const g = geoCtx(candles, {
      intervalSec: 3600,
      intrabar: () => ({ status: 'error', bars: [], coveredTo: 0 }),
    });
    const source = profileSource(candles, '5m', g, 'd2', Number.POSITIVE_INFINITY);
    expect(source.bars).toBe(candles);
    expect(source.note).toBe('5m: unavailable');
    const higher = profileSource(candles, '4h', g, 'd2', Number.POSITIVE_INFINITY);
    expect(higher.note).toBe('4h: unsupported');
  });

  it('keeps chart candles for bars the lower-timeframe history does not reach', () => {
    const candles = chartCandles(4, 0).map((bar) => ({ ...bar, time: bar.time * 60 }));
    // Minute history starts in the second hour and skips the third.
    const bars = [...minuteBars(3600, 7200), ...minuteBars(3 * 3600, 4 * 3600)];
    const g = geoCtx(candles, {
      intervalSec: 3600,
      intrabar: () => ({ status: 'ready', bars, coveredTo: 4 * 3600 }),
    });
    const source = profileSource(candles, '1m', g, 'd4', 4 * 3600);
    expect(source.bars.map((bar) => bar.time).filter((t) => t % 3600 === 0)).toEqual([
      0, 3600, 7200, 10_800,
    ]);
    expect(source.bars).toHaveLength(1 + 60 + 1 + 60);
    expect(source.bars[0]).toBe(candles[0]);
    expect(source.bars[61]).toBe(candles[2]);
  });

  it('includes the last bar of a closed fixed range', () => {
    const candles = chartCandles(10, 0).map((bar) => ({ ...bar, time: bar.time * 60 }));
    const intrabar = vi.fn(() => ({
      status: 'loading' as const,
      bars: [],
      coveredTo: 0,
    }));
    const g = geoCtx(candles, { intervalSec: 3600, intrabar });
    profileSource(candles.slice(0, 4), '1m', g, 'd3', 3 * 3600);
    expect(intrabar).toHaveBeenCalledWith(60, 0, 4 * 3600, 'd3');
  });
});
