import { describe, expect, it } from 'vitest';
import type { Time } from 'lightweight-charts';

import { normalizeChartType } from '../../../src/features/terminal/pages/trading/chartTypes.ts';
import {
  heikinAshiBar,
  heikinAshiSeries,
} from '../../../src/features/terminal/pages/trading/priceVariants.ts';

const bar = (time: number, open: number, high: number, low: number, close: number) => ({
  time: time as Time,
  open,
  high,
  low,
  close,
});

describe('Heikin Ashi', () => {
  it('seeds the first candle from its own open and close', () => {
    expect(heikinAshiBar(bar(1, 10, 14, 8, 12), null)).toEqual(bar(1, 11, 14, 8, 11));
  });

  it('chains each open to the previous Heikin Ashi body and widens the range', () => {
    const [first, second] = heikinAshiSeries([
      bar(1, 10, 14, 8, 12),
      bar(2, 20, 22, 19, 21),
    ]);
    expect(first).toEqual(bar(1, 11, 14, 8, 11));
    // open = (11 + 11) / 2 sits below the real low, so low extends to it.
    expect(second).toEqual(bar(2, 11, 22, 11, 20.5));
  });

  it('keeps whitespace bars and continues the chain across them', () => {
    const series = heikinAshiSeries([
      bar(1, 10, 14, 8, 12),
      { time: 2 as Time },
      bar(3, 12, 13, 11, 12),
    ]);
    expect(series[1]).toEqual({ time: 2 });
    expect(series[2]).toMatchObject({ open: 11, close: 12 });
  });

  it('is a persisted chart type', () => {
    expect(normalizeChartType('heikin-ashi')).toBe('heikin-ashi');
    expect(normalizeChartType('renko')).toBe('candles');
  });
});
