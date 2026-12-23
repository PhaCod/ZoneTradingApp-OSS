import type { Candle } from '../../../shared/types/market.ts';
import type { JsonObject } from '../../../shared/types/json.ts';

export type Direction = 1 | -1;
export interface Pivot {
  index: number;
  price: number;
  confirmedAt: number;
}

export function numberInput(
  inputs: JsonObject,
  key: string,
  fallback: number,
  min: number,
  max: number,
) {
  const value = inputs[key];

  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

/** Strict, symmetric pivots. The caller only visits a pivot at its confirmation bar. */
export function confirmedPivot(
  bars: readonly Candle[],
  at: number,
  length: number,
  side: Direction,
  ties: 'strict' | 'latest' = 'strict',
): Pivot | null {
  const center = at - length;
  if (center < length || at >= bars.length) {
    return null;
  }
  const price = side === 1 ? bars[center]!.high : bars[center]!.low;
  for (let offset = 1; offset <= length; offset++) {
    const left = bars[center - offset]!;
    const right = bars[center + offset]!;
    if (
      side === 1
        ? (ties === 'latest' ? price < left.high : price <= left.high) ||
          price <= right.high
        : (ties === 'latest' ? price > left.low : price >= left.low) || price >= right.low
    ) {
      return null;
    }
  }

  return { index: center, price, confirmedAt: at };
}

/** Pine ta.atr: Wilder RMA seeded by the first full true-range window. */
export function atrSeries(bars: readonly Candle[], length = 14): number[] {
  const result: number[] = [];
  let sum = 0;
  let previous = 0;
  for (let index = 0; index < bars.length; index++) {
    const bar = bars[index]!;
    const close = bars[index - 1]?.close ?? bar.close;
    const range = Math.max(
      bar.high - bar.low,
      Math.abs(bar.high - close),
      Math.abs(bar.low - close),
    );
    sum += range;
    previous =
      index < length ? sum / (index + 1) : (previous * (length - 1) + range) / length;
    result.push(previous);
  }

  return result;
}

/** A partial final candle is never silently treated as a confirmed signal. */
export function closedBars(
  bars: readonly Candle[],
  seconds: number,
  cursor: number,
): Candle[] {
  return bars.filter((bar) => bar.time + seconds <= cursor);
}
