import type {
  DrawingLine,
  DrawingPoint,
  DrawingTool,
} from '../../../pages/trading/constants.ts';
import type { ExtraGeometry } from './extraTools.ts';
import type { FibLevel, FibSettings } from './fibonacci.ts';
import type { PositionProgress } from './position.ts';

/** A point in chart data space (unix-seconds time + price). */
export type DataPoint = DrawingPoint;

export type EntryState = 'normal' | 'hovered' | 'selected' | 'preview';

/** A fibonacci retracement level resolved to pixel space. */
export interface ResolvedFibLevel {
  level: number;
  price: number;
  y: number | null;
  color: string;
  label: string;
  style: FibLevel;
}

/** A drawing with its effective edit anchors resolved to pane coordinates. */
export interface ResolvedEntry {
  /** Projected coordinate snapshot; resolving never mutates the stored drawing. */
  d: DrawingLine;
  x1: number | null;
  y1: number | null;
  x2: number | null;
  y2: number | null;
  /**
   * The segment actually drawn/hit for trendlines — differs from the anchors
   * when extendLeft/extendRight stretch the line to the pane edges.
   */
  seg?: { x1: number; y1: number; x2: number; y2: number };
  path?: Array<{ x: number; y: number }>;
  fibLevels?: ResolvedFibLevel[];
  fibSettings?: FibSettings;
  fibRange?: { x1: number; x2: number };
  fibPaneWidth?: number;
  /** Trendline Δprice/%/bars readout, present while selected or previewing. */
  stats?: string[];
  /** Position tool: stop / target price rows resolved to pixel y. */
  yStop?: number | null;
  yTarget?: number | null;
  positionLineRange?: { x1: number; x2: number };
  projectedRange?: { x1: number; x2: number };
  /** Parallel channel border and middle segments (extended when configured). */
  channel?: {
    main: { x1: number; y1: number; x2: number; y2: number };
    offset: { x1: number; y1: number; x2: number; y2: number };
    middle: { x1: number; y1: number; x2: number; y2: number };
  };
  /** Third anchor (parallel channel offset line). */
  x3?: number | null;
  y3?: number | null;
  /** Geometry-defined tools: strokes, fills, texts and handles in pane pixels. */
  extra?: ExtraGeometry;
  state: EntryState;
}

/** Account context the position tool needs for $-risk / size readouts. */
export interface DrawCtxInfo {
  accountEquity: number;
  priceOffset?: number;
  accentColor?: string;
  priceFormat: (price: number) => string;
  priceToY?: (price: number) => number | null;
  timeToX?: (time: number) => number | null;
  positionCandles?: PositionCandle[];
  /** Indicators can supply their own exit rules while reusing Position appearance. */
  positionProgress?: (drawing: DrawingLine) => PositionProgress | undefined;
}

export interface PositionCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export type TimeKey = 'time' | 'time2' | 'time3';
export type PriceKey = 'price' | 'price2' | 'price3' | 'stopPrice' | 'targetPrice';

/**
 * Where a hit landed on a drawing: a draggable anchor point (which may move
 * only one axis, e.g. a horizontal line's price) or the drawing body.
 */
export type HitRegion =
  | {
      kind: 'point';
      timeKey: TimeKey | null;
      priceKey: PriceKey | null;
      pathIndex?: number;
      noteConnector?: boolean;
    }
  | { kind: 'body' };

export interface Hit {
  id: string;
  region: HitRegion;
}

export interface DrawingCallbacks {
  onAdd: (d: DrawingLine) => void;
  onUpdate: (d: DrawingLine) => void;
  onRemove: (id: string) => void;
  /** Fired when a tool finishes (drawing committed or cancelled via Escape). */
  onToolFinished: () => void;
  /** Selection changed (click select, multi-select, deselect, delete). */
  onSelectionChange?: (ids: string[]) => void;
  /** Double-click on a drawing — open its settings dialog. */
  onRequestSettings?: (id: string) => void;
  /** A text drawing was placed or double-clicked — edit its text in place. */
  onRequestTextEdit?: (id: string) => void;
  /** Right-click on a drawing — open a context menu at the given client coords. */
  onContextMenu?: (id: string, clientX: number, clientY: number) => void;
  /** Alt+T/H/F/R shortcut pressed — arm the given tool. */
  onSelectTool?: (tool: DrawingTool) => void;
  onUndo?: () => void;
  onRedo?: () => void;
}
