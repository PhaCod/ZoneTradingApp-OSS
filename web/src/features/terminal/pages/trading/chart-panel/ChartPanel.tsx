import type { ChartPanelProps } from './types.ts';
import { useDrawingManagerBindings } from './useDrawingManagerBindings.ts';
import { useAnalysisViewport } from './useAnalysisViewport.ts';
import { useChartLifecycle } from './useChartLifecycle.ts';
import { useChartOptions } from './useChartOptions.ts';
import { useChartHistoryPaint } from './useChartHistoryPaint.ts';
import { useChartRealtime } from './useChartRealtime.ts';
import { useChartRecovery } from './useChartRecovery.ts';
import { useCurrentPriceBadge } from './useCurrentPriceBadge.ts';
import { IctModuleIndicators } from '../../../components/ict-module-indicators/IctModuleIndicators.tsx';
import { useMarketDataNotice } from '../../../../market-data/useMarketDataNotice.ts';
import { useQueryClient } from '@tanstack/react-query';
import type {
  CandlestickData,
  IChartApi,
  IPriceLine,
  ISeriesApi,
  ISeriesPrimitive,
  LogicalRange,
  Range,
  SeriesMarker,
  Time,
} from 'lightweight-charts';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { InstanceIndicatorPanes } from '../../../components/instance-indicator-panes/InstanceIndicatorPanes.tsx';
import { Mt5DropZone } from '../../../../mt5-indicators/components/mt5-drop-zone/Mt5DropZone.tsx';
import { Mt5Indicators } from '../../../../mt5-indicators/components/mt5-indicators/Mt5Indicators.tsx';
import { PineIndicators } from '../../../../pine/components/pine-indicators/PineIndicators.tsx';
import { instancesForTimeframe } from '../../../../indicators/visibility.ts';
import {
  updateChartPreferences,
  useChartPreferences,
} from '../../../hooks/useChartPreferences.ts';
import { useSymbolPriceOffset } from '../../../hooks/useSymbolPriceOffset.ts';
import { useTerminalIndicators } from '../../../integration/IndicatorContext.tsx';
import { drawingVisibleOnTimeframe } from '../../../lib/chart-plugins/drawing-tools/drawingVisibility.ts';
import type { DrawingToolsManager } from '../../../lib/chart-plugins/drawing-tools/manager.ts';
import { DrawingTextEditor } from '../drawing-text-editor/DrawingTextEditor.tsx';
import { ChartLoader } from '../../../../chart/components/chart-loader/ChartLoader.tsx';
import { resolveCrosshairVisibility } from '../../../lib/chart-plugins/crosshair-overrides.ts';
import { createUuid } from '../../../lib/createUuid.ts';
import { cn } from '../../../lib/utils.ts';
import { api } from '../../../services/api.ts';
import type { AnalysisViewport } from '../../../services/drawingAnalyses.ts';
import { useLiveTradingStore } from '../../../services/liveTrading.ts';
import type { Candle } from '../../../services/schemas.ts';
import { useAuthStore } from '../../../services/store/store.tsx';
import { toast } from '../../../services/toast.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { normalizeCandles } from '../candleHistory.ts';
import type { HistoryStatus, createCandleHistoryLoader } from '../candleHistory.ts';
import {
  useChartAnalysisContext,
  usePublishChartAnalysis,
} from '../chart-analysis-context/helpers.ts';
import type { createPriceVariants } from '../priceVariants.ts';
import { useInstanceIndicators } from '../useInstanceIndicators.ts';
import { ChartAxisControls } from '../chart-axis-controls/ChartAxisControls.tsx';
import { ChartContextMenu } from '../chart-context-menu/ChartContextMenu.tsx';
import { PriceScaleQuickAdd } from '../price-scale-quick-add/PriceScaleQuickAdd.tsx';
import { useChartPriceActions, usePriceLineAlerts } from './useChartPriceActions.ts';
import { applyBidAskLines, applyFutureTimeExtension } from './chartRealtime.ts';
import type { RtCtx } from './chartRealtime.ts';
import type { SlTpMap, OverlayOpts } from './chartOverlays.ts';
import {
  clearPriceLines,
  addPositionOverlay,
  addOrderOverlay,
  buildReplayMarker,
} from './chartOverlays.ts';
import { detachPlugins, attachPlugins } from './chartPlugins.ts';
import { useChartData } from './useChartData.ts';
import {
  DrawingOverlays,
  ObjectTreeOverlay,
} from './drawing-overlays/DrawingOverlays.tsx';
import { ChartLegendHeader, CurrentPriceBadge } from './chart-legend/ChartLegend.tsx';
import type { OhlcvLegend } from './chart-legend/legend.ts';
import { ChartSettingsDialog } from '../chart-settings-dialog/ChartSettingsDialog.tsx';
import { resolveChartPrice } from '../chartPrice.ts';
import { createChartTimeFormatters, resolveChartTimeZone } from '../chartTimeZone.ts';
import { getPriceScalePrecision } from '../chartTypes.ts';
import { CHART_COLORS, mergeChartColors, TF_INTERVAL_MS } from '../constants.ts';
import type { DrawingLine, Timeframe } from '../constants.ts';
import { DrawingToolRail } from '../drawing-tool-rail/DrawingToolRail.tsx';
import type { DrawingToolRailBounds } from '../drawing-tool-rail/DrawingToolRail.tsx';
import { DrawingContextMenu } from '../drawing-context-menu/DrawingContextMenu.tsx';
import { getStyleDefaults } from '../drawingStyles.ts';
import { FootprintChart } from '../footprint-chart/FootprintChart.tsx';
import { NativeStudies } from '../../../../market-studies/components/native-studies/NativeStudies.tsx';
import { FootprintToolbarControls } from '../footprint-toolbar-controls/FootprintToolbarControls.tsx';
import { IctIndicator } from '../ict-indicator/IctIndicator.tsx';
import { LiveOrderOverlay } from '../live-order-overlay/LiveOrderOverlay.tsx';
import { NewsOverlay } from '../news-overlay/NewsOverlay.tsx';
import { useObjectTreeStore } from '../object-tree-panel/objectTreeStore.ts';
import { OverlayIndicators } from '../overlay-indicators/OverlayIndicators.tsx';
import { ReplayOrderOverlay } from '../replay-order-overlay/ReplayOrderOverlay.tsx';
import { SmcFusionIndicator } from '../smc-fusion-indicator/SmcFusionIndicator.tsx';
import { TradeHistoryMarkers } from '../trade-history-markers/TradeHistoryMarkers.tsx';
import { useCandleCountdown } from '../useCandleCountdown.ts';
import { useChallengeLevels } from '../useChallengeLevels.ts';
import { useDrawingAnalysisWorkspace } from '../useDrawingAnalysisWorkspace.ts';
import { useIndicators } from '../useIndicators.ts';
import { useNewsOverlay } from '../useNewsOverlay.ts';
import { useSlTpDrag } from '../useSlTpDrag.ts';
import { getMinMove, toUnixMs } from '../utils.ts';
import { TerminalText } from '../../../i18n/TerminalText.tsx';

const EMPTY_HISTORY: Candle[] = [];

export function ChartPanel({
  analysisPanelId = 'single',
  analysisActive = true,
  indicatorSettingsKey = 'single',
  chartPreferencesProfileId,
  candles,
  chartType = 'candles',
  onHistoryLoaded,
  onAnalysisTimeframeChange,
  candlesArePlaceholder = false,
  candlesLoading = false,
  isDeepHistory = true,
  selectedSymbol,
  timeframe,
  isDark,
  activeIndicators,
  drawingTool,
  drawings: workingDrawings,
  onAddDrawing: onAddWorkingDrawing,
  onUpdateDrawing: onUpdateWorkingDrawing,
  onRemoveDrawing: onRemoveWorkingDrawing,
  onDrawingComplete,
  onDrawingToolSelect,
  onUndoDrawing: onUndoWorkingDrawing,
  onRedoDrawing: onRedoWorkingDrawing,
  magnetMode = 'none',
  onCycleMagnet,
  stayInDrawingMode = false,
  positions,
  orders,
  tick,
  liveCandle,
  pipDigits,
  symbolInfo,
  onModifyPosition,
  replayTradeEvents,
  activePlugins = [],
  replayPickerActive = false,
  replayCursorTimestamp = null,
  replayHistoryCutoffTimestamp,
  onReplayPick,
  onReplayPicked,
  showDrawingToolRail = true,
  onTogglePlugin,
  accountEquity = 0,
  accountId,
  onClearDrawings: onClearWorkingDrawings,
  onClearIndicators,
  isReplaying = false,
}: ChartPanelProps) {
  const translate = useTerminalText();
  const queryClient = useQueryClient();
  const lastCandleRef = useRef<CandlestickData<Time> | null>(null);
  const liveCandleTsRef = useRef<number>(0);
  const legendVolRef = useRef<number>(0);
  const lastGapRefetchAtRef = useRef<number>(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const lineSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const priceVariantsRef = useRef<ReturnType<typeof createPriceVariants> | null>(null);
  const chartTypeRef = useRef(chartType);
  chartTypeRef.current = chartType;
  const priceForScaleRef = useRef<number | null>(null);

  // Scroll-triggered historical extension — older bars prepended as the user
  // scrolls left past what the initial deep-fetch already loaded.
  const [history, setHistory] = useState<{
    scope: string;
    replay: boolean;
    bars: Candle[];
  }>();
  const dataScope = `${selectedSymbol}:${timeframe}`;
  const historicalExtra =
    history?.scope === dataScope && (isReplaying || !history.replay)
      ? history.bars
      : EMPTY_HISTORY;
  const historyLoaderRef = useRef<ReturnType<typeof createCandleHistoryLoader> | null>(
    null,
  );
  const [historyStatus, setHistoryStatus] = useState<HistoryStatus>({
    loading: false,
    error: null,
  });
  useMarketDataNotice({
    error: historyStatus.error,
    scope: `chart:${analysisPanelId ?? selectedSymbol}:history`,
    symbol: selectedSymbol,
    timeframe,
    history: true,
    retry: () => historyLoaderRef.current?.retry(),
  });
  const historyScopeRef = useRef('');
  const paintedHistoryScopeRef = useRef('');
  historyScopeRef.current = `${selectedSymbol}:${timeframe}:${isReplaying}`;
  const historyReplayRef = useRef(isReplaying);
  historyReplayRef.current = isReplaying;
  // Volume-profile resolution data never reads past the replay cursor.
  const intrabarCursorRef = useRef<number | null>(null);
  intrabarCursorRef.current = isReplaying ? (replayCursorTimestamp ?? 0) / 1000 : null;
  const previousReplayMode = useRef(isReplaying);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const priceLineRef = useRef<IPriceLine[]>([]);
  const drawingManagerRef = useRef<DrawingToolsManager | null>(null);
  // Current timeframe mirrored in a ref so the persistent chart's history
  // loader always fetches the active TF (the chart is no longer recreated on
  // TF change — see the TF-change effect below).
  const timeframeRef = useRef(timeframe);
  timeframeRef.current = timeframe;
  const chartPluginsRef = useRef<ISeriesPrimitive<Time>[]>([]);
  const bidLineRef = useRef<IPriceLine | null>(null);
  const askLineRef = useRef<IPriceLine | null>(null);
  const currentPriceLineRef = useRef<IPriceLine | null>(null);

  // ── SL/TP drag-to-edit state ──
  const slTpLinesRef = useRef<SlTpMap>(new Map());

  // Increments every time the chart instance is (re)created. Hooks that bind
  // DOM/series listeners (SL/TP drag, challenge levels) depend on this so they
  // re-bind against the live chart — without it they'd capture null refs on
  // mount (the create-effect runs after them) and never attach.
  const [chartEpoch, setChartEpoch] = useState(0);
  const [drawingRailBounds, setDrawingRailBounds] =
    useState<DrawingToolRailBounds | null>(null);
  const measureDrawingRail = useCallback((bounds: DrawingToolRailBounds | null) => {
    setDrawingRailBounds((current) => {
      if (
        current?.width === bounds?.width &&
        current?.height === bounds?.height &&
        current?.left === bounds?.left &&
        current?.right === bounds?.right &&
        current?.top === bounds?.top &&
        current?.bottom === bounds?.bottom
      ) {
        return current;
      }

      return bounds;
    });
  }, []);
  const timeframeResetPendingRef = useRef(false);
  const replayFollowRef = useRef(true);
  const paintedReplayCursorRef = useRef<number | null>(null);
  const replayRangeBeforeTimeframeRef = useRef<Range<Time> | null>(null);
  const replayPickerRangeRef = useRef<LogicalRange | null>(null);
  const previousReplayPickerRef = useRef(false);

  // OHLCV legend state
  const [legend, setLegend] = useState<OhlcvLegend | null>(null);
  const [showHoverVolume, setShowHoverVolume] = useState(false);
  const [crosshairTimeLabel, setCrosshairTimeLabel] = useState<{
    x: number;
    time: Time;
  } | null>(null);
  // True once the legend has been restored to the latest bar after the crosshair
  // left the series — prevents re-setting (and re-rendering) on every off-series
  // mouse move while the cursor sits outside the plotted data.
  const legendRestoredRef = useRef(true);

  const chartPrefs = useChartPreferences(chartPreferencesProfileId);
  const priceOffset = useSymbolPriceOffset(selectedSymbol);
  const chartPrefsRef = useRef(chartPrefs);
  chartPrefsRef.current = chartPrefs;
  const extendTimeScaleRef = useRef(chartPrefs.extendTimeScale);
  extendTimeScaleRef.current = chartPrefs.extendTimeScale;
  const priceScaleDigits = getPriceScalePrecision(
    chartPrefs.priceScaleDecimals,
    pipDigits,
  );
  useLayoutEffect(() => {
    const chart = chartRef.current;
    const container = containerRef.current;
    if (!chart || !container || !chartPrefs.drawingToolbarStick) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      const width = container.clientWidth;
      const height = container.clientHeight;
      if (width > 0 && height > 0) {
        chart.resize(width, height);
      }
    });

    return () => cancelAnimationFrame(frame);
  }, [
    chartPrefs.drawingToolbarDock,
    chartPrefs.drawingToolbarStick,
    drawingRailBounds?.width,
    drawingRailBounds?.height,
  ]);
  const exchangeTimeZone = symbolInfo?.sessionTimezone;
  const displayTimeZone = resolveChartTimeZone(chartPrefs.timeZone, exchangeTimeZone);
  const futureTimeFormatter = useMemo(
    () =>
      createChartTimeFormatters(displayTimeZone, TF_INTERVAL_MS[timeframe] <= 60_000)
        .timeFormatter,
    [displayTimeZone, timeframe],
  );
  // Theme palette with the user's Chart Settings color overrides applied.
  // Everything downstream (chart options, bid/ask lines, position overlays,
  // volume bars) reads from this merged object.
  const colors = useMemo(
    () =>
      mergeChartColors(
        isDark ? CHART_COLORS.dark : CHART_COLORS.light,
        chartPrefs,
        chartPrefs.accentColor,
      ),
    [isDark, chartPrefs],
  );
  const chartColorsRef = useRef(colors);
  chartColorsRef.current = colors;

  // Reset historical extension whenever symbol or timeframe changes so stale
  // out-of-range candles from the previous view are never mixed into new data.
  useEffect(() => {
    setHistory(undefined);
    historyLoaderRef.current?.reset();
    lastGapRefetchAtRef.current = 0;
  }, [selectedSymbol, timeframe]);
  useEffect(() => {
    if (previousReplayMode.current && !isReplaying) {
      setHistory(undefined);
    }
    previousReplayMode.current = isReplaying;
    historyLoaderRef.current?.reset();
  }, [isReplaying]);

  // ── Drawing selection (floating toolbar / settings dialog / object tree) ──
  const [selectedDrawingIds, setSelectedDrawingIds] = useState<string[]>([]);
  const [showDrawingSettings, setShowDrawingSettings] = useState(false);
  const [settingsDrawingId, setSettingsDrawingId] = useState<string | null>(null);
  const [textEditId, setTextEditId] = useState<string | null>(null);
  const objectTreeOpen = useObjectTreeStore((state) => state.open);
  const setObjectTreeOpen = useObjectTreeStore((state) => state.setOpen);
  // One workspace tree, rendered by whichever pane is active.
  const showObjectTree = objectTreeOpen && analysisActive;
  const [contextMenu, setContextMenu] = useState<{
    id: string;
    x: number;
    y: number;
  } | null>(null);
  const analysisUserId = useAuthStore((state) => state.user?.id ?? null);
  const analysisScope = JSON.stringify([analysisUserId, selectedSymbol, analysisPanelId]);
  const [analysisViewport, setAnalysisViewport] = useState<{
    scope: string;
    timeframe: Timeframe;
    value: AnalysisViewport;
  }>();
  const fetchedAnalysisViewport = useRef<typeof analysisViewport>(undefined);
  const analysisContext = useChartAnalysisContext();
  const analysisWorkspace = useDrawingAnalysisWorkspace({
    owner: analysisUserId,
    symbol: selectedSymbol,
    timeframe,
    panelId: analysisPanelId,
    drawings: workingDrawings,
    onAdd: onAddWorkingDrawing,
    onUpdate: onUpdateWorkingDrawing,
    onRemove: onRemoveWorkingDrawing,
    onClear: onClearWorkingDrawings,
    onUndo: onUndoWorkingDrawing,
    onRedo: onRedoWorkingDrawing,
    getViewport: () => {
      const range = chartRef.current?.timeScale().getVisibleRange();

      return range && typeof range.from === 'number' && typeof range.to === 'number'
        ? { start: range.from, end: range.to }
        : undefined;
    },
    navigate: (targetTf, viewport) => {
      const effectiveTf = onAnalysisTimeframeChange ? targetTf : timeframe;
      setAnalysisViewport(
        viewport
          ? { scope: analysisScope, timeframe: effectiveTf, value: viewport }
          : undefined,
      );
      onAnalysisTimeframeChange?.(targetTf);
    },
  });
  const {
    host: analysisHost,
    add: onAddDrawing,
    update: onUpdateDrawing,
    remove: onRemoveDrawing,
    clear: onClearDrawings,
    undo: onUndoDrawing,
    redo: onRedoDrawing,
  } = analysisWorkspace;
  const drawings = analysisHost.drawings;
  const isEditingAnalysis = !!analysisHost.current;
  const editingAnalysisRef = useRef(isEditingAnalysis);
  editingAnalysisRef.current = isEditingAnalysis;
  const assistantData = useRef<{
    candles: Candle[];
    replay: boolean;
    priceOffset: number;
  }>({ candles: [], replay: false, priceOffset: 0 });
  const assistantHost = useMemo(
    () => ({
      ...analysisHost,
      paneId: analysisPanelId,
      tools: {
        capture: () => {
          const data = assistantData.current;
          const bars = normalizeCandles(data.candles);
          const range = chartRef.current?.timeScale().getVisibleRange();
          const visibleRange =
            range && typeof range.from === 'number' && typeof range.to === 'number'
              ? { from: range.from, to: range.to }
              : undefined;
          const visible = visibleRange
            ? bars.filter(
                (candle) =>
                  candle.time >= visibleRange.from && candle.time <= visibleRange.to,
              )
            : [];

          return {
            ...data,
            candles: (visible.length ? visible : bars).slice(-300),
            visibleRange,
          };
        },
        add: onAddDrawing,
        update: (drawing: DrawingLine) => onUpdateDrawing?.(drawing),
        remove: (id: string) => onRemoveDrawing?.(id),
      },
    }),
    [analysisHost, analysisPanelId, onAddDrawing, onUpdateDrawing, onRemoveDrawing],
  );
  usePublishChartAnalysis(analysisPanelId, assistantHost, analysisActive);
  useEffect(() => {
    setSelectedDrawingIds([]);
    setShowDrawingSettings(false);
    setContextMenu(null);
  }, [analysisScope, analysisHost.current?.id]);
  const saveAnalysisChanges = async () => {
    if (!analysisHost.current) {
      return;
    }
    try {
      const result = await analysisHost.save({
        name: analysisHost.current.name,
      });
      toast.success(
        translate('Analyses'),
        result.meta.status === 'pending'
          ? translate('Saved on this device. Waiting to sync.')
          : result.changedDuringSave
            ? translate('Analysis saved. Newer edits remain unsaved.')
            : translate('Changes saved.'),
      );
    } catch (error) {
      toast.error(
        translate('Analyses'),
        error instanceof Error
          ? translate(error.message)
          : translate('Could not save changes.'),
      );
    }
  };

  // ── Chart-wide context menu + settings dialog ──
  // When a right-click lands on a drawing the DrawingToolsManager opens the
  // drawing menu and sets this flag synchronously (native listeners fire before
  // React's delegated onContextMenu), so the chart menu stays closed.
  const drawingMenuOpenedRef = useRef(false);
  const [chartMenu, setChartMenu] = useState<{
    x: number;
    y: number;
    price: number | null;
    compact?: boolean;
  } | null>(null);
  const [showChartSettings, setShowChartSettings] = useState(false);
  // The style toolbar / settings dialog only apply to a single selection.
  const selectedDrawing = useMemo(
    () =>
      selectedDrawingIds.length === 1
        ? (drawings.find((d) => d.id === selectedDrawingIds[0]) ?? null)
        : null,
    [drawings, selectedDrawingIds],
  );

  // Settings remain attached to their object when a visibility edit removes
  // it from the manager's active selection.
  const overlayDrawing =
    showDrawingSettings && settingsDrawingId
      ? (drawings.find((drawing) => drawing.id === settingsDrawingId) ?? null)
      : selectedDrawing;
  const textEditDrawing = textEditId
    ? (drawings.find((drawing) => drawing.id === textEditId && !drawing.locked) ?? null)
    : null;
  // This same filter controls rendering, hit testing and price-axis labels.
  const visibleDrawings = useMemo(
    () => drawings.filter((d) => !d.hidden && drawingVisibleOnTimeframe(d, timeframe)),
    [drawings, timeframe],
  );

  // Stable refs so the chart-create effect doesn't re-run on every parent render
  // when these props are unstable (e.g. inline onAddDrawing).
  const drawingToolRef = useRef(drawingTool);
  const drawingsRef = useRef(visibleDrawings);
  const magnetRef = useRef(magnetMode);
  const stayInModeRef = useRef(stayInDrawingMode);
  const accountEquityRef = useRef(accountEquity);
  const styleDefaultsRef = useRef(getStyleDefaults());
  const onAddDrawingRef = useRef(onAddDrawing);
  const onHistoryLoadedRef = useRef(onHistoryLoaded);
  onHistoryLoadedRef.current = onHistoryLoaded;
  const onUpdateDrawingRef = useRef(onUpdateDrawing);
  const onRemoveDrawingRef = useRef(onRemoveDrawing);
  const onDrawingCompleteRef = useRef(onDrawingComplete);
  const onDrawingToolSelectRef = useRef(onDrawingToolSelect);
  const onUndoDrawingRef = useRef(onUndoDrawing);
  const onRedoDrawingRef = useRef(onRedoDrawing);
  useDrawingManagerBindings({
    drawingToolRef,
    drawingTool,
    drawingManagerRef,
    drawingsRef,
    visibleDrawings,
    magnetRef,
    magnetMode,
    accountEquityRef,
    accountEquity,
    chartPrefs,
    colors,
    chartEpoch,
    styleDefaultsRef,
    stayInModeRef,
    stayInDrawingMode,
    onAddDrawingRef,
    onAddDrawing,
    onUpdateDrawingRef,
    onUpdateDrawing,
    onRemoveDrawingRef,
    onRemoveDrawing,
    onDrawingCompleteRef,
    onDrawingComplete,
    onDrawingToolSelectRef,
    onDrawingToolSelect,
    onUndoDrawingRef,
    onUndoDrawing,
    onRedoDrawingRef,
    onRedoDrawing,
  });

  // Clone the selected drawing, offset 5 bars right so the copy is visible.
  const handleCloneDrawing = useCallback(() => {
    const d = selectedDrawing;
    if (!d) {
      return;
    }
    const offsetSec = ((TF_INTERVAL_MS[timeframe] ?? 60_000) / 1000) * 5;
    onAddDrawing({
      ...d,
      id: createUuid(),
      time: d.time != null ? d.time + offsetSec : undefined,
      time2: d.time2 != null ? d.time2 + offsetSec : undefined,
      time3: d.time3 != null ? d.time3 + offsetSec : undefined,
      ...(d.pathPoints
        ? {
            pathPoints: d.pathPoints.map((point) => ({
              ...point,
              time: point.time + offsetSec,
            })),
          }
        : {}),
    });
  }, [selectedDrawing, timeframe, onAddDrawing]);

  // Z-order: bring to front = above the current max, send to back = below min.
  const handleReorderDrawing = useCallback(
    (d: DrawingLine, dir: 'front' | 'back') => {
      const zs = drawings.map((x) => x.zIndex ?? 0);
      const zIndex = dir === 'front' ? Math.max(...zs, 0) + 1 : Math.min(...zs, 0) - 1;
      onUpdateDrawing?.({ ...d, zIndex });
    },
    [drawings, onUpdateDrawing],
  );

  // Hidden drawings remain editable from the object tree, including a drawing
  // whose timeframe checklist is empty.
  const handleObjectTreeSelect = useCallback(
    (d: DrawingLine) => {
      drawingManagerRef.current?.revealDrawing(d.id);
      if (d.hidden || !drawingVisibleOnTimeframe(d, timeframe)) {
        setSettingsDrawingId(d.id);
        setShowDrawingSettings(true);

        return;
      }
      drawingManagerRef.current?.setSelection([d.id]);
    },
    [timeframe],
  );

  // ── Extracted hooks ────────────────────────────────────────
  // Merge scroll-loaded historical extension (older) with the live data (newer).
  // useChartData deduplicates by timestamp, so overlap is safe.
  const replayHistoricalExtra = useMemo(
    () =>
      isReplaying && replayCursorTimestamp != null
        ? historicalExtra.filter(
            (candle) =>
              Number(candle.time) * 1_000 <=
              (replayHistoryCutoffTimestamp ?? replayCursorTimestamp),
          )
        : historicalExtra,
    [historicalExtra, isReplaying, replayCursorTimestamp, replayHistoryCutoffTimestamp],
  );
  const allCandles = useMemo(
    () =>
      replayHistoricalExtra.length === 0
        ? candles
        : [...replayHistoricalExtra, ...candles],
    [replayHistoricalExtra, candles],
  );
  const { chartData, volumeData } = useChartData(allCandles, colors);
  assistantData.current = {
    candles: candlesArePlaceholder ? [] : allCandles,
    replay: !!isReplaying,
    priceOffset,
  };
  useAnalysisViewport({
    analysisViewport,
    analysisScope,
    timeframe,
    candlesArePlaceholder,
    chartData,
    chartRef,
    setAnalysisViewport,
    isEditingAnalysis,
    isReplaying,
    fetchedAnalysisViewport,
    selectedSymbol,
    setHistory,
    chartEpoch,
  });

  const {
    newsConfig,
    setNewsConfig,
    showNewsConfigDialog,
    setShowNewsConfigDialog,
    newsPopup,
    setNewsPopup,
    newsMarkers,
  } = useNewsOverlay(containerRef, chartRef, selectedSymbol, isDark, chartData);

  const dragPrice = useSlTpDrag(
    containerRef,
    chartRef,
    candleSeriesRef,
    slTpLinesRef,
    drawingTool,
    onModifyPosition,
    pipDigits,
    symbolInfo,
    chartEpoch,
  );

  // ── Challenge-aware rule levels (daily loss / max DD / profit target) ──
  // A live MT5 account (default terminal or instance) uses Core's per-account
  // rules; the legacy paper account keeps its original metrics path.
  const liveChallengeInstanceId = useLiveTradingStore((state) =>
    state.mode === 'live' && state.identity
      ? (state.identity.instanceId ?? 'default')
      : null,
  );
  const liveChallengeBalance = useLiveTradingStore((state) => state.identity?.balance);
  const challengeInstanceId = isReplaying ? null : liveChallengeInstanceId;
  const challengeAccountAvailable = !!accountId || !!challengeInstanceId;
  const challengeFlags = useMemo(
    () => ({
      enabled: chartPrefs.challengeOverlay && challengeAccountAvailable,
      dailyLoss: chartPrefs.challengeDailyLossLine,
      maxDrawdown: chartPrefs.challengeMaxDrawdownLine,
      profitTarget: chartPrefs.challengeProfitTargetLine,
    }),
    [
      chartPrefs.challengeOverlay,
      chartPrefs.challengeDailyLossLine,
      chartPrefs.challengeMaxDrawdownLine,
      chartPrefs.challengeProfitTargetLine,
      challengeAccountAvailable,
    ],
  );
  useChallengeLevels({
    accountId: challengeInstanceId ? null : accountId,
    challengeInstanceId,
    selectedSymbol,
    positions,
    tick,
    contractSize: symbolInfo?.contractSize || 100000,
    accountEquity,
    candleSeriesRef,
    flags: challengeFlags,
    chartEpoch,
    profitTargetColor: colors.tpLine,
  });

  // ── Chart context-menu actions ──
  const handleChartContextMenu = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      if (drawingMenuOpenedRef.current) {
        drawingMenuOpenedRef.current = false;

        return;
      }
      const rect = e.currentTarget.getBoundingClientRect();
      const raw = candleSeriesRef.current?.coordinateToPrice(e.clientY - rect.top);
      const price = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
      setChartMenu({ x: e.clientX, y: e.clientY, price });
    },
    [setChartMenu],
  );

  const handleResetView = useCallback(() => {
    replayFollowRef.current = true;
    const chart = chartRef.current;
    if (!chart) {
      return;
    }
    const timeScale = chart.timeScale();
    const width = timeScale.width?.() ?? 1000;
    const barSpacing = chartTypeRef.current === 'footprint' ? (width < 520 ? 44 : 88) : 6;
    timeScale.resetTimeScale();
    timeScale.applyOptions({ barSpacing });
    chart.priceScale('right').applyOptions({ autoScale: true });
    // The visible range still describes the previous zoom here: size the future
    // gap from the reset spacing, or a zoomed-out view leaves the bars far left.
    applyFutureTimeExtension(chart, extendTimeScaleRef.current, width / barSpacing);
    timeScale.scrollToRealTime();
  }, []);

  const {
    copyPrice: handleCopyPrice,
    addAlert: handleAddAlert,
    quickOrderMenu,
  } = useChartPriceActions({
    symbol: selectedSymbol,
    symbolInfo,
    timeframe,
    pipDigits,
    priceOffset,
    tick,
    isReplaying,
    onAddDrawing,
    translate,
  });

  const instances = useTerminalIndicators(analysisPanelId);
  // Per-instance timeframe visibility; ICT modules apply their own settings-based check.
  const timeframeInstances = useMemo(
    () => instances && instancesForTimeframe(instances, timeframe),
    [instances, timeframe],
  );
  useInstanceIndicators(
    chartRef,
    candleSeriesRef,
    chartData,
    timeframeInstances,
    priceOffset,
    priceScaleDigits,
    candles,
  );
  useIndicators(
    chartRef,
    candleSeriesRef,
    chartData,
    instances ? [] : activeIndicators,
    isDark,
    priceOffset,
    priceScaleDigits,
  );

  // ── Replay trade event markers ─────────────────────────────
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series) {
      return;
    }
    if (!replayTradeEvents || replayTradeEvents.length === 0) {
      series.setMarkers([]);

      return;
    }
    const markers: SeriesMarker<Time>[] = [];
    for (const ev of replayTradeEvents) {
      const marker = buildReplayMarker(ev, timeframe, colors.up);
      if (marker) {
        markers.push(marker);
      }
    }
    // lightweight-charts requires markers sorted by time ascending
    markers.sort((a, b) => (a.time as number) - (b.time as number));
    series.setMarkers(markers);

    return () => {
      series.setMarkers([]);
    };
  }, [replayTradeEvents, timeframe, colors.up]);

  const selectedSymbolRef = useRef(selectedSymbol);
  selectedSymbolRef.current = selectedSymbol;
  useChartLifecycle({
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
  });
  const pluginCrosshair = resolveCrosshairVisibility(
    {
      showVertical: chartPrefs.showCrosshairVertical,
      showHorizontal: chartPrefs.showCrosshairHorizontal,
    },
    activePlugins,
  );

  useChartOptions({
    candleSeriesRef,
    lineSeriesRef,
    priceScaleDigits,
    priceOffset,
    drawingManagerRef,
    chartEpoch,
    chartRef,
    colors,
    displayTimeZone,
    timeframe,
    chartPrefs,
    setCrosshairTimeLabel,
    selectedSymbol,
    pluginCrosshair,
    chartType,
    priceVariantsRef,
    priceForScaleRef,
    volumeSeriesRef,
    isReplaying,
    replayRangeBeforeTimeframeRef,
    timeframeRef,
    timeframeResetPendingRef,
    extendTimeScaleRef,
    handleResetView,
  });
  const lastLoadKeyRef = useRef<string>('');
  const lastSourceCandlesRef = useRef<Candle[] | null>(null);
  const latestLiveCandleRef = useRef<typeof liveCandle | undefined>(undefined);
  const liveTailRequestRef = useRef<((bucket: number) => boolean) | null>(null);
  const latestTickRef = useRef(tick);
  latestTickRef.current = tick;
  const projectionBarTime = lastCandleRef.current?.time;
  const projectedOverlayDrawing = useMemo(
    () =>
      overlayDrawing
        ? (drawingManagerRef.current?.getResolvedDrawing?.(
            overlayDrawing.id,
            overlayDrawing,
          ) ?? overlayDrawing)
        : null,
    [overlayDrawing, chartEpoch, timeframe, showDrawingSettings, projectionBarTime],
  );

  // Bundle the refs/config the real-time helpers need. Memoised so the live
  // effects can depend on `makeRtCtx` directly — it changes identity exactly when
  // colors / timeframe / symbol / queryClient change, so re-run timing matches
  // listing those values individually (refs and setLegend are stable).
  const makeRtCtx = useCallback(
    (series: ISeriesApi<'Candlestick'>): RtCtx => ({
      series,
      volume: volumeSeriesRef.current,
      lastCandle: lastCandleRef,
      liveCandleTs: liveCandleTsRef,
      legendVol: legendVolRef,
      gapAt: lastGapRefetchAtRef,
      bidLine: bidLineRef,
      askLine: askLineRef,
      currentPriceLine: currentPriceLineRef,
      colors,
      currentPriceLineColor: chartPrefs.colorCurrentPriceLine || colors.lastPriceUp,
      timeframe,
      symbol: selectedSymbol,
      qc: queryClient,
      setLegend,
      requestTail: (bucket) => liveTailRequestRef.current?.(bucket) ?? false,
    }),
    [chartPrefs.colorCurrentPriceLine, colors, timeframe, selectedSymbol, queryClient],
  );

  // Keep latest live candle in a ref (avoids stale closure in setData effect)
  useEffect(() => {
    latestLiveCandleRef.current = liveCandle;
  }, [liveCandle]);

  const handleReplayPickerClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const chart = chartRef.current;
      const container = containerRef.current;
      if (!chart || !container || !onReplayPick) {
        return;
      }
      if (!container.contains(event.target as Node)) {
        return;
      }
      const rect = container.getBoundingClientRect();
      const time = chart.timeScale().coordinateToTime(event.clientX - rect.left);
      if (typeof time === 'number') {
        onReplayPick(time * 1000);
        onReplayPicked?.();
      }
    },
    [onReplayPick, onReplayPicked],
  );

  const [replayPickerX, setReplayPickerX] = useState<number | null>(null);
  const handleReplayPickerMove = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!replayPickerActive || !containerRef.current) {
        return;
      }
      const rect = containerRef.current.getBoundingClientRect();
      setReplayPickerX(Math.max(0, Math.min(rect.width, event.clientX - rect.left)));
    },
    [replayPickerActive, setReplayPickerX],
  );

  const replayCursorX =
    isReplaying &&
    replayPickerActive &&
    replayCursorTimestamp != null &&
    containerRef.current
      ? chartRef.current
          ?.timeScale()
          .timeToCoordinate((replayCursorTimestamp / 1000) as Time)
      : null;
  const activeReplayPickerX = replayPickerX ?? replayCursorX;

  useEffect(() => {
    if (!isReplaying || !replayPickerActive || replayCursorTimestamp == null) {
      if (!replayPickerActive) {
        setReplayPickerX(null);
      }

      return;
    }
    let frame = 0;
    const updatePickerLine = () => {
      const chart = chartRef.current;
      const coordinate = chart
        ?.timeScale()
        .timeToCoordinate((replayCursorTimestamp / 1000) as Time);
      if (coordinate != null) {
        setReplayPickerX(coordinate);
      }
    };
    // The replay data expansion runs in an effect too; wait one paint so the
    // time scale has the complete candle set before converting time to X.
    frame = requestAnimationFrame(() => {
      updatePickerLine();
      frame = requestAnimationFrame(updatePickerLine);
    });

    return () => cancelAnimationFrame(frame);
  }, [chartEpoch, isReplaying, replayPickerActive, replayCursorTimestamp]);

  useEffect(() => {
    if (replayPickerActive || previousReplayPickerRef.current) {
      replayFollowRef.current = true;
    }
    if (replayPickerActive && !previousReplayPickerRef.current) {
      replayPickerRangeRef.current =
        chartRef.current?.timeScale().getVisibleLogicalRange() ?? null;
    }
    if (!replayPickerActive) {
      replayPickerRangeRef.current = null;
    }
    previousReplayPickerRef.current = replayPickerActive;
  }, [chartEpoch, replayPickerActive]);
  useChartHistoryPaint({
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
    chartEpoch,
  });

  useChartRealtime({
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
  });

  usePriceLineAlerts({
    tick,
    drawingsRef,
    pausedRef: editingAnalysisRef,
    symbol: selectedSymbol,
    pipDigits,
    priceOffset,
    translate,
  });

  useChartRecovery({
    selectedSymbol,
    timeframe,
    queryClient,
    isReplaying,
    lastCandleRef,
    lastGapRefetchAtRef,
    chartRef,
    historyLoaderRef,
  });

  // ── Chart plugin overlays ──────────────────────────────────
  // Re-runs when active plugins change or the chart is recreated (isDark /
  // symbol / timeframe), so primitives are always attached to the live series.
  const symbolCategory = symbolInfo?.category;
  useEffect(() => {
    if (!candleSeriesRef.current) {
      return;
    }
    const series = candleSeriesRef.current;
    detachPlugins(series, chartPluginsRef.current);
    chartPluginsRef.current = [];
    attachPlugins(
      series,
      activePlugins,
      {
        isDark,
        timeframe,
        timeFormatter: futureTimeFormatter,
        volumeSeries: () => volumeSeriesRef.current,
        symbolCategory,
        symbol: selectedSymbol,
        exchangeTimeZone,
        sessionOpen: symbolInfo?.tradingHoursStart,
        sessionBreakColor: chartPrefs.colorSessionBreaks,
        sessionBreakWidth: chartPrefs.sessionBreakWidth,
        sessionBreakStyle: chartPrefs.sessionBreakStyle,
      },
      chartPluginsRef.current,
    );
  }, [
    activePlugins,
    isDark,
    selectedSymbol,
    timeframe,
    futureTimeFormatter,
    symbolCategory,
    exchangeTimeZone,
    symbolInfo?.tradingHoursStart,
    chartPrefs.colorSessionBreaks,
    chartPrefs.sessionBreakWidth,
    chartPrefs.sessionBreakStyle,
    chartEpoch,
  ]);

  // ── One current-price line and optional bid/ask lines ──────
  // applyBidAskLines moves the existing price lines in-place (applyOptions) or
  // creates them — remove+create would force two full chart redraws per tick.
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series) {
      return;
    }
    applyBidAskLines(
      tick,
      {
        ...chartPrefs,
        isReplaying,
      },
      makeRtCtx(series),
    );
  }, [tick, liveCandle, chartData, chartEpoch, isReplaying, chartPrefs, makeRtCtx]);

  // ── Position/order overlays ────────────────────────────────
  const positionOverlayKey = JSON.stringify([
    positions
      .filter((p) => p.symbolName === selectedSymbol)
      .map((p) => [p.id, p.side, p.quantity, p.entryPrice, p.stopLoss, p.takeProfit]),
    orders
      .filter((o) => o.symbolName === selectedSymbol)
      .map((o) => [
        o.id,
        o.side,
        o.type,
        o.status,
        o.quantity,
        o.price,
        o.stopPrice,
        o.stopLoss,
        o.takeProfit,
      ]),
  ]);
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series) {
      return;
    }
    const lines = priceLineRef.current;
    clearPriceLines(series, lines);
    priceLineRef.current = [];
    slTpLinesRef.current.clear();
    if (!chartPrefs.overlayPositionsOnChart || useLiveTradingStore.getState().account) {
      return;
    }

    const opts: OverlayOpts = {
      symbol: selectedSymbol,
      colors,
      contractSize: symbolInfo?.contractSize || 100000,
    };
    for (const pos of positions) {
      addPositionOverlay(series, pos, opts, priceLineRef.current, slTpLinesRef.current);
    }
    for (const ord of orders) {
      addOrderOverlay(
        series,
        ord,
        selectedSymbol,
        colors.orderLine,
        priceLineRef.current,
      );
    }
  }, [
    positionOverlayKey,
    selectedSymbol,
    chartEpoch,
    symbolInfo?.contractSize,
    colors,
    chartPrefs.overlayPositionsOnChart,
  ]);

  const latestBar = candleSeriesRef.current?.data().at(-1);
  const inputBar = chartData[chartData.length - 1];
  const countdownBar = isReplaying ? inputBar : (latestBar ?? inputBar);
  const visibleOpenMs =
    typeof countdownBar?.time === 'number' ? countdownBar.time * 1_000 : null;
  const countdown = useCandleCountdown({
    openMs:
      !isReplaying && liveCandle
        ? Math.max(visibleOpenMs ?? 0, toUnixMs(liveCandle.timestamp))
        : visibleOpenMs,
    timeframe,
    isReplaying,
    cursor: replayCursorTimestamp,
    symbolInfo,
    enabled: chartPrefs.showCountdown,
  });
  const currentPrice = resolveChartPrice(
    tick,
    isReplaying
      ? inputBar?.close
      : latestBar && 'close' in latestBar
        ? latestBar.close
        : undefined,
    isReplaying,
    typeof latestBar?.time === 'number' ? latestBar.time : undefined,
  );
  const currentPriceLabelFontSize = Math.max(
    8,
    Math.min(24, Number(chartPrefs.currentPriceLabelFontSize) || 11),
  );
  const configuredCountdownFontSize = Number(chartPrefs.currentPriceCountdownFontSize);
  const currentPriceCountdownFontSize =
    chartPrefs.currentPriceCountdownFontSize &&
    Number.isFinite(configuredCountdownFontSize)
      ? Math.max(8, Math.min(24, configuredCountdownFontSize))
      : Math.max(8, currentPriceLabelFontSize - 1);
  const configuredCountdownPaddingTop = Number(
    chartPrefs.currentPriceCountdownPaddingTop,
  );
  const currentPriceCountdownPaddingTop = Number.isFinite(configuredCountdownPaddingTop)
    ? Math.max(0, Math.min(12, configuredCountdownPaddingTop))
    : 1.5;
  priceForScaleRef.current = currentPrice;
  const currentPriceY =
    currentPrice == null
      ? null
      : (candleSeriesRef.current?.priceToCoordinate(currentPrice) ?? null);
  const { priceScaleWidth, currentPriceBadgeRef, updateCurrentPriceBadgePosition } =
    useCurrentPriceBadge({
      candleSeriesRef,
      chartRef,
      containerRef,
      currentPrice,
      chartEpoch,
      chartData,
      isReplaying,
    });
  const nativePriceLabelWidth =
    currentPrice == null
      ? 0
      : ((currentPrice + priceOffset).toFixed(priceScaleDigits).length + 6) * 7 + 8;

  return (
    <div
      className="chart-pane relative flex h-full w-full min-h-0 min-w-0 flex-col"
      onPointerDownCapture={(event) => {
        if (containerRef.current?.contains(event.target as Node)) {
          replayFollowRef.current = false;
        }
      }}
      onClickCapture={replayPickerActive ? handleReplayPickerClick : undefined}
      onMouseMove={(event) => {
        if (replayPickerActive) {
          handleReplayPickerMove(event);
        }
        updateCurrentPriceBadgePosition();
      }}
      onWheel={() => {
        replayFollowRef.current = false;
        updateCurrentPriceBadgePosition();
      }}
      onMouseLeave={() => {
        setCrosshairTimeLabel(null);
        if (replayPickerActive) {
          setReplayPickerX(null);
        }
      }}
    >
      <div className="relative min-h-0 min-w-0 flex-1">
        {/* All chart overlays share native plot coordinates; the rail stays outside. */}
        <div
          className="absolute inset-0"
          data-chart-plot
          style={
            showDrawingToolRail && chartPrefs.drawingToolbarStick && drawingRailBounds
              ? {
                  top:
                    chartPrefs.drawingToolbarDock === 'top'
                      ? drawingRailBounds.height
                      : 0,
                  right:
                    chartPrefs.drawingToolbarDock === 'right'
                      ? drawingRailBounds.width
                      : 0,
                  bottom:
                    chartPrefs.drawingToolbarDock === 'bottom'
                      ? drawingRailBounds.height
                      : 0,
                  left:
                    chartPrefs.drawingToolbarDock === 'left'
                      ? drawingRailBounds.width
                      : 0,
                }
              : undefined
          }
        >
          {analysisHost.current && (
            <div
              role="status"
              className="absolute bottom-10 left-2 z-30 flex max-w-[calc(100%-24px)] flex-wrap items-center gap-2 rounded border border-border bg-card px-2 py-1 text-[11px]"
            >
              <ControlButton
                type="button"
                onClick={() => analysisContext?.openLibrary()}
                className="max-w-60 truncate"
                title={analysisHost.current.name}
              >
                {translate('Editing')}: {analysisHost.current.name}
                {analysisHost.current.dirty ? ` · ${translate('Unsaved changes')}` : ''}
              </ControlButton>
              <ControlButton
                type="button"
                disabled={analysisHost.saving}
                onClick={() => void saveAnalysisChanges()}
                className="shrink-0 text-primary hover:underline disabled:opacity-50"
              >
                {analysisHost.saving ? translate('Saving…') : translate('Save changes')}
              </ControlButton>
              <span className="h-3 border-l border-border" />
              <ControlButton
                type="button"
                aria-label={translate('Back to current analysis')}
                disabled={analysisHost.saving}
                onClick={analysisHost.close}
                className="shrink-0 text-muted-foreground hover:text-foreground disabled:opacity-50"
              >
                {translate('Back to current')}
              </ControlButton>
              {analysisHost.draftError && (
                <span className="w-full text-destructive">{analysisHost.draftError}</span>
              )}
            </div>
          )}
          <TradeHistoryMarkers
            chartRef={chartRef}
            seriesRef={candleSeriesRef}
            lineSeriesRef={lineSeriesRef}
            chartType={chartType}
            chartEpoch={chartEpoch}
            symbol={selectedSymbol}
            data={chartData}
            replay={isReplaying}
          />
          {/* Per-chart ICT overlay and its persistent input editor. */}
          {activeIndicators.includes('SMC_FUSION') && (
            <SmcFusionIndicator
              chartRef={chartRef}
              seriesRef={candleSeriesRef}
              lineSeriesRef={lineSeriesRef}
              volumeRef={volumeSeriesRef}
              chartEpoch={chartEpoch}
              scope={indicatorSettingsKey}
              symbol={selectedSymbol}
              timeframe={timeframe}
              chartType={chartType}
              data={chartData}
              replay={isReplaying}
              replayCursor={replayCursorTimestamp}
              tickSize={symbolInfo?.tickSize ?? getMinMove(pipDigits)}
              accent={chartPrefs.accentColor || '#089981'}
              accountEquity={accountEquity}
              priceOffset={priceOffset}
            />
          )}
          {(chartType === 'bubble' ||
            instances?.some(
              (instance) =>
                instance.enabled &&
                (instance.definitionId.startsWith('zonetrading.') ||
                  instance.definitionId === 'ict.market-structure'),
            )) && (
            <NativeStudies
              chartRef={chartRef}
              seriesRef={candleSeriesRef}
              volumeRef={volumeSeriesRef}
              chartEpoch={chartEpoch}
              data={chartData}
              symbol={selectedSymbol}
              seconds={TF_INTERVAL_MS[timeframe] / 1000}
              replay={isReplaying}
              cursor={replayCursorTimestamp}
              instances={timeframeInstances ?? []}
              bubble={chartType === 'bubble'}
              bubbleSettings={chartPrefs.bubbleSettings}
              upColor={colors.up}
              downColor={colors.down}
              background={colors.background}
              dark={isDark}
            />
          )}
          {chartType === 'footprint' && (
            <FootprintChart
              chartRef={chartRef}
              seriesRef={candleSeriesRef}
              chartEpoch={chartEpoch}
              symbol={selectedSymbol}
              seconds={TF_INTERVAL_MS[timeframe] / 1000}
              tickSize={symbolInfo?.tickSize ?? getMinMove(pipDigits)}
              settings={chartPrefs.footprintSettings}
              scope={indicatorSettingsKey}
              replay={isReplaying}
              cursor={replayCursorTimestamp}
              colors={{
                up: colors.up,
                down: colors.down,
                borderUp: colors.borderUp,
                borderDown: colors.borderDown,
                showBorders: chartPrefs.showCandleBorders,
                showWicks: chartPrefs.showWicks,
                text: colors.text,
                background: colors.background,
                dark: isDark,
              }}
            />
          )}
          <IctModuleIndicators
            instances={instances ?? []}
            chartRef={chartRef}
            seriesRef={candleSeriesRef}
            volumeRef={volumeSeriesRef}
            chartEpoch={chartEpoch}
            scope={indicatorSettingsKey}
            symbol={selectedSymbol}
            symbolInfo={symbolInfo}
            timeframe={timeframe}
            data={chartData}
            replay={isReplaying}
            replayCursor={replayCursorTimestamp}
          />
          {activeIndicators.includes('ICT') && (
            <IctIndicator
              chartRef={chartRef}
              seriesRef={candleSeriesRef}
              volumeRef={volumeSeriesRef}
              chartEpoch={chartEpoch}
              scope={indicatorSettingsKey}
              symbol={selectedSymbol}
              symbolInfo={symbolInfo}
              timeframe={timeframe}
              data={chartData}
              replayCursor={replayCursorTimestamp}
              replay={isReplaying}
            />
          )}
          {(activeIndicators.includes('ICT_HTF') ||
            activeIndicators.includes('DYNAMIC_PROFILE')) && (
            <OverlayIndicators
              active={activeIndicators}
              chartRef={chartRef}
              seriesRef={candleSeriesRef}
              lineSeriesRef={lineSeriesRef}
              volumeRef={volumeSeriesRef}
              chartType={chartType}
              chartEpoch={chartEpoch}
              scope={indicatorSettingsKey}
              symbol={selectedSymbol}
              timeframe={timeframe}
              data={chartData}
              replay={isReplaying}
              replayCursor={replayCursorTimestamp}
              dark={isDark}
              tickSize={symbolInfo?.tickSize ?? getMinMove(pipDigits)}
            />
          )}

          {/* OHLCV Legend Overlay */}
          <ChartLegendHeader
            priceOffset={priceOffset}
            selectedSymbol={selectedSymbol}
            timeframe={timeframe}
            legend={legend}
            tick={tick}
            pipDigits={pipDigits}
            showOhlcLegend={chartPrefs.showOhlcLegend}
            showVolume={showHoverVolume}
            showSymbolTimeframe={chartPrefs.showSymbolTimeframe}
            showBidAskSpread={chartPrefs.showBidAskSpread}
            toolbarStick={false}
            toolbarDock={chartPrefs.drawingToolbarDock}
          />
          {isReplaying && !replayPickerActive && (
            <>
              <ReplayOrderOverlay
                colors={colors}
                symbol={selectedSymbol}
                seriesRef={candleSeriesRef}
                chartRef={chartRef}
                containerRef={containerRef}
                chartEpoch={chartEpoch}
                priceOffset={priceOffset}
                labelMarginLeft={Math.min(
                  200,
                  Math.max(0, Number(chartPrefs.orderLevelLabelMarginLeft) || 0),
                )}
              />
            </>
          )}
          {!isReplaying && chartPrefs.overlayPositionsOnChart && !replayPickerActive && (
            <LiveOrderOverlay
              colors={colors}
              symbol={selectedSymbol}
              seriesRef={candleSeriesRef}
              chartRef={chartRef}
              containerRef={containerRef}
              chartEpoch={chartEpoch}
              priceOffset={priceOffset}
              labelMarginLeft={Math.min(
                200,
                Math.max(0, Number(chartPrefs.orderLevelLabelMarginLeft) || 0),
              )}
            />
          )}
          {currentPrice != null && currentPriceY != null && (
            <CurrentPriceBadge
              price={currentPrice + priceOffset}
              countdown={chartPrefs.showCountdown ? countdown : ''}
              top={currentPriceY}
              right={
                chartPrefs.showBidLine || chartPrefs.showAskLine
                  ? Math.max(priceScaleWidth, nativePriceLabelWidth) + 6
                  : 0
              }
              backgroundColor={chartPrefs.colorCurrentPriceBg || colors.lastPriceUp}
              textColor={chartPrefs.colorCurrentPriceText || '#ffffff'}
              digits={priceScaleDigits}
              fontSize={currentPriceLabelFontSize}
              width={Math.max(
                64,
                Math.min(240, Number(chartPrefs.currentPriceLabelWidth) || 92),
              )}
              marginRight={Math.max(
                0,
                Math.min(40, Number(chartPrefs.currentPriceLabelMarginRight) || 0),
              )}
              gap={Math.max(
                0,
                Math.min(24, Number(chartPrefs.currentPriceLabelGap) || 0),
              )}
              paddingLeft={Math.max(
                0,
                Math.min(24, Number(chartPrefs.currentPriceLabelPaddingLeft) || 0),
              )}
              paddingRight={Math.max(
                0,
                Math.min(24, Number(chartPrefs.currentPriceLabelPaddingRight) || 0),
              )}
              paddingY={Math.max(
                0,
                Math.min(12, Number(chartPrefs.currentPriceLabelPaddingY) || 0),
              )}
              countdownFontSize={currentPriceCountdownFontSize}
              countdownPaddingTop={currentPriceCountdownPaddingTop}
              countdownColor={
                chartPrefs.colorCurrentPriceCountdown ||
                chartPrefs.colorCurrentPriceText ||
                '#ffffff'
              }
              countdownColorIsCustom={Boolean(chartPrefs.colorCurrentPriceCountdown)}
              countdownPosition={chartPrefs.currentPriceCountdownPosition}
              badgeRef={currentPriceBadgeRef}
            />
          )}

          {/* Drag-to-edit tooltip */}
          {dragPrice && (
            <div
              className="absolute left-1/2 -translate-x-1/2 z-20 pointer-events-none"
              style={{ top: dragPrice.y - 32 }}
            >
              <div
                className={cn(
                  'px-2 py-1 rounded text-[11px] font-mono font-bold shadow-lg border',
                  dragPrice.field === 'TP'
                    ? 'bg-success/20 text-success border-success/40'
                    : 'bg-[#f6465d]/20 text-[#f6465d] border-[#f6465d]/40',
                )}
              >
                {dragPrice.field} → {(dragPrice.price + priceOffset).toFixed(pipDigits)}
                <span
                  className={
                    dragPrice.pnlUsd >= 0
                      ? 'ml-1.5 text-success'
                      : 'ml-1.5 text-[#f6465d]'
                  }
                >
                  {dragPrice.pnlUsd >= 0 ? '+' : ''}${dragPrice.pnlUsd.toFixed(2)}
                </span>
              </div>
            </div>
          )}

          {/* Selected-drawing floating toolbar / settings dialog */}
          <DrawingOverlays
            drawing={projectedOverlayDrawing}
            priceOffset={priceOffset}
            accountEquity={accountEquity}
            accentColor={chartPrefs.accentColor || colors.up}
            toolbarDock={chartPrefs.drawingToolbarDock}
            toolbarStick={false}
            showSettings={showDrawingSettings}
            currentTf={timeframe}
            onUpdate={(d) => onUpdateDrawing?.(d)}
            onClone={handleCloneDrawing}
            onRemove={() => overlayDrawing && onRemoveDrawing?.(overlayDrawing.id)}
            onOpenSettings={() => {
              setSettingsDrawingId(selectedDrawing?.id ?? null);
              setShowDrawingSettings(true);
            }}
            onCloseSettings={() => {
              setShowDrawingSettings(false);
              setSettingsDrawingId(null);
              if (
                overlayDrawing &&
                !overlayDrawing.hidden &&
                drawingVisibleOnTimeframe(overlayDrawing, timeframe)
              ) {
                drawingManagerRef.current?.setSelection([overlayDrawing.id]);
              }
            }}
          />

          {contextMenu && selectedDrawing && (
            <DrawingContextMenu
              drawing={selectedDrawing}
              x={contextMenu.x}
              y={contextMenu.y}
              onClose={() => setContextMenu(null)}
              onSettings={() => {
                setSettingsDrawingId(selectedDrawing.id);
                setShowDrawingSettings(true);
              }}
              onDuplicate={handleCloneDrawing}
              onReorder={(dir) => handleReorderDrawing(selectedDrawing, dir)}
              onToggleLock={() =>
                onUpdateDrawing?.({
                  ...selectedDrawing,
                  locked: !selectedDrawing.locked,
                })
              }
              onToggleAlert={() =>
                onUpdateDrawing?.({
                  ...selectedDrawing,
                  alertEnabled: !selectedDrawing.alertEnabled,
                })
              }
              onRemove={() => onRemoveDrawing?.(selectedDrawing.id)}
            />
          )}

          {/* Object tree: toggle button + panel listing every drawing on the symbol */}
          <ObjectTreeOverlay
            drawings={drawings}
            priceOffset={priceOffset}
            selectedIds={selectedDrawingIds}
            pipDigits={pipDigits}
            currentTf={timeframe}
            open={showObjectTree}
            onToggle={() => setObjectTreeOpen(false)}
            onSelect={handleObjectTreeSelect}
            onUpdate={(d) => onUpdateDrawing?.(d)}
            onRemove={(id) => onRemoveDrawing?.(id)}
            onReorder={handleReorderDrawing}
          />

          {/* News overlay (popup, config dialog, button) */}
          <NewsOverlay
            newsConfig={newsConfig}
            setNewsConfig={setNewsConfig}
            showNewsConfigDialog={showNewsConfigDialog}
            setShowNewsConfigDialog={setShowNewsConfigDialog}
            newsMarkers={newsMarkers}
            newsPopup={newsPopup}
            setNewsPopup={setNewsPopup}
            isDark={isDark}
            pipDigits={pipDigits}
            containerRef={containerRef}
          />

          {/* Chart-wide right-click menu (TradingView-style) */}
          {chartMenu && (
            <ChartContextMenu
              x={chartMenu.x}
              y={chartMenu.y}
              price={chartMenu.price}
              compact={chartMenu.compact}
              quickOrder={quickOrderMenu()}
              priceOffset={priceOffset}
              pipDigits={pipDigits}
              symbol={selectedSymbol}
              drawingsCount={visibleDrawings.length}
              indicatorsCount={activeIndicators.length}
              onClose={() => setChartMenu(null)}
              onResetView={handleResetView}
              onCopyPrice={handleCopyPrice}
              onAddAlert={handleAddAlert}
              onOpenObjectTree={() => setObjectTreeOpen(true)}
              onRemoveAllDrawings={onClearDrawings}
              onClearIndicators={onClearIndicators}
              onOpenSettings={() => setShowChartSettings(true)}
            />
          )}

          <ChartSettingsDialog
            symbol={selectedSymbol}
            symbolPrice={currentPrice ?? undefined}
            priceDigits={priceScaleDigits}
            open={showChartSettings}
            onClose={() => setShowChartSettings(false)}
            prefs={chartPrefs}
            isDark={isDark}
            activePlugins={activePlugins}
            onTogglePlugin={onTogglePlugin}
            onOpenNewsConfig={() => setShowNewsConfigDialog(true)}
            hasAccount={challengeAccountAvailable}
            challengeInstanceId={challengeInstanceId}
            challengeBalance={liveChallengeBalance}
            exchangeTimeZone={exchangeTimeZone}
            onUpdatePreferences={(patch) =>
              updateChartPreferences(patch, chartPreferencesProfileId)
            }
          />

          {/* Chart container — cursor is managed imperatively by DrawingToolsManager */}
          <div
            ref={containerRef}
            role="img"
            aria-label={`${selectedSymbol} ${timeframe} chart, ${chartData.length} bars`}
            className="h-full w-full"
            onContextMenu={handleChartContextMenu}
          />
          <ChartLoader
            loading={candlesLoading && !isReplaying}
            background={colors.background}
          />
          {textEditDrawing && drawingManagerRef.current && containerRef.current && (
            <DrawingTextEditor
              key={textEditDrawing.id}
              drawing={textEditDrawing}
              manager={drawingManagerRef.current}
              container={containerRef.current}
              onCommit={(text) => {
                setTextEditId(null);
                if (!text.trim()) {
                  onRemoveDrawingRef.current?.(textEditDrawing.id);
                } else if (text !== textEditDrawing.text) {
                  onUpdateDrawingRef.current?.({ ...textEditDrawing, text });
                }
              }}
              onCancel={() => {
                setTextEditId(null);
                // A text placed but never typed is not kept.
                if (!textEditDrawing.text?.trim()) {
                  onRemoveDrawingRef.current?.(textEditDrawing.id);
                }
              }}
            />
          )}
          {crosshairTimeLabel && chartPrefs.showCrosshairVertical && (
            <div
              className="pointer-events-none absolute z-[65] -translate-x-1/2 whitespace-nowrap rounded-sm px-2 py-1 leading-none shadow"
              style={{
                left: crosshairTimeLabel.x,
                bottom: Math.max(
                  0,
                  Math.min(40, Number(chartPrefs.crosshairTimeLabelMarginBottom) || 0),
                ),
                backgroundColor: chartPrefs.colorCrosshairTimeLabelBg || '#363a45',
                color: chartPrefs.colorCrosshairTimeLabelText || '#ffffff',
                fontSize: Math.max(
                  8,
                  Math.min(24, Number(chartPrefs.crosshairTimeLabelFontSize) || 11),
                ),
              }}
            >
              {futureTimeFormatter(crosshairTimeLabel.time)}
            </div>
          )}

          <PriceScaleQuickAdd
            chartRef={chartRef}
            seriesRef={candleSeriesRef}
            containerRef={containerRef}
            chartEpoch={chartEpoch}
            onOpen={(price, x, y) => setChartMenu({ x, y, price, compact: true })}
          />

          {/* Time-zone picker and settings in the axis corner. */}
          <ChartAxisControls
            chartRef={chartRef}
            containerRef={containerRef}
            chartEpoch={chartEpoch}
            timeZone={chartPrefs.timeZone}
            exchangeZone={exchangeTimeZone}
            referenceTime={isReplaying ? replayCursorTimestamp : null}
            backgroundColor={colors.background}
            onSettings={() => setShowChartSettings(true)}
          />

          {isReplaying && replayPickerActive && (
            <div className="pointer-events-none absolute inset-0 z-[60]">
              {activeReplayPickerX !== null && activeReplayPickerX !== undefined && (
                <>
                  <div
                    className="absolute bottom-0 top-0 bg-primary/[0.08]"
                    style={{ left: activeReplayPickerX, right: 0 }}
                  />
                  <div
                    className="absolute bottom-0 top-0 w-px bg-primary"
                    style={{ left: activeReplayPickerX }}
                  />
                  <div className="absolute left-1/2 top-3 -translate-x-1/2 rounded border border-primary/40 bg-card/90 px-2 py-1 text-[10px] text-primary shadow">
                    <TerminalText
                      label={'Click to choose this bar · wheel/drag still enabled'}
                    />
                  </div>
                </>
              )}
            </div>
          )}
        </div>
        {/* Left vertical tool rail (TradingView-style grouped flyouts) */}
        {showDrawingToolRail && (
          <DrawingToolRail
            positionStorageKey={`zonetrading:toolbar-position:${analysisPanelId}`}
            onBoundsChange={
              showDrawingToolRail && chartPrefs.drawingToolbarStick
                ? measureDrawingRail
                : undefined
            }
            accessory={
              chartType === 'footprint' ? (
                <FootprintToolbarControls
                  scope={indicatorSettingsKey}
                  compact={
                    chartPrefs.drawingToolbarStick
                      ? chartPrefs.drawingToolbarDock === 'left' ||
                        chartPrefs.drawingToolbarDock === 'right'
                      : chartPrefs.drawingToolbarOrientation === 'vertical'
                  }
                  vertical={
                    chartPrefs.drawingToolbarStick
                      ? chartPrefs.drawingToolbarDock === 'left' ||
                        chartPrefs.drawingToolbarDock === 'right'
                      : chartPrefs.drawingToolbarOrientation === 'vertical'
                  }
                />
              ) : undefined
            }
            drawingTool={drawingTool}
            magnetMode={magnetMode}
            onCycleMagnet={onCycleMagnet}
            orientation={
              chartPrefs.drawingToolbarStick
                ? chartPrefs.drawingToolbarDock === 'left' ||
                  chartPrefs.drawingToolbarDock === 'right'
                  ? 'vertical'
                  : 'horizontal'
                : chartPrefs.drawingToolbarOrientation
            }
            stick={chartPrefs.drawingToolbarStick}
            grouped={chartPrefs.drawingToolbarGrouped}
            dock={chartPrefs.drawingToolbarDock}
            onDrawingTool={(t) => onDrawingToolSelect?.(t)}
          />
        )}
      </div>
      <PineIndicators
        chartRef={chartRef}
        chartEpoch={chartEpoch}
        instances={timeframeInstances ?? []}
        data={chartData}
        source={candles}
        symbol={selectedSymbol}
        timezone={exchangeTimeZone}
        seconds={TF_INTERVAL_MS[timeframe] / 1000}
        mintick={symbolInfo?.tickSize ?? getMinMove(pipDigits)}
        priceOffset={priceOffset}
        priceDigits={priceScaleDigits}
        background={colors.background}
        dark={isDark}
        replay={isReplaying}
        cursor={replayCursorTimestamp}
        load={api.getCandles}
      />
      <Mt5Indicators
        chartRef={chartRef}
        timeframe={timeframe}
        chartEpoch={chartEpoch}
        instances={timeframeInstances ?? []}
        data={chartData}
        symbol={selectedSymbol}
        seconds={TF_INTERVAL_MS[timeframe] / 1000}
        mintick={symbolInfo?.tickSize ?? getMinMove(pipDigits)}
        background={colors.background}
        dark={isDark}
        replay={isReplaying}
        cursor={replayCursorTimestamp}
      />
      <Mt5DropZone
        chartRef={chartRef}
        chartEpoch={chartEpoch}
        paneId={analysisPanelId}
        symbol={selectedSymbol}
      />
      <InstanceIndicatorPanes
        chartRef={chartRef}
        chartEpoch={chartEpoch}
        data={chartData}
        source={candles}
        instances={timeframeInstances}
        isDark={isDark}
        background={colors.background}
      />
    </div>
  );
}
