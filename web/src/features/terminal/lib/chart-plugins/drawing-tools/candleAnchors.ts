import type { Time } from 'lightweight-charts';
import {
  TF_INTERVAL_MS,
  type CandleAnchor,
  type CandleAnchorField,
  type DrawingPoint,
  type Timeframe,
} from '../../../pages/trading/constants.ts';

export type AnchorBar = {
  time: Time;
  high?: number;
  low?: number;
  open?: number;
  close?: number;
};
export const CANDLE_FIELDS = ['high', 'low', 'open', 'close'] as const;
const samePrice = (a: number, b: number) =>
  Number.isFinite(a) &&
  Number.isFinite(b) &&
  Math.abs(a - b) <= Math.max(1, Math.abs(a), Math.abs(b)) * 1e-10;

export function candleLowerBound(data: readonly AnchorBar[], time: number): number {
  let low = 0;
  let high = data.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (Number(data[mid]!.time) < time) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }

  return low;
}

export function candleWindowEnd(
  data: readonly AnchorBar[],
  index: number,
  intervalSec: number,
): number {
  const time = Number(data[index]!.time);
  const next = Number(data[index + 1]?.time);

  // Honour actual session/DST boundaries, without spanning a weekend/closed session.
  return next > time && next - time <= intervalSec * 1.5 ? next : time + intervalSec;
}

/** Only maps real in-session timestamps; future/closed-session whitespace retains interpolation. */
export function containingCandleTime(
  data: readonly AnchorBar[],
  time: number,
  intervalSec: number,
): number {
  const at = candleLowerBound(data, time);
  if (Number(data[at]?.time) === time) {
    return time;
  }
  const index = at - 1;

  return index >= 0 && time < candleWindowEnd(data, index, intervalSec)
    ? Number(data[index]!.time)
    : time;
}

function validAnchor(point: DrawingPoint, anchor: CandleAnchor): boolean {
  return (
    point.time === anchor.time &&
    samePrice(point.price, anchor.price) &&
    Number.isFinite(anchor.endTime) &&
    anchor.endTime > anchor.time &&
    Number.isFinite(anchor.value) &&
    CANDLE_FIELDS.includes(anchor.field)
  );
}

/** Resolve time only. Never move a price or rewrite the saved drawing during a TF switch. */
export function resolveCandleAnchorTime(
  data: readonly AnchorBar[],
  intervalSec: number,
  point: DrawingPoint,
  createdTf?: string,
  cache?: Map<string, number>,
  liveCache?: Map<string, number>,
): number {
  const anchor = point.candleAnchor;
  const valid = anchor && validAnchor(point, anchor);
  const sourceInterval = valid
    ? anchor.endTime - anchor.time
    : (TF_INTERVAL_MS[createdTf as Timeframe] ?? 0) / 1000;
  if (!data.length || !sourceInterval || sourceInterval === intervalSec) {
    return point.time;
  }
  if (sourceInterval < intervalSec) {
    return containingCandleTime(data, point.time, intervalSec);
  }
  // An explicitly moved point must not inherit its previous candle attachment.
  if (anchor && !valid) {
    return point.time;
  }
  const end = valid ? anchor.endTime : point.time + sourceInterval;
  const key = `${point.time}:${end}:${point.price}:${valid ? anchor.field + ':' + anchor.value : 'legacy'}`;
  const cached = cache?.get(key) ?? liveCache?.get(key);
  if (cached != null) {
    return cached;
  }
  const remember = (time: number, stable = false) => {
    const target =
      stable || Number(data[data.length - 1]!.time) >= end ? cache : liveCache;
    target?.set(key, time);
    if (target && target.size > 4096) {
      target.delete(target.keys().next().value!);
    }

    return time;
  };
  const from = candleLowerBound(data, point.time);
  const to = candleLowerBound(data, end);
  if (from >= to) {
    return point.time;
  }
  let field: CandleAnchorField | undefined = valid ? anchor.field : undefined;
  const value = valid ? anchor.value : point.price;
  if (!field) {
    // Conservative migration for existing drawings: only infer an actual OHLC
    // extreme of the entire source candle, never a merely nearby freehand price.
    let high = -Infinity;
    let low = Infinity;
    for (let i = from; i < to; i++) {
      const bar = data[i]!;
      if (bar.high != null) {
        high = Math.max(high, bar.high);
      }
      if (bar.low != null) {
        low = Math.min(low, bar.low);
      }
    }
    field = samePrice(value, high)
      ? 'high'
      : samePrice(value, low)
        ? 'low'
        : data[from]?.open != null && samePrice(value, data[from]!.open!)
          ? 'open'
          : data[to - 1]?.close != null && samePrice(value, data[to - 1]!.close!)
            ? 'close'
            : undefined;
  }
  if (!field) {
    return remember(point.time);
  }
  let result = point.time;
  let found = false;
  for (let i = from; i < to; i++) {
    const candidate = data[i]![field];
    if (candidate != null && samePrice(candidate, value)) {
      result = Number(data[i]!.time);
      found = true;
      if (field !== 'close') {
        break;
      }
    }
  }

  // First matching extremes/open stay fixed even if a live source candle later
  // expands. Unresolved/live-close lookups last only for this data revision;
  // history repair and TF changes clear both bounded caches.
  return remember(result, found && field !== 'close');
}
