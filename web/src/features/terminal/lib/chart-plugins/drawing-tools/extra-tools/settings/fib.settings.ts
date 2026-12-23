import type {
  DrawingLine,
  ExtraDrawingType,
} from '../../../../../pages/trading/constants.ts';
import {
  defineToolOptions,
  type ExtraToolSettings,
  type LevelsOption,
  type ToggleOption,
  type ToolLevel,
  type ToolOptionsDefinition,
} from '../options.ts';
import { bindDrawingColor } from './drawing-options.ts';

/**
 * Fibonacci lane tools (geometry in ../fib.ts).
 *
 * Schema defaults are TradingView's defaults, so new drawings, "Reset levels"
 * and "Reset settings" use the TradingView level sets. Drawings stored before
 * these options existed carry no fib option keys; they keep their original
 * rendering through `legacy` values, which the dialog also shows and which are
 * written out together with the first edited option (see withLegacyDefaults).
 */
export type FibToolType = Extract<
  ExtraDrawingType,
  | 'fib-channel'
  | 'fib-time-zone'
  | 'fib-speed-fan'
  | 'fib-circles'
  | 'fib-arcs'
  | 'fib-spiral'
  | 'fib-wedge'
>;

type Holder = Pick<DrawingLine, 'toolOptions'>;

const GREY = '#787b86';

/** TradingView's Fibonacci palette keyed by ratio. */
const TV_COLORS: Readonly<Record<string, string>> = {
  0: GREY,
  0.236: '#f23645',
  0.25: '#f23645',
  0.382: '#ff9800',
  0.5: '#4caf50',
  0.618: '#089981',
  0.75: '#00bcd4',
  0.786: '#00bcd4',
  1: GREY,
  1.272: '#ff9800',
  1.414: '#f23645',
  1.618: '#2962ff',
  2: '#089981',
  2.272: '#ff9800',
  2.414: '#4caf50',
  2.618: '#f23645',
  3: '#9c27b0',
  3.272: '#00bcd4',
  3.414: '#2962ff',
  3.618: '#9c27b0',
  4: '#e91e63',
  4.236: '#e91e63',
  4.272: '#ff9800',
  4.414: '#f23645',
  4.618: '#9c27b0',
  4.764: '#089981',
};

const tvLevels = (values: readonly number[], disabled: readonly number[] = []) =>
  [...values, ...disabled]
    .sort((x, y) => x - y)
    .map((value): ToolLevel => ({
      value,
      color: TV_COLORS[String(value)] ?? GREY,
      enabled: !disabled.includes(value),
    }));

/** Pre-options palette: FIB_COLORS from ../common.ts, offset per tool. */
const LEGACY_PALETTE = [
  GREY,
  '#f23645',
  '#ff9800',
  '#4caf50',
  '#089981',
  '#00bcd4',
  '#2962ff',
  '#9c27b0',
  '#e91e63',
  GREY,
  '#f23645',
];

const legacyLevels = (values: readonly number[], offset = 0) =>
  values.map((value, i): ToolLevel => ({
    value,
    color: LEGACY_PALETTE[(i + offset) % LEGACY_PALETTE.length]!,
    enabled: true,
  }));

// ── Shared option builders ──────────────────────────────────────────────────

function levelsOption<const K extends string>(
  key: K,
  label: string,
  levels: readonly ToolLevel[],
): LevelsOption<K> & { kind: 'levels' } {
  return {
    kind: 'levels',
    key,
    label,
    default: levels,
    maxItems: 32,
    min: -100,
    max: 1000,
    step: 0.001,
  };
}

function toggle<const K extends string>(
  key: K,
  label: string,
  value: boolean,
  visibleWhen?: (values: Readonly<Record<string, unknown>>) => boolean,
): ToggleOption<K> & { kind: 'toggle' } {
  return { kind: 'toggle', key, label, default: value, visibleWhen };
}

const LEVELS_LINE = {
  kind: 'line',
  key: 'levelsLine',
  label: 'Levels line',
  color: false,
  default: { color: GREY, width: 1, style: 'solid' },
} as const;

const trendLine = (style: 'solid' | 'dashed') =>
  ({
    kind: 'toggle-line',
    key: 'trendLine',
    label: 'Trend line',
    lineStyle: true,
    default: { enabled: true, color: GREY, width: 1, style },
  }) as const;

const hasBackground = (values: Readonly<Record<string, unknown>>) =>
  values.background === true;

const BACKGROUND_COLORS = {
  kind: 'select',
  key: 'backgroundColors',
  label: 'Background colors',
  hint: 'Single color uses the drawing background color.',
  default: 'levels',
  options: [
    { value: 'levels', label: 'Level colors' },
    { value: 'single', label: 'Single color' },
  ],
  visibleWhen: hasBackground,
} as const;

const LEVEL_FORMAT = {
  kind: 'select',
  key: 'levelFormat',
  label: 'Levels format',
  default: 'values',
  options: [
    { value: 'values', label: 'Values' },
    { value: 'percents', label: 'Percents' },
  ],
} as const;

const HORIZONTAL = [
  { value: 'left', label: 'Left' },
  { value: 'right', label: 'Right' },
] as const;

const VERTICAL = [
  { value: 'top', label: 'Top' },
  { value: 'middle', label: 'Middle' },
  { value: 'bottom', label: 'Bottom' },
] as const;

const labelsShown = (values: Readonly<Record<string, unknown>>) =>
  values.showLabels === true || values.showPrices === true;

/**
 * Keeps pre-options drawings exactly as they rendered. A drawing whose
 * toolOptions hold none of this schema's keys reads `legacy(drawing)` over the
 * defaults; the first patch stores those values with the change so nothing else
 * moves. Reset writes the TradingView defaults explicitly.
 */
export function withLegacyDefaults<V extends Record<string, unknown>>(
  definition: ToolOptionsDefinition<V>,
  legacy: (drawing: Partial<DrawingLine>) => Partial<V>,
): ToolOptionsDefinition<V> & { isLegacy(drawing: Holder): boolean } {
  const keys = definition.options.map((option) => option.key);
  const isLegacy = (drawing: Holder) => {
    const stored = drawing.toolOptions;

    return (
      !stored ||
      typeof stored !== 'object' ||
      !keys.some((key) => Object.hasOwn(stored, key))
    );
  };
  const legacyValues = (drawing: Holder) =>
    structuredClone(legacy(drawing as Partial<DrawingLine>));

  return {
    schema: definition.schema,
    options: definition.options,
    isLegacy,
    defaults: () => definition.defaults(),
    read(drawing) {
      return isLegacy(drawing)
        ? { ...definition.defaults(), ...legacyValues(drawing) }
        : definition.read(drawing);
    },
    patch(drawing, values) {
      return definition.patch(
        drawing,
        isLegacy(drawing) ? { ...legacyValues(drawing), ...values } : values,
      );
    },
    reset(drawing) {
      const kept = definition.reset(drawing).toolOptions ?? {};

      return { toolOptions: { ...kept, ...definition.defaults() } };
    },
  };
}

/** Level strokes used to inherit the generic line pattern at width 1. */
const legacyLevelsLine = (d: Partial<DrawingLine>) => ({
  color: GREY,
  width: 1,
  style: d.lineStyle ?? ('solid' as const),
});

const legacyTrend = (d: Partial<DrawingLine>, style: 'solid' | 'dashed') => ({
  enabled: true,
  color: d.color ?? GREY,
  width: 1,
  style,
});

// ── Fib channel ─────────────────────────────────────────────────────────────

export const FIB_CHANNEL_TV_LEVELS = tvLevels(
  [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236],
  [1.272, 1.414, 2, 2.272, 2.414, 3, 3.272, 3.414, 4, 4.272, 4.414, 4.618, 4.764],
);
export const FIB_CHANNEL_LEGACY_LEVELS = legacyLevels([
  0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618,
]);

export const FIB_CHANNEL_OPTIONS = withLegacyDefaults(
  defineToolOptions({
    sections: [
      {
        title: 'Levels',
        options: [levelsOption('levels', 'Levels', FIB_CHANNEL_TV_LEVELS), LEVELS_LINE],
      },
      {
        title: 'Channel',
        options: [
          toggle('extendLeft', 'Extend left', false),
          toggle('extendRight', 'Extend right', false),
          toggle('reverse', 'Reverse', false),
          toggle('background', 'Background', true),
          BACKGROUND_COLORS,
        ],
      },
      {
        title: 'Labels',
        options: [
          toggle('showLabels', 'Levels', true),
          toggle('showPrices', 'Prices', true),
          LEVEL_FORMAT,
          {
            kind: 'select',
            key: 'labelsHorizontal',
            label: 'Labels horizontal position',
            default: 'left',
            options: HORIZONTAL,
            visibleWhen: labelsShown,
          },
          {
            kind: 'select',
            key: 'labelsVertical',
            label: 'Labels vertical position',
            default: 'middle',
            options: VERTICAL,
            visibleWhen: labelsShown,
          },
        ],
      },
    ],
  }),
  (d) => ({
    levels: FIB_CHANNEL_LEGACY_LEVELS,
    levelsLine: legacyLevelsLine(d),
    // Pre-options channels extended past the second point; extend left/right
    // are screen directions, so a right-to-left channel extends left.
    ...(d.time != null && d.time2 != null && d.time2 < d.time
      ? { extendLeft: true }
      : { extendRight: true }),
    showPrices: false,
    backgroundColors: 'single' as const,
  }),
);

// ── Fib time zone ───────────────────────────────────────────────────────────

/** TradingView's Fibonacci sequence; the pre-options set already matched it. */
export const FIB_TIME_ZONE_TV_LEVELS = legacyLevels([
  0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144,
]);

export const FIB_TIME_ZONE_OPTIONS = bindDrawingColor(
  withLegacyDefaults(
    defineToolOptions({
      sections: [
        {
          title: 'Levels',
          options: [
            levelsOption('levels', 'Levels', FIB_TIME_ZONE_TV_LEVELS),
            LEVELS_LINE,
            trendLine('dashed'),
            toggle('background', 'Background', false),
            BACKGROUND_COLORS,
          ],
        },
        {
          title: 'Labels',
          options: [
            toggle('showLabels', 'Levels', true),
            {
              kind: 'select',
              key: 'labelsHorizontal',
              label: 'Labels horizontal position',
              default: 'right',
              options: HORIZONTAL,
              visibleWhen: labelsShown,
            },
            {
              kind: 'select',
              key: 'labelsVertical',
              label: 'Labels vertical position',
              default: 'top',
              options: VERTICAL,
              visibleWhen: labelsShown,
            },
          ],
        },
      ],
    }),
    (d) => ({ levelsLine: legacyLevelsLine(d), trendLine: legacyTrend(d, 'dashed') }),
  ),
  [{ key: 'trendLine' }],
);

// ── Fib speed resistance fan ────────────────────────────────────────────────

export const FIB_SPEED_FAN_TV_LEVELS = tvLevels([0, 0.25, 0.382, 0.5, 0.618, 0.75, 1]);
export const FIB_SPEED_FAN_LEGACY_LEVELS = legacyLevels(
  [0.25, 0.382, 0.5, 0.618, 0.75, 1],
  1,
);

export const FIB_SPEED_FAN_OPTIONS = bindDrawingColor(
  withLegacyDefaults(
    defineToolOptions({
      sections: [
        {
          title: 'Price levels',
          options: [levelsOption('priceLevels', 'Price levels', FIB_SPEED_FAN_TV_LEVELS)],
        },
        {
          title: 'Time levels',
          options: [levelsOption('timeLevels', 'Time levels', FIB_SPEED_FAN_TV_LEVELS)],
        },
        {
          title: 'Fan',
          options: [
            LEVELS_LINE,
            {
              kind: 'toggle-line',
              key: 'grid',
              label: 'Grid',
              lineStyle: true,
              default: { enabled: true, color: GREY, width: 1, style: 'solid' },
            },
            toggle('reverse', 'Reverse', false),
            toggle('background', 'Background', true),
            BACKGROUND_COLORS,
          ],
        },
        {
          title: 'Labels',
          options: [
            toggle('leftLabels', 'Left labels', true),
            toggle('rightLabels', 'Right labels', true),
            toggle('topLabels', 'Top labels', true),
            toggle('bottomLabels', 'Bottom labels', true),
            LEVEL_FORMAT,
          ],
        },
      ],
    }),
    (d) => ({
      priceLevels: FIB_SPEED_FAN_LEGACY_LEVELS,
      timeLevels: FIB_SPEED_FAN_LEGACY_LEVELS,
      levelsLine: legacyLevelsLine(d),
      grid: {
        enabled: false,
        color: d.color ?? GREY,
        width: 1,
        style: 'dotted' as const,
      },
      leftLabels: false,
      topLabels: false,
      bottomLabels: false,
      backgroundColors: 'single' as const,
    }),
  ),
  [{ key: 'grid' }],
);

// ── Fib circles / arcs ──────────────────────────────────────────────────────

export const FIB_CIRCLES_TV_LEVELS = tvLevels([
  0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236,
]);
export const FIB_ARCS_TV_LEVELS = FIB_CIRCLES_TV_LEVELS;
export const FIB_CIRCLES_LEGACY_LEVELS = legacyLevels(
  [0.236, 0.382, 0.5, 0.618, 1, 1.618, 2.618],
  1,
);
export const FIB_ARCS_LEGACY_LEVELS = legacyLevels([0.382, 0.5, 0.618, 1, 1.618], 1);

const VALUE_LABELS = {
  title: 'Labels',
  options: [toggle('showLabels', 'Levels', true), LEVEL_FORMAT],
} as const;

export const FIB_CIRCLES_OPTIONS = bindDrawingColor(
  withLegacyDefaults(
    defineToolOptions({
      sections: [
        {
          title: 'Levels',
          options: [
            levelsOption('levels', 'Levels', FIB_CIRCLES_TV_LEVELS),
            LEVELS_LINE,
            trendLine('dashed'),
            toggle('background', 'Background', true),
            BACKGROUND_COLORS,
          ],
        },
        VALUE_LABELS,
      ],
    }),
    (d) => ({
      levels: FIB_CIRCLES_LEGACY_LEVELS,
      levelsLine: legacyLevelsLine(d),
      trendLine: legacyTrend(d, 'dashed'),
      background: false,
    }),
  ),
  [{ key: 'trendLine' }],
);

export const FIB_ARCS_OPTIONS = bindDrawingColor(
  withLegacyDefaults(
    defineToolOptions({
      sections: [
        {
          title: 'Levels',
          options: [
            levelsOption('levels', 'Levels', FIB_ARCS_TV_LEVELS),
            LEVELS_LINE,
            trendLine('dashed'),
            toggle('fullCircles', 'Full circles', false),
            toggle('background', 'Background', true),
            BACKGROUND_COLORS,
          ],
        },
        VALUE_LABELS,
      ],
    }),
    (d) => ({
      levels: FIB_ARCS_LEGACY_LEVELS,
      levelsLine: legacyLevelsLine(d),
      trendLine: legacyTrend(d, 'dashed'),
      background: false,
    }),
  ),
  [{ key: 'trendLine' }],
);

// ── Fib spiral ──────────────────────────────────────────────────────────────

export const FIB_SPIRAL_OPTIONS = withLegacyDefaults(
  defineToolOptions({
    sections: [
      {
        title: 'Spiral',
        options: [
          toggle('counterClockwise', 'Counterclockwise', false),
          trendLine('dashed'),
        ],
      },
    ],
  }),
  (d) => ({ trendLine: legacyTrend(d, 'dashed') }),
);

// ── Fib wedge ───────────────────────────────────────────────────────────────

/** TradingView's wedge ratios; the pre-options set already matched them. */
export const FIB_WEDGE_TV_LEVELS = legacyLevels([0.236, 0.382, 0.5, 0.618, 0.786, 1], 1);

export const FIB_WEDGE_OPTIONS = bindDrawingColor(
  withLegacyDefaults(
    defineToolOptions({
      sections: [
        {
          title: 'Levels',
          options: [
            levelsOption('levels', 'Levels', FIB_WEDGE_TV_LEVELS),
            LEVELS_LINE,
            trendLine('solid'),
            toggle('background', 'Background', true),
            BACKGROUND_COLORS,
          ],
        },
        VALUE_LABELS,
      ],
    }),
    (d) => ({
      levelsLine: legacyLevelsLine(d),
      trendLine: {
        enabled: true,
        color: d.color ?? GREY,
        width: d.width ?? 1.5,
        style: d.lineStyle ?? 'solid',
      },
      backgroundColors: 'single' as const,
    }),
  ),
  [{ key: 'trendLine' }],
);

export const FIB_TOOL_OPTIONS = {
  'fib-channel': FIB_CHANNEL_OPTIONS,
  'fib-time-zone': FIB_TIME_ZONE_OPTIONS,
  'fib-speed-fan': FIB_SPEED_FAN_OPTIONS,
  'fib-circles': FIB_CIRCLES_OPTIONS,
  'fib-arcs': FIB_ARCS_OPTIONS,
  'fib-spiral': FIB_SPIRAL_OPTIONS,
  'fib-wedge': FIB_WEDGE_OPTIONS,
} as const;

/**
 * The generic line row only drives the spiral curve; every other fib stroke
 * has its own option. The trend line (time zone, circles, arcs, wedge) and the
 * speed fan grid take their colour from `drawing.color`, so the quick toolbar
 * colour still recolours the main stroke. Fib channel strokes are all level
 * coloured (TradingView has no channel trend line). Fill keeps the generic
 * background colour/opacity row.
 */
export const FIB_TOOL_SETTINGS: Partial<Record<FibToolType, ExtraToolSettings>> = {
  'fib-channel': { options: FIB_CHANNEL_OPTIONS, line: false },
  'fib-time-zone': { options: FIB_TIME_ZONE_OPTIONS, line: false },
  'fib-speed-fan': { options: FIB_SPEED_FAN_OPTIONS, line: false },
  'fib-circles': { options: FIB_CIRCLES_OPTIONS, line: false },
  'fib-arcs': { options: FIB_ARCS_OPTIONS, line: false },
  'fib-spiral': { options: FIB_SPIRAL_OPTIONS },
  'fib-wedge': { options: FIB_WEDGE_OPTIONS, line: false },
};
