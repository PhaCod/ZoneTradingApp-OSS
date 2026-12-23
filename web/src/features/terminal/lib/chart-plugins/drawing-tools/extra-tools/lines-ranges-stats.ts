import type { DrawingLine } from '../../../../pages/trading/constants.ts';
import type { Pt } from '../geometry.ts';
import { duration, len, sub, type GeoCtx } from './common.ts';

/**
 * Pure measurement helpers for the lines/ranges lane: the stats rows that info
 * lines, trend angles, ranges and forecasts print. With the default flags the
 * output matches common.ts priceStats/timeStats exactly.
 */

export interface PriceStatFlags {
  change: boolean;
  percent: boolean;
  ticks: boolean;
}

export interface TimeStatFlags {
  bars: boolean;
  span: boolean;
}

/** Price scale tick size: the series minMove, else the formatter's precision. */
export function tickSize(g: GeoCtx): number {
  if (g.minMove != null && Number.isFinite(g.minMove) && g.minMove > 0) {
    return g.minMove;
  }
  const decimals = /\.(\d+)/.exec(g.distance(1))?.[1]?.length ?? 0;

  return 10 ** -decimals;
}

/** `+100.00 (50.00%) 10000 ticks`, honouring each enabled part. */
export function priceLine(d: DrawingLine, g: GeoCtx, flags: PriceStatFlags): string {
  const from = d.price;
  const to = d.price2 ?? d.price;
  const delta = to - from;
  const base = from + g.priceOffset;
  const pct = base !== 0 ? (delta / base) * 100 : 0;
  const parts: string[] = [];
  if (flags.change) {
    parts.push(`${delta >= 0 ? '+' : '−'}${g.distance(Math.abs(delta))}`);
  }
  if (flags.percent) {
    parts.push(
      flags.change ? `(${pct.toFixed(2)}%)` : `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`,
    );
  }
  if (flags.ticks) {
    const ticks = Math.round(delta / tickSize(g));
    parts.push(`${ticks > 0 ? '+' : ''}${ticks} ticks`);
  }

  return parts.join(' ');
}

/** `20 bars, 20m`, honouring each enabled part. */
export function timeLine(d: DrawingLine, g: GeoCtx, flags: TimeStatFlags): string {
  if (d.time == null || d.time2 == null) {
    return '';
  }
  const bars = flags.bars ? g.bars(d.time, d.time2) : null;
  const parts = [
    ...(bars != null ? [`${Math.round(bars)} bars`] : []),
    ...(flags.span ? [duration(d.time2 - d.time)] : []),
  ];

  return parts.join(', ');
}

/** Sum of the bar volumes between the two anchor times, or null without data. */
export function rangeVolume(d: DrawingLine, g: GeoCtx): number | null {
  if (d.time == null || d.time2 == null) {
    return null;
  }
  let sum = 0;
  let seen = false;
  for (const bar of g.candles(Math.min(d.time, d.time2), Math.max(d.time, d.time2))) {
    if (bar.volume != null && Number.isFinite(bar.volume)) {
      sum += bar.volume;
      seen = true;
    }
  }

  return seen ? sum : null;
}

export function compactVolume(value: number): string {
  const abs = Math.abs(value);
  for (const [limit, suffix] of [
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'K'],
  ] as const) {
    if (abs >= limit) {
      return `${Number((value / limit).toFixed(2))}${suffix}`;
    }
  }

  return `${Number(value.toFixed(2))}`;
}

export function volumeLine(d: DrawingLine, g: GeoCtx): string {
  const volume = rangeVolume(d, g);

  return `Vol ${volume == null ? 'n/a' : compactVolume(volume)}`;
}

/** Screen angle of a→b in degrees, counter-clockwise positive. */
export function angleDegrees(a: Pt, b: Pt): number {
  return (Math.atan2(a.y - b.y, b.x - a.x) * 180) / Math.PI;
}

export const angleLine = (a: Pt, b: Pt) => `${angleDegrees(a, b).toFixed(1)}°`;

export const distanceLine = (a: Pt, b: Pt) => `${Math.round(len(sub(b, a)))} px`;
