import { useEffect } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { CandlestickData, IChartApi, Time } from 'lightweight-charts';
import { TF_INTERVAL_MS } from '../constants.ts';
import type { Timeframe } from '../constants.ts';
import type { createCandleHistoryLoader } from '../candleHistory.ts';
import { queryKeys } from '../../../services/queries.ts';
import { requestGapRefetch } from './chartRealtime.ts';
import type { Ref } from './chartRealtime.ts';

interface Options {
  selectedSymbol: string;
  timeframe: Timeframe;
  queryClient: QueryClient;
  isReplaying: boolean;
  lastCandleRef: Ref<CandlestickData<Time> | null>;
  lastGapRefetchAtRef: Ref<number>;
  chartRef: Ref<IChartApi | null>;
  historyLoaderRef: Ref<ReturnType<typeof createCandleHistoryLoader> | null>;
}

export function useChartRecovery({
  selectedSymbol,
  timeframe,
  queryClient,
  isReplaying,
  lastCandleRef,
  lastGapRefetchAtRef,
  chartRef,
  historyLoaderRef,
}: Options) {
  // ── Staleness watchdog ────────────────────────────────────────
  // Guards against the case where CandleUpdates stop arriving entirely
  // (data-provider disconnect, aggregator restart). Both the live-candle and
  // tick effects only run when their props change, so this interval is the
  // only recovery path when neither prop is updating.
  useEffect(() => {
    // Replay shows a historical slice — its last bar is hours or days old by
    // design, so the staleness check would fire a refetch loop. Skip it.
    if (isReplaying) {
      return;
    }
    const intervalSec = (TF_INTERVAL_MS[timeframe] ?? 60_000) / 1000;
    const id = setInterval(() => {
      if (!lastCandleRef.current) {
        return;
      }
      const staleSec = Date.now() / 1000 - (lastCandleRef.current.time as number);
      if (staleSec < intervalSec * 2) {
        return;
      }
      requestGapRefetch(lastGapRefetchAtRef, queryClient, selectedSymbol, timeframe);
    }, 30_000);

    return () => clearInterval(id);
  }, [
    selectedSymbol,
    timeframe,
    queryClient,
    isReplaying,
    lastCandleRef,
    lastGapRefetchAtRef,
  ]);

  // Browsers throttle timers and suspend WebSockets while a tab is backgrounded.
  // On return, refresh the active candle query and repair any hole in the
  // visible range before resuming incremental live updates.
  useEffect(() => {
    if (isReplaying) {
      return;
    }
    const resync = () => {
      if (document.visibilityState !== 'visible') {
        return;
      }
      const range = chartRef.current?.timeScale().getVisibleLogicalRange() ?? null;
      historyLoaderRef.current?.check(range);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.market.candles(selectedSymbol, timeframe),
      });
    };
    document.addEventListener('visibilitychange', resync);
    window.addEventListener('online', resync);

    return () => {
      document.removeEventListener('visibilitychange', resync);
      window.removeEventListener('online', resync);
    };
  }, [selectedSymbol, timeframe, queryClient, isReplaying, chartRef, historyLoaderRef]);
}
