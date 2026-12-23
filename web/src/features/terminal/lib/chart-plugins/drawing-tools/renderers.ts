import type { BitmapCoordinatesRenderingScope } from 'fancy-canvas';
import type { DrawingLine, DrawingLineStyle } from '../../../pages/trading/constants.ts';
import { lineTextAngle } from '../lineText.ts';
import {
  alignStrokePixel,
  drawSmoothHairline,
  segmentStrokeWidthPixels,
} from '../strokePixels.ts';
import { getFibSettings, type FibSettings } from './fibonacci.ts';
import { isFreehandPath, pathPattern, patternNeckline } from './pathPatterns.ts';
import {
  CHANNEL_OPTIONS,
  ELLIPSE_OPTIONS,
  NOTE_OPTIONS,
  PATH_OPTIONS,
  PRICE_NOTE_OPTIONS,
  statOptions,
  TRENDLINE_OPTIONS,
  TRIANGLE_OPTIONS,
  VERTICAL_OPTIONS,
} from './extra-tools/settings/builtin.settings.ts';
import { renderExtra } from './extraRenderer.ts';
import { renderPosition } from './positionRenderer.ts';
import { renderRectangle } from './rectangleRenderer.ts';
import { layoutDrawingText, textFont, wrapTextLines } from './textLayout.ts';
import type { DrawCtxInfo, ResolvedEntry, ResolvedFibLevel } from './types.ts';

export { wrapTextLines };

const HANDLE_RADIUS = 5;
const LINE_WIDTH = 2;
const RECT_FILL_ALPHA = 0.14;

interface BPt {
  x: number;
  y: number;
}

function hexToRgba(hex: string, alpha: number): string {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!m) {
    return hex;
  }

  return `rgba(${parseInt(m[1]!, 16)}, ${parseInt(m[2]!, 16)}, ${parseInt(m[3]!, 16)}, ${alpha})`;
}

function toBitmap(scope: BitmapCoordinatesRenderingScope, x: number, y: number): BPt {
  return {
    x: Math.round(x * scope.horizontalPixelRatio),
    y: Math.round(y * scope.verticalPixelRatio),
  };
}

function showHandles(e: ResolvedEntry): boolean {
  return e.state === 'hovered' || e.state === 'selected';
}

// Dash pattern (media px) for each drawing line style.
function dashFor(style: DrawingLineStyle | undefined): readonly number[] | undefined {
  if (style === 'dashed') {
    return [6, 6];
  }
  if (style === 'dotted') {
    return [2, 3];
  }
  if (style === 'dash-dot') {
    return [6, 3, 1, 3];
  }

  return undefined;
}

function applyDash(
  scope: BitmapCoordinatesRenderingScope,
  dash: readonly number[] | undefined,
): void {
  if (!dash) {
    return;
  }
  scope.context.setLineDash(dash.map((v) => v * scope.horizontalPixelRatio));
}

function strokeLine(
  scope: BitmapCoordinatesRenderingScope,
  a: BPt,
  b: BPt,
  color: string,
  widthMedia: number,
  dash?: readonly number[],
  opacity = 1,
  allowSubpixel = false,
): void {
  const ctx = scope.context;
  ctx.save();
  ctx.strokeStyle = color;
  const physicalWidth = segmentStrokeWidthPixels(
    widthMedia,
    scope.horizontalPixelRatio,
    scope.verticalPixelRatio,
    b.x - a.x,
    b.y - a.y,
    allowSubpixel,
  );
  ctx.lineWidth = physicalWidth;
  ctx.globalAlpha *= Math.max(0, Math.min(1, opacity));
  if (
    drawSmoothHairline(
      ctx,
      a,
      b,
      physicalWidth,
      scope.bitmapSize,
      dash?.map((value) => value * scope.horizontalPixelRatio),
    )
  ) {
    ctx.restore();

    return;
  }
  applyDash(scope, dash);
  ctx.beginPath();
  const x = a.x === b.x ? alignStrokePixel(a.x, physicalWidth) : null;
  const y = a.y === b.y ? alignStrokePixel(a.y, physicalWidth) : null;
  ctx.moveTo(x ?? a.x, y ?? a.y);
  ctx.lineTo(x ?? b.x, y ?? b.y);
  ctx.stroke();
  ctx.restore();
}

function drawHandle(scope: BitmapCoordinatesRenderingScope, p: BPt, color: string): void {
  const ctx = scope.context;
  ctx.save();
  ctx.beginPath();
  ctx.arc(p.x, p.y, HANDLE_RADIUS * scope.horizontalPixelRatio, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.lineWidth = 1.5 * scope.horizontalPixelRatio;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.restore();
}

export function renderEntry(
  scope: BitmapCoordinatesRenderingScope,
  e: ResolvedEntry,
  info: DrawCtxInfo,
): void {
  switch (e.d.type) {
    case 'trendline':
      renderTrendline(scope, e);
      break;
    case 'path':
      renderPath(scope, e);
      break;
    case 'horizontal':
      renderHorizontal(scope, e);
      break;
    case 'rectangle':
      renderRectangle(scope, e);
      break;
    case 'fibonacci':
      renderFibonacci(scope, e);
      break;
    case 'position':
      renderPosition(scope, e, info);
      break;
    case 'vertical':
      renderVertical(scope, e);
      break;
    case 'channel':
      renderChannel(scope, e);
      break;
    case 'ellipse':
      renderEllipse(scope, e);
      break;
    case 'arrow':
      renderArrow(scope, e);
      break;
    case 'triangle':
      renderTriangle(scope, e);
      break;
    case 'text':
      renderText(scope, e);
      break;
    case 'price-note':
    case 'note':
      renderPriceNote(scope, e, info);
      break;
    case 'fibextension':
      renderFibonacci(scope, e);
      break;
    default:
      renderExtra(scope, e);
      break;
  }

  if (['ellipse', 'triangle', 'path'].includes(e.d.type) && e.d.text?.trim()) {
    const points =
      e.d.type === 'path'
        ? e.path
        : e.x1 != null && e.x2 != null && e.y1 != null && e.y2 != null
          ? [
              { x: e.x1, y: e.y1 },
              { x: e.x2, y: e.y2 },
            ]
          : undefined;
    if (points?.length) {
      const xs = points.map((p) => p.x);
      const ys = points.map((p) => p.y);
      const left = xs.reduce((a, b) => Math.min(a, b));
      const right = xs.reduce((a, b) => Math.max(a, b));
      const top = ys.reduce((a, b) => Math.min(a, b));
      const bottom = ys.reduce((a, b) => Math.max(a, b));
      const y =
        e.d.textPosition === 'middle'
          ? (top + bottom) / 2
          : e.d.textPosition === 'below'
            ? bottom
            : top;
      const label = { ...e, d: { ...e.d, textAlongLine: false } };
      renderTrendlineText(
        scope,
        label,
        layoutTrendlineText(scope, label, { x1: left, y1: y, x2: right, y2: y }),
      );
    }
  }

  /** Smoothed round-capped stroke; the highlighter is wide and translucent. */
  function renderFreehand(
    scope: BitmapCoordinatesRenderingScope,
    e: ResolvedEntry,
    bitmap: Array<{ x: number; y: number }>,
  ): void {
    const ctx = scope.context;
    const highlighter = e.d.pathKind === 'highlighter';
    ctx.save();
    ctx.strokeStyle = e.d.color;
    ctx.globalAlpha = e.d.opacity ?? (highlighter ? 0.35 : 1);
    ctx.lineWidth = Math.max(
      1,
      (e.d.width ?? (highlighter ? 14 : 2)) * scope.horizontalPixelRatio,
    );
    ctx.lineCap = highlighter ? 'butt' : 'round';
    ctx.lineJoin = 'round';
    applyDash(scope, highlighter ? [] : dashFor(e.d.lineStyle));
    ctx.beginPath();
    ctx.moveTo(bitmap[0]!.x, bitmap[0]!.y);
    for (let i = 1; i < bitmap.length - 1; i++) {
      const current = bitmap[i]!;
      const next = bitmap[i + 1]!;
      ctx.quadraticCurveTo(
        current.x,
        current.y,
        (current.x + next.x) / 2,
        (current.y + next.y) / 2,
      );
    }
    const last = bitmap[bitmap.length - 1]!;
    ctx.lineTo(last.x, last.y);
    ctx.stroke();
    ctx.restore();
    if (showHandles(e)) {
      drawHandle(scope, bitmap[0]!, e.d.color);
      drawHandle(scope, last, e.d.color);
    }
  }

  function renderPath(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
    const points = e.path;
    if (!points || points.length < 2) {
      return;
    }
    const ctx = scope.context;
    const hpr = scope.horizontalPixelRatio;
    const vpr = scope.verticalPixelRatio;
    const bitmap = points.map((point) => ({ x: point.x * hpr, y: point.y * vpr }));
    if (isFreehandPath(e.d)) {
      renderFreehand(scope, e, bitmap);

      return;
    }
    const pattern = pathPattern(e.d);
    const pathOptions = pattern || e.d.elliottPattern ? null : PATH_OPTIONS.read(e.d);
    const closed = pathOptions ? pathOptions.closePath : e.d.pathKind === 'polyline';
    const filled = pathOptions ? pathOptions.fill : e.d.pathKind === 'polyline';
    const showLabels = e.d.pathPattern
      ? e.d.showPatternLabels !== false
      : e.d.showWaveLabels !== false;
    const labels =
      pattern && showLabels
        ? points.flatMap((point, index) => {
            const label = pattern.labels[index];
            if (!label) {
              return [];
            }
            const previous = points[Math.max(0, index - 1)]!;
            const next = points[Math.min(points.length - 1, index + 1)]!;
            const d = {
              ...e.d,
              text: label,
              textAlongLine: false,
              textPosition:
                e.d.textPosition ??
                (point.y <= (previous.y + next.y) / 2
                  ? ('above' as const)
                  : ('below' as const)),
            };
            const entry = { ...e, d };
            const text = layoutTrendlineText(scope, entry, {
              x1: point.x,
              y1: point.y,
              x2: point.x,
              y2: point.y,
            });

            return [{ index, entry, text }];
          })
        : [];
    ctx.save();
    if (e.d.textPosition === 'middle') {
      labels.forEach((label) => {
        if (label.text) {
          clipTrendlineText(scope, label.entry.d, label.text);
        }
      });
    }
    if (pattern?.fills) {
      ctx.fillStyle = hexToRgba(e.d.fillColor ?? e.d.color, e.d.fillOpacity ?? 0.14);
      for (const [a, b, c] of pattern.fills) {
        const pa = bitmap[a];
        const pb = bitmap[b];
        const pc = bitmap[c];
        if (!pa || !pb || !pc) {
          continue;
        }
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.lineTo(pc.x, pc.y);
        ctx.closePath();
        ctx.fill();
      }
    }
    if (pattern?.connectors) {
      for (const [a, b] of pattern.connectors) {
        const pa = bitmap[a];
        const pb = bitmap[b];
        if (pa && pb) {
          strokeLine(scope, pa, pb, e.d.color, 1, [4, 4], 0.7);
        }
      }
    }
    if (filled && bitmap.length > 2) {
      ctx.fillStyle = hexToRgba(e.d.fillColor ?? e.d.color, e.d.fillOpacity ?? 0.15);
      ctx.beginPath();
      ctx.moveTo(bitmap[0]!.x, bitmap[0]!.y);
      bitmap.slice(1).forEach((point) => ctx.lineTo(point.x, point.y));
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = e.d.color;
    ctx.globalAlpha = e.d.opacity ?? 1;
    ctx.lineWidth = Math.max(1, (e.d.width ?? 2) * hpr);
    applyDash(scope, dashFor(e.d.lineStyle));
    ctx.beginPath();
    ctx.moveTo(bitmap[0]!.x, bitmap[0]!.y);
    bitmap.slice(1).forEach((point) => ctx.lineTo(point.x, point.y));
    if (closed) {
      ctx.closePath();
    }
    ctx.stroke();
    if (pattern?.neckline && e.d.showNeckline !== false) {
      const neckline = patternNeckline(bitmap);
      if (neckline) {
        strokeLine(scope, neckline.a, neckline.b, e.d.color, e.d.width ?? 2, [6, 4]);
      }
    }
    if (e.d.arrowEnd) {
      drawArrowhead(
        scope,
        bitmap[bitmap.length - 2]!,
        bitmap[bitmap.length - 1]!,
        e.d.color,
      );
    }
    if (e.d.arrowStart && !closed) {
      drawArrowhead(scope, bitmap[1]!, bitmap[0]!, e.d.color);
    }
    ctx.restore();
    labels.forEach((label) => renderTrendlineText(scope, label.entry, label.text));
    if (showHandles(e)) {
      bitmap.forEach((point, index) => {
        const text = labels.find((label) => label.index === index)?.text;
        if (
          e.d.textPosition !== 'middle' ||
          !text ||
          !pointInTrendlineText(text, point)
        ) {
          drawHandle(scope, point, e.d.color);
        }
      });
    }
  }
}

// ── Parity tools: vertical / channel / shapes / text ─────────────────────────

function renderVertical(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  if (e.x1 === null) {
    return;
  }
  const x = Math.round(e.x1 * scope.horizontalPixelRatio);
  const span = verticalSpan(e, scope.bitmapSize.height / scope.verticalPixelRatio);
  const top = Math.round(span.top * scope.verticalPixelRatio);
  const bottom = Math.round(span.bottom * scope.verticalPixelRatio);
  withLineText(scope, e, { x1: e.x1, y1: span.top, x2: e.x1, y2: span.bottom }, () =>
    strokeLine(
      scope,
      { x, y: top },
      { x, y: bottom },
      e.d.color,
      e.d.width ?? 1.5,
      dashFor(e.d.lineStyle),
      1,
      e.d.subpixelWidth === true,
    ),
  );
  if (showHandles(e)) {
    drawHandle(
      scope,
      {
        x,
        y:
          span.half && e.y1 != null
            ? Math.round(e.y1 * scope.verticalPixelRatio)
            : Math.round(scope.bitmapSize.height / 2),
      },
      e.d.color,
    );
  }
}

/** Media-pixel vertical extent of a vertical line (full or half-line). */
export function verticalSpan(
  e: ResolvedEntry,
  height: number,
): { top: number; bottom: number; half: boolean } {
  const extend = VERTICAL_OPTIONS.read(e.d).extend;
  if (extend === 'both' || e.y1 == null) {
    return { top: 0, bottom: height, half: false };
  }

  return extend === 'up'
    ? { top: 0, bottom: e.y1, half: true }
    : { top: e.y1, bottom: height, half: true };
}

// Parallel channel: the main anchor line plus a copy offset by (price3 − price1),
// with a translucent fill between them.
function renderChannel(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) {
    return;
  }
  if (e.y3 == null) {
    return;
  }
  const dy = e.y3 - e.y1;
  const options = CHANNEL_OPTIONS.read(e.d);
  const handleA1 = toBitmap(scope, e.x1, e.y1);
  const handleB1 = toBitmap(scope, e.x2, e.y2);
  const handleA2 = toBitmap(scope, e.x1, e.y3);
  const segs = e.channel ?? {
    main: { x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2 },
    offset: { x1: e.x1, y1: e.y3, x2: e.x2, y2: e.y2 + dy },
    middle: { x1: e.x1, y1: e.y1 + dy / 2, x2: e.x2, y2: e.y2 + dy / 2 },
  };
  const a1 = toBitmap(scope, segs.main.x1, segs.main.y1);
  const b1 = toBitmap(scope, segs.main.x2, segs.main.y2);
  const a2 = toBitmap(scope, segs.offset.x1, segs.offset.y1);
  const b2 = toBitmap(scope, segs.offset.x2, segs.offset.y2);
  const ctx = scope.context;
  if (options.showBackground) {
    ctx.save();
    ctx.fillStyle = hexToRgba(e.d.fillColor ?? e.d.color, e.d.fillOpacity ?? 0.1);
    ctx.beginPath();
    ctx.moveTo(a1.x, a1.y);
    ctx.lineTo(b1.x, b1.y);
    ctx.lineTo(b2.x, b2.y);
    ctx.lineTo(a2.x, a2.y);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  if (options.middleLine.enabled) {
    strokeLine(
      scope,
      toBitmap(scope, segs.middle.x1, segs.middle.y1),
      toBitmap(scope, segs.middle.x2, segs.middle.y2),
      options.middleLine.color,
      options.middleLine.width,
      dashFor(options.middleLine.style),
    );
  }
  const dash = dashFor(e.d.lineStyle);
  withLineText(scope, e, { x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2 }, () => {
    strokeLine(scope, a1, b1, e.d.color, e.d.width ?? LINE_WIDTH, dash);
    strokeLine(scope, a2, b2, e.d.color, e.d.width ?? LINE_WIDTH, dash);
  });
  if (showHandles(e)) {
    drawHandle(scope, handleA1, e.d.color);
    drawHandle(scope, handleB1, e.d.color);
    drawHandle(scope, handleA2, e.d.color);
  }
}

function renderEllipse(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) {
    return;
  }
  const a = toBitmap(scope, e.x1, e.y1);
  const b = toBitmap(scope, e.x2, e.y2);
  const options = ELLIPSE_OPTIONS.read(e.d);
  const ctx = scope.context;
  const cx = (a.x + b.x) / 2;
  const cy = (a.y + b.y) / 2;
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(
    cx,
    cy,
    Math.abs(b.x - a.x) / 2,
    Math.abs(b.y - a.y) / 2,
    0,
    0,
    Math.PI * 2,
  );
  if (options.showBackground) {
    ctx.fillStyle = hexToRgba(
      e.d.fillColor ?? e.d.color,
      e.d.fillOpacity ?? RECT_FILL_ALPHA,
    );
    ctx.fill();
  }
  if (options.border) {
    ctx.strokeStyle = e.d.color;
    ctx.lineWidth = (e.d.width ?? 1.5) * scope.verticalPixelRatio;
    applyDash(scope, dashFor(e.d.lineStyle));
    ctx.stroke();
  }
  ctx.restore();
  if (options.middleLine.enabled) {
    const y = Math.round(cy);
    strokeLine(
      scope,
      { x: options.extendLeft ? 0 : Math.min(a.x, b.x), y },
      { x: options.extendRight ? scope.bitmapSize.width : Math.max(a.x, b.x), y },
      options.middleLine.color,
      options.middleLine.width,
      dashFor(options.middleLine.style),
    );
  }
  if (showHandles(e)) {
    drawRectHandles(scope, a, b, e.d.color);
  }
}

function renderArrow(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) {
    return;
  }
  const a = toBitmap(scope, e.x1, e.y1);
  const b = toBitmap(scope, e.x2, e.y2);
  withLineText(scope, e, { x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2 }, () => {
    strokeLine(scope, a, b, e.d.color, e.d.width ?? LINE_WIDTH, dashFor(e.d.lineStyle));
    if (e.d.arrowEnd !== false) {
      drawArrowhead(scope, a, b, e.d.color);
    }
    if (e.d.arrowStart) {
      drawArrowhead(scope, b, a, e.d.color);
    }
  });
  if (showHandles(e)) {
    drawHandle(scope, a, e.d.color);
    drawHandle(scope, b, e.d.color);
  }
}

function drawArrowhead(
  scope: BitmapCoordinatesRenderingScope,
  from: BPt,
  to: BPt,
  color: string,
): void {
  const ctx = scope.context;
  const ang = Math.atan2(to.y - from.y, to.x - from.x);
  const len = 12 * scope.horizontalPixelRatio;
  const spread = Math.PI / 7;
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - len * Math.cos(ang - spread), to.y - len * Math.sin(ang - spread));
  ctx.lineTo(to.x - len * Math.cos(ang + spread), to.y - len * Math.sin(ang + spread));
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function renderTriangle(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) {
    return;
  }
  const a = toBitmap(scope, e.x1, e.y1);
  const b = toBitmap(scope, e.x2, e.y2);
  const ctx = scope.context;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo((a.x + b.x) / 2, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.lineTo(a.x, b.y);
  ctx.closePath();
  const options = TRIANGLE_OPTIONS.read(e.d);
  if (options.showBackground) {
    ctx.fillStyle = hexToRgba(
      e.d.fillColor ?? e.d.color,
      e.d.fillOpacity ?? RECT_FILL_ALPHA,
    );
    ctx.fill();
  }
  if (options.border) {
    ctx.strokeStyle = e.d.color;
    ctx.lineWidth = (e.d.width ?? 1.5) * scope.verticalPixelRatio;
    applyDash(scope, dashFor(e.d.lineStyle));
    ctx.stroke();
  }
  ctx.restore();
  if (showHandles(e)) {
    drawHandle(scope, a, e.d.color);
    drawHandle(scope, b, e.d.color);
  }
}

function renderText(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  if (e.x1 === null || e.y1 === null) {
    return;
  }
  const ctx = scope.context;
  const hpr = scope.horizontalPixelRatio;
  const vpr = scope.verticalPixelRatio;
  const layout = layoutDrawingText(e.d, e.x1, e.y1);
  const box = {
    x: layout.x * hpr,
    y: layout.y * vpr,
    width: layout.width * hpr,
    height: layout.height * vpr,
  };

  ctx.save();
  ctx.globalAlpha = e.d.opacity ?? 1;
  if (e.d.textBg) {
    ctx.fillStyle = e.d.textBgColor ?? '#1e222d';
    roundedRect(ctx, box, 3 * hpr);
    ctx.fill();
  }
  if (e.d.textBorder) {
    ctx.strokeStyle = e.d.textBorderColor ?? e.d.color;
    ctx.lineWidth = hpr;
    roundedRect(ctx, box, 3 * hpr);
    ctx.stroke();
  }

  ctx.font = textFont(e.d, layout.fontSize * vpr);
  ctx.textBaseline = 'middle';
  ctx.fillStyle = e.d.color;
  ctx.textAlign = layout.align;
  const pad = layout.padding * hpr;
  const textX =
    layout.align === 'left'
      ? box.x + pad
      : layout.align === 'right'
        ? box.x + box.width - pad
        : box.x + box.width / 2;
  const lineH = layout.lineHeight * vpr;
  layout.lines.forEach((line, index) =>
    ctx.fillText(line, textX, box.y + layout.padding * vpr + (index + 0.5) * lineH),
  );

  if (showHandles(e)) {
    // A quiet outline: solid when selected, faint on hover.
    ctx.globalAlpha = e.state === 'selected' ? 0.9 : 0.45;
    ctx.strokeStyle = e.d.color;
    ctx.lineWidth = hpr;
    roundedRect(
      ctx,
      {
        x: box.x - 2 * hpr,
        y: box.y - 2 * vpr,
        width: box.width + 4 * hpr,
        height: box.height + 4 * vpr,
      },
      4 * hpr,
    );
    ctx.stroke();
  }
  ctx.restore();
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  box: { x: number; y: number; width: number; height: number },
  radius: number,
) {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(box.x, box.y, box.width, box.height, radius);
  } else {
    ctx.rect(box.x, box.y, box.width, box.height);
  }
}

function renderPriceNote(
  scope: BitmapCoordinatesRenderingScope,
  e: ResolvedEntry,
  info: DrawCtxInfo,
): void {
  if (e.x1 === null || e.y1 === null) {
    return;
  }
  const d = e.d;
  const settings = d.noteSettings ?? {};
  const hpr = scope.horizontalPixelRatio;
  const vpr = scope.verticalPixelRatio;
  const ctx = scope.context;
  const anchor = toBitmap(scope, e.x1, e.y1);
  const decimals = settings.decimalPlaces;
  const options = (d.type === 'price-note' ? PRICE_NOTE_OPTIONS : NOTE_OPTIONS).read(d);
  const priceDisplay =
    'priceDisplay' in options ? (options.priceDisplay as string) : 'auto';
  const priceText =
    d.type === 'price-note' && decimals != null
      ? (d.price + (info.priceOffset ?? 0)).toFixed(Math.max(0, Math.min(8, decimals)))
      : info.priceOffset
        ? info.priceFormat(d.price)
        : d.price.toLocaleString(undefined, { maximumFractionDigits: 8 });
  const text =
    priceDisplay === 'always'
      ? [d.text, priceText].filter(Boolean).join('  ')
      : priceDisplay === 'never'
        ? d.text || ''
        : d.type === 'price-note' && decimals != null
          ? priceText
          : d.text || priceText;
  const size = (d.fontSize ?? 12) * vpr;
  const padX = (settings.padding ?? 8) * hpr;
  const padY = (settings.padding != null ? settings.padding / 2 : 4) * vpr;
  const offsetX = (settings.offsetX ?? 28) * hpr;
  const offsetY = (settings.offsetY ?? -28) * vpr;
  ctx.save();
  ctx.font = textFont(d, size);
  const lines = options.wordWrap
    ? wrapTextLines(ctx, text.split('\n'), options.maxWidth * hpr)
    : [text];
  const lineH = size * 1.35;
  const width = Math.max(...lines.map((line) => ctx.measureText(line).width)) + padX * 2;
  const height = lineH * lines.length + padY * 2;
  const bx = anchor.x + offsetX;
  const by = anchor.y + offsetY - height / 2;
  const lineColor = settings.lineColor ?? d.color;
  const center = { x: bx + width / 2, y: by + height / 2 };
  const horizontal =
    Math.abs(anchor.x - center.x) / width > Math.abs(anchor.y - center.y) / height;
  const connector = horizontal
    ? { x: anchor.x < center.x ? bx : bx + width, y: center.y }
    : { x: center.x, y: anchor.y < center.y ? by : by + height };
  if (settings.showLine !== false) {
    strokeLine(
      scope,
      anchor,
      connector,
      lineColor,
      settings.lineWidth ?? 1,
      [],
      d.opacity,
    );
  }
  ctx.fillStyle = settings.backgroundColor ?? d.color;
  ctx.globalAlpha = settings.backgroundOpacity ?? d.opacity ?? 1;
  ctx.beginPath();
  ctx.roundRect(bx, by, width, height, 5 * hpr);
  ctx.fill();
  if (settings.showBorder) {
    ctx.globalAlpha = d.opacity ?? 1;
    ctx.strokeStyle = settings.borderColor ?? d.color;
    ctx.lineWidth = Math.max(1, (settings.borderWidth ?? 1) * hpr);
    ctx.stroke();
  }
  ctx.globalAlpha = d.opacity ?? 1;
  ctx.fillStyle = settings.textColor ?? '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.textAlign = settings.textAlign ?? 'center';
  const textX =
    ctx.textAlign === 'left'
      ? bx + padX
      : ctx.textAlign === 'right'
        ? bx + width - padX
        : bx + width / 2;
  lines.forEach((line, index) =>
    ctx.fillText(line, textX, by + padY + lineH * (index + 0.5)),
  );
  if (showHandles(e)) {
    drawHandle(scope, anchor, lineColor);
    drawHandle(scope, connector, lineColor);
  }
  ctx.restore();
}

function renderTrendline(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) {
    return;
  }
  const a = toBitmap(scope, e.x1, e.y1);
  const b = toBitmap(scope, e.x2, e.y2);
  const seg = e.seg ?? { x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2 };
  const sa = {
    x: seg.x1 * scope.horizontalPixelRatio,
    y: seg.y1 * scope.verticalPixelRatio,
  };
  const sb = {
    x: seg.x2 * scope.horizontalPixelRatio,
    y: seg.y2 * scope.verticalPixelRatio,
  };
  if (e.d.measure) {
    renderMeasureGuides(scope, e, sa, sb);
  }
  const lineColor = e.d.measure
    ? (e.d.measureSettings?.lineColor ?? e.d.color)
    : e.d.color;
  const text = layoutTrendlineText(scope, e, seg);
  const cutText = text && e.d.textPosition === 'middle';
  if (cutText) {
    scope.context.save();
    clipTrendlineText(scope, e.d, text);
  }
  strokeLine(
    scope,
    sa,
    sb,
    lineColor,
    e.d.width ?? LINE_WIDTH,
    dashFor(e.d.lineStyle),
    e.d.opacity,
    e.d.subpixelWidth === true,
  );
  const arrowColor = e.d.measure
    ? (e.d.measureSettings?.arrowColor ?? e.d.color)
    : e.d.color;
  if (e.d.measure ? e.d.measureSettings?.showArrows !== false : e.d.arrowEnd) {
    drawArrowhead(scope, sa, sb, arrowColor);
  }
  if (e.d.arrowStart) {
    drawArrowhead(scope, sb, sa, arrowColor);
  }
  if (cutText) {
    scope.context.restore();
  }
  renderTrendlineText(scope, e, text);
  if (!e.d.measure && TRENDLINE_OPTIONS.read(e.d).middlePoint) {
    drawMiddlePoint(scope, a, b, lineColor);
  }
  if (showHandles(e)) {
    drawHandle(scope, a, lineColor);
    drawHandle(scope, b, lineColor);
    // The body remains draggable; keep its decorative midpoint handle off the label.
    if (
      !text ||
      !pointInTrendlineText(text, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
    ) {
      drawMidpointHandle(scope, a, b, lineColor);
    }
  }
  if (e.d.alertEnabled) {
    const right = a.x >= b.x ? a : b;
    drawAlertBadge(scope, right.x, right.y);
  }
  if (e.stats && e.stats.length > 0) {
    const options = statOptions(e.d);
    drawStatsBox(scope, options.statsPosition === 'left' ? a : b, e.stats, e.d, a, b, {
      angle: options.showAngle,
      background: hexToRgba(
        options.statsBackground.color,
        options.statsBackground.opacity,
      ),
      text: options.statsTextColor.color,
    });
  }
}

/** Always-visible TradingView "Middle point" marker. */
function drawMiddlePoint(
  scope: BitmapCoordinatesRenderingScope,
  a: BPt,
  b: BPt,
  color: string,
): void {
  const ctx = scope.context;
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(
    (a.x + b.x) / 2,
    (a.y + b.y) / 2,
    3 * scope.horizontalPixelRatio,
    0,
    Math.PI * 2,
  );
  ctx.fill();
  ctx.restore();
}

function renderMeasureGuides(
  scope: BitmapCoordinatesRenderingScope,
  entry: ResolvedEntry,
  a: BPt,
  b: BPt,
): void {
  const settings = entry.d.measureSettings ?? {};
  const ctx = scope.context;
  const left = Math.min(a.x, b.x);
  const top = Math.min(a.y, b.y);
  const width = Math.abs(b.x - a.x);
  const height = Math.abs(b.y - a.y);
  ctx.save();
  if (settings.showBackground !== false) {
    ctx.fillStyle = settings.backgroundColor ?? entry.d.color;
    ctx.globalAlpha = settings.backgroundOpacity ?? 0.12;
    ctx.fillRect(left, top, width, height);
  }
  ctx.globalAlpha = entry.d.opacity ?? 1;
  if (settings.showHorizontal !== false) {
    strokeLine(
      scope,
      { x: left, y: b.y },
      { x: left + width, y: b.y },
      entry.d.color,
      entry.d.width ?? 1,
      [4, 3],
      entry.d.opacity,
    );
  }
  if (settings.showVertical !== false) {
    strokeLine(
      scope,
      { x: b.x, y: top },
      { x: b.x, y: top + height },
      entry.d.color,
      entry.d.width ?? 1,
      [4, 3],
      entry.d.opacity,
    );
  }
  ctx.restore();
}

interface TrendlineTextLayout {
  x: number;
  y: number;
  angle: number;
  font: string;
  size: number;
  lineHeight: number;
  pad: number;
  lines: string[];
  left: number;
  top: number;
  width: number;
  height: number;
  inkLeft: number;
  inkRight: number;
}

function layoutTrendlineText(
  scope: BitmapCoordinatesRenderingScope,
  entry: ResolvedEntry,
  seg: NonNullable<ResolvedEntry['seg']>,
): TrendlineTextLayout | null {
  const d = entry.d;
  if (!d.text?.trim()) {
    return null;
  }
  const ctx = scope.context;
  const hpr = scope.horizontalPixelRatio;
  const vpr = scope.verticalPixelRatio;
  const alignment = d.textAlign ?? 'center';
  const fraction = alignment === 'left' ? 0 : alignment === 'right' ? 1 : 0.5;
  const x = (seg.x1 + (seg.x2 - seg.x1) * fraction + (d.textOffsetX ?? 0)) * hpr;
  const y = (seg.y1 + (seg.y2 - seg.y1) * fraction + (d.textOffsetY ?? 0)) * vpr;
  const size = Math.max(1, d.fontSize ?? 12) * vpr;
  const height = size * 1.3;
  const pad = 4 * hpr;
  const lines = d.text.split('\n');
  const position = d.textPosition ?? 'above';
  const font = `${d.italic ? 'italic ' : ''}${d.bold ? 'bold ' : ''}${size}px ${d.fontFamily ?? 'Arial'}`;
  ctx.save();
  ctx.font = font;
  ctx.textAlign = alignment;
  ctx.textBaseline = 'top';
  const metrics = lines.map((line) => ctx.measureText(line));
  const textWidth = Math.max(...metrics.map((metric) => metric.width));
  ctx.restore();
  const left =
    alignment === 'left' ? 0 : alignment === 'right' ? -textWidth : -textWidth / 2;
  // Italic glyphs can extend past their advance width, especially at large sizes.
  const inkLeft = metrics.reduce(
    (min, metric) => Math.min(min, -(metric.actualBoundingBoxLeft ?? 0)),
    left,
  );
  const inkRight = metrics.reduce(
    (max, metric) => Math.max(max, metric.actualBoundingBoxRight ?? 0),
    left + textWidth,
  );
  const top =
    position === 'above'
      ? -lines.length * height - 4 * vpr
      : position === 'below'
        ? 4 * vpr
        : (-lines.length * height) / 2;

  return {
    x,
    y,
    angle:
      d.textAlongLine === false
        ? 0
        : lineTextAngle((seg.x2 - seg.x1) * hpr, (seg.y2 - seg.y1) * vpr),
    font,
    size,
    lineHeight: height,
    pad,
    lines,
    left,
    top,
    width: textWidth,
    height: lines.length * height,
    inkLeft,
    inkRight,
  };
}

function pointInTrendlineText(text: TrendlineTextLayout, point: BPt): boolean {
  const dx = point.x - text.x;
  const dy = point.y - text.y;
  const cos = Math.cos(text.angle);
  const sin = Math.sin(text.angle);
  const x = dx * cos + dy * sin;
  const y = -dx * sin + dy * cos;

  return (
    x >= text.inkLeft - text.pad &&
    x <= text.inkRight + text.pad &&
    y >= text.top - text.pad &&
    y <= text.top + text.height + text.pad
  );
}

/** Cut the rotated label out of the original stroke so dash phase and hairline smoothing stay continuous. */
function clipTrendlineText(
  scope: BitmapCoordinatesRenderingScope,
  d: DrawingLine,
  text: TrendlineTextLayout,
): void {
  const ctx = scope.context;
  const boxPad = d.textBg || d.textBorder ? text.pad : 0;
  const gapX = boxPad + 2 * scope.horizontalPixelRatio;
  const gapY = boxPad + 2 * scope.verticalPixelRatio;
  ctx.beginPath();
  ctx.rect(0, 0, scope.bitmapSize.width, scope.bitmapSize.height);
  ctx.save();
  ctx.translate(text.x, text.y);
  if (text.angle !== 0) {
    ctx.rotate(text.angle);
  }
  ctx.rect(
    text.inkLeft - gapX,
    text.top - gapY,
    text.inkRight - text.inkLeft + gapX * 2,
    text.height + gapY * 2,
  );
  ctx.restore();
  ctx.clip('evenodd');
}

function renderTrendlineText(
  scope: BitmapCoordinatesRenderingScope,
  entry: ResolvedEntry,
  text: TrendlineTextLayout | null,
): void {
  if (!text) {
    return;
  }
  const d = entry.d;
  const ctx = scope.context;
  const hpr = scope.horizontalPixelRatio;
  const vpr = scope.verticalPixelRatio;
  const { lines, left, top, size, lineHeight, width, height, pad } = text;
  const alignment = d.textAlign ?? 'center';
  ctx.save();
  ctx.translate(text.x, text.y);
  if (d.textAlongLine !== false) {
    ctx.rotate(text.angle);
  }
  ctx.font = text.font;
  ctx.textAlign = alignment;
  ctx.textBaseline = 'top';
  if (d.textBg) {
    ctx.fillStyle = d.textBgColor ?? '#1e222d';
    ctx.fillRect(left - pad, top - pad, width + pad * 2, height + pad * 2);
  }
  if (d.textBorder) {
    ctx.strokeStyle = d.textBorderColor ?? d.textColor ?? d.color;
    ctx.lineWidth = hpr;
    ctx.setLineDash([]);
    ctx.strokeRect(left - pad, top - pad, width + pad * 2, height + pad * 2);
  }
  ctx.fillStyle = d.textColor ?? d.color;
  lines.forEach((line, index) => {
    ctx.fillText(line, 0, top + index * lineHeight);
    if (d.underline) {
      const width = ctx.measureText(line).width;
      const lineLeft =
        alignment === 'left' ? 0 : alignment === 'right' ? -width : -width / 2;
      ctx.fillRect(
        lineLeft,
        top + index * lineHeight + size + vpr,
        width,
        Math.max(1, vpr),
      );
    }
  });
  ctx.restore();
}

function withLineText(
  scope: BitmapCoordinatesRenderingScope,
  entry: ResolvedEntry,
  segment: NonNullable<ResolvedEntry['seg']>,
  stroke: () => void,
): void {
  const text = layoutTrendlineText(scope, entry, segment);
  const cut = text && entry.d.textPosition === 'middle';
  if (cut) {
    scope.context.save();
    clipTrendlineText(scope, entry.d, text);
  }
  stroke();
  if (cut) {
    scope.context.restore();
  }
  renderTrendlineText(scope, entry, text);
}

// Smaller square handle at the anchor midpoint — grabbing it body-drags the
// whole line (the hit-test already treats the line body as a move target).
function drawMidpointHandle(
  scope: BitmapCoordinatesRenderingScope,
  a: BPt,
  b: BPt,
  color: string,
): void {
  const ctx = scope.context;
  const half = 3 * scope.horizontalPixelRatio;
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5 * scope.horizontalPixelRatio;
  ctx.beginPath();
  ctx.rect(mx - half, my - half, half * 2, half * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

// Δprice / % / bars / angle readout near an anchor (TV-style).
function drawStatsBox(
  scope: BitmapCoordinatesRenderingScope,
  at: BPt,
  stats: string[],
  d: { color: string },
  from: BPt,
  to: BPt,
  look: { angle: boolean; background: string; text: string },
): void {
  const ctx = scope.context;
  const hpr = scope.horizontalPixelRatio;
  const vpr = scope.verticalPixelRatio;
  const angleDeg = Math.round((Math.atan2(from.y - to.y, to.x - from.x) * 180) / Math.PI);
  const lines = look.angle ? [...stats, `${angleDeg}°`] : stats;
  if (!lines.length) {
    return;
  }
  ctx.save();
  ctx.font = `${Math.round(10 * vpr)}px monospace`;
  const lineH = 13 * vpr;
  const pad = 6 * hpr;
  const width = Math.max(...lines.map((l) => ctx.measureText(l).width)) + pad * 2;
  const height = lines.length * lineH + pad;
  const x = Math.min(at.x + 10 * hpr, scope.bitmapSize.width - width);
  const y = Math.min(at.y + 10 * vpr, scope.bitmapSize.height - height);
  ctx.fillStyle = look.background;
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, 4 * hpr);
  ctx.fill();
  ctx.strokeStyle = d.color;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = look.text;
  ctx.textBaseline = 'top';
  lines.forEach((line, i) => {
    ctx.fillText(line, x + pad, y + pad / 2 + i * lineH);
  });
  ctx.restore();
}

function renderHorizontal(
  scope: BitmapCoordinatesRenderingScope,
  e: ResolvedEntry,
): void {
  if (e.y1 === null) {
    return;
  }
  const y = Math.round(e.y1 * scope.verticalPixelRatio);
  withLineText(
    scope,
    e,
    {
      x1: 0,
      y1: e.y1,
      x2: scope.bitmapSize.width / scope.horizontalPixelRatio,
      y2: e.y1,
    },
    () =>
      strokeLine(
        scope,
        { x: 0, y },
        { x: scope.bitmapSize.width, y },
        e.d.color,
        e.d.width ?? 1.5,
        dashFor(e.d.lineStyle),
        1,
        e.d.subpixelWidth === true,
      ),
  );
  if (showHandles(e)) {
    drawHandle(scope, { x: Math.round(scope.bitmapSize.width / 2), y }, e.d.color);
  }
  if (e.d.alertEnabled) {
    drawAlertBadge(scope, scope.bitmapSize.width - 14 * scope.horizontalPixelRatio, y);
  }
}

// Amber bell dot marking a line that fires an alert when price crosses it.
function drawAlertBadge(
  scope: BitmapCoordinatesRenderingScope,
  x: number,
  y: number,
): void {
  const ctx = scope.context;
  const r = 4 * scope.horizontalPixelRatio;
  ctx.save();
  ctx.fillStyle = '#f0b90b';
  ctx.strokeStyle = '#1b1f2a';
  ctx.lineWidth = scope.horizontalPixelRatio;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawRectHandles(
  scope: BitmapCoordinatesRenderingScope,
  a: BPt,
  b: BPt,
  color: string,
): void {
  drawHandle(scope, a, color);
  drawHandle(scope, b, color);
  drawHandle(scope, { x: a.x, y: b.y }, color);
  drawHandle(scope, { x: b.x, y: a.y }, color);
}

function renderFibonacci(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry): void {
  if (e.x1 === null || e.x2 === null) {
    return;
  }
  const settings = e.fibSettings ?? getFibSettings(e.d);
  const levels = [...(e.fibLevels ?? [])].sort((a, b) => a.level - b.level);
  const range = e.fibRange ?? { x1: Math.min(e.x1, e.x2), x2: Math.max(e.x1, e.x2) };
  const xA = Math.max(0, Math.round(range.x1 * scope.horizontalPixelRatio));
  const xB = Math.min(
    scope.bitmapSize.width,
    Math.round(range.x2 * scope.horizontalPixelRatio),
  );
  const ctx = scope.context;
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.beginPath();
  ctx.rect(0, 0, scope.bitmapSize.width, scope.bitmapSize.height);
  ctx.clip();
  const labels = layoutFibLabels(scope, levels, settings, xA, xB, e.d);
  if (xB >= xA) {
    if (settings.showFills) {
      renderFibBands(scope, levels, settings, xA, xB);
    }
    for (const level of levels) {
      renderFibLevel(
        scope,
        level,
        e.d,
        settings,
        xA,
        xB,
        labels.find((l) => l.id === level.style.id),
      );
    }
  }
  for (const label of labels) {
    renderFibLabel(scope, label, settings);
  }
  renderFibConnector(scope, e, settings);
  ctx.restore();
}

function renderFibBands(
  scope: BitmapCoordinatesRenderingScope,
  levels: ResolvedFibLevel[],
  settings: FibSettings,
  xA: number,
  xB: number,
): void {
  const ctx = scope.context;
  for (let i = 0; i < levels.length - 1; i++) {
    const start = levels[i]!;
    const end = levels[i + 1]!;
    const mode = start.style.fillStyle ?? settings.fillStyle;
    const alpha = start.style.fillOpacity ?? settings.fillOpacity;
    if (
      start.y === null ||
      end.y === null ||
      start.style.fillVisible === false ||
      alpha <= 0 ||
      (mode === 'alternating' && i % 2 === 1)
    ) {
      continue;
    }
    const yA = Math.round(start.y * scope.verticalPixelRatio);
    const yB = Math.round(end.y * scope.verticalPixelRatio);
    const color1 = start.style.fillColor ?? end.color;
    const color2 = start.style.fillColor2 ?? start.color;
    ctx.save();
    if (mode === 'gradient') {
      const gradient =
        settings.gradientDirection === 'horizontal'
          ? ctx.createLinearGradient(xA, 0, xB, 0)
          : ctx.createLinearGradient(0, yA, 0, yB);
      gradient.addColorStop(0, hexToRgba(color1, alpha));
      gradient.addColorStop(1, hexToRgba(color2, alpha));
      ctx.fillStyle = gradient;
    } else {
      ctx.fillStyle = hexToRgba(color1, alpha);
    }
    ctx.fillRect(xA, Math.min(yA, yB), xB - xA, Math.abs(yB - yA));
    ctx.restore();
  }
}

interface FibLabelBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  lines: string[];
  font: string;
  lineHeight: number;
  color: string;
}

function layoutFibLabels(
  scope: BitmapCoordinatesRenderingScope,
  levels: ResolvedFibLevel[],
  s: FibSettings,
  xA: number,
  xB: number,
  d: DrawingLine,
): FibLabelBox[] {
  if (!s.showLabels || xB < xA) {
    return [];
  }
  const ctx = scope.context;
  const boxes: FibLabelBox[] = [];
  const rx = scope.horizontalPixelRatio;
  const ry = scope.verticalPixelRatio;
  for (const level of [...levels].sort((a, b) => (a.y ?? 0) - (b.y ?? 0))) {
    if (level.y === null || !level.label || level.style.labelVisible === false) {
      continue;
    }
    const fontSize = level.style.fontSize ?? s.fontSize;
    const font = `${s.italic ? 'italic ' : ''}${s.bold ? 'bold ' : ''}${fontSize * ry}px ${s.fontFamily}`;
    ctx.font = font;
    const lines = level.label.split('\n');
    const lineHeight = fontSize * 1.35 * ry;
    const width = Math.min(
      Math.max(1, scope.bitmapSize.width - 8 * rx),
      Math.max(...lines.map((l) => ctx.measureText(l).width)) + 8 * rx,
    );
    const height = lines.length * lineHeight + 4 * ry;
    const padding = s.labelPadding * rx;
    let x =
      s.labelHorizontal === 'center'
        ? (xA + xB - width) / 2
        : s.labelHorizontal === 'right'
          ? xB - width - padding
          : s.labelHorizontal === 'outside-left'
            ? xA - width - padding
            : s.labelHorizontal === 'outside-right'
              ? xB + padding
              : xA + padding;
    let y =
      level.y * ry -
      (s.labelVertical === 'above'
        ? height + s.labelPadding * ry
        : s.labelVertical === 'middle'
          ? height / 2
          : -s.labelPadding * ry);
    x = Math.max(
      4 * rx,
      Math.min(scope.bitmapSize.width - width - 4 * rx, x + s.labelOffsetX * rx),
    );
    y += s.labelOffsetY * ry;
    if (y + height < 0 || y > scope.bitmapSize.height) {
      continue;
    }
    if (
      s.avoidLabelOverlap &&
      boxes.some(
        (b) =>
          x < b.x + b.width &&
          x + width > b.x &&
          y < b.y + b.height + 2 * ry &&
          y + height > b.y - 2 * ry,
      )
    ) {
      continue;
    }
    boxes.push({
      id: level.style.id,
      x,
      y,
      width,
      height,
      lines,
      font,
      lineHeight,
      color: level.style.textColor ?? d.textColor ?? level.color,
    });
  }

  return boxes;
}

function renderFibLevel(
  scope: BitmapCoordinatesRenderingScope,
  lvl: ResolvedFibLevel,
  drawing: DrawingLine,
  settings: FibSettings,
  xA: number,
  xB: number,
  label?: FibLabelBox,
): void {
  if (lvl.y === null || !settings.showLines || lvl.style.lineVisible === false) {
    return;
  }
  const y = Math.round(lvl.y * scope.verticalPixelRatio);
  const draw = (a: number, b: number) => {
    if (b > a) {
      strokeLine(
        scope,
        { x: a, y },
        { x: b, y },
        lvl.color,
        lvl.style.width ?? drawing.width ?? 1,
        dashFor(lvl.style.lineStyle ?? drawing.lineStyle),
        lvl.style.opacity ?? drawing.opacity ?? 1,
      );
    }
  };
  // Keep text readable even without a label background: a centered label cuts
  // a gap in the level instead of drawing a line through the characters.
  if (
    label &&
    y >= label.y &&
    y <= label.y + label.height &&
    label.x + label.width > xA &&
    label.x < xB
  ) {
    draw(xA, Math.max(xA, label.x - 2 * scope.horizontalPixelRatio));
    draw(Math.min(xB, label.x + label.width + 2 * scope.horizontalPixelRatio), xB);
  } else {
    draw(xA, xB);
  }
}

function renderFibLabel(
  scope: BitmapCoordinatesRenderingScope,
  label: FibLabelBox,
  settings: FibSettings,
): void {
  const ctx = scope.context;
  ctx.save();
  if (settings.labelBackground) {
    ctx.fillStyle = hexToRgba(
      settings.labelBackgroundColor,
      settings.labelBackgroundOpacity,
    );
    ctx.fillRect(label.x, label.y, label.width, label.height);
  }
  if (settings.labelBorder) {
    ctx.strokeStyle = label.color;
    ctx.lineWidth = scope.verticalPixelRatio;
    ctx.setLineDash([]);
    ctx.strokeRect(label.x, label.y, label.width, label.height);
  }
  ctx.font = label.font;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = label.color;
  label.lines.forEach((line, i) =>
    ctx.fillText(
      line,
      label.x + 4 * scope.horizontalPixelRatio,
      label.y + 2 * scope.verticalPixelRatio + i * label.lineHeight,
      Math.max(1, label.width - 8 * scope.horizontalPixelRatio),
    ),
  );
  ctx.restore();
}

// Dashed diagonal between the two anchors, like TradingView's fib trend
// connector — also where the drag handles live.
function renderFibConnector(
  scope: BitmapCoordinatesRenderingScope,
  e: ResolvedEntry,
  settings: FibSettings,
): void {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) {
    return;
  }
  const a = toBitmap(scope, e.x1, e.y1);
  const b = toBitmap(scope, e.x2, e.y2);
  if (settings.showTrendLine) {
    strokeLine(
      scope,
      a,
      b,
      settings.trendColor,
      settings.trendWidth,
      dashFor(settings.trendStyle),
      settings.trendOpacity,
    );
  }
  if (e.d.type === 'fibextension' && e.x3 != null && e.y3 != null) {
    const c = toBitmap(scope, e.x3, e.y3);
    if (settings.showTrendLine) {
      strokeLine(
        scope,
        b,
        c,
        settings.trendColor,
        settings.trendWidth,
        dashFor(settings.trendStyle),
        settings.trendOpacity,
      );
    }
    if (showHandles(e)) {
      drawHandle(scope, c, e.d.color);
    }
  }
  if (showHandles(e)) {
    drawHandle(scope, a, e.d.color);
    drawHandle(scope, b, e.d.color);
  }
}
