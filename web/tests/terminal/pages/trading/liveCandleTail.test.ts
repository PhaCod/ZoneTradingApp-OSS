import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../../../src/features/terminal/services/api.ts';
import {
  candleIndexAt,
  fetchLiveCandleTail,
  mergeLiveHistory,
} from '../../../../src/features/terminal/pages/trading/liveCandleTail.ts';

vi.mock('../../../../src/features/terminal/services/api.ts', () => ({
  api: { getCandles: vi.fn() },
}));
const bucket = 1_800_000_000;
const bars = [
  { time: bucket - 300, open: 10, high: 12, low: 9, close: 11, volume: 20 },
  { time: bucket, open: 11, high: 13, low: 11, close: 12, volume: 2 },
];
let client: QueryClient;
beforeEach(() => {
  client = new QueryClient();
  vi.mocked(api.getCandles).mockReset();
});
afterEach(() => {
  client.clear();
  vi.useRealTimers();
});

it('shares a two-candle rollover request across charts and repeated ticks', async () => {
  vi.mocked(api.getCandles).mockResolvedValue(bars);
  const [first, second] = await Promise.all([
    fetchLiveCandleTail(client, 'XAUUSD', '5m', bucket),
    fetchLiveCandleTail(client, 'XAUUSD', '5m', bucket),
  ]);
  expect(first).toEqual(bars);
  expect(second).toEqual(bars);
  await fetchLiveCandleTail(client, 'XAUUSD', '5m', bucket);
  expect(api.getCandles).toHaveBeenCalledTimes(1);
  expect(api.getCandles).toHaveBeenCalledWith(
    'XAUUSD',
    '5m',
    2,
    { fromMs: (bucket - 300) * 1000, toMs: (bucket + 300) * 1000 },
    { signal: expect.any(AbortSignal) },
  );
});

it('limits a seconds-chart read to two seconds instead of a full tick-history block', async () => {
  vi.mocked(api.getCandles).mockResolvedValue([{ ...bars[1]!, time: bucket }]);
  await fetchLiveCandleTail(client, 'XAUUSD', '1s', bucket);
  expect(api.getCandles).toHaveBeenCalledWith(
    'XAUUSD',
    '1s',
    2,
    { fromMs: bucket * 1000 - 1000, toMs: bucket * 1000 + 1000 },
    expect.anything(),
  );
});

it('retries a terminal response that has not published the new bar yet', async () => {
  vi.useFakeTimers();
  vi.mocked(api.getCandles).mockResolvedValueOnce([bars[0]!]).mockResolvedValueOnce(bars);
  const request = fetchLiveCandleTail(client, 'XAUUSD', '5m', bucket);
  await vi.advanceTimersByTimeAsync(251);
  expect(await request).toEqual(bars);
  expect(api.getCandles).toHaveBeenCalledTimes(2);
});

it('bounds a hanging read and stops retrying after the second attempt', async () => {
  vi.useFakeTimers();
  vi.mocked(api.getCandles).mockImplementation(
    (_symbol, _tf, _limit, _range, options) =>
      new Promise((_resolve, reject) => {
        options!.signal!.addEventListener(
          'abort',
          () => reject(new Error('read timed out')),
          { once: true },
        );
      }),
  );
  const result = fetchLiveCandleTail(client, 'XAUUSD', '5m', bucket).catch(
    (error) => error,
  );
  await vi.advanceTimersByTimeAsync(5_251);
  expect((await result).message).toBe('read timed out');
  expect(api.getCandles).toHaveBeenCalledTimes(2);
});

it('keeps symbol/TF requests independent', async () => {
  vi.mocked(api.getCandles).mockResolvedValue(bars);
  await Promise.all([
    fetchLiveCandleTail(client, 'XAUUSD', '5m', bucket),
    fetchLiveCandleTail(client, 'USSTEC', '5m', bucket),
    fetchLiveCandleTail(client, 'XAUUSD', '1m', bucket),
  ]);
  expect(api.getCandles).toHaveBeenCalledTimes(3);
});

it('locates a bar in a large history without relying on array position', () => {
  const history = Array.from({ length: 100_000 }, (_, i) => ({ time: bucket + i * 300 }));
  expect(candleIndexAt(history, bucket + 99_999 * 300)).toBe(99_999);
  expect(candleIndexAt(history, bucket - 300)).toBe(-1);
  expect(candleIndexAt([], bucket)).toBe(-1);
});

it('preserves finalized closes and live opens when older history extends a cached source', () => {
  const cached = { ...bars[0]!, close: 10 };
  const older = { ...cached, time: cached.time - 300 };
  expect(mergeLiveHistory([older, cached], bars, true)).toEqual([older, ...bars]);
});

it('accepts fresh broker corrections while retaining candles received after that response', () => {
  const corrected = { ...bars[0]!, close: 10.5 };
  expect(mergeLiveHistory([corrected], bars, false)).toEqual([corrected, bars[1]!]);
});
