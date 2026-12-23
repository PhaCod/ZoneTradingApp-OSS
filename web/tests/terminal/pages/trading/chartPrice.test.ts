import { describe, expect, it } from 'vitest';
import {
  includeCurrentPriceInScale,
  resolveChartPrice,
} from '../../../../src/features/terminal/pages/trading/chartPrice.ts';

const open = 1_700_000_000;
const quote = { bid: 100, ask: 110, timestamp: open * 1_000 + 1_000 };

describe('one current price for the label and line', () => {
  it("includes current quotes in autoscale even outside the line's closing-price range", () => {
    const range = {
      priceRange: { minValue: 99, maxValue: 101 },
      margins: { above: 4, below: 2 },
    };
    expect(includeCurrentPriceInScale(range, 105)).toEqual({
      ...range,
      priceRange: { minValue: 99, maxValue: 105 },
    });
    expect(includeCurrentPriceInScale(range, 95)).toEqual({
      ...range,
      priceRange: { minValue: 95, maxValue: 101 },
    });
    expect(includeCurrentPriceInScale(null, 105)).toBeNull();
  });
  it('uses the live Bid quote rather than the midpoint', () => {
    expect(resolveChartPrice(quote, 101, false, open)).toBe(100);
    expect(resolveChartPrice({ ...quote, timestamp: open + 1 }, 101, false, open)).toBe(
      100,
    );
    expect(
      resolveChartPrice({ ...quote, bid: 3997.08, ask: 3997.48 }, 3997, false, open),
    ).toBe(3997.08);
  });

  it('uses the replay candle close and ignores current live quotes', () => {
    expect(resolveChartPrice(quote, 99, true, open)).toBe(99);
  });

  it.each([
    undefined,
    { ...quote, bid: 0 },
    { ...quote, ask: NaN },
    { ...quote, timestamp: 0 },
    { ...quote, timestamp: open * 1_000 - 1 },
  ])(
    'falls back to close when the quote is absent, invalid or older than the candle',
    (tick) => {
      expect(resolveChartPrice(tick, 101, false, open)).toBe(101);
    },
  );

  it('does not draw a zero-price line before data arrives', () => {
    expect(resolveChartPrice(undefined, undefined, false)).toBeNull();
    expect(resolveChartPrice(undefined, 0, false)).toBeNull();
  });
});
