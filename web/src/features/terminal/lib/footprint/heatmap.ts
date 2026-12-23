import { footprintRows, type FootprintRow } from './model.ts';

/** Ramp stops for traded-volume intensity: blue → cyan → green → yellow → red. */
const RAMP: readonly (readonly [number, number, number, number])[] = [
  [0, 37, 74, 220],
  [0.25, 0, 190, 230],
  [0.5, 46, 204, 90],
  [0.75, 250, 214, 45],
  [1, 230, 46, 46],
];
export type HeatmapScaleMode = 'log' | 'percentile';
export type HeatmapCell = { price: number; volume: number };

/** Traded volume (or quote-tick count for estimate feeds) per price bin of one candle.
 * Bins follow the footprint row step, so heatmap and cells share price levels. */
export function heatmapBins(rows: FootprintRow[], step: number): HeatmapCell[] {
  return footprintRows(rows, step)
    .map((row) => ({ price: row.price, volume: row.sell + row.buy + row.neutral }))
    .filter((cell) => cell.volume > 0);
}

export function heatmapRamp(t: number): [number, number, number] {
  const value = Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0;
  for (let i = 1; i < RAMP.length; i++) {
    const [stop, r, g, b] = RAMP[i]!;
    if (value <= stop) {
      const [previous, pr, pg, pb] = RAMP[i - 1]!;
      const k = (value - previous) / (stop - previous);

      return [
        Math.round(pr + (r - pr) * k),
        Math.round(pg + (g - pg) * k),
        Math.round(pb + (b - pb) * k),
      ];
    }
  }
  const last = RAMP.at(-1)!;

  return [last[1], last[2], last[3]];
}

/** Low-intensity bins stay faint so the chart background remains visible. */
export function heatmapColor(t: number, opacity: number): string {
  const [r, g, b] = heatmapRamp(t);
  const alpha =
    Math.max(0, Math.min(1, opacity)) * (0.55 + 0.45 * Math.max(0, Math.min(1, t)));

  return `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(3))})`;
}

/** Maps volume to 0–1. Log compresses outliers; percentile ranks within the visible set. */
export function createHeatmapScale(
  values: readonly number[],
  mode: HeatmapScaleMode,
): (value: number) => number {
  const positive = values.filter((value) => Number.isFinite(value) && value > 0);
  if (!positive.length) {
    return () => 0;
  }
  if (mode === 'percentile') {
    const sorted = Float64Array.from(positive).sort();

    return (value) => {
      if (!(value > 0)) {
        return 0;
      }
      let low = 0;
      let high = sorted.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (sorted[middle]! <= value) {
          low = middle + 1;
        } else {
          high = middle;
        }
      }

      return low / sorted.length;
    };
  }
  let low = Infinity;
  let high = 0;
  for (const value of positive) {
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  const minimum = Math.log1p(low);
  const range = Math.log1p(high) - minimum;

  // Log distance between the smallest and largest visible bin uses the full ramp.
  return (value) =>
    !(value > 0)
      ? 0
      : range > 0
        ? Math.max(0, Math.min(1, (Math.log1p(value) - minimum) / range))
        : 1;
}
