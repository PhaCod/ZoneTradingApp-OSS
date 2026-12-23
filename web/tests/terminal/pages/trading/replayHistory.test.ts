import { describe, expect, it, vi } from 'vitest';
import type { Candle } from '../../../../src/features/terminal/services/schemas.ts';
import { createReplayHistoryLoader } from '../../../../src/features/terminal/pages/trading/replayHistory.ts';

const intervalMs = 60_000;
const start = 1_700_000_000_000;
const bar = (timeMs: number): Candle => ({
  time: timeMs / 1_000,
  open: 100,
  high: 102,
  low: 99,
  close: 101,
  volume: 1,
});
const rangeBars = ({ fromMs, toMs }: { fromMs: number; toMs: number }) =>
  Array.from({ length: Math.ceil((toMs - fromMs) / intervalMs) }, (_, i) =>
    bar(fromMs + i * intervalMs),
  );

function setup(
  fetchRange = vi.fn(async (range: { fromMs: number; toMs: number }) => rangeBars(range)),
) {
  const loaded: Candle[] = [];
  const onError = vi.fn();
  const oldestLoadedMs = start + 10_000 * intervalMs;
  const loader = createReplayHistoryLoader({
    intervalMs,
    oldestLoadedMs,
    fetchRange,
    onLoaded: (bars) => loaded.push(...bars),
    onError,
  });

  return { loader, loaded, fetchRange, onError, oldestLoadedMs };
}

describe('replay history gap loading', () => {
  it('uses integer millisecond pages after continuous playback crosses the buffer edge', async () => {
    const { loader, fetchRange, onError } = setup();
    loader.ensure(start + 500 * intervalMs + 0.625);
    await vi.waitFor(() => expect(fetchRange).toHaveBeenCalledTimes(5));
    expect(onError).not.toHaveBeenCalled();
    for (const [range] of fetchRange.mock.calls) {
      expect(Number.isSafeInteger(range.fromMs)).toBe(true);
      expect(Number.isSafeInteger(range.toMs)).toBe(true);
      expect(range.toMs - range.fromMs).toBeLessThanOrEqual(2_000 * intervalMs);
    }
  });

  it('buffers a distant selection and extends it before Next reaches the buffer edge', async () => {
    const loaded: Candle[] = [];
    const fetchRange = vi.fn(async (range: { fromMs: number; toMs: number }) =>
      rangeBars(range),
    );
    const loader = createReplayHistoryLoader({
      intervalMs,
      oldestLoadedMs: start + 1_000_000 * intervalMs,
      fetchRange,
      onLoaded: (bars) => loaded.push(...bars),
      onError: vi.fn(),
    });
    loader.ensure(start + 500 * intervalMs);
    await vi.waitFor(() => expect(loaded).toHaveLength(4_500));
    expect(fetchRange).toHaveBeenCalledTimes(3);
    loader.ensure(start + 4_000 * intervalMs);
    await vi.waitFor(() => expect(loaded).toHaveLength(8_000));
    expect(loaded.map((bar) => bar.time)).toEqual(
      rangeBars({ fromMs: start, toMs: start + 8_000 * intervalMs }).map(
        (bar) => bar.time,
      ),
    );
    const requests = fetchRange.mock.calls.length;
    loader.ensure(start + 4_001 * intervalMs);
    expect(fetchRange).toHaveBeenCalledTimes(requests);
  });
  it('loads every LTF bar from a distant HTF selection to recent history', async () => {
    const { loader, loaded, oldestLoadedMs, fetchRange } = setup();
    loader.ensure(start + 500 * intervalMs);
    await vi.waitFor(() => expect(loaded).toHaveLength(10_000));
    expect(loaded.map((candle) => candle.time)).toEqual(
      rangeBars({ fromMs: start, toMs: oldestLoadedMs }).map((candle) => candle.time),
    );
    expect(fetchRange).toHaveBeenCalledTimes(5);
    // Next must keep revealing candles beyond the original 500-bar window.
    const cursor = start + 2_500 * intervalMs;
    expect(loaded.find((candle) => candle.time * 1_000 === cursor)).toBeDefined();
    loader.ensure(cursor);
    expect(fetchRange).toHaveBeenCalledTimes(5);
  });

  it('keeps loading when Next moves the cursor during a pending request', async () => {
    let resolve!: (bars: Candle[]) => void;
    const fetchRange = vi.fn(async (range: { fromMs: number; toMs: number }) =>
      rangeBars(range),
    );
    fetchRange.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const { loader, loaded } = setup(fetchRange);
    loader.ensure(start + 500 * intervalMs);
    loader.ensure(start + 501 * intervalMs);
    loader.ensure(start + 502 * intervalMs);
    expect(fetchRange).toHaveBeenCalledTimes(1);
    resolve(rangeBars({ fromMs: start, toMs: start + 2_000 * intervalMs }));
    await vi.waitFor(() => expect(loaded).toHaveLength(10_000));
    expect(fetchRange).toHaveBeenCalledTimes(5);
  });

  it('continues across empty sessions and discards fallback bars outside the range', async () => {
    const fetchRange = vi.fn(async (range: { fromMs: number; toMs: number }) =>
      rangeBars(range),
    );
    fetchRange
      .mockResolvedValueOnce([])
      .mockImplementationOnce(async (range) => [
        bar(start),
        ...rangeBars(range),
        bar(range.toMs),
      ]);
    const { loader, loaded } = setup(fetchRange);
    loader.ensure(start + 500 * intervalMs);
    await vi.waitFor(() => expect(fetchRange).toHaveBeenCalledTimes(5));
    expect(loaded).toHaveLength(8_000);
    expect(loaded[0]!.time * 1_000).toBe(start + 2_000 * intervalMs);
    expect(new Set(loaded.map((candle) => candle.time)).size).toBe(8_000);
    loader.ensure(start + 500 * intervalMs);
    expect(fetchRange).toHaveBeenCalledTimes(5);
  });

  it('queues an earlier selection while filling the current gap', async () => {
    const { loader, loaded } = setup();
    loader.ensure(start + 2_500 * intervalMs);
    loader.ensure(start + 500 * intervalMs);
    await vi.waitFor(() => expect(loaded).toHaveLength(10_000));
    expect(new Set(loaded.map((candle) => candle.time)).size).toBe(10_000);
    expect(Math.min(...loaded.map((candle) => candle.time * 1_000))).toBe(start);
  });

  it('retries the failed page without skipping or reloading completed pages', async () => {
    const fetchRange = vi.fn(async (range: { fromMs: number; toMs: number }) =>
      rangeBars(range),
    );
    fetchRange
      .mockImplementationOnce(async (range) => rangeBars(range))
      .mockRejectedValueOnce(new Error('offline'));
    const { loader, loaded, onError } = setup(fetchRange);
    loader.ensure(start + 500 * intervalMs);
    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(loaded).toHaveLength(2_000);
    loader.ensure(start + 501 * intervalMs);
    await vi.waitFor(() => expect(loaded).toHaveLength(10_000));
    expect(fetchRange.mock.calls[2]).toEqual(fetchRange.mock.calls[1]);
    expect(new Set(loaded.map((candle) => candle.time)).size).toBe(10_000);
  });

  it('drops pending results after a chart is disabled or changes scope', async () => {
    let resolve!: (bars: Candle[]) => void;
    const fetchRange = vi.fn(
      () =>
        new Promise<Candle[]>((done) => {
          resolve = done;
        }),
    );
    const { loader, loaded } = setup(fetchRange);
    loader.ensure(start + 500 * intervalMs);
    const signal = (fetchRange.mock.calls as unknown as [unknown, AbortSignal][])[0]![1];
    expect(signal.aborted).toBe(false);
    loader.cancel();
    expect(signal.aborted).toBe(true);
    resolve([bar(start)]);
    await Promise.resolve();
    expect(loaded).toHaveLength(0);
    expect(fetchRange).toHaveBeenCalledTimes(1);
  });
});
