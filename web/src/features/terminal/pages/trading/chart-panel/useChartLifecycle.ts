import { subscribeChartLegend } from './subscribeChartLegend.ts';
import { createChartDrawings } from './createChartDrawings.ts';
import { createChartHistory } from './createChartHistory.ts';
import { ColorType, createChart, CrosshairMode, LineStyle } from 'lightweight-charts';
import type { AutoscaleInfo, LogicalRange } from 'lightweight-charts';
import { useEffect, useRef } from 'react';
import { observeChartSize } from '../../../../chart/adapters/observeChartSize.ts';
import { globalWickColors } from '../../../integration/appearance.ts';
import { observeTerminalViewport } from '../../../integration/viewport.ts';
import { createPriceVariants } from '../priceVariants.ts';
import { includeCurrentPriceInScale } from '../chartPrice.ts';
import { normalizeChartLineWidth } from '../chartTypes.ts';
import { TF_INTERVAL_MS } from '../constants.ts';
import { mirrorCloseSeries } from '../lineSeries.ts';
import { getMinMove } from '../utils.ts';
import type { Options } from './useChartLifecycle.types.ts';

export function useChartLifecycle(options: Options) {
  // Preserve each effect's original triggers and the values from its render.
  const renderOptions = useRef(options);
  renderOptions.current = options;

  useEffect(() => {
    const {
      containerRef,
      pipDigits,
      chartColorsRef,
      chartPrefs,
      timeframeRef,
      extendTimeScaleRef,
      selectedSymbol,
      chartRef,
      priceForScaleRef,
      priceScaleDigits,
      lineSeriesRef,
      candleSeriesRef,
      priceVariantsRef,
      volumeSeriesRef,
      chartPrefsRef,
      setCrosshairTimeLabel,
      setShowHoverVolume,
      legendRestoredRef,
      lastCandleRef,
      legendVolRef,
      setLegend,
      accountEquityRef,
      colors,
      onAddDrawingRef,
      onUpdateDrawingRef,
      onRemoveDrawingRef,
      onDrawingCompleteRef,
      setSelectedDrawingIds,
      setSettingsDrawingId,
      setShowDrawingSettings,
      setTextEditId,
      drawingMenuOpenedRef,
      setContextMenu,
      onDrawingToolSelectRef,
      onUndoDrawingRef,
      onRedoDrawingRef,
      drawingsRef,
      drawingToolRef,
      magnetRef,
      styleDefaultsRef,
      stayInModeRef,
      selectedSymbolRef,
      intrabarCursorRef,
      drawingManagerRef,
      historyScopeRef,
      paintedHistoryScopeRef,
      setHistory,
      historyReplayRef,
      onHistoryLoadedRef,
      setHistoryStatus,
      analysisPanelId,
      historyLoaderRef,
      setChartEpoch,
      bidLineRef,
      askLineRef,
      currentPriceLineRef,
      chartPluginsRef,
      liveCandleTsRef,
      lastGapRefetchAtRef,
    } = renderOptions.current;

    if (!containerRef.current) {
      return;
    }

    const minMove = getMinMove(pipDigits);
    const initialColors = chartColorsRef.current;

    const chart = createChart(containerRef.current, {
      // Let the library size and repaint its canvas layers together. A second
      // observer plus the old +2px/restore workaround raced bitmap allocation.
      autoSize: false,
      width: containerRef.current.clientWidth,
      height: containerRef.current.clientHeight,
      layout: {
        background: { type: ColorType.Solid, color: initialColors.background },
        textColor: initialColors.text,
        attributionLogo: false,
        fontFamily: 'Inter Variable, sans-serif',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: initialColors.grid, style: LineStyle.Dotted },
        horzLines: { color: initialColors.grid, style: LineStyle.Dotted },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: chartPrefs.colorCrosshairVertical || initialColors.crosshair,
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: '#363a45',
          visible: chartPrefs.showCrosshairVertical,
          labelVisible: false,
        },
        horzLine: {
          color: chartPrefs.colorCrosshairHorizontal || initialColors.crosshair,
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: '#363a45',
          visible: chartPrefs.showCrosshairHorizontal,
          labelVisible: chartPrefs.showCrosshairHorizontal,
        },
      },
      rightPriceScale: {
        borderColor: initialColors.grid,
        scaleMargins: { top: 0.06, bottom: 0.18 },
        autoScale: true,
        alignLabels: true,
        borderVisible: true,
        entireTextOnly: false,
        ticksVisible: true,
        minimumWidth: 74,
      },
      timeScale: {
        borderColor: initialColors.grid,
        timeVisible: true,
        secondsVisible: TF_INTERVAL_MS[timeframeRef.current] <= 60_000,
        rightOffset: 0,
        shiftVisibleRangeOnNewBar: extendTimeScaleRef.current,
        minBarSpacing: 0.5,
        fixLeftEdge: false,
        fixRightEdge: false,
        borderVisible: true,
      },
      watermark: {
        visible: false,
        text: selectedSymbol,
        fontSize: 56,
        color: initialColors.watermark,
        horzAlign: 'center',
        vertAlign: 'center',
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: true,
      },
      handleScale: {
        mouseWheel: true,
        pinch: true,
        axisPressedMouseMove: { time: true, price: true },
        axisDoubleClickReset: { time: true, price: true },
      },
    });

    chartRef.current = chart;

    const lineSeries = chart.addLineSeries({
      visible: false,
      color: chartPrefs.colorChartLine || initialColors.up,
      lineWidth: normalizeChartLineWidth(chartPrefs.chartLineWidth),
      crosshairMarkerVisible: false,
      autoscaleInfoProvider: (original: () => AutoscaleInfo | null) =>
        includeCurrentPriceInScale(original(), priceForScaleRef.current),
      priceFormat: { type: 'price', precision: priceScaleDigits, minMove },
      lastValueVisible: false,
      priceLineVisible: false,
    });
    lineSeriesRef.current = lineSeries;

    const candleSeries = chart.addCandlestickSeries({
      upColor: initialColors.bodyUp,
      downColor: initialColors.bodyDown,
      borderUpColor: initialColors.borderUp,
      borderDownColor: initialColors.borderDown,
      wickUpColor: globalWickColors(initialColors).wickUp,
      wickDownColor: globalWickColors(initialColors).wickDown,
      priceFormat: {
        type: 'price',
        precision: priceScaleDigits,
        minMove,
      },
      // Current price has one explicit line and badge, both using the same price.
      lastValueVisible: false,
      priceLineVisible: false,
    });
    candleSeriesRef.current = candleSeries;
    const priceVariants = createPriceVariants(chart, candleSeries);
    priceVariantsRef.current = priceVariants;
    const stopMirroringLine = mirrorCloseSeries(candleSeries, lineSeries);

    // Volume histogram at the bottom of the chart
    const volumeSeries = chart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
      lastValueVisible: false,
      priceLineVisible: false,
    });
    chart.priceScale('volume').applyOptions({
      scaleMargins: { top: 0.85, bottom: 0 },
    });
    volumeSeriesRef.current = volumeSeries;
    const disposeLegend = subscribeChartLegend({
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
    });
    const { drawingManager, volumeIntrabar } = createChartDrawings({
      chart,
      candleSeries,
      containerRef: { current: containerRef.current },
      timeframeRef,
      accountEquityRef,
      chartPrefs,
      colors,
      initialColors,
      onAddDrawingRef,
      onUpdateDrawingRef,
      onRemoveDrawingRef,
      onDrawingCompleteRef,
      setSelectedDrawingIds,
      setSettingsDrawingId,
      setShowDrawingSettings,
      setTextEditId,
      drawingMenuOpenedRef,
      setContextMenu,
      onDrawingToolSelectRef,
      onUndoDrawingRef,
      onRedoDrawingRef,
      drawingsRef,
      drawingToolRef,
      magnetRef,
      styleDefaultsRef,
      stayInModeRef,
      volumeSeries,
      selectedSymbolRef,
      intrabarCursorRef,
      drawingManagerRef,
    });
    const { historyLoader } = createChartHistory({
      historyScopeRef,
      timeframeRef,
      paintedHistoryScopeRef,
      candleSeriesRef,
      selectedSymbolRef,
      setHistory,
      historyReplayRef,
      onHistoryLoadedRef,
      setHistoryStatus,
    });
    const stopSizeObservation = observeChartSize(containerRef.current, chart);
    const stopViewportObservation = observeTerminalViewport(chart, analysisPanelId);
    historyLoaderRef.current = historyLoader;
    const handleRangeChange = (range: LogicalRange | null) => historyLoader.check(range);
    chart.timeScale().subscribeVisibleLogicalRangeChange(handleRangeChange);

    // Signal listener-binding hooks that a live chart instance now exists.
    setChartEpoch((e) => e + 1);

    return () => {
      disposeLegend();
      stopViewportObservation();
      stopSizeObservation();
      historyLoader.dispose();
      if (historyLoaderRef.current === historyLoader) {
        historyLoaderRef.current = null;
      }
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(handleRangeChange);
      drawingManager.destroy();
      volumeIntrabar.dispose();
      drawingManagerRef.current = null;
      setSelectedDrawingIds([]);
      setShowDrawingSettings(false);
      priceVariants.dispose();
      priceVariantsRef.current = null;
      stopMirroringLine();
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      lineSeriesRef.current = null;
      volumeSeriesRef.current = null;
      bidLineRef.current = null;
      askLineRef.current = null;
      currentPriceLineRef.current = null;
      chartPluginsRef.current = [];
      // Clear per-chart state so it doesn't bleed into the recreated chart
      // (theme toggle also destroys/recreates the chart instance).
      lastCandleRef.current = null;
      legendVolRef.current = 0;
      liveCandleTsRef.current = 0;
      lastGapRefetchAtRef.current = 0;
    };
  }, []);
}
