import { describe, expect, it, vi } from 'vitest';
import {
  loadReplayStartWindow,
  localReplayDate,
  randomReplayStart,
  resolveReplayDate,
  resolveRandomReplayStart,
} from '../../../../src/features/terminal/pages/trading/replayStart.ts';
import type { Candle } from '../../../../src/features/terminal/services/schemas.ts';

const bar = (time: number): Candle => ({
  time: time / 1_000,
  open: 100,
  high: 102,
  low: 99,
  close: 101,
  volume: 1,
});
const start = 1_700_000_100_000;

describe('replay starting candle', () => {
  it('locates second-chart sessions via M1 and loads only a small tick window', async () => {
    const session = Math.ceil(start / 60_000) * 60_000 + 3 * 86_400_000;
    const range = { fromMs: start, toMs: start + 7 * 86_400_000 };
    const fetch = vi.fn(async () => [bar(session)]);
    await loadReplayStartWindow('30s', range, fetch);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0]).toEqual([
      '1m',
      { ...range, fromMs: Math.floor(start / 60_000) * 60_000 },
    ]);
    expect(fetch.mock.calls[1]).toEqual([
      '30s',
      { fromMs: session, toMs: session + 400 * 30_000 },
    ]);
    fetch.mockClear();
    await loadReplayStartWindow('5m', range, fetch);
    expect(fetch.mock.calls).toEqual([['5m', range]]);
  });

  it('does not invent second candles when the requested session has no history', async () => {
    const fetch = vi.fn(async () => []);
    expect(
      await loadReplayStartWindow(
        '1s',
        { fromMs: start, toMs: start + 86_400_000 },
        fetch,
      ),
    ).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('randomly selects an actual candle and leaves future data to replay', () => {
    const times = [start + 600_000, start, start + 300_000, start];
    expect(randomReplayStart(times, () => 0)).toBe(start);
    expect(randomReplayStart(times, () => 0.999)).toBe(start + 300_000);
    expect(randomReplayStart([start])).toBeNull();
  });

  it('formats the date input in local time without shifting to UTC', () => {
    const date = new Date(2026, 9, 20, 15, 23);
    expect(localReplayDate(date.getTime())).toBe('2026-10-20T15:23');
  });

  it('finds the first actual candle at/after a fixed time', async () => {
    const fetchRange = vi.fn(async () => [
      bar(start),
      bar(start + 300_000),
      bar(start + 600_000),
    ]);
    const result = await resolveReplayDate({
      timestamp: start + 60_000,
      timeframe: '5m',
      fetchRange,
      now: start + 864_000_000,
    });
    expect(result.timestamp).toBe(start + 300_000);
    expect(fetchRange).toHaveBeenCalledOnce();
  });

  it('continues across empty days instead of choosing a synthetic weekend candle', async () => {
    const fetchRange = vi
      .fn(async () => [] as Candle[])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([bar(start + 2 * 86_400_000)]);
    const result = await resolveReplayDate({
      timestamp: start,
      timeframe: '5m',
      fetchRange,
      now: start + 10 * 86_400_000,
    });
    expect(result.timestamp).toBe(start + 2 * 86_400_000);
    expect(fetchRange).toHaveBeenCalledTimes(3);
  });

  it('reports unavailable history and rejects future dates', async () => {
    const fetchRange = vi.fn(async () => []);
    await expect(
      resolveReplayDate({
        timestamp: start,
        timeframe: '5m',
        fetchRange,
        now: start + 10 * 86_400_000,
      }),
    ).rejects.toThrow('No candle history');
    fetchRange.mockClear();
    await expect(
      resolveReplayDate({
        timestamp: start + 1,
        timeframe: '5m',
        fetchRange,
        now: start,
      }),
    ).rejects.toThrow('past');
    expect(fetchRange).not.toHaveBeenCalled();
  });

  it('samples years of broker history outside the loaded chart', async () => {
    const now = Date.UTC(2026, 9, 24);
    const loadedStart = now - 10 * 86_400_000;
    const fetchRange = vi.fn(async ({ fromMs }: { fromMs: number; toMs: number }) => [
      bar(fromMs),
      bar(fromMs + 300_000),
    ]);
    const result = await resolveRandomReplayStart({
      timeframe: '5m',
      loadedStart,
      years: 3,
      fetchRange,
      now,
      random: () => 0,
    });
    expect(result.timestamp).toBeLessThan(now - 2 * 365 * 86_400_000);
    expect(result.timestamp).toBeLessThan(loadedStart);
    expect(fetchRange).toHaveBeenCalledOnce();
  });

  it('retries empty random ranges and only chooses returned candles', async () => {
    const fetchRange = vi
      .fn(async ({ fromMs }: { fromMs: number; toMs: number }) => [
        bar(fromMs),
        bar(fromMs + 300_000),
      ])
      .mockResolvedValueOnce([]);
    const result = await resolveRandomReplayStart({
      timeframe: '5m',
      loadedStart: start,
      years: 5,
      fetchRange,
      now: start + 86_400_000,
      random: () => 0.25,
    });
    expect(fetchRange).toHaveBeenCalledTimes(2);
    expect(
      result.candles.some((candle) => candle.time * 1_000 === result.timestamp),
    ).toBe(true);
  });

  it('reports unavailable broker history without silently choosing a loaded candle', async () => {
    const fetchRange = vi.fn(async () => []);
    await expect(
      resolveRandomReplayStart({
        timeframe: '5m',
        loadedStart: start,
        years: 10,
        fetchRange,
        now: start + 86_400_000,
      }),
    ).rejects.toThrow('No broker history');
    expect(fetchRange).toHaveBeenCalledTimes(5);
  });
});
