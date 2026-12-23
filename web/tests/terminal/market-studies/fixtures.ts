import type { Candle } from '../../../src/shared/types/market.ts';

export function candle(
  index: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 100,
): Candle {
  return { time: 1700000000 + index * 60, open, high, low, close, volume };
}

export const raidBars = [
  candle(0, 10, 11, 9, 10, 1000),
  candle(1, 11, 14, 10, 13),
  candle(2, 11, 12, 8, 9),
  candle(3, 10, 13, 9, 12),
  candle(4, 13, 16, 12, 15),
  candle(5, 12, 13, 9, 11, 200),
  candle(6, 12, 13, 9.5, 11, 500),
  candle(7, 10, 12, 8, 9),
];

export const structureBars = [10, 12, 9, 11, 14, 11, 13, 10, 7, 6, 8, 5].map(
  (close, index, values) =>
    candle(
      index,
      index === 8 ? 10 : close - 0.1,
      Math.max(close + 0.5, index === 8 ? 10.5 : close),
      close - 0.5,
      close,
      100 + (values.length - index),
    ),
);

export function trendBars(): Candle[] {
  return Array.from({ length: 38 }, (_, index) => {
    if (index === 30) {
      return candle(index, 11, 11.5, 7.5, 8, 1000);
    }
    if (index === 31) {
      return candle(index, 8.5, 10.1, 8, 8.5);
    }
    if (index > 31) {
      return candle(index, 8, 9, 7, 8);
    }

    return candle(index, 11, 12, [5, 15, 25].includes(index) ? 10 : 10.8, 11.2);
  });
}
