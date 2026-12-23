import { useQueries, useQuery } from '@tanstack/react-query';
import { useMemo, useRef } from 'react';
import { fetchMarket } from '../../../market-data/marketRoutes.ts';
import { isTouchDevice } from '../../lib/device.ts';
import { lowerBound, type IctBar } from '../../lib/ict/engine.ts';
import { runFineHistory } from '../../lib/ict/historyQueue.ts';
import {
  aggregateIctBars,
  backendTimeframe,
  completedIctBars,
  resolveIctSymbol,
  volumeTimeframe,
} from '../../lib/ict/security.ts';
import { type IctInputs } from '../../lib/ict/settings.ts';
import type { IctVolumeRange } from '../../lib/ict/volumeRanges.ts';
import { normalizeCandles } from '../../services/candleData.ts';

export type SmtDataStatus = {
  state:
    'disabled' | 'loading' | 'unresolved' | 'same-symbol' | 'error' | 'stale' | 'ready';
  message: string;
};

const EMPTY: IctBar[] = [];
export const ICT_MTF = [
  { tf: 'M1', seconds: 60 },
  { tf: 'M5', seconds: 300 },
  { tf: 'M15', seconds: 900 },
  { tf: 'M30', seconds: 1800 },
  { tf: 'H1', seconds: 3600 },
  { tf: 'H4', seconds: 14400 },
];
export async function loadIctBars(
  symbol: string,
  seconds: number,
  from: number,
  to: number,
  signal?: AbortSignal,
): Promise<IctBar[]> {
  const [nativeSeconds, timeframe] = backendTimeframe(seconds);
  const limit = Math.min(100000, Math.max(1, Math.ceil((to - from) / nativeSeconds) + 1));
  const params = new URLSearchParams({
    timeframe,
    limit: String(limit),
    strict: 'true',
    from: String(Math.floor(from * 1000)),
    to: String(Math.floor(to * 1000)),
  });
  const fetchBars = () =>
    fetchMarket(`candles/${encodeURIComponent(symbol)}?${params}`, { signal });
  const response = await (nativeSeconds < 60
    ? runFineHistory(fetchBars, signal)
    : fetchBars());
  if (!response.ok) {
    throw new Error(
      `ICT ${symbol} ${timeframe} history unavailable (${response.status})`,
    );
  }
  const raw = (await response.json()) as { candles: IctBar[] };
  const bars = normalizeCandles(raw.candles, { fromMs: from * 1000, toMs: to * 1000 });

  return nativeSeconds === seconds ? bars : aggregateIctBars(bars, seconds);
}
export function closedVolumeOptions(
  symbol: string,
  seconds: number,
  range: IctVolumeRange | null,
  enabled: boolean,
) {
  return {
    queryKey: [
      'indicator-closed-volume',
      symbol,
      seconds,
      range?.from ?? 0,
      range?.to ?? 0,
    ],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      loadIctBars(symbol, seconds, range!.from, range!.to, signal),
    enabled: enabled && range != null,
    staleTime: Infinity,
    gcTime: isTouchDevice() ? 30_000 : 3_600_000,
    retry: 1,
    refetchInterval: false as const,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: false,
  };
}
export function useIctSecurity({
  enabled,
  symbol,
  available,
  inputs,
  seconds,
  from,
  cursor,
  replay,
  latestTime,
  volumeRanges = [],
}: {
  enabled: boolean;
  symbol: string;
  available: string[];
  inputs: IctInputs;
  seconds: number;
  from: number;
  cursor: number;
  replay: boolean;
  latestTime?: number;
  volumeRanges?: IctVolumeRange[];
}) {
  const day = Math.floor(cursor / 86400) * 86400;
  const end = Math.min(day + 86400, Date.now() / 1000);
  const opensEnabled = seconds >= 60 && seconds < 86400;
  const historyDays = Math.max(
    3,
    opensEnabled && inputs.showNWOG ? Number(inputs.nwogHistoryDays) + 3 : 0,
    opensEnabled && inputs.showMidnightOpen ? Number(inputs.midnightHistoryDays) + 2 : 0,
    inputs.showPMH_L ? 65 : inputs.showPWH_L ? 16 : inputs.showPDH_L ? 6 : 0,
  );
  const start = Math.min(
    day - 3 * 86400,
    Math.max(day - 65 * 86400, Math.min(from, day - historyDays * 86400)),
  );
  const vpSeconds = volumeTimeframe(inputs, seconds);
  const minutesNeeded =
    (opensEnabled && (Boolean(inputs.showMidnightOpen) || Boolean(inputs.showNWOG))) ||
    Boolean(inputs.showPDH_L) ||
    Boolean(inputs.showPWH_L) ||
    Boolean(inputs.showPMH_L);
  const options = (
    tf: number,
    start: number,
    finish: number,
    active: boolean,
    name = symbol,
  ) => ({
    queryKey: ['ict-security', name, tf, start, Math.ceil(finish / 86400)],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      loadIctBars(name, tf, start, Math.min(finish, Date.now() / 1000), signal),
    enabled: enabled && active && cursor > 0 && from > 0,
    staleTime: replay ? 300_000 : 20_000,
    gcTime: isTouchDevice() ? 30_000 : 600_000,
    retry: 1,
    refetchInterval: replay || finish <= day ? (false as const) : 30_000,
  });
  const recent = useQuery(options(60, day - 3 * 86400, end, minutesNeeded));
  // Near history renders first; older M1 history fills in without blocking chart interaction.
  const older = useQuery(
    options(
      60,
      start,
      day - 3 * 86400,
      minutesNeeded && recent.isSuccess && start < day - 3 * 86400,
    ),
  );
  const vpQueries = useQueries({
    queries: volumeRanges.map((range) =>
      closedVolumeOptions(
        symbol,
        vpSeconds,
        range,
        enabled &&
          Boolean(inputs.enableFvgVp) &&
          vpSeconds < seconds &&
          range.to <= cursor,
      ),
    ),
  });
  const resolved = resolveIctSymbol(String(inputs.smtTicker), available);
  const smtEnabled = enabled && Boolean(inputs.showSmt);
  const sameSymbol = resolved?.toUpperCase() === symbol.toUpperCase();
  const correlationActive = smtEnabled && !!resolved && !sameSymbol;
  // Seconds charts need their chart window, not an entire extra day of ticks.
  const correlatedOptions = options(
    seconds,
    Math.max(1, from - seconds * 64),
    end,
    correlationActive,
    resolved ?? symbol,
  );
  const correlated = useQuery({
    ...correlatedOptions,
    queryKey: ['ict-smt', ...correlatedOptions.queryKey.slice(1)],
    queryFn: async (args: { signal: AbortSignal }) => {
      const fetchedAt = Date.now() / 1000;
      const bars = completedIctBars(
        await correlatedOptions.queryFn(args),
        seconds,
        fetchedAt,
      );
      if (!bars.length) {
        throw new Error(
          `No ${resolved} candles in this chart's time range. Check the comparison symbol or retry after broker history loads.`,
        );
      }

      return bars;
    },
    retry: 2,
    retryDelay: (attempt) => Math.min(500 * 2 ** attempt, 2000),
    refetchOnWindowFocus: false,
    refetchOnReconnect: !replay,
    refetchInterval: replay ? false : Math.min(30000, Math.max(1000, seconds * 1000)),
  });
  const lastClosedComparison =
    correlated.data?.[
      lowerBound(correlated.data ?? EMPTY, cursor - seconds + 0.0001) - 1
    ];
  const smt: SmtDataStatus = !smtEnabled
    ? { state: 'disabled', message: '' }
    : !available.length
      ? { state: 'loading', message: 'SMT: loading broker symbols…' }
      : !resolved
        ? {
            state: 'unresolved',
            message: `SMT: ${inputs.smtTicker} is not available. Choose a broker symbol in ICT settings.`,
          }
        : sameSymbol
          ? {
              state: 'same-symbol',
              message: 'SMT: choose a comparison symbol different from the chart symbol.',
            }
          : correlated.isError
            ? {
                state: 'error',
                message:
                  correlated.error instanceof Error
                    ? `SMT: ${correlated.error.message}`
                    : `SMT: could not load ${resolved} history.`,
              }
            : !correlated.data?.length
              ? { state: 'loading', message: `SMT: loading ${resolved} history…` }
              : latestTime != null &&
                  (!lastClosedComparison ||
                    lastClosedComparison.time <
                      Math.min(latestTime, cursor - seconds) - seconds)
                ? {
                    state: 'stale',
                    message: `SMT: ${resolved} history has not reached this chart's latest candles. Retry or choose another comparison symbol.`,
                  }
                : { state: 'ready', message: '' };
  const mtf = useQueries({
    queries: ICT_MTF.map(({ seconds: tf }) =>
      options(tf, day - tf * 300, end, Boolean(inputs.show_mtf_table)),
    ),
  });
  const minuteBars = useMemo(
    () => [...(older.data ?? EMPTY), ...(recent.data ?? EMPTY)],
    [older.data, recent.data],
  );
  const vpScope = `${symbol}:${vpSeconds}`;
  const vpCache = useRef({ scope: vpScope, bars: new Map<number, IctBar>() });
  const vpSignature =
    volumeRanges.map((r) => `${r.from}:${r.to}`).join(',') +
    vpQueries.map((q) => q.dataUpdatedAt).join(',');
  const vpBars = useMemo(() => {
    if (vpCache.current.scope !== vpScope) {
      vpCache.current = { scope: vpScope, bars: new Map() };
    }
    // Retain already loaded rows when a zone moves out of view. Otherwise its
    // estimate can change on every pan and cause a fetch/rebuild feedback loop.
    const cache = vpCache.current.bars;
    for (const query of vpQueries) {
      for (const bar of query.data ?? EMPTY) {
        cache.set(bar.time, bar);
      }
    }
    const cacheLimit = isTouchDevice() ? 10_000 : 50_000;
    while (cache.size > cacheLimit) {
      cache.delete(cache.keys().next().value!);
    }

    return [...cache.values()].sort((a, b) => a.time - b.time);
  }, [vpSignature, vpScope]);

  return {
    minuteBars,
    vpSeconds,
    vpBars,
    correlated: correlationActive ? (correlated.data ?? EMPTY) : EMPTY,
    smt,
    retrySmt: () => correlated.refetch(),
    mtf: mtf.map((q) => q.data ?? EMPTY),
    resolvedSymbol: resolved,
    loading:
      recent.isFetching ||
      older.isFetching ||
      vpQueries.some((q) => q.isFetching) ||
      correlated.isFetching ||
      mtf.some((q) => q.isFetching),
    error:
      recent.error ??
      older.error ??
      vpQueries.find((q) => q.error)?.error ??
      correlated.error ??
      mtf.find((q) => q.error)?.error,
  };
}
