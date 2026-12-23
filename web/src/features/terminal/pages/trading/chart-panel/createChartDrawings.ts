import { createVolumeIntrabarProvider } from '../../../lib/chart-plugins/drawing-tools/extra-tools/volume-intrabar.ts';
import { DrawingToolsManager } from '../../../lib/chart-plugins/drawing-tools/manager.ts';
import { getResolvedBindings } from '../../../../keyboard-shortcuts/index.ts';
import { makeChartCursor } from '../chartCursor.ts';
import { TF_INTERVAL_MS } from '../constants.ts';
import { loadIctBars } from '../useIctSecurity.ts';
import type { Options as LifecycleOptions } from './useChartLifecycle.types.ts';
import type { IChartApi, ISeriesApi } from 'lightweight-charts';

interface SetupOptions {
  chart: IChartApi;
  candleSeries: ISeriesApi<'Candlestick'>;
  containerRef: { current: HTMLDivElement };
  timeframeRef: LifecycleOptions['timeframeRef'];
  accountEquityRef: LifecycleOptions['accountEquityRef'];
  chartPrefs: LifecycleOptions['chartPrefs'];
  colors: LifecycleOptions['colors'];
  initialColors: LifecycleOptions['colors'];
  onAddDrawingRef: LifecycleOptions['onAddDrawingRef'];
  onUpdateDrawingRef: LifecycleOptions['onUpdateDrawingRef'];
  onRemoveDrawingRef: LifecycleOptions['onRemoveDrawingRef'];
  onDrawingCompleteRef: LifecycleOptions['onDrawingCompleteRef'];
  setSelectedDrawingIds: LifecycleOptions['setSelectedDrawingIds'];
  setSettingsDrawingId: LifecycleOptions['setSettingsDrawingId'];
  setShowDrawingSettings: LifecycleOptions['setShowDrawingSettings'];
  setTextEditId: LifecycleOptions['setTextEditId'];
  drawingMenuOpenedRef: LifecycleOptions['drawingMenuOpenedRef'];
  setContextMenu: LifecycleOptions['setContextMenu'];
  onDrawingToolSelectRef: LifecycleOptions['onDrawingToolSelectRef'];
  onUndoDrawingRef: LifecycleOptions['onUndoDrawingRef'];
  onRedoDrawingRef: LifecycleOptions['onRedoDrawingRef'];
  drawingsRef: LifecycleOptions['drawingsRef'];
  drawingToolRef: LifecycleOptions['drawingToolRef'];
  magnetRef: LifecycleOptions['magnetRef'];
  styleDefaultsRef: LifecycleOptions['styleDefaultsRef'];
  stayInModeRef: LifecycleOptions['stayInModeRef'];
  volumeSeries: ISeriesApi<'Histogram'>;
  selectedSymbolRef: LifecycleOptions['selectedSymbolRef'];
  intrabarCursorRef: LifecycleOptions['intrabarCursorRef'];
  drawingManagerRef: LifecycleOptions['drawingManagerRef'];
}

export function createChartDrawings({
  chart,
  candleSeries,
  containerRef,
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
}: SetupOptions) {
  const drawingManager = new DrawingToolsManager({
    chart,
    series: candleSeries,
    container: containerRef.current,
    intervalSec: (TF_INTERVAL_MS[timeframeRef.current] ?? 60_000) / 1000,
    timeframe: timeframeRef.current,
    accountEquity: accountEquityRef.current,
    accentColor: chartPrefs.accentColor || colors.up,
    cursor: makeChartCursor(
      chartPrefs.colorCrosshairCursor ||
        chartPrefs.colorCrosshair ||
        initialColors.crosshair,
    ),
    callbacks: {
      onAdd: (d) => onAddDrawingRef.current(d),
      onUpdate: (d) => onUpdateDrawingRef.current?.(d),
      onRemove: (id) => onRemoveDrawingRef.current?.(id),
      onToolFinished: () => onDrawingCompleteRef.current?.(),
      onSelectionChange: (ids) => {
        setSelectedDrawingIds(ids);
      },
      onRequestSettings: (id) => {
        setSelectedDrawingIds([id]);
        setSettingsDrawingId(id);
        setShowDrawingSettings(true);
      },
      onRequestTextEdit: (id) => {
        setSelectedDrawingIds([id]);
        setTextEditId(id);
      },
      onContextMenu: (id, clientX, clientY) => {
        drawingMenuOpenedRef.current = true;
        setSelectedDrawingIds([id]);
        setContextMenu({ id, x: clientX, y: clientY });
      },
      onSelectTool: (t) => onDrawingToolSelectRef.current?.(t),
      onUndo: () => onUndoDrawingRef.current?.(),
      onRedo: () => onRedoDrawingRef.current?.(),
    },
    resolveShortcut: (event) => getResolvedBindings().match(event, ['drawing']),
  });
  drawingManager.setDrawings(drawingsRef.current);
  drawingManager.setTool(drawingToolRef.current);
  drawingManager.setMagnetMode(magnetRef.current);
  drawingManager.setStyleDefaults(styleDefaultsRef.current);
  drawingManager.setStayInDrawingMode(stayInModeRef.current);
  drawingManager.setVolumeSeries(volumeSeries);
  const volumeIntrabar = createVolumeIntrabarProvider({
    load: (symbol, seconds, from, to, signal) =>
      loadIctBars(symbol, seconds, from, to, signal),
    getSymbol: () => selectedSymbolRef.current,
    getCursor: () => intrabarCursorRef.current,
  });
  drawingManager.setIntrabarSource(volumeIntrabar);
  drawingManagerRef.current = drawingManager;

  return { drawingManager, volumeIntrabar };
}
