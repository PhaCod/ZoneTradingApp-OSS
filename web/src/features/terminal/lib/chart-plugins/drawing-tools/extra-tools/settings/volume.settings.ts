import type {
  DrawingLine,
  ExtraDrawingType,
} from '../../../../../pages/trading/constants.ts';
import { TIMEFRAMES } from '../../../../../../../shared/types/market.ts';
import {
  defineToolOptions,
  type ExtraToolSettings,
  type ToolOptionsDefinition,
} from '../options.ts';

/** Volume lane: anchored-vwap, fixed-range-volume-profile, anchored-volume-profile. */
export type VolumeToolType = Extract<
  ExtraDrawingType,
  'anchored-vwap' | 'fixed-range-volume-profile' | 'anchored-volume-profile'
>;

const UNIT_SECONDS = { s: 1, m: 60, h: 3_600, d: 86_400, w: 604_800 } as const;
const UNIT_NAMES = {
  s: 'second',
  m: 'minute',
  h: 'hour',
  d: 'day',
  w: 'week',
} as const;

/** Seconds of a shared timeframe label such as '15m' or '4h'. */
export function timeframeSeconds(timeframe: string): number | null {
  const match = /^(\d+)([smhdw])$/.exec(timeframe);
  if (!match) {
    return null;
  }

  return Number(match[1]) * UNIT_SECONDS[match[2] as keyof typeof UNIT_SECONDS];
}

/** English label for a timeframe ('1 minute', '15 minutes'). */
export function timeframeLabel(timeframe: string): string {
  const match = /^(\d+)([smhdw])$/.exec(timeframe);
  if (!match) {
    return timeframe;
  }
  const count = Number(match[1]);
  const unit = UNIT_NAMES[match[2] as keyof typeof UNIT_NAMES];

  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

export type ProfileResolution = 'auto' | 'chart' | (typeof TIMEFRAMES)[number];

const RESOLUTION_OPTIONS: readonly { value: ProfileResolution; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'chart', label: 'Chart timeframe' },
  ...TIMEFRAMES.map((timeframe) => ({
    value: timeframe,
    label: timeframeLabel(timeframe),
  })),
];

const BLUE = '#2962ff';
const YELLOW = '#f0b90b';
const RED = '#f23645';

/**
 * TradingView-style volume profile inputs/style shared by the fixed-range and
 * anchored profiles. Defaults reproduce the original rendering: 24 rows, up/down
 * histogram 30% of the box on the left, 70% value area, red POC with label.
 */
const PROFILE_SCHEMA = defineToolOptions({
  sections: [
    {
      title: 'Inputs',
      options: [
        {
          kind: 'select',
          key: 'rowsLayout',
          label: 'Rows layout',
          default: 'number-of-rows',
          options: [
            { value: 'number-of-rows', label: 'Number of rows' },
            { value: 'ticks-per-row', label: 'Ticks per row' },
          ],
        },
        {
          kind: 'number',
          key: 'rowSize',
          label: 'Row size',
          hint: 'Rows in the range, or price ticks per row.',
          default: 24,
          min: 1,
          max: 1000,
          step: 1,
          integer: true,
        },
        {
          kind: 'select',
          key: 'volume',
          label: 'Volume',
          default: 'up-down',
          options: [
            { value: 'up-down', label: 'Up/Down' },
            { value: 'total', label: 'Total' },
            { value: 'delta', label: 'Delta' },
          ],
        },
        {
          kind: 'number',
          key: 'valueAreaVolume',
          label: 'Value area volume',
          hint: 'Percent of the total volume inside the value area.',
          default: 70,
          min: 1,
          max: 100,
          step: 1,
          integer: true,
        },
        {
          kind: 'select',
          key: 'resolution',
          label: 'Resolution',
          hint: 'Lower-timeframe candles the profile is built from. Timeframes that are not below the chart timeframe or do not divide it evenly use chart candles.',
          default: 'chart',
          options: RESOLUTION_OPTIONS,
        },
        {
          kind: 'toggle',
          key: 'extendPocRight',
          label: 'Extend POC right',
          default: false,
        },
        {
          kind: 'toggle',
          key: 'extendValueAreaRight',
          label: 'Extend VAH/VAL right',
          default: false,
        },
      ],
    },
    {
      title: 'Volume profile',
      options: [
        {
          kind: 'toggle',
          key: 'showHistogram',
          label: 'Show histogram',
          default: true,
        },
        {
          kind: 'color',
          key: 'upColor',
          label: 'Up volume',
          default: { color: BLUE, opacity: 0.18 },
        },
        {
          kind: 'color',
          key: 'downColor',
          label: 'Down volume',
          default: { color: YELLOW, opacity: 0.18 },
        },
        {
          kind: 'color',
          key: 'valueAreaUpColor',
          label: 'Value area up',
          default: { color: BLUE, opacity: 0.4 },
        },
        {
          kind: 'color',
          key: 'valueAreaDownColor',
          label: 'Value area down',
          default: { color: YELLOW, opacity: 0.4 },
        },
        {
          kind: 'select',
          key: 'placement',
          label: 'Placement',
          default: 'left',
          options: [
            { value: 'left', label: 'Left' },
            { value: 'right', label: 'Right' },
          ],
        },
        {
          kind: 'number',
          key: 'widthPercent',
          label: 'Width (% of the box)',
          default: 30,
          min: 1,
          max: 100,
          step: 1,
          integer: true,
        },
        {
          kind: 'toggle',
          key: 'showValues',
          label: 'Show volume values',
          default: false,
        },
      ],
    },
    {
      title: 'Lines',
      options: [
        {
          kind: 'toggle-line',
          key: 'poc',
          label: 'POC',
          lineStyle: true,
          default: { enabled: true, color: RED, width: 1.5, style: 'solid' },
        },
        {
          kind: 'toggle',
          key: 'pocLabel',
          label: 'POC price label',
          default: true,
        },
        {
          kind: 'toggle-line',
          key: 'developingPoc',
          label: 'Developing POC',
          lineStyle: true,
          default: { enabled: false, color: RED, width: 1, style: 'solid' },
        },
        {
          kind: 'toggle',
          key: 'showValueArea',
          label: 'Value area',
          hint: 'Highlight the value area rows with the value area colours.',
          default: true,
        },
        {
          kind: 'toggle-line',
          key: 'vah',
          label: 'VAH',
          lineStyle: true,
          default: { enabled: false, color: BLUE, width: 1, style: 'solid' },
        },
        {
          kind: 'toggle-line',
          key: 'val',
          label: 'VAL',
          lineStyle: true,
          default: { enabled: false, color: BLUE, width: 1, style: 'solid' },
        },
        {
          kind: 'toggle-line',
          key: 'developingValueArea',
          label: 'Developing VA',
          lineStyle: true,
          default: { enabled: false, color: BLUE, width: 1, style: 'dashed' },
        },
      ],
    },
  ],
});

export type VolumeProfileOptions = ReturnType<typeof PROFILE_SCHEMA.defaults>;

/**
 * Per-key fallbacks for drawings stored before these options existed: their
 * histogram used the generic fill colour/opacity (down rows yellow unless a
 * distinct fill colour was set) and the POC inherited the line pattern. The
 * geometry and the dialog both read through this, so the dialog shows what is
 * drawn. New drawings (blue, 40 % fill) resolve to exactly the defaults.
 */
export function legacyProfileOptions(
  d: Partial<DrawingLine>,
): Partial<VolumeProfileOptions> {
  const base = d.fillColor ?? d.color ?? BLUE;
  const down = d.fillColor && d.fillColor !== d.color ? d.fillColor : YELLOW;
  const opacity = Math.max(0, Math.min(1, d.fillOpacity ?? 0.4));
  const poc = PROFILE_SCHEMA.defaults().poc;
  const outside = Math.round(opacity * 0.45 * 1000) / 1000;

  return {
    upColor: { color: base, opacity: outside },
    downColor: { color: down, opacity: outside },
    valueAreaUpColor: { color: base, opacity },
    valueAreaDownColor: { color: down, opacity },
    poc: { ...poc, style: d.lineStyle ?? poc.style },
  };
}

function withStoredFallbacks<V extends Record<string, unknown>>(
  definition: ToolOptionsDefinition<V>,
  fallback: (d: Partial<DrawingLine>) => Partial<V>,
): ToolOptionsDefinition<V> {
  return {
    ...definition,
    read(drawing) {
      const values = definition.read(drawing);
      const stored =
        drawing.toolOptions && typeof drawing.toolOptions === 'object'
          ? drawing.toolOptions
          : {};
      const legacy = fallback(drawing as Partial<DrawingLine>);
      for (const key of Object.keys(legacy) as Array<keyof V & string>) {
        if (!Object.hasOwn(stored, key)) {
          values[key] = structuredClone(legacy[key]) as V[typeof key];
        }
      }

      return values;
    },
  };
}

export const VOLUME_PROFILE_OPTIONS = withStoredFallbacks(
  PROFILE_SCHEMA,
  legacyProfileOptions,
);

/** Kept for the original worked example; both profiles share one schema. */
export const FIXED_RANGE_VOLUME_PROFILE_OPTIONS = VOLUME_PROFILE_OPTIONS;
export const ANCHORED_VOLUME_PROFILE_OPTIONS = VOLUME_PROFILE_OPTIONS;

const ORANGE = '#ff9800';
const GREEN = '#4caf50';
const TEAL = '#00897b';

const band = (index: 1 | 2 | 3, color: string) =>
  [
    {
      kind: 'toggle-line',
      key: `band${index}`,
      label: `Band #${index}`,
      lineStyle: true,
      default: { enabled: false, color, width: 1, style: 'solid' },
    },
    {
      kind: 'number',
      key: `band${index}Multiplier`,
      label: `Band #${index} multiplier`,
      default: index,
      min: 0.1,
      max: 10,
      step: 0.1,
    },
  ] as const;

/**
 * Anchored VWAP: source, three standard-deviation bands with fills and the
 * price label. The VWAP line itself uses the generic line colour/width/style.
 */
export const ANCHORED_VWAP_OPTIONS = defineToolOptions({
  sections: [
    {
      title: 'Inputs',
      options: [
        {
          kind: 'select',
          key: 'source',
          label: 'Source',
          default: 'hlc3',
          options: [
            { value: 'hlc3', label: 'HLC3' },
            { value: 'close', label: 'close' },
            { value: 'open', label: 'open' },
            { value: 'high', label: 'high' },
            { value: 'low', label: 'low' },
            { value: 'hl2', label: 'HL2' },
            { value: 'ohlc4', label: 'OHLC4' },
          ],
        },
      ],
    },
    {
      title: 'Bands',
      options: [
        ...band(1, GREEN),
        ...band(2, ORANGE),
        ...band(3, TEAL),
        {
          kind: 'toggle',
          key: 'fillBands',
          label: 'Fill between bands',
          default: true,
        },
        {
          kind: 'number',
          key: 'bandFillOpacity',
          label: 'Band fill opacity (%)',
          default: 10,
          min: 0,
          max: 100,
          step: 1,
          integer: true,
        },
      ],
    },
    {
      title: 'Labels',
      options: [
        {
          kind: 'toggle',
          key: 'priceLabel',
          label: 'Price label',
          default: true,
        },
      ],
    },
  ],
});

export type AnchoredVwapOptions = ReturnType<typeof ANCHORED_VWAP_OPTIONS.defaults>;

export const VOLUME_TOOL_SETTINGS: Partial<Record<VolumeToolType, ExtraToolSettings>> = {
  'anchored-vwap': { options: ANCHORED_VWAP_OPTIONS },
  // Row colours and the POC have their own controls; the generic line/fill
  // rows would only feed unstored fallbacks, so they are hidden.
  'fixed-range-volume-profile': {
    options: VOLUME_PROFILE_OPTIONS,
    line: false,
    fill: false,
  },
  'anchored-volume-profile': {
    options: VOLUME_PROFILE_OPTIONS,
    line: false,
    fill: false,
  },
};
