import { ColorType, CrosshairMode } from 'lightweight-charts';
import type { AutoscaleInfo } from 'lightweight-charts';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { globalWickColors } from '../../../integration/appearance.ts';
import { setChartPriceDisplay } from '../../../lib/chart-plugins/priceDisplay.ts';
import { applyFutureTimeExtension } from './chartRealtime.ts';
import { includeCurrentPriceInScale } from '../chartPrice.ts';
import { createChartTimeFormatters } from '../chartTimeZone.ts';
import { normalizeChartLineWidth } from '../chartTypes.ts';
import { TF_INTERVAL_MS } from '../constants.ts';
import { getMinMove } from '../utils.ts';
import type { Options } from './useChartOptions.types.ts';

export function useChartOptions(options: Options) {
  // Preserve each effect's original triggers and the values from its render.
  const renderOptions = useRef(options);
  renderOptions.current = options;
  const {
    priceOffset,
    priceScaleDigits,
    chartEpoch,
    colors,
    displayTimeZone,
    timeframe,
    chartPrefs,
    selectedSymbol,
    pluginCrosshair,
    chartType,
    isReplaying,
    handleResetView,
  } = options;
  useLayoutEffect(() => {
    const {
      candleSeriesRef,
      lineSeriesRef,
      priceScaleDigits,
      priceOffset,
      drawingManagerRef,
    } = renderOptions.current;

    const candleSeries = candleSeriesRef.current;
    const lineSeries = lineSeriesRef.current;
    const minMove = getMinMove(priceScaleDigits);
    if (candleSeries) {
      setChartPriceDisplay(candleSeries, priceOffset, priceScaleDigits, minMove);
    }
    if (lineSeries) {
      setChartPriceDisplay(lineSeries, priceOffset, priceScaleDigits, minMove);
    }
    drawingManagerRef.current?.refreshPriceDisplay?.();
  }, [priceOffset, priceScaleDigits, chartEpoch]);

  useEffect(() => {
    const { chartRef, colors } = renderOptions.current;

    chartRef.current?.applyOptions({
      layout: {
        background: { type: ColorType.Solid, color: colors.background },
        textColor: colors.text,
      },
      grid: {
        vertLines: { color: colors.grid },
        horzLines: { color: colors.grid },
      },
      rightPriceScale: { borderColor: colors.grid },
      timeScale: { borderColor: colors.grid },
    });
  }, [colors.background, colors.text, colors.grid, chartEpoch]);

  useEffect(() => {
    const { displayTimeZone, timeframe, chartRef } = renderOptions.current;

    const { timeFormatter, tickMarkFormatter } = createChartTimeFormatters(
      displayTimeZone,
      TF_INTERVAL_MS[timeframe] <= 60_000,
    );
    chartRef.current?.applyOptions({
      localization: { timeFormatter },
      timeScale: { tickMarkFormatter },
    });
  }, [displayTimeZone, timeframe, chartEpoch]);

  useEffect(() => {
    const { chartRef, chartPrefs, setCrosshairTimeLabel } = renderOptions.current;

    applyFutureTimeExtension(chartRef.current, chartPrefs.extendTimeScale);
    if (!chartPrefs.extendTimeScale) {
      setCrosshairTimeLabel(null);
    }
  }, [chartPrefs.extendTimeScale, chartEpoch]);

  useEffect(() => {
    const { chartPrefs, setCrosshairTimeLabel } = renderOptions.current;

    if (!chartPrefs.showCrosshairVertical) {
      setCrosshairTimeLabel(null);
    }
  }, [chartPrefs.showCrosshairVertical]);

  useEffect(() => {
    const { chartRef, chartPrefs, selectedSymbol, colors } = renderOptions.current;

    chartRef.current?.applyOptions({
      watermark: {
        visible: chartPrefs.showWatermark,
        text: selectedSymbol,
        fontSize: 56,
        color: colors.watermark,
        horzAlign: 'center',
        vertAlign: 'center',
      },
    });
  }, [selectedSymbol, colors.watermark, chartPrefs.showWatermark, chartEpoch]);

  useEffect(() => {
    const { chartRef, chartPrefs, colors, pluginCrosshair } = renderOptions.current;

    chartRef.current?.applyOptions({
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: chartPrefs.colorCrosshairVertical || colors.crosshair,
          visible: pluginCrosshair.vertVisible,
          labelVisible: false,
        },
        horzLine: {
          color: chartPrefs.colorCrosshairHorizontal || colors.crosshair,
          visible: pluginCrosshair.horzVisible,
          labelVisible: pluginCrosshair.horzVisible,
        },
      },
    });
  }, [
    chartEpoch,
    colors.crosshair,
    chartPrefs.colorCrosshairVertical,
    chartPrefs.colorCrosshairHorizontal,
    pluginCrosshair.vertVisible,
    pluginCrosshair.horzVisible,
  ]);

  useEffect(() => {
    const {
      chartType,
      chartPrefs,
      colors,
      priceVariantsRef,
      candleSeriesRef,
      priceForScaleRef,
      lineSeriesRef,
    } = renderOptions.current;

    // `colors` already carries the user's overrides (mergeChartColors).
    const showCandles = chartType === 'candles' || chartType === 'bubble';
    // Theme (hollow) bodies fill with the border color once borders are hidden.
    const hollowFill = !chartPrefs.showCandleBorders;
    const bodyUp =
      hollowFill && !chartPrefs.candleUpColor ? colors.borderUp : colors.bodyUp;
    const bodyDown =
      hollowFill && !chartPrefs.candleDownColor ? colors.borderDown : colors.bodyDown;
    // Heikin Ashi candles reuse the global candle colours.
    priceVariantsRef.current?.update(
      chartType,
      colors.up,
      colors.down,
      chartPrefs.colorChartLine || colors.up,
      {
        up: bodyUp,
        down: bodyDown,
        borderUp: colors.borderUp,
        borderDown: colors.borderDown,
        wickUp: globalWickColors(colors).wickUp,
        wickDown: globalWickColors(colors).wickDown,
        wickVisible: chartPrefs.showWicks,
        borderVisible: chartPrefs.showCandleBorders,
      },
    );
    const up = showCandles ? bodyUp : 'transparent';
    const down = showCandles ? bodyDown : 'transparent';
    candleSeriesRef.current?.applyOptions({
      upColor: up,
      downColor: down,
      borderUpColor: colors.borderUp,
      borderDownColor: colors.borderDown,
      wickUpColor: globalWickColors(colors).wickUp,
      wickDownColor: globalWickColors(colors).wickDown,
      wickVisible: showCandles && chartPrefs.showWicks,
      borderVisible: showCandles && chartPrefs.showCandleBorders,
      // Preserve the OHLC series and its attached drawings while letting the
      // line's close prices determine the scale in line mode.
      autoscaleInfoProvider: (original: () => AutoscaleInfo | null) =>
        chartType !== 'line'
          ? includeCurrentPriceInScale(original(), priceForScaleRef.current)
          : null,
      priceLineVisible: false,
    });
    lineSeriesRef.current?.applyOptions({
      visible: chartType === 'line',
      color: chartPrefs.colorChartLine || colors.up,
      lineWidth: normalizeChartLineWidth(chartPrefs.chartLineWidth),
    });
  }, [
    chartType,
    chartPrefs.colorChartLine,
    chartPrefs.chartLineWidth,
    chartPrefs.candleUpColor,
    chartPrefs.candleDownColor,
    chartPrefs.candleUpWickColor,
    chartPrefs.candleDownWickColor,
    chartPrefs.showWicks,
    chartPrefs.showCandleBorders,
    chartPrefs.colorCurrentPriceLine,
    colors.up,
    colors.down,
    colors.bodyUp,
    colors.bodyDown,
    colors.borderUp,
    colors.borderDown,
    colors.lastPriceUp,
    chartEpoch,
  ]);

  useEffect(() => {
    const { volumeSeriesRef, chartPrefs } = renderOptions.current;

    volumeSeriesRef.current?.applyOptions({ visible: chartPrefs.showVolume });
  }, [chartPrefs.showVolume, chartEpoch]);

  useEffect(() => {
    const { chartRef, chartPrefs } = renderOptions.current;

    chartRef.current?.applyOptions({
      grid: {
        vertLines: { visible: chartPrefs.showGrid },
        horzLines: { visible: chartPrefs.showGrid },
      },
    });
  }, [chartPrefs.showGrid, chartEpoch]);

  useEffect(() => {
    const {
      isReplaying,
      replayRangeBeforeTimeframeRef,
      chartRef,
      timeframeRef,
      timeframe,
      timeframeResetPendingRef,
      extendTimeScaleRef,
      drawingManagerRef,
    } = renderOptions.current;

    if (isReplaying) {
      replayRangeBeforeTimeframeRef.current =
        chartRef.current?.timeScale().getVisibleRange() ?? null;
    }
    timeframeRef.current = timeframe;
    timeframeResetPendingRef.current = !isReplaying;
    chartRef.current?.applyOptions({
      timeScale: {
        secondsVisible: TF_INTERVAL_MS[timeframe] <= 60_000,
        shiftVisibleRangeOnNewBar: extendTimeScaleRef.current,
        minBarSpacing: 0.5,
      },
    });
    drawingManagerRef.current?.updateTimeframe(
      timeframe,
      (TF_INTERVAL_MS[timeframe] ?? 60_000) / 1000,
    );
  }, [timeframe, selectedSymbol, isReplaying, handleResetView]);
}
