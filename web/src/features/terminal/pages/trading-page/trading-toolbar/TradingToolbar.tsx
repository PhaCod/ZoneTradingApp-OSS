import { updateChartPreferences } from '../../../hooks/useChartPreferences.ts';
import { getDefaultSymbolChartPresetId } from '../../../services/chartSymbolPresets.ts';
import { ChartToolbar } from '../../trading/chart-toolbar/ChartToolbar.tsx';
import { getChartLayoutCount } from '../../trading/chartLayouts.ts';
import type { Props } from './types.ts';

export function TradingToolbar({
  selectedSymbol,
  symbols,
  setSelectedSymbol,
  timeframe,
  chartPrefs,
  handleTimeframeChange,
  chartType,
  setChartType,
  chartPresets,
  activePresetId,
  bridge,
  handleChartPresetChange,
  handleSetDefaultChartPreset,
  handleSaveChartPreset,
  activeIndicators,
  setActiveIndicators,
  showIndicatorMenu,
  setShowIndicatorMenu,
  drawingTool,
  setDrawingTool,
  drawings,
  clearDrawings,
  rightPanel,
  setRightPanel,
  rightPanelVisible,
  toggleRightPanel,
  theme,
  setPreference,
  mt5Account,
  aiTraderEnabled,
  isReplaying,
  chartLayout,
  candles,
  candlesArePlaceholder,
  setChartLayout,
  toggleReplay,
  activePlugins,
  handleTogglePlugin,
  handleSetPlugins,
  cycleMagnetMode,
}: Props) {
  return (
    <ChartToolbar
      selectedSymbol={selectedSymbol}
      symbols={symbols}
      onSymbolChange={setSelectedSymbol}
      timeframe={timeframe}
      toolbarTimeframes={chartPrefs.toolbarTimeframes}
      onTimeframeChange={handleTimeframeChange}
      chartType={chartType}
      onChartTypeChange={setChartType}
      chartPresets={chartPresets.filter((preset) => preset.symbol === selectedSymbol)}
      chartPresetId={activePresetId}
      indicatorSettingsScope={
        activePresetId ? `preset:${activePresetId}` : `pane:${bridge.paneId}`
      }
      defaultChartPresetId={getDefaultSymbolChartPresetId(selectedSymbol, timeframe)}
      onChartPresetChange={handleChartPresetChange}
      onSetDefaultChartPreset={handleSetDefaultChartPreset}
      onSaveChartPreset={handleSaveChartPreset}
      activeIndicators={activeIndicators}
      onToggleIndicator={(type) =>
        setActiveIndicators((prev) =>
          prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type],
        )
      }
      showIndicatorMenu={showIndicatorMenu}
      onToggleIndicatorMenu={() => setShowIndicatorMenu((v) => !v)}
      drawingTool={drawingTool}
      onDrawingTool={setDrawingTool}
      drawings={drawings}
      onClearDrawings={clearDrawings}
      rightPanel={rightPanel}
      onRightPanel={setRightPanel}
      showRightPanel={rightPanelVisible}
      onToggleRightPanel={toggleRightPanel}
      theme={theme}
      onToggleTheme={() => setPreference(theme === 'dark' ? 'light' : 'dark')}
      accentColor={chartPrefs.accentColor}
      onAccentColorChange={(accentColor) => updateChartPreferences({ accentColor })}
      mt5Account={mt5Account}
      aiTraderEnabled={aiTraderEnabled?.enabled ?? false}
      replayActive={isReplaying}
      replayEnabled={true}
      replayDisabled={
        chartLayout === '1' &&
        !isReplaying &&
        (candles.length < 2 || candlesArePlaceholder)
      }
      multiChartMode={getChartLayoutCount(chartLayout) > 1}
      chartLayout={chartLayout}
      onChartLayoutChange={setChartLayout}
      onToggleReplay={toggleReplay}
      activePlugins={activePlugins}
      onTogglePlugin={handleTogglePlugin}
      onSetIndicators={setActiveIndicators}
      onSetPlugins={handleSetPlugins}
      magnetMode={chartPrefs.magnetMode}
      onCycleMagnet={cycleMagnetMode}
      stayInDrawingMode={chartPrefs.stayInDrawingMode}
      onToggleStayInDrawingMode={() =>
        updateChartPreferences({
          stayInDrawingMode: !chartPrefs.stayInDrawingMode,
        })
      }
    />
  );
}
