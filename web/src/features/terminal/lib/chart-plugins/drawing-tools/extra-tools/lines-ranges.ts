import type { DrawingLine } from '../../../../pages/trading/constants.ts';
import { labelTextColor } from '../labelContrast.ts';
import type { Pt } from '../geometry.ts';
import {
  anchorHandles,
  BLUE,
  box,
  circle,
  empty,
  far,
  fillAlpha,
  h,
  len,
  mid,
  sub,
  type Anchors,
  type ExtraGeometry,
  type ExtraToolSpecs,
  type GeoCandle,
  type GeoCtx,
  type GeoText,
} from './common.ts';
import {
  angleLine,
  distanceLine,
  priceLine,
  timeLine,
  volumeLine,
} from './lines-ranges-stats.ts';
import type { ColorValue, ToggleLineValue } from './options.ts';
import {
  BARS_PATTERN_OPTIONS,
  CROSS_LINE_OPTIONS,
  DATE_PRICE_RANGE_OPTIONS,
  DATE_RANGE_OPTIONS,
  DISJOINT_CHANNEL_OPTIONS,
  FLAT_TOP_BOTTOM_OPTIONS,
  FORECAST_OPTIONS,
  HORIZONTAL_RAY_OPTIONS,
  INFO_LINE_OPTIONS,
  PRICE_RANGE_OPTIONS,
  PROJECTION_OPTIONS,
  TREND_ANGLE_OPTIONS,
  type LinesRangesToolType,
} from './settings/lines-ranges.settings.ts';

/**
 * Lines, channels, ranges and forecasting lane. Every tool reads its options
 * from settings/lines-ranges.settings.ts; option defaults reproduce the
 * original rendering, so drawings without toolOptions are unchanged.
 */

const MAX_PATTERN_BARS = 300;
const WHITE = '#ffffff';

type Side = 'left' | 'center' | 'right';

interface LineTextValues {
  text: string;
  textColor: ColorValue;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  textAlign: Side;
  textPosition: 'top' | 'middle' | 'bottom';
}

// ── Shared pieces ───────────────────────────────────────────────────────────

/**
 * Segment p–q with its visually left and/or right end pushed past the pane.
 * The returned pair keeps the p, q order.
 */
export function extendSegment(
  p: Pt,
  q: Pt,
  left: boolean,
  right: boolean,
  g: GeoCtx,
): [Pt, Pt] {
  const pIsLeft = p.x <= q.x;
  const extendP = pIsLeft ? left : right;
  const extendQ = pIsLeft ? right : left;

  return [extendP ? far(p, sub(p, q), g) : p, extendQ ? far(q, sub(q, p), g) : q];
}

/** Free text placed along a line (left/center/right end, above/on/below it). */
function lineText(o: LineTextValues, p: Pt, q: Pt): GeoText | null {
  if (!o.text.trim()) {
    return null;
  }
  const [left, right] = p.x <= q.x ? [p, q] : [q, p];
  const at =
    o.textAlign === 'left' ? left : o.textAlign === 'right' ? right : mid(left, right);
  const offset = o.textPosition === 'top' ? -6 : o.textPosition === 'bottom' ? 6 : 0;

  return {
    x: at.x,
    y: at.y + offset,
    text: o.text,
    align: o.textAlign,
    baseline:
      o.textPosition === 'top'
        ? 'bottom'
        : o.textPosition === 'bottom'
          ? 'top'
          : 'middle',
    color: o.textColor.color,
    size: o.fontSize,
    ...(o.bold ? { bold: true } : {}),
    ...(o.italic ? { italic: true } : {}),
  };
}

/** Price tag above or below an end point, away from the other end. */
function endPriceLabel(p: Pt, other: Pt, text: string, color: string): GeoText {
  const below = p.y > other.y;

  return {
    x: p.x,
    y: p.y + (below ? 10 : -10),
    text,
    align: 'center',
    baseline: below ? 'top' : 'bottom',
    size: 10,
    box: color,
    color: labelTextColor(color),
  };
}

/** Price tag beside a channel end, outside the drawing. */
function sideLabel(p: Pt, left: boolean, text: string, color: string): GeoText {
  return {
    x: p.x + (left ? -8 : 8),
    y: p.y,
    text,
    align: left ? 'right' : 'left',
    baseline: 'middle',
    size: 10,
    box: color,
    color: labelTextColor(color),
  };
}

/** Price tag at the right pane edge for horizontal levels. */
function edgeLabel(y: number, g: GeoCtx, text: string, color: string): GeoText {
  return {
    x: g.width - 6,
    y,
    text,
    align: 'right',
    baseline: 'middle',
    size: 10,
    box: color,
    color: labelTextColor(color),
  };
}

// ── Lines ───────────────────────────────────────────────────────────────────

type LineToolValues = ReturnType<typeof INFO_LINE_OPTIONS.read>;

function lineStats(
  o: LineToolValues,
  d: DrawingLine,
  g: GeoCtx,
  a: Pt,
  b: Pt,
  withAngle: boolean,
): string[] {
  return [
    priceLine(d, g, {
      change: o.showPriceRange,
      percent: o.showPercentChange,
      ticks: o.showTicks,
    }),
    timeLine(d, g, { bars: o.showBars, span: o.showDateRange }),
    o.showDistance ? distanceLine(a, b) : '',
    withAngle && o.showAngle ? angleLine(a, b) : '',
  ].filter(Boolean);
}

/** One boxed row per stat beside the first point, the middle or the second point. */
function pushStats(
  geo: ExtraGeometry,
  lines: string[],
  a: Pt,
  b: Pt,
  position: Side,
  color: string,
) {
  const n = lines.length;
  lines.forEach((text, i) => {
    const spread = (i - (n - 1) / 2) * 16;
    const place =
      position === 'left'
        ? { x: a.x - 10, y: a.y + spread, align: 'right' as const }
        : position === 'center'
          ? {
              x: (a.x + b.x) / 2,
              y: (a.y + b.y) / 2 + 18 + i * 16,
              align: 'center' as const,
            }
          : { x: b.x + 10, y: b.y + spread, align: 'left' as const };
    geo.texts.push({
      ...place,
      text,
      baseline: 'middle',
      box: color,
      color: labelTextColor(color),
    });
  });
}

/** Main segment with end shapes, then its optional extensions. */
function lineBody(geo: ExtraGeometry, o: LineToolValues, a: Pt, b: Pt, g: GeoCtx) {
  geo.strokes.push({
    pts: [a, b],
    ...(o.leftEnd === 'arrow' ? { arrowStart: true } : {}),
    ...(o.rightEnd === 'arrow' ? { arrowEnd: true } : {}),
  });
  const [ea, eb] = extendSegment(a, b, o.extendLeft, o.extendRight, g);
  if (ea !== a) {
    geo.strokes.push({ pts: [ea, a] });
  }
  if (eb !== b) {
    geo.strokes.push({ pts: [b, eb] });
  }
}

/** Middle point marker, end price labels and free text. */
function lineDecorations(
  geo: ExtraGeometry,
  o: LineToolValues,
  a: Pt,
  b: Pt,
  d: DrawingLine,
  g: GeoCtx,
) {
  if (o.middlePoint) {
    const m = mid(a, b);
    geo.fills.push({ pts: circle(m, 3.5), color: WHITE, alpha: 1 });
    geo.strokes.push({ pts: circle(m, 3.5), closed: true, width: 1.5 });
  }
  if (o.priceLabels) {
    geo.texts.push(
      endPriceLabel(a, b, g.price(d.price), d.color),
      endPriceLabel(b, a, g.price(d.price2 ?? d.price), d.color),
    );
  }
  const text = lineText(o, a, b);
  if (text) {
    geo.texts.push(text);
  }
}

const statsVisible = (o: { alwaysShowStats: boolean }, g: GeoCtx) =>
  o.alwaysShowStats || g.active === true;

export function infoLine(
  { a, b }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = INFO_LINE_OPTIONS.read(d);
  const geo = empty();
  lineBody(geo, o, a, b, g);
  if (statsVisible(o, g)) {
    pushStats(geo, lineStats(o, d, g, a, b, true), a, b, o.statsPosition, d.color);
  }
  lineDecorations(geo, o, a, b, d, g);
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

export function trendAngle(
  { a, b }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = TREND_ANGLE_OPTIONS.read(d);
  const geo = empty();
  const length = Math.max(30, Math.min(80, len(sub(b, a))));
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  lineBody(geo, o, a, b, g);
  geo.strokes.push({
    pts: [a, { x: a.x + length, y: a.y }],
    style: 'dashed',
    alpha: 0.6,
  });
  geo.strokes.push({
    pts: circle(a, length * 0.6, length * 0.6, Math.min(0, angle), Math.max(0, angle)),
    width: 1,
    alpha: 0.8,
  });
  const show = statsVisible(o, g);
  if (show && o.showAngle) {
    geo.texts.push({
      x: a.x + length + 6,
      y: a.y + (angle < 0 ? -8 : 8),
      text: `${((-angle * 180) / Math.PI).toFixed(1)}°`,
      align: 'left',
      baseline: 'middle',
    });
  }
  if (show) {
    pushStats(geo, lineStats(o, d, g, a, b, false), a, b, o.statsPosition, d.color);
  }
  lineDecorations(geo, o, a, b, d, g);
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

export function horizontalRay(
  { a }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a) {
    return null;
  }
  const o = HORIZONTAL_RAY_OPTIONS.read(d);
  const geo = empty();
  geo.strokes.push({ pts: [a, { x: g.width + 20, y: a.y }] });
  if (o.showPriceLabel) {
    geo.texts.push(edgeLabel(a.y, g, g.price(d.price), d.color));
  }
  const text = lineText(o, a, { x: Math.max(a.x, g.width - 6), y: a.y });
  if (text) {
    geo.texts.push(text);
  }
  geo.handles = [h(a, 'time', 'price')];

  return geo;
}

export function crossLine(
  { a }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a) {
    return null;
  }
  const o = CROSS_LINE_OPTIONS.read(d);
  const geo = empty();
  geo.strokes.push({
    pts: [
      { x: -20, y: a.y },
      { x: g.width + 20, y: a.y },
    ],
  });
  geo.strokes.push({
    pts: [
      { x: a.x, y: -20 },
      { x: a.x, y: g.height + 20 },
    ],
  });
  if (o.showPriceLabel) {
    geo.texts.push(edgeLabel(a.y, g, g.price(d.price), d.color));
  }
  const text = lineText(o, { x: 6, y: a.y }, { x: g.width - 6, y: a.y });
  if (text) {
    geo.texts.push(text);
  }
  geo.handles = [h(a, 'time', 'price')];

  return geo;
}

// ── Channels ────────────────────────────────────────────────────────────────

interface ChannelValues {
  middleLine: ToggleLineValue;
  extendLeft: boolean;
  extendRight: boolean;
  showBackground: boolean;
  priceLabels: boolean;
}

/**
 * Two channel lines (p0–p1, q0–q1, unextended), with background, middle line,
 * extensions and price labels shared by flat top/bottom and disjoint channels.
 */
function channel(
  geo: ExtraGeometry,
  o: ChannelValues,
  d: DrawingLine,
  g: GeoCtx,
  first: [Pt, Pt],
  second: [Pt, Pt],
  prices: [number, number, number, number],
) {
  const [p0, p1] = extendSegment(first[0], first[1], o.extendLeft, o.extendRight, g);
  const [q0, q1] = extendSegment(second[0], second[1], o.extendLeft, o.extendRight, g);
  if (o.showBackground) {
    geo.fills.push({ pts: [p0, p1, q1, q0], alpha: fillAlpha(d, 0.12) });
  }
  geo.strokes.push({ pts: [p0, p1] }, { pts: [q0, q1] });
  if (o.middleLine.enabled) {
    const [m0, m1] = extendSegment(
      mid(first[0], second[0]),
      mid(first[1], second[1]),
      o.extendLeft,
      o.extendRight,
      g,
    );
    geo.strokes.push({
      pts: [m0, m1],
      color: o.middleLine.color,
      width: o.middleLine.width,
      style: o.middleLine.style,
    });
  }
  if (o.priceLabels) {
    const startLeft = first[0].x <= first[1].x;
    geo.texts.push(
      sideLabel(first[0], startLeft, g.price(prices[0]), d.color),
      sideLabel(first[1], !startLeft, g.price(prices[1]), d.color),
      sideLabel(second[0], startLeft, g.price(prices[2]), d.color),
      sideLabel(second[1], !startLeft, g.price(prices[3]), d.color),
    );
  }
}

export function flatTopBottom(
  { a, b, c }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = FLAT_TOP_BOTTOM_OPTIONS.read(d);
  const y = c?.y ?? b.y;
  const geo = empty();
  const flatA = { x: a.x, y };
  const flatB = { x: b.x, y };
  const flat = d.price3 ?? d.price2 ?? d.price;
  channel(
    geo,
    o,
    d,
    g,
    [a, b],
    [flatA, flatB],
    [d.price, d.price2 ?? d.price, flat, flat],
  );
  geo.handles = [...anchorHandles({ a, b, c: null }), h(flatB, null, 'price3')];

  return geo;
}

export function disjointChannel(
  { a, b, c }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = DISJOINT_CHANNEL_OPTIONS.read(d);
  const geo = empty();
  const startY = c?.y ?? a.y;
  const second: [Pt, Pt] = [
    { x: a.x, y: startY },
    { x: b.x, y: startY - (b.y - a.y) },
  ];
  const start = d.price3 ?? d.price;
  channel(geo, o, d, g, [a, b], second, [
    d.price,
    d.price2 ?? d.price,
    start,
    start - ((d.price2 ?? d.price) - d.price),
  ]);
  geo.handles = [...anchorHandles({ a, b, c: null }), h(second[0], null, 'price3')];

  return geo;
}

// ── Prediction & measurement ────────────────────────────────────────────────

interface RangeValues {
  border: ToggleLineValue;
  showBackground: boolean;
  labelBackground: ToggleLineValue;
  labelTextColor: ColorValue;
  extendLeft?: boolean;
  extendRight?: boolean;
  extendTop?: boolean;
  extendBottom?: boolean;
  showPriceChange?: boolean;
  showPercent?: boolean;
  showTicks?: boolean;
  showBars?: boolean;
  showTimeSpan?: boolean;
  showVolume?: boolean;
}

const RANGE_OPTIONS = {
  date: DATE_RANGE_OPTIONS,
  price: PRICE_RANGE_OPTIONS,
  both: DATE_PRICE_RANGE_OPTIONS,
} as const;

/** Stats rows a range prints with its options. */
export function rangeLabelLines(
  kind: 'date' | 'price' | 'both',
  o: RangeValues,
  d: DrawingLine,
  g: GeoCtx,
): string[] {
  return [
    kind !== 'date'
      ? priceLine(d, g, {
          change: o.showPriceChange ?? true,
          percent: o.showPercent ?? true,
          ticks: o.showTicks ?? false,
        })
      : '',
    kind !== 'price'
      ? timeLine(d, g, { bars: o.showBars ?? true, span: o.showTimeSpan ?? true })
      : '',
    kind !== 'price' && o.showVolume ? volumeLine(d, g) : '',
  ].filter(Boolean);
}

export function range(kind: 'date' | 'price' | 'both') {
  return ({ a, b }: Anchors, d: DrawingLine, g: GeoCtx): ExtraGeometry | null => {
    if (!a || !b) {
      return null;
    }
    const o: RangeValues = RANGE_OPTIONS[kind].read(d);
    const geo = empty();
    const left = o.extendLeft ? -20 : Math.min(a.x, b.x);
    const right = o.extendRight ? g.width + 20 : Math.max(a.x, b.x);
    const top = o.extendTop ? -20 : Math.min(a.y, b.y);
    const bottom = o.extendBottom ? g.height + 20 : Math.max(a.y, b.y);
    const extended = o.extendLeft || o.extendRight || o.extendTop || o.extendBottom;
    const area = extended
      ? [
          { x: left, y: top },
          { x: right, y: top },
          { x: right, y: bottom },
          { x: left, y: bottom },
        ]
      : box(a, b);
    if (o.showBackground) {
      geo.fills.push({ pts: area, alpha: fillAlpha(d, 0.16) });
    }
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    if (kind !== 'price') {
      const vertical = o.extendTop || o.extendBottom;
      const [y1, y2] = vertical ? [top, bottom] : [a.y, b.y];
      geo.strokes.push(
        {
          pts: [
            { x: a.x, y: y1 },
            { x: a.x, y: y2 },
          ],
          width: 1,
        },
        {
          pts: [
            { x: b.x, y: y1 },
            { x: b.x, y: y2 },
          ],
          width: 1,
        },
        {
          pts: [
            { x: a.x, y: midY },
            { x: b.x, y: midY },
          ],
          arrowEnd: true,
        },
      );
    }
    if (kind !== 'date') {
      const horizontal = o.extendLeft || o.extendRight;
      const [x1, x2] = horizontal ? [left, right] : [a.x, b.x];
      geo.strokes.push(
        {
          pts: [
            { x: x1, y: a.y },
            { x: x2, y: a.y },
          ],
          width: 1,
        },
        {
          pts: [
            { x: x1, y: b.y },
            { x: x2, y: b.y },
          ],
          width: 1,
        },
        {
          pts: [
            { x: midX, y: a.y },
            { x: midX, y: b.y },
          ],
          arrowEnd: true,
        },
      );
    }
    if (o.border.enabled) {
      geo.strokes.push({
        pts: area,
        closed: true,
        color: o.border.color,
        width: o.border.width,
        style: o.border.style,
      });
    }
    const lines = rangeLabelLines(kind, o, d, g);
    if (lines.length) {
      const below = b.y >= a.y;
      geo.texts.push({
        x: midX,
        y:
          Math.max(a.y, b.y) * (below ? 1 : 0) +
          Math.min(a.y, b.y) * (below ? 0 : 1) +
          (below ? 8 : -8),
        text: lines.join('\n'),
        align: 'center',
        baseline: below ? 'top' : 'bottom',
        box: o.labelBackground.enabled ? o.labelBackground.color : d.color,
        color: o.labelTextColor.color,
      });
    }
    geo.handles = anchorHandles({ a, b, c: null });

    return geo;
  };
}

// ── Forecasting ─────────────────────────────────────────────────────────────

export type ForecastOutcome = 'success' | 'failure' | 'pending';

/**
 * TradingView forecast evaluation: success once a bar after the source reaches
 * the target price by the target time, failure when the target time passes
 * without that, pending while the target time has no data yet.
 */
export function forecastOutcome(d: DrawingLine, g: GeoCtx): ForecastOutcome {
  if (d.time == null || d.time2 == null || d.price2 == null) {
    return 'pending';
  }
  const start = Math.min(d.time, d.time2);
  const end = Math.max(d.time, d.time2);
  const rising = d.price2 >= d.price;
  for (const bar of g.candles(start, Infinity)) {
    if (bar.time <= start) {
      continue;
    }
    if (bar.time > end) {
      return 'failure';
    }
    if (rising ? bar.high >= d.price2 : bar.low <= d.price2) {
      return 'success';
    }
  }

  return 'pending';
}

export function forecast(
  { a, b }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = FORECAST_OPTIONS.read(d);
  const geo = empty();
  const rising = (d.price2 ?? d.price) >= d.price;
  const status: ForecastOutcome =
    o.colorBy === 'outcome' ? forecastOutcome(d, g) : rising ? 'success' : 'failure';
  const tone =
    status === 'success'
      ? o.successColor.color
      : status === 'failure'
        ? o.failureColor.color
        : o.targetColor.color;
  if (o.showBackground) {
    geo.fills.push({
      pts: box(a, b),
      color: o.background.color,
      alpha: o.background.opacity,
    });
  }
  geo.strokes.push(
    { pts: [a, { x: b.x, y: a.y }], style: 'dashed', alpha: 0.5, width: 1 },
    { pts: [a, b], arrowEnd: true },
    {
      pts: circle(a, 4),
      closed: true,
      width: 1.5,
      ...(o.sourceColor.enabled ? { color: o.sourceColor.color } : {}),
    },
    { pts: circle(b, 4), closed: true, width: 1.5, color: tone },
  );
  if (o.showLabel) {
    const lines = [
      priceLine(d, g, { change: true, percent: true, ticks: false }),
      timeLine(d, g, { bars: true, span: true }),
    ];
    geo.texts.push({
      x: b.x,
      y: b.y + (rising ? -10 : 10),
      text: lines.join('\n'),
      align: 'center',
      baseline: rising ? 'bottom' : 'top',
      box: tone,
      color: o.labelTextColor.color,
    });
  }
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

export function projection(
  { a, b, c }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = PROJECTION_OPTIONS.read(d);
  const third = c ?? b;
  const geo = empty();
  const leg = (d.price2 ?? d.price) - d.price;
  const tone = leg >= 0 ? o.upColor : o.downColor;
  geo.fills.push(
    o.colorByDirection
      ? { pts: [a, b, third], color: tone.color, alpha: tone.opacity }
      : { pts: [a, b, third], alpha: fillAlpha(d, 0.12) },
  );
  if (o.showBorder) {
    geo.strokes.push(
      { pts: [a, b] },
      { pts: [b, third] },
      { pts: [a, third], style: 'dashed', alpha: 0.6, width: 1 },
    );
  }
  if (o.showLabels) {
    const retrace = (d.price3 ?? d.price2 ?? d.price) - (d.price2 ?? d.price);
    const ratio = leg !== 0 ? Math.abs(retrace / leg) * 100 : 0;
    geo.texts.push(
      {
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2 - 6,
        text: g.distance(Math.abs(leg)),
        align: 'center',
        baseline: 'bottom',
        size: 10,
      },
      {
        x: third.x,
        y: third.y + (third.y >= b.y ? 8 : -8),
        text: `${ratio.toFixed(1)}%`,
        align: 'center',
        baseline: third.y >= b.y ? 'top' : 'bottom',
        box: d.color,
        color: labelTextColor(d.color),
      },
    );
  }
  geo.handles = anchorHandles({ a, b, c });

  return geo;
}

/**
 * Copies the candles between the first two anchors so the first plotted close
 * starts at C. Mirrored reverses time, flipped inverts prices around that close.
 */
export function barsPattern(
  { a, b, c }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b || d.time == null || d.time2 == null) {
    return null;
  }
  const o = BARS_PATTERN_OPTIONS.read(d);
  const geo = empty();
  const source = g
    .candles(Math.min(d.time, d.time2), Math.max(d.time, d.time2))
    .slice(0, MAX_PATTERN_BARS);
  const ordered = o.mirrored ? [...source].reverse() : source;
  geo.strokes.push({ pts: [a, b], style: 'dashed', alpha: 0.45, width: 1 });
  const target = c ?? b;
  const first = ordered[0];
  const baseY = first ? g.priceToY(first.close) : null;
  if (first && baseY != null) {
    const dy = target.y - baseY;
    const spacing =
      source.length > 1
        ? Math.abs(source[source.length - 1]!.x - source[0]!.x) / (source.length - 1)
        : 6;
    const half = Math.max(0.5, spacing * 0.35);
    const xOf = (bar: GeoCandle) => target.x + Math.abs(bar.x - first.x);
    const yOf = (price: number) => {
      const y = g.priceToY(price);
      if (y == null) {
        return null;
      }

      return (o.flipped ? 2 * baseY - y : y) + dy;
    };
    if (o.mode.startsWith('line-')) {
      const key = o.mode.slice(5) as 'open' | 'high' | 'low' | 'close';
      const pts: Pt[] = [];
      for (const bar of ordered) {
        const y = yOf(bar[key]);
        if (y != null) {
          pts.push({ x: xOf(bar), y });
        }
      }
      geo.strokes.push({ pts });
    } else {
      for (const bar of ordered) {
        const yHigh = yOf(bar.high);
        const yLow = yOf(bar.low);
        const yOpen = yOf(bar.open);
        const yClose = yOf(bar.close);
        if (yHigh == null || yLow == null || yOpen == null || yClose == null) {
          continue;
        }
        const x = xOf(bar);
        if (o.mode === 'hl-bars') {
          geo.strokes.push({
            pts: [
              { x, y: yHigh },
              { x, y: yLow },
            ],
          });
          continue;
        }
        if (o.mode === 'oc-bars') {
          geo.strokes.push({
            pts: [
              { x, y: yOpen },
              { x, y: yClose },
            ],
          });
          continue;
        }
        geo.strokes.push({
          pts: [
            { x, y: yHigh },
            { x, y: yLow },
          ],
          width: 1,
          alpha: 0.8,
        });
        const top = Math.min(yOpen, yClose);
        const bottom = Math.max(yOpen, yClose);
        // Rising as drawn: time reversal swaps which end is the open.
        const rising = o.mirrored ? yOpen <= yClose : yClose <= yOpen;
        geo.fills.push({
          pts: [
            { x: x - half, y: top },
            { x: x + half, y: top },
            { x: x + half, y: Math.max(bottom, top + 1) },
            { x: x - half, y: Math.max(bottom, top + 1) },
          ],
          alpha: rising ? fillAlpha(d, 0.35) * 0.6 : fillAlpha(d, 0.35),
        });
      }
    }
  }
  geo.handles = anchorHandles({ a, b, c });

  return geo;
}

export const LINES_RANGES_TOOLS: ExtraToolSpecs<LinesRangesToolType> = {
  'info-line': { points: 2, color: BLUE, geometry: infoLine },
  'trend-angle': { points: 2, color: BLUE, geometry: trendAngle },
  'horizontal-ray': { points: 1, color: '#f0b90b', geometry: horizontalRay },
  'cross-line': { points: 1, color: BLUE, geometry: crossLine },
  'flat-top-bottom': { points: 3, color: '#ff9800', fill: 0.12, geometry: flatTopBottom },
  'disjoint-channel': {
    points: 3,
    color: '#ff9800',
    fill: 0.12,
    geometry: disjointChannel,
  },
  'date-range': { points: 2, color: BLUE, fill: 0.16, geometry: range('date') },
  'price-range': { points: 2, color: BLUE, fill: 0.16, geometry: range('price') },
  'date-price-range': { points: 2, color: BLUE, fill: 0.16, geometry: range('both') },
  forecast: { points: 2, color: BLUE, geometry: forecast },
  projection: { points: 3, color: BLUE, fill: 0.12, geometry: projection },
  'bars-pattern': { points: 3, color: BLUE, fill: 0.35, geometry: barsPattern },
};
