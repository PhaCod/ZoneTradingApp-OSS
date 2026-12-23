import type {
  IChartApi,
  ISeriesApi,
  ISeriesPrimitive,
  SeriesAttachedParameter,
  Time,
} from 'lightweight-charts';
import type { PineBars, PineOutputs } from '../runtime/types.ts';
import { timeAtIndex } from './coordinates.ts';
import { withinShowLast } from './output-window.ts';

/**
 * Bar markers for plotshape/plotchar/plotarrow, marker-style labels and strategy orders,
 * drawn the way TradingView does: a glyph just outside the bar (or at its price), its
 * text further out, several markers on one bar stacked outward. Bubble/text labels
 * and the other drawing objects are painted by ./primitives.ts.
 */

export type MarkerShape =
  | 'triangleup'
  | 'triangledown'
  | 'arrowup'
  | 'arrowdown'
  | 'circle'
  | 'square'
  | 'diamond'
  | 'cross'
  | 'xcross'
  | 'flag';

export interface PineMarker {
  time: number;
  /** Anchor price; for above/below placements the bar high/low. */
  price?: number;
  /** above/below = outside the anchor; center = on the anchor; top/bottom = pane edge. */
  placement: 'above' | 'below' | 'center' | 'top' | 'bottom';
  shape?: MarkerShape;
  color: string;
  text?: string;
  textColor: string;
  /** Glyph size in CSS pixels. */
  size: number;
  /** Text size in CSS pixels. */
  textSize: number;
}

const SHAPES = new Set<string>([
  'triangleup',
  'triangledown',
  'arrowup',
  'arrowdown',
  'circle',
  'square',
  'diamond',
  'cross',
  'xcross',
  'flag',
]);
/** Glyph sizes for size.* (TradingView's plotshape sizes, in CSS pixels). */
const GLYPH_PX: Record<string, number> = {
  tiny: 7,
  small: 10,
  normal: 14,
  large: 20,
  huge: 28,
  auto: 9,
};
const TEXT_PX: Record<string, number> = {
  tiny: 8,
  small: 10,
  normal: 12,
  large: 16,
  huge: 22,
  auto: 11,
};
const GAP = 4;

export const markerShape = (style: string | undefined): MarkerShape | undefined =>
  style && SHAPES.has(style) ? (style as MarkerShape) : undefined;

export const glyphSize = (size: unknown): number =>
  typeof size === 'number' && size > 0
    ? Math.round((size * 4) / 3)
    : (GLYPH_PX[String(size)] ?? GLYPH_PX.auto!);

export const markerTextSize = (size: unknown): number =>
  typeof size === 'number' && size > 0
    ? Math.round((size * 4) / 3)
    : (TEXT_PX[String(size)] ?? TEXT_PX.auto!);

const pointsDown = (shape: MarkerShape | undefined) =>
  shape === 'triangledown' || shape === 'arrowdown';

interface ShapeSource {
  kind: string;
  style: string;
  location: string;
  char?: string;
  color: string;
  textcolor?: string;
  size?: unknown;
  colorup?: string;
  colordown?: string;
  offset: number;
  display: string;
  on: Uint8Array;
  texts: (string | null)[] | null;
  colors: (string | null)[] | null;
  textcolors?: (string | null)[] | null;
  values: number[] | null;
  showLast?: number;
}

/**
 * Markers for plotshape/plotchar/plotarrow. labelup/labeldown shapes are bubbles and are
 * returned separately as label drawings. On an oscillator pane, above/below-bar shapes
 * sit at the pane's top/bottom edge, as the bar's price is not on that scale.
 */
export function shapeMarkers(
  output: PineOutputs,
  bars: PineBars,
  seconds: number,
  priceScale: boolean,
): { markers: PineMarker[]; labels: Record<string, unknown>[] } {
  const markers: PineMarker[] = [];
  const labels: Record<string, unknown>[] = [];
  for (const shape of output.shapes as unknown as ShapeSource[]) {
    if (['none', 'data_window', 'status_line'].includes(shape.display)) {
      continue;
    }
    for (let index = 0; index < shape.on.length; index++) {
      if (!shape.on[index] || !withinShowLast(index, shape.on.length, shape.showLast)) {
        continue;
      }
      const bar = index + (shape.offset || 0);
      const time = timeAtIndex(bars, bar, seconds);
      if (time === null) {
        continue;
      }
      const value = shape.values?.[index];
      const color = shape.colors?.[index] ?? shape.color;
      const textColor = shape.textcolors?.[index] ?? shape.textcolor ?? color;
      const text = shape.texts?.[index] ?? undefined;
      if (shape.kind === 'arrow') {
        const up = (value ?? 0) >= 0;
        markers.push({
          time,
          price: up ? bars.l[bar] : bars.h[bar],
          placement: priceScale ? (up ? 'below' : 'above') : up ? 'bottom' : 'top',
          shape: up ? 'arrowup' : 'arrowdown',
          color: (up ? shape.colorup : shape.colordown) ?? color,
          textColor,
          size: GLYPH_PX.small!,
          textSize: TEXT_PX.auto!,
        });
        continue;
      }
      const isChar = shape.kind === 'char';
      const location = shape.location;
      let placement: PineMarker['placement'] =
        location === 'top'
          ? 'top'
          : location === 'bottom'
            ? 'bottom'
            : location === 'absolute'
              ? 'center'
              : location === 'belowbar'
                ? 'below'
                : 'above';
      if (!priceScale && (placement === 'above' || placement === 'below')) {
        placement = placement === 'above' ? 'top' : 'bottom';
      }
      const price =
        placement === 'center'
          ? value
          : placement === 'below'
            ? bars.l[bar]
            : placement === 'above'
              ? bars.h[bar]
              : undefined;
      if (placement === 'center' && !Number.isFinite(price)) {
        continue;
      }
      if (!isChar && (shape.style === 'labelup' || shape.style === 'labeldown')) {
        // TradingView draws these as label bubbles pointing at the bar.
        const above = placement === 'above' || placement === 'top';
        if (placement === 'top' || placement === 'bottom') {
          markers.push({
            time,
            placement,
            shape: above ? 'triangledown' : 'triangleup',
            color,
            text,
            textColor: color,
            size: glyphSize(shape.size),
            textSize: markerTextSize(shape.size),
          });
          continue;
        }
        labels.push({
          x: bar,
          y: price,
          xloc: 'bar_index',
          yloc: placement === 'center' ? 'price' : above ? 'abovebar' : 'belowbar',
          text: text ?? '',
          style: shape.style === 'labelup' ? 'label_up' : 'label_down',
          color,
          textcolor: shape.textcolors?.[index] ?? shape.textcolor ?? '#ffffff',
          size: shape.size ?? 'small',
        });
        continue;
      }
      const glyph = isChar ? undefined : (markerShape(shape.style) ?? 'circle');
      const char = isChar ? (shape.char ?? '') : '';
      const label = isChar ? [char, text].filter(Boolean).join('\n') : text;
      if (!glyph && !label) {
        continue;
      }
      markers.push({
        time,
        price,
        placement,
        shape: glyph,
        color,
        text: label || undefined,
        textColor: isChar && !text ? color : textColor,
        size: glyphSize(shape.size),
        textSize:
          isChar && !text ? glyphSize(shape.size) + 4 : markerTextSize(shape.size),
      });
    }
  }

  return { markers, labels };
}

interface LabelDrawing {
  x: number;
  y: number;
  xloc?: string;
  yloc?: string;
  style?: string;
  color?: string;
  textcolor?: string;
  text?: string;
  size?: unknown;
}

/**
 * Split label.new objects into bubble/text labels (drawn by the imported primitive) and
 * marker-style labels (triangle, arrow, circle, cross...), which become markers with the
 * text below an upward/neutral glyph and above a downward one.
 */
export function splitMarkerLabels(
  labels: unknown[],
  bars: PineBars,
  seconds: number,
): { labels: unknown[]; markers: PineMarker[] } {
  const kept: unknown[] = [];
  const markers: PineMarker[] = [];
  for (const object of labels) {
    const label = object as LabelDrawing;
    const style = String(label.style ?? '').replace(/^label_?style_?/, '');
    const shape = markerShape(style);
    if (!shape) {
      kept.push(object);
      continue;
    }
    let time: number | null;
    if (label.xloc === 'bar_time') {
      time = Number.isFinite(label.x) ? Math.floor(label.x / 1000) : null;
    } else {
      time = Number.isFinite(label.x) ? timeAtIndex(bars, label.x, seconds) : null;
    }
    if (time === null) {
      continue;
    }
    const index =
      label.xloc === 'bar_time' ? bars.t.findIndex((t) => t >= time!) : label.x;
    const placement: PineMarker['placement'] =
      label.yloc === 'abovebar'
        ? 'above'
        : label.yloc === 'belowbar'
          ? 'below'
          : 'center';
    const price =
      placement === 'above'
        ? bars.h[index]
        : placement === 'below'
          ? bars.l[index]
          : label.y;
    if (!Number.isFinite(price)) {
      continue;
    }
    markers.push({
      time,
      price,
      placement,
      shape,
      color: label.color ?? '#2962ff',
      text: label.text || undefined,
      textColor: label.textcolor ?? label.color ?? '#2962ff',
      size: glyphSize(label.size ?? 'small'),
      textSize: markerTextSize(label.size ?? 'normal'),
    });
  }

  return { labels: kept, markers };
}

interface TradeLike {
  dir?: number;
  qty?: number;
  bar?: number;
  entryBar?: number;
  exitBar?: number;
  entryId?: string;
  exitId?: string;
  comment?: string;
  exitComment?: string;
  signal?: string;
  eo?: number;
  xo?: number;
}

const LONG = '#2962ff';
const SHORT = '#f23645';
const EXIT = '#c800ff';

/**
 * Strategy order markers like TradingView's: one arrow per filled order (entries blue
 * for long and red for short, exits magenta), with the order's signal and signed
 * quantity. FIFO pieces of one order are summed. At most the last 500 closed trades.
 */
export function strategyMarkers(output: PineOutputs, bars: PineBars): PineMarker[] {
  const strategy = output.strategy as
    { trades?: TradeLike[]; open?: TradeLike[] } | undefined;
  if (!strategy) {
    return [];
  }
  const orders = new Map<
    string,
    { bar: number; side: number; entry: boolean; signal: string; qty: number }
  >();
  const put = (
    number: number | undefined,
    bar: number | undefined,
    side: number,
    entry: boolean,
    signal: string,
    qty: number,
  ) => {
    if (bar === undefined || !Number.isFinite(bar)) {
      return;
    }
    const key = number != null ? `o${number}` : `p${orders.size}`;
    const order = orders.get(key) ?? { bar, side, entry: false, signal: '', qty: 0 };
    order.qty += qty;
    if (entry) {
      order.entry = true;
      order.signal = signal;
      order.side = side;
    } else if (!order.signal) {
      order.signal = signal;
    }
    orders.set(key, order);
  };
  for (const trade of (strategy.trades ?? []).slice(-500)) {
    const dir = trade.dir ?? 1;
    put(
      trade.eo,
      trade.entryBar,
      dir,
      true,
      trade.comment || trade.entryId || '',
      trade.qty ?? 0,
    );
    put(
      trade.xo,
      trade.exitBar,
      -dir,
      false,
      trade.exitComment || trade.signal || trade.exitId || '',
      trade.qty ?? 0,
    );
  }
  for (const trade of strategy.open ?? []) {
    const dir = trade.dir ?? 1;
    put(
      trade.eo,
      trade.bar,
      dir,
      true,
      trade.comment || trade.entryId || '',
      trade.qty ?? 0,
    );
  }
  const markers: PineMarker[] = [];
  for (const order of orders.values()) {
    const time = bars.t[order.bar];
    if (time === undefined) {
      continue;
    }
    const buy = order.side > 0;
    const color = order.entry ? (buy ? LONG : SHORT) : EXIT;
    const quantity = `${buy ? '+' : '−'}${Number(order.qty.toFixed(8))}`;
    markers.push({
      time,
      price: buy ? bars.l[order.bar] : bars.h[order.bar],
      placement: buy ? 'below' : 'above',
      shape: buy ? 'arrowup' : 'arrowdown',
      color,
      text: order.signal ? `${order.signal}\n${quantity}` : quantity,
      textColor: color,
      size: GLYPH_PX.normal!,
      textSize: 11,
    });
  }

  return markers.sort((a, b) => a.time - b.time);
}

/** Canvas path of one glyph centred on (x, y). */
export function drawGlyph(
  context: CanvasRenderingContext2D,
  shape: MarkerShape,
  x: number,
  y: number,
  size: number,
  color: string,
) {
  const r = size / 2;
  context.fillStyle = color;
  context.strokeStyle = color;
  context.lineWidth = Math.max(1.5, size / 6);
  context.beginPath();
  switch (shape) {
    case 'triangleup':
      context.moveTo(x, y - r);
      context.lineTo(x + r, y + r);
      context.lineTo(x - r, y + r);
      break;
    case 'triangledown':
      context.moveTo(x, y + r);
      context.lineTo(x + r, y - r);
      context.lineTo(x - r, y - r);
      break;
    case 'arrowup':
      context.moveTo(x, y - r);
      context.lineTo(x + r, y);
      context.lineTo(x + r / 3, y);
      context.lineTo(x + r / 3, y + r);
      context.lineTo(x - r / 3, y + r);
      context.lineTo(x - r / 3, y);
      context.lineTo(x - r, y);
      break;
    case 'arrowdown':
      context.moveTo(x, y + r);
      context.lineTo(x + r, y);
      context.lineTo(x + r / 3, y);
      context.lineTo(x + r / 3, y - r);
      context.lineTo(x - r / 3, y - r);
      context.lineTo(x - r / 3, y);
      context.lineTo(x - r, y);
      break;
    case 'square':
      context.rect(x - r, y - r, size, size);
      break;
    case 'diamond':
      context.moveTo(x, y - r);
      context.lineTo(x + r, y);
      context.lineTo(x, y + r);
      context.lineTo(x - r, y);
      break;
    case 'flag':
      context.moveTo(x - r, y + r);
      context.lineTo(x - r, y - r);
      context.lineTo(x + r, y - r / 2);
      context.lineTo(x - r, y);
      break;
    case 'cross':
      context.moveTo(x, y - r);
      context.lineTo(x, y + r);
      context.moveTo(x - r, y);
      context.lineTo(x + r, y);
      context.stroke();

      return;
    case 'xcross':
      context.moveTo(x - r, y - r);
      context.lineTo(x + r, y + r);
      context.moveTo(x + r, y - r);
      context.lineTo(x - r, y + r);
      context.stroke();

      return;
    default:
      context.arc(x, y, r, 0, Math.PI * 2);
  }
  context.closePath();
  context.fill();
}

/** Vertical layout of one marker: glyph centre and the text block's first line. */
export function markerLayout(
  marker: PineMarker,
  anchorY: number,
  stacked: number,
  paneHeight: number,
): { glyphY: number; textY: number; direction: 1 | -1; extent: number } {
  const lines = marker.text ? marker.text.split('\n').length : 0;
  const lineHeight = marker.textSize + 2;
  const glyph = marker.shape ? marker.size : 0;
  const textBlock = lines * lineHeight;
  const extent = glyph + (glyph && textBlock ? 2 : 0) + textBlock + GAP;
  if (marker.placement === 'center') {
    const textBelow = !pointsDown(marker.shape);
    const offset = glyph / 2 + 2 + lineHeight / 2;

    return {
      glyphY: anchorY,
      textY: textBelow ? anchorY + offset : anchorY - offset - (lines - 1) * lineHeight,
      direction: textBelow ? 1 : -1,
      extent,
    };
  }
  // Outward from the bar; inward from a pane edge.
  const direction: 1 | -1 =
    marker.placement === 'above' || marker.placement === 'bottom' ? -1 : 1;
  const base =
    marker.placement === 'top' ? 0 : marker.placement === 'bottom' ? paneHeight : anchorY;
  const start = base + direction * (GAP + stacked);
  const glyphY = start + (direction * glyph) / 2;
  const textStart = start + direction * (glyph + (glyph ? 2 : 0) + lineHeight / 2);
  // Text lines read top to bottom; when the stack grows upward so does the block.
  const textY = direction < 0 ? textStart - (lines - 1) * lineHeight : textStart;

  return { glyphY, textY, direction, extent };
}

export class PineMarkersPrimitive implements ISeriesPrimitive<Time> {
  items: PineMarker[] = [];
  private chart: IChartApi | null = null;
  private series: ISeriesApi<'Line'> | null = null;
  private request: (() => void) | null = null;
  private readonly timeToX: (time: number) => number | null;

  constructor(timeToX: (time: number) => number | null) {
    this.timeToX = timeToX;
  }

  attached(parameters: SeriesAttachedParameter<Time>): void {
    this.chart = parameters.chart as IChartApi;
    this.series = parameters.series as ISeriesApi<'Line'>;
    this.request = parameters.requestUpdate;
  }

  detached(): void {
    this.request = null;
    this.chart = null;
    this.series = null;
  }

  updateAllViews(): void {}

  set(items: PineMarker[]): void {
    this.items = items;
    this.request?.();
  }

  paneViews() {
    return [
      {
        zOrder: () => 'top' as const,
        renderer: () => ({
          draw: (target: {
            useMediaCoordinateSpace: (
              draw: (scope: {
                context: CanvasRenderingContext2D;
                mediaSize: { width: number; height: number };
              }) => void,
            ) => void;
          }) =>
            target.useMediaCoordinateSpace(({ context, mediaSize }) =>
              this.draw(context, mediaSize),
            ),
        }),
      },
    ];
  }

  private draw(
    context: CanvasRenderingContext2D,
    size: { width: number; height: number },
  ) {
    if (!this.series || !this.chart || !this.items.length) {
      return;
    }
    const stacks = new Map<string, number>();
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    for (const marker of this.items) {
      const x = this.timeToX(marker.time);
      if (x === null || x < -50 || x > size.width + 50) {
        continue;
      }
      let anchorY = 0;
      if (marker.placement !== 'top' && marker.placement !== 'bottom') {
        const y =
          marker.price === undefined ? null : this.series.priceToCoordinate(marker.price);
        if (y === null) {
          continue;
        }
        anchorY = y;
      }
      const key = `${marker.time}|${marker.placement}`;
      const stacked = marker.placement === 'center' ? 0 : (stacks.get(key) ?? 0);
      const layout = markerLayout(marker, anchorY, stacked, size.height);
      stacks.set(key, stacked + layout.extent);
      if (marker.shape) {
        drawGlyph(context, marker.shape, x, layout.glyphY, marker.size, marker.color);
      }
      if (marker.text) {
        context.font = `${marker.textSize}px "Inter Variable", sans-serif`;
        context.fillStyle = marker.textColor;
        marker.text.split('\n').forEach((line, index) => {
          context.fillText(line, x, layout.textY + index * (marker.textSize + 2));
        });
      }
    }
    context.textAlign = 'left';
  }
}
