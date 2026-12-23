// ZoneTrading Pine runtime: request.security contexts and bar alignment
// (independent implementation from the Pine Script user manual's description of
// other-timeframe requests).
import type { PineNeed } from '../../runtime/types.ts';
import type { Bars } from './core.ts';
import { MODIFIER, periodBucket } from './lib/environment.ts';

export interface Timeframe {
  label: string;
  /** Nominal length in seconds (a month counts 30 days). */
  sec: number;
  kind: 'sec' | 'week' | 'month';
  n: number;
}

/** `""` → null (the chart's timeframe); `"60"`, `"1D"`, `"W"`, `"3M"`, `"30S"`… */
export function parseTimeframe(label: string, chartSeconds: number): Timeframe | null {
  const text = label.trim().toUpperCase();
  if (!text) {
    return null;
  }
  const match = /^(\d*)([SDWMH]?)$/.exec(text);
  const n = match?.[1] ? Number(match[1]) : 1;
  if (!match || !Number.isSafeInteger(n) || n < 1) {
    throw new Error(`Invalid timeframe '${label}'`);
  }
  switch (match[2]) {
    case 'S':
      return { label: text, sec: n, kind: 'sec', n };
    case 'H':
      return { label: String(n * 60), sec: n * 3600, kind: 'sec', n: n * 60 };
    case 'D':
      return { label: text, sec: n * 86_400, kind: 'sec', n };
    case 'W':
      return { label: text, sec: n * 604_800, kind: 'week', n };
    case 'M':
      return { label: text, sec: n * 2_592_000, kind: 'month', n };
    default:
      return n * 60 === chartSeconds
        ? { label: text, sec: chartSeconds, kind: 'sec', n }
        : { label: text, sec: n * 60, kind: 'sec', n };
  }
}

export interface SecurityTarget {
  key: string;
  symbol: string;
  modifier: string;
  timeframe: Timeframe;
}

export function securityNeed(target: SecurityTarget): PineNeed {
  const { timeframe } = target;

  return {
    key: target.key,
    symbol: target.symbol,
    sec: timeframe.sec,
    tf: timeframe.label,
    kind: timeframe.kind,
    n: timeframe.n,
  };
}

export function splitTicker(ticker: string): { symbol: string; modifier: string } {
  const [symbol = '', modifier = ''] = ticker.split(MODIFIER);

  return { symbol, modifier };
}

/** Heikin Ashi candles computed from regular ones. */
export function heikinAshi(bars: Bars): Bars {
  const result: Bars = { t: [...bars.t], o: [], h: [], l: [], c: [], v: [...bars.v] };
  for (let index = 0; index < bars.t.length; index++) {
    const close = (bars.o[index]! + bars.h[index]! + bars.l[index]! + bars.c[index]!) / 4;
    const open =
      index === 0
        ? (bars.o[index]! + bars.c[index]!) / 2
        : (result.o[index - 1]! + result.c[index - 1]!) / 2;
    result.o.push(open);
    result.c.push(close);
    result.h.push(Math.max(bars.h[index]!, open, close));
    result.l.push(Math.min(bars.l[index]!, open, close));
  }

  return result;
}

/** Close time (ms) of each requested bar: the next bar's open, capped by its length. */
function closeTimes(bars: Bars, seconds: number): number[] {
  return bars.t.map((time, index) => {
    const next = bars.t[index + 1];
    const nominal = time + seconds * 1000;

    return next === undefined ? nominal : Math.min(next, nominal);
  });
}

export interface Alignment {
  /** Requested bar index for each chart bar; -1 for na. */
  single: Int32Array;
  /** Lower timeframes: requested bars inside each chart bar ([start, end)). */
  ranges?: [number, number][];
}

/**
 * Chart bar → requested bar. Higher timeframes without lookahead show a bar's value
 * from the chart bar on which it closes (the last chart bar also sees a still-forming
 * one); `gaps` leaves the other chart bars na. With lookahead the chart bar sees the
 * requested bar containing it. Lower timeframes give the last bar inside the chart bar.
 */
export function alignBars(
  chart: Bars,
  chartSeconds: number,
  requested: Bars,
  requestedSeconds: number,
  options: { gaps: boolean; lookahead: boolean },
): Alignment {
  const count = chart.t.length;
  const single = new Int32Array(count).fill(-1);
  const closes = closeTimes(requested, requestedSeconds);
  const chartCloses = closeTimes(chart, chartSeconds);
  if (requestedSeconds < chartSeconds) {
    const ranges: [number, number][] = [];
    let j = 0;
    for (let i = 0; i < count; i++) {
      while (j < requested.t.length && requested.t[j]! < chart.t[i]!) {
        j++;
      }
      const start = j;
      while (j < requested.t.length && requested.t[j]! < chartCloses[i]!) {
        j++;
      }
      ranges.push([start, j]);
      single[i] = j > start ? j - 1 : -1;
    }

    return { single, ranges };
  }
  let closed = -1;
  let containing = 0;
  for (let i = 0; i < count; i++) {
    const open = chart.t[i]!;
    const close = chartCloses[i]!;
    while (containing + 1 < requested.t.length && requested.t[containing + 1]! <= open) {
      containing++;
    }
    const inside =
      requested.t[containing] !== undefined && requested.t[containing]! <= open;
    if (options.lookahead) {
      const first = i === 0 || chart.t[i - 1]! < requested.t[containing]!;
      single[i] = inside && (!options.gaps || first) ? containing : -1;
      continue;
    }
    const before = closed;
    while (closed + 1 < requested.t.length && closes[closed + 1]! <= close) {
      closed++;
    }
    const isLast = i === count - 1;
    if (
      isLast &&
      inside &&
      containing === requested.t.length - 1 &&
      containing > closed
    ) {
      // The still-forming requested bar on the latest chart bar.
      single[i] = containing;
    } else if (options.gaps) {
      single[i] = closed > before ? closed : -1;
    } else {
      single[i] = closed;
    }
  }

  return { single };
}

/**
 * Candles of a coarser timeframe built from the host's finer source bars (the host
 * loads 1D for months, 1h for 2H…). Each candle opens at its first source bar.
 */
export function aggregateBars(bars: Bars, seconds: number, timezone: string): Bars {
  const result: Bars = { t: [], o: [], h: [], l: [], c: [], v: [] };
  let bucket = Number.NaN;
  for (let index = 0; index < bars.t.length; index++) {
    const current = periodBucket(bars.t[index]!, seconds, timezone);
    const last = result.t.length - 1;
    if (current === bucket && last >= 0) {
      result.h[last] = Math.max(result.h[last]!, bars.h[index]!);
      result.l[last] = Math.min(result.l[last]!, bars.l[index]!);
      result.c[last] = bars.c[index]!;
      result.v[last] = result.v[last]! + bars.v[index]!;
    } else {
      bucket = current;
      result.t.push(bars.t[index]!);
      result.o.push(bars.o[index]!);
      result.h.push(bars.h[index]!);
      result.l.push(bars.l[index]!);
      result.c.push(bars.c[index]!);
      result.v.push(bars.v[index]!);
    }
  }

  return result;
}
