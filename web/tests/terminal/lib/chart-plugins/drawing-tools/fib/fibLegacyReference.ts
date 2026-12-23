import type { DrawingLine } from '../../../../../../src/features/terminal/pages/trading/constants.ts';
import {
  add,
  anchorHandles,
  box,
  circle,
  empty,
  far,
  FIB_COLORS,
  fillAlpha,
  h,
  len,
  mid,
  scale,
  sub,
  type Anchors,
  type ExtraGeometry,
  type GeoCtx,
} from '../../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/common.ts';

/** Fibonacci lane: channel, time zone, speed fan, circles, arcs, spiral and wedge. */

const FIB_CHANNEL_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618];

export function fibChannel(
  { a, b, c }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const geo = empty();
  const dy = (c?.y ?? a.y + 40) - a.y;
  FIB_CHANNEL_LEVELS.forEach((level, i) => {
    const from = { x: a.x, y: a.y + dy * level };
    const to = { x: b.x, y: b.y + dy * level };
    const color = FIB_COLORS[i % FIB_COLORS.length];
    geo.strokes.push({ pts: [from, far(to, sub(to, from), g)], color, width: 1 });
    geo.texts.push({
      x: from.x - 4,
      y: from.y,
      text: String(level),
      color,
      align: 'right',
      baseline: 'middle',
      size: 10,
    });
  });
  geo.fills.push({
    pts: [a, b, { x: b.x, y: b.y + dy }, { x: a.x, y: a.y + dy }],
    alpha: fillAlpha(d, 0.06),
  });
  geo.handles = [
    ...anchorHandles({ a, b, c: null }),
    h({ x: a.x, y: a.y + dy }, null, 'price3'),
  ];

  return geo;
}

const FIB_SEQUENCE = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144];

export function fibTimeZone(
  { a, b }: Anchors,
  _d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const geo = empty();
  const unit = b.x - a.x;
  for (const [i, n] of FIB_SEQUENCE.entries()) {
    const x = a.x + n * unit;
    if (Math.abs(unit) < 1 && n > 1) {
      break;
    }
    if (x < -g.width || x > g.width * 2) {
      break;
    }
    const color = FIB_COLORS[i % FIB_COLORS.length];
    geo.strokes.push({
      pts: [
        { x, y: -20 },
        { x, y: g.height + 20 },
      ],
      color,
      width: 1,
    });
    geo.texts.push({
      x: x + 3,
      y: 6,
      text: String(n),
      color,
      align: 'left',
      baseline: 'top',
      size: 10,
    });
  }
  geo.strokes.push({ pts: [a, b], style: 'dashed', alpha: 0.5, width: 1 });
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

const FAN_LEVELS = [0.25, 0.382, 0.5, 0.618, 0.75, 1];

export function fibSpeedFan(
  { a, b }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const geo = empty();
  geo.strokes.push({
    pts: [...box(a, b)],
    closed: true,
    style: 'dotted',
    alpha: 0.5,
    width: 1,
  });
  FAN_LEVELS.forEach((level, i) => {
    const color = FIB_COLORS[(i + 1) % FIB_COLORS.length];
    const priceTarget = { x: b.x, y: a.y + (b.y - a.y) * level };
    const timeTarget = { x: a.x + (b.x - a.x) * level, y: b.y };
    geo.strokes.push({ pts: [a, far(a, sub(priceTarget, a), g)], color, width: 1 });
    if (level !== 1) {
      geo.strokes.push({
        pts: [a, far(a, sub(timeTarget, a), g)],
        color,
        width: 1,
        alpha: 0.6,
      });
    }
    geo.texts.push({
      x: b.x + 4,
      y: priceTarget.y,
      text: String(level),
      color,
      align: 'left',
      baseline: 'middle',
      size: 10,
    });
  });
  geo.fills.push({ pts: [a, { x: b.x, y: a.y }, b], alpha: fillAlpha(d, 0.05) });
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

const CIRCLE_LEVELS = [0.236, 0.382, 0.5, 0.618, 1, 1.618, 2.618];

export function fibCircles({ a, b }: Anchors): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const geo = empty();
  const center = mid(a, b);
  const radius = len(sub(b, a)) / 2;
  CIRCLE_LEVELS.forEach((level, i) => {
    const color = FIB_COLORS[(i + 1) % FIB_COLORS.length];
    geo.strokes.push({ pts: circle(center, radius * level), color, width: 1 });
    geo.texts.push({
      x: center.x + radius * level + 3,
      y: center.y,
      text: String(level),
      color,
      align: 'left',
      baseline: 'middle',
      size: 10,
    });
  });
  geo.strokes.push({ pts: [a, b], style: 'dashed', alpha: 0.6, width: 1 });
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

const ARC_LEVELS = [0.382, 0.5, 0.618, 1, 1.618];

export function fibArcs({ a, b }: Anchors): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const geo = empty();
  const radius = len(sub(a, b));
  const direction = Math.atan2(a.y - b.y, a.x - b.x);
  ARC_LEVELS.forEach((level, i) => {
    const color = FIB_COLORS[(i + 1) % FIB_COLORS.length];
    geo.strokes.push({
      pts: circle(
        b,
        radius * level,
        radius * level,
        direction - Math.PI / 2,
        direction + Math.PI / 2,
      ),
      color,
      width: 1,
    });
    const label = add(
      b,
      scale({ x: Math.cos(direction), y: Math.sin(direction) }, radius * level),
    );
    geo.texts.push({
      x: label.x,
      y: label.y - 4,
      text: String(level),
      color,
      align: 'center',
      baseline: 'bottom',
      size: 10,
    });
  });
  geo.strokes.push({ pts: [a, b], style: 'dashed', alpha: 0.6, width: 1 });
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

// ── Fibonacci spiral / wedge ───────────────────────────────────────────────

const PHI = (1 + Math.sqrt(5)) / 2;

export function fibSpiral(
  { a, b }: Anchors,
  _d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const geo = empty();
  const r0 = len(sub(b, a));
  geo.strokes.push({ pts: [a, b], style: 'dashed', alpha: 0.6, width: 1 });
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

      return { x: a.x + Math.cos(theta) * r, y: a.y + Math.sin(theta) * r };
    });
    geo.strokes.push({ pts });
  }
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

const WEDGE_LEVELS = [0.236, 0.382, 0.5, 0.618, 0.786, 1];

export function fibWedge({ a, b, c }: Anchors, d: DrawingLine): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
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
  geo.fills.push({
    pts: [a, ...circle(a, radius, radius, from, to)],
    alpha: fillAlpha(d, 0.06),
  });
  geo.strokes.push({ pts: [a, b] }, { pts: [a, edge] });
  WEDGE_LEVELS.forEach((level, i) => {
    const color = FIB_COLORS[(i + 1) % FIB_COLORS.length];
    geo.strokes.push({
      pts: circle(a, radius * level, radius * level, from, to),
      color,
      width: 1,
    });
    geo.texts.push({
      x: a.x + Math.cos(to) * radius * level,
      y: a.y + Math.sin(to) * radius * level,
      text: String(level),
      color,
      align: 'left',
      baseline: 'middle',
      size: 10,
    });
  });
  geo.handles = anchorHandles({ a, b, c });

  return geo;
}

/** Pre-options geometry, frozen verbatim for the legacy-rendering regression test. */
export const LEGACY_FIB_GEOMETRY = {
  'fib-channel': fibChannel,
  'fib-time-zone': fibTimeZone,
  'fib-speed-fan': fibSpeedFan,
  'fib-circles': fibCircles,
  'fib-arcs': fibArcs,
  'fib-spiral': fibSpiral,
  'fib-wedge': fibWedge,
} as const;
