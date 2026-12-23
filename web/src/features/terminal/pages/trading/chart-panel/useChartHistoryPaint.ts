import type {
  CandlestickData,
  HistogramData,
  LogicalRange,
  Time,
} from 'lightweight-charts';
import { useEffect, useRef } from 'react';
import { restoreTerminalViewport } from '../../../integration/viewport.ts';
import { useTradingStore } from '../../../services/store/store.tsx';
import { historyRangeAfterInsert } from '../candleHistory.ts';
import {
  legendFromSeries,
  applyFutureTimeExtension,
  reapplyLive,
  replayBufferedLive,
  scheduleStaleRefetch,
} from './chartRealtime.ts';
import { canUpdateChartTail } from '../chartDataUpdates.ts';
import { TF_INTERVAL_MS } from '../constants.ts';
import { mergeLiveHistory } from '../liveCandleTail.ts';
import type { Options } from './useChartHistoryPaint.types.ts';

export function useChartHistoryPaint(options: Options) {
  // Preserve each effect's original triggers and the values from its render.
  const renderOptions = useRef(options);
  renderOptions.current = options;
  const {
    candles,
    chartData,
    volumeData,
    chartEpoch,
    candlesArePlaceholder,
    replayPickerActive,
    replayCursorTimestamp,
    isReplaying,
    isDeepHistory,
    selectedSymbol,
    timeframe,
    makeRtCtx,
    handleResetView,
  } = options;
  useEffect(() => {
    const {
      candleSeriesRef,
      chartData,
      isReplaying,
      candlesArePlaceholder,
      replayCursorTimestamp,
      paintedReplayCursorRef,
      timeframe,
      replayFollowRef,
      makeRtCtx,
      selectedSymbol,
      lastLoadKeyRef,
      lastSourceCandlesRef,
      candles,
      timeframeResetPendingRef,
      replayPickerActive,
      chartRef,
      volumeData,
      volumeSeriesRef,
      lastCandleRef,
      setLegend,
      paintedHistoryScopeRef,
      historyScopeRef,
      historyLoaderRef,
      replayRangeBeforeTimeframeRef,
      replayPickerRangeRef,
      latestLiveCandleRef,
      extendTimeScaleRef,
      handleResetView,
      isDeepHistory,
      analysisPanelId,
      liveCandleTsRef,
    } = renderOptions.current;

    const series = candleSeriesRef.current;
    if (!series || (chartData.length === 0 && !isReplaying)) {
      return;
    }
    if (candlesArePlaceholder) {
      return;
    }
    // A TF switch can finish its live read before its cursor-bounded replay page.
    // Empty the old TF, but retain the saved viewport and load key until real bars
    // arrive: the native time scale cannot resolve a time range without data.
    if (chartData.length === 0) {
      series.setData([]);
      volumeSeriesRef.current?.setData([]);
      lastCandleRef.current = null;
      setLegend(null);

      return;
    }
    if (
      isReplaying &&
      replayCursorTimestamp != null &&
      (paintedReplayCursorRef.current == null ||
        (useTradingStore.getState().replayPaused &&
          Math.abs(replayCursorTimestamp - paintedReplayCursorRef.current) >
            2 * (TF_INTERVAL_MS[timeframe] ?? 60_000)))
    ) {
      replayFollowRef.current = true;
    }
    paintedReplayCursorRef.current = isReplaying ? replayCursorTimestamp : null;
    const ctx = makeRtCtx(series);
    const loadKey = `${selectedSymbol}:${timeframe}`;
    const isNewChart = lastLoadKeyRef.current !== loadKey;
    const sameSource = lastSourceCandlesRef.current === candles;
    lastSourceCandlesRef.current = candles;
    if (
      isReplaying &&
      !isNewChart &&
      !timeframeResetPendingRef.current &&
      !replayPickerActive &&
      canUpdateChartTail(series.data() as readonly CandlestickData<Time>[], chartData)
    ) {
      const previousRange = chartRef.current?.timeScale().getVisibleLogicalRange();
      const count = series.data().length;
      for (let index = count - 1; index < chartData.length; index++) {
        series.update(chartData[index]!);
        if (volumeData[index]) {
          volumeSeriesRef.current?.update(volumeData[index]!);
        }
      }
      lastCandleRef.current = chartData.at(-1) ?? null;
      setLegend(legendFromSeries(chartData, volumeData));
      paintedHistoryScopeRef.current = historyScopeRef.current;
      if (chartData.length > count && previousRange && replayFollowRef.current) {
        chartRef.current?.timeScale().setVisibleLogicalRange({
          from: previousRange.from + chartData.length - count,
          to: previousRange.to + chartData.length - count,
        });
      }
      if (chartData.length > count) {
        historyLoaderRef.current?.check(
          chartRef.current?.timeScale().getVisibleLogicalRange() ?? null,
        );
      }

      return;
    }
    let cancelled = false;
    const chart = chartRef.current;
    const visibleLogicalRangeBeforeUpdate =
      !isNewChart && !timeframeResetPendingRef.current
        ? (chart?.timeScale().getVisibleLogicalRange() ?? null)
        : null;
    const previousBarCount = series.data().length;
    const dataToPaint =
      !isReplaying && !isNewChart
        ? mergeLiveHistory(
            chartData,
            series.data() as readonly CandlestickData<Time>[],
            sameSource,
          )
        : chartData;
    const volumeToPaint =
      !isReplaying && !isNewChart
        ? mergeLiveHistory(
            volumeData,
            (volumeSeriesRef.current?.data() ?? []) as readonly HistogramData<Time>[],
            sameSource,
          )
        : volumeData;
    const historyRange = historyRangeAfterInsert(
      series.data() as readonly { time: number }[],
      dataToPaint as readonly { time: number }[],
      visibleLogicalRangeBeforeUpdate,
    );
    const replayRange = isReplaying
      ? (replayRangeBeforeTimeframeRef.current ??
        (!isNewChart ? chartRef.current?.timeScale().getVisibleRange() : null))
      : null;
    const pickerRange =
      isReplaying && replayPickerActive ? replayPickerRangeRef.current : null;
    series.setData(dataToPaint);
    paintedHistoryScopeRef.current = historyScopeRef.current;
    queueMicrotask(() => {
      if (!cancelled) {
        historyLoaderRef.current?.check(
          chart?.timeScale().getVisibleLogicalRange() ?? null,
        );
      }
    });
    volumeSeriesRef.current?.setData(volumeToPaint);
    lastCandleRef.current = dataToPaint.at(-1) ?? null;
    setLegend(legendFromSeries(dataToPaint, volumeToPaint));

    const buffered = isReplaying ? undefined : latestLiveCandleRef.current;
    const shouldPositionReplay =
      isReplaying && !replayPickerActive && replayFollowRef.current;
    if (historyRange) {
      chartRef.current?.timeScale().setVisibleLogicalRange(historyRange as LogicalRange);
      if (replayPickerActive) {
        replayPickerRangeRef.current =
          chartRef.current?.timeScale().getVisibleLogicalRange() ??
          replayPickerRangeRef.current;
      }
    } else if (pickerRange) {
      chartRef.current?.timeScale().setVisibleLogicalRange(pickerRange);
    } else if (shouldPositionReplay) {
      applyFutureTimeExtension(chartRef.current, extendTimeScaleRef.current);
      replayRangeBeforeTimeframeRef.current = null;
    } else if (
      replayRange &&
      (replayFollowRef.current || replayRangeBeforeTimeframeRef.current)
    ) {
      chartRef.current?.timeScale().setVisibleRange(replayRange);
      replayRangeBeforeTimeframeRef.current = null;
    }
    const positionTimeframeView = () => {
      handleResetView();
      if (isDeepHistory) {
        timeframeResetPendingRef.current = false;
      }
    };
    if (!isNewChart) {
      // setData can move the logical range when bars are added or prepended.
      // Restore the current time range for every normal refresh so live data
      // never shifts the viewport toward the right edge.
      if (timeframeResetPendingRef.current) {
        // Position both the first-paint and deep-history responses immediately;
        // never restore the previous TF's logical range during this transition.
        positionTimeframeView();
      } else if (previousBarCount === 0 && chartData.length > 0) {
        handleResetView();
      }
      // Periodic refetch — preserve viewport, re-apply latest live data.
      reapplyLive(buffered, ctx);

      return () => {
        cancelled = true;
      };
    }

    if (pickerRange) {
      // Choose bar already restored the pre-picker logical viewport above.
    } else if (shouldPositionReplay) {
      // Replay positions the current bar explicitly above.
    } else if (isReplaying && replayRange) {
      // Replay already restored the pre-TF viewport above. Never run the
      // normal fit/scroll path here because it pins the new series to its edge.
    } else if (timeframeResetPendingRef.current) {
      positionTimeframeView();
    } else if (!restoreTerminalViewport(chartRef.current!, analysisPanelId)) {
      handleResetView();
    }
    lastLoadKeyRef.current = loadKey;
    liveCandleTsRef.current = 0;
    replayBufferedLive(buffered, chartData, ctx);
    const cancelStaleRefetch = scheduleStaleRefetch(chartData, ctx);

    return () => {
      cancelled = true;
      cancelStaleRefetch?.();
    };
  }, [
    candles,
    chartData,
    volumeData,
    // Cached history must also be painted into a newly created native chart.
    chartEpoch,
    candlesArePlaceholder,
    replayPickerActive,
    replayCursorTimestamp,
    isReplaying,
    isDeepHistory,
    selectedSymbol,
    timeframe,
    makeRtCtx,
    handleResetView,
  ]);
}
