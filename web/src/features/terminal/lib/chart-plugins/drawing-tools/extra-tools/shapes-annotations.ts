import type { DrawingLine } from '../../../../pages/trading/constants.ts';
import type { Pt } from '../geometry.ts';
import {
  add,
  anchorHandles,
  BLUE,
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
  type GeoCtx,
  type GeoText,
} from './common.ts';
import {
  ARC_OPTIONS,
  ARROW_MARK_OPTIONS,
  ARROW_MARKER_OPTIONS,
  CALLOUT_OPTIONS,
  CIRCLE_OPTIONS,
  COMMENT_OPTIONS,
  CURVE_OPTIONS,
  FLAG_MARK_OPTIONS,
  PRICE_LABEL_OPTIONS,
  ROTATED_RECTANGLE_OPTIONS,
  SIGNPOST_OPTIONS,
  type ShapesAnnotationsToolType,
} from './settings/shapes-annotations.settings.ts';

/**
 * Shapes and annotation lane: circle, arcs, curves, arrows, labels and notes.
 * Options come from ./settings/shapes-annotations.settings.ts; their defaults
 * reproduce the rendering of drawings stored without toolOptions.
 */

const DEFAULT_FONT_SIZE = 11;
/** Average glyph width relative to font size (matches extraTools textBox). */
const GLYPH_WIDTH = 0.58;
const TEXT_INSET = 4;

const SIZE_SCALE = { small: 0.7, normal: 1, large: 1.5 } as const;

/** Colour with opacity applied; opaque colours are returned unchanged. */
export function withOpacity(color: string, opacity: number): string {
  if (opacity >= 1) {
    return color;
  }
  const raw = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())?.[1];
  if (!raw) {
    return color;
  }
  const hex =
    raw.length === 3
      ? raw
          .split('')
          .map((c) => c + c)
          .join('')
      : raw;
  const n = parseInt(hex, 16);
  const alpha = Math.max(0, Math.round(opacity * 1000) / 1000);

  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

/**
 * Greedy word wrap to `maxWidth` pixels using the same glyph-width estimate as
 * the text hit box. Words longer than a line are broken; explicit line breaks
 * are kept.
 */
export function wrapText(text: string, maxWidth: number, size: number): string {
  const perLine = Math.max(1, Math.floor(maxWidth / (size * GLYPH_WIDTH)));

  return text
    .split('\n')
    .map((paragraph) => {
      const lines: string[] = [];
      let line = '';
      for (const word of paragraph.split(/\s+/).filter(Boolean)) {
        let rest = word;
        while (rest.length > perLine) {
          if (line) {
            lines.push(line);
            line = '';
          }
          lines.push(rest.slice(0, perLine));
          rest = rest.slice(perLine);
        }
        if (!rest) {
          continue;
        }
        if (!line) {
          line = rest;
        } else if (line.length + 1 + rest.length <= perLine) {
          line = `${line} ${rest}`;
        } else {
          lines.push(line);
          line = rest;
        }
      }
      lines.push(line);

      return lines.join('\n');
    })
    .join('\n');
}

const fontSize = (d: DrawingLine) => d.fontSize ?? DEFAULT_FONT_SIZE;

interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function bounds(pts: readonly Pt[]): Bounds {
  return {
    x0: Math.min(...pts.map((p) => p.x)),
    y0: Math.min(...pts.map((p) => p.y)),
    x1: Math.max(...pts.map((p) => p.x)),
    y1: Math.max(...pts.map((p) => p.y)),
  };
}

interface ShapeTextLayout {
  textVAlign: 'top' | 'middle' | 'bottom';
  textHAlign: 'left' | 'center' | 'right';
  wrap: boolean;
}

/** Text positioned inside a shape's bounding box (TradingView shape text). */
export function shapeText(
  d: DrawingLine,
  box: Bounds,
  layout: ShapeTextLayout,
): GeoText | null {
  const raw = d.text?.trim();
  if (!raw) {
    return null;
  }
  const size = fontSize(d);
  const width = box.x1 - box.x0 - TEXT_INSET * 2;
  const text = layout.wrap && width > 0 ? wrapText(raw, width, size) : raw;
  const x =
    layout.textHAlign === 'left'
      ? box.x0 + TEXT_INSET
      : layout.textHAlign === 'right'
        ? box.x1 - TEXT_INSET
        : (box.x0 + box.x1) / 2;
  const y =
    layout.textVAlign === 'top'
      ? box.y0 + TEXT_INSET
      : layout.textVAlign === 'bottom'
        ? box.y1 - TEXT_INSET
        : (box.y0 + box.y1) / 2;

  return {
    x,
    y,
    text,
    color: d.textColor ?? d.color,
    align: layout.textHAlign,
    baseline: layout.textVAlign,
    size: d.fontSize,
    bold: d.bold,
    italic: d.italic,
  };
}

function pushShapeText(
  geo: ExtraGeometry,
  d: DrawingLine,
  pts: readonly Pt[],
  layout: ShapeTextLayout,
) {
  const text = pts.length ? shapeText(d, bounds(pts), layout) : null;
  if (text) {
    geo.texts.push(text);
  }
}

/** Label text with the optional Text-tab wrap applied. */
function labelText(
  d: DrawingLine,
  text: string,
  o: { wrap: boolean; wrapWidth: number },
) {
  return o.wrap ? wrapText(text, o.wrapWidth, fontSize(d)) : text;
}

/** Background colour of label boxes (fill row colour and opacity). */
const labelBackground = (d: DrawingLine, fallback: string) =>
  withOpacity(d.fillColor ?? fallback, fillAlpha(d, 1));

// ── Shapes ──────────────────────────────────────────────────────────────────

export function circleShape({ a, b }: Anchors, d: DrawingLine): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = CIRCLE_OPTIONS.read(d);
  const geo = empty();
  const r = len(sub(b, a));
  const pts = circle(a, r);
  if (o.background) {
    geo.fills.push({ pts, alpha: fillAlpha(d, 0.14) });
  }
  geo.strokes.push({ pts });
  pushShapeText(geo, d, [add(a, { x: -r, y: -r }), add(a, { x: r, y: r })], o);
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

export function rotatedRectangle(
  { a, b, c }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = ROTATED_RECTANGLE_OPTIONS.read(d);
  const geo = empty();
  const side = sub(b, a);
  const l = len(side);
  if (l < 1) {
    geo.handles = anchorHandles({ a, b, c });

    return geo;
  }
  const normal = { x: -side.y / l, y: side.x / l };
  const third = c ?? b;
  const width = (third.x - a.x) * normal.x + (third.y - a.y) * normal.y;
  const offset = scale(normal, width);
  // Extend left/right are screen directions: the anchor with the smaller x is left.
  const aIsLeft = a.x <= b.x;
  const extendA = aIsLeft ? o.extendLeft : o.extendRight;
  const extendB = aIsLeft ? o.extendRight : o.extendLeft;
  const start = extendA ? far(a, scale(side, -1), g) : a;
  const end = extendB ? far(b, side, g) : b;
  const pts = [start, end, add(end, offset), add(start, offset)];
  if (o.background) {
    geo.fills.push({ pts, alpha: fillAlpha(d, 0.14) });
  }
  geo.strokes.push({ pts, closed: true });
  if (o.middleLine.enabled) {
    const half = scale(offset, 0.5);
    geo.strokes.push({
      pts: [add(start, half), add(end, half)],
      color: o.middleLine.color,
      width: o.middleLine.width,
      style: o.middleLine.style,
    });
  }
  pushShapeText(geo, d, [a, b, add(b, offset), add(a, offset)], o);
  geo.handles = [
    ...anchorHandles({ a, b, c: null }),
    h(add(mid(a, b), offset), 'time3', 'price3'),
  ];

  return geo;
}

export function arcShape({ a, b, c }: Anchors, d: DrawingLine): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = ARC_OPTIONS.read(d);
  const geo = empty();
  const through = c ?? mid(a, b);
  const ax = a.x;
  const ay = a.y;
  const bx = b.x;
  const by = b.y;
  const cx = through.x;
  const cy = through.y;
  const det = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(det) < 1e-3) {
    geo.strokes.push({ pts: [a, b] });
    pushShapeText(geo, d, [a, b], o);
    geo.handles = anchorHandles({ a, b, c });

    return geo;
  }
  const ux =
    ((ax * ax + ay * ay) * (by - cy) +
      (bx * bx + by * by) * (cy - ay) +
      (cx * cx + cy * cy) * (ay - by)) /
    det;
  const uy =
    ((ax * ax + ay * ay) * (cx - bx) +
      (bx * bx + by * by) * (ax - cx) +
      (cx * cx + cy * cy) * (bx - ax)) /
    det;
  const center = { x: ux, y: uy };
  const radius = len(sub(a, center));
  const angle = (p: Pt) => Math.atan2(p.y - uy, p.x - ux);
  const start = angle(a);
  let end = angle(b);
  const via = angle(through);
  const norm = (v: number) => ((v % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  // Sweep in the direction that passes through the third point.
  const ccw = norm(via - start) < norm(end - start);
  if (ccw) {
    end = start + norm(end - start);
  } else {
    end = start - norm(start - end);
  }
  const pts = circle(center, radius, radius, start, end);
  if (o.background) {
    geo.fills.push({ pts, alpha: fillAlpha(d, 0.1) });
  }
  geo.strokes.push({ pts });
  pushShapeText(geo, d, pts, o);
  geo.handles = anchorHandles({ a, b, c: through });

  return geo;
}

export function curveShape({ a, b, c }: Anchors, d: DrawingLine): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = CURVE_OPTIONS.read(d);
  const geo = empty();
  const control = c ?? mid(a, b);
  const pts: Pt[] = [];
  for (let i = 0; i <= 48; i++) {
    const t = i / 48;
    const u = 1 - t;
    pts.push({
      x: u * u * a.x + 2 * u * t * control.x + t * t * b.x,
      y: u * u * a.y + 2 * u * t * control.y + t * t * b.y,
    });
  }
  if (o.background) {
    geo.fills.push({ pts, alpha: fillAlpha(d, 0.14) });
  }
  // Left/right ends are screen directions: the anchor with the smaller x is left.
  const aIsLeft = a.x <= b.x;
  const arrowStart = (aIsLeft ? o.leftEnd : o.rightEnd) === 'arrow';
  const arrowEnd = (aIsLeft ? o.rightEnd : o.leftEnd) === 'arrow';
  geo.strokes.push({
    pts,
    ...(arrowStart ? { arrowStart } : {}),
    ...(arrowEnd ? { arrowEnd } : {}),
  });
  if (o.controlLines) {
    geo.strokes.push({ pts: [a, control, b], style: 'dotted', alpha: 0.35, width: 1 });
  }
  pushShapeText(geo, d, pts, o);
  geo.handles = anchorHandles({ a, b, c: control });

  return geo;
}

export function arrowMarker({ a, b }: Anchors, d: DrawingLine): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = ARROW_MARKER_OPTIONS.read(d);
  const geo = empty();
  const v = sub(b, a);
  const l = len(v);
  if (l < 2) {
    geo.handles = anchorHandles({ a, b, c: null });

    return geo;
  }
  const u = scale(v, 1 / l);
  const n = { x: -u.y, y: u.x };
  const head = Math.min(22, l * 0.45);
  const shaft = 4;
  const neck = sub(b, scale(u, head));
  const pts = [
    add(a, scale(n, shaft)),
    add(neck, scale(n, shaft)),
    add(neck, scale(n, 11)),
    b,
    add(neck, scale(n, -11)),
    add(neck, scale(n, -shaft)),
    add(a, scale(n, -shaft)),
  ];
  geo.fills.push({ pts, alpha: fillAlpha(d, 1) });
  if (d.text?.trim()) {
    const atHead = o.textPosition === 'head';
    const origin = atHead ? b : a;
    const k = atHead ? 8 : -8;
    geo.texts.push({
      x: origin.x + u.x * k,
      y: origin.y + u.y * k,
      text: d.text,
      color: d.textColor ?? d.color,
      align: u.x > 0 === atHead ? 'left' : 'right',
      baseline: 'middle',
      size: d.fontSize,
      bold: d.bold,
      italic: d.italic,
    });
  }
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

export function arrowMark(direction: 'up' | 'down') {
  return ({ a }: Anchors, d: DrawingLine): ExtraGeometry | null => {
    if (!a) {
      return null;
    }
    const o = ARROW_MARK_OPTIONS.read(d);
    const k = SIZE_SCALE[o.size];
    const geo = empty();
    const s = direction === 'up' ? 1 : -1;
    const at = (dx: number, dy: number) => ({ x: a.x + dx * k, y: a.y + dy * k * s });
    const pts = [a, at(9, 10), at(4, 10), at(4, 22), at(-4, 22), at(-4, 10), at(-9, 10)];
    geo.fills.push({ pts, alpha: fillAlpha(d, 1) });
    if (d.text?.trim()) {
      const atHead = o.textPosition === 'head';
      geo.texts.push({
        x: a.x,
        y: atHead ? a.y - 4 * s : a.y + 26 * k * s,
        text: d.text,
        color: d.textColor ?? d.color,
        align: 'center',
        baseline: s > 0 !== atHead ? 'top' : 'bottom',
        size: d.fontSize,
        bold: d.bold,
        italic: d.italic,
      });
    }
    geo.handles = [h(a, 'time', 'price')];

    return geo;
  };
}

// ── Annotations ─────────────────────────────────────────────────────────────

export function callout({ a, b }: Anchors, d: DrawingLine): ExtraGeometry | null {
  if (!a || !b) {
    return null;
  }
  const o = CALLOUT_OPTIONS.read(d);
  const geo = empty();
  const background = labelBackground(d, d.color);
  geo.texts.push({
    x: b.x,
    y: b.y,
    text: labelText(d, d.text?.trim() || 'Callout', o),
    align: 'left',
    baseline: 'middle',
    box: background,
    ...(o.border.enabled ? { border: o.border.color, borderWidth: o.borderWidth } : {}),
    color: d.textColor ?? '#ffffff',
    size: d.fontSize,
    bold: d.bold,
    italic: d.italic,
  });
  geo.fills.push({
    pts: [a, { x: b.x, y: b.y - 6 }, { x: b.x, y: b.y + 6 }],
    color: d.fillColor ?? d.color,
    alpha: fillAlpha(d, 1),
  });
  geo.handles = anchorHandles({ a, b, c: null });

  return geo;
}

/** Price label content: optional text followed by the anchor price. */
export function priceLabelText(d: DrawingLine, price: string, showPrice: boolean) {
  const label = [d.text?.trim(), showPrice ? price : ''].filter(Boolean).join(' ');

  return label || price;
}

export function priceLabel(
  { a }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a) {
    return null;
  }
  const o = PRICE_LABEL_OPTIONS.read(d);
  const geo = empty();
  const tip = { x: a.x + 6, y: a.y - 10 };
  geo.fills.push({
    pts: [a, { x: tip.x + 4, y: tip.y }, { x: tip.x - 2, y: tip.y }],
    color: d.fillColor ?? d.color,
    alpha: fillAlpha(d, 1),
  });
  geo.texts.push({
    x: tip.x - 4,
    y: tip.y,
    text: priceLabelText(d, g.price(d.price), o.showPrice),
    align: 'left',
    baseline: 'bottom',
    box: labelBackground(d, d.color),
    ...(o.border.enabled ? { border: o.border.color, borderWidth: o.borderWidth } : {}),
    color: d.textColor ?? '#ffffff',
    size: d.fontSize,
    bold: d.bold,
    italic: d.italic,
  });
  geo.handles = [h(a, 'time', 'price')];

  return geo;
}

export function flagMark({ a }: Anchors, d: DrawingLine): ExtraGeometry | null {
  if (!a) {
    return null;
  }
  const o = FLAG_MARK_OPTIONS.read(d);
  const k = SIZE_SCALE[o.size];
  const geo = empty();
  const top = { x: a.x, y: a.y - 26 * k };
  geo.strokes.push({ pts: [a, top], width: 1.5 });
  geo.fills.push({
    pts: [top, { x: top.x + 16 * k, y: top.y + 4 * k }, { x: top.x, y: top.y + 10 * k }],
    alpha: fillAlpha(d, 1),
  });
  geo.handles = [h(a, 'time', 'price')];

  return geo;
}

export function signpost({ a }: Anchors, d: DrawingLine): ExtraGeometry | null {
  if (!a) {
    return null;
  }
  const o = SIGNPOST_OPTIONS.read(d);
  const geo = empty();
  const top = { x: a.x, y: a.y - 42 };
  geo.strokes.push({ pts: [a, top], width: 1 });
  let plateY = top.y;
  const emoji = o.emoji ? o.emojiChar.trim() : '';
  if (emoji) {
    const size = Math.round(fontSize(d) * 1.8);
    geo.texts.push({
      x: top.x,
      y: top.y,
      text: emoji,
      align: 'center',
      baseline: 'bottom',
      size,
    });
    plateY = top.y - size * 1.35 - 2;
  }
  const text = labelText(d, d.text?.trim() || 'Signpost', o);
  geo.texts.push({
    x: top.x,
    y: plateY,
    text,
    align: 'center',
    baseline: 'bottom',
    ...(o.plate
      ? {
          box: labelBackground(d, d.color),
          color: d.textColor ?? '#ffffff',
          ...(o.border.enabled
            ? { border: o.border.color, borderWidth: o.borderWidth }
            : {}),
        }
      : { color: d.textColor ?? d.color }),
    size: d.fontSize,
    bold: d.bold,
    italic: d.italic,
  });
  geo.handles = [h(a, 'time', 'price')];

  return geo;
}

export function comment({ a }: Anchors, d: DrawingLine): ExtraGeometry | null {
  if (!a) {
    return null;
  }
  const o = COMMENT_OPTIONS.read(d);
  // Unstored borders read the drawing colour (see COMMENT_OPTIONS).
  const border = o.border;
  const geo = empty();
  const anchor = { x: a.x + 10, y: a.y - 14 };
  geo.fills.push({
    pts: [a, { x: anchor.x + 10, y: anchor.y }, { x: anchor.x, y: anchor.y }],
    color: d.fillColor ?? '#ffffff',
    alpha: fillAlpha(d, 1),
  });
  geo.texts.push({
    x: anchor.x - 4,
    y: anchor.y,
    text: labelText(d, d.text?.trim() || 'Comment', o),
    align: 'left',
    baseline: 'bottom',
    box: labelBackground(d, '#ffffff'),
    ...(border.enabled ? { border: border.color, borderWidth: o.borderWidth } : {}),
    color: d.textColor ?? '#131722',
    size: d.fontSize,
    bold: d.bold,
    italic: d.italic,
  });
  geo.handles = [h(a, 'time', 'price')];

  return geo;
}

export const SHAPES_ANNOTATIONS_TOOLS: ExtraToolSpecs<ShapesAnnotationsToolType> = {
  circle: { points: 2, color: '#9c27b0', fill: 0.14, text: '', geometry: circleShape },
  'rotated-rectangle': {
    points: 3,
    color: '#9c27b0',
    fill: 0.14,
    text: '',
    geometry: rotatedRectangle,
  },
  arc: { points: 3, color: '#9c27b0', fill: 0.1, text: '', geometry: arcShape },
  curve: { points: 3, color: BLUE, fill: 0.14, text: '', geometry: curveShape },
  'arrow-marker': { points: 2, color: BLUE, fill: 1, text: '', geometry: arrowMarker },
  'arrow-mark-up': {
    points: 1,
    color: '#089981',
    fill: 1,
    text: '',
    geometry: arrowMark('up'),
  },
  'arrow-mark-down': {
    points: 1,
    color: '#f23645',
    fill: 1,
    text: '',
    geometry: arrowMark('down'),
  },
  callout: {
    points: 2,
    color: BLUE,
    fill: 1,
    text: 'Callout',
    defaults: { textColor: '#ffffff' },
    geometry: callout,
  },
  'price-label': {
    points: 1,
    color: BLUE,
    fill: 1,
    text: '',
    defaults: { textColor: '#ffffff' },
    geometry: priceLabel,
  },
  'flag-mark': { points: 1, color: '#f23645', fill: 1, geometry: flagMark },
  signpost: {
    points: 1,
    color: BLUE,
    fill: 1,
    text: 'Signpost',
    defaults: { textColor: '#ffffff' },
    geometry: signpost,
  },
  comment: {
    points: 1,
    color: BLUE,
    fill: 1,
    text: 'Comment',
    defaults: { fillColor: '#ffffff', textColor: '#131722' },
    geometry: comment,
  },
};
