import type {
  IChartApi,
  ISeriesApi,
  Logical,
  SeriesOptionsMap,
  Time,
} from 'lightweight-charts';
import type { DrawingLine, DrawingPoint } from '../../../pages/trading/constants.ts';
import {
  chartPriceOffset,
  formatChartDistance,
  formatChartPrice,
} from '../priceDisplay.ts';
import { resolveCandleAnchorTime } from './candleAnchors.ts';
import { drawingProjection } from './drawingProjection.ts';
import { duration, type IntrabarSource } from './extra-tools/common.ts';
import { CHANNEL_OPTIONS, statOptions } from './extra-tools/settings/builtin.settings.ts';
import { extraGeometry, isExtraType, type GeoCandle, type GeoCtx } from './extraTools.ts';
import {
  fibDrawingPrice,
  fibLabel,
  fibLevelColor,
  getFibSettings,
  type FibSettings,
} from './fibonacci.ts';
import { getPositionSettings } from './positionSettings.ts';
import type { EntryState, ResolvedEntry, ResolvedFibLevel } from './types.ts';

export { FIB_COLORS, FIB_EXT_LEVELS, FIB_LEVELS } from './fibonacci.ts';

export type AnySeries = ISeriesApi<keyof SeriesOptionsMap>;

/**
 * Shared per-pass conversion context. Drawings store unix-second anchors that
 * may not fall on this timeframe's bar grid (drawn on another TF) or may sit
 * beyond the loaded data (future anchors) — both need interpolation /
 * extrapolation, which needs the series data and the TF interval.
 */
export interface ResolveCtx {
  chart: IChartApi;
  series: AnySeries;
  intervalSec: number;
  data: readonly { time: Time }[];
  anchorCache?: Map<string, number>;
  liveAnchorCache?: Map<string, number>;
  /** Volume histogram whose bars share the series times (volume-based tools). */
  volumeSeries?: VolumeSource | null;
  volumeByTime?: Map<number, number>;
  /** Lower-timeframe candle cache for volume profiles (GeoCtx.intrabar). */
  intrabar?: IntrabarSource | null;
}

export interface VolumeSource {
  data(): readonly { time: Time; value?: number }[];
}

export function makeResolveCtx(
  chart: IChartApi,
  series: AnySeries,
  intervalSec: number,
  anchorCache?: Map<string, number>,
  volumeSeries?: VolumeSource | null,
  intrabar?: IntrabarSource | null,
): ResolveCtx {
  return {
    chart,
    series,
    intervalSec,
    data: series.data(),
    anchorCache,
    liveAnchorCache: new Map(),
    volumeSeries,
    intrabar,
  };
}

// ── Time ↔ pixel conversion with interpolation/extrapolation ────────────────

/** First index whose bar time is >= time (data is time-sorted ascending). */
function lowerBound(data: readonly { time: Time }[], time: number): number {
  let lo = 0;
  let hi = data.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((data[mid]!.time as number) < time) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  return lo;
}

/**
 * Time → x coordinate. Falls back to logical-index interpolation for times
 * between bars (cross-timeframe anchors) and extrapolation past either end of
 * the data (future anchors / unloaded history).
 */
export function timeToX(ctx: ResolveCtx, time: number): number | null {
  const ts = ctx.chart.timeScale();
  const direct = ts.timeToCoordinate(time as Time);
  if (direct !== null) {
    return direct;
  }
  const logical = timeToLogical(ctx, time);
  if (logical === null) {
    return null;
  }

  return logicalToX(ts, logical);
}

/**
 * lightweight-charts' `logicalToCoordinate` returns 0 for any *non-integer*
 * index (its internal `indexToCoordinate` bails on `!isInteger`). Cross-
 * timeframe and future anchors land between bars at fractional logicals, so we
 * can't pass those through directly — that snapped every off-grid anchor to the
 * chart's left edge. Integer logicals are always valid (and extrapolate
 * linearly even past the data), so resolve the two surrounding integer bar
 * positions and interpolate in pixel space between them.
 */
function logicalToX(
  ts: ReturnType<IChartApi['timeScale']>,
  logical: number,
): number | null {
  const lo = Math.floor(logical);
  const xLo = ts.logicalToCoordinate(lo as Logical);
  if (xLo === null) {
    return null;
  }
  const frac = logical - lo;
  if (frac === 0) {
    return xLo;
  }
  const xHi = ts.logicalToCoordinate((lo + 1) as Logical);
  if (xHi === null) {
    return null;
  }

  return xLo + frac * (xHi - xLo);
}

export function timeToLogical(ctx: ResolveCtx, time: number): number | null {
  const { data, intervalSec } = ctx;
  if (data.length === 0 || intervalSec <= 0) {
    return null;
  }
  const firstTime = data[0]!.time as number;
  const lastTime = data[data.length - 1]!.time as number;
  if (time <= firstTime) {
    return (time - firstTime) / intervalSec;
  }
  if (time >= lastTime) {
    return data.length - 1 + (time - lastTime) / intervalSec;
  }
  const idx = lowerBound(data, time);
  const t1 = data[idx - 1]!.time as number;
  const t2 = data[idx]!.time as number;

  return idx - 1 + (time - t1) / Math.max(t2 - t1, 1);
}

/** Inverse of logicalToX, including whitespace outside loaded candles. */
export function xToLogical(ctx: ResolveCtx, x: number): number | null {
  const scale = ctx.chart.timeScale();
  const direct = scale.coordinateToLogical?.(x);
  if (direct != null && Number.isFinite(direct)) {
    return direct;
  }
  const first = logicalToX(scale, 0);
  const next = logicalToX(scale, 1);

  return first == null || next == null || first === next
    ? null
    : (x - first) / (next - first);
}

/** X → fractional time (between bars), used by freehand strokes. */
export function projectedTime(ctx: ResolveCtx, x: number): number | null {
  const logical = xToLogical(ctx, x);
  const data = ctx.data;
  if (logical == null || !data.length || ctx.intervalSec <= 0) {
    return null;
  }
  if (logical <= 0) {
    return (data[0]!.time as number) + logical * ctx.intervalSec;
  }
  const last = data.length - 1;
  if (logical >= last) {
    return (data[last]!.time as number) + (logical - last) * ctx.intervalSec;
  }
  const left = Math.floor(logical);
  const from = data[left]!.time as number;
  const to = data[left + 1]!.time as number;

  return from + (to - from) * (logical - left);
}

/**
 * X coordinate → time. Falls back to bar-interval extrapolation in the
 * whitespace beyond the loaded data so anchors can be placed in the future.
 */
export function xToTime(ctx: ResolveCtx, x: number): number | null {
  const direct = ctx.chart.timeScale().coordinateToTime(x);
  if (direct !== null) {
    return direct as number;
  }
  const { data, intervalSec } = ctx;
  if (data.length === 0 || intervalSec <= 0) {
    return null;
  }
  const logical = ctx.chart.timeScale().coordinateToLogical(x);
  if (logical === null) {
    return null;
  }
  const lastIdx = data.length - 1;
  const lastTime = data[lastIdx]!.time as number;
  const firstTime = data[0]!.time as number;
  // Snap to whole bar offsets so future anchors stay on the bar grid.
  if (logical > lastIdx) {
    return lastTime + Math.round(logical - lastIdx) * intervalSec;
  }
  if (logical < 0) {
    return firstTime + Math.round(logical) * intervalSec;
  }

  return null;
}

// ── Drawing resolution ───────────────────────────────────────────────────────

/** Convert a drawing's data-space anchors into pane pixel coordinates. */
export function resolveEntry(
  d: DrawingLine,
  ctx: ResolveCtx,
  state: EntryState,
): ResolvedEntry {
  const anchorX = (point: DrawingPoint) =>
    timeToX(
      ctx,
      resolveCandleAnchorTime(
        ctx.data,
        ctx.intervalSec,
        point,
        d.createdTf,
        ctx.anchorCache,
        ctx.liveAnchorCache,
      ),
    );
  const entry: ResolvedEntry = {
    d,
    x1:
      d.time != null
        ? anchorX({ time: d.time, price: d.price, candleAnchor: d.candleAnchors?.time })
        : null,
    y1: Number.isFinite(d.price) ? ctx.series.priceToCoordinate(d.price) : null,
    x2:
      d.time2 != null
        ? anchorX({
            time: d.time2,
            price: d.price2 ?? d.price,
            candleAnchor: d.candleAnchors?.time2,
          })
        : null,
    y2: d.price2 != null ? ctx.series.priceToCoordinate(d.price2) : null,
    state,
  };
  if (d.type === 'fibonacci' || d.type === 'fibextension') {
    if (d.type === 'fibextension') {
      entry.x3 =
        d.time3 != null
          ? anchorX({
              time: d.time3,
              price: d.price3 ?? d.price,
              candleAnchor: d.candleAnchors?.time3,
            })
          : null;
      entry.y3 = d.price3 != null ? ctx.series.priceToCoordinate(d.price3) : null;
    }
    const settings = getFibSettings(d);
    entry.fibSettings = settings;
    entry.fibLevels = resolveFibLevels(d, ctx.series, settings);
    entry.fibPaneWidth = ctx.chart.timeScale().width();
    if (entry.x1 !== null && entry.x2 !== null) {
      const start = d.type === 'fibextension' && entry.x3 != null ? entry.x2 : entry.x1;
      const end = d.type === 'fibextension' && entry.x3 != null ? entry.x3 : entry.x2;
      let right = Math.max(start, end);
      if (settings.extendFromCurrent && ctx.data.length) {
        right =
          logicalToX(ctx.chart.timeScale(), ctx.data.length - 1 + settings.extendBars) ??
          right;
      }
      entry.fibRange = {
        x1: settings.extendLeft ? 0 : Math.min(start, end),
        x2:
          settings.extendRight && !settings.extendFromCurrent
            ? entry.fibPaneWidth
            : Math.max(Math.min(start, end), right),
      };
    }
  }
  if (d.type === 'trendline') {
    entry.seg = trendlineSegment(entry, ctx);
  }
  if (d.type === 'path' && d.pathPoints) {
    entry.path = d.pathPoints.map((point) => ({
      x: anchorX(point) ?? 0,
      y: ctx.series.priceToCoordinate(point.price) ?? 0,
    }));
  }
  if (
    (d.type === 'rectangle' || d.type === 'position') &&
    entry.x1 !== null &&
    entry.x2 !== null
  ) {
    const p = drawingProjection(d);
    const latest =
      p.enabled && ctx.data.length
        ? logicalToX(ctx.chart.timeScale(), ctx.data.length - 1 + p.bars)
        : null;
    const left = Math.min(entry.x1, entry.x2);
    const right = latest ?? Math.max(entry.x1, entry.x2);
    entry.projectedRange = {
      x1: d.type === 'rectangle' && d.extendLeft ? 0 : left,
      x2:
        d.type === 'rectangle' && d.extendRight && !p.enabled
          ? ctx.chart.timeScale().width()
          : Math.max(left, right),
    };
  }
  if (d.type === 'position') {
    entry.yStop = d.stopPrice != null ? ctx.series.priceToCoordinate(d.stopPrice) : null;
    entry.yTarget =
      d.targetPrice != null ? ctx.series.priceToCoordinate(d.targetPrice) : null;
    if (entry.x1 !== null && entry.x2 !== null) {
      const s = getPositionSettings(d);
      entry.positionLineRange = {
        x1: s.extendLeft ? 0 : (entry.projectedRange?.x1 ?? Math.min(entry.x1, entry.x2)),
        x2:
          s.extendRight && !d.extendFromCurrent
            ? ctx.chart.timeScale().width()
            : (entry.projectedRange?.x2 ?? Math.max(entry.x1, entry.x2)),
      };
    }
  }
  if (d.type === 'channel') {
    entry.x3 =
      d.time3 != null
        ? anchorX({
            time: d.time3,
            price: d.price3 ?? d.price,
            candleAnchor: d.candleAnchors?.time3,
          })
        : null;
    entry.y3 = d.price3 != null ? ctx.series.priceToCoordinate(d.price3) : null;
    entry.channel = channelSegments(entry, ctx);
  }
  if (isExtraType(d.type)) {
    entry.x3 =
      d.time3 != null
        ? anchorX({
            time: d.time3,
            price: d.price3 ?? d.price,
            candleAnchor: d.candleAnchors?.time3,
          })
        : null;
    entry.y3 = d.price3 != null ? ctx.series.priceToCoordinate(d.price3) : null;
    entry.extra = extraGeometry(
      d,
      {
        a: entry.x1 != null && entry.y1 != null ? { x: entry.x1, y: entry.y1 } : null,
        b: entry.x2 != null && entry.y2 != null ? { x: entry.x2, y: entry.y2 } : null,
        c: entry.y3 != null ? { x: entry.x3 ?? entry.x1 ?? 0, y: entry.y3 } : null,
      },
      { ...geoCtx(ctx), active: state !== 'normal' },
    );

    return entry;
  }
  projectEditAnchors(entry, ctx);
  if (d.type === 'trendline') {
    const options = statOptions(d);
    if (
      d.measure ||
      state === 'selected' ||
      state === 'preview' ||
      options.alwaysShowStats
    ) {
      entry.stats = trendlineStats(entry.d, ctx, options, entry);
    }
  }

  return entry;
}

function geoCtx(ctx: ResolveCtx): GeoCtx {
  const scale = ctx.chart.timeScale();
  const pane = ctx.chart.paneSize?.();

  return {
    width: scale.width?.() ?? pane?.width ?? 1000,
    height: pane?.height ?? 1000,
    distance: (value) => formatChartDistance(ctx.series, value),
    price: (value) => formatChartPrice(ctx.series, value),
    bars: (from, to) => {
      const start = timeToLogical(ctx, from);
      const end = timeToLogical(ctx, to);

      return start == null || end == null ? null : end - start;
    },
    priceToY: (price) => ctx.series.priceToCoordinate(price),
    closes: (from, to) => {
      const out: Array<{ x: number; value: number }> = [];
      for (let i = lowerBound(ctx.data, from); i < ctx.data.length; i++) {
        const bar = ctx.data[i] as { time: Time; close?: number; value?: number };
        if ((bar.time as number) > to) {
          break;
        }
        const value = bar.close ?? bar.value;
        const x = timeToX(ctx, bar.time as number);
        if (value != null && Number.isFinite(value) && x != null) {
          out.push({ x, value });
        }
      }

      return out;
    },
    candles: (from, to) => {
      const out: GeoCandle[] = [];
      const volumes = volumeLookup(ctx);
      for (let i = lowerBound(ctx.data, from); i < ctx.data.length; i++) {
        const bar = ctx.data[i] as {
          time: Time;
          open?: number;
          high?: number;
          low?: number;
          close?: number;
          value?: number;
          volume?: number;
        };
        const time = bar.time as number;
        if (time > to) {
          break;
        }
        const close = bar.close ?? bar.value;
        const x = timeToX(ctx, time);
        if (close == null || !Number.isFinite(close) || x == null) {
          continue;
        }
        out.push({
          x,
          time,
          open: bar.open ?? close,
          high: bar.high ?? close,
          low: bar.low ?? close,
          close,
          volume: volumes.get(time) ?? bar.volume,
        });
      }

      return out;
    },
    priceOffset: chartPriceOffset(ctx.series),
    minMove: seriesMinMove(ctx.series),
    intervalSec: ctx.intervalSec,
    intrabar: ctx.intrabar
      ? (seconds, from, to, owner) => ctx.intrabar!.get(seconds, from, to, owner)
      : undefined,
  };
}

function seriesMinMove(series: AnySeries): number | undefined {
  try {
    const minMove = (series.options().priceFormat as { minMove?: number }).minMove;

    return typeof minMove === 'number' && minMove > 0 ? minMove : undefined;
  } catch {
    return undefined;
  }
}

function volumeLookup(ctx: ResolveCtx): Map<number, number> {
  if (!ctx.volumeByTime) {
    ctx.volumeByTime = new Map();
    try {
      for (const bar of ctx.volumeSeries?.data() ?? []) {
        if (bar.value != null && Number.isFinite(bar.value)) {
          ctx.volumeByTime.set(bar.time as number, bar.value);
        }
      }
    } catch {
      /* volume series removed with the chart */
    }
  }

  return ctx.volumeByTime;
}

/** Render, hit-test and edit the same endpoints. Projection stays derived
 * until a user edits the drawing; live ticks never write anchors to storage. */
function projectEditAnchors(entry: ResolvedEntry, ctx: ResolveCtx): void {
  const source = entry.d;
  const oldY1 = entry.y1;
  const oldY2 = entry.y2;
  type Keys = [
    'x1' | 'x2' | 'x3',
    'y1' | 'y2' | 'y3',
    'time' | 'time2' | 'time3',
    'price' | 'price2' | 'price3',
  ];
  const a: Keys = ['x1', 'y1', 'time', 'price'];
  const b: Keys = ['x2', 'y2', 'time2', 'price2'];
  const c: Keys = ['x3', 'y3', 'time3', 'price3'];
  const write = (key: Keys[2] | Keys[3], value: number | null) => {
    if (value == null || !Number.isFinite(value) || value === entry.d[key]) {
      return;
    }
    if (entry.d === source) {
      entry.d = { ...source };
    }
    entry.d[key] = value;
  };
  const move = (
    [xKey, yKey, timeKey, priceKey]: Keys,
    x: number,
    y: number | null | undefined,
  ) => {
    if (x !== entry[xKey]) {
      entry[xKey] = x;
      if (source[timeKey] != null) {
        write(timeKey, projectedTime(ctx, x));
      }
    }
    if (y != null && y !== entry[yKey]) {
      entry[yKey] = y;
      const price = ctx.series.coordinateToPrice?.(y);
      // Linear fallback keeps lightweight test/adapter contexts usable; real
      // chart scales use their inverse conversion, including logarithmic mode.
      const fallback =
        oldY1 != null && oldY2 != null && source.price2 != null && oldY1 !== oldY2
          ? source.price +
            ((source.price2 - source.price) * (y - oldY1)) / (oldY2 - oldY1)
          : source[priceKey];
      if (source[priceKey] != null) {
        write(priceKey, price ?? fallback ?? null);
      }
    }
  };
  const range = (first: Keys, last: Keys, left: number, right: number) => {
    const x1 = entry[first[0]];
    const x2 = entry[last[0]];
    const y1 = entry[first[1]];
    const y2 = entry[last[1]];
    if (x1 == null || x2 == null) {
      return;
    }
    move(first, x1 <= x2 ? left : right, y1);
    move(last, x1 <= x2 ? right : left, y2);
  };
  if (source.type === 'trendline' && entry.seg && entry.x1 != null && entry.x2 != null) {
    const forward = entry.x1 <= entry.x2;
    const seg = entry.seg;
    move(a, forward ? seg.x1 : seg.x2, forward ? seg.y1 : seg.y2);
    move(b, forward ? seg.x2 : seg.x1, forward ? seg.y2 : seg.y1);
  } else if (entry.fibRange) {
    range(
      source.type === 'fibextension' && entry.x3 != null ? b : a,
      source.type === 'fibextension' && entry.x3 != null ? c : b,
      entry.fibRange.x1,
      entry.fibRange.x2,
    );
  } else if (entry.projectedRange) {
    range(a, b, entry.projectedRange.x1, entry.projectedRange.x2);
  }
}

// Δprice / % / bar-count readout shown while drawing or selected (TV-style).
// The angle row is appended by the renderer (it needs bitmap coordinates).
function trendlineStats(
  d: DrawingLine,
  ctx: ResolveCtx,
  options: ReturnType<typeof statOptions>,
  entry: ResolvedEntry,
): string[] {
  if (d.price2 == null || d.time == null || d.time2 == null) {
    return [];
  }
  const dp = d.price2 - d.price;
  const price = d.price + chartPriceOffset(ctx.series);
  const pct = price !== 0 ? (dp / price) * 100 : 0;
  const lines: string[] = [];
  const priceParts: string[] = [];
  if (options.showPriceRange) {
    priceParts.push(
      `${dp >= 0 ? '+' : '−'}${formatChartDistance(ctx.series, Math.abs(dp))}`,
    );
  }
  if (options.showPercentChange) {
    priceParts.push(
      options.showPriceRange
        ? `(${pct.toFixed(2)}%)`
        : `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`,
    );
  }
  if (options.showTicks) {
    const tick = seriesMinMove(ctx.series) ?? tickFromFormat(ctx);
    const ticks = Math.round(dp / tick);
    priceParts.push(`${ticks > 0 ? '+' : ''}${ticks} ticks`);
  }
  if (priceParts.length) {
    lines.push(priceParts.join(' '));
  }
  const timeParts: string[] = [];
  if (options.showBars) {
    const start = timeToLogical(ctx, d.time);
    const end = timeToLogical(ctx, d.time2);
    const bars = start != null && end != null ? Math.round(Math.abs(end - start)) : 0;
    timeParts.push(`${bars} bars`);
  }
  if (options.showDateRange) {
    timeParts.push(duration(d.time2 - d.time));
  }
  if (timeParts.length) {
    lines.push(timeParts.join(', '));
  }
  if (
    options.showDistance &&
    entry.x1 != null &&
    entry.y1 != null &&
    entry.x2 != null &&
    entry.y2 != null
  ) {
    lines.push(`${Math.round(Math.hypot(entry.x2 - entry.x1, entry.y2 - entry.y1))} px`);
  }
  if (d.measure && options.showVolume) {
    const volume = rangeVolume(ctx, d.time, d.time2);
    if (volume != null) {
      lines.push(`Vol ${formatVolume(volume)}`);
    }
  }

  return lines;
}

function tickFromFormat(ctx: ResolveCtx): number {
  const decimals = /\.(\d+)/.exec(formatChartDistance(ctx.series, 1))?.[1]?.length ?? 0;

  return 10 ** -decimals;
}

function rangeVolume(ctx: ResolveCtx, a: number, b: number): number | null {
  const volumes = volumeLookup(ctx);
  const from = Math.min(a, b);
  const to = Math.max(a, b);
  let sum = 0;
  let seen = false;
  for (let i = lowerBound(ctx.data, from); i < ctx.data.length; i++) {
    const bar = ctx.data[i] as { time: Time; volume?: number };
    const time = bar.time as number;
    if (time > to) {
      break;
    }
    const value = volumes.get(time) ?? bar.volume;
    if (value != null && Number.isFinite(value)) {
      sum += value;
      seen = true;
    }
  }

  return seen ? sum : null;
}

function formatVolume(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1e9) {
    return `${(value / 1e9).toFixed(2)}B`;
  }
  if (abs >= 1e6) {
    return `${(value / 1e6).toFixed(2)}M`;
  }
  if (abs >= 1e3) {
    return `${(value / 1e3).toFixed(2)}K`;
  }

  return String(Math.round(value));
}

/** Channel border/middle segments, stretched to the pane edges when extended. */
function channelSegments(
  e: ResolvedEntry,
  ctx: ResolveCtx,
): ResolvedEntry['channel'] | undefined {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null || e.y3 == null) {
    return undefined;
  }
  const dy = e.y3 - e.y1;
  const options = CHANNEL_OPTIONS.read(e.d);
  const flags = {
    ...e.d,
    extendLeft: options.extendLeft,
    extendRight: options.extendRight,
  };
  const width = ctx.chart.timeScale().width();
  const ordered = (seg: Segment): Segment =>
    seg.x1 <= seg.x2 ? seg : { x1: seg.x2, y1: seg.y2, x2: seg.x1, y2: seg.y1 };
  const line = (offset: number) =>
    extendSegment(
      ordered({ x1: e.x1!, y1: e.y1! + offset, x2: e.x2!, y2: e.y2! + offset }),
      flags,
      width,
    );

  return { main: line(0), offset: line(dy), middle: line(dy / 2) };
}

type Segment = NonNullable<ResolvedEntry['seg']>;

// The drawn/hit segment for a trendline: the anchors (ordered left→right),
// optionally stretched to the pane edges when extendLeft/extendRight are set.
function trendlineSegment(e: ResolvedEntry, ctx: ResolveCtx): Segment | undefined {
  if (e.x1 === null || e.y1 === null || e.x2 === null || e.y2 === null) {
    return undefined;
  }
  const seg: Segment =
    e.x1 <= e.x2
      ? { x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2 }
      : { x1: e.x2, y1: e.y2, x2: e.x1, y2: e.y1 };
  if (e.d.extendFromCurrent && ctx.data.length && Math.abs(seg.x2 - seg.x1) >= 0.5) {
    const bars = Number.isFinite(e.d.extendBars)
      ? Math.max(0, Math.min(5000, Math.round(e.d.extendBars!)))
      : 15;
    const right = logicalToX(ctx.chart.timeScale(), ctx.data.length - 1 + bars);
    if (right !== null && right > seg.x1) {
      const slope = (seg.y2 - seg.y1) / (seg.x2 - seg.x1);
      seg.y2 = seg.y1 + slope * (right - seg.x1);
      seg.x2 = right;
    }
  }

  return extendSegment(
    seg,
    e.d.extendFromCurrent ? { ...e.d, extendRight: false } : e.d,
    ctx.chart.timeScale().width(),
  );
}

function extendSegment(seg: Segment, d: DrawingLine, paneWidth: number): Segment {
  if ((!d.extendLeft && !d.extendRight) || seg.x2 - seg.x1 < 0.5) {
    return seg;
  }
  const slope = (seg.y2 - seg.y1) / (seg.x2 - seg.x1);
  const out = { ...seg };
  if (d.extendLeft) {
    out.y1 -= slope * out.x1;
    out.x1 = 0;
  }
  if (d.extendRight && paneWidth > out.x2) {
    out.y2 += slope * (paneWidth - out.x2);
    out.x2 = paneWidth;
  }

  return out;
}

// Retracement convention: level 0 sits at the second anchor (p2), level 1 at
// the first (p1), matching TradingView's fib retracement direction.
function resolveFibLevels(
  d: DrawingLine,
  series: AnySeries,
  settings: FibSettings,
): ResolvedFibLevel[] {
  if (d.price2 == null) {
    return [];
  }
  const formatter = series.priceFormatter();

  return settings.levels
    .filter((level) => level.enabled)
    .flatMap((style): ResolvedFibLevel[] => {
      const price = fibDrawingPrice(d, style.value, settings, chartPriceOffset(series));
      if (price === null) {
        return [];
      }

      return [
        {
          level: style.value,
          price,
          y: series.priceToCoordinate(price),
          color: fibLevelColor(d, settings, style),
          label: fibLabel(
            style,
            price,
            settings,
            (p) => formatter.format(p),
            chartPriceOffset(series),
          ),
          style,
        },
      ];
    });
}
