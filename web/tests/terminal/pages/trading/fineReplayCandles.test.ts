import { describe, expect, it } from 'vitest';
import type { Candle } from '../../../../src/features/terminal/services/schemas.ts';
import {
  replayStepMs,
  type ReplayTick,
} from '../../../../src/features/terminal/services/replay.ts';
import { buildFineReplayCandles } from '../../../../src/features/terminal/pages/trading/fineReplayCandles.ts';

const start = 1_700_000_100_000; // aligned to M5
const candle = (time: number, open = 100, high = 200, low = 50, close = 180): Candle => ({
  time: time / 1_000,
  open,
  high,
  low,
  close,
  volume: 10,
});
const tick = (timeMs: number, bid: number, sequence = 0): ReplayTick => ({
  timeMs,
  bid,
  ask: bid + 1,
  last: 0,
  volume: 0,
  sequence,
});
const props = () => ({
  candles: [candle(start - 300_000), candle(start), candle(start + 300_000)],
  minuteCandles: [] as Candle[],
  ticks: [tick(start + 100, 100), tick(start + 1_000, 102), tick(start + 2_000, 190)],
  cursor: start + 1_000,
  position: null,
  symbol: 'XAUUSD',
  intervalMs: 300_000,
});

describe('fine replay candles', () => {
  it('reconstructs a seconds candle without using previous-bucket ticks or final M1 values', () => {
    const result = buildFineReplayCandles({
      candles: [candle(start), candle(start + 30_000), candle(start + 60_000)],
      minuteCandles: [candle(start, 100, 999, 1, 999)],
      ticks: [
        tick(start + 29_999, 9),
        tick(start + 30_001, 101),
        tick(start + 31_000, 103),
        tick(start + 59_999, 900),
      ],
      cursor: start + 31_000,
      position: null,
      symbol: 'XAUUSD',
      intervalMs: 30_000,
    });
    expect(result).toHaveLength(2);
    expect(result[1]).toEqual({
      time: (start + 30_000) / 1_000,
      open: 101,
      high: 103,
      low: 101,
      close: 103,
      volume: 2,
    });
  });
  it('forms M5 candles from visible ticks without exposing their final OHLC', () => {
    const result = buildFineReplayCandles(props());
    expect(result).toHaveLength(2);
    expect(result[1]).toEqual({
      time: start / 1_000,
      open: 100,
      high: 102,
      low: 100,
      close: 102,
      volume: 2,
    });
  });

  it('preserves tick ordering when several events share a millisecond', () => {
    const input = props();
    input.ticks = [
      tick(start + 100, 100),
      tick(start + 1_000, 102),
      tick(start + 1_000, 99, 1),
    ];
    const result = buildFineReplayCandles({
      ...input,
      position: { symbol: 'XAUUSD', sequence: 0 },
    });
    expect(result.at(-1)!.close).toBe(102);
    expect(result.at(-1)!.low).toBe(100);
    const next = buildFineReplayCandles({
      ...input,
      position: { symbol: 'XAUUSD', sequence: 1 },
    });
    expect(next.at(-1)!.close).toBe(99);
    expect(next.at(-1)!.volume).toBe(3);
  });

  it("combines closed M1 candles with the current minute's ticks", () => {
    const result = buildFineReplayCandles({
      ...props(),
      cursor: start + 61_000,
      minuteCandles: [
        candle(start, 100, 110, 95, 105),
        candle(start + 60_000, 105, 999, 1, 999),
      ],
      ticks: [
        tick(start + 60_100, 105),
        tick(start + 61_000, 107),
        tick(start + 62_000, 999),
      ],
    });
    expect(result.at(-1)).toEqual({
      time: start / 1_000,
      open: 100,
      high: 110,
      low: 95,
      close: 107,
      volume: 12,
    });
  });

  it('does not invent a candle when historical ticks are unavailable', () => {
    expect(buildFineReplayCandles({ ...props(), ticks: [] })).toEqual([
      props().candles[0],
    ]);
  });

  it('rewinds an active candle without retaining highs from later ticks', () => {
    const input = props();
    expect(buildFineReplayCandles({ ...input, cursor: start + 2_000 }).at(-1)!.high).toBe(
      190,
    );
    expect(buildFineReplayCandles(input).at(-1)!.high).toBe(102);
  });

  it('begins a new M5 candle using only its own ticks', () => {
    const result = buildFineReplayCandles({
      ...props(),
      cursor: start + 300_100,
      ticks: [tick(start + 300_100, 111)],
    });
    expect(result.at(-1)).toEqual({
      time: (start + 300_000) / 1_000,
      open: 111,
      high: 111,
      low: 111,
      close: 111,
      volume: 1,
    });
    expect(result[1]).toEqual(props().candles[1]);
  });

  it('uses the same tick cutoff on different symbol charts', () => {
    const input = { ...props(), position: { symbol: 'EURUSD', sequence: 0 } };
    expect(buildFineReplayCandles(input).at(-1)!.close).toBe(100);
    expect(buildFineReplayCandles({ ...input, symbol: 'AUDUSD' }).at(-1)!.close).toBe(
      102,
    );
  });

  it('selects a replay interval independently of M5', () => {
    expect(replayStepMs('chart', 300_000)).toBe(300_000);
    expect(replayStepMs('1s', 300_000)).toBe(1_000);
    expect(replayStepMs('100ms', 300_000)).toBe(100);
    expect(replayStepMs('1m', 300_000)).toBe(60_000);
  });
});
