import { requestJson } from '../../shared/api/http.ts';
import type { GreeksRequest, GreeksResponse, OptionChainQuery, OptionChainSnapshot } from './types.ts';

export async function fetchOptionChain(query: OptionChainQuery): Promise<OptionChainSnapshot> {
  const params = new URLSearchParams();
  params.set('underlying', query.underlying);
  if (query.spot !== undefined && Number.isFinite(query.spot)) {
    params.set('spot', String(query.spot));
  }
  if (query.expiry) {
    params.set('expiry', query.expiry);
  }
  if (query.rate !== undefined && Number.isFinite(query.rate)) {
    params.set('rate', String(query.rate));
  }
  if (query.vol !== undefined && Number.isFinite(query.vol)) {
    params.set('vol', String(query.vol));
  }
  if (query.dividendYield !== undefined && Number.isFinite(query.dividendYield)) {
    params.set('dividendYield', String(query.dividendYield));
  }
  if (query.strikesCount !== undefined && Number.isFinite(query.strikesCount)) {
    params.set('strikesCount', String(query.strikesCount));
  }

  return requestJson<OptionChainSnapshot>(`/api/options/chain?${params.toString()}`);
}

export async function computeOptionsGreeks(payload: GreeksRequest): Promise<GreeksResponse> {
  return requestJson<GreeksResponse>('/api/options/greeks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}
