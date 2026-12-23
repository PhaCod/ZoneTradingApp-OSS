import { useEffect } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { CandlestickData, IChartApi, ISeriesApi, Time } from 'lightweight-charts';
import type { Timeframe } from '../constants.ts';
import { fetchLiveCandleTail } from '../liveCandleTail.ts';
import type { TickData } from './chart-legend/legend.ts';
import {
  applyServerCandle,
  applyTick,
  paintBrokerTail,
  requestGapRefetch,
} from './chartRealtime.ts';
import type { Ref, RtCtx } from './chartRealtime.ts';

interface Options {
  chartEpoch: number;
  isReplaying: boolean;
  candlesArePlaceholder: boolean;
  selectedSymbol: string;
  timeframe: Timeframe;
  queryClient: QueryClient;
  makeRtCtx: (series: ISeriesApi<'Candlestick'>) => RtCtx;
  chartRef: Ref<IChartApi | null>;
  candleSeriesRef: Ref<ISeriesApi<'Candlestick'> | null>;
  lastCandleRef: Ref<CandlestickData<Time> | null>;
  liveTailRequestRef: Ref<((bucket: number) => boolean) | null>;
  latestTickRef: Ref<TickData | undefined>;
  liveCandle?: Parameters<typeof applyServerCandle>[0];
  tick?: TickData;
}

export function useChartRealtime({
  chartEpoch,
  isReplaying,
  candlesArePlaceholder,
  selectedSymbol,
  timeframe,
  queryClient,
  makeRtCtx,
  chartRef,
  candleSeriesRef,
  lastCandleRef,
  liveTailRequestRef,
  latestTickRef,
  liveCandle,
  tick,
}: Options) {
  // ── Real-time candle updates ──────────────────────────

  useEffect(() => {
    const series = candleSeriesRef.current;
    if (isReplaying || !series) {
      return;
    }
    let cancelled = false;
    let pending = false;
    let failedBucket: number | undefined;
    const ctx = makeRtCtx(series);
    liveTailRequestRef.current = (bucket) => {
      if (failedBucket === bucket) {
        return false;
      }
      if (pending) {
        return true;
      }
      pending = true;
      void fetchLiveCandleTail(queryClient, selectedSymbol, timeframe, bucket)
        .then((bars) => {
          if (cancelled) {
            return;
          }
          pending = false;
          if ((ctx.lastCandle.current?.time as number) <= bucket) {
            paintBrokerTail(bars, ctx, chartRef.current);
          }
          // Ticks received during the read still update the fresh candle; they
          // cannot change the broker's opening price or the preceding close.
          if (latestTickRef.current) {
            applyTick(latestTickRef.current, ctx);
          }
        })
        .catch(() => {
          if (cancelled) {
            return;
          }
          pending = false;
          failedBucket = bucket;
          // A temporarily unavailable terminal must not freeze the chart.
          // Paint a provisional bar and let the normal history repair retry.
          if (latestTickRef.current) {
            applyTick(latestTickRef.current, ctx);
          }
          requestGapRefetch(ctx.gapAt, queryClient, selectedSymbol, timeframe);
        });

      return true;
    };

    return () => {
      cancelled = true;
      liveTailRequestRef.current = null;
    };
  }, [
    chartEpoch,
    isReplaying,
    makeRtCtx,
    queryClient,
    selectedSymbol,
    timeframe,
    candleSeriesRef,
    liveTailRequestRef,
    chartRef,
    latestTickRef,
  ]);

  // Primary: server-aggregated CandleUpdate events (OHLCV from candle aggregator).
  // No client-side throttle — the WS layer already batches at ~50ms; throttling
  // again here just adds latency without reducing render work (lightweight-charts
  // batches DOM writes internally and series.update is O(1)). The guard below
  // skips painting until history exists so a live WS candle can't render alone.
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (
      isReplaying ||
      candlesArePlaceholder ||
      !series ||
      !liveCandle ||
      !lastCandleRef.current
    ) {
      return;
    }
    applyServerCandle(liveCandle, makeRtCtx(series));
  }, [
    liveCandle,
    makeRtCtx,
    isReplaying,
    candlesArePlaceholder,
    chartEpoch,
    candleSeriesRef,
    lastCandleRef,
  ]);

  // Secondary: tick-based smoothing between server CandleUpdate pulses.
  // Server CandleUpdate is authoritative — when it arrives next it will
  // overwrite this tick-merged bar via series.update.
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (isReplaying || candlesArePlaceholder || !series || !tick) {
      return;
    }
    applyTick(tick, makeRtCtx(series));
  }, [tick, makeRtCtx, isReplaying, candlesArePlaceholder, chartEpoch, candleSeriesRef]);
}
