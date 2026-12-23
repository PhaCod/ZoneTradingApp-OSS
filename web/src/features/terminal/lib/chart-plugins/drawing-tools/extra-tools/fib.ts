import type { DrawingLine } from '../../../../pages/trading/constants.ts';
import type { Pt } from '../geometry.ts';
import {
  add,
  anchorHandles,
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
  type ExtraToolSpec,
  type ExtraToolSpecs,
  type GeoCtx,
  type GeoText,
} from './common.ts';
import type { ToolLevel } from './options.ts';
import {
  FIB_ARCS_OPTIONS,
  FIB_CHANNEL_OPTIONS,
  FIB_CIRCLES_OPTIONS,
  FIB_SPEED_FAN_OPTIONS,
  FIB_SPIRAL_OPTIONS,
  FIB_TIME_ZONE_OPTIONS,
  FIB_WEDGE_OPTIONS,
  type FibToolType,
} from './settings/fib.settings.ts';

/**
 * Fibonacci lane: channel, time zone, speed fan, circles, arcs, spiral and
 * wedge. Every tool reads its options through the accessors in
 * settings/fib.settings.ts; drawings stored before options existed read values
 * that reproduce their original rendering.
 */

type LevelFormat = 'values' | 'percents';

const enabled = (levels: readonly ToolLevel[]) => levels.filter((l) => l.enabled);

/** Enabled levels in ascending order (bands are filled between neighbours). */
const ascending = (levels: readonly ToolLevel[]) =>
  enabled(levels).sort((x, y) => x.value - y.value);

export function fibLevelText(value: number, format: LevelFormat = 'values'): string {
  return format === 'percents' ? `${Number((value * 100).toFixed(2))}%` : String(value);
}

const label = (
  at: Pt,
  text: string,
  color: string,
  align: GeoText['align'],
  baseline: GeoText['baseline'],
): GeoText => ({ x: at.x, y: at.y, text, color, align, baseline, size: 10 });

/** Closed ring between two radii, as one polygon (outer path, inner reversed). */
function ring(center: Pt, inner: number, outer: number, from?: number, to?: number) {
  const outside = circle(center, outer, outer, from, to);
  if (inner <= 0) {
    return from == null ? outside : [center, ...outside];
  }

  return [...outside, ...circle(center, inner, inner, from, to).reverse()];
}

// ── Fib channel ─────────────────────────────────────────────────────────────

export function fibChannel(
  { a, b, c }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = FIB_CHANNEL_OPTIONS.read(d);
  const geo = empty();
  const dy = (c?.y ?? a.y + 40) - a.y;
  const priceStep = d.price3 != null ? d.price3 - d.price : null;
  const position = (value: number) => (o.reverse ? 1 - value : value);
  const vertical = o.labelsVertical;
  const baseline =
    vertical === 'top' ? 'bottom' : vertical === 'bottom' ? 'top' : 'middle';
  const shiftY = vertical === 'top' ? -2 : vertical === 'bottom' ? 2 : 0;
  // Extend left/right are screen directions, like the built-in trend line.
  const aIsLeft = a.x <= b.x;
  const extendA = aIsLeft ? o.extendLeft : o.extendRight;
  const extendB = aIsLeft ? o.extendRight : o.extendLeft;
  for (const level of enabled(o.levels)) {
    const at = position(level.value);
    const from = { x: a.x, y: a.y + dy * at };
    const to = { x: b.x, y: b.y + dy * at };
    const start = extendA ? far(from, sub(from, to), g) : from;
    const end = extendB ? far(to, sub(to, from), g) : to;
    geo.strokes.push({
      pts: [start, end],
      color: level.color,
      width: o.levelsLine.width,
      style: o.levelsLine.style,
    });
    const right = o.labelsHorizontal === 'right';
    const parts = [
      o.showLabels ? fibLevelText(level.value, o.levelFormat) : '',
      o.showPrices && priceStep != null
        ? `(${g.price((right ? (d.price2 ?? d.price) : d.price) + priceStep * at)})`
        : '',
    ].filter(Boolean);
    if (parts.length) {
      const anchor = right ? to : from;
      geo.texts.push(
        label(
          { x: anchor.x + (right ? 4 : -4), y: anchor.y + shiftY },
          parts.join(' '),
          level.color,
          right ? 'left' : 'right',
          baseline,
        ),
      );
    }
  }
  if (o.background) {
    const band = (x: number, y: number) => [
      { x: a.x, y: a.y + dy * x },
      { x: b.x, y: b.y + dy * x },
      { x: b.x, y: b.y + dy * y },
      { x: a.x, y: a.y + dy * y },
    ];
    if (o.backgroundColors === 'single') {
      geo.fills.push({
        pts: [a, b, { x: b.x, y: b.y + dy }, { x: a.x, y: a.y + dy }],
        alpha: fillAlpha(d, 0.06),
      });
    } else {
      const levels = ascending(o.levels);
      levels.slice(1).forEach((level, i) => {
        geo.fills.push({
          pts: band(position(levels[i]!.value), position(level.value)),
          color: level.color,
          alpha: fillAlpha(d, 0.06),
        });
      });
    }
  }
  geo.handles = [
    ...anchorHandles({ a, b, c: null }),
    h({ x: a.x, y: a.y + dy }, null, 'price3'),
  ];

  return geo;
}

// ── Fib time zone ───────────────────────────────────────────────────────────

export function fibTimeZone(
  { a, b }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = FIB_TIME_ZONE_OPTIONS.read(d);
  const geo = empty();
  const unit = b.x - a.x;
  const xs: Array<{ x: number; color: string }> = [];
  for (const level of enabled(o.levels)) {
    const n = level.value;
    const x = a.x + n * unit;
    if ((Math.abs(unit) < 1 && Math.abs(n) > 1) || x < -g.width || x > g.width * 2) {
      continue;
    }
    xs.push({ x, color: level.color });
    geo.strokes.push({
      pts: [
        { x, y: -20 },
        { x, y: g.height + 20 },
      ],
      color: level.color,
      width: o.levelsLine.width,
      style: o.levelsLine.style,
    });
    if (o.showLabels) {
      const left = o.labelsHorizontal === 'left';
      const y =
        o.labelsVertical === 'top'
          ? 6
          : o.labelsVertical === 'bottom'
            ? g.height - 6
            : g.height / 2;
      geo.texts.push(
        label(
          { x: x + (left ? -3 : 3), y },
          String(n),
          level.color,
          left ? 'right' : 'left',
          o.labelsVertical === 'top'
            ? 'top'
            : o.labelsVertical === 'bottom'
              ? 'bottom'
              : 'middle',
        ),
      );
    }
  }
  if (o.background) {
    const sorted = [...xs].sort((x, y) => x.x - y.x);
    sorted.slice(1).forEach((zone, i) => {
      const x0 = sorted[i]!.x;
      geo.fills.push({
        pts: [
          { x: x0, y: -20 },
          { x: zone.x, y: -20 },
          { x: zone.x, y: g.height + 20 },
          { x: x0, y: g.height + 20 },
        ],
        color: o.backgroundColors === 'single' ? undefined : zone.color,
        alpha: fillAlpha(d, 0.08),
      });
    });
  }
  if (o.trendLine.enabled) {
    geo.strokes.push({
      pts: [a, b],
      color: o.trendLine.color,
      style: o.trendLine.style,
      alpha: 0.5,
      width: o.trendLine.width,
    });
  }
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

// ── Fib speed resistance fan ────────────────────────────────────────────────

export function fibSpeedFan(
  { a, b }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = FIB_SPEED_FAN_OPTIONS.read(d);
  const geo = empty();
  // Reverse mirrors the fan vertically inside the same box.
  const origin = o.reverse ? { x: a.x, y: b.y } : a;
  const end = o.reverse ? { x: b.x, y: a.y } : b;
  const line = { width: o.levelsLine.width, style: o.levelsLine.style };
  const grid = o.grid;
  geo.strokes.push({
    pts: [...box(a, b)],
    closed: true,
    color: grid.color,
    style: grid.style,
    alpha: 0.5,
    width: grid.width,
  });
  const prices = enabled(o.priceLevels);
  const times = enabled(o.timeLevels);
  const priceAt = (v: number) => ({ x: end.x, y: origin.y + (end.y - origin.y) * v });
  const timeAt = (v: number) => ({ x: origin.x + (end.x - origin.x) * v, y: end.y });
  if (grid.enabled) {
    const inner = (v: number) => v > 0 && v < 1;
    for (const level of prices.filter((l) => inner(l.value))) {
      const y = priceAt(level.value).y;
      geo.strokes.push({
        pts: [
          { x: a.x, y },
          { x: b.x, y },
        ],
        color: grid.color,
        style: grid.style,
        alpha: 0.5,
        width: grid.width,
      });
    }
    for (const level of times.filter((l) => inner(l.value))) {
      const x = timeAt(level.value).x;
      geo.strokes.push({
        pts: [
          { x, y: a.y },
          { x, y: b.y },
        ],
        color: grid.color,
        style: grid.style,
        alpha: 0.5,
        width: grid.width,
      });
    }
  }
  const text = (v: number) => fibLevelText(v, o.levelFormat);
  for (const level of prices) {
    const target = priceAt(level.value);
    geo.strokes.push({
      pts: [origin, far(origin, sub(target, origin), g)],
      color: level.color,
      ...line,
    });
    if (o.leftLabels) {
      geo.texts.push(
        label(
          { x: a.x - 4, y: target.y },
          text(level.value),
          level.color,
          'right',
          'middle',
        ),
      );
    }
    if (o.rightLabels) {
      geo.texts.push(
        label(
          { x: b.x + 4, y: target.y },
          text(level.value),
          level.color,
          'left',
          'middle',
        ),
      );
    }
  }
  // Time level 1 is the same a→b ray as price level 1.
  const diagonal = prices.some((level) => level.value === 1);
  for (const level of times) {
    const target = timeAt(level.value);
    if (!(level.value === 1 && diagonal)) {
      geo.strokes.push({
        pts: [origin, far(origin, sub(target, origin), g)],
        color: level.color,
        ...line,
        alpha: 0.6,
      });
    }
    if (o.topLabels) {
      geo.texts.push(
        label(
          { x: target.x, y: Math.min(a.y, b.y) - 4 },
          text(level.value),
          level.color,
          'center',
          'bottom',
        ),
      );
    }
    if (o.bottomLabels) {
      geo.texts.push(
        label(
          { x: target.x, y: Math.max(a.y, b.y) + 4 },
          text(level.value),
          level.color,
          'center',
          'top',
        ),
      );
    }
  }
  if (o.background) {
    if (o.backgroundColors === 'single') {
      geo.fills.push({
        pts: [origin, { x: end.x, y: origin.y }, end],
        alpha: fillAlpha(d, 0.05),
      });
    } else {
      const sorted = ascending(o.priceLevels);
      sorted.slice(1).forEach((level, i) => {
        geo.fills.push({
          pts: [origin, priceAt(sorted[i]!.value), priceAt(level.value)],
          color: level.color,
          alpha: fillAlpha(d, 0.05),
        });
      });
    }
  }
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

// ── Fib circles / arcs ──────────────────────────────────────────────────────

/** Background bands between neighbouring radii (the innermost is a disc). */
function radialBands(
  geo: ExtraGeometry,
  center: Pt,
  radius: number,
  levels: readonly ToolLevel[],
  single: boolean,
  alpha: number,
  from?: number,
  to?: number,
) {
  const sorted = ascending(levels).filter((l) => l.value > 0);
  if (single) {
    const outer = sorted.at(-1);
    if (outer) {
      geo.fills.push({ pts: ring(center, 0, radius * outer.value, from, to), alpha });
    }

    return;
  }
  sorted.forEach((level, i) => {
    const inner = i ? radius * sorted[i - 1]!.value : 0;
    geo.fills.push({
      pts: ring(center, inner, radius * level.value, from, to),
      color: level.color,
      alpha,
    });
  });
}

export function fibCircles({ a, b }: Anchors, d: DrawingLine): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = FIB_CIRCLES_OPTIONS.read(d);
  const geo = empty();
  const center = mid(a, b);
  const radius = len(sub(b, a)) / 2;
  for (const level of enabled(o.levels)) {
    const r = Math.abs(radius * level.value);
    geo.strokes.push({
      pts: circle(center, r),
      color: level.color,
      width: o.levelsLine.width,
      style: o.levelsLine.style,
    });
    if (o.showLabels) {
      geo.texts.push(
        label(
          { x: center.x + r + 3, y: center.y },
          fibLevelText(level.value, o.levelFormat),
          level.color,
          'left',
          'middle',
        ),
      );
    }
  }
  if (o.background) {
    radialBands(
      geo,
      center,
      radius,
      o.levels,
      o.backgroundColors === 'single',
      fillAlpha(d, 0.08),
    );
  }
  if (o.trendLine.enabled) {
    geo.strokes.push({
      pts: [a, b],
      color: o.trendLine.color,
      style: o.trendLine.style,
      alpha: 0.6,
      width: o.trendLine.width,
    });
  }
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

export function fibArcs({ a, b }: Anchors, d: DrawingLine): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = FIB_ARCS_OPTIONS.read(d);
  const geo = empty();
  const radius = len(sub(a, b));
  const direction = Math.atan2(a.y - b.y, a.x - b.x);
  const from = o.fullCircles ? undefined : direction - Math.PI / 2;
  const to = o.fullCircles ? undefined : direction + Math.PI / 2;
  for (const level of enabled(o.levels)) {
    const r = Math.abs(radius * level.value);
    geo.strokes.push({
      pts: circle(b, r, r, from, to),
      color: level.color,
      width: o.levelsLine.width,
      style: o.levelsLine.style,
    });
    if (o.showLabels) {
      const at = add(
        b,
        scale({ x: Math.cos(direction), y: Math.sin(direction) }, radius * level.value),
      );
      geo.texts.push(
        label(
          { x: at.x, y: at.y - 4 },
          fibLevelText(level.value, o.levelFormat),
          level.color,
          'center',
          'bottom',
        ),
      );
    }
  }
  if (o.background) {
    radialBands(
      geo,
      b,
      radius,
      o.levels,
      o.backgroundColors === 'single',
      fillAlpha(d, 0.08),
      from,
      to,
    );
  }
  if (o.trendLine.enabled) {
    geo.strokes.push({
      pts: [a, b],
      color: o.trendLine.color,
      style: o.trendLine.style,
      alpha: 0.6,
      width: o.trendLine.width,
    });
  }
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

// ── Fib spiral / wedge ──────────────────────────────────────────────────────

const PHI = (1 + Math.sqrt(5)) / 2;

export function fibSpiral(
  { a, b }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = FIB_SPIRAL_OPTIONS.read(d);
  const geo = empty();
  const r0 = len(sub(b, a));
  if (o.trendLine.enabled) {
    geo.strokes.push({
      pts: [a, b],
      color: o.trendLine.color,
      style: o.trendLine.style,
      alpha: 0.6,
      width: o.trendLine.width,
    });
  }
  if (r0 >= 1) {
    const theta0 = Math.atan2(b.y - a.y, b.x - a.x);
    const quarter = Math.PI / 2;
    const maxR = (g.width + g.height) * 2;
    const turnsOut = (quarter * Math.log(maxR / r0)) / Math.log(PHI);
    const from = theta0 - quarter * 12;
    const to = theta0 + Math.max(0, turnsOut);
    const steps = Math.min(2400, Math.ceil(((to - from) / quarter) * 32));
    const pts = Array.from({ length: steps + 1 }, (_, i) => {
      const theta = from + ((to - from) * i) / steps;
      const r = r0 * PHI ** ((theta - theta0) / quarter);
      // Counterclockwise mirrors the angle around the a→b direction.
      const angle = o.counterClockwise ? 2 * theta0 - theta : theta;

      return { x: a.x + Math.cos(angle) * r, y: a.y + Math.sin(angle) * r };
    });
    geo.strokes.push({ pts });
  }
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

export function fibWedge({ a, b, c }: Anchors, d: DrawingLine): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = FIB_WEDGE_OPTIONS.read(d);
  const geo = empty();
  const radius = len(sub(b, a));
  const from = Math.atan2(b.y - a.y, b.x - a.x);
  const third = c ?? b;
  let sweep = Math.atan2(third.y - a.y, third.x - a.x) - from;
  while (sweep > Math.PI) {
    sweep -= Math.PI * 2;
  }
  while (sweep < -Math.PI) {
    sweep += Math.PI * 2;
  }
  const to = from + sweep;
  const edge = { x: a.x + Math.cos(to) * radius, y: a.y + Math.sin(to) * radius };
  if (o.background) {
    if (o.backgroundColors === 'single') {
      geo.fills.push({ pts: ring(a, 0, radius, from, to), alpha: fillAlpha(d, 0.06) });
    } else {
      radialBands(geo, a, radius, o.levels, false, fillAlpha(d, 0.06), from, to);
    }
  }
  if (o.trendLine.enabled) {
    const trend = {
      color: o.trendLine.color,
      width: o.trendLine.width,
      style: o.trendLine.style,
    };
    geo.strokes.push({ pts: [a, b], ...trend }, { pts: [a, edge], ...trend });
  }
  for (const level of enabled(o.levels)) {
    const r = Math.abs(radius * level.value);
    geo.strokes.push({
      pts: circle(a, r, r, from, to),
      color: level.color,
      width: o.levelsLine.width,
      style: o.levelsLine.style,
    });
    if (o.showLabels) {
      geo.texts.push(
        label(
          {
            x: a.x + Math.cos(to) * radius * level.value,
            y: a.y + Math.sin(to) * radius * level.value,
          },
          fibLevelText(level.value, o.levelFormat),
          level.color,
          'left',
          'middle',
        ),
      );
    }
  }
  geo.handles = anchorHandles({ a, b, c });

  return geo;
}

/**
 * New drawings store TradingView's defaults; older drawings keep their look.
 * The getter hands every new drawing its own copy.
 */
function fibSpec(
  base: Omit<ExtraToolSpec, 'defaults'>,
  options: () => Record<string, unknown>,
): ExtraToolSpec {
  return {
    ...base,
    get defaults(): Partial<DrawingLine> {
      return { toolOptions: options() };
    },
  };
}

const GREY = '#787b86';

export const FIB_TOOLS: ExtraToolSpecs<FibToolType> = {
  'fib-channel': fibSpec(
    { points: 3, color: GREY, fill: 0.06, geometry: fibChannel },
    FIB_CHANNEL_OPTIONS.defaults,
  ),
  'fib-time-zone': fibSpec(
    { points: 2, color: GREY, fill: 0.08, geometry: fibTimeZone },
    FIB_TIME_ZONE_OPTIONS.defaults,
  ),
  'fib-speed-fan': fibSpec(
    { points: 2, color: GREY, fill: 0.05, geometry: fibSpeedFan },
    FIB_SPEED_FAN_OPTIONS.defaults,
  ),
  'fib-circles': fibSpec(
    { points: 2, color: GREY, fill: 0.08, geometry: fibCircles },
    FIB_CIRCLES_OPTIONS.defaults,
  ),
  'fib-arcs': fibSpec(
    { points: 2, color: GREY, fill: 0.08, geometry: fibArcs },
    FIB_ARCS_OPTIONS.defaults,
  ),
  'fib-spiral': fibSpec(
    { points: 2, color: GREY, geometry: fibSpiral },
    FIB_SPIRAL_OPTIONS.defaults,
  ),
  'fib-wedge': fibSpec(
    { points: 3, color: GREY, fill: 0.06, geometry: fibWedge },
    FIB_WEDGE_OPTIONS.defaults,
  ),
};
