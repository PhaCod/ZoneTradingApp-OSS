import type { useQueryClient } from '@tanstack/react-query';
import {
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  LineStyle,
  type Time,
} from 'lightweight-charts';
import type { Dispatch, SetStateAction } from 'react';
import type { ChartPreferences } from '../../../hooks/useChartPreferences.ts';
import { queryKeys } from '../../../services/queries.ts';
import type { Candle } from '../../../services/schemas.ts';
import {
  candleToLegend,
  type OhlcvLegend,
  type TickData,
} from './chart-legend/legend.ts';
import { isValidChartQuote, resolveChartPrice } from '../chartPrice.ts';
import { type CHART_COLORS, TF_INTERVAL_MS, type Timeframe } from '../constants.ts';
import { candleIndexAt } from '../liveCandleTail.ts';
import { getCandleBucketTime, toUnixMs, toUnixSeconds } from '../utils.ts';

// ── Staleness recovery ─────────────────────────────────────────────────────
// Shared by the live-candle and tick-smoothing effects so either path can
// trigger a REST refetch when the chart falls more than 1.5 intervals behind
// wall-clock. Throttled to ≤1 refetch per 3 s across both callers.
export function requestGapRefetch(
  refAtRef: { current: number },
  qc: ReturnType<typeof useQueryClient>,
  symbol: string,
  timeframe: string,
): void {
  const now = Date.now();
  if (now - refAtRef.current <= 3_000) {
    return;
  }
  refAtRef.current = now;
  qc.invalidateQueries({
    queryKey: queryKeys.market.candles(symbol, timeframe),
  });
}

// ── Real-time series update helpers ──────────────────────────────────────────
// Extracted from the live-candle / tick / bid-ask effects so each effect body
// stays under the cognitive-complexity limit. Behaviour is unchanged — these are
// pure relocations that operate on a shared context handed in by the effect.

export type ChartColors = (typeof CHART_COLORS)['dark'];
export type Ref<T> = { current: T };
type LiveCandleData = {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  timestamp: number;
};

export interface RtCtx {
  series: ISeriesApi<'Candlestick'>;
  volume: ISeriesApi<'Histogram'> | null;
  lastCandle: Ref<CandlestickData<Time> | null>;
  liveCandleTs: Ref<number>;
  legendVol: Ref<number>;
  gapAt: Ref<number>;
  bidLine: Ref<IPriceLine | null>;
  askLine: Ref<IPriceLine | null>;
  currentPriceLine: Ref<IPriceLine | null>;
  colors: ChartColors;
  currentPriceLineColor: string;
  timeframe: Timeframe;
  symbol: string;
  qc: ReturnType<typeof useQueryClient>;
  setLegend: Dispatch<SetStateAction<OhlcvLegend | null>>;
  requestTail?: (bucket: number) => boolean;
}

function intervalSecOf(tf: Timeframe): number {
  return (TF_INTERVAL_MS[tf] ?? 60_000) / 1000;
}

function usesBrokerSessionBoundaries(tf: Timeframe): boolean {
  return (TF_INTERVAL_MS[tf] ?? 60_000) >= 24 * 60 * 60 * 1000;
}

function liveBarTime(timestamp: number, previous: number, timeframe: Timeframe): number {
  const raw = toUnixSeconds(timestamp);
  if (usesBrokerSessionBoundaries(timeframe)) {
    const interval = intervalSecOf(timeframe);

    return raw - previous <= interval * 1.5 ? previous : raw;
  }

  return getCandleBucketTime(toUnixMs(timestamp), timeframe);
}

// Paint the authoritative server volume bar for the current candle.
function paintServerVolume(live: LiveCandleData, barTime: Time, ctx: RtCtx): void {
  if (!ctx.volume || live.volume == null) {
    return;
  }
  ctx.legendVol.current = live.volume;
  try {
    ctx.volume.update({
      time: barTime,
      value: live.volume,
      color: live.close >= live.open ? ctx.colors.volumeUp : ctx.colors.volumeDown,
    });
  } catch {
    /* safe to ignore */
  }
}

// Primary: server-aggregated CandleUpdate (authoritative OHLCV).
export function applyServerCandle(live: LiveCandleData, ctx: RtCtx): void {
  const rawTs = toUnixSeconds(live.timestamp);
  const previous = ctx.lastCandle.current;
  if (Number.isNaN(rawTs) || rawTs <= 0 || !previous) {
    return;
  }
  const ts = liveBarTime(live.timestamp, previous.time as number, ctx.timeframe);
  if (rawTs < (previous.time as number) || ts < (previous.time as number)) {
    return;
  }
  if (ts - (previous.time as number) > intervalSecOf(ctx.timeframe) * 1.5) {
    requestGapRefetch(ctx.gapAt, ctx.qc, ctx.symbol, ctx.timeframe);

    return;
  }
  if (ts > (previous.time as number) && ctx.requestTail?.(ts)) {
    return;
  }
  const bar: CandlestickData<Time> = {
    time: ts as Time,
    open: live.open,
    high: live.high,
    low: live.low,
    close: live.close,
  };
  try {
    ctx.series.update(bar);
  } catch {
    return;
  }
  ctx.lastCandle.current = bar;
  ctx.liveCandleTs.current = toUnixMs(live.timestamp);
  paintServerVolume(live, ts as Time, ctx);
  ctx.setLegend(candleToLegend(bar, live.volume || 0));
}

// Build the tick-smoothed bar for the current bucket (continuation or fresh).
function buildTickBar(
  prev: CandlestickData<Time>,
  isContinuation: boolean,
  bucketTime: Time,
  price: number,
  ctx: RtCtx,
): CandlestickData<Time> | null {
  if (isContinuation) {
    return {
      time: bucketTime,
      open: prev.open,
      high: Math.max(prev.high, price),
      low: Math.min(prev.low, price),
      close: price,
    };
  }
  if ((bucketTime as number) <= (prev.time as number)) {
    return null;
  }
  if (
    (bucketTime as number) - (prev.time as number) >
    intervalSecOf(ctx.timeframe) * 1.5
  ) {
    requestGapRefetch(ctx.gapAt, ctx.qc, ctx.symbol, ctx.timeframe);

    return null;
  }

  return {
    time: bucketTime,
    open: price,
    high: price,
    low: price,
    close: price,
  };
}

// A new bucket has no aggregated volume yet — seed it at 0 so a fresh candle
// never inherits the previous bar's full-height volume.
function paintTickVolume(
  bar: CandlestickData<Time>,
  isContinuation: boolean,
  bucketTime: Time,
  ctx: RtCtx,
): void {
  if (!ctx.volume) {
    return;
  }
  if (!isContinuation) {
    ctx.legendVol.current = 0;
  }
  try {
    ctx.volume.update({
      time: bucketTime,
      value: ctx.legendVol.current,
      color: bar.close >= bar.open ? ctx.colors.volumeUp : ctx.colors.volumeDown,
    });
  } catch {
    /* safe to ignore */
  }
}

// Secondary: tick smoothing between server CandleUpdate pulses.
export function applyTick(tick: TickData, ctx: RtCtx): void {
  if (!tick.timestamp) {
    return;
  }
  const tickMs = toUnixMs(tick.timestamp);
  if (ctx.liveCandleTs.current && tickMs <= ctx.liveCandleTs.current) {
    return;
  }
  const prev = ctx.lastCandle.current;
  if (!prev) {
    return;
  }
  if (!isValidChartQuote(tick)) {
    return;
  }
  // MT5 daily/weekly bars start at the broker's session boundary, not
  // necessarily at 00:00 UTC. Re-bucketing their ticks by UTC would split
  // the still-open bar immediately after switching to an HTF.
  const bucketTime = (
    usesBrokerSessionBoundaries(ctx.timeframe)
      ? prev.time
      : getCandleBucketTime(tickMs, ctx.timeframe)
  ) as Time;
  const isContinuation = prev.time === bucketTime;
  // Confirm both sides of the boundary before appending. Once appended, the
  // native chart cannot amend the preceding close with an incremental update.
  if (
    !isContinuation &&
    (bucketTime as number) > (prev.time as number) &&
    (bucketTime as number) - (prev.time as number) <=
      intervalSecOf(ctx.timeframe) * 1.5 &&
    ctx.requestTail?.(bucketTime as number)
  ) {
    return;
  }
  const bar = buildTickBar(prev, isContinuation, bucketTime, tick.bid, ctx);
  if (!bar) {
    return;
  }
  try {
    ctx.series.update(bar);
  } catch {
    return;
  }
  ctx.lastCandle.current = bar;
  paintTickVolume(bar, isContinuation, bucketTime, ctx);
  ctx.setLegend((prevLegend) => ({
    ...candleToLegend(bar, 0),
    v: isContinuation ? (prevLegend?.v ?? 0) : 0,
  }));
}

export function paintBrokerTail(
  bars: Candle[],
  ctx: RtCtx,
  chart: IChartApi | null,
): void {
  const current = ctx.lastCandle.current;
  if (!current) {
    return;
  }
  const lastTime = current.time as number;
  let before: readonly CandlestickData<Time>[] | undefined;
  const getBefore = () =>
    (before ??= ctx.series.data() as readonly CandlestickData<Time>[]);
  bars = bars.map((bar) =>
    bar.time === lastTime && bar.time === bars.at(-1)?.time
      ? {
          ...bar,
          high: Math.max(bar.high, current.high),
          low: Math.min(bar.low, current.low),
          volume: Math.max(bar.volume, ctx.legendVol.current),
        }
      : bar,
  );
  const changedPast = bars.some((bar) => {
    if (bar.time >= lastTime) {
      return false;
    }
    const data = getBefore();
    const index = candleIndexAt(data, bar.time);
    const old = data[index];

    return (
      old &&
      (old.open !== bar.open ||
        old.high !== bar.high ||
        old.low !== bar.low ||
        old.close !== bar.close)
    );
  });
  if (changedPast) {
    // An overlapping history refresh may have advanced the chart during the
    // request. Repair only then; normal rollovers use two O(1) updates below.
    const range = chart?.timeScale().getVisibleLogicalRange();
    const byTime = new Map(getBefore().map((bar) => [bar.time as number, bar]));
    for (const bar of bars) {
      byTime.set(bar.time, { ...bar, time: bar.time as Time });
    }
    const data = [...byTime.values()].sort(
      (a, b) => (a.time as number) - (b.time as number),
    );
    ctx.series.setData(data);
    ctx.lastCandle.current = data.at(-1) ?? null;
    if (ctx.volume) {
      const volume = new Map(ctx.volume.data().map((bar) => [bar.time as number, bar]));
      for (const bar of bars) {
        volume.set(bar.time, {
          time: bar.time as Time,
          value: bar.volume,
          color: bar.close >= bar.open ? ctx.colors.volumeUp : ctx.colors.volumeDown,
        });
      }
      ctx.volume.setData(
        [...volume.values()].sort((a, b) => (a.time as number) - (b.time as number)),
      );
    }
    if (range) {
      chart?.timeScale().setVisibleLogicalRange(range);
    }
  } else {
    for (const bar of bars) {
      if (bar.time < lastTime) {
        continue;
      }
      const candle = { ...bar, time: bar.time as Time };
      ctx.series.update(candle);
      ctx.lastCandle.current = candle;
      paintServerVolume({ ...bar, timestamp: bar.time }, bar.time as Time, ctx);
    }
  }
  const last = bars.find((bar) => bar.time === ctx.lastCandle.current?.time);
  if (last) {
    ctx.legendVol.current = last.volume;
  }
  if (ctx.lastCandle.current) {
    ctx.setLegend(candleToLegend(ctx.lastCandle.current, ctx.legendVol.current));
  }
}

function removePriceLineSafe(
  ref: Ref<IPriceLine | null>,
  series: ISeriesApi<'Candlestick'>,
): void {
  if (!ref.current) {
    return;
  }
  try {
    series.removePriceLine(ref.current);
  } catch {
    /* ignore */
  }
  ref.current = null;
}

// Move an existing price line in place (applyOptions) or create it — avoids the
// remove+create churn that flickers the chart at tick rate.
function upsertPriceLine(
  ref: Ref<IPriceLine | null>,
  series: ISeriesApi<'Candlestick'>,
  enabled: boolean,
  opts: Parameters<ISeriesApi<'Candlestick'>['createPriceLine']>[0],
): void {
  if (!enabled) {
    removePriceLineSafe(ref, series);

    return;
  }
  if (ref.current) {
    try {
      ref.current.applyOptions(opts);

      return;
    } catch {
      ref.current = null;
    }
  }
  ref.current = series.createPriceLine(opts);
}

export function applyBidAskLines(
  tick: TickData | undefined,
  prefs: ChartPreferences & { isReplaying: boolean },
  ctx: RtCtx,
): void {
  const series = ctx.series;
  const quote = !prefs.isReplaying && isValidChartQuote(tick) ? tick : undefined;
  upsertPriceLine(ctx.bidLine, series, !!quote && prefs.showBidLine, {
    price: quote?.bid ?? 0,
    color: ctx.colors.bidLine,
    lineWidth: Math.min(4, Math.max(1, Number(prefs.bidLineWidth) || 1)) as 1 | 2 | 3 | 4,
    lineStyle:
      prefs.bidLineStyle === 'solid'
        ? LineStyle.Solid
        : prefs.bidLineStyle === 'dotted'
          ? LineStyle.Dotted
          : LineStyle.Dashed,
    axisLabelVisible: prefs.bidLabelVisible,
    title: prefs.bidLabelTitle,
    axisLabelColor: prefs.colorBidLabelBg || ctx.colors.bidLabelBg,
    axisLabelTextColor: prefs.colorBidLabelText || '#ffffff',
  });
  upsertPriceLine(ctx.askLine, series, !!quote && prefs.showAskLine, {
    price: quote?.ask ?? 0,
    color: ctx.colors.askLine,
    lineWidth: Math.min(4, Math.max(1, Number(prefs.askLineWidth) || 1)) as 1 | 2 | 3 | 4,
    lineStyle:
      prefs.askLineStyle === 'solid'
        ? LineStyle.Solid
        : prefs.askLineStyle === 'dotted'
          ? LineStyle.Dotted
          : LineStyle.Dashed,
    axisLabelVisible: prefs.askLabelVisible,
    title: prefs.askLabelTitle,
    axisLabelColor: prefs.colorAskLabelBg || ctx.colors.askLabelBg,
    axisLabelTextColor: prefs.colorAskLabelText || '#ffffff',
  });
  const bar = ctx.lastCandle.current;
  const price = resolveChartPrice(
    tick,
    bar?.close,
    prefs.isReplaying,
    typeof bar?.time === 'number' ? bar.time : undefined,
  );
  // The native series close line is disabled: this is the single current-price
  // line, sharing the same Bid quote as the badge and tick-updated candles.
  upsertPriceLine(ctx.currentPriceLine, series, price != null, {
    price: price ?? 0,
    color: ctx.currentPriceLineColor,
    lineWidth: Math.min(4, Math.max(1, Number(prefs.currentPriceLineWidth) || 1)) as
      1 | 2 | 3 | 4,
    lineStyle:
      prefs.currentPriceLineStyle === 'solid'
        ? LineStyle.Solid
        : prefs.currentPriceLineStyle === 'dashed'
          ? LineStyle.Dashed
          : LineStyle.Dotted,
    axisLabelVisible: false,
    title: '',
    axisLabelColor: ctx.currentPriceLineColor,
    axisLabelTextColor: '#ffffff',
  });
}

// ── Server-data (setData) helpers ────────────────────────────────────────────
// Extracted from the historical-fetch / periodic-sync effect so its body stays
// under the complexity limit. Pure relocations — behaviour is unchanged.

function liveBarFrom(live: LiveCandleData): CandlestickData<Time> | null {
  const ts = toUnixSeconds(live.timestamp);
  if (Number.isNaN(ts) || ts <= 0) {
    return null;
  }

  return {
    time: ts as Time,
    open: live.open,
    high: live.high,
    low: live.low,
    close: live.close,
  };
}

export function legendFromSeries(
  chartData: CandlestickData<Time>[],
  volumeData: HistogramData<Time>[],
): OhlcvLegend | null {
  const last = chartData[chartData.length - 1];
  if (!last) {
    return null;
  }
  const vol = volumeData.length > 0 ? (volumeData[volumeData.length - 1]?.value ?? 0) : 0;

  return candleToLegend(last, vol);
}

/** Reserve a proportional blank margin after the latest bar on the time scale. */
export function applyFutureTimeExtension(
  chart: IChartApi | null,
  enabled: boolean,
  /** Bars the view will show; pass it after a reset, when the range is still stale. */
  barsInView?: number,
): void {
  if (!chart) {
    return;
  }
  const timeScale = chart.timeScale();
  const range = barsInView === undefined ? timeScale.getVisibleLogicalRange() : null;
  const visibleBars =
    barsInView ??
    (range
      ? range.to - range.from
      : timeScale.width() / (timeScale.options()?.barSpacing ?? 6));
  const rightOffset =
    enabled && Number.isFinite(visibleBars)
      ? Math.max(1, Math.round(visibleBars * 0.25))
      : 0;
  timeScale.applyOptions({
    rightOffset,
    shiftVisibleRangeOnNewBar: enabled,
  });
}

// Re-apply the latest live bar after a periodic refetch (viewport preserved).
export function reapplyLive(live: LiveCandleData | undefined, ctx: RtCtx): void {
  if (!live) {
    return;
  }
  const bar = liveBarFrom(live);
  if (!bar) {
    return;
  }
  if ((bar.time as number) < (ctx.lastCandle.current?.time as number)) {
    return;
  }
  try {
    ctx.series.update(bar);
    ctx.lastCandle.current = bar;
  } catch {
    /* safe to ignore */
  }
}

// Replay the buffered live candle immediately after history is painted so the
// last bar isn't stuck at the final historical close until the next tick.
export function replayBufferedLive(
  buffered: LiveCandleData | undefined,
  chartData: CandlestickData<Time>[],
  ctx: RtCtx,
): void {
  if (!buffered) {
    return;
  }
  const liveTs = toUnixSeconds(buffered.timestamp);
  const lastHistBarSec = (chartData[chartData.length - 1]?.time as number) ?? 0;
  if (Number.isNaN(liveTs) || liveTs <= 0 || liveTs < lastHistBarSec) {
    return;
  }
  const barTime = liveBarTime(buffered.timestamp, lastHistBarSec, ctx.timeframe);
  if (barTime - lastHistBarSec > intervalSecOf(ctx.timeframe) * 1.5) {
    requestGapRefetch(ctx.gapAt, ctx.qc, ctx.symbol, ctx.timeframe);

    return;
  }
  const liveBar = liveBarFrom(buffered);
  if (!liveBar) {
    return;
  }
  try {
    liveBar.time = barTime as Time;
    ctx.series.update(liveBar);
    ctx.lastCandle.current = liveBar;
    ctx.liveCandleTs.current = toUnixMs(buffered.timestamp);
  } catch {
    /* safe to ignore — timestamp may be older than series */
  }
}

// If the freshest bar is >2 intervals stale, schedule one delayed refetch to
// close the gap before any live CandleUpdate paints over it. Throttled to 3 s.
export function scheduleStaleRefetch(
  chartData: CandlestickData<Time>[],
  ctx: RtCtx,
): (() => void) | undefined {
  const lastBarSec = (chartData[chartData.length - 1]?.time as number) ?? 0;
  const nowSec = Math.floor(Date.now() / 1000);
  if (lastBarSec <= 0 || nowSec - lastBarSec <= intervalSecOf(ctx.timeframe) * 2) {
    return undefined;
  }
  const now = Date.now();
  if (now - ctx.gapAt.current <= 3_000) {
    return undefined;
  }
  ctx.gapAt.current = now;
  const { symbol, timeframe, qc } = ctx;
  const timer = window.setTimeout(() => {
    qc.invalidateQueries({
      queryKey: queryKeys.market.candles(symbol, timeframe),
    });
  }, 1_500);

  return () => window.clearTimeout(timer);
}
