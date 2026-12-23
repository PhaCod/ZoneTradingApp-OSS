import type { DrawingLine } from '../../../../pages/trading/constants.ts';
import type { Pt } from '../geometry.ts';
import {
  anchorHandles,
  BLUE,
  empty,
  h,
  type Anchors,
  type ExtraGeometry,
  type ExtraToolSpecs,
  type GeoCandle,
  type GeoCtx,
  type GeoStroke,
} from './common.ts';
import type { ToggleLineValue } from './options.ts';
import {
  ANCHORED_VWAP_OPTIONS,
  timeframeSeconds,
  VOLUME_PROFILE_OPTIONS,
  type AnchoredVwapOptions,
  type ProfileResolution,
  type VolumeProfileOptions,
  type VolumeToolType,
} from './settings/volume.settings.ts';
import { MAX_INTRABAR_BARS } from './volume-intrabar.ts';

/**
 * Volume lane: anchored VWAP and fixed-range / anchored volume profiles. Bars
 * and volumes come from GeoCtx.candles (the pane's loaded series joined with its
 * volume histogram by time) or, for a lower "Resolution", from the cached
 * GeoCtx.intrabar provider; geometry never fetches data itself.
 */

/** OHLCV input of the profile math (chart or lower-timeframe bars). */
export interface ProfileBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

const VI_NOTES: Readonly<Record<string, string>> = {
  'range too long': 'vùng quá dài',
  unsupported: 'không hỗ trợ',
  unavailable: 'không có dữ liệu',
  'no data': 'chưa có dữ liệu',
};

/** On-chart notes follow the app language (geometry has no translator). */
export const noteText = (text: string) =>
  typeof document !== 'undefined' && document.documentElement.lang === 'vi'
    ? (VI_NOTES[text] ?? text)
    : text;

const volumeOf = (bars: readonly ProfileBar[]) => {
  const known = bars.some((bar) => (bar.volume ?? 0) > 0);

  return (bar: ProfileBar) => (known ? Math.max(0, bar.volume ?? 0) : 1);
};

/** Index window of a long polyline's visible stretch plus one point either side. */
function clipRange(points: readonly Pt[], g: GeoCtx): [number, number] {
  const start = points.findIndex((point) => point.x >= -20);
  if (start < 0) {
    return [points.length - 1, points.length];
  }
  let end = points.length;
  for (let i = start; i < points.length; i++) {
    if (points[i]!.x > g.width + 20) {
      end = i + 1;
      break;
    }
  }

  return [Math.max(0, start - 1), end];
}

// ── Anchored VWAP ───────────────────────────────────────────────────────────

export type VwapSource = AnchoredVwapOptions['source'];

export function sourcePrice(bar: ProfileBar, source: VwapSource): number {
  switch (source) {
    case 'close':
      return bar.close;
    case 'open':
      return bar.open;
    case 'high':
      return bar.high;
    case 'low':
      return bar.low;
    case 'hl2':
      return (bar.high + bar.low) / 2;
    case 'ohlc4':
      return (bar.open + bar.high + bar.low + bar.close) / 4;
    default:
      return (bar.high + bar.low + bar.close) / 3;
  }
}

export interface VwapPoint {
  time: number;
  vwap: number;
  /** Volume-weighted standard deviation of the source around the VWAP. */
  stdev: number;
}

/** Cumulative VWAP and its volume-weighted standard deviation per bar. */
export function vwapSeries(bars: readonly ProfileBar[], source: VwapSource): VwapPoint[] {
  const volume = volumeOf(bars);
  let sum = 0;
  let sumSquares = 0;
  let total = 0;
  const out: VwapPoint[] = [];
  for (const bar of bars) {
    const v = volume(bar);
    const price = sourcePrice(bar, source);
    sum += price * v;
    sumSquares += price * price * v;
    total += v;
    if (total <= 0) {
      continue;
    }
    const vwap = sum / total;
    out.push({
      time: bar.time,
      vwap,
      stdev: Math.sqrt(Math.max(0, sumSquares / total - vwap * vwap)),
    });
  }

  return out;
}

export function anchoredVwap(
  { a }: Anchors,
  d: DrawingLine,
  g: GeoCtx,
): ExtraGeometry | null {
  if (!a || d.time == null) {
    return null;
  }
  const geo = empty();
  const options = ANCHORED_VWAP_OPTIONS.read(d);
  const bars = g.candles(d.time, Number.POSITIVE_INFINITY);
  const series = vwapSeries(bars, options.source);
  const xByTime = new Map(bars.map((bar) => [bar.time, bar.x]));
  const rows: Array<{ x: number; vwap: number; stdev: number; y: number }> = [];
  for (const point of series) {
    const y = g.priceToY(point.vwap);
    const x = xByTime.get(point.time);
    if (y != null && x != null) {
      rows.push({ x, y, vwap: point.vwap, stdev: point.stdev });
    }
  }
  if (rows.length === 0) {
    geo.strokes.push({ pts: [a, { x: a.x + 1, y: a.y }] });
    geo.handles = [h(a, 'time', null)];

    return geo;
  }
  const points = rows.map(({ x, y }) => ({ x, y }));
  const [from, to] = clipRange(points, g);
  const visibleRows = rows.slice(from, to);
  const visible = points.slice(from, to);
  const bands = (
    [
      [options.band1, options.band1Multiplier],
      [options.band2, options.band2Multiplier],
      [options.band3, options.band3Multiplier],
    ] as Array<[ToggleLineValue, number]>
  )
    .filter(([band]) => band.enabled)
    .sort((x, y) => x[1] - y[1]);
  const bandLine = (multiplier: number, sign: 1 | -1): Pt[] =>
    visibleRows.flatMap((row) => {
      const y = g.priceToY(row.vwap + sign * multiplier * row.stdev);

      return y == null ? [] : [{ x: row.x, y }];
    });
  const lines = bands.map(([band, multiplier]) => ({
    band,
    upper: bandLine(multiplier, 1),
    lower: bandLine(multiplier, -1),
  }));
  const fillOpacity = options.bandFillOpacity / 100;
  if (options.fillBands && fillOpacity > 0) {
    lines.forEach((outer, i) => {
      const inner = lines[i - 1];
      for (const side of ['upper', 'lower'] as const) {
        const near = inner ? inner[side] : visible;
        const far = outer[side];
        if (near.length > 1 && far.length > 1) {
          geo.fills.push({
            pts: [...far, ...[...near].reverse()],
            color: outer.band.color,
            alpha: fillOpacity,
          });
        }
      }
    });
  }
  geo.strokes.push({ pts: visible.length > 1 ? visible : [points[0]!, points[0]!] });
  for (const { band, upper, lower } of lines) {
    for (const pts of [upper, lower]) {
      if (pts.length > 1) {
        geo.strokes.push({
          pts,
          color: band.color,
          width: band.width,
          style: band.style,
        });
      }
    }
  }
  const tail = visible[visible.length - 1]!;
  const last = rows[rows.length - 1]!.vwap;
  if (options.priceLabel) {
    // Sit just above the line's right end, inside the pane.
    geo.texts.push({
      x: Math.min(tail.x, g.width) - 4,
      y: tail.y - 6,
      text: `VWAP ${g.price(last)}`,
      align: 'right',
      baseline: 'bottom',
      size: 10,
      box: d.color,
      color: '#ffffff',
    });
  }
  geo.handles = [h(points[0]!, 'time', null)];

  return geo;
}

// ── Volume profile math ─────────────────────────────────────────────────────

/** Guard for very small tick rows over a wide range. */
const MAX_PROFILE_ROWS = 2000;
/** Upper bound of value-area steps spent on developing POC/VA snapshots. */
export const DEVELOPING_BUDGET = 1_000_000;

export interface ProfileRow {
  up: number;
  down: number;
}

export interface ProfileLayout {
  rowsLayout: 'number-of-rows' | 'ticks-per-row';
  rowSize: number;
}

/** Row count and height for a price range; ticks need the chart's minMove. */
export function profileRows(
  low: number,
  high: number,
  layout: ProfileLayout,
  minMove: number | undefined,
): { count: number; step: number } {
  if (layout.rowsLayout === 'ticks-per-row' && minMove && minMove > 0) {
    const requested = layout.rowSize * minMove;
    const count = Math.max(1, Math.ceil((high - low) / requested - 1e-9));
    if (count <= MAX_PROFILE_ROWS) {
      return { count, step: requested };
    }

    return { count: MAX_PROFILE_ROWS, step: (high - low) / MAX_PROFILE_ROWS };
  }
  const count =
    layout.rowsLayout === 'number-of-rows'
      ? Math.max(1, Math.min(MAX_PROFILE_ROWS, Math.round(layout.rowSize)))
      : 24;

  return { count, step: (high - low) / count || 1 };
}

/** Expand from the POC toward the larger neighbour until `percent` is covered. */
export function valueArea(
  totals: readonly number[],
  poc: number,
  percent: number,
): [number, number] {
  const sum = totals.reduce((acc, value) => acc + value, 0);
  const target = sum * Math.max(0, Math.min(1, percent / 100));
  let lo = poc;
  let hi = poc;
  let covered = totals[poc] ?? 0;
  while (covered < target && (lo > 0 || hi < totals.length - 1)) {
    const below = lo > 0 ? totals[lo - 1]! : -1;
    const above = hi < totals.length - 1 ? totals[hi + 1]! : -1;
    if (above >= below) {
      hi += 1;
      covered += above;
    } else {
      lo -= 1;
      covered += below;
    }
  }

  return [lo, hi];
}

export interface DevelopingPoint {
  /** Chart bar open time the snapshot closes. */
  time: number;
  poc: number;
  vaLow: number;
  vaHigh: number;
}

export interface VolumeProfile {
  low: number;
  step: number;
  rows: ProfileRow[];
  totals: number[];
  poc: number;
  valueArea: readonly [number, number];
  pocPrice: number;
  vah: number;
  val: number;
  /** POC/value area after each chart bar (only when requested). */
  developing?: DevelopingPoint[];
}

export interface ProfileMathOptions extends ProfileLayout {
  valueAreaVolume: number;
}

/**
 * Distribute each bar's volume across the rows its high–low range spans,
 * proportionally to the overlap, split up/down by candle direction.
 * `developingAt` (ascending chart bar times) records the developing POC/VA as
 * the bars accumulate.
 */
export function buildVolumeProfile(
  bars: readonly ProfileBar[],
  options: ProfileMathOptions,
  minMove: number | undefined,
  developingAt?: readonly number[],
): VolumeProfile {
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const bar of bars) {
    low = Math.min(low, bar.low);
    high = Math.max(high, bar.high);
  }
  const { count, step } = profileRows(low, high, options, minMove);
  const rows: ProfileRow[] = Array.from({ length: count }, () => ({ up: 0, down: 0 }));
  const totals = new Array<number>(count).fill(0);
  const volume = volumeOf(bars);
  const developing: DevelopingPoint[] | undefined = developingAt ? [] : undefined;
  let poc = 0;
  let next = 0;
  const price = (row: number) => low + row * step;
  // Each snapshot's value area costs up to `count` steps: thin the snapshots
  // so the developing lines stay bounded on long ranges / fine rows.
  const stride = developingAt
    ? Math.max(1, Math.ceil((developingAt.length * count) / DEVELOPING_BUDGET))
    : 1;
  const snapshot = (time: number) => {
    if (next % stride !== 0 && next !== developingAt!.length - 1) {
      return;
    }
    const [lo, hi] = valueArea(totals, poc, options.valueAreaVolume);
    developing!.push({
      time,
      poc: price(poc + 0.5),
      vaLow: price(lo),
      vaHigh: price(hi + 1),
    });
  };
  for (const bar of bars) {
    if (developing) {
      // Close every chart bar that ends before this bar opens.
      while (next + 1 < developingAt!.length && developingAt![next + 1]! <= bar.time) {
        snapshot(developingAt![next]!);
        next += 1;
      }
    }
    const v = volume(bar);
    const span = bar.high - bar.low;
    const from = Math.max(0, Math.floor((bar.low - low) / step));
    const to = Math.min(count - 1, Math.floor((bar.high - low) / step));
    const key = bar.close >= bar.open ? 'up' : 'down';
    for (let i = from; i <= to; i++) {
      const rowLow = low + i * step;
      const share =
        span > 0
          ? (Math.min(bar.high, rowLow + step) - Math.max(bar.low, rowLow)) / span
          : 1 / (to - from + 1);
      const add = v * Math.max(0, share);
      rows[i]![key] += add;
      totals[i] = totals[i]! + add;
      if (totals[i]! > totals[poc]! || (totals[i] === totals[poc] && i < poc)) {
        poc = i;
      }
    }
  }
  if (developing && developingAt!.length) {
    while (next < developingAt!.length) {
      snapshot(developingAt![next]!);
      next += 1;
    }
  }
  const area = valueArea(totals, poc, options.valueAreaVolume);

  return {
    low,
    step,
    rows,
    totals,
    poc,
    valueArea: area,
    pocPrice: price(poc + 0.5),
    vah: price(area[1] + 1),
    val: price(area[0]),
    developing,
  };
}

// ── Resolution ──────────────────────────────────────────────────────────────

/** Native backend timeframes; others are aggregated from the largest divisor. */
const NATIVE_SECONDS = [
  604_800, 86_400, 14_400, 3_600, 1_800, 900, 300, 60, 30, 15, 5, 1,
];
/** Auto picks the finest minute-or-higher timeframe that keeps this many bars. */
export const AUTO_INTRABAR_BARS = 5_000;
const AUTO_TIMEFRAMES = [
  '1m',
  '2m',
  '3m',
  '5m',
  '10m',
  '15m',
  '30m',
  '1h',
  '2h',
  '4h',
  '12h',
  '1d',
] as const;

export const nativeSeconds = (seconds: number) =>
  NATIVE_SECONDS.find((size) => seconds >= size && seconds % size === 0) ?? 1;

export type ResolutionNote = 'higher' | 'range' | 'divisor' | null;

export interface ResolutionPick {
  /** Lower timeframe to read, or null to use the chart's own candles. */
  seconds: number | null;
  timeframe: string | null;
  note: ResolutionNote;
}

/** Timeframe a profile reads for its [from, to) range on a `chartSec` chart. */
export function pickResolution(
  choice: ProfileResolution,
  chartSec: number | undefined,
  from: number,
  to: number,
): ResolutionPick {
  const chart = { seconds: null, timeframe: null, note: null };
  if (choice === 'chart' || !chartSec || !(to > from)) {
    return chart;
  }
  const fits = (seconds: number, limit: number) =>
    (to - from) / nativeSeconds(seconds) <= MAX_INTRABAR_BARS &&
    (to - from) / seconds <= limit;
  if (choice === 'auto') {
    for (const timeframe of AUTO_TIMEFRAMES) {
      const seconds = timeframeSeconds(timeframe)!;
      if (seconds >= chartSec) {
        break;
      }
      // Lower bars must tile chart bars exactly (no straddling bars).
      if (chartSec % seconds === 0 && fits(seconds, AUTO_INTRABAR_BARS)) {
        return { seconds, timeframe, note: null };
      }
    }

    return chart;
  }
  const seconds = timeframeSeconds(choice);
  if (seconds == null || seconds >= chartSec) {
    return { ...chart, timeframe: choice, note: seconds === chartSec ? null : 'higher' };
  }
  if (chartSec % seconds !== 0) {
    return { ...chart, timeframe: choice, note: 'divisor' };
  }
  if (!fits(seconds, MAX_INTRABAR_BARS)) {
    return { ...chart, timeframe: choice, note: 'range' };
  }

  return { seconds, timeframe: choice, note: null };
}

export interface ProfileSource {
  bars: readonly ProfileBar[];
  /** Short status shown under the profile (fallbacks only). */
  note: string | null;
  /** Lower timeframe actually used, or null for chart candles. */
  seconds: number | null;
}

/**
 * Bars a profile is built from: lower-timeframe candles for every chart bar
 * they fully cover, chart candles for the rest (still loading, the live bar,
 * replay's partial bar, or unavailable data).
 */
export function profileSource(
  chartBars: readonly GeoCandle[],
  choice: ProfileResolution,
  g: GeoCtx,
  owner: string,
  rangeEnd: number,
): ProfileSource {
  const first = chartBars[0];
  const last = chartBars[chartBars.length - 1];
  const chartSec =
    g.intervalSec ??
    (chartBars.length > 1 ? chartBars[1]!.time - chartBars[0]!.time : undefined);
  if (!first || !last || !chartSec) {
    return { bars: chartBars, note: null, seconds: null };
  }
  // The final chart bar may still be forming: keep it on chart data unless a
  // later bar proves it closed (fixed ranges in history).
  const closedEnd =
    Number.isFinite(rangeEnd) &&
    g.candles(last.time + 1, last.time + chartSec * 1.5).length > 0
      ? last.time + chartSec
      : last.time;
  const pick = pickResolution(choice, chartSec, first.time, last.time + chartSec);
  const label = pick.timeframe ?? '';
  if (pick.seconds == null) {
    const note =
      pick.note === 'range'
        ? `${label}: ${noteText('range too long')}`
        : pick.note === 'higher' || pick.note === 'divisor'
          ? `${label}: ${noteText('unsupported')}`
          : null;

    return { bars: chartBars, note, seconds: null };
  }
  if (!g.intrabar) {
    return {
      bars: chartBars,
      note: `${label}: ${noteText('unavailable')}`,
      seconds: null,
    };
  }
  const data = g.intrabar(pick.seconds, first.time, closedEnd, owner);
  const cut = chartBars.findIndex((bar) => bar.time + chartSec > data.coveredTo);
  const cutoff = cut < 0 ? Number.POSITIVE_INFINITY : chartBars[cut]!.time;
  const intrabars = data.bars.filter(
    (bar) => bar.time >= first.time && bar.time < cutoff,
  );
  const note =
    data.status === 'loading'
      ? `${label} …`
      : data.status === 'error'
        ? `${label}: ${noteText('unavailable')}`
        : null;
  if (intrabars.length === 0) {
    return {
      bars: chartBars,
      note: note ?? (cut === 0 ? null : `${label}: ${noteText('no data')}`),
      seconds: null,
    };
  }

  // Chart bars without any lower-timeframe bar (history shorter than the
  // range, provider gaps) keep their own candle instead of vanishing.
  const merged: ProfileBar[] = [];
  let j = 0;
  const covered = cut < 0 ? chartBars.length : cut;
  for (let i = 0; i < covered; i++) {
    const bar = chartBars[i]!;
    const end = bar.time + chartSec;
    while (j < intrabars.length && intrabars[j]!.time < bar.time) {
      j += 1;
    }
    const start = j;
    while (j < intrabars.length && intrabars[j]!.time < end) {
      merged.push(intrabars[j]!);
      j += 1;
    }
    if (j === start) {
      merged.push(bar);
    }
  }
  for (let i = covered; i < chartBars.length; i++) {
    merged.push(chartBars[i]!);
  }

  return { bars: merged, note, seconds: pick.seconds };
}

// ── Profile memo ────────────────────────────────────────────────────────────

const PROFILE_CACHE_LIMIT = 64;
const profileCache = new Map<string, { signature: string; profile: VolumeProfile }>();

function barSignature(bars: readonly ProfileBar[]): string {
  const last = bars[bars.length - 1];

  return last
    ? `${bars.length}:${bars[0]!.time}:${last.time}:${last.open}:${last.high}:${last.low}:${last.close}:${last.volume ?? ''}`
    : '0';
}

/** Recompute only when the bars or the profile math inputs change. */
function memoProfile(
  owner: string,
  bars: readonly ProfileBar[],
  options: ProfileMathOptions,
  minMove: number | undefined,
  developingAt: readonly ProfileBar[] | undefined,
): VolumeProfile {
  const signature = [
    barSignature(bars),
    options.rowsLayout,
    options.rowSize,
    options.valueAreaVolume,
    minMove ?? '',
    developingAt ? barSignature(developingAt) : '-',
  ].join('|');
  const cached = profileCache.get(owner);
  if (cached?.signature === signature) {
    profileCache.delete(owner);
    profileCache.set(owner, cached);

    return cached.profile;
  }
  const profile = buildVolumeProfile(
    bars,
    options,
    minMove,
    developingAt?.map((bar) => bar.time),
  );
  profileCache.delete(owner);
  profileCache.set(owner, { signature, profile });
  for (const key of profileCache.keys()) {
    if (profileCache.size <= PROFILE_CACHE_LIMIT) {
      break;
    }
    profileCache.delete(key);
  }

  return profile;
}

// ── Volume profile geometry ─────────────────────────────────────────────────

/** Compact volume label (1.2K, 3.4M). */
export function formatVolume(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '−' : '';
  for (const [size, suffix] of [
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'K'],
  ] as const) {
    if (abs >= size) {
      return `${sign}${(abs / size).toFixed(abs / size >= 100 ? 0 : 1)}${suffix}`;
    }
  }

  return `${sign}${abs >= 10 ? Math.round(abs) : Number(abs.toFixed(1))}`;
}

/** Row colours (unstored keys read the drawing's original look, see settings). */
function profileSwatches(o: VolumeProfileOptions) {
  const swatch = (value: VolumeProfileOptions['upColor']) => ({
    color: value.color,
    alpha: value.opacity,
  });

  return {
    up: swatch(o.upColor),
    down: swatch(o.downColor),
    valueAreaUp: swatch(o.valueAreaUpColor),
    valueAreaDown: swatch(o.valueAreaDownColor),
  };
}

/** Width of each histogram segment for a row, by volume mode. */
export function rowSegments(
  row: ProfileRow,
  mode: VolumeProfileOptions['volume'],
): Array<{ value: number; side: 'up' | 'down' }> {
  if (mode === 'total') {
    return [{ value: row.up + row.down, side: 'up' }];
  }
  if (mode === 'delta') {
    const delta = row.up - row.down;

    return [{ value: Math.abs(delta), side: delta >= 0 ? 'up' : 'down' }];
  }

  return [
    { value: row.up, side: 'up' },
    { value: row.down, side: 'down' },
  ];
}

/** Histogram extent in pixels: anchored at a box edge, `widthPercent` of the box. */
export function histogramExtent(
  startX: number,
  endX: number,
  placement: VolumeProfileOptions['placement'],
  widthPercent: number,
): { base: number; direction: 1 | -1; maxWidth: number } {
  const box = Math.max(0, endX - startX);
  // 48px floor at the default 30% keeps tiny ranges readable (original look).
  const maxWidth = Math.max((box * widthPercent) / 100, (48 * widthPercent) / 30);

  return placement === 'right'
    ? { base: endX, direction: -1, maxWidth }
    : { base: startX, direction: 1, maxWidth };
}

const lineStroke = (
  line: ToggleLineValue,
  from: number,
  to: number,
  y: number,
  style?: GeoStroke['style'],
): GeoStroke => ({
  pts: [
    { x: from, y },
    { x: to, y },
  ],
  color: line.color,
  width: line.width,
  style,
});

export function volumeProfile(kind: 'fixed' | 'anchored') {
  return ({ a, b }: Anchors, d: DrawingLine, g: GeoCtx): ExtraGeometry | null => {
    if (!a || d.time == null || (kind === 'fixed' && (!b || d.time2 == null))) {
      return null;
    }
    const geo = empty();
    const from = kind === 'fixed' ? Math.min(d.time, d.time2!) : d.time;
    const to = kind === 'fixed' ? Math.max(d.time, d.time2!) : Number.POSITIVE_INFINITY;
    const chartBars = g.candles(from, to);
    const startX = kind === 'fixed' ? Math.min(a.x, b!.x) : a.x;
    const endX = kind === 'fixed' ? Math.max(a.x, b!.x) : (chartBars.at(-1)?.x ?? a.x);
    if (chartBars.length === 0) {
      geo.strokes.push({ pts: [a, b ?? a], style: 'dashed' });
      geo.handles = anchorHandles({ a, b: kind === 'fixed' ? b : null, c: null });

      return geo;
    }
    const o = VOLUME_PROFILE_OPTIONS.read(d);
    const source = profileSource(chartBars, o.resolution, g, d.id, to);
    const developing = o.developingPoc.enabled || o.developingValueArea.enabled;
    const profile = memoProfile(
      d.id,
      source.bars,
      o,
      g.minMove,
      developing ? chartBars : undefined,
    );
    const segments = profile.rows.map((row) => rowSegments(row, o.volume));
    const peak =
      Math.max(...segments.map((parts) => parts.reduce((s, p) => s + p.value, 0))) || 1;
    const { base, direction, maxWidth } = histogramExtent(
      startX,
      endX,
      o.placement,
      o.widthPercent,
    );
    const histLeft = direction > 0 ? base : base - maxWidth;
    const histRight = direction > 0 ? base + maxWidth : base;
    const swatch = profileSwatches(o);
    let top = Number.POSITIVE_INFINITY;
    let bottom = Number.NEGATIVE_INFINITY;
    profile.rows.forEach((row, i) => {
      const y1 = g.priceToY(profile.low + i * profile.step);
      const y2 = g.priceToY(profile.low + (i + 1) * profile.step);
      if (y1 == null || y2 == null) {
        return;
      }
      top = Math.min(top, y1, y2);
      bottom = Math.max(bottom, y1, y2);
      if (!o.showHistogram) {
        return;
      }
      const inside =
        o.showValueArea && i >= profile.valueArea[0] && i <= profile.valueArea[1];
      const yTop = Math.min(y1, y2) + 0.5;
      const yBottom = Math.max(Math.max(y1, y2) - 0.5, yTop + 1);
      let offset = 0;
      for (const part of segments[i]!) {
        const width = (part.value / peak) * maxWidth;
        if (width <= 0) {
          continue;
        }
        const x0 = base + direction * offset;
        const x1 = base + direction * (offset + width);
        const tone =
          part.side === 'up'
            ? inside
              ? swatch.valueAreaUp
              : swatch.up
            : inside
              ? swatch.valueAreaDown
              : swatch.down;
        geo.fills.push({
          pts: [
            { x: x0, y: yTop },
            { x: x1, y: yTop },
            { x: x1, y: yBottom },
            { x: x0, y: yBottom },
          ],
          color: tone.color,
          alpha: tone.alpha,
        });
        offset += width;
      }
      if (o.showValues && Math.abs(y2 - y1) >= 8) {
        const value = o.volume === 'delta' ? row.up - row.down : row.up + row.down;
        geo.texts.push({
          x: base + direction * (offset + 3),
          y: (y1 + y2) / 2,
          text: formatVolume(value),
          align: direction > 0 ? 'left' : 'right',
          baseline: 'middle',
          size: 9,
          color: '#787b86',
        });
      }
    });
    const lineLeft = Math.min(startX, histLeft);
    const lineRight = Math.max(endX, histRight);
    if (o.showValueArea) {
      const vaRight = o.extendValueAreaRight ? Math.max(g.width, lineRight) : lineRight;
      for (const [line, price] of [
        [o.vah, profile.vah],
        [o.val, profile.val],
      ] as const) {
        const y = g.priceToY(price);
        if (line.enabled && y != null) {
          geo.strokes.push(lineStroke(line, lineLeft, vaRight, y, line.style));
        }
      }
    }
    const pocY = g.priceToY(profile.pocPrice);
    if (o.poc.enabled && pocY != null) {
      const pocRight = o.extendPocRight ? Math.max(g.width, lineRight) : lineRight;
      geo.strokes.push(lineStroke(o.poc, lineLeft, pocRight, pocY, o.poc.style));
      if (o.pocLabel) {
        geo.texts.push({
          x: (o.extendPocRight ? Math.min(pocRight, g.width - 60) : pocRight) + 4,
          y: pocY,
          text: `POC ${g.price(profile.pocPrice)}`,
          baseline: 'middle',
          size: 10,
          color: o.poc.color,
        });
      }
    }
    if (profile.developing?.length) {
      const xByTime = new Map(chartBars.map((bar) => [bar.time, bar.x]));
      const steps = (price: (p: DevelopingPoint) => number) => {
        const pts: Pt[] = [];
        for (const point of profile.developing!) {
          const x = xByTime.get(point.time);
          const y = g.priceToY(price(point));
          if (x == null || y == null) {
            continue;
          }
          if (pts.length) {
            pts.push({ x, y: pts[pts.length - 1]!.y });
          }
          pts.push({ x, y });
        }

        return pts;
      };
      const developingLines: Array<[ToggleLineValue, Pt[]]> = [];
      if (o.developingPoc.enabled) {
        developingLines.push([o.developingPoc, steps((p) => p.poc)]);
      }
      if (o.developingValueArea.enabled) {
        developingLines.push([o.developingValueArea, steps((p) => p.vaHigh)]);
        developingLines.push([o.developingValueArea, steps((p) => p.vaLow)]);
      }
      for (const [line, pts] of developingLines) {
        if (pts.length > 1) {
          geo.strokes.push({
            pts,
            color: line.color,
            width: line.width,
            style: line.style,
          });
        }
      }
    }
    if (kind === 'fixed' && Number.isFinite(top)) {
      for (const x of [startX, endX]) {
        geo.strokes.push({
          pts: [
            { x, y: top },
            { x, y: bottom },
          ],
          style: 'dashed',
          alpha: 0.5,
          width: 1,
        });
      }
    }
    if (source.note && Number.isFinite(bottom)) {
      geo.texts.push({
        x: startX,
        y: bottom + 4,
        text: source.note,
        baseline: 'top',
        size: 9,
        color: '#787b86',
      });
    }
    const handleY = Number.isFinite(top) ? top : a.y;
    geo.handles =
      kind === 'fixed'
        ? [
            h({ x: a.x, y: handleY }, 'time', null),
            h({ x: b!.x, y: handleY }, 'time2', null),
          ]
        : [h({ x: a.x, y: handleY }, 'time', null)];

    return geo;
  };
}

type Geometry = ExtraToolSpecs<VolumeToolType>[VolumeToolType]['geometry'];

/**
 * Data-driven geometry must never take the drawing layer down: on an
 * unexpected error the drawing falls back to its bare anchors.
 */
export function guardGeometry(geometry: Geometry): Geometry {
  return (anchors, d, g) => {
    try {
      return geometry(anchors, d, g);
    } catch {
      if (!anchors.a) {
        return null;
      }
      const geo = empty();
      geo.strokes.push({ pts: [anchors.a, anchors.b ?? anchors.a], style: 'dashed' });
      geo.handles = anchorHandles(anchors);

      return geo;
    }
  };
}

export const VOLUME_TOOLS: ExtraToolSpecs<VolumeToolType> = {
  'anchored-vwap': { points: 1, color: '#ff9800', geometry: guardGeometry(anchoredVwap) },
  'fixed-range-volume-profile': {
    points: 2,
    color: BLUE,
    fill: 0.4,
    geometry: guardGeometry(volumeProfile('fixed')),
  },
  'anchored-volume-profile': {
    points: 1,
    color: BLUE,
    fill: 0.4,
    geometry: guardGeometry(volumeProfile('anchored')),
  },
};

/** Exposed for tests: drop memoised profiles. */
export function clearVolumeProfileCache(): void {
  profileCache.clear();
}
