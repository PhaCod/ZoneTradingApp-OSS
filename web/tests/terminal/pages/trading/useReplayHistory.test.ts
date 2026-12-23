import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../../../src/features/terminal/services/api.ts';
import type { Candle } from '../../../../src/features/terminal/services/schemas.ts';
import type { Timeframe } from '../../../../src/features/terminal/pages/trading/constants.ts';
import { useReplayHistory } from '../../../../src/features/terminal/pages/trading/useReplayHistory.ts';

vi.mock('../../../../src/features/terminal/services/api.ts', () => ({
  api: { getCandles: vi.fn() },
}));
vi.mock('../../../../src/features/terminal/services/toast.ts', () => ({
  toast: { error: vi.fn() },
}));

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
const rangeBars = (range?: { fromMs: number; toMs: number }) =>
  range
    ? Array.from(
        { length: Math.ceil((range.toMs - range.fromMs) / intervalMs) },
        (_, i) => bar(range.fromMs + i * intervalMs),
      )
    : [];
const getCandles = vi.mocked(api.getCandles);
const makeProps = () => ({
  symbol: 'XAUUSD',
  timeframe: '1m' as Timeframe,
  replayVersion: 1,
  enabled: true,
  cursor: start + 500 * intervalMs,
  candles: [bar(start + 10_000 * intervalMs)],
  onLoaded: vi.fn(),
});

beforeEach(() => {
  getCandles.mockReset();
  getCandles.mockImplementation(async (_symbol, _timeframe, _limit, range) =>
    rangeBars(range),
  );
});

describe('useReplayHistory', () => {
  it('continues fetching the gap through cursor updates and candle refetches', async () => {
    let resolve!: (bars: Candle[]) => void;
    getCandles.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const props = makeProps();
    const { result, rerender } = renderHook(useReplayHistory, { initialProps: props });
    rerender({ ...props, cursor: props.cursor + intervalMs });
    expect(getCandles).toHaveBeenCalledTimes(1);
    expect(result.current.loading).toBe(true);
    await act(async () => {
      resolve(rangeBars({ fromMs: start, toMs: start + 2_000 * intervalMs }));
    });
    await waitFor(() => expect(result.current.candles).toHaveLength(10_000));
    expect(
      result.current.candles.some(
        (candle) => candle.time * 1_000 === start + 5_000 * intervalMs,
      ),
    ).toBe(true);
    rerender({
      ...props,
      cursor: start + 5_000 * intervalMs,
      candles: [...props.candles],
    });
    expect(getCandles).toHaveBeenCalledTimes(5);
  });

  it('ignores results from the previous symbol after switching charts', async () => {
    let resolve!: (bars: Candle[]) => void;
    getCandles.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const props = makeProps();
    const { result, rerender } = renderHook(useReplayHistory, { initialProps: props });
    rerender({ ...props, symbol: 'EURUSD' });
    await waitFor(() => expect(result.current.candles).toHaveLength(10_000));
    await act(async () => {
      resolve([bar(start - intervalMs)]);
    });
    expect(result.current.candles).toHaveLength(10_000);
    expect(result.current.candles[0]!.time * 1_000).toBe(start);
    expect(props.onLoaded).toHaveBeenCalledTimes(5);
    await waitFor(() => expect(result.current.loading).toBe(false));
  });

  it('keeps an empty result stable while no history needs loading', () => {
    const props = makeProps();
    props.cursor = start + 10_000 * intervalMs;
    const { result, rerender } = renderHook(useReplayHistory, { initialProps: props });
    const previous = result.current.candles;
    rerender({ ...props, cursor: props.cursor + intervalMs });
    expect(result.current.candles).toBe(previous);
    expect(getCandles).not.toHaveBeenCalled();
  });
});
