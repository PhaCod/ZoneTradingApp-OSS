import { sessionStore } from '../../auth/session.ts';
import { resolveMapping } from '../../copy-trading/api.ts';
import { getCurrentTradeRoutes } from '../../copy-trading/hooks/useTradeRoutes.ts';
import { resolveTradeSymbol } from '../../copy-trading/model/tradeRoutes.ts';
import type { ResolveResponse } from '../../copy-trading/types.ts';

// Share concurrent chart/ticket reads only; mappings are never kept across edits
// or reused for a later submission. Owner and broker identity are part of the key.
const pending = new Map<string, Promise<ResolveResponse>>();

export function loadTradeSymbolMapping(
  account: { instanceId: string; login: number; server: string },
  symbol: string,
): Promise<ResolveResponse> {
  const owner = sessionStore.getSnapshot()?.user.id ?? '';
  const key = JSON.stringify([
    owner,
    account.instanceId,
    account.login,
    account.server,
    symbol,
  ]);
  const existing = pending.get(key);
  if (existing) {
    return existing;
  }
  const request = getCurrentTradeRoutes()
    .then((document) => {
      const tradeSymbol = resolveTradeSymbol(document.routes, account.instanceId, symbol);
      if (!tradeSymbol) {
        throw new Error('No chart-to-account symbol route is configured.');
      }

      return resolveMapping(account.instanceId, symbol, undefined, tradeSymbol);
    })
    .then((value) => {
      if (
        value.instanceId !== account.instanceId ||
        value.symbol !== symbol ||
        value.exists !== true ||
        typeof value.tradeSymbol !== 'string' ||
        !value.tradeSymbol.trim()
      ) {
        throw new Error('Invalid trading symbol mapping.');
      }

      return value;
    })
    .finally(() => pending.delete(key));
  pending.set(key, request);

  return request;
}
