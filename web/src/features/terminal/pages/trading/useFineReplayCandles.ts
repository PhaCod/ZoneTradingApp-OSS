import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import { isTouchDevice } from '../../lib/device.ts';
import { api } from '../../services/api.ts';
import type { ReplayTick } from '../../services/replay.ts';
import {
  minuteStart,
  prioritizeReplayTicks,
  REPLAY_TICK_WINDOW_MS,
  replayTickQuery,
  tickWindowStart,
  warmReplayTicks,
} from '../../services/replayTicks.ts';
import { useReplayTradingStore } from '../../services/replayTradingStore.ts';
import type { Candle } from '../../services/schemas.ts';
import { useTradingStore } from '../../services/store/store.tsx';
import { TF_INTERVAL_MS, type Timeframe } from './constants.ts';
import { buildFineReplayCandles } from './fineReplayCandles.ts';

const EMPTY: Candle[] = [];

export function useFineReplayCandles(
  candles: Candle[],
  symbol: string,
  timeframe: Timeframe,
  cursor: number | null,
  enabled: boolean,
) {
  const client = useQueryClient();
  const position = useTradingStore((state) => state.replayTickPosition);
  const knownQuote = useReplayTradingStore(
    (s) => s.sessions.find((session) => session.id === s.activeId)?.book.quotes[symbol],
  );
  const active = enabled && cursor != null;
  const intervalMs = TF_INTERVAL_MS[timeframe] ?? 60_000;
  const currentMinute = minuteStart(cursor ?? 0);
  const currentWindow = tickWindowStart(cursor ?? 0);
  const currentWindowIndex = Math.floor(
    (currentWindow - currentMinute) / REPLAY_TICK_WINDOW_MS,
  );
  const bucket = useMemo(() => {
    if (cursor == null) {
      return 0;
    }
    for (let index = candles.length - 1; index >= 0; index--) {
      const start = candles[index]!.time * 1_000;
      if (start <= cursor) {
        return start;
      }
    }

    return Math.floor(cursor / intervalMs) * intervalMs;
  }, [candles, cursor, intervalMs]);
  const firstWindowIndex = Math.floor(
    Math.max(0, bucket - currentMinute) / REPLAY_TICK_WINDOW_MS,
  );
  const ticks = useQueries({
    queries: Array.from({ length: 60_000 / REPLAY_TICK_WINDOW_MS }, (_, index) => ({
      ...replayTickQuery(symbol, currentMinute + index * REPLAY_TICK_WINDOW_MS),
      // Other observers receive progressive backfill without starting parallel
      // downloads in front of the one small window the user needs now.
      enabled: active && index === currentWindowIndex,
      refetchInterval: (query: { state: { data?: ReplayTick[] } }) =>
        query.state.data?.length === 0 ? 2_000 : false,
    })),
    combine: (windows) => ({
      data: windows.flatMap((window) => window.data ?? []),
      ready: windows[currentWindowIndex]!.isSuccess,
      loading: windows
        .slice(firstWindowIndex, currentWindowIndex + 1)
        .some((window) => !window.isSuccess),
      error: windows
        .slice(firstWindowIndex, currentWindowIndex + 1)
        .find((window) => window.error)?.error,
      empty: windows
        .slice(firstWindowIndex, currentWindowIndex + 1)
        .every((window) => window.isSuccess && window.data.length === 0),
    }),
  });
  useEffect(() => {
    if (active) {
      prioritizeReplayTicks(client, symbol, currentWindow);
    }
  }, [active, client, symbol, currentWindow]);
  useEffect(() => {
    if (!active || !ticks.ready) {
      return;
    }
    let stop: (() => void) | undefined;
    const timer = setTimeout(() => {
      stop = warmReplayTicks(client, symbol, currentWindow);
    }, 150);

    return () => {
      clearTimeout(timer);
      stop?.();
    };
  }, [active, client, currentWindow, symbol, ticks.ready]);
  // Fetch a small forward block once instead of downloading a growing M1
  // range on every minute. Rendering still excludes all future M1 candles.
  const minutesEnd = Math.min(
    bucket + intervalMs,
    bucket + Math.ceil((currentMinute - bucket + 1) / 900_000) * 900_000,
  );
  const minutesQuery = useQuery({
    queryKey: [
      'replay-closed-minutes',
      symbol,
      bucket,
      minutesEnd,
      minutesEnd <= Date.now() ? 0 : currentMinute,
    ],
    queryFn: async () => {
      const result: Candle[] = [];
      for (let fromMs = bucket; fromMs < minutesEnd; fromMs += 2_000 * 60_000) {
        const toMs = Math.min(minutesEnd, fromMs + 2_000 * 60_000);
        const bars = await api.getCandles(symbol, '1m', 2_000, { fromMs, toMs });
        result.push(
          ...bars.filter((bar) => bar.time * 1_000 >= fromMs && bar.time * 1_000 < toMs),
        );
      }

      return result;
    },
    enabled: active && ticks.ready && bucket < currentMinute && intervalMs > 60_000,
    staleTime: Infinity,
    gcTime: isTouchDevice() ? 30_000 : 5 * 60_000,
    retry: 1,
  });
  const reconstructed = useMemo(
    () =>
      active
        ? buildFineReplayCandles({
            candles,
            minuteCandles: minutesQuery.data ?? EMPTY,
            ticks: ticks.data,
            cursor: cursor!,
            position,
            symbol,
            intervalMs,
          })
        : candles,
    [
      active,
      candles,
      minutesQuery.data,
      ticks.data,
      cursor,
      position,
      symbol,
      intervalMs,
    ],
  );

  return {
    candles: reconstructed,
    historyCutoff: active ? bucket - 1 : undefined,
    loading: active && (ticks.loading || minutesQuery.isFetching),
    error: active ? (ticks.error ?? minutesQuery.error)?.message : undefined,
    noTicks: active && ticks.empty && !(knownQuote && knownQuote.timeMs <= (cursor ?? 0)),
  };
}
