import type { BitmapCoordinatesRenderingScope } from 'fancy-canvas';
import type { DrawingLineStyle } from '../../../pages/trading/constants.ts';
import { textBox, type ExtraGeometry, type GeoText } from './extraTools.ts';
import type { Pt } from './geometry.ts';
import type { ResolvedEntry } from './types.ts';

const HANDLE_RADIUS = 5;

function rgba(color: string, alpha: number): string {
  const hex = /^#([0-9a-f]{6})/i.exec(color)?.[1];
  if (!hex) {
    return color;
  }
  const n = parseInt(hex, 16);

  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

function dash(style: DrawingLineStyle | undefined): number[] {
  if (style === 'dashed') {
    return [6, 6];
  }
  if (style === 'dotted') {
    return [2, 3];
  }
  if (style === 'dash-dot') {
    return [6, 3, 1, 3];
  }

  return [];
}

function arrowhead(
  ctx: CanvasRenderingContext2D,
  from: Pt,
  to: Pt,
  size: number,
  color: string,
): void {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  ctx.save();
  ctx.setLineDash([]);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(
    to.x - size * Math.cos(angle - Math.PI / 7),
    to.y - size * Math.sin(angle - Math.PI / 7),
  );
  ctx.lineTo(
    to.x - size * Math.cos(angle + Math.PI / 7),
    to.y - size * Math.sin(angle + Math.PI / 7),
  );
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawText(
  scope: BitmapCoordinatesRenderingScope,
  text: GeoText,
  fallbackColor: string,
): void {
  const ctx = scope.context;
  const hpr = scope.horizontalPixelRatio;
  const vpr = scope.verticalPixelRatio;
  const size = text.size ?? 11;
  const lines = text.text.split('\n');
  ctx.save();
  ctx.font = `${text.italic ? 'italic ' : ''}${text.bold ? '600 ' : ''}${Math.round(size * vpr)}px Inter, Arial, sans-serif`;
  const measured = Math.max(...lines.map((line) => ctx.measureText(line).width)) / hpr;
  const approx = textBox(text);
  const pad = text.box ? 5 : 0;
  const width = measured + pad * 2;
  const x =
    text.align === 'center'
      ? text.x - width / 2
      : text.align === 'right'
        ? text.x - width
        : text.x;
  const y = approx.y;
  if (text.box) {
    roundedRect(ctx, x * hpr, y * vpr, width * hpr, approx.h * vpr, 3 * hpr);
    ctx.fillStyle = text.box;
    ctx.fill();
    if (text.border) {
      ctx.lineWidth = (text.borderWidth ?? 1) * hpr;
      ctx.strokeStyle = text.border;
      ctx.stroke();
    }
  }
  ctx.fillStyle = text.color ?? fallbackColor;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  lines.forEach((line, i) => {
    ctx.fillText(line, (x + pad) * hpr, (y + pad + i * size * 1.35 + size * 0.12) * vpr);
  });
  ctx.restore();
}

/** Paint a geometry-defined drawing (see extraTools.ts). */
export function renderExtra(
  scope: BitmapCoordinatesRenderingScope,
  e: ResolvedEntry,
): void {
  const geo: ExtraGeometry | undefined = e.extra;
  if (!geo) {
    return;
  }
  const ctx = scope.context;
  const hpr = scope.horizontalPixelRatio;
  const vpr = scope.verticalPixelRatio;
  const d = e.d;
  const px = (p: Pt) => ({ x: p.x * hpr, y: p.y * vpr });
  ctx.save();
  ctx.globalAlpha = d.opacity ?? 1;
  for (const fill of geo.fills) {
    if (fill.pts.length < 3) {
      continue;
    }
    ctx.beginPath();
    fill.pts.map(px).forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.fillStyle = rgba(fill.color ?? d.fillColor ?? d.color, fill.alpha ?? 0.14);
    ctx.fill();
  }
  for (const stroke of geo.strokes) {
    if (stroke.pts.length < 2) {
      continue;
    }
    const color = stroke.color ?? d.color;
    const width = (stroke.width ?? d.width ?? 1.5) * hpr;
    ctx.save();
    ctx.globalAlpha *= stroke.alpha ?? 1;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1, width);
    ctx.lineJoin = 'round';
    ctx.setLineDash(dash(stroke.style ?? d.lineStyle).map((v) => v * hpr));
    const pts = stroke.pts.map(px);
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    if (stroke.closed) {
      ctx.closePath();
    }
    ctx.stroke();
    const head = Math.max(8, (stroke.width ?? d.width ?? 1.5) * 4) * hpr;
    if (stroke.arrowEnd) {
      arrowhead(ctx, pts[pts.length - 2]!, pts[pts.length - 1]!, head, color);
    }
    if (stroke.arrowStart) {
      arrowhead(ctx, pts[1]!, pts[0]!, head, color);
    }
    ctx.restore();
  }
  for (const text of geo.texts) {
    drawText(scope, text, d.textColor ?? d.color);
  }
  if (e.state === 'hovered' || e.state === 'selected') {
    for (const handle of geo.handles) {
      ctx.beginPath();
      ctx.arc(handle.x * hpr, handle.y * vpr, HANDLE_RADIUS * hpr, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 1.5 * hpr;
      ctx.strokeStyle = d.color;
      ctx.setLineDash([]);
      ctx.stroke();
    }
  }
  ctx.restore();
}
