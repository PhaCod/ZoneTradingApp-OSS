import type { Candle } from '../../../../shared/types/market.ts';
import type { Direction, Pivot } from '../series.ts';

/** The retracement that actually produced a break, not its last internal pivot. */
export function legOrigin(
  bars: readonly Candle[],
  anchor: Pivot,
  breakIndex: number,
  direction: Direction,
  fallback: Pivot,
): Pivot {
  let origin: Pivot | null = null;
  // The break candle's intrabar high/low order is unknown; exclude that candle.
  for (let index = anchor.index + 1; index < breakIndex; index++) {
    const price = direction === 1 ? bars[index]!.low : bars[index]!.high;
    if (!origin || (price - origin.price) * direction <= 0) {
      origin = { index, price, confirmedAt: breakIndex };
    }
  }

  return origin ?? fallback;
}

export interface Extreme {
  index: number;
  price: number;
}

/** A continuation may break the external extreme, never a lower internal high. */
export function advanceExtreme(
  extreme: Extreme,
  bar: Candle,
  index: number,
  direction: Direction,
): Extreme {
  const price = direction === 1 ? bar.high : bar.low;

  return (price - extreme.price) * direction >= 0 ? { index, price } : extreme;
}
