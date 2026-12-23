import type { Candle } from '../../../shared/types/market.ts';
import type { PineBars } from './types.ts';

export function pineBars(candles: readonly Candle[]): PineBars {
  return {
    t: candles.map((bar) => bar.time),
    o: candles.map((bar) => bar.open),
    h: candles.map((bar) => bar.high),
    l: candles.map((bar) => bar.low),
    c: candles.map((bar) => bar.close),
    v: candles.map((bar) => bar.volume),
  };
}
