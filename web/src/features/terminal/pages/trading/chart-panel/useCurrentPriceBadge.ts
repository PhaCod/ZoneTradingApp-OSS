import { useCallback, useEffect, useRef, useState } from 'react';
import type { CandlestickData, IChartApi, ISeriesApi, Time } from 'lightweight-charts';
import type { Ref } from './chartRealtime.ts';

interface Options {
  candleSeriesRef: Ref<ISeriesApi<'Candlestick'> | null>;
  chartRef: Ref<IChartApi | null>;
  containerRef: Ref<HTMLDivElement | null>;
  currentPrice: number | null;
  chartEpoch: number;
  chartData: CandlestickData<Time>[];
  isReplaying: boolean;
}

export function useCurrentPriceBadge({
  candleSeriesRef,
  chartRef,
  containerRef,
  currentPrice,
  chartEpoch,
  chartData,
  isReplaying,
}: Options) {
  const [priceScaleWidth, setPriceScaleWidth] = useState(74);
  const currentPriceBadgeRef = useRef<HTMLDivElement>(null);
  const updateCurrentPriceBadgePosition = useCallback(() => {
    const series = candleSeriesRef.current;
    const badge = currentPriceBadgeRef.current;
    if (!series || !badge || currentPrice == null) {
      return;
    }
    const y = series.priceToCoordinate(currentPrice);
    if (y != null) {
      badge.style.top = `${Math.max(0, y)}px`;
    }
    const width = chartRef.current?.priceScale('right').width?.() ?? 74;
    setPriceScaleWidth((previous) => (previous === width ? previous : width));
  }, [candleSeriesRef, chartRef, currentPrice]);

  useEffect(() => {
    updateCurrentPriceBadgePosition();
    const frame = requestAnimationFrame(updateCurrentPriceBadgePosition);

    return () => cancelAnimationFrame(frame);
  }, [currentPrice, chartEpoch, chartData, isReplaying, updateCurrentPriceBadgePosition]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) {
      return;
    }
    const handleVisibleRangeChange = () => updateCurrentPriceBadgePosition();
    chart.timeScale().subscribeVisibleLogicalRangeChange(handleVisibleRangeChange);
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(handleVisibleRangeChange);
    });
    if (containerRef.current) {
      observer.observe(containerRef.current);
    }

    return () => {
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(handleVisibleRangeChange);
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [chartEpoch, currentPrice, chartRef, containerRef, updateCurrentPriceBadgePosition]);

  return { priceScaleWidth, currentPriceBadgeRef, updateCurrentPriceBadgePosition };
}
