import type { BitmapCoordinatesRenderingScope } from 'fancy-canvas';
import { alignStrokePixel, strokeWidthPixels } from '../strokePixels.ts';
import { assessPosition, positionMetrics } from './position.ts';
import {
  getPositionSettings,
  type PositionSettings,
  type PositionStroke,
} from './positionSettings.ts';
import type { DrawCtxInfo, ResolvedEntry } from './types.ts';

const rgba = (color: string, alpha: number) =>
  /^#[a-f0-9]{6}$/i.test(color)
    ? `rgba(${parseInt(color.slice(1, 3), 16)},${parseInt(color.slice(3, 5), 16)},${parseInt(color.slice(5, 7), 16)},${alpha})`
    : color;
const dash = (style: string) =>
  style === 'dashed'
    ? [6, 5]
    : style === 'dotted'
      ? [2, 3]
      : style === 'dash-dot'
        ? [6, 3, 1, 3]
        : [];

function stroke(
  scope: BitmapCoordinatesRenderingScope,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  s: PositionStroke,
) {
  if (!s.visible || s.opacity <= 0) {
    return;
  }
  const ctx = scope.context;
  const rx = scope.horizontalPixelRatio;
  const ry = scope.verticalPixelRatio;
  ctx.save();
  ctx.strokeStyle = s.color;
  ctx.globalAlpha = s.opacity;
  ctx.lineWidth = strokeWidthPixels(s.width, y1 === y2 ? ry : rx);
  ctx.setLineDash(dash(s.style).map((n) => n * rx));
  const y = y1 === y2 ? alignStrokePixel(y1 * ry, ctx.lineWidth) : null;
  ctx.beginPath();
  ctx.moveTo(x1 * rx, y ?? y1 * ry);
  ctx.lineTo(x2 * rx, y ?? y2 * ry);
  ctx.stroke();
  ctx.restore();
}

function zone(
  scope: BitmapCoordinatesRenderingScope,
  xa: number,
  xb: number,
  from: number,
  to: number,
  color: string,
  opacity: number,
  settings: PositionSettings,
) {
  const ctx = scope.context;
  const rx = scope.horizontalPixelRatio;
  const ry = scope.verticalPixelRatio;
  const x = xa * rx;
  const y = Math.min(from, to) * ry;
  const w = (xb - xa) * rx;
  const h = Math.abs(to - from) * ry;
  ctx.save();
  if (settings.showFills && opacity > 0) {
    if (settings.fillStyle === 'gradient') {
      const gradient = ctx.createLinearGradient(0, from * ry, 0, to * ry);
      gradient.addColorStop(0, rgba(color, opacity * 0.25));
      gradient.addColorStop(1, rgba(color, opacity));
      ctx.fillStyle = gradient;
    } else {
      ctx.fillStyle = rgba(color, opacity);
    }
    ctx.fillRect(x, y, w, h);
  }
  if (settings.showBorders && settings.borderOpacity > 0) {
    ctx.strokeStyle = rgba(color, settings.borderOpacity);
    ctx.lineWidth = ry;
    ctx.setLineDash([]);
    // Only vertical edges. Horizontal levels have their own independent style.
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x, y + h);
    ctx.moveTo(x + w, y);
    ctx.lineTo(x + w, y + h);
    ctx.stroke();
  }
  ctx.restore();
}

export function renderPosition(
  scope: BitmapCoordinatesRenderingScope,
  e: ResolvedEntry,
  info: DrawCtxInfo,
): void {
  if (
    e.x1 === null ||
    e.x2 === null ||
    e.y1 === null ||
    e.yStop == null ||
    e.yTarget == null
  ) {
    return;
  }
  const d = e.d;
  const s = getPositionSettings(d, info.accentColor);
  const xa = e.projectedRange?.x1 ?? Math.min(e.x1, e.x2);
  const xb = e.projectedRange?.x2 ?? Math.max(e.x1, e.x2);
  const profit = d.profitColor ?? info.accentColor ?? '#089981';
  const loss = d.lossColor ?? '#f23645';
  const ctx = scope.context;
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.beginPath();
  ctx.rect(0, 0, scope.bitmapSize.width, scope.bitmapSize.height);
  ctx.clip();
  zone(scope, xa, xb, e.y1, e.yTarget, profit, s.profitOpacity, s);
  zone(scope, xa, xb, e.y1, e.yStop, loss, s.lossOpacity, s);
  const progress =
    info.positionProgress?.(d) ?? assessPosition(d, info.positionCandles ?? []);
  if (progress.filled && progress.price != null && progress.time != null) {
    const y = info.priceToY?.(progress.price);
    const x = info.timeToX?.(progress.time);
    if (y != null && x != null) {
      if (s.showProgressFill) {
        zone(
          scope,
          xa,
          Math.min(xb, Math.max(xa, x)),
          e.y1,
          y,
          (progress.price - d.price) * (d.side === 'short' ? -1 : 1) >= 0 ? profit : loss,
          0.12,
          { ...s, showFills: true, showBorders: false },
        );
      }
      if (d.showPositionPriceLine !== false) {
        stroke(scope, xa, e.y1, x, y, {
          visible: true,
          color: d.positionPriceLineColor ?? '#94a3b8',
          width: s.progressWidth,
          opacity: s.progressOpacity,
          style: d.positionPriceLineStyle ?? 'dashed',
        });
      }
    }
  }
  const range = e.positionLineRange ?? { x1: xa, x2: xb };
  stroke(scope, range.x1, e.yTarget, range.x2, e.yTarget, s.targetLine);
  stroke(scope, range.x1, e.yStop, range.x2, e.yStop, s.stopLine);
  stroke(scope, range.x1, e.y1, range.x2, e.y1, {
    visible: true,
    color: d.color,
    width: d.width ?? 1,
    style: d.lineStyle ?? 'dashed',
    opacity: d.opacity ?? 1,
  });
  if (e.state === 'selected' || e.state === 'hovered') {
    const rx = scope.horizontalPixelRatio;
    const ry = scope.verticalPixelRatio;
    const xm = (e.x1 + e.x2) / 2;
    for (const p of [
      { x: xm, y: e.y1 },
      { x: xm, y: e.yTarget },
      { x: xm, y: e.yStop },
      { x: Math.max(e.x1, e.x2), y: e.y1 },
    ]) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x * rx, p.y * ry, 4 * rx, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = d.color;
      ctx.lineWidth = 1.5 * rx;
      ctx.stroke();
      ctx.restore();
    }
  }
  const active = e.state === 'selected' || e.state === 'hovered' || e.state === 'preview';
  if (
    d.showPositionStats !== false &&
    s.statsVisibility !== 'off' &&
    (s.statsVisibility === 'always' ||
      (s.statsVisibility === 'hover' && e.state === 'hovered') ||
      (s.statsVisibility === 'selected' && active))
  ) {
    const m = positionMetrics(d, info.accountEquity);
    const compact = s.statsFormat !== 'full';
    const format = (p: number) =>
      d.pricePrecision == null
        ? info.priceFormat(p)
        : (p + (info.priceOffset ?? 0)).toFixed(
            Math.max(0, Math.min(12, Math.round(d.pricePrecision))),
          );
    const money = (p: number) => `${p < 0 ? '−' : '+'}${Math.abs(p).toFixed(2)}`;
    const detail = (target: boolean) => {
      const distance = target ? m.targetDistance : m.stopDistance;
      const amount = target ? m.reward : -m.risk;
      const basePrice = d.price + (info.priceOffset ?? 0);
      const values = [
        s.showPrice ? format(target ? d.targetPrice! : d.stopPrice!) : '',
        s.showPercent
          ? `${(basePrice ? (distance / Math.abs(basePrice)) * 100 : 0).toFixed(2)}%`
          : '',
        s.showTicks
          ? `${Number((distance / Math.max(d.tickSize ?? 0.01, Number.EPSILON)).toFixed(2))} ticks`
          : '',
        s.showCash ? money(amount) : '',
      ].filter(Boolean);
      if (s.statsFormat === 'minimal') {
        return [
          `${target ? s.targetLabel : s.stopLabel}${s.showCash ? `  ${money(amount)}` : ''}`,
        ];
      }
      const lines = [`${target ? s.targetLabel : s.stopLabel}  ${values.join(' · ')}`];
      if (!compact && s.showBalance) {
        lines.push(
          `Balance ${Number((target ? m.balanceAtTarget : m.balanceAtStop).toFixed(2)).toLocaleString('en-US')}`,
        );
      }

      return lines;
    };
    const status = !progress.filled
      ? 'Not filled'
      : progress.exit === 'target'
        ? 'Target hit'
        : progress.exit === 'stop'
          ? 'Stop hit'
          : 'Open';
    const summary = [
      s.showRiskReward ? `R/R ${m.rewardRisk.toFixed(2)}` : '',
      s.showQuantity
        ? `Qty ${m.quantity.toFixed(Math.max(0, Math.min(8, Math.round(d.quantityPrecision ?? 2))))}`
        : '',
      s.showStatus ? status : '',
    ].filter(Boolean);
    const center = [s.entryLabel + (summary.length ? `  ${summary.join(' · ')}` : '')];
    if (!compact && s.showPnl && progress.filled && progress.price != null) {
      center.push(`P&L ${money(m.pnlAt(progress.price))}`);
    }
    drawTags(scope, s, xa, xb, [
      {
        lines: detail(true),
        y: e.yTarget,
        placement: e.yTarget < e.y1 ? 'above' : 'below',
        color: profit,
      },
      { lines: center, y: e.y1, placement: 'middle', color: d.color },
      {
        lines: detail(false),
        y: e.yStop,
        placement: e.yStop < e.y1 ? 'above' : 'below',
        color: loss,
      },
    ]);
  }
  ctx.restore();
}

function drawTags(
  scope: BitmapCoordinatesRenderingScope,
  s: PositionSettings,
  xa: number,
  xb: number,
  tags: { lines: string[]; y: number; placement: string; color: string }[],
) {
  const ctx = scope.context;
  const rx = scope.horizontalPixelRatio;
  const ry = scope.verticalPixelRatio;
  const pad = s.labelPadding * rx;
  const lineHeight = s.fontSize * 1.35 * ry;
  const occupied: { x: number; y: number; w: number; h: number }[] = [];
  ctx.save();
  ctx.font = `${s.bold ? 'bold ' : ''}${s.fontSize * ry}px ${s.fontFamily}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  for (const tag of tags.sort((a, b) => a.y - b.y)) {
    const width = Math.min(
      scope.bitmapSize.width - 8 * rx,
      Math.max(...tag.lines.map((l) => ctx.measureText(l).width)) + 2 * pad,
    );
    const height = tag.lines.length * lineHeight + 2 * s.labelPadding * ry;
    let x =
      s.labelPosition === 'left'
        ? xa * rx
        : s.labelPosition === 'right'
          ? xb * rx - width
          : s.labelPosition === 'outside-right'
            ? xb * rx + 8 * rx
            : ((xa + xb) / 2) * rx - width / 2;
    let y =
      tag.y * ry +
      (tag.placement === 'above'
        ? -height - 5 * ry
        : tag.placement === 'below'
          ? 5 * ry
          : -height / 2);
    x = Math.max(
      4 * rx,
      Math.min(scope.bitmapSize.width - width - 4 * rx, x + s.labelOffsetX * rx),
    );
    y = Math.max(
      4 * ry,
      Math.min(scope.bitmapSize.height - height - 4 * ry, y + s.labelOffsetY * ry),
    );
    for (const other of occupied) {
      if (
        x < other.x + other.w &&
        x + width > other.x &&
        y < other.y + other.h + 3 * ry &&
        y + height > other.y
      ) {
        y = Math.min(
          scope.bitmapSize.height - height - 4 * ry,
          other.y + other.h + 3 * ry,
        );
      }
    }
    occupied.push({ x, y, w: width, h: height });
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, Math.max(1, width), height, s.labelRadius * rx);
    if (s.labelBackground) {
      ctx.fillStyle = rgba(tag.color, s.labelOpacity);
      ctx.fill();
    }
    if (s.labelBorder) {
      ctx.strokeStyle = tag.color;
      ctx.lineWidth = ry;
      ctx.setLineDash([]);
      ctx.stroke();
    }
    ctx.fillStyle = s.textColor;
    tag.lines.forEach((line, i) =>
      ctx.fillText(
        line,
        x + pad,
        y + s.labelPadding * ry + i * lineHeight,
        Math.max(1, width - 2 * pad),
      ),
    );
    ctx.restore();
  }
  ctx.restore();
}
