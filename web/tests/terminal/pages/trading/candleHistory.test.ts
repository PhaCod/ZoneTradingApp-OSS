import { describe, expect, it, vi } from 'vitest';
import {
  createCandleHistoryLoader,
  historyRangeAfterInsert,
  normalizeCandles,
  type CandleRange,
  type HistoryStatus,
} from '../../../../src/features/terminal/pages/trading/candleHistory.ts';
import type { Candle } from '../../../../src/features/terminal/services/schemas.ts';

const start = 1_700_000_000_000;
const interval = 60_000;
const bar = (i: number): Candle => ({
  time: (start + i * interval) / 1000,
  open: 100,
  high: 102,
  low: 99,
  close: 101,
  volume: 1,
});
const bars = (first: number, count: number) =>
  Array.from({ length: count }, (_, i) => bar(first + i));

function fixture(
  initial: Candle[],
  fetchRange: (range: CandleRange, limit: number) => Promise<Candle[]>,
) {
  let data = initial;
  let scope = 'XAUUSD:1m:live';
  let currentInterval = interval;
  const status = vi.fn<(status: HistoryStatus) => void>();
  const onLoaded = vi.fn((loaded: Candle[]) => {
    data = normalizeCandles([...data, ...loaded]);
  });
  const loader = createCandleHistoryLoader({
    getScope: () => scope,
    getInterval: () => currentInterval,
    getData: () => data,
    fetchRange,
    onLoaded,
    onStatus: status,
  });

  return {
    loader,
    status,
    onLoaded,
    data: () => data,
    setScope(value: string, tf = interval) {
      scope = value;
      currentInterval = tf;
    },
  };
}

describe('candle history repair', () => {
  it('repairs a hole inside already loaded history without requiring the left edge', async () => {
    const fetchRange = vi.fn(async () => bars(80, 100));
    const test = fixture([...bars(0, 80), ...bars(180, 80)], fetchRange);
    test.loader.check({ from: 60, to: 120 });
    await vi.waitFor(() => expect(test.data()).toHaveLength(260));
    expect(fetchRange).toHaveBeenCalledWith(
      { fromMs: start + 80 * interval, toMs: start + 180 * interval },
      2000,
    );
    expect(test.data().map((p) => p.time)).toEqual(bars(0, 260).map((p) => p.time));
    test.loader.dispose();
  });
  it('automatically widens an empty preceding window across a weekend without another scroll', async () => {
    const fetchRange = vi
      .fn<(_range: CandleRange, _limit: number) => Promise<Candle[]>>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(bars(-1900, 100));
    const test = fixture(bars(0, 80), fetchRange);
    test.loader.check({ from: -5, to: 75 });
    await vi.waitFor(() => expect(test.onLoaded).toHaveBeenCalledOnce());
    expect(fetchRange).toHaveBeenCalledTimes(3);
    expect(fetchRange.mock.calls.map(([range]) => range.toMs)).toEqual([
      start,
      start,
      start,
    ]);
    expect(test.data()).toHaveLength(180);
    test.loader.dispose();
  });
  it('drops an old TF response even though the same native chart remains mounted', async () => {
    let release!: (value: Candle[]) => void;
    const fetchRange = vi
      .fn<(_range: CandleRange, _limit: number) => Promise<Candle[]>>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      )
      .mockResolvedValue([]);
    const test = fixture([...bars(0, 80), ...bars(180, 80)], fetchRange);
    test.loader.check({ from: 60, to: 120 });
    test.setScope('XAUUSD:5m:live', 300_000);
    release(bars(80, 100));
    await vi.waitFor(() => expect(fetchRange.mock.calls.length).toBeGreaterThan(1));
    expect(test.onLoaded).not.toHaveBeenCalled();
    expect(test.data()).toHaveLength(160);
    test.loader.dispose();
  });
  it('ignores pending history after leaving replay or disposing a chart', async () => {
    let release!: (value: Candle[]) => void;
    const test = fixture(
      bars(0, 80),
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    test.loader.check({ from: 0, to: 60 });
    test.setScope('XAUUSD:1m:replay');
    test.loader.dispose();
    release(bars(-500, 500));
    await Promise.resolve();
    expect(test.onLoaded).not.toHaveBeenCalled();
  });
  it('does not treat a transient failure as end of history and supports an explicit retry', async () => {
    const fetchRange = vi
      .fn<(_range: CandleRange, _limit: number) => Promise<Candle[]>>()
      .mockRejectedValueOnce(new Error('MT5 is synchronizing'))
      .mockResolvedValueOnce(bars(-500, 500));
    const test = fixture(bars(0, 80), fetchRange);
    test.loader.check({ from: 0, to: 60 });
    await vi.waitFor(() =>
      expect(test.status).toHaveBeenCalledWith({
        loading: false,
        error: 'MT5 is synchronizing',
      }),
    );
    test.loader.retry();
    await vi.waitFor(() => expect(test.data()).toHaveLength(580));
    test.loader.dispose();
  });
  it('never inserts backend fallback bars outside the requested window', async () => {
    const fetchRange = vi.fn(async () => [bar(-5000), ...bars(80, 100), bar(10000)]);
    const test = fixture([...bars(0, 80), ...bars(180, 80)], fetchRange);
    test.loader.check({ from: 60, to: 120 });
    await vi.waitFor(() => expect(test.onLoaded).toHaveBeenCalledOnce());
    expect(test.data()).toHaveLength(260);
    expect(test.data()[0]!.time).toBe(bar(0).time);
    expect(test.data().at(-1)!.time).toBe(bar(259).time);
    test.loader.dispose();
  });
  it('does not claim coverage for the missing part of a partial MT5 response', async () => {
    const fetchRange = vi
      .fn<(_range: CandleRange, _limit: number) => Promise<Candle[]>>()
      .mockResolvedValueOnce(bars(140, 40))
      .mockResolvedValueOnce(bars(80, 60));
    const test = fixture([...bars(0, 80), ...bars(180, 80)], fetchRange);
    test.loader.check({ from: 60, to: 120 });
    await vi.waitFor(() => expect(test.onLoaded).toHaveBeenCalledOnce());
    test.loader.check({ from: 60, to: 120 });
    await vi.waitFor(() => expect(test.data()).toHaveLength(260));
    expect(fetchRange.mock.calls[1]![0]).toEqual({
      fromMs: start + 80 * interval,
      toMs: start + 140 * interval,
    });
    test.loader.dispose();
  });
  it('keeps a genuine closed session empty and does not refetch it on every mouse event', async () => {
    const fetchRange = vi.fn(async () => [] as Candle[]);
    const test = fixture([...bars(0, 80), ...bars(180, 80)], fetchRange);
    test.loader.check({ from: 60, to: 120 });
    await vi.waitFor(() =>
      expect(test.status).toHaveBeenLastCalledWith({ loading: false, error: null }),
    );
    test.loader.check({ from: 61, to: 121 });
    test.loader.check({ from: 62, to: 122 });
    expect(fetchRange).toHaveBeenCalledOnce();
    expect(test.data()).toHaveLength(160);
    test.loader.dispose();
  });
  it('normalizes exact boundaries, duplicate timestamps and malformed OHLC', () => {
    expect(
      normalizeCandles(
        [bar(2), bar(1), { ...bar(1), close: 102 }, { ...bar(3), high: 1 }, bar(4)],
        {
          fromMs: start + interval,
          toMs: start + 4 * interval,
        },
      ),
    ).toEqual([{ ...bar(1), close: 102 }, bar(2)]);
  });
});
describe('viewport stability during history repair', () => {
  it('keeps bar spacing and the same right anchor when filling an internal gap', () => {
    const before = [...bars(0, 80), ...bars(180, 80)];
    const range = { from: 60.5, to: 120.5 };
    expect(historyRangeAfterInsert(before, bars(0, 260), range)).toEqual({
      from: 160.5,
      to: 220.5,
    });
  });
  it('preserves padding when prepending and does not shift for appended live candles', () => {
    expect(
      historyRangeAfterInsert(bars(0, 80), bars(-100, 180), { from: 20, to: 95 }),
    ).toEqual({ from: 120, to: 195 });
    expect(historyRangeAfterInsert(bars(0, 80), bars(0, 81), { from: 20, to: 95 })).toBe(
      null,
    );
  });
});
