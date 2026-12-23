import { fetchMarket } from '../../market-data/marketRoutes.ts';
import { runFineHistory } from '../../terminal/lib/ict/historyQueue.ts';
import { aggregateIctBars, backendTimeframe } from '../../terminal/lib/ict/security.ts';
import { normalizeCandles } from '../../terminal/services/candleData.ts';
import type { Candle } from '../../../shared/types/market.ts';

/** Latest observed candles, including across market closures; never a replay source. */
export async function loadRecentStudyBars(
  symbol: string,
  seconds: number,
  count: number,
  signal?: AbortSignal,
): Promise<Candle[]> {
  // Use H1 for derived multi-hour buckets: broker H4 candles can straddle UTC buckets.
  const [nativeSeconds, timeframe] =
    seconds > 3600 && seconds < 86400 && seconds !== 14400
      ? ([3600, '1h'] as const)
      : backendTimeframe(seconds);
  const limit = Math.min(100000, Math.ceil(((count + 2) * seconds) / nativeSeconds));
  const params = new URLSearchParams({ timeframe, limit: String(limit), strict: 'true' });
  const request = () =>
    fetchMarket(`candles/${encodeURIComponent(symbol)}?${params}`, { signal });
  const response = await (nativeSeconds < 60
    ? runFineHistory(request, signal)
    : request());
  if (!response.ok) {
    throw new Error(`${symbol} ${timeframe} history unavailable (${response.status})`);
  }
  const raw = (await response.json()) as { candles: Candle[] };
  const bars = normalizeCandles(raw.candles);
  if (nativeSeconds === seconds) {
    return bars.slice(-count);
  }
  const aggregated = aggregateIctBars(bars, seconds);
  const first = aggregated[0];
  if (first && bars[0] && first.time < bars[0].time) {
    aggregated.shift();
  }

  return aggregated.slice(-count);
}
