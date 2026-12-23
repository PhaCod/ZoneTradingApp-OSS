import { fetchMarket } from '../../../market-data/marketRoutes.ts';
import { apiErrorMessage } from '../../../../shared/api/errorMessage.ts';
import { normalizeCandles } from '../candleData.ts';
import type { Candle } from '../schemas.ts';
import { TIMEFRAME_MS } from '../../../chart/timeframes.ts';
import type { Timeframe } from '../../../../shared/types/market.ts';

const added = new Set([
  '2m',
  '3m',
  '4m',
  '6m',
  '10m',
  '12m',
  '20m',
  '2h',
  '3h',
  '6h',
  '8h',
  '12h',
]);
type Range = { fromMs: number; toMs: number };

function aggregate(bars: Candle[], seconds: number): Candle[] {
  const result: Candle[] = [];
  for (const bar of bars) {
    const time = Math.floor(bar.time / seconds) * seconds;
    const previous = result.at(-1);
    if (previous?.time === time) {
      previous.high = Math.max(previous.high, bar.high);
      previous.low = Math.min(previous.low, bar.low);
      previous.close = bar.close;
      previous.volume += bar.volume;
    } else {
      result.push({ ...bar, time });
    }
  }

  return result;
}

/** Prefer broker-native bars. Older bridges may derive only the explicitly added TFs. */
export async function loadMt5Candles(
  symbol: string,
  timeframe: string,
  limit?: number,
  range?: Range,
  options?: { signal?: AbortSignal },
): Promise<Candle[]> {
  const params = new URLSearchParams({ timeframe });
  if (limit != null) {
    params.set('limit', String(limit));
  }
  if (range) {
    params.set('strict', 'true');
    params.set('from', String(Math.ceil(range.fromMs)));
    params.set('to', String(Math.ceil(range.toMs)));
  }
  const response = await fetchMarket(
    `candles/${encodeURIComponent(symbol)}?${params}`,
    options,
  );
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    if (
      response.status === 400 &&
      added.has(timeframe) &&
      (body?.detail?.code === 'unsupported_timeframe' ||
        /unsupported timeframe/i.test(String(body?.detail)))
    ) {
      const interval = TIMEFRAME_MS[timeframe as Timeframe];
      const base = timeframe.endsWith('m') ? '1m' : '1h';
      const ratio = interval / TIMEFRAME_MS[base];
      const aligned = range
        ? { fromMs: Math.floor(range.fromMs / interval) * interval, toMs: range.toMs }
        : undefined;
      const source = await loadMt5Candles(
        symbol,
        base,
        Math.min(100000, Math.ceil(((limit ?? 100) + 2) * ratio)),
        aligned,
        options,
      );
      const bars = normalizeCandles(aggregate(source, interval / 1000), range);

      return range || limit == null ? bars : bars.slice(-limit);
    }
    throw new Error(
      apiErrorMessage(body, `Market candles request failed (${response.status})`),
    );
  }
  const payload = (await response.json()) as { candles: Candle[] };

  return normalizeCandles(payload.candles, range);
}
