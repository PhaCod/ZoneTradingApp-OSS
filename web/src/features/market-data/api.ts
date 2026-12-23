import { ApiError } from '../../shared/api/http.ts';
import type { Candle, Timeframe } from '../../shared/types/market.ts';
import { fetchMarket } from './marketRoutes.ts';
import { normalizeCandles } from './normalizeCandles.ts';
import {
  MT5_SOURCE,
  rememberMarketSources,
  type MarketSourceId,
  type VolumeKind,
} from './source.ts';

export interface MarketSymbol {
  /** Formatted id: bare for MT5, `<source>:<code>` otherwise. */
  id: string;
  name: string;
  displayName?: string;
  category?: string;
  tickSize?: number;
  /** Older Core omits the source; such symbols are MT5. */
  source: MarketSourceId;
  server?: string;
  sourceLabel?: string;
  brokerKey?: string;
  logoUrl?: string;
  code?: string;
  digits?: number;
  volumeKind?: VolumeKind;
  tradable?: boolean;
  sessionTimezone?: string;
  /** Exchange instrument: `spot` or `perpetual` (Binance); MT5 omits it. */
  market?: string;
  /** Source-provided sector tags, e.g. `perpetual`, `TradFi`, `Meme`. */
  tags?: string[];
}

async function marketJson<T>(resource: string, signal: AbortSignal): Promise<T> {
  const response = await fetchMarket(resource, {
    signal,
    headers: { 'Content-Type': 'application/json' },
  });
  const value: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const detail =
      value && typeof value === 'object' && 'detail' in value ? value.detail : null;
    const structured =
      detail && typeof detail === 'object' ? (detail as Record<string, unknown>) : null;
    throw new ApiError(
      response.status,
      typeof detail === 'string'
        ? detail
        : typeof structured?.message === 'string'
          ? structured.message
          : `Request failed (${response.status})`,
      { code: typeof structured?.code === 'string' ? structured.code : undefined },
    );
  }

  return value as T;
}

export function normalizeMarketSymbol(item: Record<string, unknown>): MarketSymbol {
  const name = String(item.name);

  return {
    ...(item as Partial<MarketSymbol>),
    id: typeof item.id === 'string' && item.id ? item.id : name,
    name,
    source: typeof item.source === 'string' && item.source ? item.source : MT5_SOURCE,
  };
}

export async function getSymbols(signal: AbortSignal): Promise<MarketSymbol[]> {
  const value = await marketJson<unknown>('symbols', signal);
  if (!Array.isArray(value)) {
    throw new Error('Invalid symbol response');
  }

  const symbols = value
    .filter(
      (item): item is Record<string, unknown> =>
        !!item &&
        typeof item === 'object' &&
        typeof (item as { name?: unknown }).name === 'string',
    )
    .map(normalizeMarketSymbol);
  rememberMarketSources(symbols.map((item) => item.source));

  return symbols;
}

export async function getCandles(
  symbol: string,
  timeframe: Timeframe,
  signal: AbortSignal,
  range?: { from: number; to: number },
): Promise<Candle[]> {
  const params = new URLSearchParams({ timeframe, limit: '1500', strict: 'true' });
  if (range) {
    params.set('from', String(range.from));
    params.set('to', String(range.to));
  }
  const value = await marketJson<{ candles?: Candle[] }>(
    `candles/${encodeURIComponent(symbol)}?${params}`,
    signal,
  );
  if (!Array.isArray(value.candles)) {
    throw new Error('Invalid candle response');
  }

  return normalizeCandles(
    value.candles,
    range ? { fromMs: range.from, toMs: range.to } : undefined,
  );
}
