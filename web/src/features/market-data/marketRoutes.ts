import { sessionStore } from '../auth/session.ts';
import { isExchangeOrderFlowSymbol } from './source.ts';

/**
 * Source-neutral market routes with a compatibility fallback.
 *
 * New Core serves `/api/market/*` (and keeps `/api/mt5/*`). An older Core has
 * no market routes and answers FastAPI's generic `404 {"detail":"Not Found"}`;
 * in that case the request is repeated once against the legacy MT5 route and
 * the session remembers to use legacy routes. A 404 from an existing market
 * route (for example an unknown symbol) is returned unchanged.
 */
export const MARKET_API_PREFIX = '/api/market';
export const LEGACY_MARKET_API_PREFIX = '/api/mt5';

let legacyRoutes = false;

export function marketRequestInit(init?: RequestInit): RequestInit {
  const headers = new Headers(init?.headers);
  const token = sessionStore.getSnapshot()?.accessToken;
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  return { ...init, headers };
}

/** MT5-only history/depth endpoints share market authentication without probing. */
export function fetchLegacyMarket(resource: string, init?: RequestInit) {
  return fetch(`${LEGACY_MARKET_API_PREFIX}/${resource}`, marketRequestInit(init));
}

/**
 * Footprint, liquidity and depth: MT5 symbols use the MT5 routes; exchange
 * symbols (Binance) use Core's recorded `/api/market` order-flow routes.
 */
export function fetchOrderFlow(resource: string, symbol: string, init?: RequestInit) {
  return isExchangeOrderFlowSymbol(symbol)
    ? fetch(`${MARKET_API_PREFIX}/${resource}`, marketRequestInit(init))
    : fetchLegacyMarket(resource, init);
}

export function marketRouteUrl(resource: string): string {
  return `${legacyRoutes ? LEGACY_MARKET_API_PREFIX : MARKET_API_PREFIX}/${resource}`;
}

async function isMissingRoute(response: Response): Promise<boolean> {
  if (response.status !== 404 || typeof response.clone !== 'function') {
    return false;
  }
  try {
    const body: unknown = await response.clone().json();

    return (
      !!body &&
      typeof body === 'object' &&
      (body as { detail?: unknown }).detail === 'Not Found'
    );
  } catch {
    // A proxy/static 404 page without JSON is also a missing route.
    return true;
  }
}

/**
 * `legacy` is the equivalent `/api/mt5` resource (defaults to `resource`), or
 * `null` when the old Core has no equivalent; then a missing route yields null.
 */
export async function fetchMarketRoute(
  resource: string,
  init?: RequestInit,
  options: { legacy?: string | null } = {},
): Promise<Response | null> {
  const request = marketRequestInit(init);
  const legacy = options.legacy === undefined ? resource : options.legacy;
  if (legacyRoutes) {
    return legacy === null
      ? null
      : fetch(`${LEGACY_MARKET_API_PREFIX}/${legacy}`, request);
  }
  const response = await fetch(`${MARKET_API_PREFIX}/${resource}`, request);
  if (!(await isMissingRoute(response))) {
    return response;
  }
  legacyRoutes = true;

  return legacy === null ? null : fetch(`${LEGACY_MARKET_API_PREFIX}/${legacy}`, request);
}

/** Like fetchMarketRoute for resources that always have a legacy equivalent. */
export async function fetchMarket(
  resource: string,
  init?: RequestInit,
): Promise<Response> {
  return (await fetchMarketRoute(resource, init)) as Response;
}

export function resetMarketRoutesForTests() {
  legacyRoutes = false;
}
