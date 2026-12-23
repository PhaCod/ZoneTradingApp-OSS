import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadRecentStudyBars } from '../../../src/features/market-studies/history/recentHistory.ts';
import { volumeHistoryOptions } from '../../../src/features/market-studies/history/volumeHistory.ts';
import { watchTimeframes } from '../../../src/features/market-studies/components/volume-watch/model.ts';
import { candle } from './fixtures.ts';

afterEach(() => vi.unstubAllGlobals());

describe('latest available study history', () => {
  it('loads actual preceding-session bars on Sunday rather than an empty wall-clock range', async () => {
    const friday = Date.parse('2026-11-27T18:00:00Z') / 1000;
    const sunday = Date.parse('2026-11-29T13:00:00Z') / 1000;
    const bars = Array.from({ length: 180 }, (_, index) => ({
      ...candle(index, 10, 11, 9, 10),
      time: friday + index * 60,
    }));
    const fetcher = vi.fn(async (_url: RequestInfo | URL) => ({
      ok: true,
      json: async () => ({ candles: bars }),
    }));
    vi.stubGlobal('fetch', fetcher);
    for (const seconds of [60, 120, 180, 360]) {
      const options = volumeHistoryOptions('XAUUSD', seconds, 120, sunday, false, true);
      const history = await options.queryFn({ signal: new AbortController().signal });
      expect(history.length).toBeGreaterThan(0);
      expect(history.at(-1)!.time).toBeLessThan(sunday - 86400);
      expect(history.every((bar) => bar.time + seconds <= sunday)).toBe(true);
      const url = new URL(String(fetcher.mock.calls.at(-1)![0]), 'http://localhost');
      expect(url.searchParams.has('from')).toBe(false);
      expect(url.searchParams.has('to')).toBe(false);
      expect(url.searchParams.get('strict')).toBe('true');
    }
  });

  it('keeps replay requests bounded and strict, excluding future higher-timeframe candles', async () => {
    const cursor = 1700001000;
    const fetcher = vi.fn(async (_url: RequestInfo | URL) => ({
      ok: true,
      json: async () => ({ candles: [] }),
    }));
    vi.stubGlobal('fetch', fetcher);
    await volumeHistoryOptions('USTEC', 60, 120, cursor, true, true).queryFn({
      signal: new AbortController().signal,
    });
    const url = new URL(String(fetcher.mock.calls[0]![0]), 'http://localhost');
    expect(url.searchParams.has('from')).toBe(true);
    expect(Number(url.searchParams.get('to'))).toBeLessThanOrEqual((cursor + 60) * 1000);
  });

  it('aggregates derived H frames from H1 and propagates real history errors', async () => {
    const fetcher = vi.fn(async (_url: RequestInfo | URL) => ({
      ok: false,
      status: 503,
    }));
    vi.stubGlobal('fetch', fetcher);
    await expect(loadRecentStudyBars('USTEC', 43200, 120)).rejects.toThrow('503');
    const url = new URL(String(fetcher.mock.calls[0]![0]), 'http://localhost');
    expect(url.searchParams.get('timeframe')).toBe('1h');
    expect(Number(url.searchParams.get('limit'))).toBeGreaterThan(120 * 12);
    expect(
      watchTimeframes(
        'S1,S5,S15,S30,M1,M2,M3,M4,M5,M6,M10,M12,M15,M20,M30,H1,H2,H3,H4,H6,H8,H12,D1,W1',
      ),
    ).toMatchObject({
      invalid: false,
      selected: expect.arrayContaining([
        ['H8', 28800],
        ['M20', 1200],
      ]),
    });
  });
});
