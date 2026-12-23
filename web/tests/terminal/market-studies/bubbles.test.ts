import { describe, expect, it } from 'vitest';
import {
  bubbleDiameter,
  calculateBubbles,
} from '../../../src/features/market-studies/calculations/bubbles.ts';
import {
  volumeWatchRow,
  watchTimeframes,
} from '../../../src/features/market-studies/components/volume-watch/model.ts';
import {
  closedBars,
  confirmedPivot,
  atrSeries,
} from '../../../src/features/market-studies/calculations/series.ts';
import { candle, raidBars } from './fixtures.ts';

describe('MT5 liquidity bubble port', () => {
  it('creates sources after a break, then bubbles only on a raid that closes back inside', () => {
    const marks = calculateBubbles(raidBars, { pivotLength: 1 });
    expect(
      marks.map(({ index, direction, price, volume }) => ({
        index,
        direction,
        price,
        volume,
      })),
    ).toEqual([
      { index: 5, direction: 1, price: 9, volume: 200 },
      { index: 6, direction: 1, price: 9.5, volume: 500 },
    ]);
    expect(marks[0]?.normalized).toBe(0.2);
    expect(marks[1]?.normalized).toBe(0.5);
  });

  it('matches the mirrored bearish lifecycle and drops mitigated-source marks only when configured', () => {
    const mirror = raidBars.map((bar) => ({
      ...bar,
      open: -bar.open,
      high: -bar.low,
      low: -bar.high,
      close: -bar.close,
    }));
    expect(
      calculateBubbles(mirror, { pivotLength: 1 }).map((mark) => mark.direction),
    ).toEqual([-1, -1]);
    expect(calculateBubbles(raidBars, { pivotLength: 1, keepHistory: false })).toEqual(
      [],
    );
  });

  it('freezes each historical diameter against later volume and uses the MQL5 size buckets', () => {
    const before = calculateBubbles(raidBars, { pivotLength: 1 });
    const after = calculateBubbles([...raidBars, candle(8, 10, 13, 9, 11, 1000000)], {
      pivotLength: 1,
    });
    expect(after.slice(0, before.length)).toEqual(before);
    expect(
      [0, 0.2, 0.21, 0.41, 0.61, 0.81].map((value) => bubbleDiameter(value)),
    ).toEqual([8, 8, 12, 16, 22, 28]);
    expect(bubbleDiameter(1, 2)).toBe(56);
  });

  it('has causal prefix output and finite output for a zero-volume feed', () => {
    const final = calculateBubbles(raidBars, { pivotLength: 1 });
    for (let size = 1; size <= raidBars.length; size++) {
      expect(calculateBubbles(raidBars.slice(0, size), { pivotLength: 1 })).toEqual(
        final.filter((mark) => mark.index < size),
      );
    }
    expect(
      calculateBubbles(
        raidBars.map((bar) => ({ ...bar, volume: 0 })),
        { pivotLength: 1 },
      ).every((mark) => mark.normalized === 0),
    ).toBe(true);
  });

  it('uses the same latest bubble in the watch and explicitly distinguishes live from closed', () => {
    const bars = raidBars.slice(0, 6);
    const live = volumeWatchRow(bars, 60, bars[5]!.time + 30, { pivotLength: 1 });
    expect(live.bubble?.index).toBe(5);
    expect(live.age).toBe(0);
    expect(live.closed).toBe(false);
    expect(volumeWatchRow(bars, 60, bars[5]!.time + 60, { pivotLength: 1 }).closed).toBe(
      true,
    );
    expect(
      volumeWatchRow(bars, 60, bars[5]!.time + 30, {
        pivotLength: 1,
        confirmedOnly: true,
      }).bubble,
    ).toBeNull();
    expect(closedBars(raidBars, 60, bars[5]!.time)).toHaveLength(5);
  });

  it('validates and deduplicates watch timeframes without falling back silently', () => {
    expect(watchTimeframes('m1,M1, H2, D1').selected.map(([name]) => name)).toEqual([
      'M1',
      'H2',
      'D1',
    ]);
    expect(watchTimeframes('garbage').invalid).toBe(true);
    expect(watchTimeframes(undefined).selected).toHaveLength(11);
  });

  it('confirms pivots only after their right-hand window and seeds Wilder ATR', () => {
    expect(confirmedPivot(raidBars.slice(0, 2), 1, 1, 1)).toBeNull();
    expect(confirmedPivot(raidBars, 2, 1, 1)).toEqual({
      index: 1,
      price: 14,
      confirmedAt: 2,
    });
    const atr = atrSeries(raidBars, 3);
    expect(atr[2]).toBeCloseTo((2 + 4 + 5) / 3);
    expect(atr[3]).toBeCloseTo((atr[2]! * 2 + 4) / 3);
  });
});
