import type {
  DataChangedScope,
  IChartApi,
  ISeriesApi,
  SeriesType,
} from 'lightweight-charts';
import type {
  CandleAnchorField,
  DrawingLine,
  DrawingTool,
  DrawingType,
  MagnetMode,
} from '../../../pages/trading/constants.ts';
import { createUuid } from '../../createUuid.ts';
import {
  getResolvedBindings,
  isEditableTarget,
  markShortcutHandled,
} from '../../../../keyboard-shortcuts/index.ts';
import {
  CANDLE_FIELDS,
  candleLowerBound,
  candleWindowEnd,
  resolveCandleAnchorTime,
} from './candleAnchors.ts';
import { drawingProjection, drawingProjectionPatch } from './drawingProjection.ts';
import { DrawingsPrimitive } from './drawings-primitive.ts';
import { drawingVisibilityPatch } from './drawingVisibility.ts';
import { elliottPatternForTool } from './elliott.ts';
import { getFibSettings } from './fibonacci.ts';
import { dist, type Pt, snapAngle } from './geometry.ts';
import { hitTest } from './hit-test.ts';
import {
  isChartPathPattern,
  isFreehandPath,
  isFreehandTool,
  isPathTool,
  pathPointCount,
} from './pathPatterns.ts';
import type { IntrabarSource } from './extra-tools/common.ts';
import { TEXT_OPTIONS } from './extra-tools/settings/builtin.settings.ts';
import { layoutDrawingText, type TextLayout } from './textLayout.ts';
import { buildExtraDrawing, extraPointCount, isExtraType } from './extraTools.ts';
import { movePositionEntry, normalizePosition, updatePosition } from './position.ts';
import {
  makeResolveCtx,
  projectedTime,
  type ResolveCtx,
  resolveEntry,
  timeToLogical,
  timeToX,
  xToLogical,
  xToTime,
  type VolumeSource,
} from './resolve.ts';
import type {
  DataPoint,
  DrawingCallbacks,
  Hit,
  ResolvedEntry,
  TimeKey,
} from './types.ts';

// Releasing the pointer farther than this from the first anchor commits the
// drawing in one press-drag-release gesture (otherwise we wait for a second
// click), mirroring TradingView's dual placement modes.
const DRAG_COMMIT_THRESHOLD_PX = 10;

// Magnet mode: snap an anchor's price to the nearest O/H/L/C of the bar under
// the cursor when within this many pixels (TradingView's "weak magnet").
const MAGNET_THRESHOLD_PX = 14;

// Object snapping: snap a placed/dragged anchor onto another drawing's anchor
// when the cursor is within this many pixels of it.
const SNAP_ANCHOR_PX = 8;
const FREEHAND_STEP_PX = 2;
const FREEHAND_MAX_POINTS = 4000;
const PATH_KIND_STYLE: Record<
  'polyline' | 'brush' | 'highlighter',
  Partial<DrawingLine>
> = {
  polyline: { fillOpacity: 0.15 },
  brush: { width: 2 },
  highlighter: { color: '#f0b90b', width: 14, opacity: 0.35 },
};

// Touch input gets fat-finger-friendly hit tolerances and a long-press menu.
const TOUCH_HIT_SCALE = 2;
const LONG_PRESS_MS = 500;
const LONG_PRESS_CANCEL_PX = 10;

// Rebindable drawing actions come from the keyboard-shortcut registry; tool
// actions are `drawing.tool.<tool>` (Alt+T/H/F/R by default, others unbound).
const DRAWING_TOOL_ACTION_PREFIX = 'drawing.tool.';

/** Resolves a keydown to a drawing-scope action id, or null. */
export type DrawingShortcutResolver = (event: KeyboardEvent) => string | null;

const defaultShortcutResolver: DrawingShortcutResolver = (event) =>
  getResolvedBindings().match(event, ['drawing']);

interface OhlcBar {
  open: number;
  high: number;
  low: number;
  close: number;
}

function asOhlc(bar: object): OhlcBar | null {
  const b = bar as Partial<OhlcBar>;
  const valid =
    typeof b.open === 'number' &&
    typeof b.high === 'number' &&
    typeof b.low === 'number' &&
    typeof b.close === 'number';

  return valid ? (b as OhlcBar) : null;
}

/** Minimal cross-input event surface shared by mouse and touch paths. */
interface TakeoverEvt {
  shiftKey: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

function evtFromTouch(e: TouchEvent): TakeoverEvt {
  return {
    shiftKey: false,
    preventDefault: () => e.preventDefault(),
    stopPropagation: () => e.stopPropagation(),
  };
}

/** Drop undefined-valued keys so a style default never overwrites with undefined. */
function definedOnly<T extends object>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const key of Object.keys(obj) as Array<keyof T>) {
    if (obj[key] !== undefined) {
      out[key] = obj[key];
    }
  }

  return out;
}

interface GroupMember {
  origin: DrawingLine;
  entry: ResolvedEntry;
}

interface DragState {
  hit: Hit;
  startX: number;
  startY: number;
  origin: DrawingLine;
  originEntry: ResolvedEntry;
  /** Other selected drawings that move together on body drags. */
  group: GroupMember[];
  moved: boolean;
  isTouch: boolean;
}

interface PlacingState {
  p1: DataPoint;
  p2?: DataPoint;
  path?: DataPoint[];
  startX: number;
  startY: number;
  /** First path click in pane pixels (closing a polyline). */
  originX?: number;
  originY?: number;
}

export interface DrawingToolsManagerOptions {
  chart: IChartApi;
  series: ISeriesApi<SeriesType>;
  container: HTMLElement;
  /** Chart timeframe interval in seconds — used for whitespace extrapolation. */
  intervalSec: number;
  /** Current timeframe label, stamped on new drawings as createdTf. */
  timeframe: string;
  /** Account equity — drives the position tool's $-risk / size readout. */
  accountEquity?: number;
  accentColor?: string;
  cursor?: string;
  callbacks: DrawingCallbacks;
  /** Keyboard action resolver; defaults to the account's resolved bindings. */
  resolveShortcut?: DrawingShortcutResolver;
}

/**
 * TradingView-style interaction layer for chart drawings.
 *
 * Placement: arm a tool, then click-move-click or press-drag-release with a
 * live preview. Editing: hover highlights, drag anchors or bodies (Shift =
 * 45° snap, magnet = OHLC snap), shift-click multi-selects and body drags
 * move the whole group, Delete removes the selection, Escape cancels. Touch
 * gets scaled hit targets, drag support, and long-press for settings.
 * Pointer-down events that land on a drawing are stopped in the capture
 * phase so the chart never pans underneath a drag.
 */
export class DrawingToolsManager {
  private readOnly = false;
  private readonly chart: IChartApi;
  private readonly series: ISeriesApi<SeriesType>;
  private readonly container: HTMLElement;
  private readonly cb: DrawingCallbacks;
  private readonly resolveShortcut: DrawingShortcutResolver;
  private readonly primitive: DrawingsPrimitive;
  // Mutable: the chart instance persists across timeframe changes (TradingView
  // behavior), so these are updated in place via updateTimeframe rather than
  // recreating the manager.
  private intervalSec: number;
  private timeframe: string;
  private accentColor: string;
  private chartCursor: string;

  private tool: DrawingTool = 'none';
  private drawings: DrawingLine[] = [];
  private placing: PlacingState | null = null;
  private drag: DragState | null = null;
  private selectedIds: string[] = [];
  private hoveredId: string | null = null;
  private magnetMode: MagnetMode = 'none';
  private stayInMode = false;
  private longPress: { timer: number; id: string; startPos: Pt } | null = null;
  private measureResult: DrawingLine | null = null;
  private temporaryMeasure = false;
  // Copy/paste clipboard (deep copies of the drawings copied with Ctrl/Cmd+C).
  private clipboard: DrawingLine[] = [];
  // Per-type appearances new drawings inherit from the latest style edit.
  private styleDefaults: Record<string, Partial<DrawingLine>> = {};
  private resolveContext: ResolveCtx | null = null;
  private readonly anchorCache = new Map<string, number>();
  private volumeSeries: VolumeSource | null = null;
  private intrabar: IntrabarSource | null = null;
  private readonly dataChanged = (scope: DataChangedScope) => {
    this.resolveContext = null;
    if (scope === 'full') {
      this.anchorCache.clear();
    }
  };

  constructor(opts: DrawingToolsManagerOptions) {
    this.chart = opts.chart;
    this.series = opts.series;
    this.container = opts.container;
    this.cb = opts.callbacks;
    this.resolveShortcut = opts.resolveShortcut ?? defaultShortcutResolver;
    this.intervalSec = opts.intervalSec;
    this.timeframe = opts.timeframe;
    this.accentColor = opts.accentColor ?? '#0ecb81';
    this.chartCursor = opts.cursor ?? 'crosshair';
    this.primitive = new DrawingsPrimitive();
    this.primitive.setIntervalSec(opts.intervalSec);
    this.primitive.setAccountEquity(opts.accountEquity ?? 0);
    this.primitive.setAccentColor(this.accentColor);
    this.series.attachPrimitive(this.primitive);
    this.series.subscribeDataChanged?.(this.dataChanged);
    this.container.addEventListener('mousedown', this.handleMouseDown, true);
    this.container.addEventListener('dblclick', this.handleDblClick);
    this.container.addEventListener('contextmenu', this.handleContextMenu);
    this.container.addEventListener('touchstart', this.handleTouchStart, {
      capture: true,
      passive: false,
    });
    window.addEventListener('mousemove', this.handleMouseMove);
    window.addEventListener('mouseup', this.handleMouseUp);
    window.addEventListener('touchmove', this.handleTouchMove, { passive: false });
    window.addEventListener('touchend', this.handleTouchEnd);
    window.addEventListener('touchcancel', this.handleTouchEnd);
    window.addEventListener('keydown', this.handleKeyDown);
    this.applyCursor(null);
  }

  setCursor(cursor: string): void {
    this.chartCursor = cursor;
    this.applyCursor(this.drag ? 'grabbing' : this.hoveredId ? 'pointer' : null);
  }

  destroy(): void {
    this.clearLongPress();
    try {
      this.series.unsubscribeDataChanged?.(this.dataChanged);
    } catch {
      /* chart already removed */
    }
    this.anchorCache.clear();
    this.resolveContext = null;
    this.container.removeEventListener('mousedown', this.handleMouseDown, true);
    this.container.removeEventListener('dblclick', this.handleDblClick);
    this.container.removeEventListener('contextmenu', this.handleContextMenu);
    this.container.removeEventListener('touchstart', this.handleTouchStart, true);
    window.removeEventListener('mousemove', this.handleMouseMove);
    window.removeEventListener('mouseup', this.handleMouseUp);
    window.removeEventListener('touchmove', this.handleTouchMove);
    window.removeEventListener('touchend', this.handleTouchEnd);
    window.removeEventListener('touchcancel', this.handleTouchEnd);
    window.removeEventListener('keydown', this.handleKeyDown);
    try {
      this.series.detachPrimitive(this.primitive);
    } catch {
      /* chart already removed */
    }
    this.container.style.cursor = '';
  }

  setTool(tool: DrawingTool): void {
    if (this.tool === tool) {
      return;
    }
    this.tool = tool;
    this.cancelPlacement();
    this.applyCursor(null);
  }

  setReadOnly(value: boolean): void {
    if (this.readOnly === value) {
      return;
    }
    this.readOnly = value;
    if (value) {
      this.clearLongPress();
      this.cancelPlacement();
      this.clearMeasure();
      this.drag = null;
      this.select([]);
      this.hoverHit(null);
    }
    this.applyCursor(null);
  }

  setMagnetMode(mode: MagnetMode): void {
    this.magnetMode = mode;
  }

  setStyleDefaults(defaults: Record<string, Partial<DrawingLine>>): void {
    this.styleDefaults = defaults;
    const measureDefaults = defaults.measure?.measureSettings;
    if (this.measureResult && measureDefaults) {
      this.measureResult = {
        ...this.measureResult,
        measureSettings: {
          ...this.measureResult.measureSettings,
          ...measureDefaults,
        },
      };
      this.primitive.setPreview(this.measureResult);
    }
  }

  setStayInDrawingMode(enabled: boolean): void {
    this.stayInMode = enabled;
  }

  setAccentColor(color: string): void {
    if (!/^#[0-9a-f]{6}$/i.test(color) || this.accentColor === color) {
      return;
    }
    this.accentColor = color;
    this.primitive.setAccentColor(color);
  }

  setAccountEquity(equity: number): void {
    this.primitive.setAccountEquity(equity);
  }

  refreshPriceDisplay(): void {
    this.primitive.refreshPriceDisplay();
  }

  /**
   * Re-point the manager at a new timeframe without recreating it. The chart
   * and drawing primitive stay alive (so drawings never blink out on a TF
   * switch); only the interval used for whitespace extrapolation and the
   * createdTf stamped on new drawings change.
   */
  updateTimeframe(timeframe: string, intervalSec: number): void {
    this.timeframe = timeframe;
    this.intervalSec = intervalSec;
    this.resolveContext = null;
    this.anchorCache.clear();
    this.primitive.setIntervalSec(intervalSec);
  }

  /** External selection (e.g. object tree row click). Unknown ids are dropped. */
  setSelection(ids: string[]): void {
    if (this.readOnly) {
      return;
    }
    this.select(ids.filter((id) => this.drawings.some((d) => d.id === id)));
  }

  /**
   * Bring a drawing into view (object tree navigation): scroll time so all of
   * its anchors are visible, widening the range when needed, then restore price
   * autoscale if the drawing is still above or below the pane.
   */
  revealDrawing(id: string): void {
    const d = this.drawings.find((drawing) => drawing.id === id);
    if (!d) {
      return;
    }
    const ctx = this.ctx();
    const scale = this.chart.timeScale();
    const times = [d.time, d.time2, d.time3, ...(d.pathPoints?.map((p) => p.time) ?? [])]
      .filter((time): time is number => time != null && Number.isFinite(time))
      .map((time) => timeToLogical(ctx, time))
      .filter((logical): logical is number => logical != null);
    const range = scale.getVisibleLogicalRange();
    if (times.length && range && d.type !== 'horizontal') {
      const lo = Math.min(...times);
      const hi = Math.max(...times);
      const width = range.to - range.from;
      const margin = width * 0.1;
      if (lo < range.from + margin || hi > range.to - margin) {
        const nextWidth = Math.max(width, (hi - lo) * 1.3 + 4);
        const center = (lo + hi) / 2;
        scale.setVisibleLogicalRange({
          from: center - nextWidth / 2,
          to: center + nextWidth / 2,
        });
      }
    }
    const prices = [
      d.price,
      d.price2,
      d.price3,
      d.stopPrice,
      d.targetPrice,
      ...(d.pathPoints?.map((p) => p.price) ?? []),
    ].filter((price): price is number => price != null && Number.isFinite(price));
    requestAnimationFrame(() => {
      const height = this.chart.paneSize?.().height ?? 0;
      const outside = prices.some((price) => {
        const y = this.series.priceToCoordinate(price);

        return y == null || y < 0 || (height > 0 && y > height);
      });
      if (outside) {
        this.series.priceScale().applyOptions({ autoScale: true });
      }
    });
  }

  setDrawings(drawings: DrawingLine[]): void {
    // Mid-drag the local copy is authoritative; the post-onUpdate sync will
    // deliver the final state once the drag ends.
    if (this.drag) {
      return;
    }
    this.drawings = drawings.map((d) => ({ ...d }));
    const pruned = this.selectedIds.filter((id) =>
      this.drawings.some((d) => d.id === id),
    );
    if (pruned.length !== this.selectedIds.length) {
      this.select(pruned);
    }
    this.primitive.setDrawings(this.drawings);
  }

  // ── Coordinate helpers ─────────────────────────────────────────────

  /** Current coordinate snapshot for the selected drawing's settings/toolbar. */
  getResolvedDrawing(id: string, snapshot?: DrawingLine): DrawingLine | null {
    // React can render an edited drawing before its effect synchronizes this
    // manager. Resolve the latest snapshot so consecutive toolbar edits merge.
    const drawing =
      snapshot?.id === id ? snapshot : this.drawings.find((d) => d.id === id);

    return drawing ? resolveEntry(drawing, this.ctx(), 'normal').d : null;
  }

  private ctx(): ResolveCtx {
    return (this.resolveContext ??= makeResolveCtx(
      this.chart,
      this.series,
      this.intervalSec,
      this.anchorCache,
      this.volumeSeries,
      this.intrabar,
    ));
  }

  /** Volume bars for VWAP / volume profile tools (null = tick count). */
  setVolumeSeries(series: VolumeSource | null): void {
    this.volumeSeries = series;
    this.resolveContext = null;
    this.primitive.setVolumeSeries(series);
  }

  /** Lower-timeframe candle cache read by volume profile resolutions. */
  setIntrabarSource(source: IntrabarSource | null): void {
    this.intrabar = source;
    this.resolveContext = null;
    this.primitive.setIntrabarSource(source);
  }

  /** Pointer position relative to the chart pane, or null when outside it. */
  private posFromClient(clientX: number, clientY: number): Pt | null {
    const rect = this.container.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const timeScale = this.chart.timeScale();
    const paneWidth = timeScale.width();
    const paneHeight = rect.height - timeScale.height();
    if (paneWidth <= 0 || x < 0 || y < 0 || x > paneWidth || y > paneHeight) {
      return null;
    }

    return { x, y };
  }

  private eventPos(e: MouseEvent): Pt | null {
    return this.posFromClient(e.clientX, e.clientY);
  }

  private toPoint(p: Pt): DataPoint | null {
    const time = xToTime(this.ctx(), p.x);
    const price = this.series.coordinateToPrice(p.y);
    if (time === null || price === null) {
      return null;
    }

    return { time, price };
  }

  private resolveAll(): ResolvedEntry[] {
    const ctx = this.ctx();

    return this.drawings.map((d) => resolveEntry(d, ctx, 'normal'));
  }

  // Build a drawing, then merge the user's saved style default for its type.
  private makeNew(
    tool: DrawingTool,
    p1: DataPoint,
    p2: DataPoint,
    p3?: DataPoint,
  ): DrawingLine {
    const d = this.buildNew(tool, p1, p2, p3);
    const def =
      this.styleDefaults[tool] ??
      (tool === 'measure' ? undefined : this.styleDefaults[d.type]);
    const styled = def ? { ...d, ...definedOnly(def) } : d;
    if (tool === 'measure') {
      styled.extendLeft = false;
      styled.extendRight = false;
      styled.extendFromCurrent = false;
    }
    Object.assign(styled, drawingVisibilityPatch(styled, undefined), {
      createdTf: this.timeframe,
    });
    const anchors: NonNullable<DrawingLine['candleAnchors']> = {};
    for (const [timeKey, priceKey, point] of [
      ['time', 'price', p1],
      ['time2', 'price2', p2],
      ['time3', 'price3', p3],
    ] as const) {
      if (
        point?.candleAnchor &&
        styled[timeKey] === point.time &&
        styled[priceKey] === point.price
      ) {
        anchors[timeKey] = point.candleAnchor;
      }
    }
    styled.candleAnchors = Object.keys(anchors).length ? anchors : undefined;
    if (
      styled.type === 'position' &&
      styled.positionSettings &&
      ['Long', 'Short'].includes(styled.positionSettings.entryLabel)
    ) {
      styled.positionSettings = {
        ...styled.positionSettings,
        entryLabel: styled.side === 'short' ? 'Short' : 'Long',
      };
    }

    return styled.type === 'position' ? normalizePosition(styled) : styled;
  }

  private buildNew(
    tool: DrawingTool,
    p1: DataPoint,
    p2: DataPoint,
    p3?: DataPoint,
  ): DrawingLine {
    if (tool === 'long-position' || tool === 'short-position') {
      return this.makePosition(tool === 'long-position' ? 'long' : 'short', p1, p2);
    }
    const base = {
      id: createUuid(),
      color: tool === 'trendline' ? '#2196F3' : '#f0b90b',
      createdTf: this.timeframe,
    };
    if (isExtraType(tool)) {
      return buildExtraDrawing(tool, base, p1, p2, p3);
    }
    if (tool === 'horizontal') {
      return { ...base, type: 'horizontal', price: p1.price };
    }
    if (tool === 'vertical') {
      return { ...base, type: 'vertical', price: p1.price, time: p1.time };
    }
    const two = {
      ...base,
      price: p1.price,
      time: p1.time,
      price2: p2.price,
      time2: p2.time,
    };
    if (tool === 'fibextension') {
      return {
        ...two,
        type: 'fibextension',
        price3: (p3 ?? p2).price,
        time3: (p3 ?? p2).time,
      };
    }
    if (tool === 'ray') {
      return { ...two, type: 'trendline', extendRight: true };
    }
    if (tool === 'extended') {
      return { ...two, type: 'trendline', extendLeft: true, extendRight: true };
    }
    if (tool === 'measure') {
      return {
        ...two,
        type: 'trendline',
        measure: true,
        color: '#b2b5be',
        lineStyle: 'solid',
        width: 1,
        arrowEnd: true,
        measureSettings: {
          lineColor: '#b2b5be',
          showBackground: true,
          backgroundColor: '#b2b5be',
          backgroundOpacity: 0.12,
          showHorizontal: true,
          showVertical: true,
          showArrows: true,
          arrowColor: '#b2b5be',
        },
      };
    }
    if (tool === 'path') {
      return { ...two, type: 'path', pathPoints: [p1, p2], arrowEnd: true };
    }
    if (tool === 'channel') {
      // Offset line defaults parallel and mirrored below so it's visible/draggable.
      return { ...two, type: 'channel', time3: p1.time, price3: 2 * p1.price - p2.price };
    }
    if (tool === 'text') {
      // Typed in place right after placement; the box grows from the click point.
      return {
        ...two,
        type: 'text',
        text: '',
        ...TEXT_OPTIONS.patch({}, { horizontalAnchor: 'left', verticalAlign: 'top' }),
      };
    }
    if (tool === 'note') {
      return {
        ...two,
        type: 'note',
        color: '#2962ff',
        text: 'Note',
        noteSettings: {
          backgroundColor: '#2962ff',
          backgroundOpacity: 0.95,
          textColor: '#ffffff',
          lineColor: '#2962ff',
          showLine: true,
          offsetX: 28,
          offsetY: -28,
          connectorX: 28,
          connectorY: -28,
        },
      };
    }
    if (tool === 'price-note') {
      return {
        ...two,
        type: 'price-note',
        color: '#2962ff',
        text: p1.price.toLocaleString(undefined, { maximumFractionDigits: 8 }),
        fontSize: 12,
        noteSettings: {
          backgroundColor: '#2962ff',
          backgroundOpacity: 1,
          textColor: '#ffffff',
          lineColor: '#2962ff',
          showLine: true,
          offsetX: 28,
          offsetY: -28,
          connectorX: 28,
          connectorY: -28,
          decimalPlaces: 3,
        },
      };
    }

    return { ...two, type: tool as DrawingType };
  }

  // Position tool: entry = first anchor price; the drag's release price becomes
  // the target and the stop is mirrored 1:1 on the opposite side (draggable
  // afterwards). Side only drives labelling/colour — risk math uses absolutes.
  private makePosition(
    side: 'long' | 'short',
    p1: DataPoint,
    p2: DataPoint,
  ): DrawingLine {
    const entry = p1.price;
    const distance = Math.max(Math.abs(p2.price - entry), 0.01);
    const sideSign = side === 'long' ? 1 : -1;
    const target = entry + sideSign * distance;

    return {
      id: createUuid(),
      type: 'position',
      side,
      color: '#787b86',
      createdTf: this.timeframe,
      price: entry,
      time: Math.min(p1.time, p2.time),
      time2: Math.max(p1.time, p2.time),
      targetPrice: target,
      stopPrice: entry - sideSign * distance,
      riskPct: 1,
      tickSize: 0.01,
      showPositionPrices: true,
      showPositionStats: true,
      profitColor: this.accentColor,
      lossColor: '#f23645',
      positionFillOpacity: 0.16,
      showPositionPriceLine: true,
      positionPriceLineColor: '#d1d4dc',
      positionPriceLineStyle: 'dashed',
      stopMode: 'price',
      targetMode: 'price',
    };
  }

  // ── Mouse handlers ─────────────────────────────────────────────────

  private handleMouseDown = (e: MouseEvent): void => {
    if (this.readOnly) {
      return;
    }
    if (e.button !== 0) {
      return;
    }
    const pos = this.eventPos(e);
    if (!pos) {
      return;
    }
    if (
      this.tool === 'none' &&
      e.shiftKey &&
      e.target instanceof Element &&
      e.target.closest(
        'button, input, textarea, select, [role="toolbar"], [role="menu"], [role="dialog"], [contenteditable="true"]',
      )
    ) {
      return;
    }
    this.clearMeasure();
    // Shift alone remains an angle/selection modifier. Only a fresh gesture
    // on empty chart space starts the temporary ruler in this chart.
    if (
      this.tool === 'none' &&
      !this.drag &&
      e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !hitTest(this.resolveAll(), pos)
    ) {
      this.setTool('measure');
      this.temporaryMeasure = true;
      this.cb.onSelectTool?.('measure');
    }
    if (this.tool !== 'none') {
      this.placementStart(pos, e);

      return;
    }
    this.selectionStart(pos, e, false);
  };

  private handleMouseMove = (e: MouseEvent): void => {
    if (this.readOnly) {
      return;
    }
    const pos = this.eventPos(e);
    if (this.drag) {
      if (pos) {
        this.dragMove(pos, e.shiftKey);
      }

      return;
    }
    if (!pos) {
      this.hoverHit(null);

      return;
    }
    if (this.placing) {
      this.placingMove(pos, e.shiftKey);

      return;
    }
    if (this.tool === 'none') {
      this.hoverHit(hitTest(this.resolveAll(), pos));
    }
  };

  private handleMouseUp = (e: MouseEvent): void => {
    if (this.drag) {
      this.endDrag();

      return;
    }
    const temporaryMeasure = this.temporaryMeasure;
    if (this.placing && isFreehandTool(this.tool)) {
      this.finishFreehand();

      return;
    }
    if (this.placing && !isPathTool(this.tool)) {
      this.maybeCommitPlacement(this.eventPos(e), e.shiftKey);
    }
    if (temporaryMeasure && this.placing) {
      // A short click must not leave the automatic ruler armed.
      this.tool = 'none';
      this.cancelPlacement();
      this.applyCursor(null);
      this.cb.onToolFinished();
    }
  };

  private handleDblClick = (e: MouseEvent): void => {
    if (this.readOnly) {
      return;
    }
    if (isPathTool(this.tool)) {
      e.preventDefault();
      e.stopPropagation();
      if (this.placing?.path && !pathPointCount(this.tool)) {
        this.finishOpenPath();
      }

      return;
    }
    if (this.tool !== 'none') {
      return;
    }
    const pos = this.eventPos(e);
    if (!pos) {
      return;
    }
    const hit = hitTest(this.resolveAll(), pos);
    if (!hit) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    this.select([hit.id]);
    const drawing = this.drawings.find((d) => d.id === hit.id);
    if (drawing?.type === 'text' && !drawing.locked && this.cb.onRequestTextEdit) {
      this.cb.onRequestTextEdit(hit.id);

      return;
    }
    this.cb.onRequestSettings?.(hit.id);
  };

  private handleContextMenu = (e: MouseEvent): void => {
    if (this.readOnly) {
      return;
    }
    if (isPathTool(this.tool) && this.placing) {
      e.preventDefault();
      e.stopPropagation();
      const points = this.placing.path ?? [];
      if (points.length >= 2 && !pathPointCount(this.tool)) {
        this.commitDrawing(this.makePath(points));
      } else {
        this.cancelPlacement();
      }

      return;
    }
    const pos = this.eventPos(e);
    if (!pos) {
      return;
    }
    const hit = hitTest(this.resolveAll(), pos);
    if (!hit) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (!this.selectedIds.includes(hit.id)) {
      this.select([hit.id]);
    }
    this.cb.onContextMenu?.(hit.id, e.clientX, e.clientY);
  };

  // ── Touch handlers ─────────────────────────────────────────────────

  private handleTouchStart = (e: TouchEvent): void => {
    if (this.readOnly) {
      return;
    }
    if (e.touches.length !== 1) {
      return;
    } // pinch / two-finger → chart
    const t = e.touches[0]!;
    const pos = this.posFromClient(t.clientX, t.clientY);
    if (!pos) {
      return;
    }
    if (this.tool !== 'none') {
      this.placementStart(pos, evtFromTouch(e));

      return;
    }
    const hit = this.selectionStart(pos, evtFromTouch(e), true);
    if (hit) {
      this.startLongPress(hit.id, pos);
    }
  };

  private handleTouchMove = (e: TouchEvent): void => {
    if (e.touches.length !== 1) {
      return;
    }
    const t = e.touches[0]!;
    const pos = this.posFromClient(t.clientX, t.clientY);
    this.cancelLongPressIfMoved(pos);
    if (this.drag) {
      e.preventDefault(); // keep the page/chart from scrolling mid-drag
      if (pos) {
        this.dragMove(pos, false);
      }

      return;
    }
    if (this.placing && pos) {
      this.placingMove(pos, false);
    }
  };

  private handleTouchEnd = (e: TouchEvent): void => {
    this.clearLongPress();
    if (this.drag) {
      this.endDrag();

      return;
    }
    if (this.placing && isFreehandTool(this.tool)) {
      this.finishFreehand();

      return;
    }
    if (!this.placing || isPathTool(this.tool)) {
      return;
    }
    const t = e.changedTouches[0];
    this.maybeCommitPlacement(t ? this.posFromClient(t.clientX, t.clientY) : null, false);
  };

  private startLongPress(id: string, pos: Pt): void {
    this.clearLongPress();
    const timer = window.setTimeout(() => {
      this.longPress = null;
      this.drag = null; // long-press opens settings instead of dragging
      this.applyCursor(null);
      this.cb.onRequestSettings?.(id);
    }, LONG_PRESS_MS);
    this.longPress = { timer, id, startPos: pos };
  }

  private cancelLongPressIfMoved(pos: Pt | null): void {
    if (!this.longPress) {
      return;
    }
    if (!pos || dist(pos, this.longPress.startPos) > LONG_PRESS_CANCEL_PX) {
      this.clearLongPress();
    }
  }

  private clearLongPress(): void {
    if (!this.longPress) {
      return;
    }
    window.clearTimeout(this.longPress.timer);
    this.longPress = null;
  }

  // ── Keyboard ───────────────────────────────────────────────────────

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (this.readOnly) {
      return;
    }
    if (isEditableTarget(e.target)) {
      return;
    }
    if (e.key === 'Backspace' && isPathTool(this.tool) && this.placing?.path) {
      e.preventDefault();
      const points = this.placing.path.slice(0, -1);
      if (!points.length) {
        this.cancelPlacement();
      } else {
        this.placing.path = points;
        this.primitive.setPreview(this.makePath(points));
      }

      return;
    }
    if (
      e.key === 'Enter' &&
      isPathTool(this.tool) &&
      this.placing?.path &&
      !pathPointCount(this.tool)
    ) {
      e.preventDefault();
      this.finishOpenPath();

      return;
    }
    if (this.handleActionShortcut(e) || this.handleArrowNudge(e)) {
      // Lets deferred shortcuts (replay arrows) yield to the drawing action.
      markShortcutHandled(e);

      return;
    }
    if (e.key === 'Escape') {
      this.handleEscape();

      return;
    }
    if (
      (e.key === 'Delete' || e.key === 'Backspace') &&
      this.selectedIds.length > 0 &&
      !this.drag
    ) {
      e.preventDefault();
      this.removeSelected();
    }
  };

  /**
   * Rebindable drawing actions (undo/redo, clipboard, `drawing.tool.<tool>`),
   * resolved through the injected keyboard-shortcut resolver.
   */
  private handleActionShortcut(e: KeyboardEvent): boolean {
    const action = this.resolveShortcut(e);
    if (!action) {
      return false;
    }
    const tool = action.startsWith(DRAWING_TOOL_ACTION_PREFIX)
      ? action.slice(DRAWING_TOOL_ACTION_PREFIX.length)
      : null;
    if (tool) {
      if (e.repeat) {
        return true;
      }
      e.preventDefault();
      this.cb.onSelectTool?.(tool as DrawingTool);

      return true;
    }
    switch (action) {
      case 'drawing.undo':
        e.preventDefault();
        this.cb.onUndo?.();

        return true;
      case 'drawing.redo':
        e.preventDefault();
        this.cb.onRedo?.();

        return true;
      case 'drawing.copy':
        // Keep the browser copy too: text selections elsewhere still copy.
        this.copySelected();

        return true;
      case 'drawing.paste':
        e.preventDefault();
        this.pasteClipboard();

        return true;
      case 'drawing.duplicate':
        e.preventDefault();
        this.copySelected();
        this.pasteClipboard();

        return true;
      default:
        return false;
    }
  }

  /** Arrow keys nudge the selection 1px (10px with Shift). */
  private handleArrowNudge(e: KeyboardEvent): boolean {
    const deltas: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const d = deltas[e.key];
    if (!d || this.selectedIds.length === 0) {
      return false;
    }
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    this.nudgeSelected(d[0] * step, d[1] * step);

    return true;
  }

  private copySelected(): void {
    this.clipboard = this.drawings
      .filter((d) => this.selectedIds.includes(d.id))
      .map((d) => ({ ...d }));
  }

  private pasteClipboard(): void {
    if (this.clipboard.length === 0) {
      return;
    }
    const dt = this.intervalSec * 3; // paste a few bars to the right
    const created = this.clipboard.map((d) => this.offsetCopy(d, dt));
    this.drawings = [...this.drawings, ...created];
    this.primitive.setDrawings(this.drawings);
    for (const d of created) {
      this.cb.onAdd({ ...d });
    }
    this.select(created.map((c) => c.id));
  }

  private offsetCopy(d: DrawingLine, dt: number): DrawingLine {
    const ctx = this.ctx();
    // Copy what is displayed. Moving the captured time also detaches its old candle provenance.
    const offset = (point: DataPoint) => ({
      ...point,
      time:
        resolveCandleAnchorTime(
          ctx.data,
          ctx.intervalSec,
          point,
          d.createdTf,
          ctx.anchorCache,
          ctx.liveAnchorCache,
        ) + dt,
    });
    const pathPoints = d.pathPoints?.map(offset);
    const first = pathPoints?.[0];
    const last = pathPoints?.[pathPoints.length - 1];

    return {
      ...d,
      id: createUuid(),
      createdTf: this.timeframe,
      time:
        d.time != null
          ? (first?.time ??
            offset({ time: d.time, price: d.price, candleAnchor: d.candleAnchors?.time })
              .time)
          : undefined,
      time2:
        d.time2 != null
          ? (last?.time ??
            offset({
              time: d.time2,
              price: d.price2 ?? d.price,
              candleAnchor: d.candleAnchors?.time2,
            }).time)
          : undefined,
      time3:
        d.time3 != null
          ? offset({
              time: d.time3,
              price: d.price3 ?? d.price,
              candleAnchor: d.candleAnchors?.time3,
            }).time
          : undefined,
      ...(pathPoints ? { pathPoints } : {}),
    };
  }

  private nudgeSelected(dx: number, dy: number): void {
    const entries = this.resolveAll();
    const updates: DrawingLine[] = [];
    for (const id of this.selectedIds) {
      const origin = this.drawings.find((d) => d.id === id);
      const entry = entries.find((en) => en.d.id === id);
      if (!origin || !entry || origin.locked) {
        continue;
      }
      const u = this.shiftDrawing(entry.d, entry, dx, dy);
      if (u) {
        updates.push(u);
      }
    }
    if (updates.length === 0) {
      return;
    }
    const byId = new Map(updates.map((u) => [u.id, u]));
    this.drawings = this.drawings.map((d) => byId.get(d.id) ?? d);
    this.primitive.setDrawings(this.drawings);
    for (const u of updates) {
      this.cb.onUpdate({ ...u });
    }
  }

  private handleEscape(): void {
    this.clearMeasure();
    if (this.tool !== 'none') {
      this.tool = 'none';
      this.cancelPlacement();
      this.applyCursor(null);
      this.cb.onToolFinished();

      return;
    }
    this.select([]);
  }

  // ── Placement ──────────────────────────────────────────────────────

  private placementStart(pos: Pt, e: TakeoverEvt): void {
    const pt = this.pointFor(
      pos,
      e.shiftKey && this.tool !== 'measure',
      this.placementAnchorPx(),
    );
    if (!pt) {
      return;
    }
    // Take the event over so the chart doesn't pan while drawing.
    e.preventDefault();
    e.stopPropagation();
    if (
      this.tool === 'horizontal' ||
      this.tool === 'vertical' ||
      this.tool === 'text' ||
      this.tool === 'note' ||
      this.tool === 'price-note' ||
      extraPointCount(this.tool) === 1
    ) {
      this.commitDrawing(this.makeNew(this.tool, pt, pt));

      return;
    }
    if (isFreehandTool(this.tool)) {
      const point = this.freehandPoint(pos) ?? pt;
      this.placing = { p1: point, path: [point], startX: pos.x, startY: pos.y };
      this.primitive.setPreview(this.makePath([point, point]));

      return;
    }
    if (isPathTool(this.tool)) {
      const closing =
        this.tool === 'polyline' &&
        (this.placing?.path?.length ?? 0) >= 3 &&
        this.placing?.originX != null &&
        dist(pos, { x: this.placing.originX, y: this.placing.originY ?? 0 }) <=
          SNAP_ANCHOR_PX;
      if (closing) {
        this.finishOpenPath();

        return;
      }
      const path = this.placing
        ? [...(this.placing.path ?? [this.placing.p1]), pt]
        : [pt];
      this.placing = {
        p1: path[0]!,
        path,
        startX: pos.x,
        startY: pos.y,
        originX: this.placing?.originX ?? pos.x,
        originY: this.placing?.originY ?? pos.y,
      };
      const count = pathPointCount(this.tool);
      if (count && path.length === count) {
        this.commitDrawing(this.makePath(path));

        return;
      }
      this.primitive.setPreview(this.makePath(path));

      return;
    }
    if (this.placing) {
      if (this.isThreePointTool()) {
        this.placeExtensionPoint(pt, pos);

        return;
      }
      this.commitPlacement(this.placing.p1, pt);

      return;
    }
    this.placing = { p1: pt, startX: pos.x, startY: pos.y };
    this.primitive.setPreview(this.makeNew(this.tool, pt, pt));
  }

  // Branches the measure tool (a throwaway readout) away from the persist path.
  private commitPlacement(p1: DataPoint, p2: DataPoint): void {
    if (this.tool === 'measure') {
      this.placing = null;
      this.temporaryMeasure = false;
      this.measureResult = this.makeNew(this.tool, p1, p2);
      this.primitive.setPreview(this.measureResult);
      this.tool = 'none';
      this.applyCursor(null);
      this.cb.onToolFinished();

      return;
    }
    this.commitDrawing(this.makeNew(this.tool, p1, p2));
  }

  private clearMeasure(): void {
    if (this.measureResult) {
      this.measureResult = null;
      this.primitive.setPreview(null);
    }
  }

  private placingMove(pos: Pt, shiftKey: boolean): void {
    const pt = this.pointFor(
      pos,
      shiftKey && this.tool !== 'measure',
      this.placementAnchorPx(),
    );
    if (!pt || !this.placing) {
      return;
    }
    if (isFreehandTool(this.tool)) {
      const placing = this.placing;
      if (
        dist(pos, { x: placing.startX, y: placing.startY }) < FREEHAND_STEP_PX ||
        (placing.path?.length ?? 0) >= FREEHAND_MAX_POINTS
      ) {
        return;
      }
      const point = this.freehandPoint(pos) ?? pt;
      placing.path = [...(placing.path ?? [placing.p1]), point];
      placing.startX = pos.x;
      placing.startY = pos.y;
      this.primitive.setPreview(this.makePath(placing.path));

      return;
    }
    if (isPathTool(this.tool)) {
      this.primitive.setPreview(
        this.makePath([...(this.placing.path ?? [this.placing.p1]), pt]),
      );

      return;
    }
    this.primitive.setPreview(
      this.placing.p2
        ? this.makeNew(this.tool, this.placing.p1, this.placing.p2, pt)
        : this.makeNew(this.tool, this.placing.p1, pt),
    );
  }

  private makePath(points: DataPoint[]): DrawingLine {
    const first = points[0]!;
    const last = points[points.length - 1] ?? first;
    const pattern = elliottPatternForTool(this.tool);
    const fixedPattern = !!pathPointCount(this.tool);
    const kind =
      this.tool === 'polyline' || isFreehandTool(this.tool) ? this.tool : undefined;
    const base: DrawingLine = {
      id: 'path-preview',
      type: 'path',
      color: '#2196F3',
      lineStyle: 'solid',
      width: 2,
      createdTf: this.timeframe,
      price: first.price,
      time: first.time,
      price2: last.price,
      time2: last.time,
      pathPoints: points,
      arrowEnd: !fixedPattern,
      visibleTimeframes: null,
      visibility: 'all',
      ...(pattern ? { elliottPattern: pattern } : {}),
      ...(isChartPathPattern(this.tool) ? { pathPattern: this.tool } : {}),
      ...(kind ? { pathKind: kind, arrowEnd: false, ...PATH_KIND_STYLE[kind] } : {}),
    };
    const defaults = kind
      ? this.styleDefaults[kind]
      : (this.styleDefaults[this.tool] ?? this.styleDefaults.path);
    if (!defaults) {
      return base;
    }

    return {
      ...base,
      ...definedOnly(defaults),
      id: base.id,
      type: base.type,
      price: base.price,
      time: base.time,
      price2: base.price2,
      time2: base.time2,
      pathPoints: base.pathPoints,
      elliottPattern: base.elliottPattern,
      pathPattern: base.pathPattern,
      pathKind: base.pathKind,
      visibleTimeframes: null,
      visibility: 'all',
      createdTf: this.timeframe,
      ...(fixedPattern || kind ? { arrowEnd: false } : {}),
    };
  }

  /** Fractional-time point so freehand strokes stay smooth between bars. */
  private freehandPoint(pos: Pt): DataPoint | null {
    const time = projectedTime(this.ctx(), pos.x);
    const price = this.series.coordinateToPrice(pos.y);

    return time == null || price == null ? null : { time, price };
  }

  private finishFreehand(): void {
    const points = this.placing?.path ?? [];
    if (points.length >= 2) {
      this.commitDrawing(this.makePath(points));

      return;
    }
    this.cancelPlacement();
    this.primitive.setPreview(null);
  }

  /** Double-click, Enter or a click on a polyline's first point ends the path. */
  private finishOpenPath(): void {
    const points = (this.placing?.path ?? []).filter(
      (point, index, all) =>
        index === 0 ||
        point.time !== all[index - 1]!.time ||
        point.price !== all[index - 1]!.price,
    );
    if (points.length >= (this.tool === 'polyline' ? 3 : 2)) {
      this.commitDrawing(this.makePath(points));

      return;
    }
    this.cancelPlacement();
    this.primitive.setPreview(null);
  }

  private isThreePointTool(): boolean {
    return this.tool === 'fibextension' || extraPointCount(this.tool) === 3;
  }

  private placeExtensionPoint(pt: DataPoint, pos: Pt): void {
    const placing = this.placing;
    if (!placing) {
      return;
    }
    if (placing.p2) {
      this.commitDrawing(this.makeNew(this.tool, placing.p1, placing.p2, pt));

      return;
    }
    this.placing = { ...placing, p2: pt, startX: pos.x, startY: pos.y };
    this.primitive.setPreview(this.makeNew(this.tool, placing.p1, pt, pt));
  }

  private maybeCommitPlacement(pos: Pt | null, shiftKey: boolean): void {
    const placing = this.placing!;
    if (
      !pos ||
      dist(pos, { x: placing.startX, y: placing.startY }) < DRAG_COMMIT_THRESHOLD_PX
    ) {
      return;
    }
    const pt = this.pointFor(
      pos,
      shiftKey && this.tool !== 'measure',
      this.placementAnchorPx(),
    );
    if (pt) {
      if (this.isThreePointTool()) {
        this.placeExtensionPoint(pt, pos);
      } else {
        this.commitPlacement(placing.p1, pt);
      }
    }
  }

  private commitDrawing(d: DrawingLine): void {
    if (d.id === 'path-preview') {
      d = { ...d, id: createUuid() };
    }
    d = { ...d, ...drawingVisibilityPatch(d, undefined) };
    this.placing = null;
    this.primitive.setPreview(null);
    this.drawings = [...this.drawings, d];
    this.primitive.setDrawings(this.drawings);
    this.cb.onAdd({ ...d });
    const typing = d.type === 'text' && !!this.cb.onRequestTextEdit;
    if (this.stayInMode && this.tool !== 'none' && !typing) {
      return;
    } // keep tool armed
    this.select([d.id]);
    this.tool = 'none';
    this.applyCursor(null);
    this.cb.onToolFinished();
    if (typing) {
      this.cb.onRequestTextEdit!(d.id);
    }
  }

  // ── Inline text editing ────────────────────────────────────────────

  /** Hide (or show again) the drawing being edited in place. */
  setEditingText(id: string | null): void {
    this.primitive.setEditing(id);
  }

  /** Screen box (container CSS px) of a text drawing, for the inline editor. */
  textEditorFrame(
    id: string,
  ): (TextLayout & { anchorX: number; anchorY: number }) | null {
    const drawing = this.drawings.find((d) => d.id === id);
    if (!drawing || drawing.type !== 'text') {
      return null;
    }
    const entry = resolveEntry(drawing, this.ctx(), 'selected');
    if (entry.x1 === null || entry.y1 === null) {
      return null;
    }

    return {
      ...layoutDrawingText(drawing, entry.x1, entry.y1),
      anchorX: entry.x1,
      anchorY: entry.y1,
    };
  }

  private cancelPlacement(): void {
    this.placing = null;
    this.temporaryMeasure = false;
    this.primitive.setPreview(null);
  }

  // ── Selection & dragging ───────────────────────────────────────────

  private selectionStart(pos: Pt, e: TakeoverEvt, isTouch: boolean): Hit | null {
    const entries = this.resolveAll();
    const hit = hitTest(entries, pos, isTouch ? TOUCH_HIT_SCALE : 1);
    if (!hit) {
      if (!e.shiftKey) {
        this.select([]);
      }

      return null;
    }
    e.preventDefault();
    e.stopPropagation();
    if (e.shiftKey) {
      this.toggleSelection(hit.id);

      return hit;
    }
    if (!this.selectedIds.includes(hit.id)) {
      this.select([hit.id]);
    }
    this.beginDrag(hit, pos, entries, isTouch);

    return hit;
  }

  private toggleSelection(id: string): void {
    const next = this.selectedIds.includes(id)
      ? this.selectedIds.filter((x) => x !== id)
      : [...this.selectedIds, id];
    this.select(next);
  }

  private beginDrag(hit: Hit, pos: Pt, entries: ResolvedEntry[], isTouch: boolean): void {
    const origin = this.drawings.find((d) => d.id === hit.id);
    const originEntry = entries.find((en) => en.d.id === hit.id);
    // Locked drawings are selectable (so they can be unlocked) but never drag.
    if (!origin || !originEntry || origin.locked) {
      return;
    }
    const group = hit.region.kind === 'body' ? this.groupFor(hit.id, entries) : [];
    this.drag = {
      hit,
      startX: pos.x,
      startY: pos.y,
      origin: { ...originEntry.d },
      originEntry,
      group,
      moved: false,
      isTouch,
    };
    this.applyCursor('grabbing');
  }

  /** Other selected, unlocked drawings that ride along on a body drag. */
  private groupFor(primaryId: string, entries: ResolvedEntry[]): GroupMember[] {
    if (this.selectedIds.length < 2 || !this.selectedIds.includes(primaryId)) {
      return [];
    }
    const out: GroupMember[] = [];
    for (const id of this.selectedIds) {
      if (id === primaryId) {
        continue;
      }
      const origin = this.drawings.find((d) => d.id === id);
      const entry = entries.find((en) => en.d.id === id);
      if (origin && entry && !origin.locked) {
        out.push({ origin: { ...entry.d }, entry });
      }
    }

    return out;
  }

  private dragMove(pos: Pt, shiftKey: boolean): void {
    const drag = this.drag!;
    const updates = this.computeDragUpdates(drag, pos, shiftKey);
    if (updates.length === 0) {
      return;
    }
    drag.moved = true;
    const byId = new Map(updates.map((u) => [u.id, u]));
    this.drawings = this.drawings.map((d) => byId.get(d.id) ?? d);
    this.primitive.setDrawings(this.drawings);
  }

  private computeDragUpdates(drag: DragState, pos: Pt, shiftKey: boolean): DrawingLine[] {
    if (drag.hit.region.kind !== 'body') {
      const u = this.dragPoint(drag, pos, shiftKey);

      return u ? [u] : [];
    }
    const dx = pos.x - drag.startX;
    const dy = pos.y - drag.startY;
    const updates: DrawingLine[] = [];
    const primary = this.shiftDrawing(drag.origin, drag.originEntry, dx, dy);
    if (!primary) {
      return [];
    }
    updates.push(primary);
    for (const g of drag.group) {
      const u = this.shiftDrawing(g.origin, g.entry, dx, dy);
      if (u) {
        updates.push(u);
      }
    }

    return updates;
  }

  private dragPoint(drag: DragState, pos: Pt, shiftKey: boolean): DrawingLine | null {
    if (drag.hit.region.kind !== 'point') {
      return null;
    }
    const pt = this.pointFor(pos, shiftKey, this.dragAnchorPx(drag));
    if (!pt) {
      return null;
    }
    const updated: DrawingLine = { ...drag.origin };
    const region = drag.hit.region;
    if (region.kind !== 'point') {
      return null;
    }
    const { timeKey, priceKey } = region;
    if (
      (updated.type === 'note' || updated.type === 'price-note') &&
      region.noteConnector
    ) {
      const anchorX = drag.originEntry.x1 ?? pos.x;
      const anchorY = drag.originEntry.y1 ?? pos.y;

      return {
        ...updated,
        noteSettings: {
          ...updated.noteSettings,
          offsetX: pos.x - anchorX,
          offsetY: pos.y - anchorY,
          connectorX: pos.x - anchorX,
          connectorY: pos.y - anchorY,
        },
      };
    }
    if (updated.type === 'path' && region.pathIndex != null && updated.pathPoints) {
      const points = updated.pathPoints.map((point, index) =>
        index === region.pathIndex ? pt : point,
      );
      const first = points[0]!;
      const last = points[points.length - 1]!;

      return {
        ...updated,
        pathPoints: points,
        time: first.time,
        price: first.price,
        time2: last.time,
        price2: last.price,
      };
    }
    if (timeKey) {
      updated[timeKey] = pt.time;
    }
    if (priceKey) {
      updated[priceKey] = pt.price;
    }
    if (timeKey) {
      updated.candleAnchors = { ...updated.candleAnchors, [timeKey]: pt.candleAnchor };
    }
    const extension = timeKey ? this.resizeExtendedHandle(drag, pos, timeKey, pt) : {};
    Object.assign(updated, extension);
    if (updated.type !== 'position') {
      return updated;
    }
    if (priceKey === 'price') {
      return movePositionEntry(drag.origin, pt.price);
    }

    return updatePosition(
      { ...drag.origin, ...extension },
      {
        ...(timeKey ? { [timeKey]: updated[timeKey] } : {}),
        ...(priceKey ? { [priceKey]: pt.price } : {}),
      },
    );
  }

  private resizeExtendedHandle(
    drag: DragState,
    pos: Pt,
    key: TimeKey,
    point: DataPoint,
  ): Partial<DrawingLine> {
    const d = drag.origin;
    const e = drag.originEntry;
    const projection = drawingProjection(d);
    const fib =
      d.type === 'fibonacci' || d.type === 'fibextension' ? getFibSettings(d) : null;
    const left = d.type !== 'position' && (fib?.extendLeft ?? d.extendLeft);
    const right = d.type !== 'position' && (fib?.extendRight ?? d.extendRight);
    if (!projection.enabled && !left && !right) {
      return {};
    }
    const pair: [TimeKey, number | null | undefined][] =
      d.type === 'fibextension' && e.x3 != null
        ? [
            ['time2', e.x2],
            ['time3', e.x3],
          ]
        : [
            ['time', e.x1],
            ['time2', e.x2],
          ];
    if (pair.some((point) => point[1] == null)) {
      return {};
    }
    if (pair[0]![1]! > pair[1]![1]!) {
      pair.reverse();
    }
    const side = key === pair[1]![0] ? 'right' : key === pair[0]![0] ? 'left' : null;
    if (!side) {
      return {};
    }
    if (Math.abs(pos.x - drag.startX) < 1) {
      return { [key]: d[key] };
    }
    if (projection.enabled && side === 'right') {
      const ctx = this.ctx();
      const logical = xToLogical(ctx, timeToX(ctx, point.time) ?? pos.x);
      if (logical == null) {
        return {};
      }
      const bars = Math.round(logical - (ctx.data.length - 1));
      if (bars >= 0) {
        return drawingProjectionPatch(d, true, bars);
      }
      const off = { ...d, ...drawingProjectionPatch(d, false) };

      return fib
        ? { fibSettings: { ...getFibSettings(off), extendRight: false } }
        : { extendFromCurrent: false, extendRight: false };
    }
    // Resizing a ray's endpoint makes that side finite. A vertical drag keeps
    // the extension and rotates it around the opposite displayed endpoint.
    if ((side === 'right' && right) || (side === 'left' && left)) {
      return fib
        ? {
            fibSettings: {
              ...fib,
              [side === 'right' ? 'extendRight' : 'extendLeft']: false,
            },
          }
        : { [side === 'right' ? 'extendRight' : 'extendLeft']: false };
    }

    return {};
  }

  /** Move a whole drawing by a pixel delta (body / group drag). */
  private shiftDrawing(
    origin: DrawingLine,
    entry: ResolvedEntry,
    dx: number,
    dy: number,
  ): DrawingLine | null {
    if (origin.type === 'horizontal') {
      if (entry.y1 === null) {
        return null;
      }
      const price = this.series.coordinateToPrice(entry.y1 + dy);

      return price === null ? null : { ...origin, price };
    }
    if (origin.type === 'vertical') {
      const p = this.shiftPoint(entry.x1, entry.y1, dx, 0);

      return p ? { ...origin, time: p.time } : null;
    }
    if (origin.type === 'position') {
      return this.shiftPosition(origin, entry, dx, dy);
    }
    if (isExtraType(origin.type)) {
      return this.shiftAnchors(origin, entry, dx, dy);
    }
    if (origin.type === 'channel') {
      return this.shiftChannel(origin, entry, dx, dy);
    }
    if (origin.type === 'path' && entry.path?.length) {
      const moved = entry.path.map((point) => this.shiftPoint(point.x, point.y, dx, dy));
      if (moved.some((point) => !point)) {
        return null;
      }
      const points = moved as DataPoint[];
      const first = points[0]!;
      const last = points[points.length - 1]!;

      return {
        ...origin,
        pathPoints: points,
        time: first.time,
        price: first.price,
        time2: last.time,
        price2: last.price,
      };
    }
    if (origin.type === 'note' || origin.type === 'price-note') {
      return {
        ...origin,
        noteSettings: {
          ...origin.noteSettings,
          offsetX: (origin.noteSettings?.offsetX ?? 28) + dx,
          offsetY: (origin.noteSettings?.offsetY ?? -28) + dy,
          connectorX: (origin.noteSettings?.connectorX ?? 28) + dx,
          connectorY: (origin.noteSettings?.connectorY ?? -28) + dy,
        },
      };
    }
    const p1 = this.shiftPoint(entry.x1, entry.y1, dx, dy);
    const p2 = this.shiftPoint(entry.x2, entry.y2, dx, dy);
    if (!p1 || !p2) {
      return null;
    }
    if (origin.type === 'fibextension' && origin.price3 != null) {
      const p3 = this.shiftPoint(entry.x3 ?? null, entry.y3 ?? null, dx, dy);
      if (!p3) {
        return null;
      }

      return {
        ...origin,
        time: p1.time,
        price: p1.price,
        time2: p2.time,
        price2: p2.price,
        time3: p3.time,
        price3: p3.price,
      };
    }

    return {
      ...origin,
      time: p1.time,
      price: p1.price,
      time2: p2.time,
      price2: p2.price,
    };
  }

  // Geometry tools: move every stored anchor by the same pixel offset. A price3
  // without its own time (flat/disjoint channels) moves vertically only.
  private shiftAnchors(
    origin: DrawingLine,
    entry: ResolvedEntry,
    dx: number,
    dy: number,
  ): DrawingLine | null {
    const next: DrawingLine = { ...origin };
    const p1 = this.shiftPoint(entry.x1, entry.y1, dx, dy);
    if (!p1) {
      return null;
    }
    next.time = p1.time;
    next.price = p1.price;
    if (origin.time2 != null && origin.price2 != null) {
      const p2 = this.shiftPoint(entry.x2, entry.y2, dx, dy);
      if (!p2) {
        return null;
      }
      next.time2 = p2.time;
      next.price2 = p2.price;
    }
    if (origin.price3 != null) {
      const p3 = this.shiftPoint(entry.x3 ?? entry.x1, entry.y3 ?? null, dx, dy);
      if (!p3) {
        return null;
      }
      next.price3 = p3.price;
      if (origin.time3 != null) {
        next.time3 = p3.time;
      }
    }
    next.candleAnchors = undefined;

    return next;
  }

  // Body-drag a parallel channel: move all three anchors together.
  private shiftChannel(
    origin: DrawingLine,
    entry: ResolvedEntry,
    dx: number,
    dy: number,
  ): DrawingLine | null {
    const p1 = this.shiftPoint(entry.x1, entry.y1, dx, dy);
    const p2 = this.shiftPoint(entry.x2, entry.y2, dx, dy);
    const p3 = this.shiftPoint(entry.x1, entry.y3 ?? entry.y1, dx, dy);
    if (!p1 || !p2 || !p3) {
      return null;
    }

    return {
      ...origin,
      time: p1.time,
      price: p1.price,
      time2: p2.time,
      price2: p2.price,
      time3: p3.time,
      price3: p3.price,
    };
  }

  // Body-drag a position: shift the box in time and every price row together.
  private shiftPosition(
    origin: DrawingLine,
    entry: ResolvedEntry,
    dx: number,
    dy: number,
  ): DrawingLine | null {
    const p = this.shiftPoint(entry.x1, entry.y1, dx, dy);
    if (!p) {
      return null;
    }
    const dPrice = p.price - origin.price;
    const dTime = p.time - (origin.time ?? p.time);

    return {
      ...origin,
      time: (origin.time ?? 0) + dTime,
      time2: (origin.time2 ?? 0) + dTime,
      price: p.price,
      stopPrice: origin.stopPrice != null ? origin.stopPrice + dPrice : undefined,
      targetPrice: origin.targetPrice != null ? origin.targetPrice + dPrice : undefined,
    };
  }

  private shiftPoint(
    x: number | null,
    y: number | null,
    dx: number,
    dy: number,
  ): DataPoint | null {
    if (x === null || y === null) {
      return null;
    }

    return this.toPoint({ x: x + dx, y: y + dy });
  }

  private endDrag(): void {
    const drag = this.drag!;
    this.drag = null;
    this.applyCursor(null);
    if (!drag.moved) {
      return;
    }
    const ids = [drag.hit.id, ...drag.group.map((g) => g.origin.id)];
    for (const id of ids) {
      const d = this.drawings.find((x) => x.id === id);
      if (d) {
        this.cb.onUpdate({ ...d });
      }
    }
  }

  // ── Snapping (Shift = 45° angle, magnet = OHLC price) ──────────────

  /**
   * Resolve a cursor position to a data point, applying Shift angle-snap
   * (trendlines, when an opposite anchor exists) or magnet OHLC snapping.
   */
  private pointFor(pos: Pt, shiftKey: boolean, angleAnchor: Pt | null): DataPoint | null {
    const snapped = this.snapToNearbyAnchor(pos);
    if (snapped) {
      return snapped;
    }
    if (shiftKey && angleAnchor) {
      return this.toPoint(snapAngle(angleAnchor, pos));
    }
    const pt = this.toPoint(pos);
    if (!pt) {
      return pt;
    }

    return this.magnetSnap(pt, pos.y);
  }

  // Snap an anchor to a nearby *other* drawing's anchor (object snapping). The
  // currently-selected drawings are skipped so dragging never snaps to itself.
  private snapToNearbyAnchor(pos: Pt): DataPoint | null {
    for (const e of this.resolveAll()) {
      if (this.selectedIds.includes(e.d.id)) {
        continue;
      }
      for (const c of this.anchorPoints(e)) {
        if (dist(pos, { x: c.x, y: c.y }) <= SNAP_ANCHOR_PX) {
          return {
            time: c.time,
            price: c.price,
            ...(c.candleAnchor ? { candleAnchor: c.candleAnchor } : {}),
          };
        }
      }
    }

    return null;
  }

  private anchorPoints(e: ResolvedEntry): Array<{ x: number; y: number } & DataPoint> {
    const d = e.d;
    const out: Array<{ x: number; y: number } & DataPoint> = [];
    if (e.path && d.pathPoints) {
      if (isFreehandPath(d)) {
        return [];
      }

      return e.path.map((point, index) => ({ ...point, ...d.pathPoints![index]! }));
    }
    if (e.x1 != null && e.y1 != null && d.time != null) {
      out.push({
        x: e.x1,
        y: e.y1,
        time: d.time,
        price: d.price,
        candleAnchor: d.candleAnchors?.time,
      });
    }
    if (e.x2 != null && e.y2 != null && d.time2 != null && d.price2 != null) {
      out.push({
        x: e.x2,
        y: e.y2,
        time: d.time2,
        price: d.price2,
        candleAnchor: d.candleAnchors?.time2,
      });
    }
    if (e.x3 != null && e.y3 != null && d.time3 != null && d.price3 != null) {
      out.push({
        x: e.x3,
        y: e.y3,
        time: d.time3,
        price: d.price3,
        candleAnchor: d.candleAnchors?.time3,
      });
    }

    return out;
  }

  /** Pixel position of the first anchor while placing a trendline. */
  private placementAnchorPx(): Pt | null {
    if (!this.placing || this.tool !== 'trendline') {
      return null;
    }
    const x = timeToX(this.ctx(), this.placing.p1.time);
    const y = this.series.priceToCoordinate(this.placing.p1.price);

    return x !== null && y !== null ? { x, y } : null;
  }

  /** Pixel position of the anchor opposite the one being dragged. */
  private dragAnchorPx(drag: DragState): Pt | null {
    if (drag.origin.type !== 'trendline' || drag.hit.region.kind !== 'point') {
      return null;
    }
    const en = drag.originEntry;
    const movingP1 = drag.hit.region.timeKey === 'time';
    const x = movingP1 ? en.x2 : en.x1;
    const y = movingP1 ? en.y2 : en.y1;

    return x !== null && y !== null ? { x, y } : null;
  }

  private magnetSnap(pt: DataPoint, cursorY: number): DataPoint {
    const data = this.ctx().data;
    const index = candleLowerBound(data, pt.time);
    const candle =
      data[index] && Number(data[index]!.time) === pt.time ? asOhlc(data[index]!) : null;
    if (!candle) {
      return pt;
    }
    let field: CandleAnchorField | undefined;
    // Strong magnet always snaps to the nearest OHLC; weak only when close.
    let bestDist =
      this.magnetMode === 'strong'
        ? Number.POSITIVE_INFINITY
        : this.magnetMode === 'none'
          ? 2
          : MAGNET_THRESHOLD_PX;
    for (const key of CANDLE_FIELDS) {
      const price = candle[key];
      const y = this.series.priceToCoordinate(price);
      if (y === null) {
        continue;
      }
      const d = Math.abs(y - cursorY);
      if (d < bestDist) {
        bestDist = d;
        field = key;
      }
    }
    if (!field) {
      return pt;
    }
    const price = this.magnetMode === 'none' ? pt.price : candle[field];

    return {
      time: pt.time,
      price,
      candleAnchor: {
        time: pt.time,
        endTime: candleWindowEnd(data, index, this.intervalSec),
        field,
        value: candle[field],
        price,
      },
    };
  }

  // ── State helpers ──────────────────────────────────────────────────

  private removeSelected(): void {
    const ids = this.selectedIds;
    this.select([]);
    this.drawings = this.drawings.filter((d) => !ids.includes(d.id));
    this.primitive.setDrawings(this.drawings);
    for (const id of ids) {
      this.cb.onRemove(id);
    }
  }

  private select(ids: string[]): void {
    const same =
      ids.length === this.selectedIds.length &&
      ids.every((id, i) => id === this.selectedIds[i]);
    if (same) {
      return;
    }
    this.selectedIds = ids;
    this.primitive.setSelected(ids);
    this.cb.onSelectionChange?.([...ids]);
  }

  private hoverHit(hit: Hit | null): void {
    const id = hit?.id ?? null;
    if (id !== this.hoveredId) {
      this.hoveredId = id;
      this.primitive.setHovered(id);
    }
    this.applyCursor(hit ? 'pointer' : null);
  }

  private applyCursor(interactionCursor: 'pointer' | 'grabbing' | null): void {
    if (this.readOnly) {
      this.container.style.cursor = this.chartCursor;

      return;
    }
    if (interactionCursor) {
      this.container.style.cursor = interactionCursor;

      return;
    }
    this.container.style.cursor = this.chartCursor;
  }
}
