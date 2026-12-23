import type {
  DrawingLine,
  DrawingLineStyle,
  ExtraDrawingType,
} from '../../../../../pages/trading/constants.ts';
import {
  defineToolOptions,
  isToolColor,
  LINE_STYLES,
  type ExtraToolSettings,
  type LineValue,
  type ToolLevel,
} from '../options.ts';
import { bindDrawingColor, withDrawingFallbacks } from './drawing-options.ts';

/**
 * Gann, pitchfork and cycle lane tools. Strokes that used to follow the
 * drawing's colour/width/pattern keep following them until their option is
 * stored: `withDrawingFallbacks` makes read() (geometry and dialog alike)
 * return those drawing values for unstored keys. The pitchfork median, the
 * regression base line and the cycle lines take their colour from
 * `drawing.color`, so the quick toolbar colour recolours them even after their
 * row was edited (see drawing-options.ts). Gann box/fan levels keep their own
 * TradingView colours; gann square and sine strokes use the generic line row.
 */

type Fields = Partial<DrawingLine>;

/** Stroke that renders with the drawing's own colour, width and pattern. */
const drawingStroke = (
  d: Fields,
  overrides: Partial<LineValue> = {},
): LineValue & { enabled: true } => ({
  enabled: true,
  color: isToolColor(d.color) ? d.color : GREY,
  width:
    typeof d.width === 'number' && Number.isFinite(d.width)
      ? Math.max(0.1, Math.min(10, d.width))
      : 1.5,
  style: LINE_STYLES.includes(d.lineStyle as DrawingLineStyle)
    ? (d.lineStyle as DrawingLineStyle)
    : 'solid',
  ...overrides,
});

export type GannPitchforkToolType = Extract<
  ExtraDrawingType,
  | 'gann-box'
  | 'gann-square'
  | 'gann-fan'
  | 'pitchfork'
  | 'schiff-pitchfork'
  | 'modified-schiff-pitchfork'
  | 'inside-pitchfork'
  | 'regression-trend'
  | 'cyclic-lines'
  | 'time-cycles'
  | 'sine-line'
>;

const GREY = '#787b86';
const RED = '#f23645';
const BLUE = '#2962ff';

const levels = (entries: ReadonlyArray<readonly [number, string, boolean?]>) =>
  entries.map(([value, color, enabled = true]): ToolLevel => ({ value, color, enabled }));

// ── Gann box ────────────────────────────────────────────────────────────────

const GANN_BOX_LEVELS = levels([
  [0, RED],
  [0.25, '#ff9800'],
  [0.382, '#4caf50'],
  [0.5, '#089981'],
  [0.618, '#00bcd4'],
  [0.75, BLUE],
  [1, '#9c27b0'],
]);

export const GANN_BOX_OPTIONS = defineToolOptions({
  sections: [
    {
      title: 'Price levels',
      options: [
        {
          kind: 'levels',
          key: 'priceLevels',
          label: 'Price levels',
          default: GANN_BOX_LEVELS,
          min: -10,
          max: 10,
          step: 0.001,
        },
      ],
    },
    {
      title: 'Time levels',
      options: [
        {
          kind: 'levels',
          key: 'timeLevels',
          label: 'Time levels',
          default: GANN_BOX_LEVELS,
          min: -10,
          max: 10,
          step: 0.001,
        },
      ],
    },
    {
      title: 'Display',
      options: [
        {
          kind: 'toggle',
          key: 'angles',
          label: 'Angles',
          hint: 'Lines from the first corner through every level on the opposite edges.',
          default: false,
        },
        { kind: 'toggle', key: 'reverse', label: 'Reverse', default: false },
        { kind: 'toggle', key: 'background', label: 'Background', default: true },
        {
          kind: 'toggle',
          key: 'zoneBackground',
          label: 'Fill zones with level colors',
          default: false,
          visibleWhen: (values) => values.background === true,
        },
      ],
    },
    {
      title: 'Labels',
      tab: 'text',
      options: [
        { kind: 'toggle', key: 'labelsLeft', label: 'Left labels', default: true },
        { kind: 'toggle', key: 'labelsRight', label: 'Right labels', default: false },
        { kind: 'toggle', key: 'labelsTop', label: 'Top labels', default: true },
        { kind: 'toggle', key: 'labelsBottom', label: 'Bottom labels', default: false },
      ],
    },
  ],
});

// ── Gann square ─────────────────────────────────────────────────────────────

export const GANN_SQUARE_LEVELS = levels([
  [0, GREY],
  [0.25, GREY],
  [0.5, GREY],
  [0.75, GREY],
  [1, GREY],
]);

/** Unstored levels follow the drawing colour (the generic line row). */
export const GANN_SQUARE_OPTIONS = withDrawingFallbacks(
  defineToolOptions({
    sections: [
      {
        title: 'Levels',
        options: [
          {
            kind: 'levels',
            key: 'levels',
            label: 'Levels',
            default: GANN_SQUARE_LEVELS,
            min: -10,
            max: 10,
            step: 0.001,
          },
        ],
      },
      {
        title: 'Display',
        options: [
          { kind: 'toggle', key: 'fans', label: 'Fans', default: true },
          { kind: 'toggle', key: 'arcs', label: 'Arcs', default: true },
          { kind: 'toggle', key: 'reverse', label: 'Reverse', default: false },
          { kind: 'toggle', key: 'background', label: 'Background', default: true },
        ],
      },
      {
        title: 'Labels',
        tab: 'text',
        options: [{ kind: 'toggle', key: 'labels', label: 'Labels', default: false }],
      },
    ],
  }),
  (d) => ({
    levels: GANN_SQUARE_LEVELS.map((level) => ({ ...level, color: d.color ?? GREY })),
  }),
);

// ── Gann fan ────────────────────────────────────────────────────────────────

export const GANN_FAN_OPTIONS = defineToolOptions({
  sections: [
    {
      title: 'Angles',
      options: [
        {
          kind: 'levels',
          key: 'angles',
          label: 'Angles',
          hint: 'Price units per time unit: 0.125 = 1x8, 1 = 1x1, 8 = 8x1.',
          default: levels([
            [1 / 8, RED],
            [1 / 4, '#ff9800'],
            [1 / 3, '#4caf50'],
            [1 / 2, '#089981'],
            [1, '#00bcd4'],
            [2, BLUE],
            [3, '#9c27b0'],
            [4, '#e91e63'],
            [8, GREY],
          ]),
          min: 0.01,
          max: 100,
          step: 0.001,
        },
      ],
    },
    {
      title: 'Background',
      options: [
        {
          kind: 'toggle',
          key: 'background',
          label: 'Background between fan lines',
          default: false,
        },
        {
          kind: 'number',
          key: 'backgroundOpacity',
          label: 'Background opacity (%)',
          default: 10,
          min: 0,
          max: 100,
          step: 1,
          integer: true,
          visibleWhen: (values) => values.background === true,
        },
      ],
    },
    {
      title: 'Labels',
      tab: 'text',
      options: [{ kind: 'toggle', key: 'labels', label: 'Labels', default: true }],
    },
  ],
});

// ── Pitchforks ──────────────────────────────────────────────────────────────

export type PitchforkVariant = 'andrews' | 'schiff' | 'modified' | 'inside';

export const PITCHFORK_VARIANTS: Readonly<
  Record<
    Extract<
      GannPitchforkToolType,
      'pitchfork' | 'schiff-pitchfork' | 'modified-schiff-pitchfork' | 'inside-pitchfork'
    >,
    PitchforkVariant
  >
> = {
  pitchfork: 'andrews',
  'schiff-pitchfork': 'schiff',
  'modified-schiff-pitchfork': 'modified',
  'inside-pitchfork': 'inside',
};

/** TradingView's pitchfork level list; the tines (1) are on by default. */
export const PITCHFORK_LEVELS = levels([
  [0.25, '#ff9800', false],
  [0.382, '#4caf50', false],
  [0.5, '#089981', false],
  [0.618, '#00bcd4', false],
  [0.75, BLUE, false],
  [1, RED],
  [1.5, '#9c27b0', false],
  [1.75, '#e91e63', false],
  [2, GREY, false],
]);

/**
 * Unstored median and tines (level 1) follow the drawing colour/width/pattern;
 * the median colour is the drawing colour.
 */
function pitchforkOptions(variant: PitchforkVariant) {
  const definition = defineToolOptions({
    sections: [
      {
        title: 'Pitchfork',
        options: [
          {
            kind: 'select',
            key: 'variant',
            label: 'Style',
            default: variant,
            options: [
              { value: 'andrews', label: 'Original' },
              { value: 'schiff', label: 'Schiff' },
              { value: 'modified', label: 'Modified Schiff' },
              { value: 'inside', label: 'Inside' },
            ],
          },
          {
            kind: 'toggle-line',
            key: 'median',
            label: 'Median line',
            default: { enabled: true, color: RED, width: 1.5, style: 'solid' },
            lineStyle: true,
          },
          {
            kind: 'toggle',
            key: 'extendLines',
            label: 'Extend lines',
            hint: 'Extend the median and level lines past the right edge.',
            default: true,
          },
          {
            kind: 'toggle',
            key: 'extendBackward',
            label: 'Extend lines backward',
            default: false,
          },
          { kind: 'toggle', key: 'background', label: 'Background', default: true },
        ],
      },
      {
        title: 'Levels',
        options: [
          {
            kind: 'levels',
            key: 'levels',
            label: 'Levels',
            default: PITCHFORK_LEVELS,
            min: 0,
            max: 10,
            step: 0.001,
          },
        ],
      },
    ],
  });

  return bindDrawingColor(
    withDrawingFallbacks(definition, (d) => ({
      median: drawingStroke(d),
      levels: PITCHFORK_LEVELS.map((level) =>
        level.value === 1 ? { ...level, color: d.color ?? RED } : { ...level },
      ),
    })),
    [{ key: 'median' }],
  );
}

export const PITCHFORK_OPTIONS = pitchforkOptions('andrews');
export const SCHIFF_PITCHFORK_OPTIONS = pitchforkOptions('schiff');
export const MODIFIED_SCHIFF_PITCHFORK_OPTIONS = pitchforkOptions('modified');
export const INSIDE_PITCHFORK_OPTIONS = pitchforkOptions('inside');

// ── Regression trend ────────────────────────────────────────────────────────

export const REGRESSION_SOURCES = [
  'close',
  'open',
  'high',
  'low',
  'hl2',
  'hlc3',
  'ohlc4',
] as const;

/**
 * Unstored base/upper/lower lines follow the drawing colour and width (the base
 * line dashed, the bands in the drawing pattern); the base line colour is the
 * drawing colour.
 */
export const REGRESSION_TREND_OPTIONS = bindDrawingColor(
  withDrawingFallbacks(
    defineToolOptions({
      sections: [
        {
          title: 'Inputs',
          options: [
            {
              kind: 'select',
              key: 'source',
              label: 'Source',
              default: 'close',
              options: [
                { value: 'close', label: 'close' },
                { value: 'open', label: 'open' },
                { value: 'high', label: 'high' },
                { value: 'low', label: 'low' },
                { value: 'hl2', label: '(H + L)/2' },
                { value: 'hlc3', label: '(H + L + C)/3' },
                { value: 'ohlc4', label: '(O + H + L + C)/4' },
              ],
            },
            {
              kind: 'toggle',
              key: 'useUpperDeviation',
              label: 'Use upper deviation',
              default: true,
            },
            {
              kind: 'number',
              key: 'upperDeviation',
              label: 'Upper deviation',
              default: 2,
              min: 0,
              max: 50,
              step: 0.1,
              visibleWhen: (values) => values.useUpperDeviation === true,
            },
            {
              kind: 'toggle',
              key: 'useLowerDeviation',
              label: 'Use lower deviation',
              default: true,
            },
            {
              kind: 'number',
              key: 'lowerDeviation',
              label: 'Lower deviation',
              default: 2,
              min: 0,
              max: 50,
              step: 0.1,
              visibleWhen: (values) => values.useLowerDeviation === true,
            },
          ],
        },
        {
          title: 'Lines',
          options: [
            {
              kind: 'toggle-line',
              key: 'baseLine',
              label: 'Base line',
              default: { enabled: true, color: BLUE, width: 1.5, style: 'dashed' },
              lineStyle: true,
            },
            {
              kind: 'toggle-line',
              key: 'upLine',
              label: 'Upper line',
              default: { enabled: true, color: BLUE, width: 1.5, style: 'solid' },
              lineStyle: true,
            },
            {
              kind: 'toggle-line',
              key: 'downLine',
              label: 'Lower line',
              default: { enabled: true, color: BLUE, width: 1.5, style: 'solid' },
              lineStyle: true,
            },
            { kind: 'toggle', key: 'extendLeft', label: 'Extend left', default: false },
            { kind: 'toggle', key: 'extendRight', label: 'Extend right', default: false },
            { kind: 'toggle', key: 'background', label: 'Background', default: true },
          ],
        },
        {
          title: 'Labels',
          tab: 'text',
          options: [
            {
              kind: 'toggle',
              key: 'pearsonsR',
              label: "Pearson's R",
              hint: 'Correlation of the source with time over the anchored range.',
              default: false,
            },
          ],
        },
      ],
    }),
    (d) => ({
      baseLine: drawingStroke(d, { style: 'dashed' }),
      upLine: drawingStroke(d),
      downLine: drawingStroke(d),
    }),
  ),
  [{ key: 'baseLine' }],
);

// ── Cycles ──────────────────────────────────────────────────────────────────

/** Unstored cycle strokes: drawing colour/pattern at width 1; colour is bound. */
const cycleFallback = (d: Fields) => ({
  cycleLine: {
    color: d.color ?? BLUE,
    width: 1,
    style: d.lineStyle ?? 'solid',
  } as LineValue,
});

export const CYCLIC_LINES_OPTIONS = bindDrawingColor(
  withDrawingFallbacks(
    defineToolOptions({
      sections: [
        {
          title: 'Cycles',
          options: [
            {
              kind: 'line',
              key: 'cycleLine',
              label: 'Line',
              default: { color: BLUE, width: 1, style: 'solid' },
            },
          ],
        },
      ],
    }),
    cycleFallback,
  ),
  [{ key: 'cycleLine' }],
);

export const TIME_CYCLES_OPTIONS = bindDrawingColor(
  withDrawingFallbacks(
    defineToolOptions({
      sections: [
        {
          title: 'Cycles',
          options: [
            {
              kind: 'line',
              key: 'cycleLine',
              label: 'Line',
              default: { color: BLUE, width: 1, style: 'solid' },
            },
            { kind: 'toggle', key: 'baseline', label: 'Baseline', default: true },
            { kind: 'toggle', key: 'background', label: 'Background', default: true },
          ],
        },
      ],
    }),
    cycleFallback,
  ),
  [{ key: 'cycleLine' }],
);

export const GANN_PITCHFORK_TOOL_SETTINGS: Partial<
  Record<GannPitchforkToolType, ExtraToolSettings>
> = {
  'gann-box': { options: GANN_BOX_OPTIONS },
  'gann-square': { options: GANN_SQUARE_OPTIONS },
  'gann-fan': { options: GANN_FAN_OPTIONS },
  pitchfork: { options: PITCHFORK_OPTIONS },
  'schiff-pitchfork': { options: SCHIFF_PITCHFORK_OPTIONS },
  'modified-schiff-pitchfork': { options: MODIFIED_SCHIFF_PITCHFORK_OPTIONS },
  'inside-pitchfork': { options: INSIDE_PITCHFORK_OPTIONS },
  // Base/up/down rows replace the generic line row (the base colour is the
  // drawing colour, so the quick toolbar recolours it); the fill row stays.
  'regression-trend': { options: REGRESSION_TREND_OPTIONS, line: false },
  // Width used to be fixed at 1, so the option row owns width/pattern; its colour
  // is the drawing colour.
  'cyclic-lines': { options: CYCLIC_LINES_OPTIONS, line: false },
  'time-cycles': { options: TIME_CYCLES_OPTIONS, line: false },
  // Sine line strokes follow the generic colour/width/pattern row unchanged.
  'sine-line': {},
};
