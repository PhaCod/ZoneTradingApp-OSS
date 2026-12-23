import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../services/api.ts';
import type { Candle } from '../../services/schemas.ts';
import { toast } from '../../services/toast.ts';
import { TF_INTERVAL_MS, type Timeframe } from './constants.ts';
import { createReplayHistoryLoader } from './replayHistory.ts';

const EMPTY_CANDLES: Candle[] = [];

export type ReplayHistoryState = {
  candles: Candle[];
  /** Replay pages around the cursor are still downloading. */
  loading: boolean;
};

export function useReplayHistory({
  symbol,
  timeframe,
  replayVersion,
  enabled,
  cursor,
  candles,
  onLoaded,
}: {
  symbol: string;
  timeframe: Timeframe;
  replayVersion: number;
  enabled: boolean;
  cursor: number | null;
  candles: Candle[];
  onLoaded?: (bars: Candle[]) => void;
}): ReplayHistoryState {
  const scope = `${symbol}:${timeframe}:${replayVersion}`;
  const [history, setHistory] = useState<{ scope: string; candles: Candle[] }>();
  const [loadingScope, setLoadingScope] = useState<string | null>(null);
  const loaderRef = useRef<ReturnType<typeof createReplayHistoryLoader> | null>(null);
  const cursorRef = useRef(cursor);
  cursorRef.current = cursor;
  // Without live candles (e.g. their refetch failed) replay still loads its own
  // window around the cursor, bounded by the time this session started.
  const sessionStart = useMemo(() => Date.now(), [scope]);
  const oldestLoadedMs = candles[0] ? candles[0].time * 1_000 : sessionStart;
  const intervalMs = TF_INTERVAL_MS[timeframe] ?? 60_000;

  useEffect(() => {
    setHistory(undefined);
    setLoadingScope(null);
    if (!enabled) {
      return;
    }
    const loader = createReplayHistoryLoader({
      intervalMs,
      oldestLoadedMs,
      fetchRange: (range, signal) =>
        api.getCandles(symbol, timeframe, 2_000, range, { signal }),
      onLoaded: (bars) => {
        setHistory((current) => {
          const byTime = new Map(
            [...(current?.scope === scope ? current.candles : []), ...bars].map((bar) => [
              bar.time,
              bar,
            ]),
          );

          return { scope, candles: [...byTime.values()].sort((a, b) => a.time - b.time) };
        });
        onLoaded?.(bars);
      },
      onError: (error) =>
        toast.error(
          'Replay history',
          error instanceof Error ? error.message : 'Unable to load replay candles',
        ),
      onLoading: (loading) => setLoadingScope(loading ? scope : null),
    });
    loaderRef.current = loader;
    if (cursorRef.current != null) {
      loader.ensure(cursorRef.current);
    }

    return () => {
      loader.cancel();
      loaderRef.current = null;
    };
  }, [enabled, intervalMs, oldestLoadedMs, onLoaded, scope, symbol, timeframe]);

  useEffect(() => {
    if (cursor != null) {
      loaderRef.current?.ensure(cursor);
    }
  }, [cursor]);

  return {
    candles: history?.scope === scope ? history.candles : EMPTY_CANDLES,
    loading: enabled && loadingScope === scope,
  };
}
