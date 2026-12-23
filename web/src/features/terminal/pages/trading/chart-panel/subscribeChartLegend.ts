import type { Dispatch, SetStateAction } from 'react';
import type { Ref } from './chartRealtime.ts';
import type { OhlcvLegend } from './chart-legend/legend.ts';
import type { CandlestickData, HistogramData, Time } from 'lightweight-charts';
import { candleToLegend } from './chart-legend/legend.ts';
import { TF_INTERVAL_MS } from '../constants.ts';
import type { Options as LifecycleOptions } from './useChartLifecycle.types.ts';
import type { IChartApi, ISeriesApi } from 'lightweight-charts';

interface SetupOptions {
  chart: IChartApi;
  containerRef: LifecycleOptions['containerRef'];
  extendTimeScaleRef: LifecycleOptions['extendTimeScaleRef'];
  candleSeries: ISeriesApi<'Candlestick'>;
  timeframeRef: LifecycleOptions['timeframeRef'];
  chartPrefsRef: LifecycleOptions['chartPrefsRef'];
  setCrosshairTimeLabel: LifecycleOptions['setCrosshairTimeLabel'];
  setShowHoverVolume: LifecycleOptions['setShowHoverVolume'];
  legendRestoredRef: LifecycleOptions['legendRestoredRef'];
  lastCandleRef: LifecycleOptions['lastCandleRef'];
  legendVolRef: LifecycleOptions['legendVolRef'];
  setLegend: LifecycleOptions['setLegend'];
  volumeSeries: ISeriesApi<'Histogram'>;
}

function restoreLegendOnLeave(
  restored: Ref<boolean>,
  lastCandle: Ref<CandlestickData<Time> | null>,
  legendVol: Ref<number>,
  setLegend: Dispatch<SetStateAction<OhlcvLegend | null>>,
): void {
  if (!restored.current && lastCandle.current) {
    setLegend(candleToLegend(lastCandle.current, legendVol.current));
  }
  restored.current = true;
}

export function subscribeChartLegend({
  chart,
  containerRef,
  extendTimeScaleRef,
  candleSeries,
  timeframeRef,
  chartPrefsRef,
  setCrosshairTimeLabel,
  setShowHoverVolume,
  legendRestoredRef,
  lastCandleRef,
  legendVolRef,
  setLegend,
  volumeSeries,
}: SetupOptions) {
  let rafId: number | null = null;
  let pendingParam: Parameters<Parameters<IChartApi['subscribeCrosshairMove']>[0]>[0] | null =
    null;

  const flush = () => {
    rafId = null;
    const param = pendingParam;
    pendingParam = null;
    if (!param) {
      return;
    }
    const point = param.point;
    const timeScale = chart.timeScale();
    const chartContainer = containerRef.current;
    const panel = chartContainer?.parentElement;
    let labelTime: Time | undefined;
    if (point && param.time !== undefined) {
      labelTime = param.time;
    } else if (extendTimeScaleRef.current && point) {
      const logical = param.logical ?? timeScale.coordinateToLogical(point.x);
      const bars = candleSeries.data();
      const lastBar = bars[bars.length - 1];
      const barOffset = logical == null ? 0 : Math.round(logical) - (bars.length - 1);
      if (barOffset > 0 && lastBar) {
        const intervalSeconds = (TF_INTERVAL_MS[timeframeRef.current] ?? 60_000) / 1000;
        labelTime = (Number(lastBar.time) + barOffset * intervalSeconds) as Time;
      }
    }
    if (
      chartPrefsRef.current.showCrosshairVertical &&
      point &&
      point.x >= 0 &&
      point.x <= timeScale.width() &&
      labelTime !== undefined &&
      chartContainer &&
      panel
    ) {
      const containerRect = chartContainer.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      setCrosshairTimeLabel({
        x: containerRect.left - panelRect.left + point.x,
        time: labelTime,
      });
    } else {
      setCrosshairTimeLabel(null);
    }
    if (param.time === undefined) {
      setShowHoverVolume(false);
      restoreLegendOnLeave(legendRestoredRef, lastCandleRef, legendVolRef, setLegend);

      return;
    }
    legendRestoredRef.current = false;
    const data = param.seriesData.get(candleSeries) as CandlestickData<Time> | undefined;
    if (data) {
      const vol = param.seriesData.get(volumeSeries) as HistogramData<Time> | undefined;
      setShowHoverVolume(true);
      setLegend(candleToLegend(data, vol?.value || 0));
    }
  };

  chart.subscribeCrosshairMove((param) => {
    pendingParam = param;
    if (rafId !== null) {
      return;
    }
    rafId = requestAnimationFrame(flush);
  });

  return () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    pendingParam = null;
  };
}
