import type { DrawingLine } from '../../../../pages/trading/constants.ts';
import type { Pt } from '../geometry.ts';
import {
  add,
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
  scale,
  sub,
  type Anchors,
  type ExtraGeometry,
  type ExtraToolSpecs,
  type GeoCandle,
  type GeoCtx,
  type GeoStroke,
} from './common.ts';
import type { LineValue, ToggleLineValue, ToolLevel } from './options.ts';
import {
  CYCLIC_LINES_OPTIONS,
  GANN_BOX_OPTIONS,
  GANN_FAN_OPTIONS,
  GANN_SQUARE_OPTIONS,
  INSIDE_PITCHFORK_OPTIONS,
  MODIFIED_SCHIFF_PITCHFORK_OPTIONS,
  PITCHFORK_OPTIONS,
  REGRESSION_TREND_OPTIONS,
  SCHIFF_PITCHFORK_OPTIONS,
  TIME_CYCLES_OPTIONS,
  type GannPitchforkToolType,
  type PitchforkVariant,
} from './settings/gann-pitchfork.settings.ts';

/**
 * Gann, pitchfork and cycle lane: pitchforks, regression trend, Gann and cycles.
 * Every tool reads its options (settings/gann-pitchfork.settings.ts); a drawing
 * without stored options renders exactly as it did before options existed:
 * strokes that followed the drawing colour/width/pattern read those drawing
 * values until their option is stored (withDrawingFallbacks), so the settings
 * dialog shows what is rendered.
 */

/** True when the drawing stores `key` (not merely the schema default). */
function stored(d: DrawingLine, key: string): boolean {
  const options = d.toolOptions;

  return !!options && typeof options === 'object' && Object.hasOwn(options, key);
}

const lineStroke = (line: LineValue): Pick<GeoStroke, 'color' | 'width' | 'style'> => ({
  color: line.color,
  width: line.width,
  style: line.style,
});

const enabledLevels = (levels: readonly ToolLevel[]) =>
  levels.filter((level) => level.enabled);

const sortLevels = (levels: readonly ToolLevel[]) =>
  [...levels].sort((p, q) => p.value - q.value);

const levelText = (value: number) => String(Number(value.toFixed(4)));

// ── Regression trend ────────────────────────────────────────────────────────

export interface RegressionStats {
  slope: number;
  intercept: number;
  /** Population standard deviation of the residuals. */
  deviation: number;
  /** Pearson correlation of the values with their bar index (0 when flat). */
  pearsonR: number;
}

/** Least-squares fit of `values` against their bar index 0…n−1. */
export function regressionStats(values: readonly number[]): RegressionStats {
  const n = values.length;
  const meanX = (n - 1) / 2;
  const meanY = n ? values.reduce((sum, value) => sum + value, 0) / n : 0;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  values.forEach((value, i) => {
    sxy += (i - meanX) * (value - meanY);
    sxx += (i - meanX) ** 2;
    syy += (value - meanY) ** 2;
  });
  const slope = sxx ? sxy / sxx : 0;
  const intercept = meanY - slope * meanX;
  const deviation = n
    ? Math.sqrt(
        values.reduce(
          (sum, value, i) => sum + (value - (intercept + slope * i)) ** 2,
          0,
        ) / n,
      )
    : 0;
  const pearsonR = sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;

  return { slope, intercept, deviation, pearsonR };
}

type RegressionSource = ReturnType<typeof REGRESSION_TREND_OPTIONS.read>['source'];

export function sourceValue(candle: GeoCandle, source: RegressionSource): number {
  switch (source) {
    case 'open':
      return candle.open;
    case 'high':
      return candle.high;
    case 'low':
      return candle.low;
    case 'hl2':
      return (candle.high + candle.low) / 2;
    case 'hlc3':
      return (candle.high + candle.low + candle.close) / 3;
    case 'ohlc4':
      return (candle.open + candle.high + candle.low + candle.close) / 4;
    case 'close':
      return candle.close;
  }
}

/** Optional left/right extension of a two-point segment beyond the pane. */
function extendSegment(
  [p0, p1]: [Pt, Pt],
  left: boolean,
  right: boolean,
  g: GeoCtx,
): [Pt, Pt] {
  return [left ? far(p0, sub(p0, p1), g) : p0, right ? far(p1, sub(p1, p0), g) : p1];
}

/** Unstored values already follow the drawing (see withDrawingFallbacks). */
const toggleStroke = (value: ToggleLineValue): Partial<GeoStroke> | null =>
  value.enabled ? lineStroke(value) : null;

export function regressionTrend(
  { a, b }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b || d.time == null || d.time2 == null) {
    return null;
  }
  const o = REGRESSION_TREND_OPTIONS.read(d);
  const from = Math.min(d.time, d.time2);
  const to = Math.max(d.time, d.time2);
  const bars =
    o.source === 'close'
      ? g.closes(from, to)
      : g
          .candles(from, to)
          .map((candle) => ({ x: candle.x, value: sourceValue(candle, o.source) }));
  const geo = empty();
  if (bars.length < 2) {
    geo.strokes.push({ pts: [a, b], style: 'dashed' });
    geo.handles = anchorHandles({ a, b, c: null });

    return geo;
  }
  const n = bars.length;
  const { slope, intercept, deviation, pearsonR } = regressionStats(
    bars.map((bar) => bar.value),
  );
  const startX = bars[0]!.x;
  const endX = bars[n - 1]!.x;
  const line = (offset: number): [Pt, Pt] | null => {
    const y1 = g.priceToY(intercept + offset);
    const y2 = g.priceToY(intercept + slope * (n - 1) + offset);

    return y1 == null || y2 == null
      ? null
      : [
          { x: startX, y: y1 },
          { x: endX, y: y2 },
        ];
  };
  const center = line(0);
  const upper = o.useUpperDeviation ? line(deviation * o.upperDeviation) : undefined;
  const lower = o.useLowerDeviation ? line(-deviation * o.lowerDeviation) : undefined;
  if (!center || upper === null || lower === null) {
    return null;
  }
  const extend = (segment: [Pt, Pt]) =>
    extendSegment(segment, o.extendLeft, o.extendRight, g);
  const top = extend(upper ?? center);
  const bottom = extend(lower ?? center);
  if (o.background && (upper || lower)) {
    geo.fills.push({
      pts: [top[0], top[1], bottom[1], bottom[0]],
      alpha: fillAlpha(d, 0.08),
    });
  }
  const base = toggleStroke(o.baseLine);
  if (base) {
    geo.strokes.push({ pts: extend(center), ...base });
  }
  const up = upper && toggleStroke(o.upLine);
  if (up) {
    geo.strokes.push({ pts: top, ...up });
  }
  const down = lower && toggleStroke(o.downLine);
  if (down) {
    geo.strokes.push({ pts: bottom, ...down });
  }
  if (o.pearsonsR) {
    const anchor = (lower ?? center)[0];
    geo.texts.push({
      x: anchor.x,
      y: anchor.y + 4,
      text: pearsonR.toFixed(4),
      color: o.downLine.color,
      align: 'left',
      baseline: 'top',
      size: 11,
    });
  }
  const forward = d.time <= d.time2;
  geo.handles = [
    h(forward ? center[0] : center[1], 'time', null),
    h(forward ? center[1] : center[0], 'time2', null),
  ];

  return geo;
}

// ── Pitchforks ──────────────────────────────────────────────────────────────

const PITCHFORK_OPTIONS_BY_VARIANT = {
  andrews: PITCHFORK_OPTIONS,
  schiff: SCHIFF_PITCHFORK_OPTIONS,
  modified: MODIFIED_SCHIFF_PITCHFORK_OPTIONS,
  inside: INSIDE_PITCHFORK_OPTIONS,
} as const;

/** Handle start of the median line for a pitchfork variant. */
export function pitchforkOrigin(variant: PitchforkVariant, a: Pt, b: Pt): Pt {
  if (variant === 'andrews' || variant === 'inside') {
    return a;
  }

  return variant === 'schiff' ? { x: a.x, y: (a.y + b.y) / 2 } : mid(a, b);
}

/**
 * `kind` is the stored type's own variant (the Style default); the Style
 * option can switch between the four variants since all share three anchors.
 */
export function pitchfork(kind: PitchforkVariant) {
  const definition = PITCHFORK_OPTIONS_BY_VARIANT[kind];

  return ({ a, b, c }: Anchors, d: DrawingLine, g: GeoCtx): ExtraGeometry | null => {
    if (!a || !b) {
      return null;
    }
    const o = definition.read(d);
    const variant = o.variant;
    const third = c ?? b;
    const geo = empty();
    const origin = pitchforkOrigin(variant, a, b);
    const median = mid(b, third);
    const direction = sub(median, origin);
    if (len(direction) < 1) {
      geo.strokes.push({ pts: [a, b] });
      geo.handles = anchorHandles({ a, b, c });

      return geo;
    }
    const ends = (start: Pt): [Pt, Pt] => [
      o.extendBackward ? far(start, scale(direction, -1), g) : start,
      o.extendLines ? far(start, direction, g) : add(start, direction),
    ];
    // Level v starts on the b–c line, v times the tine's offset from the median.
    const at = (tine: Pt, value: number) =>
      value === 1
        ? tine
        : value === 0
          ? median
          : add(median, scale(sub(tine, median), value));
    const explicitLevels = stored(d, 'levels');
    const active = enabledLevels(o.levels).filter((level) => level.value > 0);
    if (o.background) {
      const alpha = fillAlpha(d, 0.08);
      if (!explicitLevels) {
        const [upperStart, upperEnd] = ends(b);
        const [lowerStart, lowerEnd] = ends(third);
        geo.fills.push({ pts: [upperStart, upperEnd, lowerEnd, lowerStart], alpha });
      } else {
        const zones = sortLevels(active);
        for (const tine of [b, third]) {
          zones.forEach((level, i) => {
            const [innerStart, innerEnd] = ends(at(tine, zones[i - 1]?.value ?? 0));
            const [outerStart, outerEnd] = ends(at(tine, level.value));
            geo.fills.push({
              pts: [innerStart, innerEnd, outerEnd, outerStart],
              color: level.color,
              alpha,
            });
          });
        }
      }
    }
    if (variant === 'schiff' || variant === 'modified') {
      geo.strokes.push({ pts: [a, origin], style: 'dashed', alpha: 0.6 });
    }
    if (variant === 'inside') {
      // Inside lines halfway between the median and each tine.
      for (const tine of [b, third]) {
        geo.strokes.push({
          pts: ends(mid(tine, median)),
          style: 'dashed',
          alpha: 0.8,
          width: 1,
        });
      }
    }
    const medianLine = toggleStroke(o.median);
    if (medianLine) {
      geo.strokes.push({ pts: ends(origin), ...medianLine });
    }
    for (const level of active) {
      for (const tine of [b, third]) {
        geo.strokes.push({ pts: ends(at(tine, level.value)), color: level.color });
      }
    }
    const reach = Math.max(1, ...active.map((level) => level.value));
    geo.strokes.push({ pts: [at(b, reach), at(third, reach)], alpha: 0.7 });
    geo.handles = anchorHandles({ a, b, c });

    return geo;
  };
}

// ── Gann ────────────────────────────────────────────────────────────────────

export function gannBox({ a, b }: Anchors, d: DrawingLine): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = GANN_BOX_OPTIONS.read(d);
  const geo = empty();
  const ratio = (value: number) => (o.reverse ? 1 - value : value);
  const xAt = (value: number) => a.x + (b.x - a.x) * ratio(value);
  const yAt = (value: number) => a.y + (b.y - a.y) * ratio(value);
  const prices = enabledLevels(o.priceLevels);
  const times = enabledLevels(o.timeLevels);
  if (o.background) {
    const alpha = fillAlpha(d, 0.06);
    if (o.zoneBackground) {
      const zones = sortLevels(prices);
      zones.slice(1).forEach((level, i) => {
        const y0 = yAt(zones[i]!.value);
        const y1 = yAt(level.value);
        geo.fills.push({
          pts: [
            { x: a.x, y: y0 },
            { x: b.x, y: y0 },
            { x: b.x, y: y1 },
            { x: a.x, y: y1 },
          ],
          color: level.color,
          alpha,
        });
      });
    } else {
      geo.fills.push({ pts: box(a, b), alpha });
    }
  }
  const left = Math.min(a.x, b.x);
  const right = Math.max(a.x, b.x);
  const top = Math.min(a.y, b.y);
  const bottom = Math.max(a.y, b.y);
  for (const level of times) {
    const x = xAt(level.value);
    const text = levelText(level.value);
    geo.strokes.push({
      pts: [
        { x, y: a.y },
        { x, y: b.y },
      ],
      color: level.color,
      width: 1,
    });
    if (o.labelsTop) {
      geo.texts.push({
        x,
        y: top - 3,
        text,
        color: level.color,
        align: 'center',
        baseline: 'bottom',
        size: 10,
      });
    }
    if (o.labelsBottom) {
      geo.texts.push({
        x,
        y: bottom + 3,
        text,
        color: level.color,
        align: 'center',
        baseline: 'top',
        size: 10,
      });
    }
  }
  for (const level of prices) {
    const y = yAt(level.value);
    const text = levelText(level.value);
    geo.strokes.push({
      pts: [
        { x: a.x, y },
        { x: b.x, y },
      ],
      color: level.color,
      width: 1,
    });
    if (o.labelsLeft) {
      geo.texts.push({
        x: left - 4,
        y,
        text,
        color: level.color,
        align: 'right',
        baseline: 'middle',
        size: 10,
      });
    }
    if (o.labelsRight) {
      geo.texts.push({
        x: right + 4,
        y,
        text,
        color: level.color,
        align: 'left',
        baseline: 'middle',
        size: 10,
      });
    }
  }
  if (o.angles) {
    for (const level of prices) {
      if (ratio(level.value) !== 0) {
        geo.strokes.push({
          pts: [a, { x: b.x, y: yAt(level.value) }],
          color: level.color,
          width: 1,
          alpha: 0.6,
        });
      }
    }
    for (const level of times) {
      if (ratio(level.value) !== 0) {
        geo.strokes.push({
          pts: [a, { x: xAt(level.value), y: b.y }],
          color: level.color,
          width: 1,
          alpha: 0.6,
        });
      }
    }
  }
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

export function gannSquare({ a, b }: Anchors, d: DrawingLine): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = GANN_SQUARE_OPTIONS.read(d);
  const geo = empty();
  // Reverse measures levels and arcs from the second corner.
  const [p, q] = o.reverse ? [b, a] : [a, b];
  if (o.background) {
    geo.fills.push({ pts: box(a, b), alpha: fillAlpha(d, 0.05) });
  }
  const left = Math.min(a.x, b.x);
  const top = Math.min(a.y, b.y);
  for (const level of enabledLevels(o.levels)) {
    const x = p.x + (q.x - p.x) * level.value;
    const y = p.y + (q.y - p.y) * level.value;
    const outer = level.value === 0 || level.value === 1;
    const color = level.color;
    geo.strokes.push({
      pts: [
        { x, y: a.y },
        { x, y: b.y },
      ],
      color,
      width: 1,
      alpha: outer ? 1 : 0.45,
    });
    geo.strokes.push({
      pts: [
        { x: a.x, y },
        { x: b.x, y },
      ],
      color,
      width: 1,
      alpha: outer ? 1 : 0.45,
    });
    if (o.labels) {
      const text = levelText(level.value);
      geo.texts.push(
        { x, y: top - 3, text, color, align: 'center', baseline: 'bottom', size: 10 },
        { x: left - 4, y, text, color, align: 'right', baseline: 'middle', size: 10 },
      );
    }
  }
  if (o.fans) {
    geo.strokes.push({ pts: [a, b], width: 1 });
    geo.strokes.push({
      pts: [
        { x: a.x, y: b.y },
        { x: b.x, y: a.y },
      ],
      width: 1,
    });
  }
  if (o.arcs) {
    const rx = Math.abs(q.x - p.x);
    const ry = Math.abs(q.y - p.y);
    const sx = Math.sign(q.x - p.x) || 1;
    const sy = Math.sign(q.y - p.y) || 1;
    geo.strokes.push({
      pts: circle({ x: p.x, y: p.y }, rx, ry, 0, Math.PI / 2).map((point) => ({
        x: p.x + (point.x - p.x) * sx,
        y: p.y + (point.y - p.y) * sy,
      })),
      width: 1,
      alpha: 0.7,
    });
  }
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

/** "price/time" label of a fan ratio: 0.125 → 1/8, 1 → 1/1, 8 → 8/1. */
export function gannRatioLabel(ratio: number): string {
  const round = (value: number) => String(Number(value.toFixed(2)));

  return ratio >= 1 ? `${round(ratio)}/1` : `1/${round(1 / ratio)}`;
}

export function gannFan(
  { a, b }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = GANN_FAN_OPTIONS.read(d);
  const geo = empty();
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const fan = enabledLevels(o.angles).filter((level) => level.value > 0);
  const direction = (ratio: number) => ({ x: dx, y: dy * ratio });
  if (o.background && o.backgroundOpacity > 0) {
    const sorted = sortLevels(fan);
    sorted.slice(1).forEach((level, i) => {
      geo.fills.push({
        pts: [
          a,
          far(a, direction(sorted[i]!.value), g),
          far(a, direction(level.value), g),
        ],
        color: level.color,
        alpha: o.backgroundOpacity / 100,
      });
    });
  }
  for (const level of fan) {
    const ratio = level.value;
    geo.strokes.push({
      pts: [a, far(a, direction(ratio), g)],
      color: level.color,
      width: ratio === 1 ? 1.5 : 1,
    });
    if (o.labels) {
      const label = add(
        a,
        ratio <= 1 ? { x: dx, y: dy * ratio } : { x: dx / ratio, y: dy },
      );
      geo.texts.push({
        x: label.x + 4,
        y: label.y,
        text: gannRatioLabel(ratio),
        color: level.color,
        align: 'left',
        baseline: 'middle',
        size: 10,
      });
    }
  }
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

// ── Cycles ──────────────────────────────────────────────────────────────────

/** Unstored cycle lines read width 1 in the drawing colour/pattern. */
const cycleStroke = (line: LineValue): Partial<GeoStroke> => lineStroke(line);

/** Upper bound on repeated cycle strokes per drawing (pane width / 2 px). */
export const MAX_CYCLES = 1000;

/**
 * Inclusive range of k for which x0 + unit·k falls in [from, to], capped at
 * MAX_CYCLES entries so far-away anchors or tiny spacing never loop unbounded.
 */
export function visibleCycles(
  x0: number,
  unit: number,
  from: number,
  to: number,
  minK = -Infinity,
): [number, number] {
  if (!Number.isFinite(x0) || !Number.isFinite(unit) || unit === 0) {
    return [0, -1];
  }
  const k1 = (from - x0) / unit;
  const k2 = (to - x0) / unit;
  const lo = Math.max(minK, Math.ceil(Math.min(k1, k2)));
  const hi = Math.floor(Math.max(k1, k2));

  return [lo, Math.min(hi, lo + MAX_CYCLES - 1)];
}

export function cyclicLines(
  { a, b }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const style = cycleStroke(CYCLIC_LINES_OPTIONS.read(d).cycleLine);
  const geo = empty();
  const unit = b.x - a.x;
  // Only the cycles inside the pane (k ≥ 0), whatever the anchor's distance.
  const [lo, hi] =
    Math.abs(unit) < 2
      ? ([0, 1] as const)
      : visibleCycles(a.x, unit, -20, g.width + 20, 0);
  for (let k = lo; k <= hi; k++) {
    const x = a.x + unit * k;
    if (x < -20 || x > g.width + 20) {
      continue;
    }
    geo.strokes.push({
      pts: [
        { x, y: -20 },
        { x, y: g.height + 20 },
      ],
      ...style,
      alpha: k ? 0.8 : 1,
    });
  }
  geo.handles = anchorHandles({ a, b: { x: b.x, y: a.y }, c: null }).map((handle, i) =>
    i === 1 ? { ...handle, priceKey: null } : handle,
  );

  return geo;
}

export function timeCycles(
  { a, b }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = TIME_CYCLES_OPTIONS.read(d);
  const style = cycleStroke(o.cycleLine);
  const geo = empty();
  const unit = Math.abs(b.x - a.x);
  if (unit < 2) {
    geo.handles = anchorHandles({ a, b, c: null });

    return geo;
  }
  const radius = unit / 2;
  const [first, last] = visibleCycles(a.x, unit, -unit, g.width + unit);
  for (let k = first; k <= last; k++) {
    const center = { x: a.x + unit * k + radius, y: a.y };
    const arc = circle(
      center,
      radius,
      Math.min(radius, Math.abs(b.y - a.y) || radius),
      Math.PI,
      Math.PI * 2,
    );
    geo.strokes.push({ pts: arc, ...style });
    if (o.background) {
      geo.fills.push({ pts: arc, alpha: fillAlpha(d, 0.06) });
    }
  }
  if (o.baseline) {
    geo.strokes.push({
      pts: [
        { x: -20, y: a.y },
        { x: g.width + 20, y: a.y },
      ],
      ...style,
      alpha: 0.4,
    });
  }
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

export function sineLine(
  { a, b }: Anchors,
  _d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const geo = empty();
  const half = b.x - a.x;
  if (Math.abs(half) < 2) {
    geo.strokes.push({ pts: [a, b] });
    geo.handles = anchorHandles({ a, b, c: null });

    return geo;
  }
  const center = (a.y + b.y) / 2;
  const amplitude = (a.y - b.y) / 2;
  const pts: Pt[] = [];
  for (let x = -10; x <= g.width + 10; x += 3) {
    pts.push({ x, y: center + amplitude * Math.cos((Math.PI * (x - a.x)) / half) });
  }
  geo.strokes.push({ pts });
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

export const GANN_PITCHFORK_TOOLS: ExtraToolSpecs<GannPitchforkToolType> = {
  'regression-trend': { points: 2, color: BLUE, fill: 0.08, geometry: regressionTrend },
  pitchfork: { points: 3, color: '#f23645', fill: 0.08, geometry: pitchfork('andrews') },
  'schiff-pitchfork': {
    points: 3,
    color: '#f23645',
    fill: 0.08,
    geometry: pitchfork('schiff'),
  },
  'modified-schiff-pitchfork': {
    points: 3,
    color: '#f23645',
    fill: 0.08,
    geometry: pitchfork('modified'),
  },
  'inside-pitchfork': {
    points: 3,
    color: '#f23645',
    fill: 0.08,
    geometry: pitchfork('inside'),
  },
  'gann-box': { points: 2, color: '#787b86', fill: 0.06, geometry: gannBox },
  'gann-square': { points: 2, color: '#787b86', fill: 0.05, geometry: gannSquare },
  'gann-fan': { points: 2, color: '#787b86', geometry: gannFan },
  'cyclic-lines': { points: 2, color: BLUE, geometry: cyclicLines },
  'time-cycles': { points: 2, color: BLUE, fill: 0.06, geometry: timeCycles },
  'sine-line': { points: 2, color: BLUE, geometry: sineLine },
};
