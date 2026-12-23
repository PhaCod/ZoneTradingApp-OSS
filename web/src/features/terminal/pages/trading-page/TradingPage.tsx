import { useTradingPlugins } from './useTradingPlugins.ts';
import { useTradingPresetCatalog } from './useTradingPresetCatalog.ts';
import { TradingToolbar } from './trading-toolbar/TradingToolbar.tsx';
import { TradingChartArea } from './trading-chart-area/TradingChartArea.tsx';
import { TradingBottomPanel } from './trading-bottom-panel/TradingBottomPanel.tsx';
import { TradingRightPanel } from './trading-right-panel/TradingRightPanel.tsx';
import { useOrderDialogs } from './useOrderDialogs.ts';
import { useChartPositionModify } from './useChartPositionModify.ts';
import { useTradingCandles } from './useTradingCandles.ts';
import { useChartPresetActions } from './useChartPresetActions.ts';
import { useQueryClient } from '@tanstack/react-query';
import { setQuickOrderPanelOpener } from '../trading/chart-quick-order/quickOrder.ts';
import { useMarketDataNotice } from '../../../market-data/useMarketDataNotice.ts';
import {
  matchesMarketSymbol,
  serverSymbolDrawingIdentity,
} from '../../../market-data/source.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTheme } from '../../../../shared/theme/useTheme.ts';
import { useIsFeedConnected } from '../../components/connection-indicator/ConnectionIndicator.tsx';
import { MobileAccountBar } from '../../components/mobile-account-bar/MobileAccountBar.tsx';
import {
  OrderConfirmDialog,
  OrderModifyDialog,
  PositionModifyDialog,
} from '../../components/trading-dialogs/TradingDialogs.tsx';
import { useTerminalText } from '../../i18n/useTerminalText.ts';
import { useChartDrawings } from '../../hooks/useChartDrawings.ts';
import {
  updateChartPreferences,
  useChartPreferences,
} from '../../hooks/useChartPreferences.ts';
import { useChartPresetState } from '../../hooks/useChartPresetState.ts';
import { isBooleanPreference } from '../../integration/accountPreferences.ts';
import { useWindowPanelPreference } from '../../integration/windowPanels.ts';
import { terminalReloadEvent, terminalStorage } from '../../integration/storage.ts';
import type { LayoutDocument } from '../../../workspaces/types.ts';
import type { TerminalPageBridge } from '../../integration/types.ts';
import { isTouchDevice } from '../../lib/device.ts';
import { api } from '../../services/api.ts';
import { getChartContextPreferenceProfileId } from '../../services/chartSymbolPresets.ts';
import { useLiveTradingStore } from '../../services/liveTrading.ts';
import { pruneInactiveChartQueries } from '../../services/mobileMemory.ts';
import {
  useAiTraderEnabled,
  useCreateJournalEntry,
  useDeleteJournalEntry,
  useJournalEntries,
  useOrders,
  usePositions,
  useSymbols,
  useUpdateJournalEntry,
} from '../../services/queries.ts';
import type { ReplayTimeline } from '../../services/replay.ts';
import type { Candle, Symbol } from '../../services/schemas.ts';
import { useTradingStore } from '../../services/store/store.tsx';
import { ChartAnalysisProvider } from '../trading/chart-analysis-context/ChartAnalysisContext.tsx';
import { AssistantWorkspace } from '../../../chart-assistant/components/assistant-workspace/AssistantWorkspace.tsx';
import { ChartKeyboardShortcuts } from '../trading/chart-keyboard-shortcuts/ChartKeyboardShortcuts.tsx';
import { parseChartLayout } from '../trading/chartLayouts.ts';
import type { ChartLayout } from '../trading/chartLayouts.ts';
import { REPLAY_ENABLED, TF_INTERVAL_MS, TIMEFRAMES } from '../trading/constants.ts';
import type { DrawingTool, MagnetMode, Timeframe } from '../trading/constants.ts';
import { LiveOrderTicket } from '../trading/live-order-ticket/LiveOrderTicket.tsx';
import { useIsNarrowScreen } from '../../hooks/useIsNarrowScreen.ts';
import { MobileOrderSheet } from '../trading/mobile-order-sheet/MobileOrderSheet.tsx';
import { LocalReplayScrubber } from '../trading/local-replay-scrubber/LocalReplayScrubber.tsx';
import { MarketClosedBanner } from '../trading/market-closed-banner/MarketClosedBanner.tsx';
import { ReplayOrderTicket } from '../trading/replay-order-ticket/ReplayOrderTicket.tsx';
import { useFineReplayCandles } from '../trading/useFineReplayCandles.ts';
import { useFineReplayPlayback } from '../trading/useFineReplayPlayback.ts';
import { useLocalReplayPlayback } from '../trading/useLocalReplayPlayback.ts';
import { useReplayBroker } from '../trading/useReplayBroker.ts';
import { useReplayChartData } from '../trading/useReplayChartData.ts';
import { useReplayHistory } from '../trading/useReplayHistory.ts';
import { getPipDigits } from '../trading/utils.ts';
import { useBottomPanelResize } from './useBottomPanelResize.ts';
import { useReplayControls } from './useReplayControls.ts';
import { isRightPanelTab } from '../trading/right-panel-navigation/rightPanelTabs.ts';
import type { RightPanelTab } from '../trading/right-panel-navigation/rightPanelTabs.ts';

const EMPTY_REPLAY_HISTORY: Candle[] = [];

export function TradingPage({ bridge }: { bridge: TerminalPageBridge }) {
  return (
    <ChartAnalysisProvider>
      <AssistantWorkspace>
        <TradingWorkspace bridge={bridge} />
      </AssistantWorkspace>
    </ChartAnalysisProvider>
  );
}

function TradingWorkspace({ bridge }: { bridge: TerminalPageBridge }) {
  const text = useTerminalText();
  const selectedSymbol = useTradingStore((state) => state.selectedSymbol);
  const setSelectedSymbol = useTradingStore((state) => state.setSelectedSymbol);
  useEffect(() => {
    terminalStorage.setItem('opencharts:selected-symbol', selectedSymbol);
  }, [selectedSymbol]);
  const tick = useTradingStore((state) => state.ticks[state.selectedSymbol]);
  const updateTick = useTradingStore((state) => state.updateTick);
  const activeAccountId = useTradingStore((state) => state.activeAccountId);
  const [chartLayout, setChartLayout] = useState<ChartLayout>(() =>
    parseChartLayout(terminalStorage.getItem('chart-layout')),
  );
  const [, setSmallViewport] = useState(() => window.innerWidth < 768);
  const [chartRenderingEnabled, setChartRenderingEnabled] = useState(
    () => !isTouchDevice() || document.visibilityState !== 'hidden',
  );
  const [multiReplayTimeline, setMultiReplayTimeline] = useState<ReplayTimeline | null>(
    null,
  );
  const [focusedReplayChart, setFocusedReplayChart] = useState({
    symbol: selectedSymbol,
    replay: false,
  });
  const replayVersion = useTradingStore((state) => state.replayVersion);
  const isReplaying = useTradingStore((state) => state.isReplaying);
  const replayCursorTimestamp = useTradingStore((state) =>
    chartLayout === '1' ? state.replayCursorTimestamp : null,
  );
  const multiChartMode = useTradingStore((state) => state.multiChartMode);
  useEffect(() => {
    terminalStorage.setItem('chart-layout', String(chartLayout));
  }, [chartLayout]);
  useEffect(() => {
    const updateViewport = () => setSmallViewport(window.innerWidth < 768);
    window.addEventListener('resize', updateViewport);

    return () => window.removeEventListener('resize', updateViewport);
  }, []);
  // Chart timeframe persistence (#8)
  const [timeframe, setTimeframe] = useState<Timeframe>(() => {
    const saved = terminalStorage.getItem(`tf_${selectedSymbol}`);

    return saved && TIMEFRAMES.includes(saved as Timeframe)
      ? (saved as Timeframe)
      : '15m';
  });
  const {
    activePresetId,
    chartType,
    activeIndicators,
    setChartType,
    setActiveIndicators,
    selectPreset,
  } = useChartPresetState(selectedSymbol, timeframe, bridge.paneId);
  const { chartPresets } = useTradingPresetCatalog();
  const replayHistoryScope = `${selectedSymbol}:${timeframe}`;
  const replayHistoryScopeRef = useRef(replayHistoryScope);
  replayHistoryScopeRef.current = replayHistoryScope;
  const [replayHistoryState, setReplayHistoryState] = useState<{
    scope: string;
    bars: Candle[];
  }>();
  const replayHistoryExtra =
    replayHistoryState?.scope === replayHistoryScope
      ? replayHistoryState.bars
      : EMPTY_REPLAY_HISTORY;
  useEffect(() => {
    setReplayHistoryState(undefined);
  }, [selectedSymbol, timeframe]);
  useEffect(() => {
    if (!isReplaying) {
      setReplayHistoryState(undefined);
    }
  }, [isReplaying]);
  const handleReplayHistoryLoaded = useCallback((bars: Candle[]) => {
    const scope = replayHistoryScopeRef.current;
    setReplayHistoryState((previous) => {
      const current = previous?.scope === scope ? previous.bars : EMPTY_REPLAY_HISTORY;
      const knownTimes = new Set(current.map((candle) => Number(candle.time)));
      const added = bars.filter((candle) => !knownTimes.has(Number(candle.time)));

      return added.length === 0 ? previous : { scope, bars: [...added, ...current] };
    });
  }, []);
  const handleTimeframeChange = useCallback(
    (tf: Timeframe) => {
      setTimeframe(tf);
      terminalStorage.setItem(`tf_${selectedSymbol}`, tf);
    },
    [selectedSymbol],
  );
  useEffect(() => {
    const reload = (event: Event) => {
      const layout = (event as CustomEvent<LayoutDocument>).detail;
      const pane = layout.panes.find((item) => item.id === layout.activePaneId)!;
      setSelectedSymbol(pane.symbol);
      setTimeframe(pane.timeframe);
      setChartLayout(layout.arrangement);
    };
    window.addEventListener(terminalReloadEvent, reload);

    return () => window.removeEventListener(terminalReloadEvent, reload);
  }, [setSelectedSymbol]);
  // Restore timeframe when symbol changes
  useEffect(() => {
    const saved = terminalStorage.getItem(`tf_${selectedSymbol}`);
    if (saved && TIMEFRAMES.includes(saved as Timeframe)) {
      setTimeframe(saved as Timeframe);
    }
  }, [selectedSymbol]);

  const [showIndicatorMenu, setShowIndicatorMenu] = useState(false);
  const [drawingTool, setDrawingTool] = useState<DrawingTool>('none');
  const handleDrawingComplete = useCallback(() => setDrawingTool('none'), []);
  const { data: symbolsData } = useSymbols();
  const symbols = useMemo(() => (symbolsData ?? []) as Symbol[], [symbolsData]);
  const selectedSymbolInfo = symbols.find((item) =>
    matchesMarketSymbol(item, selectedSymbol),
  );
  const drawingIdentity = useMemo(
    () => serverSymbolDrawingIdentity(selectedSymbolInfo, symbols),
    [selectedSymbolInfo, symbols],
  );
  const {
    drawings,
    addDrawing,
    updateDrawing,
    removeDrawing,
    clearDrawings,
    undo: undoDrawing,
    redo: redoDrawing,
  } = useChartDrawings(selectedSymbol, timeframe, drawingIdentity);
  const { activePlugins, handleTogglePlugin, handleSetPlugins } = useTradingPlugins();
  const [bottomTab, setBottomTab] = useState<
    | 'positions'
    | 'orders'
    | 'history'
    | 'journal'
    | 'news'
    | 'ai-trader'
    | 'replay'
    | 'statistics'
  >('positions');
  const { data: aiTraderEnabled } = useAiTraderEnabled();
  // Panel visibility and tab belong to this browser window (each monitor's window
  // keeps its own); the account preference only seeds newly opened windows.
  const [rightPanel, setRightPanel] = useWindowPanelPreference<RightPanelTab>(
    'rightPanelTab',
    'watchlist',
    isRightPanelTab,
  );
  const [showRightPanel, setShowRightPanel] = useWindowPanelPreference(
    'showRightPanel',
    true,
    isBooleanPreference,
  );
  const [showBottomPanel, setShowBottomPanel] = useWindowPanelPreference(
    'showBottomPanel',
    true,
    isBooleanPreference,
  );
  // Phones show the right panel as a dismissible sheet that starts closed, so the
  // saved desktop visibility never covers the chart on a small screen.
  const isNarrowScreen = useIsNarrowScreen();
  const [mobileRightPanel, setMobileRightPanel] = useState(false);
  const rightPanelVisible = isNarrowScreen ? mobileRightPanel : showRightPanel;
  const toggleRightPanel = () =>
    isNarrowScreen ? setMobileRightPanel((v) => !v) : setShowRightPanel((v) => !v);
  // Chart quick orders hand off to the order ticket; show it when it is closed.
  useEffect(
    () =>
      setQuickOrderPanelOpener(() => {
        setRightPanel('order');
        if (isNarrowScreen) {
          setMobileRightPanel(true);
        } else {
          setShowRightPanel(true);
        }
      }),
    [isNarrowScreen, setRightPanel, setShowRightPanel],
  );
  const [replayPickerActive, setReplayPickerActive] = useState(false);
  const { theme, setPreference } = useTheme();
  // Only subscribe the chart workspace to account identity and structural
  // position changes. Live equity/P&L renders in the trading panels themselves.
  const mt5Account = useLiveTradingStore((s) => s.identity);
  const mt5Positions = useLiveTradingStore((s) => s.chartPositions);
  const mt5Orders = useLiveTradingStore((s) => s.orders);
  const mt5History = null;

  const { bottomPanelHeight, handleResizeStart } = useBottomPanelResize();

  const {
    modifyingPosition,
    setModifyingPosition,
    modifyingOrder,
    setModifyingOrder,
    confirmOrder,
    setConfirmOrder,
    confirmLoading,
    handleConfirmOrder,
  } = useOrderDialogs();

  const queryClient = useQueryClient();
  useEffect(() => {
    if (!isTouchDevice()) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        timer = window.setTimeout(() => setChartRenderingEnabled(false), 1_000);
      } else {
        if (timer !== undefined) {
          window.clearTimeout(timer);
        }
        timer = undefined;
        setChartRenderingEnabled(true);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    if (document.visibilityState === 'hidden') {
      handleVisibilityChange();
    }

    return () => {
      if (timer !== undefined) {
        window.clearTimeout(timer);
      }
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);
  useEffect(() => {
    if (!chartRenderingEnabled) {
      pruneInactiveChartQueries(queryClient);
    }
  }, [chartRenderingEnabled, queryClient]);
  useEffect(() => {
    if (symbolsData) {
      // Overlays, sizing and partial-close controls consume instrument metadata
      // from the trading store; the query cache remains the fetch owner.
      useTradingStore.setState({ symbols: symbolsData as Symbol[] });
    }
  }, [symbolsData]);
  useEffect(() => {
    if (isReplaying) {
      setConfirmOrder(null);
      setModifyingOrder(null);
      setModifyingPosition(null);
      setRightPanel('order');
      setShowRightPanel(true);
    }
  }, [
    isReplaying,
    setRightPanel,
    setShowRightPanel,
    setConfirmOrder,
    setModifyingOrder,
    setModifyingPosition,
  ]);
  const isFeedConnected = useIsFeedConnected();

  // Prime the active symbol with a fresh server-side snapshot immediately on
  // symbol switch so bid/ask appears without waiting for the next WS tick.
  useEffect(() => {
    let cancelled = false;
    void api
      .getTick(selectedSymbol)
      .then((tick) => {
        if (cancelled || !tick) {
          return;
        }
        updateTick(
          selectedSymbol,
          Number(tick.bid),
          Number(tick.ask),
          typeof tick.timestamp === 'number' ? tick.timestamp : Date.now(),
        );
      })
      .catch(() => {
        // Ignore snapshot misses; WS stream remains authoritative.
      });

    return () => {
      cancelled = true;
    };
  }, [selectedSymbol, updateTick]);

  const handleChartModifyPosition = useChartPositionModify({
    activeAccountId,
    queryClient,
    isFeedConnected,
    selectedSymbol,
  });

  // Chart context-menu quick orders (Buy/Sell limit/stop at the clicked price).
  // Always routes through the confirm dialog so a stray right-click can never
  // place an order directly.
  const handleClearIndicators = useCallback(() => {
    setActiveIndicators([]);
  }, []);

  const {
    candles,
    candlesArePlaceholder,
    candlesPending,
    candleError,
    retryCandles,
    useIncrementalLiveHistory,
    candleLimit,
    firstPaintCandleLimit,
  } = useTradingCandles(selectedSymbol, timeframe, replayVersion);
  useMarketDataNotice({
    error: chartLayout === '1' ? candleError?.message : null,
    scope: `chart:${bridge.paneId}:latest`,
    symbol: selectedSymbol,
    timeframe,
    retry: () => {
      void retryCandles();
    },
  });
  useEffect(() => {
    if (!candlesPending) {
      bridge.onReady();
    }
  }, [candlesPending, bridge.onReady]);
  useEffect(() => {
    bridge.onContext({
      symbol: selectedSymbol,
      timeframe,
      chartType,
      indicators: activeIndicators,
      arrangement: chartLayout,
    });
  }, [
    selectedSymbol,
    timeframe,
    chartType,
    activeIndicators,
    chartLayout,
    bridge.onContext,
  ]);
  useEffect(() => {
    if (bridge.symbol !== selectedSymbol) {
      setSelectedSymbol(bridge.symbol);
    }
  }, [bridge.symbol, setSelectedSymbol]);
  const { candles: automaticReplayHistory, loading: automaticReplayLoading } =
    useReplayHistory({
      symbol: selectedSymbol,
      timeframe,
      replayVersion,
      // Replay changes the candle query key; a slow or failed live refetch must
      // not leave the replay chart empty, so history does not wait for it.
      enabled: isReplaying && chartLayout === '1',
      cursor: replayCursorTimestamp,
      candles,
    });
  const replaySourceCandles = useMemo(() => {
    const byTime = new Map<number, Candle>();
    for (const candle of [...replayHistoryExtra, ...automaticReplayHistory, ...candles]) {
      byTime.set(Number(candle.time), candle);
    }

    return [...byTime.values()].sort((a, b) => Number(a.time) - Number(b.time));
  }, [replayHistoryExtra, automaticReplayHistory, candles]);
  const replayCursorWithinLoadedCandles =
    replayCursorTimestamp == null ||
    (candles.length > 0 &&
      replayCursorTimestamp >= Number(candles[0]!.time) * 1000 &&
      replayCursorTimestamp <= Number(candles[candles.length - 1]!.time) * 1000);
  const replayPlaybackCandles =
    replayCursorWithinLoadedCandles || replaySourceCandles.length === candles.length
      ? candles
      : replaySourceCandles;
  // Replay: sliced 1m buffer + trade-event markers; null when not replaying.
  // While replayCandles is set, the live tick/candle feed is suppressed below
  // so real-time data can't paint over the playback.
  const { replayCandles, replayTradeEvents } = useReplayChartData(
    activeAccountId,
    multiChartMode ? [] : replayPlaybackCandles,
  );
  const fineReplay = useFineReplayCandles(
    replaySourceCandles,
    selectedSymbol,
    timeframe,
    replayCursorTimestamp,
    isReplaying && chartLayout === '1' && replaySourceCandles.length > 0,
  );
  const fineTimeline = useMemo<ReplayTimeline | null>(
    () =>
      chartLayout === '1'
        ? replaySourceCandles.length > 1
          ? {
              start: replaySourceCandles[0]!.time * 1_000,
              end: replaySourceCandles[replaySourceCandles.length - 1]!.time * 1_000,
              stepMs: TF_INTERVAL_MS[timeframe] ?? 60_000,
              symbols: [selectedSymbol],
              selection: {
                symbol: selectedSymbol,
                timeframe,
                times: replaySourceCandles.map((bar) => bar.time * 1_000),
              },
            }
          : null
        : multiReplayTimeline,
    [chartLayout, replaySourceCandles, timeframe, selectedSymbol, multiReplayTimeline],
  );
  const stepFineReplay = useFineReplayPlayback(fineTimeline);
  useReplayBroker(
    fineTimeline?.symbols ?? [selectedSymbol],
    mt5Account?.currency ?? 'USD',
  );
  const {
    selectReplayStart,
    selectRandomReplayStart,
    multiReplayActivation,
    toggleReplay,
    chooseReplayBar,
    stepReplay,
    handleMultiReplayActivated,
    startMultiReplay,
    stepMultiReplay,
    handleMultiReplayPicked,
  } = useReplayControls({
    candles,
    candlesArePlaceholder,
    chartLayout,
    fineTimeline,
    handleReplayHistoryLoaded,
    isReplaying,
    multiReplayTimeline,
    replaySourceCandles,
    selectedSymbol,
    setBottomTab,
    setMultiReplayTimeline,
    setReplayPickerActive,
    setShowBottomPanel,
    stepFineReplay,
    timeframe,
  });
  const replayDisplayCandles = replayPickerActive
    ? candles
    : fineReplay.historyCutoff != null
      ? fineReplay.candles
      : (replayCandles ?? candles);
  const chartPreferenceProfileId =
    activePresetId ?? getChartContextPreferenceProfileId(bridge.paneId);
  const chartPrefs = useChartPreferences(chartPreferenceProfileId);
  const { handleChartPresetChange, handleSaveChartPreset, handleSetDefaultChartPreset } =
    useChartPresetActions({
      activePresetId,
      selectedSymbol,
      timeframe,
      chartType,
      activeIndicators,
      chartPreferenceProfileId,
      selectPreset,
      text,
    });
  const cycleMagnetMode = useCallback(() => {
    const order: MagnetMode[] = ['none', 'weak', 'strong'];
    const next =
      order[(order.indexOf(chartPrefs.magnetMode) + 1) % order.length] ?? 'none';
    updateChartPreferences({ magnetMode: next }, chartPreferenceProfileId);
  }, [chartPrefs.magnetMode, chartPreferenceProfileId]);
  useLocalReplayPlayback(replayPlaybackCandles, timeframe);
  const { data: positions = [] } = usePositions(activeAccountId);
  const { data: orders = [] } = useOrders(activeAccountId);
  const chartPositions =
    !isReplaying && chartPrefs.overlayPositionsOnChart
      ? mt5Account
        ? mt5Positions
        : positions
      : [];
  const chartOrders =
    !isReplaying && chartPrefs.overlayPositionsOnChart
      ? mt5Account
        ? mt5Orders
        : orders
      : [];
  const positionPnl = useMemo(
    () => positions.reduce((sum, position) => sum + (position.unrealizedPnl || 0), 0),
    [positions],
  );

  // (#26) Trade journal
  const { data: journalData, isLoading: journalLoading } =
    useJournalEntries(activeAccountId);
  const createJournal = useCreateJournalEntry();
  const updateJournal = useUpdateJournalEntry();
  const deleteJournal = useDeleteJournalEntry();

  // Get account data for risk display
  const account = useTradingStore((s) =>
    s.accounts.find((a) => a.id === activeAccountId),
  );
  const tradingEquity = mt5Account
    ? (useLiveTradingStore.getState().account?.equity ?? mt5Account.equity)
    : (account?.equity ?? account?.balance ?? 0);

  const symbolInfo = symbols.find((s) => matchesMarketSymbol(s, selectedSymbol)) as
    Symbol | undefined;
  const replayOrderSymbol =
    chartLayout === '1' ? selectedSymbol : focusedReplayChart.symbol;
  const replayOrderSymbolInfo = symbols.find((s) =>
    matchesMarketSymbol(s, replayOrderSymbol),
  );
  const liveCandleUpdates = useTradingStore((s) => s.liveCandleUpdates);
  const liveCandle = liveCandleUpdates[`${selectedSymbol}:${timeframe}`];
  const pipDigits = useMemo(
    () => getPipDigits(symbolInfo, selectedSymbol),
    [symbolInfo, selectedSymbol],
  );

  const isDark = theme === 'dark';

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {chartLayout === '1' && (
        <ChartKeyboardShortcuts
          chartType={chartType}
          label={`${selectedSymbol} · ${timeframe}`}
          symbols={symbols}
          onSymbolChange={setSelectedSymbol}
          onChartTypeChange={setChartType}
          onTimeframeChange={handleTimeframeChange}
        />
      )}
      {/* ── Mobile Account Bar (small screens only) ────── */}
      <div className="md:hidden">
        <MobileAccountBar
          balance={account?.balance ?? 0}
          equity={account?.equity ?? account?.balance ?? 0}
          margin={account?.margin ?? 0}
          pnl={positionPnl}
        />
      </div>

      {/* ── Top Toolbar ──────────────────────────────────── */}
      <TradingToolbar
        selectedSymbol={selectedSymbol}
        symbols={symbols}
        setSelectedSymbol={setSelectedSymbol}
        timeframe={timeframe}
        chartPrefs={chartPrefs}
        handleTimeframeChange={handleTimeframeChange}
        chartType={chartType}
        setChartType={setChartType}
        chartPresets={chartPresets}
        activePresetId={activePresetId}
        bridge={bridge}
        handleChartPresetChange={handleChartPresetChange}
        handleSetDefaultChartPreset={handleSetDefaultChartPreset}
        handleSaveChartPreset={handleSaveChartPreset}
        activeIndicators={activeIndicators}
        setActiveIndicators={setActiveIndicators}
        showIndicatorMenu={showIndicatorMenu}
        setShowIndicatorMenu={setShowIndicatorMenu}
        drawingTool={drawingTool}
        setDrawingTool={setDrawingTool}
        drawings={drawings}
        clearDrawings={clearDrawings}
        rightPanel={rightPanel}
        setRightPanel={setRightPanel}
        rightPanelVisible={rightPanelVisible}
        toggleRightPanel={toggleRightPanel}
        theme={theme}
        setPreference={setPreference}
        mt5Account={mt5Account}
        aiTraderEnabled={aiTraderEnabled}
        isReplaying={isReplaying}
        chartLayout={chartLayout}
        candles={candles}
        candlesArePlaceholder={candlesArePlaceholder}
        setChartLayout={setChartLayout}
        toggleReplay={toggleReplay}
        activePlugins={activePlugins}
        handleTogglePlugin={handleTogglePlugin}
        handleSetPlugins={handleSetPlugins}
        cycleMagnetMode={cycleMagnetMode}
      />

      <MarketClosedBanner
        symbolInfo={symbolInfo}
        chartLayout={chartLayout}
      />

      {/* ── Main Layout ──────────────────────────────────── */}
      <div className="relative flex flex-col md:flex-row flex-1 overflow-hidden">
        {/* Chart + Bottom Panel */}
        <div className="flex flex-col flex-1 min-w-0">
          {/* Chart Area */}
          <TradingChartArea
            chartRenderingEnabled={chartRenderingEnabled}
            chartLayout={chartLayout}
            isReplaying={isReplaying}
            replayPickerActive={replayPickerActive}
            replayDisplayCandles={replayDisplayCandles}
            automaticReplayLoading={automaticReplayLoading}
            candlesPending={candlesPending}
            candles={candles}
            timeframe={timeframe}
            bridge={bridge}
            activePresetId={activePresetId}
            chartType={chartType}
            chartPreferenceProfileId={chartPreferenceProfileId}
            fineReplay={fineReplay}
            handleReplayHistoryLoaded={handleReplayHistoryLoaded}
            candlesArePlaceholder={candlesArePlaceholder}
            replayCandles={replayCandles}
            useIncrementalLiveHistory={useIncrementalLiveHistory}
            candleLimit={candleLimit}
            firstPaintCandleLimit={firstPaintCandleLimit}
            selectedSymbol={selectedSymbol}
            isDark={isDark}
            activeIndicators={activeIndicators}
            drawingTool={drawingTool}
            drawings={drawings}
            addDrawing={addDrawing}
            updateDrawing={updateDrawing}
            removeDrawing={removeDrawing}
            handleDrawingComplete={handleDrawingComplete}
            setDrawingTool={setDrawingTool}
            undoDrawing={undoDrawing}
            redoDrawing={redoDrawing}
            chartPrefs={chartPrefs}
            cycleMagnetMode={cycleMagnetMode}
            chartPositions={chartPositions}
            chartOrders={chartOrders}
            tick={tick}
            liveCandle={liveCandle}
            pipDigits={pipDigits}
            symbolInfo={symbolInfo}
            handleChartModifyPosition={handleChartModifyPosition}
            replayTradeEvents={replayTradeEvents}
            replayCursorTimestamp={replayCursorTimestamp}
            chooseReplayBar={chooseReplayBar}
            activePlugins={activePlugins}
            handleTogglePlugin={handleTogglePlugin}
            tradingEquity={tradingEquity}
            activeAccountId={activeAccountId}
            clearDrawings={clearDrawings}
            handleTimeframeChange={handleTimeframeChange}
            handleClearIndicators={handleClearIndicators}
            multiReplayActivation={multiReplayActivation}
            symbols={symbols}
            setMultiReplayTimeline={setMultiReplayTimeline}
            handleMultiReplayActivated={handleMultiReplayActivated}
            handleMultiReplayPicked={handleMultiReplayPicked}
            setFocusedReplayChart={setFocusedReplayChart}
          />

          {/* Replay timeline scrubber — disabled until the feature is QA'd */}
          {chartLayout === '1' && REPLAY_ENABLED && isReplaying && (
            <LocalReplayScrubber
              candles={replaySourceCandles}
              timeframe={timeframe}
            />
          )}

          {/* ── Resize Handle ── */}
          {showBottomPanel && bottomTab !== 'replay' && (
            <div
              role="separator"
              aria-label={text('Resize bottom panel')}
              aria-orientation="horizontal"
              onMouseDown={handleResizeStart}
              onTouchStart={handleResizeStart}
              className="hidden md:flex h-1.5 cursor-row-resize items-center justify-center hover:bg-primary/20 active:bg-primary/30 transition-colors group border-t border-border bg-secondary/40 touch-none"
            >
              <div className="w-8 h-0.5 rounded-full bg-border group-hover:bg-primary/50 transition-colors" />
            </div>
          )}

          {/* Bottom Panel (Positions / Orders / Journal / Calendar / News) */}
          <TradingBottomPanel
            bottomTab={bottomTab}
            showBottomPanel={showBottomPanel}
            setShowBottomPanel={setShowBottomPanel}
            setBottomTab={setBottomTab}
            positions={positions}
            orders={orders}
            activeAccountId={activeAccountId}
            setModifyingPosition={setModifyingPosition}
            setModifyingOrder={setModifyingOrder}
            setSelectedSymbol={setSelectedSymbol}
            aiTraderEnabled={aiTraderEnabled}
            bottomPanelHeight={bottomPanelHeight}
            isFeedConnected={isFeedConnected}
            mt5Account={mt5Account}
            mt5Positions={mt5Positions}
            mt5History={mt5History}
            selectedSymbol={selectedSymbol}
            replaySourceCandles={replaySourceCandles}
            timeframe={timeframe}
            replayPickerActive={replayPickerActive}
            setReplayPickerActive={setReplayPickerActive}
            toggleReplay={toggleReplay}
            chartLayout={chartLayout}
            stepReplay={stepReplay}
            stepMultiReplay={stepMultiReplay}
            fineTimeline={fineTimeline}
            selectReplayStart={selectReplayStart}
            selectRandomReplayStart={selectRandomReplayStart}
            startMultiReplay={startMultiReplay}
            journalData={journalData}
            journalLoading={journalLoading}
            createJournal={createJournal}
            text={text}
            updateJournal={updateJournal}
            deleteJournal={deleteJournal}
          />
        </div>

        {/* Right Panel */}
        {isNarrowScreen && mobileRightPanel && (
          <div
            className="right-panel-sheet-backdrop"
            aria-hidden="true"
            onClick={() => setMobileRightPanel(false)}
          />
        )}
        <TradingRightPanel
          isNarrowScreen={isNarrowScreen}
          mobileRightPanel={mobileRightPanel}
          text={text}
          showRightPanel={showRightPanel}
          setMobileRightPanel={setMobileRightPanel}
          rightPanelVisible={rightPanelVisible}
          rightPanel={rightPanel}
          aiTraderEnabled={aiTraderEnabled}
          setRightPanel={setRightPanel}
          isReplaying={isReplaying}
          replayOrderSymbol={replayOrderSymbol}
          replayOrderSymbolInfo={replayOrderSymbolInfo}
          chartLayout={chartLayout}
          focusedReplayChart={focusedReplayChart}
          selectedSymbol={selectedSymbol}
          tick={tick}
          symbols={symbols}
          setSelectedSymbol={setSelectedSymbol}
          activeAccountId={activeAccountId}
          isFeedConnected={isFeedConnected}
          timeframe={timeframe}
          candles={candles}
          pipDigits={pipDigits}
          candlesPending={candlesPending}
          candlesArePlaceholder={candlesArePlaceholder}
          candleError={candleError}
        />
      </div>

      {/* ── Mobile Trading Panel (small screens only) ──── */}
      <MobileOrderSheet>
        {isReplaying ? (
          <ReplayOrderTicket
            symbol={replayOrderSymbol}
            symbolInfo={replayOrderSymbolInfo}
            enabled={chartLayout === '1' || focusedReplayChart.replay}
          />
        ) : (
          <LiveOrderTicket
            symbol={replayOrderSymbol}
            symbolInfo={replayOrderSymbolInfo}
          />
        )}
      </MobileOrderSheet>

      {/* Dialogs */}
      <PositionModifyDialog
        position={modifyingPosition}
        onClose={() => setModifyingPosition(null)}
        onSaved={() => setModifyingPosition(null)}
        tick={tick}
        isFeedConnected={isFeedConnected}
      />
      <OrderModifyDialog
        order={modifyingOrder}
        onClose={() => setModifyingOrder(null)}
        onSaved={() => setModifyingOrder(null)}
        tick={tick}
      />
      <OrderConfirmDialog
        isOpen={!!confirmOrder}
        order={confirmOrder}
        onConfirm={handleConfirmOrder}
        onCancel={() => setConfirmOrder(null)}
        tick={tick}
        symbolInfo={symbolInfo}
        loading={confirmLoading}
      />
    </div>
  );
}
