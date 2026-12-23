import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadMt5Candles } from '../../../src/features/terminal/services/candles/loadMt5Candles.ts';

afterEach(() => vi.unstubAllGlobals());
const bars = [0, 1, 2, 3].map((index) => ({
  time: 1700000040 + index * 60,
  open: 10 + index,
  high: 12 + index,
  low: 9 + index,
  close: 11 + index,
  volume: index + 1,
}));

describe('native timeframe compatibility', () => {
  it('uses native candles when supported without resampling', async () => {
    const request = vi.fn(async () => ({
      ok: true,
      json: async () => ({ candles: bars }),
    }));
    vi.stubGlobal('fetch', request);
    expect(await loadMt5Candles('XAUUSD', '2m', 100)).toEqual(bars);
    expect(request).toHaveBeenCalledOnce();
  });
  it('derives an added interval from real source candles only on explicit unsupported errors', async () => {
    const request = vi.fn(async (url: RequestInfo | URL) => {
      const timeframe = new URL(String(url), 'http://localhost').searchParams.get(
        'timeframe',
      );

      return timeframe === '2m'
        ? {
            ok: false,
            status: 400,
            json: async () => ({ detail: 'Unsupported timeframe: 2m' }),
          }
        : { ok: true, status: 200, json: async () => ({ candles: bars }) };
    });
    vi.stubGlobal('fetch', request);
    const controller = new AbortController();
    const result = await loadMt5Candles('XAUUSD', '2m', 100, undefined, {
      signal: controller.signal,
    });
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ open: 10, high: 13, low: 9, close: 12, volume: 3 });
    expect(result[1]).toMatchObject({
      open: 12,
      high: 15,
      low: 11,
      close: 14,
      volume: 7,
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(
      new URL(String(request.mock.calls[1]![0]), 'http://localhost').searchParams.get(
        'timeframe',
      ),
    ).toBe('1m');
  });
  it('does not disguise outages or arbitrary unsupported intervals as successful history', async () => {
    const request = vi.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => ({ detail: 'Offline' }),
    }));
    vi.stubGlobal('fetch', request);
    await expect(loadMt5Candles('USTEC', '8h')).rejects.toThrow('Offline');
    expect(request).toHaveBeenCalledOnce();
  });
});
