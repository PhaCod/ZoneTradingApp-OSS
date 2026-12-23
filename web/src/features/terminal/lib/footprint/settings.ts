import type { IndicatorInput } from '../../../indicators/registry/types.ts';
import type { HeatmapScaleMode } from './heatmap.ts';
import type { FootprintMode } from './layout.ts';

export type FootprintSettings = {
  mode: FootprintMode;
  /** Neighbouring candles on each side of the hovered one in window view. */
  windowNeighbors: number;
  /** Window view panel size in percent of the default cell metrics. */
  windowScale: number;
  /** Window view price zoom in percent: higher = finer rows around the cursor. */
  windowZoom: number;
  liquidity: boolean;
  liquidityOpacity: number;
  liquidityScale: HeatmapScaleMode;
  /** Optional traded-volume heatmap (footprint volume, not order-book depth). */
  heatmap: boolean;
  heatmapOpacity: number;
  heatmapScale: HeatmapScaleMode;
  deltaBar: boolean;
  highlights: boolean;
  imbalanceRatio: number;
  stackedImbalance: number;
  header: boolean;
};
/** Auto zoom ladder (bid × ask → delta → window view) with the recorded
 * liquidity heatmap behind it. The traded-volume heatmap is opt-in. */
export const DEFAULT_FOOTPRINT_SETTINGS: FootprintSettings = {
  mode: 'auto',
  windowNeighbors: 3,
  windowScale: 70,
  windowZoom: 25,
  liquidity: true,
  liquidityOpacity: 60,
  liquidityScale: 'log',
  heatmap: false,
  heatmapOpacity: 70,
  heatmapScale: 'log',
  deltaBar: true,
  highlights: true,
  imbalanceRatio: 300,
  stackedImbalance: 0,
  header: false,
};
const MODES: readonly FootprintMode[] = ['auto', 'bid-ask', 'delta'];

function clamp(value: unknown, fallback: number, min: number, max: number) {
  const number = typeof value === 'number' ? value : Number(value);

  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
}

const flag = (value: unknown, fallback: boolean) =>
  typeof value === 'boolean' ? value : fallback;

/** Raw saved options. The withdrawn 'delta-volume' mode migrates to the Auto
 * ladder; every other saved key is kept as written. */
export function readFootprintSettings(
  value: string | undefined,
): Record<string, unknown> {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(value || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      raw = { ...(parsed as Record<string, unknown>) };
    }
  } catch {
    raw = {};
  }
  if (raw.mode === 'delta-volume') {
    raw.mode = 'auto';
  }

  return raw;
}

export function parseFootprintSettings(value: string | undefined): FootprintSettings {
  const raw = readFootprintSettings(value);
  const d = DEFAULT_FOOTPRINT_SETTINGS;

  return {
    mode: MODES.includes(raw.mode as FootprintMode)
      ? (raw.mode as FootprintMode)
      : d.mode,
    windowNeighbors: Math.round(clamp(raw.windowNeighbors, d.windowNeighbors, 1, 8)),
    windowScale: Math.round(clamp(raw.windowScale, d.windowScale, 70, 160)),
    windowZoom: Math.round(clamp(raw.windowZoom, d.windowZoom, 25, 400)),
    liquidity: flag(raw.liquidity, d.liquidity),
    liquidityOpacity: clamp(raw.liquidityOpacity, d.liquidityOpacity, 5, 100),
    liquidityScale: raw.liquidityScale === 'percentile' ? 'percentile' : 'log',
    heatmap: flag(raw.heatmap, d.heatmap),
    heatmapOpacity: clamp(raw.heatmapOpacity, d.heatmapOpacity, 5, 100),
    heatmapScale: raw.heatmapScale === 'percentile' ? 'percentile' : 'log',
    deltaBar: flag(raw.deltaBar, d.deltaBar),
    highlights: flag(raw.highlights, d.highlights),
    imbalanceRatio: clamp(raw.imbalanceRatio, d.imbalanceRatio, 110, 1000),
    stackedImbalance: Math.round(clamp(raw.stackedImbalance, 0, 0, 10)),
    header: flag(raw.header, d.header),
  };
}

const scaleOptions = [
  { value: 'log', label: 'log', labelKey: 'studyFootprintScaleLog' },
  { value: 'percentile', label: 'percentile', labelKey: 'studyFootprintScalePercentile' },
] as const satisfies NonNullable<IndicatorInput['options']>;

export const footprintChartInputs: IndicatorInput[] = [
  {
    key: 'mode',
    label: 'mode',
    labelKey: 'studyFootprintMode',
    kind: 'select',
    defaultValue: 'auto',
    group: 'studyVisuals',
    options: [
      { value: 'auto', label: 'auto', labelKey: 'studyFootprintModeAuto' },
      { value: 'bid-ask', label: 'bid-ask', labelKey: 'studyFootprintModeBidAsk' },
      { value: 'delta', label: 'delta', labelKey: 'studyFootprintModeDelta' },
    ],
  },
  {
    key: 'windowNeighbors',
    label: 'windowNeighbors',
    labelKey: 'studyFootprintWindowNeighbors',
    kind: 'number',
    defaultValue: 3,
    min: 1,
    max: 8,
    step: 1,
    group: 'studyVisuals',
  },
  {
    key: 'windowScale',
    label: 'windowScale',
    labelKey: 'studyFootprintWindowScale',
    kind: 'number',
    defaultValue: 70,
    min: 70,
    max: 160,
    step: 10,
    group: 'studyVisuals',
  },
  {
    key: 'windowZoom',
    label: 'windowZoom',
    labelKey: 'studyFootprintWindowZoom',
    kind: 'number',
    defaultValue: 25,
    min: 25,
    max: 400,
    step: 25,
    group: 'studyVisuals',
  },
  {
    key: 'liquidity',
    label: 'liquidity',
    labelKey: 'studyFootprintLiquidity',
    kind: 'boolean',
    defaultValue: true,
    group: 'studyVisuals',
  },
  {
    key: 'liquidityOpacity',
    label: 'liquidityOpacity',
    labelKey: 'studyFootprintLiquidityOpacity',
    kind: 'number',
    defaultValue: 60,
    min: 5,
    max: 100,
    step: 5,
    group: 'studyVisuals',
  },
  {
    key: 'liquidityScale',
    label: 'liquidityScale',
    labelKey: 'studyFootprintLiquidityScale',
    kind: 'select',
    defaultValue: 'log',
    group: 'studyVisuals',
    options: scaleOptions,
  },
  {
    key: 'heatmap',
    label: 'heatmap',
    labelKey: 'studyFootprintHeatmap',
    kind: 'boolean',
    defaultValue: false,
    group: 'studyVisuals',
  },
  {
    key: 'heatmapOpacity',
    label: 'heatmapOpacity',
    labelKey: 'studyFootprintHeatmapOpacity',
    kind: 'number',
    defaultValue: 70,
    min: 5,
    max: 100,
    step: 5,
    group: 'studyVisuals',
  },
  {
    key: 'heatmapScale',
    label: 'heatmapScale',
    labelKey: 'studyFootprintHeatmapScale',
    kind: 'select',
    defaultValue: 'log',
    group: 'studyVisuals',
    options: scaleOptions,
  },
  {
    key: 'deltaBar',
    label: 'deltaBar',
    labelKey: 'studyFootprintDeltaBar',
    kind: 'boolean',
    defaultValue: true,
    group: 'studyVisuals',
  },
  {
    key: 'highlights',
    label: 'highlights',
    labelKey: 'studyFootprintHighlights',
    kind: 'boolean',
    defaultValue: true,
    group: 'studyVisuals',
  },
  {
    key: 'header',
    label: 'header',
    labelKey: 'studyFootprintHeader',
    kind: 'boolean',
    defaultValue: false,
    group: 'studyVisuals',
  },
  {
    key: 'imbalanceRatio',
    label: 'imbalanceRatio',
    labelKey: 'studyFootprintImbalance',
    kind: 'number',
    defaultValue: 300,
    min: 110,
    max: 1000,
    step: 10,
    group: 'studyDetection',
  },
  {
    key: 'stackedImbalance',
    label: 'stackedImbalance',
    labelKey: 'studyFootprintStacked',
    kind: 'number',
    defaultValue: 0,
    min: 0,
    max: 10,
    step: 1,
    group: 'studyDetection',
  },
];
