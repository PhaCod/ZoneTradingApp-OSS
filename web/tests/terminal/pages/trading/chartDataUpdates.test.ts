import { describe, expect, it } from 'vitest';
import { canUpdateChartTail } from '../../../../src/features/terminal/pages/trading/chartDataUpdates.ts';
const a = { time: 100, open: 10, high: 12, low: 9, close: 11 };
const b = { time: 200, open: 11, high: 13, low: 10, close: 12 };
describe('incremental chart updates', () => {
  it('updates and rewinds the active candle without resetting the native series', () => {
    expect(canUpdateChartTail([a, b], [a, { ...b, high: 14, close: 13 }])).toBe(true);
    expect(canUpdateChartTail([a, b], [a, { ...b, high: 12, close: 11 }])).toBe(true);
  });
  it('finalizes the previous candle and appends a new one', () => {
    expect(
      canUpdateChartTail([a, b], [a, { ...b, close: 11.5 }, { ...b, time: 300 }]),
    ).toBe(true);
  });
  it('requires a replacement for inserted history, earlier corrections or a different TF', () => {
    expect(canUpdateChartTail([a, b], [a, { ...a, time: 150 }, b])).toBe(false);
    expect(canUpdateChartTail([a, b], [{ ...a, high: 15 }, b])).toBe(false);
    expect(canUpdateChartTail([a, b], [a, { ...b, time: 300 }])).toBe(false);
    expect(canUpdateChartTail([a, b], [a])).toBe(false);
    expect(canUpdateChartTail([], [a])).toBe(false);
  });
});
