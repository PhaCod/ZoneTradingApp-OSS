import { accessTokenExpiring, refreshSession } from '../auth/api.ts';
import { sessionStore } from '../auth/session.ts';

/** The single source-neutral market tick stream. `/ws/mt5` stays a Core alias. */
export const MARKET_SOCKET_PATH = '/ws/market';
export const LEGACY_MARKET_SOCKET_PATH = '/ws/mt5';

let useLegacySocket = false;
let failedOpens = 0;

export function marketSocketUrl(
  location: Pick<Location, 'protocol' | 'host'> = window.location,
  ticket?: string | null,
) {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  // Issue #8: Never place raw JWT access_token in WebSocket URLs; use one-time 15s ticket (or HttpOnly cookie).
  const query = ticket ? `?${new URLSearchParams({ ticket })}` : '';

  return `${protocol}//${location.host}${useLegacySocket ? LEGACY_MARKET_SOCKET_PATH : MARKET_SOCKET_PATH}${query}`;
}

/**
 * Older Core has no `/ws/market`. After repeated closes without ever opening,
 * later reconnects use the legacy path; any successful open resets the count.
 */
export function reportMarketSocketOpen() {
  failedOpens = 0;
}

export function reportMarketSocketClosedBeforeOpen() {
  // Core rejects the handshake with an expired token; renew it before the next attempt.
  const token = sessionStore.getSnapshot()?.accessToken;
  if (token && accessTokenExpiring(token)) {
    void refreshSession().catch(() => {});

    return;
  }
  failedOpens += 1;
  if (failedOpens >= 2 && !useLegacySocket) {
    useLegacySocket = true;
    failedOpens = 0;
  }
}

export interface MarketTickMessage {
  symbol?: unknown;
  requestedSymbol?: unknown;
}

/** Ticks are addressed by the id the client subscribed with, when Core echoes it. */
export function marketTickKey(message: MarketTickMessage): string | null {
  if (typeof message.requestedSymbol === 'string' && message.requestedSymbol) {
    return message.requestedSymbol;
  }

  return typeof message.symbol === 'string' ? message.symbol : null;
}

export function resetMarketSocketForTests() {
  useLegacySocket = false;
  failedOpens = 0;
}
