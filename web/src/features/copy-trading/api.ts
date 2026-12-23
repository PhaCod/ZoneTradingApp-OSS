import { requestJson } from '../../shared/api/http.ts';
import { accountRequest } from '../auth/api.ts';
import { sessionStore } from '../auth/session.ts';
import type {
  AuthAccess,
  DirectOrderInput,
  DirectOrderRecord,
  MappingResponse,
  MappingRules,
  MappingSuggestion,
  ResolveResponse,
  TradingSummary,
  TradeRoutesDocument,
} from './types.ts';

/**
 * Owner-scoped client for `/api/trading` account routes. Every call is a single
 * request: nothing here retries, so a trade-like POST is sent at most once.
 */
const enc = encodeURIComponent;
const json = (body: unknown) => JSON.stringify(body);

function trading<T>(path: string, options: RequestInit = {}) {
  return accountRequest<T>(`/trading${path}`, options);
}

export function getAuthAccess(signal?: AbortSignal) {
  return sessionStore.getSnapshot()
    ? accountRequest<AuthAccess>('/auth/access', { signal })
    : requestJson<AuthAccess>('/auth/access', { signal });
}

export const getTradingSummary = (signal?: AbortSignal) =>
  trading<TradingSummary>('/summary', { signal });

export const placeDirectOrder = (input: DirectOrderInput) =>
  trading<DirectOrderRecord>('/copy/orders', {
    method: 'POST',
    body: json(input),
  });

export const getDirectOrder = (requestId: string, signal?: AbortSignal) =>
  trading<DirectOrderRecord>(`/copy/orders/${enc(requestId)}`, { signal });

export const getMapping = (instanceId: string, signal?: AbortSignal) =>
  trading<MappingResponse>(`/copy/mapping/${enc(instanceId)}`, { signal });

export const putMapping = (instanceId: string, rules: MappingRules) =>
  trading<MappingResponse>(`/copy/mapping/${enc(instanceId)}`, {
    method: 'PUT',
    body: json(rules),
  });

export const suggestMapping = (instanceId: string, symbols: string[]) =>
  trading<{ instanceId: string; suggestions: MappingSuggestion[] }>(
    `/copy/mapping/${enc(instanceId)}/suggest`,
    { method: 'POST', body: json({ symbols }) },
  );

export const confirmMapping = (
  instanceId: string,
  dataSymbol: string,
  tradeSymbol: string,
) =>
  trading<MappingResponse>(`/copy/mapping/${enc(instanceId)}/confirm`, {
    method: 'POST',
    body: json({ dataSymbol, tradeSymbol }),
  });

export const resolveMapping = (
  instanceId: string,
  symbol: string,
  signal?: AbortSignal,
  tradeSymbol?: string,
) => {
  const params = new URLSearchParams({ symbol });
  if (tradeSymbol) {
    params.set('tradeSymbol', tradeSymbol);
  }

  return trading<ResolveResponse>(`/copy/mapping/${enc(instanceId)}/resolve?${params}`, {
    signal,
  });
};

export const getTradeRoutes = (signal?: AbortSignal) =>
  trading<TradeRoutesDocument>('/copy/routes', { signal });

export const putTradeRoutes = (document: TradeRoutesDocument) =>
  trading<TradeRoutesDocument>('/copy/routes', {
    method: 'PUT',
    body: json(document),
  });
