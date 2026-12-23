import type { Candle } from '../../../shared/types/market.ts';
import type { JsonObject } from '../../../shared/types/json.ts';
import { calculateBubbles, type VolumeBubble } from '../calculations/bubbles.ts';

/** Query data uses immutable references; quiet clock ticks must not rescan every timeframe. */
export function createLatestSignalReader(inputs: JsonObject, count: number) {
  const cache = new WeakMap<
    readonly Candle[],
    { end: number; latest: VolumeBubble | null }
  >();

  return (bars: readonly Candle[], cursor: number) => {
    const end = bars.findLastIndex((bar) => bar.time <= cursor);
    const previous = cache.get(bars);
    if (previous?.end === end) {
      return previous.latest;
    }
    const latest =
      calculateBubbles(bars.slice(Math.max(0, end - count + 1), end + 1), inputs).at(
        -1,
      ) ?? null;
    cache.set(bars, { end, latest });

    return latest;
  };
}
