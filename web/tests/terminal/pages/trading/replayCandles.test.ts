import { describe, expect, it } from 'vitest';
import type { Candle } from '../../../../src/features/terminal/services/schemas.ts';
import {
  stepReplayCursor,
  synchronizeReplayCandles,
} from '../../../../src/features/terminal/pages/trading/replayCandles.ts';

const candle = (
  time: number,
  open: number,
  high: number,
  low: number,
  close: number,
): Candle => ({
  time,
  open,
  high,
  low,
  close,
  volume: 1,
});

describe('synchronizeReplayCandles', () => {
  it('follows the selected lower timeframe within the active higher timeframe candle', () => {
    const result = synchronizeReplayCandles({
      timeframe: '1h',
      sourceTimeframe: '5m',
      cursor: 1_700_000_000_000,
      candles: [candle(1_699_999_200, 100, 150, 50, 120)],
      sourceCandles: [
        candle(1_699_999_200, 100, 108, 98, 105),
        candle(1_699_999_500, 105, 112, 103, 110),
      ],
    });

    expect(result).toEqual([
      {
        ...candle(1_699_999_200, 100, 150, 50, 120),
        high: 112,
        low: 98,
        close: 110,
        volume: 2,
      },
    ]);
  });

  it('keeps higher timeframe candles unchanged when no smaller replay chart is selected', () => {
    const candles = [candle(1_699_999_200, 100, 150, 50, 120)];
    expect(
      synchronizeReplayCandles({
        timeframe: '1h',
        sourceTimeframe: '1h',
        cursor: 1_700_000_000_000,
        candles,
        sourceCandles: [candle(1_699_999_200, 100, 108, 98, 105)],
      }),
    ).toEqual(candles);
  });

  it('does not include lower timeframe bars after the replay cursor', () => {
    const result = synchronizeReplayCandles({
      timeframe: '1h',
      sourceTimeframe: '5m',
      cursor: 1_700_000_000_000,
      candles: [candle(1_699_999_200, 100, 150, 50, 120)],
      sourceCandles: [
        candle(1_699_999_200, 100, 108, 98, 105),
        candle(1_700_000_100, 105, 190, 40, 180),
      ],
    });

    expect(result[0]).toMatchObject({ high: 108, low: 98, close: 105, volume: 1 });
  });
});

describe('stepReplayCursor', () => {
  const stepMs = 5 * 60_000;
  const start = 1_700_000_000_000;
  const end = start + 30 * 60_000;

  it('moves one selected replay timeframe bar in either direction', () => {
    expect(stepReplayCursor(start + 2 * stepMs, 1, stepMs, start, end)).toBe(
      start + 3 * stepMs,
    );
    expect(stepReplayCursor(start + 2 * stepMs, -1, stepMs, start, end)).toBe(
      start + stepMs,
    );
  });

  it('preserves the selected interval from an unaligned cursor', () => {
    expect(stepReplayCursor(start + 2 * stepMs + 1, -1, stepMs, start, end)).toBe(
      start + stepMs + 1,
    );
    expect(stepReplayCursor(start + 2 * stepMs + 1, 1, stepMs, start, end)).toBe(
      start + 3 * stepMs + 1,
    );
  });

  it('clamps stepping to the replay timeline', () => {
    expect(stepReplayCursor(start, -1, stepMs, start, end)).toBe(start);
    expect(stepReplayCursor(end, 1, stepMs, start, end)).toBe(end);
  });
});
