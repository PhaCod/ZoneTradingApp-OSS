import {
  isReplayTickVisible,
  minuteStart,
  type ReplayTick,
  type ReplayTickPosition,
} from '../../services/replay.ts';
import type { Candle } from '../../services/schemas.ts';

/** Reconstruct the active chart candle using only data already replayed. */
export function buildFineReplayCandles({
  candles,
  minuteCandles,
  ticks,
  cursor,
  position,
  symbol,
  intervalMs,
}: {
  candles: Candle[];
  minuteCandles: Candle[];
  ticks: ReplayTick[];
  cursor: number;
  position: ReplayTickPosition | null;
  symbol: string;
  intervalMs: number;
}): Candle[] {
  const visible = candles.filter((candle) => candle.time * 1_000 <= cursor);
  const active = visible[visible.length - 1];
  if (!active || active.time * 1_000 + intervalMs <= cursor) {
    return visible;
  }
  const start = active.time * 1_000;
  const completedMinutes = minuteCandles.filter(
    (candle) =>
      candle.time * 1_000 >= start && (candle.time + 60) * 1_000 <= minuteStart(cursor),
  );
  const visibleTicks = ticks.filter(
    (tick) => tick.timeMs >= start && isReplayTickVisible(tick, symbol, cursor, position),
  );
  const closed = visible.slice(0, -1);
  // No OHLC interpolation or final candle prices when real tick data is absent.
  const open = completedMinutes[0]?.open ?? visibleTicks[0]?.bid;
  if (open == null) {
    return closed;
  }
  let high = open;
  let low = open;
  let close = open;
  let volume = 0;
  for (const candle of completedMinutes) {
    high = Math.max(high, candle.high);
    low = Math.min(low, candle.low);
    close = candle.close;
    volume += candle.volume;
  }
  for (const tick of visibleTicks) {
    high = Math.max(high, tick.bid);
    low = Math.min(low, tick.bid);
    close = tick.bid;
    volume += 1;
  }

  return [...closed, { time: active.time, open, high, low, close, volume }];
}
