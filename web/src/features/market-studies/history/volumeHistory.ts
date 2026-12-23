import { loadIctBars } from '../../terminal/pages/trading/useIctSecurity.ts';
import { loadRecentStudyBars } from './recentHistory.ts';

/** Shared keys let the watch and optional Bubble alerts reuse the same requests. */
export function volumeHistoryOptions(
  symbol: string,
  seconds: number,
  count: number,
  cursor: number,
  replay: boolean,
  enabled: boolean,
) {
  const end = Math.floor(cursor / 60) * 60 + 60;

  return {
    queryKey: ['volume-watch', symbol, seconds, count, replay ? end : 'live'],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      replay
        ? loadIctBars(
            symbol,
            seconds,
            Math.floor((end - (count + 2) * seconds) / seconds) * seconds,
            end,
            signal,
          )
        : loadRecentStudyBars(symbol, seconds, count, signal),
    enabled,
    staleTime: replay ? Infinity : 3000,
    refetchInterval: replay ? (false as const) : 3000,
    retry: 1,
    gcTime: 60000,
  };
}
