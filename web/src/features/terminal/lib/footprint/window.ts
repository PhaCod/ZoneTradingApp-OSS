import { footprintImbalances } from './imbalance.ts';
import {
  footprintRows,
  footprintSummary,
  type FootprintProfile,
  type FootprintRow,
} from './model.ts';

export type FootprintWindowBar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
};
export type FootprintWindowCell = {
  delta: number;
  volume: number;
  poc: boolean;
  maxDelta: boolean;
  imbalance: 'buy' | 'sell' | null;
};
export type FootprintWindowColumn = {
  time: number;
  hovered: boolean;
  loaded: boolean;
  delta: number;
  total: number;
  /** |delta| / (buy + sell), 0–1, for the thin delta bar. */
  share: number;
  /** First and last row index (top-down) covered by the candle's high–low. */
  range: readonly [number, number] | null;
  /** Mini OHLC candle per row (top-down): body, wick or outside the candle. */
  candle: ('body' | 'wick' | null)[];
  rising: boolean;
  cells: (FootprintWindowCell | null)[];
};
export type FootprintWindowModel = {
  time: number;
  price: number;
  step: number;
  /** Row prices from top to bottom; each row spans [price, price + step). */
  prices: number[];
  columns: FootprintWindowColumn[];
};

/** Neighbourhood around the hovered bar, clamped to the loaded series. */
export function footprintWindowRange(index: number, neighbors: number, length: number) {
  const side = Math.max(0, Math.round(neighbors));

  return {
    from: Math.max(0, index - side),
    to: Math.min(length - 1, index + side),
  };
}

/** Row size for the panel: whole multiples of the footprint row step so the
 * largest candle range fits about `rows - 2` rows at zoom 1. Zoom > 1 shows
 * finer rows (more detail around the hovered price), < 1 coarser (overview). */
export function footprintWindowStep(
  baseStep: number,
  bars: readonly FootprintWindowBar[],
  rows: number,
  zoom = 1,
): number {
  let range = 0;
  for (const bar of bars) {
    range = Math.max(range, bar.high - bar.low);
  }
  const multiple = Math.max(
    1,
    Math.ceil(
      range /
        Math.max(1, rows - 2) /
        baseStep /
        (Number.isFinite(zoom) && zoom > 0 ? zoom : 1) -
        1e-9,
    ),
  );

  return Number((baseStep * multiple).toPrecision(12));
}

export function buildFootprintWindow({
  bars,
  hovered,
  price,
  profiles,
  baseStep,
  rows = 15,
  imbalanceRatio = 300,
  zoom = 1,
}: {
  bars: readonly FootprintWindowBar[];
  hovered: number;
  price: number;
  profiles: ReadonlyMap<number, FootprintProfile>;
  baseStep: number;
  rows?: number;
  imbalanceRatio?: number;
  /** windowZoom / 100. */
  zoom?: number;
}): FootprintWindowModel {
  const step = footprintWindowStep(baseStep, bars, rows, zoom);
  // Centred on the hovered price, kept inside the hovered candle's range so
  // hovering above or below a candle still shows its levels.
  const anchor = bars[hovered];
  const focus = anchor ? Math.max(anchor.low, Math.min(anchor.high, price)) : price;
  const centre = Math.floor(focus / step + 1e-7);
  const half = Math.floor(rows / 2);
  const keys: number[] = [];
  for (let key = centre + half; key > centre + half - rows; key--) {
    keys.push(key);
  }
  const prices = keys.map((key) => Number((key * step).toPrecision(12)));
  const columns = bars.map((bar): FootprintWindowColumn => {
    const profile = profiles.get(bar.time);
    const levels: FootprintRow[] = profile ? footprintRows(profile.rows, step) : [];
    const summary = footprintSummary(levels);
    const imbalance = footprintImbalances(levels, step, imbalanceRatio, 0);
    let maxDelta = -1;
    let maxValue = 0;
    levels.forEach((row, i) => {
      const value = Math.abs(row.buy - row.sell);
      if (value > maxValue) {
        maxValue = value;
        maxDelta = i;
      }
    });
    const byKey = new Map(
      levels.map((row, i) => [Math.floor(row.price / step + 1e-7), i] as const),
    );
    const cells = keys.map((key) => {
      const i = byKey.get(key);
      const row = i == null ? undefined : levels[i];
      if (i == null || !row) {
        return null;
      }

      return {
        delta: row.buy - row.sell,
        volume: row.buy + row.sell + row.neutral,
        poc: i === summary.poc,
        maxDelta: i === maxDelta,
        imbalance: imbalance.buy[i]
          ? ('buy' as const)
          : imbalance.sell[i]
            ? ('sell' as const)
            : null,
      };
    });
    const highKey = Math.floor(bar.high / step + 1e-7);
    const lowKey = Math.floor(bar.low / step + 1e-7);
    const first = keys.findIndex((key) => key <= highKey);
    let last = -1;
    for (let i = keys.length - 1; i >= 0; i--) {
      if (keys[i]! >= lowKey) {
        last = i;
        break;
      }
    }
    const traded = summary.buy + summary.sell;
    const bodyTop = Math.max(bar.open, bar.close);
    const bodyBottom = Math.min(bar.open, bar.close);
    const candle = prices.map((low) => {
      const high = low + step;
      if (!(low <= bar.high && high > bar.low)) {
        return null;
      }

      return low <= bodyTop && high > bodyBottom ? ('body' as const) : ('wick' as const);
    });

    return {
      time: bar.time,
      hovered: bar.time === bars[hovered]?.time,
      loaded: profile != null,
      delta: summary.delta,
      total: summary.total,
      share: traded > 0 ? Math.abs(summary.delta) / traded : 0,
      range: first >= 0 && last >= first ? [first, last] : null,
      candle,
      rising: bar.close >= bar.open,
      cells,
    };
  });

  return { time: bars[hovered]?.time ?? 0, price, step, prices, columns };
}

/** Places the panel beside the hovered candle: right by default, flipped left
 * near the right edge, clamped vertically. It never covers the candle unless
 * neither side has room, in which case the wider side is used and clamped. */
export function placeFootprintWindow({
  x,
  y,
  candleHalfWidth,
  width,
  height,
  areaWidth,
  areaHeight,
  gap = 12,
  margin = 4,
}: {
  x: number;
  y: number;
  candleHalfWidth: number;
  width: number;
  height: number;
  areaWidth: number;
  areaHeight: number;
  gap?: number;
  margin?: number;
}): { left: number; top: number; side: 'left' | 'right' } {
  const offset = candleHalfWidth + gap;
  const right = x + offset;
  const left = x - offset - width;
  const fitsRight = right + width <= areaWidth - margin;
  const fitsLeft = left >= margin;
  const side: 'left' | 'right' =
    fitsRight || (!fitsLeft && areaWidth - x >= x) ? 'right' : 'left';
  const raw = side === 'right' ? right : left;
  const top = Math.round(
    Math.max(margin, Math.min(areaHeight - height - margin, y - height / 2)),
  );

  return {
    left: Math.round(Math.max(margin, Math.min(areaWidth - width - margin, raw))),
    top: Math.max(margin, top),
    side,
  };
}
