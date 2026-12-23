import {
  NOTE_OPTIONS,
  PATH_OPTIONS,
  PRICE_NOTE_OPTIONS,
  VERTICAL_OPTIONS,
} from './extra-tools/settings/builtin.settings.ts';
import { textBox } from './extraTools.ts';
import { layoutDrawingText } from './textLayout.ts';
import { getFibSettings } from './fibonacci.ts';
import { dist, distToSegment, pointInBox, type Pt } from './geometry.ts';
import { isFreehandPath, pathPattern, patternNeckline } from './pathPatterns.ts';
import { getPositionSettings } from './positionSettings.ts';
import type { Hit, PriceKey, ResolvedEntry, TimeKey } from './types.ts';

const HANDLE_TOLERANCE = 8;
const LINE_TOLERANCE = 6;

/** Pixel tolerances, scaled up for touch input (fat-finger friendly). */
interface Tol {
  handle: number;
  line: number;
}

/**
 * Topmost (last-drawn) drawing wins, matching visual stacking order.
 * `scale` multiplies hit tolerances — pass ~2 for touch input.
 */
export function hitTest(entries: ResolvedEntry[], p: Pt, scale = 1): Hit | null {
  const tol: Tol = { handle: HANDLE_TOLERANCE * scale, line: LINE_TOLERANCE * scale };
  for (let i = entries.length - 1; i >= 0; i--) {
    const hit = hitEntry(entries[i]!, p, tol);
    if (hit) {
      return hit;
    }
  }

  return null;
}

function hitEntry(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  switch (e.d.type) {
    case 'trendline':
      return hitTrendline(e, p, tol);
    case 'path':
      return hitPath(e, p, tol);
    case 'horizontal':
      return hitHorizontal(e, p, tol);
    case 'rectangle':
      return hitRectangle(e, p, tol);
    case 'fibonacci':
      return hitFibonacci(e, p, tol);
    case 'position':
      return hitPosition(e, p, tol);
    case 'arrow':
      return hitTrendline(e, p, tol);
    case 'fibextension':
      return hitFibonacci(e, p, tol);
    case 'vertical':
      return hitVertical(e, p, tol);
    case 'channel':
      return hitChannel(e, p, tol);
    case 'ellipse':
    case 'triangle':
      return hitBoxShape(e, p, tol);
    case 'text':
    case 'note':
    case 'price-note':
      return hitText(e, p, tol);
    default:
      return e.extra ? hitExtra(e, p, tol) : null;
  }

  function hitPath(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
    const freehand = isFreehandPath(e.d);
    if (e.path && !freehand) {
      for (let i = 0; i < e.path.length; i++) {
        if (dist(p, e.path[i]!) <= tol.handle) {
          return {
            id: e.d.id,
            region: { kind: 'point', timeKey: null, priceKey: null, pathIndex: i },
          };
        }
      }
    }
    const points = e.path;
    if (!points || points.length < 2) {
      return null;
    }
    const reach = freehand ? Math.max(tol.line, (e.d.width ?? 2) / 2 + 2) : tol.line;
    for (let i = 1; i < points.length; i++) {
      if (distToSegment(p, points[i - 1]!, points[i]!) <= reach) {
        return bodyHit(e);
      }
    }
    const pathOptions =
      pathPattern(e.d) || e.d.elliottPattern ? null : PATH_OPTIONS.read(e.d);
    const closed = pathOptions
      ? pathOptions.closePath || pathOptions.fill
      : e.d.pathKind === 'polyline';
    if (closed && points.length > 2) {
      if (
        distToSegment(p, points[points.length - 1]!, points[0]!) <= tol.line ||
        insidePolygon(p, points)
      ) {
        return bodyHit(e);
      }
    }
    if (pathPattern(e.d)?.neckline && e.d.showNeckline !== false) {
      const neckline = patternNeckline(points);
      if (neckline && distToSegment(p, neckline.a, neckline.b) <= tol.line) {
        return bodyHit(e);
      }
    }

    return null;
  }
}

function hitVertical(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  if (e.x1 === null || Math.abs(p.x - e.x1) > tol.line) {
    return null;
  }
  const extend = VERTICAL_OPTIONS.read(e.d).extend;
  if (
    e.y1 != null &&
    ((extend === 'up' && p.y > e.y1 + tol.line) ||
      (extend === 'down' && p.y < e.y1 - tol.line))
  ) {
    return null;
  }

  return { id: e.d.id, region: { kind: 'point', timeKey: 'time', priceKey: null } };
}

function hitChannel(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  const anchor = anchorHit(e, p, tol);
  if (anchor) {
    return anchor;
  }
  if (e.x1 !== null && e.y3 != null && dist(p, { x: e.x1, y: e.y3 }) <= tol.handle) {
    return {
      id: e.d.id,
      region: { kind: 'point', timeKey: 'time3', priceKey: 'price3' },
    };
  }
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null || e.y3 == null) {
    return null;
  }
  const dy = e.y3 - e.y1;
  const main = e.channel?.main ?? { x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2 };
  const offset = e.channel?.offset ?? { x1: e.x1, y1: e.y3, x2: e.x2, y2: e.y2 + dy };
  const onMain =
    distToSegment(p, { x: main.x1, y: main.y1 }, { x: main.x2, y: main.y2 }) <= tol.line;
  const onOff =
    distToSegment(p, { x: offset.x1, y: offset.y1 }, { x: offset.x2, y: offset.y2 }) <=
    tol.line;

  return onMain || onOff ? bodyHit(e) : null;
}

// Ellipse / triangle: corner anchors resize, body = inside the bounding box.
function hitBoxShape(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) {
    return null;
  }
  const corner = rectCornerHit(e, p, tol);
  if (corner) {
    return corner;
  }

  return pointInBox(p, e.x1, e.y1, e.x2, e.y2, tol.line) ? bodyHit(e) : null;
}

function hitText(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  if (e.x1 === null || e.y1 === null) {
    return null;
  }
  const isLabel = e.d.type === 'note' || e.d.type === 'price-note';
  if (!isLabel) {
    // Same measured box the renderer and the inline editor use.
    const box = layoutDrawingText(e.d, e.x1, e.y1);
    const inside =
      p.x >= box.x - tol.line &&
      p.x <= box.x + box.width + tol.line &&
      p.y >= box.y - tol.line &&
      p.y <= box.y + box.height + tol.line;

    return inside ? bodyHit(e) : null;
  }
  const size = e.d.fontSize ?? 14;
  const options = (e.d.type === 'price-note' ? PRICE_NOTE_OPTIONS : NOTE_OPTIONS).read(
    e.d,
  );
  const charWidth = size * 0.6;
  // Approximate wrapping with the same average glyph width used for the box.
  const perLine = Math.max(1, Math.floor(options.maxWidth / charWidth));
  const lines = (e.d.text ?? 'Text')
    .split('\n')
    .flatMap((line) =>
      options.wordWrap && line.length > perLine
        ? Array.from({ length: Math.ceil(line.length / perLine) }, (_, i) =>
            line.slice(i * perLine, (i + 1) * perLine),
          )
        : [line],
    );
  const longest = lines.reduce((m, l) => Math.max(m, l.length), 4);
  const padding = e.d.noteSettings?.padding ?? (isLabel ? 8 : 4);
  const w = longest * charWidth + padding * 2;
  const h = lines.length * size * 1.3 + padding * 2;
  const ox = isLabel ? (e.d.noteSettings?.offsetX ?? 28) : 0;
  const oy = isLabel ? (e.d.noteSettings?.offsetY ?? -28) : 0;
  const align = 'verticalAlign' in options ? options.verticalAlign : 'middle';
  const bx = e.x1 + ox;
  const by = e.y1 + oy - (align === 'top' ? 0 : align === 'bottom' ? h : h / 2);
  const center = { x: bx + w / 2, y: by + h / 2 };
  const horizontal = Math.abs(e.x1 - center.x) / w > Math.abs(e.y1 - center.y) / h;
  const connector = horizontal
    ? { x: e.x1 < center.x ? bx : bx + w, y: center.y }
    : { x: center.x, y: e.y1 < center.y ? by : by + h };
  if (isLabel && dist(p, connector) <= tol.handle) {
    return {
      id: e.d.id,
      region: { kind: 'point', timeKey: null, priceKey: null, noteConnector: true },
    };
  }
  if (isLabel && dist(p, { x: e.x1, y: e.y1 }) <= tol.handle) {
    return pointHit(e, 'time', 'price');
  }
  const inside =
    p.x >= bx - tol.line &&
    p.x <= bx + w + tol.line &&
    p.y >= by - tol.line &&
    p.y <= by + h + tol.line;

  return inside ? bodyHit(e) : null;
}

function pointHit(
  e: ResolvedEntry,
  timeKey: TimeKey | null,
  priceKey: PriceKey | null,
): Hit {
  return { id: e.d.id, region: { kind: 'point', timeKey, priceKey } };
}

// Position handles: entry / target / stop sit at the box mid-x; the right edge
// resizes the box width. Body = anywhere inside the entry↔stop↔target span.
function hitPosition(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  const { x1, x2, y1, yStop, yTarget } = e;
  if (x1 === null || x2 === null || y1 === null) {
    return null;
  }
  const xa = Math.min(x1, x2);
  const xb = Math.max(x1, x2);
  const xm = (xa + xb) / 2;
  if (yTarget != null && dist(p, { x: xm, y: yTarget }) <= tol.handle) {
    return pointHit(e, null, 'targetPrice');
  }
  if (yStop != null && dist(p, { x: xm, y: yStop }) <= tol.handle) {
    return pointHit(e, null, 'stopPrice');
  }
  if (dist(p, { x: xm, y: y1 }) <= tol.handle) {
    return pointHit(e, null, 'price');
  }
  if (dist(p, { x: xb, y: y1 }) <= tol.handle) {
    return pointHit(e, x1 > x2 ? 'time' : 'time2', null);
  }
  const s = getPositionSettings(e.d);
  const range = e.positionLineRange ?? { x1: xa, x2: xb };
  if (
    p.x >= range.x1 - tol.line &&
    p.x <= range.x2 + tol.line &&
    (((e.d.opacity ?? 1) > 0 && Math.abs(p.y - y1) <= tol.line) ||
      (s.targetLine.visible &&
        s.targetLine.opacity > 0 &&
        yTarget != null &&
        Math.abs(p.y - yTarget) <= tol.line) ||
      (s.stopLine.visible &&
        s.stopLine.opacity > 0 &&
        yStop != null &&
        Math.abs(p.y - yStop) <= tol.line))
  ) {
    return bodyHit(e);
  }
  const ys = [y1, yStop ?? y1, yTarget ?? y1];
  const top = Math.min(...ys);
  const bot = Math.max(...ys);
  const inside =
    p.x >= (e.projectedRange?.x1 ?? xa) - tol.line &&
    p.x <= (e.projectedRange?.x2 ?? xb) + tol.line &&
    p.y >= top - tol.line &&
    p.y <= bot + tol.line;

  return inside ? bodyHit(e) : null;
}

function bodyHit(e: ResolvedEntry): Hit {
  return { id: e.d.id, region: { kind: 'body' } };
}

/** Anchor-handle check shared by all two-point drawings. */
function anchorHit(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  if (e.x1 !== null && e.y1 !== null && dist(p, { x: e.x1, y: e.y1 }) <= tol.handle) {
    return { id: e.d.id, region: { kind: 'point', timeKey: 'time', priceKey: 'price' } };
  }
  if (e.x2 !== null && e.y2 !== null && dist(p, { x: e.x2, y: e.y2 }) <= tol.handle) {
    return {
      id: e.d.id,
      region: { kind: 'point', timeKey: 'time2', priceKey: 'price2' },
    };
  }

  return null;
}

function hitTrendline(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  const anchor = anchorHit(e, p, tol);
  if (anchor) {
    return anchor;
  }
  const seg =
    e.seg ??
    (e.x1 !== null && e.y1 !== null && e.x2 !== null && e.y2 !== null
      ? { x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2 }
      : null);
  if (!seg) {
    return null;
  }
  const near =
    distToSegment(p, { x: seg.x1, y: seg.y1 }, { x: seg.x2, y: seg.y2 }) <= tol.line;

  return near ? bodyHit(e) : null;
}

// A horizontal line only has a price — dragging it anywhere moves the price.
function hitHorizontal(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  if (e.y1 === null || Math.abs(p.y - e.y1) > tol.line) {
    return null;
  }

  return { id: e.d.id, region: { kind: 'point', timeKey: null, priceKey: 'price' } };
}

function hitRectangle(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) {
    return null;
  }
  const corner = rectCornerHit(e, p, tol);
  if (corner) {
    return corner;
  }

  return pointInBox(
    p,
    e.projectedRange?.x1 ?? e.x1,
    e.y1,
    e.projectedRange?.x2 ?? e.x2,
    e.y2,
    tol.line,
  )
    ? bodyHit(e)
    : null;
}

// Each corner maps to the time/price keys it controls, so dragging a derived
// corner (e.g. x1,y2) resizes via time + price2 like TradingView.
function rectCornerHit(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  const corners = [
    { x: e.x1!, y: e.y1!, timeKey: 'time', priceKey: 'price' },
    { x: e.x2!, y: e.y2!, timeKey: 'time2', priceKey: 'price2' },
    { x: e.x1!, y: e.y2!, timeKey: 'time', priceKey: 'price2' },
    { x: e.x2!, y: e.y1!, timeKey: 'time2', priceKey: 'price' },
  ] as const;
  for (const c of corners) {
    if (dist(p, c) <= tol.handle) {
      return {
        id: e.d.id,
        region: { kind: 'point', timeKey: c.timeKey, priceKey: c.priceKey },
      };
    }
  }

  return null;
}

function hitFibonacci(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  if (
    e.d.type === 'fibextension' &&
    e.x3 != null &&
    e.y3 != null &&
    dist(p, { x: e.x3, y: e.y3 }) <= tol.handle
  ) {
    return pointHit(e, 'time3', 'price3');
  }
  const anchor = anchorHit(e, p, tol);
  if (anchor) {
    return anchor;
  }
  if (e.x1 === null || e.x2 === null || !e.fibLevels) {
    return null;
  }
  const settings = e.fibSettings ?? getFibSettings(e.d);
  if (
    settings.showTrendLine &&
    settings.trendOpacity > 0 &&
    e.y1 !== null &&
    e.y2 !== null &&
    distToSegment(p, { x: e.x1, y: e.y1 }, { x: e.x2, y: e.y2 }) <= tol.line
  ) {
    return bodyHit(e);
  }
  if (
    settings.showTrendLine &&
    settings.trendOpacity > 0 &&
    e.y2 !== null &&
    e.x3 != null &&
    e.y3 != null &&
    distToSegment(p, { x: e.x2, y: e.y2 }, { x: e.x3, y: e.y3 }) <= tol.line
  ) {
    return bodyHit(e);
  }
  const range = e.fibRange ?? { x1: Math.min(e.x1, e.x2), x2: Math.max(e.x1, e.x2) };
  if (p.x < range.x1 - tol.line || p.x > range.x2 + tol.line) {
    return null;
  }
  const onLevel =
    settings.showLines &&
    e.fibLevels.some(
      (lvl) =>
        lvl.y !== null &&
        lvl.style.lineVisible !== false &&
        (lvl.style.opacity ?? e.d.opacity ?? 1) > 0 &&
        Math.abs(p.y - lvl.y) <= tol.line + (lvl.style.width ?? e.d.width ?? 1) / 2,
    );
  if (onLevel) {
    return bodyHit(e);
  }
  if (settings.showFills) {
    const levels = [...e.fibLevels].sort((a, b) => a.level - b.level);
    for (let i = 0; i < levels.length - 1; i++) {
      const a = levels[i]!;
      const b = levels[i + 1]!;
      if (
        a.y === null ||
        b.y === null ||
        a.style.fillVisible === false ||
        (a.style.fillOpacity ?? settings.fillOpacity) <= 0 ||
        ((a.style.fillStyle ?? settings.fillStyle) === 'alternating' && i % 2 === 1)
      ) {
        continue;
      }
      if (p.y >= Math.min(a.y, b.y) && p.y <= Math.max(a.y, b.y)) {
        return bodyHit(e);
      }
    }
  }

  return null;
}

function insidePolygon(p: Pt, pts: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i]!;
    const b = pts[j]!;
    if (
      a.y > p.y !== b.y > p.y &&
      p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside;
    }
  }

  return inside;
}

// Geometry tools: handles first, then any stroke segment, filled area or label.
function hitExtra(e: ResolvedEntry, p: Pt, tol: Tol): Hit | null {
  const geo = e.extra!;
  for (const handle of geo.handles) {
    if (dist(p, handle) <= tol.handle) {
      return {
        id: e.d.id,
        region: { kind: 'point', timeKey: handle.timeKey, priceKey: handle.priceKey },
      };
    }
  }
  for (const stroke of geo.strokes) {
    const pts = stroke.closed ? [...stroke.pts, stroke.pts[0]!] : stroke.pts;
    for (let i = 1; i < pts.length; i++) {
      if (distToSegment(p, pts[i - 1]!, pts[i]!) <= tol.line) {
        return bodyHit(e);
      }
    }
  }
  if (geo.fills.some((fill) => fill.pts.length > 2 && insidePolygon(p, fill.pts))) {
    return bodyHit(e);
  }
  for (const text of geo.texts) {
    const box = textBox(text);
    if (p.x >= box.x && p.x <= box.x + box.w && p.y >= box.y && p.y <= box.y + box.h) {
      return bodyHit(e);
    }
  }

  return null;
}
