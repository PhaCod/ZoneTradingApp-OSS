import { GripVertical, History } from 'lucide-react';
import { useMarketDataNotice } from '../../../../../market-data/useMarketDataNotice.ts';
import {
  isMt5ChartSource,
  matchesMarketSymbol,
  serverSymbolDrawingIdentity,
} from '../../../../../market-data/source.ts';
import { memo, useCallback, useEffect, useMemo } from 'react';
import { ControlButton } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { PaneIndicators } from '../../../../components/pane-indicators/PaneIndicators.tsx';
import { cn } from '../../../../lib/utils.ts';
import {
  ChartPaneControls,
  PaneControlTooltip,
} from '../../../../components/chart-pane-controls/ChartPaneControls.tsx';
import { useChartDrawings } from '../../../../hooks/useChartDrawings.ts';
import { getChartPreferencesFromStorage } from '../../../../hooks/useChartPreferences.ts';
import { createUuid } from '../../../../lib/createUuid.ts';
import { isTouchDevice } from '../../../../lib/device.ts';
import type { IndicatorType } from '../../../../lib/indicators.ts';
import { getSharedChartSetup } from '../../../../services/chartPresetState.ts';
import type { getSymbolChartPresets } from '../../../../services/chartSymbolPresets.ts';
import {
  createSymbolChartPreset,
  getChartContextPreferenceProfileId,
  getDefaultSymbolChartPresetId,
  getSymbolChartPreset,
  setDefaultSymbolChartPreset,
} from '../../../../services/chartSymbolPresets.ts';
import { sendLiveTrade, useLiveTradingStore } from '../../../../services/liveTrading.ts';
import { useCandles } from '../../../../services/queries.ts';
import type { Candle, Order, Position, Symbol } from '../../../../services/schemas.ts';
import { useTradingStore } from '../../../../services/store/store.tsx';
import { toast } from '../../../../services/toast.ts';
import {
  ChartPaneSymbolDropdown,
  ChartPaneTimeframeDropdown,
} from '../../chart-pane-selectors/ChartPaneSelectors.tsx';
import { ChartPanel } from '../../chart-panel/ChartPanel.tsx';
import { ChartPresetSelector } from '../../chart-preset-selector/ChartPresetSelector.tsx';
import { ChartTypeSelector } from '../../chart-type-selector/ChartTypeSelector.tsx';
import { TF_INTERVAL_MS } from '../../constants.ts';
import type { DrawingTool, MagnetMode } from '../../constants.ts';
import { synchronizeReplayCandles } from '../../replayCandles.ts';
import type { ReplayCandleSource } from '../../replayCandles.ts';
import { useFineReplayCandles } from '../../useFineReplayCandles.ts';
import { useReplayHistory } from '../../useReplayHistory.ts';
import { ReplayPaneNotice } from '../../replay-pane-notice/ReplayPaneNotice.tsx';
import { getPipDigits } from '../../utils.ts';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import { Tooltip } from '../../../../../../shared/ui/tooltip/Tooltip.tsx';
import type { ChartSlot, ChartRange } from '../types.ts';
import { NO_CANDLES } from './data.ts';

export const MultiChartTile = memo(function MultiChartTile({
  slot,
  presets,
  isActive,
  onActivate,
  styleArea,
  symbols,
  isDark,
  drawingTool,
  activePlugins,
  onTogglePlugin,
  magnetMode,
  onCycleMagnet,
  stayInDrawingMode,
  onDrawingComplete,
  onDrawingToolSelect,
  positions,
  orders,
  accountId,
  accountEquity,
  replayActive,
  replayCursor,
  replayPriceSource,
  onPatch,
  onRange,
  onHistoryLoaded,
  onReplayDataLoaded,
  onPick,
  onDragStart,
  onDrop,
  replayPickerActive,
  onReplayPicked,
}: {
  slot: ChartSlot;
  presets: ReturnType<typeof getSymbolChartPresets>;
  defaultIndicators: IndicatorType[];
  isActive: boolean;
  onActivate: (id: string) => void;
  styleArea: string;
  symbols: Symbol[];
  isDark: boolean;
  drawingTool: DrawingTool;
  activePlugins: string[];
  onTogglePlugin?: (id: string) => void;
  magnetMode: MagnetMode;
  onCycleMagnet?: () => void;
  stayInDrawingMode: boolean;
  onDrawingComplete: () => void;
  onDrawingToolSelect: (tool: DrawingTool) => void;
  positions: Position[];
  orders: Order[];
  accountId: string | null;
  accountEquity: number;
  replayActive: boolean;
  replayCursor: number | null;
  replayPriceSource: ReplayCandleSource | null;
  onPatch: (id: string, update: Partial<ChartSlot>) => void;
  onRange: (id: string, range: ChartRange | null) => void;
  onHistoryLoaded: (id: string, scope: string, start: number) => void;
  onReplayDataLoaded: (id: string, source: ReplayCandleSource) => void;
  onPick: (timestamp: number) => void;
  onDragStart: (id: string) => void;
  onDrop: (id: string) => void;
  replayPickerActive: boolean;
  onReplayPicked: () => void;
}) {
  const text = useTerminalText();
  const replayVersion = useTradingStore((state) => state.replayVersion);
  const candleLimit =
    isTouchDevice() || slot.timeframe.endsWith('s')
      ? 300
      : isMt5ChartSource(slot.symbol)
        ? 400
        : 2_000;
  const tick = useTradingStore((state) => state.ticks[slot.symbol]);
  const liveCandle = useTradingStore(
    (state) => state.liveCandleUpdates[`${slot.symbol}:${slot.timeframe}`],
  );
  const {
    data: candles = NO_CANDLES,
    isPlaceholderData,
    isPending: candlesPending,
    isFetching: candlesFetching,
    error: candleError,
    refetch: retryCandles,
  } = useCandles(slot.symbol, slot.timeframe, candleLimit, replayVersion);
  useMarketDataNotice({
    error: candleError?.message,
    scope: `chart:${slot.id}:latest`,
    symbol: slot.symbol,
    timeframe: slot.timeframe,
    retry: () => {
      void retryCandles();
    },
  });
  const symbolInfo = symbols.find((item) => matchesMarketSymbol(item, slot.symbol));
  const drawingIdentity = useMemo(
    () => serverSymbolDrawingIdentity(symbolInfo, symbols),
    [symbolInfo, symbols],
  );
  const {
    drawings,
    addDrawing,
    updateDrawing,
    removeDrawing,
    clearDrawings,
    undo,
    redo,
  } = useChartDrawings(slot.symbol, slot.timeframe, drawingIdentity);
  const pipDigits = getPipDigits(symbolInfo, slot.symbol);
  const symbolPresets = presets.filter((preset) => preset.symbol === slot.symbol);
  const chartPreferenceProfileId =
    slot.presetId ?? getChartContextPreferenceProfileId(slot.id);
  const handleSavePreset = (name: string) => {
    try {
      const existing = getSymbolChartPreset(slot.presetId);
      const preset = createSymbolChartPreset({
        id: createUuid(),
        name,
        symbol: slot.symbol,
        chartType: slot.chartType,
        indicators: slot.indicators,
        preferences: getChartPreferencesFromStorage(chartPreferenceProfileId),
        ...(existing ? { indicatorSettings: existing.indicatorSettings } : {}),
      });
      onPatch(slot.id, { presetId: preset.id });
      toast.success('Chart presets', `Saved "${name}"`);
    } catch (error) {
      toast.error(
        'Chart presets',
        error instanceof Error ? error.message : 'Could not save this chart preset.',
      );
    }
  };
  const handleHistoryLoaded = useCallback(
    (bars: Candle[]) => {
      if (bars.length > 0) {
        onHistoryLoaded(
          slot.id,
          `${slot.symbol}:${slot.timeframe}`,
          Number(bars[0]!.time) * 1_000,
        );
      }
    },
    [onHistoryLoaded, slot.id, slot.symbol, slot.timeframe],
  );
  const { candles: replayHistoryExtra, loading: replayHistoryLoading } = useReplayHistory(
    {
      symbol: slot.symbol,
      timeframe: slot.timeframe,
      replayVersion,
      // Replay changes the candle query key, so live candles are refetched (as
      // same-symbol/timeframe placeholder data, or none if that fails). Replay
      // history does not wait for them.
      enabled: replayActive && slot.replay,
      cursor: replayCursor,
      candles,
      onLoaded: handleHistoryLoaded,
    },
  );
  const sourceCandles = useMemo(
    () =>
      replayHistoryExtra.length === 0 ? candles : [...replayHistoryExtra, ...candles],
    [candles, replayHistoryExtra],
  );
  useEffect(() => {
    if (!sourceCandles.length) {
      return;
    }
    onReplayDataLoaded(slot.id, {
      symbol: slot.symbol,
      timeframe: slot.timeframe,
      candles: sourceCandles,
    });
  }, [onReplayDataLoaded, slot.id, slot.symbol, slot.timeframe, sourceCandles]);

  const replayBarTimestamp =
    replayCursor == null
      ? null
      : Math.floor(replayCursor / (TF_INTERVAL_MS[slot.timeframe] ?? 60_000)) *
        (TF_INTERVAL_MS[slot.timeframe] ?? 60_000);
  const replayCandles = useMemo(() => {
    if (!replayActive || !slot.replay || replayBarTimestamp == null) {
      return candles;
    }
    const byTime = new Map<number, Candle>(
      sourceCandles.map((candle) => [Number(candle.time), candle]),
    );
    const replayHistory = [...byTime.values()].sort(
      (a, b) => Number(a.time) - Number(b.time),
    );
    if (
      !replayPriceSource ||
      replayPriceSource.symbol !== slot.symbol ||
      !replayPriceSource.candles.length
    ) {
      return replayHistory.filter(
        (candle) => Number(candle.time) * 1_000 <= replayBarTimestamp,
      );
    }

    return synchronizeReplayCandles({
      candles: replayHistory,
      sourceCandles: replayPriceSource.candles,
      sourceTimeframe: replayPriceSource.timeframe,
      timeframe: slot.timeframe,
      cursor: replayCursor ?? replayBarTimestamp,
    });
  }, [
    replayActive,
    replayBarTimestamp,
    replayCursor,
    replayPriceSource,
    slot.replay,
    slot.symbol,
    slot.timeframe,
    sourceCandles,
  ]);

  const fineReplay = useFineReplayCandles(
    sourceCandles,
    slot.symbol,
    slot.timeframe,
    replayCursor,
    replayActive && slot.replay && sourceCandles.length > 0,
  );

  // While replaying, the timeline also covers replay history, so a failed live
  // refetch does not drop this pane from the replay selection.
  const rangeCandles = replayActive && slot.replay ? sourceCandles : candles;
  const rangeUsable = !isPlaceholderData || (replayActive && slot.replay);
  useEffect(() => {
    if (!rangeUsable || rangeCandles.length < 2) {
      onRange(slot.id, null);

      return;
    }
    onRange(slot.id, {
      start: Number(rangeCandles[0]!.time) * 1_000,
      end: Number(rangeCandles[rangeCandles.length - 1]!.time) * 1_000,
      scope: `${slot.symbol}:${slot.timeframe}`,
    });
  }, [rangeCandles, rangeUsable, onRange, slot.id, slot.symbol, slot.timeframe]);

  return (
    <section
      style={{ gridArea: styleArea }}
      tabIndex={0}
      aria-label={`${slot.symbol} ${slot.timeframe} chart`}
      data-active={isActive}
      onPointerDownCapture={() => onActivate(slot.id)}
      onFocusCapture={() => onActivate(slot.id)}
      className="flex min-h-0 min-w-0 flex-col overflow-hidden bg-card outline-none"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        onDrop(slot.id);
      }}
    >
      <ChartPaneControls>
        {/* Drag handle */}

        <Tooltip
          content={text('Drag to move chart')}
          inline
        >
          <span
            draggable
            onDragStart={() => onDragStart(slot.id)}
            className="flex h-7 w-5 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground/70 transition-colors hover:bg-background/80 hover:text-foreground active:cursor-grabbing"
            aria-label={text('Drag to move chart')}
          >
            <GripVertical
              className="h-4 w-4"
              aria-hidden="true"
            />
          </span>
        </Tooltip>

        {/* Symbol - giữ nguyên */}

        <ChartPaneSymbolDropdown
          symbols={symbols}
          value={slot.symbol}
          onChange={(symbol) => {
            onPatch(slot.id, {
              symbol,
            });
          }}
        />

        {/* Timeframe */}

        <PaneControlTooltip content={`Timeframe: ${slot.timeframe}`}>
          <ChartPaneTimeframeDropdown
            value={slot.timeframe}
            onChange={(timeframe) => {
              onPatch(slot.id, {
                timeframe,
              });
            }}
          />
        </PaneControlTooltip>

        {/* Chart type */}

        <PaneControlTooltip content="Chart type">
          <ChartTypeSelector
            variant="pane"
            value={slot.chartType}
            onChange={(chartType) => {
              onPatch(slot.id, {
                chartType,
              });
            }}
          />
        </PaneControlTooltip>

        {/* Indicators */}

        <PaneControlTooltip content="Indicators">
          <PaneIndicators
            compact
            paneId={slot.id}
            scope={slot.presetId ? `preset:${slot.presetId}` : `pane:${slot.id}`}
          />
        </PaneControlTooltip>

        {/* Chart preset */}

        <PaneControlTooltip content="Chart preset">
          <ChartPresetSelector
            variant="pane"
            symbol={slot.symbol}
            timeframe={slot.timeframe}
            presets={symbolPresets}
            selectedId={slot.presetId}
            defaultId={getDefaultSymbolChartPresetId(slot.symbol, slot.timeframe)}
            onSelect={(presetId) => {
              const preset = presets.find((item) => item.id === presetId);

              onPatch(
                slot.id,
                preset
                  ? {
                      presetId: preset.id,
                      chartType: preset.chartType,
                      indicators: preset.indicators,
                    }
                  : {
                      presetId: undefined,
                      ...getSharedChartSetup(),
                    },
              );
            }}
            onSetDefault={(presetId) => {
              try {
                setDefaultSymbolChartPreset(slot.symbol, slot.timeframe, presetId);
              } catch (error) {
                toast.error(
                  'Chart presets',
                  error instanceof Error
                    ? error.message
                    : 'Could not set the default chart preset.',
                );
              }
            }}
            onSave={handleSavePreset}
          />
        </PaneControlTooltip>

        {/* Replay */}

        <PaneControlTooltip
          content={
            slot.replay ? 'Remove chart from backtest' : 'Include chart in backtest'
          }
        >
          <ControlButton
            type="button"
            onClick={() => {
              onPatch(slot.id, {
                replay: !slot.replay,
              });
            }}
            className={cn(
              'pane-control pane-control--icon',
              slot.replay && 'pane-control--active',
            )}
            aria-pressed={slot.replay}
            aria-label={
              slot.replay ? 'Remove chart from backtest' : 'Include chart in backtest'
            }
          >
            <History
              size={13}
              strokeWidth={1.7}
              aria-hidden="true"
            />
          </ControlButton>
        </PaneControlTooltip>
      </ChartPaneControls>
      <div className="relative min-h-0 flex-1">
        <ReplayPaneNotice
          visible={replayActive && slot.replay && replayCandles.length === 0}
          loading={replayHistoryLoading || (candlesFetching && !candles.length)}
          timeframe={slot.timeframe}
        />
        <ChartPanel
          analysisPanelId={slot.id}
          analysisActive={isActive}
          indicatorSettingsKey={
            slot.presetId ? `preset:${slot.presetId}` : `pane:${slot.id}`
          }
          chartPreferencesProfileId={chartPreferenceProfileId}
          candles={fineReplay.historyCutoff != null ? fineReplay.candles : replayCandles}
          replayHistoryCutoffTimestamp={fineReplay.historyCutoff}
          onHistoryLoaded={handleHistoryLoaded}
          candlesArePlaceholder={isPlaceholderData}
          candlesLoading={candlesPending}
          isDeepHistory
          selectedSymbol={slot.symbol}
          timeframe={slot.timeframe}
          chartType={slot.chartType}
          isDark={isDark}
          activeIndicators={slot.indicators}
          drawingTool={drawingTool}
          drawings={drawings}
          onAddDrawing={addDrawing}
          onUpdateDrawing={updateDrawing}
          onRemoveDrawing={removeDrawing}
          onDrawingComplete={onDrawingComplete}
          onDrawingToolSelect={onDrawingToolSelect}
          onUndoDrawing={undo}
          onRedoDrawing={redo}
          magnetMode={magnetMode}
          onCycleMagnet={onCycleMagnet}
          stayInDrawingMode={stayInDrawingMode}
          positions={
            replayActive
              ? []
              : positions.filter((position) => position.symbolName === slot.symbol)
          }
          orders={
            replayActive ? [] : orders.filter((order) => order.symbolName === slot.symbol)
          }
          onModifyPosition={(id, changes) => {
            const liveAccount = useLiveTradingStore.getState().account;
            void sendLiveTrade(
              {
                action: 'modify-position',
                ticket: Number(id),
                ...changes,
              },
              liveAccount
                ? {
                    login: liveAccount.login,
                    server: liveAccount.server,
                    instanceId: liveAccount.instanceId,
                  }
                : undefined,
            ).catch((error) => toast.error('MT5 update failed', error.message));
          }}
          tick={slot.replay && replayActive ? undefined : tick}
          liveCandle={slot.replay && replayActive ? undefined : liveCandle}
          pipDigits={pipDigits}
          symbolInfo={symbolInfo}
          activePlugins={activePlugins}
          onTogglePlugin={onTogglePlugin}
          replayCursorTimestamp={slot.replay && replayActive ? replayCursor : null}
          onReplayPick={onPick}
          accountEquity={accountEquity}
          accountId={replayActive ? null : accountId}
          onClearDrawings={clearDrawings}
          onAnalysisTimeframeChange={(timeframe) => onPatch(slot.id, { timeframe })}
          onClearIndicators={() => onPatch(slot.id, { indicators: [] })}
          isReplaying={slot.replay && replayActive}
          replayPickerActive={replayPickerActive && slot.replay}
          onReplayPicked={onReplayPicked}
          showDrawingToolRail={false}
        />
      </div>
    </section>
  );
});
