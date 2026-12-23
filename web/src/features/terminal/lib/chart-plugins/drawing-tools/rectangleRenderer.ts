import type { BitmapCoordinatesRenderingScope } from 'fancy-canvas';
import { alignStrokePixel, strokeWidthPixels } from '../strokePixels.ts';
import { getRectangleSettings, rectangleTextLines } from './rectangleSettings.ts';
import type { ResolvedEntry } from './types.ts';

const dash = (style?: string) =>
  style === 'dashed'
    ? [6, 4]
    : style === 'dotted'
      ? [2, 3]
      : style === 'dash-dot'
        ? [6, 3, 1, 3]
        : [];
const clamp = (n: number | undefined, fallback: number, min: number, max: number) =>
  Number.isFinite(n) ? Math.max(min, Math.min(max, n!)) : fallback;

export function renderRectangle(
  scope: BitmapCoordinatesRenderingScope,
  e: ResolvedEntry,
): void {
  if (e.x1 == null || e.x2 == null || e.y1 == null || e.y2 == null) {
    return;
  }
  const { context: ctx, horizontalPixelRatio: hpr, verticalPixelRatio: vpr } = scope;
  const d = e.d;
  const s = getRectangleSettings(d);
  const left = e.projectedRange?.x1 ?? Math.min(e.x1, e.x2);
  const right = e.projectedRange?.x2 ?? Math.max(e.x1, e.x2);
  const top = Math.min(e.y1, e.y2);
  const bottom = Math.max(e.y1, e.y2);
  const width = right - left;
  const height = bottom - top;
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.scale(hpr, vpr);
  ctx.beginPath();
  ctx.rect(0, 0, scope.bitmapSize.width / hpr, scope.bitmapSize.height / vpr);
  ctx.clip();
  const path = () => {
    ctx.beginPath();
    ctx.roundRect(
      left,
      top,
      width,
      height,
      Math.min(s.cornerRadius, width / 2, height / 2),
    );
  };
  if (s.showFill) {
    ctx.globalAlpha = clamp(d.fillOpacity, 0.14, 0, 1);
    if (s.fillStyle === 'gradient') {
      const gradient = ctx.createLinearGradient(0, top, 0, bottom || 1);
      gradient.addColorStop(0, d.fillColor ?? d.color);
      gradient.addColorStop(1, s.fillColor2);
      ctx.fillStyle = gradient;
    } else {
      ctx.fillStyle = d.fillColor ?? d.color;
    }
    path();
    ctx.fill();
  }
  ctx.globalAlpha = clamp(d.opacity, 1, 0, 1);
  if (s.showBorder) {
    const widthMedia = clamp(d.width, 1.5, 0.1, 10);
    const widthPixels = strokeWidthPixels(widthMedia, hpr, d.subpixelWidth === true);
    const alignedLeft = alignStrokePixel(left * hpr, widthPixels) / hpr;
    const alignedRight = alignStrokePixel(right * hpr, widthPixels) / hpr;
    const alignedTop = alignStrokePixel(top * vpr, widthPixels) / vpr;
    const alignedBottom = alignStrokePixel(bottom * vpr, widthPixels) / vpr;
    ctx.strokeStyle = d.color;
    ctx.lineWidth = widthPixels / hpr;
    ctx.setLineDash(dash(d.lineStyle));
    ctx.beginPath();
    ctx.roundRect(
      alignedLeft,
      alignedTop,
      Math.max(0, alignedRight - alignedLeft),
      Math.max(0, alignedBottom - alignedTop),
      Math.min(s.cornerRadius, width / 2, height / 2),
    );
    ctx.stroke();
  }
  const centerLine = (textBox?: {
    left: number;
    right: number;
    top: number;
    bottom: number;
  }) => {
    if (!s.showCenterLine) {
      return;
    }
    const pixels = strokeWidthPixels(s.centerLineWidth, vpr);
    const y = alignStrokePixel(((top + bottom) / 2) * vpr, pixels) / vpr;
    ctx.save();
    ctx.globalAlpha = clamp(d.opacity, 1, 0, 1);
    ctx.strokeStyle = s.centerLineColor;
    ctx.lineWidth = pixels / vpr;
    ctx.setLineDash(dash(s.centerLineStyle));
    const draw = (a: number, b: number) => {
      if (b <= a) {
        return;
      }
      ctx.beginPath();
      ctx.moveTo(a, y);
      ctx.lineTo(b, y);
      ctx.stroke();
    };
    // Like Fibonacci levels, leave a gap around intersecting text even without a background.
    const halfStroke = pixels / vpr / 2;
    if (
      textBox &&
      y + halfStroke >= textBox.top &&
      y - halfStroke <= textBox.bottom &&
      textBox.right > left &&
      textBox.left < right
    ) {
      draw(left, Math.max(left, textBox.left));
      draw(Math.min(right, textBox.right), right);
    } else {
      draw(left, right);
    }
    ctx.restore();
  };
  if (!d.text) {
    centerLine();
  }
  ctx.globalAlpha = 1;
  ctx.setLineDash([]);
  if (d.text) {
    ctx.save();
    const padding = s.textPadding;
    const available = Math.max(1, width - padding * 2);
    const family = ['Arial', 'monospace', 'serif'].includes(d.fontFamily ?? '')
      ? d.fontFamily!
      : 'Arial';
    let size = clamp(d.fontSize, 12, 6, 96);
    const font = () => {
      ctx.font = `${d.italic ? 'italic ' : ''}${d.bold ? 'bold ' : ''}${size}px ${family}`;
    };
    font();
    let lines = rectangleTextLines(
      d.text,
      available,
      (value) => ctx.measureText(value).width,
      s.wrapText,
    );
    if (s.autoFitText && s.textPlacement === 'inside') {
      while (
        size > 6 &&
        (lines.length * size * 1.3 > height - padding * 2 ||
          lines.some((line) => ctx.measureText(line).width > available))
      ) {
        size = Math.max(6, size - 0.5);
        font();
        lines = rectangleTextLines(
          d.text,
          available,
          (value) => ctx.measureText(value).width,
          s.wrapText,
        );
      }
    }
    const lineHeight = size * 1.3;
    const blockHeight = lines.length * lineHeight;
    const align = d.textAlign ?? 'center';
    const offsetX = clamp(d.textOffsetX, 0, -5000, 5000);
    const offsetY = clamp(d.textOffsetY, 0, -5000, 5000);
    const tx =
      (align === 'left'
        ? left + padding
        : align === 'right'
          ? right - padding
          : (left + right) / 2) + offsetX;
    const ty =
      (s.textPlacement === 'above'
        ? top - padding - blockHeight
        : s.textPlacement === 'below'
          ? bottom + padding
          : s.textVertical === 'top'
            ? top + padding
            : s.textVertical === 'bottom'
              ? bottom - padding - blockHeight
              : (top + bottom - blockHeight) / 2) + offsetY;
    const textWidth = Math.max(0, ...lines.map((line) => ctx.measureText(line).width));
    const bx =
      tx - (align === 'center' ? textWidth / 2 : align === 'right' ? textWidth : 0) - 4;
    centerLine({
      left: bx - 2,
      right: bx + textWidth + 10,
      top: ty - 5,
      bottom: ty + blockHeight + 5,
    });
    if (s.clipText && s.textPlacement === 'inside') {
      path();
      ctx.clip();
    }
    if (d.textBg || d.textBorder) {
      ctx.beginPath();
      ctx.roundRect(bx, ty - 3, textWidth + 8, blockHeight + 6, 3);
      if (d.textBg) {
        ctx.globalAlpha = s.textBackgroundOpacity;
        ctx.fillStyle = d.textBgColor ?? '#131722';
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      if (d.textBorder) {
        ctx.strokeStyle = d.textBorderColor ?? d.color;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    ctx.fillStyle = d.textColor ?? d.color;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    lines.forEach((line, index) => {
      const y = ty + (index + 0.5) * lineHeight;
      ctx.fillText(line, tx, y);
      if (d.underline) {
        const w = ctx.measureText(line).width;
        const x = tx - (align === 'center' ? w / 2 : align === 'right' ? w : 0);
        ctx.strokeStyle = d.textColor ?? d.color;
        ctx.lineWidth = Math.max(0.75, size / 16);
        ctx.beginPath();
        ctx.moveTo(x, y + size * 0.5);
        ctx.lineTo(x + w, y + size * 0.5);
        ctx.stroke();
      }
    });
    ctx.restore();
  }
  if (e.state === 'selected' || e.state === 'hovered' || e.state === 'preview') {
    // Resolution places edit anchors on the visible projected boundaries.
    for (const x of [e.x1, e.x2]) {
      for (const y of [e.y1, e.y2]) {
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.strokeStyle = d.color;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}
