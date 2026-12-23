import type { Candle } from '../../services/schemas.ts';
import { TF_INTERVAL_MS, type Timeframe } from './constants.ts';

export type ReplayCandleSource = {
  symbol: string;
  timeframe: Timeframe;
  candles: Candle[];
};

export function stepReplayCursor(
  cursor: number,
  direction: -1 | 1,
  stepMs: number,
  start: number,
  end: number,
): number {
  return Math.max(start, Math.min(end, cursor + direction * stepMs));
}

export function synchronizeReplayCandles({
  candles,
  sourceCandles,
  sourceTimeframe,
  timeframe,
  cursor,
}: {
  candles: Candle[];
  sourceCandles: Candle[];
  sourceTimeframe: Timeframe;
  timeframe: Timeframe;
  cursor: number;
}): Candle[] {
  const interval = TF_INTERVAL_MS[timeframe] ?? 60_000;
  const sourceInterval = TF_INTERVAL_MS[sourceTimeframe] ?? 60_000;
  const targetCursor = Math.floor(cursor / interval) * interval;
  const visibleCandles = candles.filter((candle) => candle.time * 1_000 <= targetCursor);
  if (sourceInterval >= interval || visibleCandles.length === 0) {
    return visibleCandles;
  }

  const sourceCursor = Math.floor(cursor / sourceInterval) * sourceInterval;
  const currentCandle = visibleCandles[visibleCandles.length - 1]!;
  const currentCandleStart = currentCandle.time * 1_000;
  const lowerTimeframeCandles = sourceCandles.filter(
    (candle) =>
      candle.time * 1_000 >= currentCandleStart && candle.time * 1_000 <= sourceCursor,
  );
  if (lowerTimeframeCandles.length === 0) {
    return visibleCandles;
  }

  const open = currentCandle.open;
  const synchronizedCandle: Candle = {
    ...currentCandle,
    high: Math.max(open, ...lowerTimeframeCandles.map((candle) => candle.high)),
    low: Math.min(open, ...lowerTimeframeCandles.map((candle) => candle.low)),
    close: lowerTimeframeCandles[lowerTimeframeCandles.length - 1]!.close,
    volume: lowerTimeframeCandles.reduce((volume, candle) => volume + candle.volume, 0),
  };

  return [...visibleCandles.slice(0, -1), synchronizedCandle];
}
