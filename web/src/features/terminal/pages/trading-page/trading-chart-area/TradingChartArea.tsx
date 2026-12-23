import { ChartPanel } from '../../trading/chart-panel/ChartPanel.tsx';
import { MultiChartWorkspace } from '../../trading/multi-chart-workspace/MultiChartWorkspace.tsx';
import { ReplayPaneNotice } from '../../trading/replay-pane-notice/ReplayPaneNotice.tsx';
import { TerminalText } from '../../../i18n/TerminalText.tsx';
import type { Props } from './types.ts';

export function TradingChartArea({
  chartRenderingEnabled,
  chartLayout,
  isReplaying,
  replayPickerActive,
  replayDisplayCandles,
  automaticReplayLoading,
  candlesPending,
  candles,
  timeframe,
  bridge,
  activePresetId,
  chartType,
  chartPreferenceProfileId,
  fineReplay,
  handleReplayHistoryLoaded,
  candlesArePlaceholder,
  replayCandles,
  useIncrementalLiveHistory,
  candleLimit,
  firstPaintCandleLimit,
  selectedSymbol,
  isDark,
  activeIndicators,
  drawingTool,
  drawings,
  addDrawing,
  updateDrawing,
  removeDrawing,
  handleDrawingComplete,
  setDrawingTool,
  undoDrawing,
  redoDrawing,
  chartPrefs,
  cycleMagnetMode,
  chartPositions,
  chartOrders,
  tick,
  liveCandle,
  pipDigits,
  symbolInfo,
  handleChartModifyPosition,
  replayTradeEvents,
  replayCursorTimestamp,
  chooseReplayBar,
  activePlugins,
  handleTogglePlugin,
  tradingEquity,
  activeAccountId,
  clearDrawings,
  handleTimeframeChange,
  handleClearIndicators,
  multiReplayActivation,
  symbols,
  setMultiReplayTimeline,
  handleMultiReplayActivated,
  handleMultiReplayPicked,
  setFocusedReplayChart,
}: Props) {
  return (
    <div className="flex flex-1 min-h-[200px] flex-col relative">
      {chartRenderingEnabled ? (
        chartLayout === '1' ? (
          <div className="relative min-h-0 flex-1">
            <ReplayPaneNotice
              visible={
                isReplaying && !replayPickerActive && replayDisplayCandles.length === 0
              }
              loading={automaticReplayLoading || (candlesPending && !candles.length)}
              timeframe={timeframe}
            />
            <ChartPanel
              analysisPanelId={bridge.paneId}
              indicatorSettingsKey={
                activePresetId ? `preset:${activePresetId}` : `pane:${bridge.paneId}`
              }
              candles={replayDisplayCandles}
              chartType={chartType}
              chartPreferencesProfileId={chartPreferenceProfileId}
              replayHistoryCutoffTimestamp={fineReplay.historyCutoff}
              onHistoryLoaded={handleReplayHistoryLoaded}
              candlesArePlaceholder={candlesArePlaceholder}
              candlesLoading={candlesPending}
              isDeepHistory={
                replayCandles
                  ? true
                  : useIncrementalLiveHistory || candleLimit !== firstPaintCandleLimit
              }
              selectedSymbol={selectedSymbol}
              timeframe={timeframe}
              isDark={isDark}
              activeIndicators={activeIndicators}
              drawingTool={drawingTool}
              drawings={drawings}
              onAddDrawing={addDrawing}
              onUpdateDrawing={updateDrawing}
              onRemoveDrawing={removeDrawing}
              onDrawingComplete={handleDrawingComplete}
              onDrawingToolSelect={setDrawingTool}
              onUndoDrawing={undoDrawing}
              onRedoDrawing={redoDrawing}
              magnetMode={chartPrefs.magnetMode}
              onCycleMagnet={cycleMagnetMode}
              stayInDrawingMode={chartPrefs.stayInDrawingMode}
              positions={chartPositions}
              orders={chartOrders}
              tick={replayCandles ? undefined : tick}
              liveCandle={replayCandles ? undefined : liveCandle}
              pipDigits={pipDigits}
              symbolInfo={symbolInfo}
              onModifyPosition={handleChartModifyPosition}
              replayTradeEvents={replayTradeEvents}
              isReplaying={isReplaying}
              replayPickerActive={replayPickerActive}
              replayCursorTimestamp={replayCursorTimestamp}
              onReplayPick={chooseReplayBar}
              activePlugins={activePlugins}
              onTogglePlugin={handleTogglePlugin}
              accountEquity={tradingEquity}
              accountId={isReplaying ? null : activeAccountId}
              onClearDrawings={clearDrawings}
              onAnalysisTimeframeChange={handleTimeframeChange}
              onClearIndicators={handleClearIndicators}
            />
          </div>
        ) : (
          <MultiChartWorkspace
            replayActivationRequest={multiReplayActivation}
            layout={chartLayout}
            selectedSymbol={selectedSymbol}
            timeframe={timeframe}
            symbols={symbols}
            isDark={isDark}
            drawingTool={drawingTool}
            activeIndicators={activeIndicators}
            activePlugins={activePlugins}
            onTogglePlugin={handleTogglePlugin}
            magnetMode={chartPrefs.magnetMode}
            onCycleMagnet={cycleMagnetMode}
            stayInDrawingMode={chartPrefs.stayInDrawingMode}
            onDrawingComplete={handleDrawingComplete}
            onDrawingToolSelect={setDrawingTool}
            positions={chartPositions}
            orders={chartOrders}
            accountId={activeAccountId}
            accountEquity={tradingEquity}
            replayPickerActive={replayPickerActive}
            onReplayTimelineChange={setMultiReplayTimeline}
            onReplayActivated={handleMultiReplayActivated}
            onReplayPicked={handleMultiReplayPicked}
            onFocusedChartChange={setFocusedReplayChart}
          />
        )
      ) : (
        <div
          className="flex flex-1 items-center justify-center text-sm text-muted-foreground"
          aria-live="polite"
        >
          <TerminalText label={'Chart paused while the app is in the background'} />
        </div>
      )}
    </div>
  );
}
