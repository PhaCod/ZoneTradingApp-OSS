import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { useChartPreferences } from '../../../hooks/useChartPreferences.ts';
import { terminalReloadEvent, terminalStorage } from '../../../integration/storage.ts';
import { terminalIndicatorNames } from '../../../integration/layout.ts';
import type { LayoutDocument } from '../../../../workspaces/types.ts';
import type { IndicatorType } from '../../../lib/indicators.ts';
import {
  getChartPresetOnContextEntry,
  updateSharedChartSetup,
} from '../../../services/chartPresetState.ts';
import {
  getSymbolChartPresets,
  updateSymbolChartPreset,
} from '../../../services/chartSymbolPresets.ts';
import {
  paneIndicatorOverride,
  setPaneIndicatorOverride,
} from '../../../integration/paneIndicatorOverrides.ts';
import type { ReplayTimeline } from '../../../services/replay.ts';
import { useReplayTradingStore } from '../../../services/replayTradingStore.ts';
import type { Order, Position, Symbol } from '../../../services/schemas.ts';
import { useTradingStore } from '../../../services/store/store.tsx';
import { ChartKeyboardShortcuts } from '../chart-keyboard-shortcuts/ChartKeyboardShortcuts.tsx';
import { getChartLayout, getChartLayoutCount } from '../chartLayouts.ts';
import type { ChartLayout } from '../chartLayouts.ts';
import { normalizeChartType } from '../chartTypes.ts';
import { TF_INTERVAL_MS } from '../constants.ts';
import type { DrawingTool, MagnetMode, Timeframe } from '../constants.ts';
import { DrawingToolRail } from '../drawing-tool-rail/DrawingToolRail.tsx';
import type { DrawingToolRailBounds } from '../drawing-tool-rail/DrawingToolRail.tsx';
import { FootprintToolbarControls } from '../footprint-toolbar-controls/FootprintToolbarControls.tsx';
import type { ReplayCandleSource } from '../replayCandles.ts';
import { MultiChartTile } from './multi-chart-tile/MultiChartTile.tsx';
import type { ChartSlot, ChartRange, LayoutTracks } from './types.ts';
import {
  readSavedLayoutTracks,
  defaultLayoutTracks,
  parseLayoutAreas,
  readSavedWorkspace,
} from './layout.ts';

export const MultiChartWorkspace = memo(function MultiChartWorkspace({
  layout,
  replayPickerActive,
  onReplayTimelineChange,
  onReplayActivated,
  onReplayPicked,
  selectedSymbol,
  timeframe,
  symbols,
  isDark,
  drawingTool,
  activeIndicators,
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
  onFocusedChartChange,
  replayActivationRequest = 0,
}: {
  layout: ChartLayout;
  replayPickerActive: boolean;
  replayActivationRequest?: number;
  onReplayTimelineChange: (timeline: ReplayTimeline | null) => void;
  onReplayActivated: () => void;
  onReplayPicked: () => void;
  selectedSymbol: string;
  timeframe: Timeframe;
  symbols: Symbol[];
  isDark: boolean;
  drawingTool: DrawingTool;
  activeIndicators: IndicatorType[];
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
  onFocusedChartChange?: (chart: { symbol: string; replay: boolean }) => void;
}) {
  const [slots, setSlots] = useState<ChartSlot[]>(() =>
    readSavedWorkspace(selectedSymbol, timeframe, activeIndicators),
  );
  useEffect(() => {
    const update = (event: Event) => {
      const { paneId, names } = (
        event as CustomEvent<{ paneId: string; names: IndicatorType[] }>
      ).detail;
      setSlots((current) =>
        current.map((slot) =>
          slot.id === paneId ? { ...slot, indicators: names } : slot,
        ),
      );
    };
    window.addEventListener('zonetrading:pane-indicators', update);
    const updateSymbol = (event: Event) => {
      const { paneId, symbol } = (
        event as CustomEvent<{ paneId: string; symbol: string }>
      ).detail;
      setSlots((current) =>
        current.map((slot) => (slot.id === paneId ? { ...slot, symbol } : slot)),
      );
    };
    window.addEventListener('zonetrading:pane-symbol', updateSymbol);

    return () => {
      window.removeEventListener('zonetrading:pane-indicators', update);
      window.removeEventListener('zonetrading:pane-symbol', updateSymbol);
    };
  }, []);
  const [symbolPresets, setSymbolPresets] = useState(getSymbolChartPresets);
  const [activeSlotId, setActiveSlotId] = useState(() => {
    try {
      return (
        JSON.parse(terminalStorage.getItem('multi-chart-workspace') ?? '{}')
          .activeSlotId ?? slots[0]?.id
      );
    } catch {
      return slots[0]?.id;
    }
  });
  useEffect(() => {
    const reload = (event: Event) => {
      const next = (event as CustomEvent<LayoutDocument>).detail;
      const active = next.panes.find((pane) => pane.id === next.activePaneId)!;
      setSlots(
        readSavedWorkspace(
          active.symbol,
          active.timeframe,
          terminalIndicatorNames(active.indicators) as IndicatorType[],
        ).map((slot) => {
          const pane = next.panes.find((item) => item.id === slot.id);

          return pane
            ? {
                ...slot,
                presetId: undefined,
                chartType: normalizeChartType(pane.chartType),
                indicators: terminalIndicatorNames(pane.indicators) as IndicatorType[],
              }
            : slot;
        }),
      );
      setActiveSlotId(next.activePaneId);
    };
    window.addEventListener(terminalReloadEvent, reload);

    return () => window.removeEventListener(terminalReloadEvent, reload);
  }, []);
  useEffect(() => {
    const refresh = () => setSymbolPresets(getSymbolChartPresets());
    window.addEventListener('chart-symbol-presets-updated', refresh);
    window.addEventListener('chart-preferences-updated', refresh);
    window.addEventListener('storage', refresh);

    return () => {
      window.removeEventListener('chart-symbol-presets-updated', refresh);
      window.removeEventListener('chart-preferences-updated', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);
  useEffect(() => {
    setSlots((current) =>
      current.map((slot) => {
        const presetId = slot.presetId;
        const preset = symbolPresets.find(
          (item) => item.id === presetId && item.symbol === slot.symbol,
        );
        if (!preset) {
          return slot.presetId === undefined ? slot : { ...slot, presetId: undefined };
        }
        const indicators =
          paneIndicatorOverride(slot.id, slot.symbol, slot.timeframe) ??
          preset.indicators;

        return slot.chartType === preset.chartType &&
          slot.indicators.length === indicators.length &&
          slot.indicators.every((indicator, index) => indicator === indicators[index]) &&
          slot.presetId === preset.id
          ? slot
          : {
              ...slot,
              presetId: preset.id,
              chartType: preset.chartType,
              indicators: [...indicators],
            };
      }),
    );
  }, [symbolPresets]);
  useEffect(() => {
    const focused = slots.find((slot) => slot.id === activeSlotId) ?? slots[0];
    if (focused) {
      onFocusedChartChange?.({ symbol: focused.symbol, replay: focused.replay });
    }
  }, [activeSlotId, slots, onFocusedChartChange]);
  const [ranges, setRanges] = useState<Record<string, ChartRange>>({});
  const [replayDataBySlot, setReplayDataBySlot] = useState<
    Record<string, ReplayCandleSource>
  >({});
  const [railBounds, setRailBounds] = useState<DrawingToolRailBounds | null>(null);
  const [savedLayoutTracks, setSavedLayoutTracks] =
    useState<Partial<Record<ChartLayout, LayoutTracks>>>(readSavedLayoutTracks);
  useEffect(() => {
    const reload = () => setSavedLayoutTracks(readSavedLayoutTracks());
    window.addEventListener(terminalReloadEvent, reload);

    return () => window.removeEventListener(terminalReloadEvent, reload);
  }, []);
  const [isResizingTracks, setIsResizingTracks] = useState(false);
  const draggedSlotRef = useRef<string | null>(null);
  const resizeCleanupRef = useRef<((updateState?: boolean) => void) | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const chartPrefs = useChartPreferences();
  const isReplaying = useTradingStore((state) => state.isReplaying);
  const replayPaused = useTradingStore((state) => state.replayPaused);
  const replaySpeed = useTradingStore((state) => state.replaySpeed);
  const replayStep = useTradingStore((state) => state.replayStep);
  const replayCursor = useTradingStore((state) => state.replayCursorTimestamp);
  const setChartLayoutSymbols = useTradingStore((state) => state.setChartLayoutSymbols);
  const setMultiChartMode = useTradingStore((state) => state.setMultiChartMode);
  const layoutConfig = getChartLayout(layout);
  const layoutCount = getChartLayoutCount(layout);
  const layoutTracks = savedLayoutTracks[layout] ?? defaultLayoutTracks(layout);
  const railOrientation = chartPrefs.drawingToolbarStick
    ? chartPrefs.drawingToolbarDock === 'left' ||
      chartPrefs.drawingToolbarDock === 'right'
      ? 'vertical'
      : 'horizontal'
    : chartPrefs.drawingToolbarOrientation;
  const handleRailBoundsChange = useCallback((bounds: DrawingToolRailBounds | null) => {
    setRailBounds((current) => {
      if (
        current?.left === bounds?.left &&
        current?.top === bounds?.top &&
        current?.right === bounds?.right &&
        current?.bottom === bounds?.bottom &&
        current?.width === bounds?.width &&
        current?.height === bounds?.height
      ) {
        return current;
      }

      return bounds;
    });
  }, []);
  const railSide = useMemo(() => {
    if (!railBounds) {
      return chartPrefs.drawingToolbarDock;
    }
    if (chartPrefs.drawingToolbarStick) {
      return chartPrefs.drawingToolbarDock;
    }
    if (railOrientation === 'horizontal') {
      return railBounds.top <= railBounds.bottom ? 'top' : 'bottom';
    }

    return railBounds.left <= railBounds.right ? 'left' : 'right';
  }, [
    chartPrefs.drawingToolbarDock,
    chartPrefs.drawingToolbarStick,
    railBounds,
    railOrientation,
  ]);
  const chartInsetStyle = useMemo<CSSProperties>(() => {
    const style: CSSProperties = {
      paddingTop: 0,
      paddingRight: 0,
      paddingBottom: 0,
      paddingLeft: 0,
    };
    if (!chartPrefs.drawingToolbarStick || !railBounds) {
      return style;
    }
    if (railSide === 'left') {
      style.paddingLeft = railBounds.width;
    }
    if (railSide === 'right') {
      style.paddingRight = railBounds.width;
    }
    if (railSide === 'top') {
      style.paddingTop = railBounds.height;
    }
    if (railSide === 'bottom') {
      style.paddingBottom = railBounds.height;
    }

    return style;
  }, [chartPrefs.drawingToolbarStick, railBounds, railSide]);

  const visibleSlots = useMemo(() => slots.slice(0, layoutCount), [slots, layoutCount]);
  const activeSlot =
    visibleSlots.find((slot) => slot.id === activeSlotId) ?? visibleSlots[0];
  const replaySlots = useMemo(
    () => visibleSlots.filter((slot) => slot.replay),
    [visibleSlots],
  );
  const replaySymbols = useMemo(
    () => [...new Set(replaySlots.map((slot) => slot.symbol))].sort(),
    [replaySlots],
  );
  const replayStepMs = useMemo(
    () =>
      replaySlots.length > 0
        ? Math.min(...replaySlots.map((slot) => TF_INTERVAL_MS[slot.timeframe] ?? 60_000))
        : 60_000,
    [replaySlots],
  );
  const replaySourcesBySymbol = useMemo(() => {
    const leaderBySymbol = new Map<string, ChartSlot>();
    for (const slot of replaySlots) {
      const currentLeader = leaderBySymbol.get(slot.symbol);
      if (
        !currentLeader ||
        (TF_INTERVAL_MS[slot.timeframe] ?? 60_000) <
          (TF_INTERVAL_MS[currentLeader.timeframe] ?? 60_000)
      ) {
        leaderBySymbol.set(slot.symbol, slot);
      }
    }
    const sources: Record<string, ReplayCandleSource> = {};
    for (const [symbol, leader] of leaderBySymbol) {
      const source = replayDataBySlot[leader.id];
      if (
        source &&
        source.symbol === symbol &&
        source.timeframe === leader.timeframe &&
        source.candles.length > 0
      ) {
        sources[symbol] = source;
      }
    }

    return sources;
  }, [replayDataBySlot, replaySlots]);
  const replayRanges = useMemo(
    () => replaySlots.map((slot) => ranges[slot.id]).filter(Boolean) as ChartRange[],
    [replaySlots, ranges],
  );
  const replayStart =
    replayRanges.length > 0 ? Math.min(...replayRanges.map((range) => range.start)) : 0;
  const replayEnd =
    replayRanges.length > 0 ? Math.max(...replayRanges.map((range) => range.end)) : 0;
  const replayRangeValid =
    replaySlots.length > 0 &&
    replayRanges.length === replaySlots.length &&
    replayEnd > replayStart;
  const replaySelection = useMemo(() => {
    const symbol = replaySlots[0]?.symbol;
    const source = symbol ? replaySourcesBySymbol[symbol] : undefined;

    return source
      ? {
          symbol: source.symbol,
          timeframe: source.timeframe,
          times: source.candles.map((candle) => candle.time * 1_000),
        }
      : undefined;
  }, [replaySlots, replaySourcesBySymbol]);

  useEffect(() => {
    onReplayTimelineChange(
      replayRangeValid
        ? {
            start: replayStart,
            end: replayEnd,
            stepMs: replayStepMs,
            symbols: replaySymbols,
            selection: replaySelection,
          }
        : null,
    );
  }, [
    onReplayTimelineChange,
    replayEnd,
    replayRangeValid,
    replayStart,
    replayStepMs,
    replaySymbols,
    replaySelection,
  ]);

  useEffect(() => () => onReplayTimelineChange(null), [onReplayTimelineChange]);

  useEffect(() => {
    terminalStorage.setItem(
      'multi-chart-workspace',
      JSON.stringify({ slots, activeSlotId }),
    );
  }, [slots, activeSlotId]);

  useEffect(() => {
    if (!isResizingTracks) {
      terminalStorage.setItem(
        'multi-chart-layout-tracks',
        JSON.stringify(savedLayoutTracks),
      );
    }
  }, [isResizingTracks, savedLayoutTracks]);

  useEffect(() => () => resizeCleanupRef.current?.(false), []);

  useEffect(() => {
    const symbolsInLayout = visibleSlots.map((slot) => slot.symbol);
    setChartLayoutSymbols(symbolsInLayout);
  }, [setChartLayoutSymbols, visibleSlots]);

  useEffect(() => {
    setMultiChartMode(true);

    return () => setMultiChartMode(false);
  }, [setMultiChartMode]);

  useEffect(() => () => setChartLayoutSymbols([]), [setChartLayoutSymbols]);

  useEffect(() => {
    if (isReplaying && replaySlots.length === 0) {
      useTradingStore.getState().onReplayStateChanged('stopped');
    }
  }, [isReplaying, replaySlots.length]);

  useEffect(() => {
    if (!isReplaying || replayPaused || !replayRangeValid || replayStep !== 'chart') {
      return;
    }
    let frame = 0;
    let previous = performance.now();
    const step = (now: number) => {
      if (useTradingStore.getState().replayPaused) {
        return;
      }
      if (now - previous < 100) {
        frame = requestAnimationFrame(step);

        return;
      }
      const elapsed = Math.min(250, now - previous);
      previous = now;
      if (useReplayTradingStore.getState().loading) {
        frame = requestAnimationFrame(step);

        return;
      }
      const cursor = useTradingStore.getState().replayCursorTimestamp ?? replayStart;
      const next = Math.min(
        replayEnd,
        cursor + (elapsed / 1_000) * replaySpeed * replayStepMs,
      );
      useTradingStore.setState({ replayCursorTimestamp: next });
      if (next >= replayEnd) {
        useTradingStore.getState().onReplayStateChanged('paused');

        return;
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);

    return () => cancelAnimationFrame(frame);
  }, [
    isReplaying,
    replayPaused,
    replaySpeed,
    replayRangeValid,
    replayEnd,
    replayStart,
    replayStepMs,
    replayStep,
  ]);

  const reportRange = useCallback((id: string, range: ChartRange | null) => {
    setRanges((current) => {
      if (!range) {
        if (!(id in current)) {
          return current;
        }
        const next = { ...current };
        delete next[id];

        return next;
      }
      const previous = current[id];
      if (previous?.scope === range.scope) {
        const start = Math.min(previous.start, range.start);
        const end = Math.max(previous.end, range.end);
        if (previous.start === start && previous.end === end) {
          return current;
        }

        return { ...current, [id]: { ...range, start, end } };
      }

      return { ...current, [id]: range };
    });
  }, []);
  const extendHistoryRange = useCallback((id: string, scope: string, start: number) => {
    setRanges((current) => {
      const range = current[id];
      if (!range || range.scope !== scope || start >= range.start) {
        return current;
      }

      return { ...current, [id]: { ...range, start } };
    });
  }, []);
  const reportReplayData = useCallback((id: string, source: ReplayCandleSource) => {
    setReplayDataBySlot((current) => {
      if (current[id] === source) {
        return current;
      }

      return { ...current, [id]: source };
    });
  }, []);
  const beginSlotDrag = useCallback((id: string) => {
    draggedSlotRef.current = id;
  }, []);
  const handleReplayPick = useCallback((timestamp: number) => {
    useTradingStore.setState({
      replayCursorTimestamp: timestamp,
      replayTickPosition: null,
      replayPaused: true,
    });
  }, []);

  const patchSlot = useCallback(
    (id: string, update: Partial<ChartSlot>) => {
      const slot = slots.find((item) => item.id === id);
      if (
        slot &&
        (update.symbol !== undefined || update.timeframe !== undefined) &&
        !Object.prototype.hasOwnProperty.call(update, 'presetId')
      ) {
        const next = getChartPresetOnContextEntry(
          update.symbol ?? slot.symbol,
          update.timeframe ?? slot.timeframe,
        );
        update = { ...update, ...next, presetId: next.presetId };
      }
      const keepsCurrentPreset =
        // Explicit preset/context changes may seed indicators again; ordinary
        // pane edits must not be overwritten by the preset refresh effect.
        slot?.presetId &&
        (!Object.prototype.hasOwnProperty.call(update, 'presetId') ||
          update.presetId === slot.presetId) &&
        (!Object.prototype.hasOwnProperty.call(update, 'symbol') ||
          update.symbol === slot.symbol);
      const changesSetup =
        update.chartType !== undefined || update.indicators !== undefined;
      const changesContext =
        update.symbol !== undefined ||
        update.timeframe !== undefined ||
        Object.prototype.hasOwnProperty.call(update, 'presetId');
      if (slot && update.indicators !== undefined) {
        setPaneIndicatorOverride(
          id,
          update.symbol ?? slot.symbol,
          update.timeframe ?? slot.timeframe,
          changesContext ? undefined : update.indicators,
        );
      }
      if (slot?.presetId && keepsCurrentPreset && changesSetup && !changesContext) {
        updateSymbolChartPreset(slot.presetId, {
          ...(update.chartType !== undefined ? { chartType: update.chartType } : {}),
          ...(update.indicators !== undefined ? { indicators: update.indicators } : {}),
        });
      }
      if (slot && !slot.presetId && changesSetup && !changesContext) {
        updateSharedChartSetup({
          ...(update.chartType !== undefined ? { chartType: update.chartType } : {}),
          ...(update.indicators !== undefined ? { indicators: update.indicators } : {}),
        });
      }
      setSlots((current) =>
        current.map((slot) =>
          slot.id === id
            ? {
                ...slot,
                ...update,
                ...(update.chartType === 'footprint' && slot.chartType !== 'footprint'
                  ? { previousChartType: slot.chartType }
                  : {}),
              }
            : slot,
        ),
      );
    },
    [slots],
  );

  const handleSlotPatch = useCallback(
    (id: string, update: Partial<ChartSlot>) => {
      if (update.replay !== undefined) {
        if (update.replay) {
          onReplayActivated();
        }
        const nextSelectedCount =
          visibleSlots.filter((slot) => slot.replay).length + (update.replay ? 1 : -1);
        if (update.replay && !isReplaying) {
          const selectedRange = ranges[id];
          const availableRanges = [
            ...replayRanges,
            ...(selectedRange ? [selectedRange] : []),
          ];
          const currentTime =
            availableRanges.length > 0
              ? Math.max(...availableRanges.map((range) => range.end))
              : Number.NaN;
          if (Number.isFinite(currentTime)) {
            useTradingStore.getState().onReplayStateChanged('started', {
              cursorTimestamp: currentTime,
            });
            useTradingStore.setState({ replayPaused: true });
          }
        } else if (!update.replay && nextSelectedCount === 0 && isReplaying) {
          useTradingStore.getState().onReplayStateChanged('stopped');
        }
      }
      patchSlot(id, update);
    },
    [
      isReplaying,
      onReplayActivated,
      patchSlot,
      ranges,
      replayRanges,
      slots,
      visibleSlots,
    ],
  );

  const handledActivation = useRef(replayActivationRequest);
  useEffect(() => {
    if (replayActivationRequest === handledActivation.current) {
      return;
    }
    if (!activeSlot || !ranges[activeSlot.id]) {
      return;
    }
    handledActivation.current = replayActivationRequest;
    handleSlotPatch(activeSlot.id, { replay: true });
  }, [replayActivationRequest, activeSlot, ranges, handleSlotPatch]);

  const moveSlot = useCallback((targetId: string) => {
    const sourceId = draggedSlotRef.current;
    draggedSlotRef.current = null;
    if (!sourceId || sourceId === targetId) {
      return;
    }
    setSlots((current) => {
      const from = current.findIndex((slot) => slot.id === sourceId);
      const to = current.findIndex((slot) => slot.id === targetId);
      if (from < 0 || to < 0) {
        return current;
      }
      const next = [...current];
      const [moved] = next.splice(from, 1);
      if (!moved) {
        return current;
      }
      next.splice(to, 0, moved);

      return next;
    });
  }, []);

  const beginTrackResize = useCallback(
    (
      axis: 'columns' | 'rows',
      boundaryIndex: number,
      event: React.PointerEvent<HTMLButtonElement>,
    ) => {
      event.preventDefault();
      event.stopPropagation();
      const grid = gridRef.current;
      if (!grid) {
        return;
      }
      const rect = grid.getBoundingClientRect();
      const tracks = layoutTracks[axis];
      const dimension = axis === 'columns' ? rect.width : rect.height;
      if (dimension <= 0) {
        return;
      }
      const startPosition = axis === 'columns' ? event.clientX : event.clientY;
      const pairTotal = tracks[boundaryIndex]! + tracks[boundaryIndex + 1]!;
      const minimumTrack = pairTotal * 0.15;
      const pointerId = event.pointerId;
      resizeCleanupRef.current?.();

      const handleMove = (moveEvent: PointerEvent) => {
        const position = axis === 'columns' ? moveEvent.clientX : moveEvent.clientY;
        const delta =
          ((position - startPosition) / dimension) *
          tracks.reduce((sum, track) => sum + track, 0);
        const first = Math.min(
          pairTotal - minimumTrack,
          Math.max(minimumTrack, tracks[boundaryIndex]! + delta),
        );
        const nextTracks = [...tracks];
        nextTracks[boundaryIndex] = first;
        nextTracks[boundaryIndex + 1] = pairTotal - first;
        setSavedLayoutTracks((current) => ({
          ...current,
          [layout]: {
            ...(current[layout] ?? defaultLayoutTracks(layout)),
            [axis]: nextTracks,
          },
        }));
      };
      const cleanup = (updateState = true) => {
        window.removeEventListener('pointermove', handleMove);
        window.removeEventListener('pointerup', handleUp);
        window.removeEventListener('pointercancel', handleCancel);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        resizeCleanupRef.current = null;
        if (updateState) {
          setIsResizingTracks(false);
        }
      };
      const handleCancel = () => cleanup();
      const handleUp = (upEvent: PointerEvent) => {
        if (upEvent.pointerId === pointerId) {
          cleanup();
        }
      };
      document.body.style.cursor = axis === 'columns' ? 'col-resize' : 'row-resize';
      document.body.style.userSelect = 'none';
      setIsResizingTracks(true);
      resizeCleanupRef.current = cleanup;
      window.addEventListener('pointermove', handleMove);
      window.addEventListener('pointerup', handleUp);
      window.addEventListener('pointercancel', handleCancel);
    },
    [layout, layoutTracks],
  );

  const activeAreas = parseLayoutAreas(layoutConfig.areas);
  const activeTracks = layoutTracks;
  const renderResizeHandles = (
    axis: 'columns' | 'rows',
    tracks: number[],
    crossTracks: number[],
    areas: string[][],
  ) => {
    const total = tracks.reduce((sum, track) => sum + track, 0);
    const crossTotal = crossTracks.reduce((sum, track) => sum + track, 0);
    const percentageAt = (index: number) =>
      (crossTracks.slice(0, index).reduce((sum, track) => sum + track, 0) / crossTotal) *
      100;
    const boundaries = tracks.length - 1;

    return Array.from({ length: boundaries }, (_, boundaryIndex) => {
      const lineCount =
        axis === 'columns' ? areas.length : (areas[boundaryIndex]?.length ?? 0);
      const segments: Array<{ start: number; end: number }> = [];
      let segmentStart: number | null = null;
      for (let line = 0; line < lineCount; line += 1) {
        const separatesCharts =
          axis === 'columns'
            ? areas[line]?.[boundaryIndex] !== areas[line]?.[boundaryIndex + 1]
            : areas[boundaryIndex]?.[line] !== areas[boundaryIndex + 1]?.[line];
        if (separatesCharts && segmentStart === null) {
          segmentStart = line;
        }
        if ((!separatesCharts || line === lineCount - 1) && segmentStart !== null) {
          segments.push({ start: segmentStart, end: separatesCharts ? line + 1 : line });
          segmentStart = null;
        }
      }
      const boundaryPercent =
        (tracks.slice(0, boundaryIndex + 1).reduce((sum, track) => sum + track, 0) /
          total) *
        100;

      return segments.map((segment, segmentIndex) => {
        const vertical = axis === 'columns';
        const startPercent = percentageAt(segment.start);
        const endPercent = percentageAt(segment.end);

        return (
          <ControlButton
            key={`${axis}-${boundaryIndex}-${segmentIndex}`}
            type="button"
            role="separator"
            aria-orientation={vertical ? 'vertical' : 'horizontal'}
            aria-label={`Resize chart ${vertical ? 'width' : 'height'}`}
            title={`Drag to resize chart ${vertical ? 'width' : 'height'}`}
            onPointerDown={(event) => beginTrackResize(axis, boundaryIndex, event)}
            className={`group absolute z-30 flex touch-none items-center justify-center bg-transparent ${
              vertical
                ? 'w-3 -translate-x-1/2 cursor-col-resize'
                : 'h-3 -translate-y-1/2 cursor-row-resize'
            }`}
            style={
              vertical
                ? {
                    left: `${boundaryPercent}%`,
                    top: `${startPercent}%`,
                    height: `${endPercent - startPercent}%`,
                  }
                : {
                    top: `${boundaryPercent}%`,
                    left: `${startPercent}%`,
                    width: `${endPercent - startPercent}%`,
                  }
            }
          >
            <span
              className={`rounded-full bg-border/70 transition-colors group-hover:bg-primary group-active:bg-primary ${
                vertical ? 'h-10 w-0.5' : 'h-0.5 w-10'
              }`}
            />
          </ControlButton>
        );
      });
    });
  };

  return (
    <div
      ref={rootRef}
      className="relative flex h-full min-h-0 flex-col overflow-hidden"
    >
      {activeSlot && (
        <ChartKeyboardShortcuts
          chartType={activeSlot.chartType}
          previousChartType={activeSlot.previousChartType}
          key={activeSlot.id}
          label={`${activeSlot.symbol} · ${activeSlot.timeframe}`}
          symbols={symbols}
          onSymbolChange={(symbol) => patchSlot(activeSlot.id, { symbol })}
          onChartTypeChange={(chartType) => patchSlot(activeSlot.id, { chartType })}
          onTimeframeChange={(timeframe) => patchSlot(activeSlot.id, { timeframe })}
        />
      )}
      <DrawingToolRail
        accessory={
          activeSlot?.chartType === 'footprint' ? (
            <FootprintToolbarControls
              key={activeSlot.id}
              scope={activeSlot.id}
              vertical={railOrientation === 'vertical'}
            />
          ) : undefined
        }
        drawingTool={drawingTool}
        magnetMode={magnetMode}
        onCycleMagnet={onCycleMagnet}
        orientation={railOrientation}
        stick={chartPrefs.drawingToolbarStick}
        grouped={chartPrefs.drawingToolbarGrouped}
        dock={chartPrefs.drawingToolbarDock}
        onDrawingTool={onDrawingToolSelect}
        onBoundsChange={handleRailBoundsChange}
        multipleChartsLayout={true}
      />
      <div
        className="min-h-0 flex-1 overflow-hidden"
        style={chartInsetStyle}
      >
        <div
          ref={gridRef}
          className="relative grid h-full w-full min-h-0 gap-[1px] overflow-hidden border-t border-border bg-border"
          style={{
            gridTemplateAreas: layoutConfig.areas,
            gridTemplateColumns: activeTracks.columns
              .map((track) => `minmax(0, ${track}fr)`)
              .join(' '),
            gridTemplateRows: activeTracks.rows
              .map((track) => `minmax(0, ${track}fr)`)
              .join(' '),
          }}
        >
          {visibleSlots.map((slot, index) => (
            <MultiChartTile
              key={slot.id}
              styleArea={String.fromCharCode(97 + index)}
              slot={slot}
              presets={symbolPresets}
              defaultIndicators={activeIndicators}
              isActive={slot.id === activeSlot?.id}
              onActivate={setActiveSlotId}
              symbols={symbols}
              isDark={isDark}
              drawingTool={drawingTool}
              activePlugins={activePlugins}
              onTogglePlugin={onTogglePlugin}
              magnetMode={magnetMode}
              onCycleMagnet={onCycleMagnet}
              stayInDrawingMode={stayInDrawingMode}
              onDrawingComplete={onDrawingComplete}
              onDrawingToolSelect={onDrawingToolSelect}
              positions={positions}
              orders={orders}
              accountId={accountId}
              accountEquity={accountEquity}
              replayActive={isReplaying}
              replayCursor={replayCursor}
              replayPriceSource={replaySourcesBySymbol[slot.symbol] ?? null}
              onPatch={handleSlotPatch}
              onRange={reportRange}
              onHistoryLoaded={extendHistoryRange}
              onReplayDataLoaded={reportReplayData}
              onPick={handleReplayPick}
              replayPickerActive={replayPickerActive}
              onReplayPicked={onReplayPicked}
              onDragStart={beginSlotDrag}
              onDrop={moveSlot}
            />
          ))}
          {renderResizeHandles(
            'columns',
            activeTracks.columns,
            activeTracks.rows,
            activeAreas,
          )}
          {renderResizeHandles(
            'rows',
            activeTracks.rows,
            activeTracks.columns,
            activeAreas,
          )}
        </div>
      </div>
    </div>
  );
});
