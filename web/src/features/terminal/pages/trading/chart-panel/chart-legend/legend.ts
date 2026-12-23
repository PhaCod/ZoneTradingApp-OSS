import type { CandlestickData, Time } from 'lightweight-charts';

export type TickData = { bid: number; ask: number; timestamp: number };

// Shared OHLCV legend shape — derive the percent change once at the call site
// so the crosshair, candle, and tick paths all produce identical legend objects.
export interface OhlcvLegend {
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  change: number;
}

export function candleToLegend(c: CandlestickData<Time>, volume: number): OhlcvLegend {
  const change = c.open ? ((c.close - c.open) / c.open) * 100 : 0;

  return { o: c.open, h: c.high, l: c.low, c: c.close, v: volume, change };
}
