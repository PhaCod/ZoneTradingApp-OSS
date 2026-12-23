import type {
  DrawingLine,
  DrawingLineStyle,
  ExtraDrawingType,
} from '../../../../pages/trading/constants.ts';
import type { Pt } from '../geometry.ts';
import type { PriceKey, TimeKey } from '../types.ts';

/**
 * Shared contract and helpers for geometry-defined drawing tools. Every tool is
 * a pure function from its resolved anchors (pane pixels), the stored drawing
 * and a GeoCtx to strokes, fills, texts and edit handles, so rendering and
 * hit-testing always agree. Group modules (volume, fib, gann-pitchfork,
 * lines-ranges, shapes-annotations) import only from this file.
 */

export interface GeoStroke {
  pts: Pt[];
  closed?: boolean;
  color?: string;
  width?: number;
  style?: DrawingLineStyle;
  alpha?: number;
  arrowEnd?: boolean;
  arrowStart?: boolean;
}

export interface GeoFill {
  pts: Pt[];
  color?: string;
  alpha?: number;
}

export interface GeoText {
  x: number;
  y: number;
  text: string;
  color?: string;
  align?: 'left' | 'center' | 'right';
  baseline?: 'top' | 'middle' | 'bottom';
  size?: number;
  bold?: boolean;
  italic?: boolean;
  /** Draws a rounded label box behind the text. */
  box?: string;
  /** Box outline colour (comment / callout bubbles). */
  border?: string;
  /** Box outline width in px (default 1). */
  borderWidth?: number;
}

export interface GeoHandle extends Pt {
  timeKey: TimeKey | null;
  priceKey: PriceKey | null;
}

export interface ExtraGeometry {
  strokes: GeoStroke[];
  fills: GeoFill[];
  texts: GeoText[];
  handles: GeoHandle[];
}

export interface GeoCandle {
  x: number;
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

/**
 * Chart context handed to every geometry function. Data-driven tools read bars
 * through `closes`/`candles` (the pane's loaded series, with volumes from its
 * volume histogram); nothing else is fetched.
 */
export interface GeoCtx {
  width: number;
  height: number;
  /** Signed price distance formatted with the chart's precision. */
  distance: (value: number) => string;
  price: (value: number) => string;
  /** Number of bars between two times (may be fractional/negative). */
  bars: (from: number, to: number) => number | null;
  priceToY: (price: number) => number | null;
  /** Bar x positions and closes between two times, inclusive. */
  closes: (from: number, to: number) => Array<{ x: number; value: number }>;
  /** OHLCV bars between two times, inclusive (to may be Infinity). */
  candles: (from: number, to: number) => GeoCandle[];
  priceOffset: number;
  /** Price scale minimum move (tick size) when the series declares one. */
  minMove?: number;
  /** Chart bar interval in seconds, when known. */
  intervalSec?: number;
  /** The drawing is selected, hovered or being placed (e.g. "always show stats" off). */
  active?: boolean;
  /**
   * Cached lower-timeframe OHLCV for [from, to) in unix seconds, keyed per
   * drawing `owner`. Never fetches synchronously; a missing provider means
   * only the chart series is available.
   */
  intrabar?: (seconds: number, from: number, to: number, owner: string) => IntrabarData;
}

/** One lower-timeframe bar (unix-second open time). */
export interface IntrabarBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Lower-timeframe bars; `coveredTo` is the exclusive end of complete data. */
export interface IntrabarData {
  status: 'loading' | 'ready' | 'error';
  bars: readonly IntrabarBar[];
  coveredTo: number;
}

/** Provider behind GeoCtx.intrabar; listeners repaint when data arrives. */
export interface IntrabarSource {
  get: (seconds: number, from: number, to: number, owner: string) => IntrabarData;
  subscribe: (listener: () => void) => () => void;
}

export interface Anchors {
  a: Pt | null;
  b: Pt | null;
  c: Pt | null;
}

export interface ExtraToolSpec {
  points: 1 | 2 | 3;
  color: string;
  /** Fill colour/opacity controls apply (defaults to the line colour). */
  fill?: number;
  /** Text content/style controls apply. */
  text?: string;
  defaults?: Partial<DrawingLine>;
  geometry: (anchors: Anchors, d: DrawingLine, g: GeoCtx) => ExtraGeometry | null;
}

/** A group's registry slice: exactly the tools listed in its type union. */
export type ExtraToolSpecs<T extends ExtraDrawingType> = Record<T, ExtraToolSpec>;

export const BLUE = '#2962ff';
export const UP = '#089981';
export const DOWN = '#f23645';

export const FIB_COLORS = [
  '#787b86',
  '#f23645',
  '#ff9800',
  '#4caf50',
  '#089981',
  '#00bcd4',
  '#2962ff',
  '#9c27b0',
  '#e91e63',
  '#787b86',
  '#f23645',
];

// ── Small vector helpers ────────────────────────────────────────────────────

export const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
export const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y });
export const scale = (a: Pt, k: number): Pt => ({ x: a.x * k, y: a.y * k });
export const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
export const len = (a: Pt) => Math.hypot(a.x, a.y);

/** Far point along a→direction, beyond any pane edge. */
export function far(a: Pt, direction: Pt, g: GeoCtx): Pt {
  const l = len(direction);
  if (l < 1e-6) {
    return a;
  }

  return add(a, scale(direction, ((g.width + g.height) * 2) / l));
}

export function circle(
  center: Pt,
  rx: number,
  ry = rx,
  from = 0,
  to = Math.PI * 2,
): Pt[] {
  const steps = Math.max(12, Math.ceil((Math.abs(to - from) / (Math.PI * 2)) * 96));

  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = from + ((to - from) * i) / steps;

    return { x: center.x + Math.cos(angle) * rx, y: center.y + Math.sin(angle) * ry };
  });
}

export function box(a: Pt, b: Pt): Pt[] {
  return [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
}

export const empty = (): ExtraGeometry => ({
  strokes: [],
  fills: [],
  texts: [],
  handles: [],
});

export const h = (
  p: Pt,
  timeKey: TimeKey | null,
  priceKey: PriceKey | null,
): GeoHandle => ({
  ...p,
  timeKey,
  priceKey,
});

export function anchorHandles({ a, b, c }: Anchors): GeoHandle[] {
  return [
    ...(a ? [h(a, 'time', 'price')] : []),
    ...(b ? [h(b, 'time2', 'price2')] : []),
    ...(c ? [h(c, 'time3', 'price3')] : []),
  ];
}

export function fillAlpha(d: DrawingLine, fallback: number) {
  return d.fillOpacity ?? fallback;
}

export function duration(seconds: number): string {
  const abs = Math.abs(seconds);
  const days = Math.floor(abs / 86_400);
  const hours = Math.floor((abs % 86_400) / 3_600);
  const minutes = Math.floor((abs % 3_600) / 60);
  if (days) {
    return `${days}d ${hours}h`;
  }
  if (hours) {
    return `${hours}h ${minutes}m`;
  }

  return `${minutes}m`;
}

export function priceStats(d: DrawingLine, g: GeoCtx): string {
  const from = d.price;
  const to = d.price2 ?? d.price;
  const delta = to - from;
  const base = from + g.priceOffset;
  const pct = base !== 0 ? (delta / base) * 100 : 0;

  return `${delta >= 0 ? '+' : '−'}${g.distance(Math.abs(delta))} (${pct.toFixed(2)}%)`;
}

export function timeStats(d: DrawingLine, g: GeoCtx): string {
  if (d.time == null || d.time2 == null) {
    return '';
  }
  const bars = g.bars(d.time, d.time2);

  return `${bars == null ? '' : `${Math.round(bars)} bars, `}${duration(d.time2 - d.time)}`;
}
