import type { Candle } from './schemas.ts';

export type CandleRange = { fromMs: number; toMs: number };
export function normalizeCandles(candles: Candle[], range?: CandleRange): Candle[] {
  const byTime = new Map<number, Candle>();
  for (const bar of candles) {
    if (
      ![bar.time, bar.open, bar.high, bar.low, bar.close, bar.volume].every(
        Number.isFinite,
      ) ||
      bar.time <= 0 ||
      bar.high < Math.max(bar.open, bar.close, bar.low) ||
      bar.low > Math.min(bar.open, bar.close)
    ) {
      continue;
    }
    if (range && (bar.time * 1000 < range.fromMs || bar.time * 1000 >= range.toMs)) {
      continue;
    }
    byTime.set(bar.time, bar);
  }

  return [...byTime.values()].sort((a, b) => a.time - b.time);
}
