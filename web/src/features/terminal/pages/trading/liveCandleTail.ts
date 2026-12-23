import type { QueryClient } from '@tanstack/react-query';
import { api } from '../../services/api.ts';
import type { Candle } from '../../services/schemas.ts';
import { TF_INTERVAL_MS, type Timeframe } from './constants.ts';

/** Share the small rollover read across charts showing the same symbol/TF.
 * Ticks are sampled, so they cannot determine the broker's final close or open. */
export function fetchLiveCandleTail(
  client: QueryClient,
  symbol: string,
  timeframe: Timeframe,
  bucket: number,
) {
  return client.fetchQuery({
    queryKey: ['live-candle-tail', symbol, timeframe, bucket],
    queryFn: async ({ signal }): Promise<Candle[]> => {
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) {
        abort();
      }
      const timeout = setTimeout(abort, 2_500);
      try {
        const interval = TF_INTERVAL_MS[timeframe];
        // Strict bounds are especially important for seconds charts: avoid
        // fetching an entire tick-history block for a two-candle correction.
        const range = {
          fromMs: bucket * 1000 - interval,
          toMs: bucket * 1000 + interval,
        };
        const bars = await api.getCandles(symbol, timeframe, 2, range, {
          signal: controller.signal,
        });
        if (!bars.some((bar) => bar.time === bucket)) {
          throw new Error('MT5 has not published the new candle yet.');
        }

        return bars;
      } finally {
        clearTimeout(timeout);
        signal.removeEventListener('abort', abort);
      }
    },
    staleTime: Infinity,
    gcTime: 30_000,
    retry: 1,
    retryDelay: 250,
  });
}

/** Locate an existing bar without scanning a potentially large history. */
export function candleIndexAt(bars: readonly { time: unknown }[], time: number): number {
  let low = 0;
  let high = bars.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((bars[middle]!.time as number) < time) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }

  return bars[low]?.time === time ? low : -1;
}

/** Loading older history must not repaint a stale cached tail over live bars.
 * A genuinely fresh broker response remains authoritative for its timestamps. */
export function mergeLiveHistory<T extends { time: unknown }>(
  history: T[],
  rendered: readonly T[],
  sameSource: boolean,
): T[] {
  if (!rendered.length) {
    return history;
  }
  const lastHistoryTime = (history.at(-1)?.time as number | undefined) ?? 0;
  const tail = sameSource
    ? rendered
    : rendered.filter((bar) => (bar.time as number) > lastHistoryTime);
  if (!tail.length) {
    return history;
  }
  const byTime = new Map(history.map((bar) => [bar.time as number, bar]));
  for (const bar of tail) {
    byTime.set(bar.time as number, bar);
  }

  return [...byTime.values()].sort((a, b) => (a.time as number) - (b.time as number));
}
