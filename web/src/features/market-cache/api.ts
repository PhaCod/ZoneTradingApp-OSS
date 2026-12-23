import { requestJson } from '../../shared/api/http.ts';

export interface MarketCacheEntry {
  source: string;
  symbol: string;
  timeframe: string;
  barCount?: number;
  bar_count?: number;
  oldestMs?: number | null;
  newestMs?: number | null;
  lastSyncedAt?: string | null;
  autoSyncEnabled?: boolean;
  auto_sync_enabled?: boolean;
  status?: string;
}

export interface MarketCacheIndexResponse {
  enabled: boolean;
  entries: MarketCacheEntry[];
  pendingBackfills: number;
}

export interface MarketCacheSyncRequest {
  symbolId: string;
  timeframe: string;
  autoSyncEnabled?: boolean;
  syncNow?: boolean;
  backfillFromMs?: number;
  backfillToMs?: number;
}

export async function getMarketCacheIndex(
  source?: string,
): Promise<MarketCacheIndexResponse> {
  const qs = source ? `?source=${encodeURIComponent(source)}` : '';

  return requestJson<MarketCacheIndexResponse>(`/api/market/cache/index${qs}`);
}

export async function syncMarketCache(
  body: MarketCacheSyncRequest,
): Promise<{ ok: boolean; updated?: unknown; synced?: unknown }> {
  return requestJson('/api/market/cache/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export async function deleteMarketCacheEntry(
  symbolId: string,
  timeframe?: string,
): Promise<{ deleted: boolean | number }> {
  const qs = timeframe ? `?timeframe=${encodeURIComponent(timeframe)}` : '';

  return requestJson(`/api/market/cache/${encodeURIComponent(symbolId)}${qs}`, {
    method: 'DELETE',
  });
}
