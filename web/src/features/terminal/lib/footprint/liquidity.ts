import { createHeatmapScale, type HeatmapScaleMode } from './heatmap.ts';

/** Average resting order-book volume per price bin, as recorded by Core. */
export type LiquidityLevel = readonly [price: number, volume: number];
export type LiquidityGrid = {
  symbol: string;
  /** false: the broker returned an empty DOM; null: nothing recorded yet. */
  available: boolean | null;
  recording: boolean;
  retentionDays: number;
  bucketSeconds: number;
  step: number;
  /** Bar time the Core columns were aligned to. */
  anchor: number;
  columns: Map<number, LiquidityLevel[]>;
};

/** Validates the Core payload. Invalid cells are dropped, never repaired. */
export function parseLiquidityGrid(raw: unknown, anchor = 0): LiquidityGrid {
  const value = raw as Record<string, unknown> | null;
  if (
    !value ||
    !Array.isArray(value.columns) ||
    !Number.isFinite(value.step) ||
    (value.step as number) <= 0 ||
    !Number.isFinite(value.bucketSeconds)
  ) {
    throw new Error('Invalid liquidity data');
  }
  const columns = new Map<number, LiquidityLevel[]>();
  for (const column of value.columns as { time?: unknown; levels?: unknown }[]) {
    if (!Number.isFinite(column?.time) || !Array.isArray(column.levels)) {
      continue;
    }
    const levels = (column.levels as unknown[]).filter(
      (level): level is LiquidityLevel =>
        Array.isArray(level) &&
        Number.isFinite(level[0]) &&
        Number.isFinite(level[1]) &&
        level[0] > 0 &&
        level[1] > 0,
    );
    if (levels.length) {
      columns.set(column.time as number, levels);
    }
  }

  return {
    symbol: String(value.symbol ?? ''),
    available: typeof value.available === 'boolean' ? value.available : null,
    recording: value.recording !== false,
    retentionDays: Number.isFinite(value.retentionDays)
      ? (value.retentionDays as number)
      : 7,
    bucketSeconds: value.bucketSeconds as number,
    step: value.step as number,
    anchor,
    columns,
  };
}

/** Requested bin size: a power-of-two multiple of the tick near span / 200, so
 * price zoom changes the request only at octave boundaries. */
export function liquidityRequestStep(tickSize: number, priceSpan: number): number {
  const tick = tickSize > 0 ? tickSize : 0.01;
  const ratio = Math.max(1, priceSpan / (tick * 200));

  return Number((tick * 2 ** Math.ceil(Math.log2(ratio) - 1e-9)).toPrecision(12));
}

/** Coarser display bins keep every cell at least `minimumPixels` tall. */
export function liquidityDisplayStep(
  sourceStep: number,
  pixelsPerPrice: number,
  minimumPixels = 3,
): number {
  const height = sourceStep * Math.max(1e-12, pixelsPerPrice);

  return Number(
    (sourceStep * Math.max(1, Math.ceil(minimumPixels / height - 1e-9))).toPrecision(12),
  );
}

/** Sums recorded bins into display bins (total resting volume in each band). */
export function liquidityBins(
  levels: readonly LiquidityLevel[],
  step: number,
): LiquidityLevel[] {
  const bins = new Map<number, number>();
  for (const [price, volume] of levels) {
    const index = Math.floor(price / step + 1e-7);
    bins.set(index, (bins.get(index) ?? 0) + volume);
  }

  return [...bins.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, volume]) => [Number((index * step).toPrecision(12)), volume] as const);
}

/** One scale for all display bins of a grid; mode as for the volume heatmap. */
export function liquidityScale(
  columns: Iterable<readonly LiquidityLevel[]>,
  mode: HeatmapScaleMode,
): (volume: number) => number {
  const values: number[] = [];
  for (const levels of columns) {
    for (const [, volume] of levels) {
      values.push(volume);
    }
  }

  return createHeatmapScale(values, mode);
}

type Ramp = readonly (readonly [number, number, number, number])[];

/** Reference palette on dark charts: deep teal → green → yellow → orange → red. */
const DARK_RAMP: Ramp = [
  [0, 8, 46, 58],
  [0.3, 30, 140, 70],
  [0.62, 236, 206, 48],
  [0.82, 240, 128, 32],
  [1, 222, 46, 38],
];
/** Same hues on light charts, with a lighter low end and a deeper yellow so thin
 * liquidity reads as a tint rather than dirt and walls stay visible on white. */
const LIGHT_RAMP: Ramp = [
  [0, 96, 170, 178],
  [0.3, 40, 160, 84],
  [0.62, 226, 178, 18],
  [0.82, 236, 116, 22],
  [1, 214, 40, 34],
];

export function liquidityRamp(t: number, dark = true): [number, number, number] {
  const ramp = dark ? DARK_RAMP : LIGHT_RAMP;
  const value = Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0;
  for (let i = 1; i < ramp.length; i++) {
    const [stop, r, g, b] = ramp[i]!;
    if (value <= stop) {
      const [previous, pr, pg, pb] = ramp[i - 1]!;
      const k = (value - previous) / (stop - previous);

      return [
        Math.round(pr + (r - pr) * k),
        Math.round(pg + (g - pg) * k),
        Math.round(pb + (b - pb) * k),
      ];
    }
  }
  const last = ramp.at(-1)!;

  return [last[1], last[2], last[3]];
}

/** Dark charts show every recorded band as a solid block (as in the reference);
 * light charts keep thin liquidity faint. Walls reach the configured opacity. */
export function liquidityColor(t: number, opacity: number, dark = true): string {
  const [r, g, b] = liquidityRamp(t, dark);
  const k = Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0;
  const floor = dark ? 0.55 : 0.2;
  const alpha = Math.max(0, Math.min(1, opacity)) * (floor + (1 - floor) * k);

  return `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(3))})`;
}
