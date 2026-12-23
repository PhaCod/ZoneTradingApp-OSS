import { useQuery } from '@tanstack/react-query';
import { useLiveTradingStore } from '../../../services/liveTrading.ts';
import type { ClosedPosition } from '../../../services/schemas.ts';
import { tradingHeaders } from '../../../services/tradingSession.ts';

/** Closed deals of the active live account; shared by the history table and chart. */
export function useLiveHistory(enabled: boolean) {
  const account = useLiveTradingStore((s) => s.account);
  const historyVersion = useLiveTradingStore((s) => s.historyVersion);

  return useQuery<ClosedPosition[]>({
    queryKey: [
      'mt5-live-history',
      account?.login,
      account?.server,
      account?.instanceId,
      historyVersion,
    ],
    enabled: enabled && !!account,
    queryFn: async ({ signal }) => {
      const path = account?.instanceId
        ? `/api/trading/instances/${encodeURIComponent(account.instanceId)}/history`
        : '/api/trading/history';
      const response = await fetch(path, {
        signal,
        headers: tradingHeaders(),
      });
      if (!response.ok) {
        throw new Error('Trade history unavailable.');
      }

      return response.json();
    },
    staleTime: 15000,
    gcTime: 30000,
    refetchInterval: enabled ? 30000 : false,
    retry: false,
  });
}

const fold = (value: string) => value.trim().toLowerCase();

/**
 * Whether a broker trade symbol ("XAUUSD.prop", "EURUSDm") belongs to a chart
 * symbol ("XAUUSD", "mt5-abc:XAUUSD"): same name, or the name plus a
 * separator-led or one/two-letter broker suffix.
 */
export function sameInstrument(chartSymbol: string, tradeSymbol: string): boolean {
  const chart = fold(chartSymbol.slice(chartSymbol.lastIndexOf(':') + 1));
  const trade = fold(tradeSymbol);
  if (!chart || !trade.startsWith(chart)) {
    return false;
  }
  const rest = trade.slice(chart.length);

  return !rest || /^[._\-#!+~]/.test(rest) || /^[a-z]{1,2}$/.test(rest);
}
