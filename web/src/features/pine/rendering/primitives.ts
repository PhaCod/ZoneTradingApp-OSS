import type {
  IChartApi,
  ISeriesApi,
  ISeriesPrimitive,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from 'lightweight-charts';
import type { PineBars, PineFill } from '../runtime/types.ts';
import { markerTextSize } from './markers.ts';

/*
 * Project-owned canvas primitives for Pine's bgcolor(), fill() and drawing objects
 * (label, line, box, table, polyline, linefill). Bar times are seconds; Pine drawing
 * x coordinates are bar indexes, or millisecond times for xloc.bar_time.
 */

type Layer = 'bottom' | 'normal' | 'top';
type Size = { width: number; height: number };
type Series = ISeriesApi<SeriesType>;
type DrawTarget = {
  useMediaCoordinateSpace: (
    draw: (scope: { context: CanvasRenderingContext2D; mediaSize: Size }) => void,
  ) => void;
};

const FONT = '"Inter Variable", sans-serif';
const MONO = 'ui-monospace, "SFMono-Regular", Consolas, monospace';

/** Maps Pine bar indexes and times onto the chart's horizontal axis. */
export class PineGeometry {
  readonly bars: PineBars;
  private readonly chart: IChartApi;
  private readonly seconds: number;

  constructor(chart: IChartApi, bars: PineBars, seconds: number) {
    this.chart = chart;
    this.bars = bars;
    this.seconds = seconds;
  }

  spacing(): number {
    return this.chart.timeScale().options().barSpacing;
  }

  /** x of a (possibly fractional or out-of-range) bar index. */
  xOfIndex(index: number): number | null {
    const count = this.bars.t.length;
    if (!count || !Number.isFinite(index)) {
      return null;
    }
    const whole = Math.floor(index);
    const anchor = Math.max(0, Math.min(count - 1, whole));
    const x = this.chart.timeScale().timeToCoordinate(this.bars.t[anchor] as Time);

    return x === null ? null : x + (index - anchor) * this.spacing();
  }

  /** Fractional bar index of a time in seconds. */
  indexOfTime(time: number): number {
    const times = this.bars.t;
    const count = times.length;
    if (!count) {
      return NaN;
    }
    let low = 0;
    let high = count;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (times[middle]! < time) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    if (low === count) {
      return count - 1 + (time - times[count - 1]!) / this.seconds;
    }
    if (times[low] === time) {
      return low;
    }
    if (low === 0) {
      return (time - times[0]!) / this.seconds;
    }
    const previous = times[low - 1]!;

    return low - 1 + (time - previous) / (times[low]! - previous);
  }

  /** x of a Pine drawing coordinate in the given xloc. */
  x(value: number | null, xloc: unknown): number | null {
    if (value === null || !Number.isFinite(value)) {
      return null;
    }

    return this.xOfIndex(isTimeLoc(xloc) ? this.indexOfTime(value / 1000) : value);
  }

  /** Bar index of a Pine drawing coordinate. */
  bar(value: number | null, xloc: unknown): number {
    if (value === null || !Number.isFinite(value)) {
      return NaN;
    }

    return Math.round(isTimeLoc(xloc) ? this.indexOfTime(value / 1000) : value);
  }
}

const isTimeLoc = (xloc: unknown) => String(xloc).includes('time');
const visible = (color: string | null | undefined): color is string =>
  typeof color === 'string' && !!color && !/^#[0-9a-f]{6}00$/i.test(color);

abstract class CanvasPrimitive implements ISeriesPrimitive<Time> {
  protected series: Series | null = null;
  protected abstract readonly layer: Layer;

  attached(parameters: SeriesAttachedParameter<Time>): void {
    this.series = parameters.series as Series;
  }

  detached(): void {
    this.series = null;
  }

  updateAllViews(): void {}

  paneViews() {
    return [
      {
        zOrder: () => this.layer,
        renderer: () => ({
          draw: (target: DrawTarget) =>
            target.useMediaCoordinateSpace(({ context, mediaSize }) => {
              if (this.series) {
                context.save();
                this.paint(context, mediaSize, this.series);
                context.restore();
              }
            }),
        }),
      },
    ];
  }

  protected abstract paint(
    context: CanvasRenderingContext2D,
    size: Size,
    series: Series,
  ): void;
}

/** bgcolor(): full-height columns one bar wide. */
export class PineBandsPrimitive extends CanvasPrimitive {
  protected readonly layer = 'bottom' as const;
  private readonly geometry: PineGeometry;
  private readonly colors: readonly (string | null)[];

  constructor(geometry: PineGeometry, colors: readonly (string | null)[]) {
    super();
    this.geometry = geometry;
    this.colors = colors;
  }

  protected paint(context: CanvasRenderingContext2D, size: Size): void {
    const half = this.geometry.spacing() / 2;
    this.colors.forEach((color, index) => {
      if (!visible(color)) {
        return;
      }
      const x = this.geometry.xOfIndex(index);
      if (x === null || x + half < 0 || x - half > size.width) {
        return;
      }
      // Rounding both edges the same way keeps neighbouring columns seamless.
      const left = Math.round(x - half);
      context.fillStyle = color;
      context.fillRect(left, 0, Math.round(x + half) - left, size.height);
    });
  }
}

/** fill() between two plots or hlines, with solid or gradient colours per bar. */
export class PineFillPrimitive extends CanvasPrimitive {
  protected readonly layer = 'bottom' as const;
  private readonly geometry: PineGeometry;
  private readonly fill: PineFill;
  private readonly a: (index: number) => number;
  private readonly b: (index: number) => number;

  constructor(
    geometry: PineGeometry,
    fill: PineFill,
    a: (index: number) => number,
    b: (index: number) => number,
  ) {
    super();
    this.geometry = geometry;
    this.fill = fill;
    this.a = a;
    this.b = b;
  }

  private style(
    context: CanvasRenderingContext2D,
    series: Series,
    index: number,
  ): string | CanvasGradient | null {
    const gradient = this.fill.grad?.[index];
    if (gradient) {
      const [top, bottom, topValue, bottomValue] = gradient;
      const y1 = series.priceToCoordinate(topValue);
      const y2 = series.priceToCoordinate(bottomValue);
      if (y1 === null || y2 === null || y1 === y2) {
        return top;
      }
      const style = context.createLinearGradient(0, y1, 0, y2);
      style.addColorStop(0, top);
      style.addColorStop(1, bottom);

      return style;
    }
    if (this.fill.grad) {
      return null;
    }
    const color = this.fill.colors?.[index] ?? this.fill.color ?? null;

    return visible(color) ? color : null;
  }

  protected paint(context: CanvasRenderingContext2D, size: Size, series: Series): void {
    const count = this.geometry.bars.t.length;
    if (!count) {
      return;
    }
    if (this.fill.a?.hline !== undefined && this.fill.b?.hline !== undefined) {
      // Fills between hlines span the whole pane, in the latest colour.
      const y1 = series.priceToCoordinate(this.a(count - 1));
      const y2 = series.priceToCoordinate(this.b(count - 1));
      const style = this.style(context, series, count - 1);
      if (y1 !== null && y2 !== null && style) {
        context.fillStyle = style;
        context.fillRect(0, Math.min(y1, y2), size.width, Math.abs(y2 - y1));
      }

      return;
    }
    const point = (index: number) => {
      const x = this.geometry.xOfIndex(index);
      const a = this.a(index);
      const b = this.b(index);
      if (x === null || !Number.isFinite(a) || !Number.isFinite(b)) {
        return null;
      }
      const ya = series.priceToCoordinate(a);
      const yb = series.priceToCoordinate(b);

      return ya === null || yb === null ? null : { x, ya, yb };
    };
    let previous = point(0);
    const run: { style: string | CanvasGradient | null; key: string | null } = {
      style: null,
      key: null,
    };
    const flush = () => {
      if (run.style) {
        context.fillStyle = run.style;
        context.fill();
      }
      run.style = null;
      run.key = null;
    };
    for (let index = 1; index < count; index++) {
      const current = point(index);
      const segment = previous && current ? { from: previous, to: current } : null;
      previous = current;
      if (!segment || segment.to.x < 0 || segment.from.x > size.width) {
        continue;
      }
      // Each segment takes the colour of the bar it ends on.
      const style = this.style(context, series, index);
      if (!style) {
        continue;
      }
      const key = typeof style === 'string' ? style : `g${index}`;
      if (run.key !== key) {
        flush();
        run.style = style;
        run.key = key;
        context.beginPath();
      }
      const { from, to } = segment;
      context.moveTo(from.x, from.ya);
      context.lineTo(to.x, to.ya);
      context.lineTo(to.x, to.yb);
      context.lineTo(from.x, from.yb);
      context.closePath();
    }
    flush();
  }
}

interface LabelDrawing {
  x: number | null;
  y: number | null;
  text: string;
  xloc: string;
  yloc: string;
  color: string | null;
  style: string;
  textcolor: string | null;
  size: string | number;
  textalign: string;
  fontfamily?: string;
  formatting?: string;
}

interface LineDrawing {
  id: number;
  x1: number | null;
  y1: number | null;
  x2: number | null;
  y2: number | null;
  xloc: string;
  extend: string;
  color: string | null;
  style: string;
  width: number;
}

interface BoxDrawing {
  left: number | null;
  top: number | null;
  right: number | null;
  bottom: number | null;
  xloc: string;
  extend: string;
  bordercolor: string | null;
  borderwidth: number;
  borderstyle: string;
  bgcolor: string | null;
  text: string;
  textcolor: string | null;
  textsize: string | number;
  halign: string;
  valign: string;
  fontfamily: string;
  formatting: string;
  wrap: string;
}

interface PolylineDrawing {
  points: { index: number | null; time: number | null; price: number | null }[];
  curved: boolean;
  closed: boolean;
  xloc: string;
  color: string | null;
  fill: string | null;
  style: string;
  width: number;
}

interface LinefillDrawing {
  line1: number;
  line2: number;
  color: string | null;
}

export interface PineDrawingSet {
  labels?: unknown[];
  lines?: unknown[];
  boxes?: unknown[];
  polylines?: unknown[];
  linefills?: unknown[];
}

type Point = { x: number; y: number };

function font(size: number, family?: string, formatting?: string): string {
  const style = formatting?.includes('italic') ? 'italic ' : '';
  const weight = formatting?.includes('bold') ? '600 ' : '';

  return `${style}${weight}${size}px ${family === 'monospace' ? MONO : FONT}`;
}

function dash(context: CanvasRenderingContext2D, style: string, width: number) {
  const name = style.replace(/^(style_|line_|linestyle_)/, '');
  context.setLineDash(
    name === 'dotted'
      ? [width, width * 2]
      : name === 'dashed'
        ? [width * 4, width * 3]
        : [],
  );
}

function arrowHead(
  context: CanvasRenderingContext2D,
  from: Point,
  to: Point,
  width: number,
) {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const length = 6 + width * 2;
  context.beginPath();
  context.moveTo(to.x, to.y);
  context.lineTo(
    to.x - length * Math.cos(angle - Math.PI / 7),
    to.y - length * Math.sin(angle - Math.PI / 7),
  );
  context.lineTo(
    to.x - length * Math.cos(angle + Math.PI / 7),
    to.y - length * Math.sin(angle + Math.PI / 7),
  );
  context.closePath();
  context.fill();
}

function roundedRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  context.moveTo(x + r, y);
  context.arcTo(x + width, y, x + width, y + height, r);
  context.arcTo(x + width, y + height, x, y + height, r);
  context.arcTo(x, y + height, x, y, r);
  context.arcTo(x, y, x + width, y, r);
  context.closePath();
}

/** Text lines wrapped by words to `width`. */
function wrapLines(
  context: CanvasRenderingContext2D,
  text: string,
  width: number,
): string[] {
  const result: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && context.measureText(candidate).width > width) {
        result.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    result.push(line);
  }

  return result;
}

function textBlock(
  context: CanvasRenderingContext2D,
  lines: readonly string[],
  box: { x: number; y: number; width: number; height: number },
  align: { h: string; v: string; size: number; padding: number },
) {
  const lineHeight = align.size + 3;
  const total = lines.length * lineHeight;
  const top =
    align.v === 'top'
      ? box.y + align.padding
      : align.v === 'bottom'
        ? box.y + box.height - align.padding - total
        : box.y + (box.height - total) / 2;
  context.textBaseline = 'middle';
  context.textAlign =
    align.h === 'left' ? 'left' : align.h === 'right' ? 'right' : 'center';
  const x =
    align.h === 'left'
      ? box.x + align.padding
      : align.h === 'right'
        ? box.x + box.width - align.padding
        : box.x + box.width / 2;
  lines.forEach((line, index) =>
    context.fillText(line, x, top + index * lineHeight + lineHeight / 2),
  );
}

/** label/line/box/polyline/linefill objects of one Pine script; tables are DOM panels. */
export class PineDrawingsPrimitive extends CanvasPrimitive {
  protected readonly layer = 'normal' as const;
  private readonly geometry: PineGeometry;
  private readonly drawings: PineDrawingSet;

  constructor(geometry: PineGeometry, drawings: PineDrawingSet) {
    super();
    this.geometry = geometry;
    this.drawings = drawings;
  }

  protected paint(context: CanvasRenderingContext2D, size: Size, series: Series): void {
    const lines = (this.drawings.lines ?? []) as LineDrawing[];
    const ends = new Map<number, [Point, Point]>();
    for (const line of lines) {
      const segment = this.segment(line, series);
      if (segment) {
        ends.set(line.id, segment);
      }
    }
    for (const linefill of (this.drawings.linefills ?? []) as LinefillDrawing[]) {
      const a = ends.get(linefill.line1);
      const b = ends.get(linefill.line2);
      if (!a || !b || !visible(linefill.color)) {
        continue;
      }
      context.fillStyle = linefill.color;
      context.beginPath();
      context.moveTo(a[0].x, a[0].y);
      context.lineTo(a[1].x, a[1].y);
      context.lineTo(b[1].x, b[1].y);
      context.lineTo(b[0].x, b[0].y);
      context.closePath();
      context.fill();
    }
    for (const box of (this.drawings.boxes ?? []) as BoxDrawing[]) {
      this.box(context, size, series, box);
    }
    for (const line of lines) {
      const segment = ends.get(line.id);
      if (segment) {
        this.line(context, size, line, segment);
      }
    }
    for (const polyline of (this.drawings.polylines ?? []) as PolylineDrawing[]) {
      this.polyline(context, series, polyline);
    }
    for (const label of (this.drawings.labels ?? []) as LabelDrawing[]) {
      this.label(context, series, label);
    }
  }

  private segment(line: LineDrawing, series: Series): [Point, Point] | null {
    const x1 = this.geometry.x(line.x1, line.xloc);
    const x2 = this.geometry.x(line.x2, line.xloc);
    const y1 = line.y1 === null ? null : series.priceToCoordinate(line.y1);
    const y2 = line.y2 === null ? null : series.priceToCoordinate(line.y2);

    return x1 === null || x2 === null || y1 === null || y2 === null
      ? null
      : [
          { x: x1, y: y1 },
          { x: x2, y: y2 },
        ];
  }

  private line(
    context: CanvasRenderingContext2D,
    size: Size,
    line: LineDrawing,
    [start, end]: [Point, Point],
  ) {
    if (!visible(line.color)) {
      return;
    }
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const length = Math.hypot(dx, dy);
    let from = start;
    let to = end;
    if (length > 0 && line.extend !== 'none') {
      const far = 4 * (size.width + size.height) + Math.abs(start.x) + Math.abs(end.x);
      const ux = (dx / length) * far;
      const uy = (dy / length) * far;
      if (line.extend === 'left' || line.extend === 'both') {
        from = { x: start.x - ux, y: start.y - uy };
      }
      if (line.extend === 'right' || line.extend === 'both') {
        to = { x: end.x + ux, y: end.y + uy };
      }
    }
    const width = Math.max(1, line.width);
    context.strokeStyle = line.color;
    context.fillStyle = line.color;
    context.lineWidth = width;
    dash(context, line.style, width);
    context.beginPath();
    context.moveTo(from.x, from.y);
    context.lineTo(to.x, to.y);
    context.stroke();
    context.setLineDash([]);
    if (length > 0 && line.style.startsWith('arrow')) {
      if (line.style === 'arrow_right' || line.style === 'arrow_both') {
        arrowHead(context, start, end, width);
      }
      if (line.style === 'arrow_left' || line.style === 'arrow_both') {
        arrowHead(context, end, start, width);
      }
    }
  }

  private box(
    context: CanvasRenderingContext2D,
    size: Size,
    series: Series,
    box: BoxDrawing,
  ) {
    let left = this.geometry.x(box.left, box.xloc);
    let right = this.geometry.x(box.right, box.xloc);
    const top = box.top === null ? null : series.priceToCoordinate(box.top);
    const bottom = box.bottom === null ? null : series.priceToCoordinate(box.bottom);
    if (left === null || right === null || top === null || bottom === null) {
      return;
    }
    if (left > right) {
      [left, right] = [right, left];
    }
    if (box.extend === 'left' || box.extend === 'both') {
      left = Math.min(left, 0);
    }
    if (box.extend === 'right' || box.extend === 'both') {
      right = Math.max(right, size.width);
    }
    const rect = {
      x: left,
      y: Math.min(top, bottom),
      width: right - left,
      height: Math.abs(bottom - top),
    };
    if (visible(box.bgcolor)) {
      context.fillStyle = box.bgcolor;
      context.fillRect(rect.x, rect.y, rect.width, rect.height);
    }
    if (box.borderwidth > 0 && visible(box.bordercolor)) {
      context.strokeStyle = box.bordercolor;
      context.lineWidth = box.borderwidth;
      dash(context, box.borderstyle, box.borderwidth);
      context.strokeRect(rect.x, rect.y, rect.width, rect.height);
      context.setLineDash([]);
    }
    if (!box.text || !visible(box.textcolor) || rect.width < 4 || rect.height < 4) {
      return;
    }
    const padding = 3;
    const inner = rect.width - padding * 2;
    const layout = (fontSize: number) => {
      context.font = font(fontSize, box.fontfamily, box.formatting);

      return box.wrap === 'auto'
        ? wrapLines(context, box.text, inner)
        : box.text.split('\n');
    };
    let fontSize = markerTextSize(box.textsize);
    let lines = layout(fontSize);
    if (box.textsize === 'auto') {
      // Auto text grows/shrinks to fit the box, like TradingView.
      fontSize = 14;
      lines = layout(fontSize);
      while (
        fontSize > 6 &&
        (lines.length * (fontSize + 3) > rect.height - padding * 2 ||
          Math.max(...lines.map((line) => context.measureText(line).width)) > inner)
      ) {
        fontSize -= 1;
        lines = layout(fontSize);
      }
    }
    context.save();
    context.beginPath();
    context.rect(rect.x, rect.y, rect.width, rect.height);
    context.clip();
    context.fillStyle = box.textcolor;
    textBlock(context, lines, rect, {
      h: box.halign,
      v: box.valign,
      size: fontSize,
      padding,
    });
    context.restore();
  }

  private polyline(
    context: CanvasRenderingContext2D,
    series: Series,
    polyline: PolylineDrawing,
  ) {
    const points: Point[] = [];
    for (const point of polyline.points) {
      const x = isTimeLoc(polyline.xloc)
        ? this.geometry.x(point.time, 'bar_time')
        : this.geometry.x(point.index, 'bar_index');
      const y = point.price === null ? null : series.priceToCoordinate(point.price);
      if (x !== null && y !== null) {
        points.push({ x, y });
      }
    }
    if (points.length < 2) {
      return;
    }
    context.beginPath();
    context.moveTo(points[0]!.x, points[0]!.y);
    if (polyline.curved && points.length > 2) {
      // Quadratic curves through the midpoints between consecutive points.
      for (let index = 1; index < points.length - 1; index++) {
        const point = points[index]!;
        const next = points[index + 1]!;
        context.quadraticCurveTo(
          point.x,
          point.y,
          (point.x + next.x) / 2,
          (point.y + next.y) / 2,
        );
      }
      const last = points.at(-1)!;
      context.lineTo(last.x, last.y);
    } else {
      points.slice(1).forEach((point) => context.lineTo(point.x, point.y));
    }
    if (polyline.closed) {
      context.closePath();
    }
    if (visible(polyline.fill)) {
      context.fillStyle = polyline.fill;
      context.fill();
    }
    if (visible(polyline.color) && polyline.width > 0) {
      context.strokeStyle = polyline.color;
      context.lineWidth = polyline.width;
      dash(context, polyline.style, polyline.width);
      context.stroke();
      context.setLineDash([]);
    }
  }

  private label(context: CanvasRenderingContext2D, series: Series, label: LabelDrawing) {
    const x = this.geometry.x(label.x, label.xloc);
    if (x === null) {
      return;
    }
    const bars = this.geometry.bars;
    const bar = this.geometry.bar(label.x, label.xloc);
    const price =
      label.yloc === 'abovebar'
        ? bars.h[bar]
        : label.yloc === 'belowbar'
          ? bars.l[bar]
          : label.y;
    const y =
      price === null || price === undefined || !Number.isFinite(price)
        ? null
        : series.priceToCoordinate(price);
    if (y === null) {
      return;
    }
    const style = String(label.style).replace(/_/g, '');
    const fontSize = markerTextSize(label.size);
    context.font = font(fontSize, label.fontfamily, label.formatting);
    const lines = label.text ? label.text.split('\n') : [];
    const lineHeight = fontSize + 3;
    const textWidth = Math.max(
      0,
      ...lines.map((line) => context.measureText(line).width),
    );
    const align =
      label.textalign === 'left' || label.textalign === 'right'
        ? label.textalign
        : 'center';
    if (style === 'none' || style === 'textoutline') {
      const box = {
        x: x - textWidth / 2,
        y: y - (lines.length * lineHeight) / 2,
        width: textWidth,
        height: lines.length * lineHeight,
      };
      if (style === 'textoutline' && visible(label.color)) {
        context.strokeStyle = label.color;
        context.lineWidth = 3;
        context.lineJoin = 'round';
        context.textBaseline = 'middle';
        context.textAlign = 'center';
        lines.forEach((line, index) =>
          context.strokeText(line, x, box.y + index * lineHeight + lineHeight / 2),
        );
      }
      if (visible(label.textcolor)) {
        context.fillStyle = label.textcolor;
        textBlock(context, lines, box, {
          h: align,
          v: 'center',
          size: fontSize,
          padding: 0,
        });
      }

      return;
    }
    const padX = 6;
    const padY = 4;
    const width = lines.length ? textWidth + padX * 2 : fontSize;
    const height = lines.length ? lines.length * lineHeight + padY * 2 - 3 : fontSize;
    const tip = 6;
    // Each style places the bubble on the side opposite its pointer.
    const placement: Record<string, [number, number]> = {
      labeldown: [x - width / 2, y - tip - height],
      labelup: [x - width / 2, y + tip],
      labelleft: [x + tip, y - height / 2],
      labelright: [x - tip - width, y - height / 2],
      labellowerleft: [x + tip / 2, y - tip / 2 - height],
      labellowerright: [x - tip / 2 - width, y - tip / 2 - height],
      labelupperleft: [x + tip / 2, y + tip / 2],
      labelupperright: [x - tip / 2 - width, y + tip / 2],
      labelcenter: [x - width / 2, y - height / 2],
    };
    const [left, top] = placement[style] ?? placement.labeldown!;
    if (visible(label.color)) {
      context.fillStyle = label.color;
      context.beginPath();
      roundedRect(context, left, top, width, height, 3);
      context.fill();
      context.beginPath();
      if (style === 'labeldown' || style === 'labelup') {
        const base = style === 'labeldown' ? top + height : top;
        context.moveTo(x - tip, base);
        context.lineTo(x + tip, base);
        context.lineTo(x, y);
      } else if (style === 'labelleft' || style === 'labelright') {
        const base = style === 'labelleft' ? left : left + width;
        context.moveTo(base, y - tip);
        context.lineTo(base, y + tip);
        context.lineTo(x, y);
      } else if (style !== 'labelcenter') {
        const cornerX = style.endsWith('left') ? left : left + width;
        const cornerY = style.startsWith('labellower') ? top + height : top;
        const inward = style.endsWith('left') ? tip * 1.5 : -tip * 1.5;
        const vertical = style.startsWith('labellower') ? -tip * 1.5 : tip * 1.5;
        context.moveTo(cornerX + inward, cornerY);
        context.lineTo(cornerX, cornerY + vertical);
        context.lineTo(x, y);
      }
      context.closePath();
      context.fill();
    }
    if (lines.length && visible(label.textcolor)) {
      context.fillStyle = label.textcolor;
      textBlock(
        context,
        lines,
        { x: left, y: top, width, height },
        { h: align, v: 'center', size: fontSize, padding: padX },
      );
    }
  }
}
