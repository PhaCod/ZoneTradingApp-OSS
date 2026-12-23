import type { DrawingLine } from '../../../../../pages/trading/constants.ts';
import {
  defineToolOptions,
  type AnyToolOptions,
  type ToolOptionsDefinition,
} from '../options.ts';

/**
 * Per-tool options for the built-in drawing tools (trendline, horizontal,
 * vertical, channel, measure, path, ellipse, triangle, text, note, price-note).
 *
 * Every default reproduces the rendering these tools had before the options
 * existed, so drawings without `toolOptions` look exactly as before. Options
 * whose natural default depends on the drawing (for example a middle line in
 * the drawing colour, or a polyline being closed) use `withDrawingDefaults`:
 * until the key is stored, it follows the drawing.
 *
 * The generic settings dialog (DrawingToolsOverlay) renders these sections next
 * to its existing line/text/measure/pattern controls.
 */

type Holder = Pick<DrawingLine, 'toolOptions'>;
type Values = Readonly<Record<string, unknown>>;

const HORIZONTAL = [
  { value: 'left', label: 'Left' },
  { value: 'right', label: 'Right' },
] as const;

/** Defaults that follow the drawing until the user stores a value. */
export function withDrawingDefaults<V extends Record<string, unknown>>(
  definition: ToolOptionsDefinition<V>,
  dynamic: (drawing: Partial<DrawingLine>) => Partial<V>,
): ToolOptionsDefinition<V> {
  const stored = (drawing: Holder) =>
    drawing.toolOptions && typeof drawing.toolOptions === 'object'
      ? drawing.toolOptions
      : {};
  const merge = (drawing: Holder, values: V): V => {
    const own = stored(drawing);
    const extra = dynamic(drawing as Partial<DrawingLine>);
    const next = { ...values };
    for (const [key, value] of Object.entries(extra)) {
      if (!Object.hasOwn(own, key)) {
        (next as Record<string, unknown>)[key] = structuredClone(value);
      }
    }

    return next;
  };

  return {
    schema: definition.schema,
    options: definition.options,
    defaults: () => definition.defaults(),
    read: (drawing) => merge(drawing, definition.read(drawing)),
    patch: (drawing, values) => definition.patch(drawing, values),
    reset: (drawing) => definition.reset(drawing),
  };
}

const toggle = <const K extends string>(
  key: K,
  label: string,
  value: boolean,
  extra: { hint?: string; visibleWhen?: (values: Values) => boolean } = {},
) => ({ kind: 'toggle', key, label, default: value, ...extra }) as const;

// ── Shared stats / label sections ─────────────────────────────────────────

function statsSection(measure: boolean) {
  return {
    title: 'Stats',
    options: [
      toggle('showPriceRange', 'Price range', true),
      toggle('showPercentChange', 'Percent change', true),
      toggle('showTicks', 'Pips / ticks', false),
      toggle('showBars', 'Bars range', true),
      toggle('showDateRange', 'Date/time range', false),
      toggle('showDistance', 'Distance', false),
      toggle('showAngle', 'Angle', true),
      ...(measure
        ? [
            toggle('showVolume', 'Volume', false, {
              hint: 'Sum of the bar volumes inside the range.',
            }),
          ]
        : [
            toggle('alwaysShowStats', 'Always show stats', false, {
              hint: 'When off, stats appear only while the drawing is selected.',
            }),
          ]),
      {
        kind: 'select',
        key: 'statsPosition',
        label: 'Stats position',
        hint: 'Left follows the first point, right the second point.',
        default: 'right',
        options: HORIZONTAL,
      },
    ],
  } as const;
}

const STATS_LABEL_SECTION = {
  title: 'Stats label',
  options: [
    {
      kind: 'color',
      key: 'statsBackground',
      label: 'Label background',
      default: { color: '#141823', opacity: 0.92 },
    },
    {
      kind: 'color',
      key: 'statsTextColor',
      label: 'Label text color',
      default: { color: '#e0e3ea', opacity: 1 },
      opacity: false,
    },
  ],
} as const;

// ── Trend line / measure ────────────────────────────────────────────────────

export const TRENDLINE_OPTIONS = defineToolOptions({
  sections: [
    {
      title: 'Line',
      options: [
        toggle('middlePoint', 'Middle point', false),
        toggle('priceLabels', 'Price labels', false),
      ],
    },
    statsSection(false),
    STATS_LABEL_SECTION,
  ],
});

export const MEASURE_OPTIONS = defineToolOptions({
  sections: [statsSection(true), STATS_LABEL_SECTION],
});

/** Stat flags shared by the trendline and measure readouts. */
export interface StatOptions {
  showPriceRange: boolean;
  showPercentChange: boolean;
  showTicks: boolean;
  showBars: boolean;
  showDateRange: boolean;
  showDistance: boolean;
  showAngle: boolean;
  showVolume: boolean;
  alwaysShowStats: boolean;
  statsPosition: 'left' | 'right';
  statsBackground: { color: string; opacity: number };
  statsTextColor: { color: string; opacity: number };
}

export function statOptions(d: DrawingLine): StatOptions {
  // Measure has no "always show" toggle and trend lines have no volume row.
  const values: Partial<StatOptions> = d.measure
    ? MEASURE_OPTIONS.read(d)
    : TRENDLINE_OPTIONS.read(d);

  return { showVolume: false, alwaysShowStats: false, ...values } as StatOptions;
}

// ── Horizontal / vertical ───────────────────────────────────────────────────

export const HORIZONTAL_OPTIONS = defineToolOptions({
  sections: [
    {
      title: 'Labels',
      options: [toggle('showPriceLabel', 'Show price label', true)],
    },
  ],
});

export const VERTICAL_OPTIONS = defineToolOptions({
  sections: [
    {
      title: 'Line',
      options: [
        {
          kind: 'select',
          key: 'extend',
          label: 'Extend',
          hint: 'Up or down draws a half-line from the anchor price.',
          default: 'both',
          options: [
            { value: 'both', label: 'Up and down' },
            { value: 'up', label: 'Upward only' },
            { value: 'down', label: 'Downward only' },
          ],
        },
      ],
    },
    {
      title: 'Labels',
      options: [toggle('showTimeLabel', 'Show time label', false)],
    },
  ],
});

// ── Channel ─────────────────────────────────────────────────────────────────

const middleLine = (label: string) =>
  ({
    kind: 'toggle-line',
    key: 'middleLine',
    label,
    lineStyle: true,
    default: { enabled: false, color: '#2962ff', width: 1, style: 'dashed' },
  }) as const;

const middleColor = (d: Partial<DrawingLine>) => ({
  middleLine: {
    enabled: false,
    color: d.color ?? '#2962ff',
    width: 1,
    style: 'dashed' as const,
  },
});

export const CHANNEL_OPTIONS = withDrawingDefaults(
  defineToolOptions({
    sections: [
      {
        title: 'Channel',
        options: [
          middleLine('Middle line'),
          toggle('extendLeft', 'Extend left', false),
          toggle('extendRight', 'Extend right', false),
          toggle('showBackground', 'Show background', true),
          toggle('priceLabels', 'Price labels', false),
        ],
      },
    ],
  }),
  middleColor,
);

// ── Shapes ──────────────────────────────────────────────────────────────────

const hasMiddle = (values: Values) =>
  (values.middleLine as { enabled?: boolean } | undefined)?.enabled === true;

export const ELLIPSE_OPTIONS = withDrawingDefaults(
  defineToolOptions({
    sections: [
      {
        title: 'Shape',
        options: [
          toggle('border', 'Border', true),
          toggle('showBackground', 'Show background', true),
          middleLine('Middle line'),
          toggle('extendLeft', 'Extend middle line left', false, {
            visibleWhen: hasMiddle,
          }),
          toggle('extendRight', 'Extend middle line right', false, {
            visibleWhen: hasMiddle,
          }),
        ],
      },
    ],
  }),
  middleColor,
);

export const TRIANGLE_OPTIONS = defineToolOptions({
  sections: [
    {
      title: 'Shape',
      options: [
        toggle('border', 'Border', true),
        toggle('showBackground', 'Show background', true),
      ],
    },
  ],
});

// ── Path (plain path and polyline) ──────────────────────────────────────────

export const PATH_OPTIONS = withDrawingDefaults(
  defineToolOptions({
    sections: [
      {
        title: 'Path',
        options: [
          toggle('closePath', 'Close path', false),
          toggle('fill', 'Fill', false, {
            hint: 'Uses the drawing background color and opacity.',
          }),
        ],
      },
    ],
  }),
  (d) => (d.pathKind === 'polyline' ? { closePath: true, fill: true } : {}),
);

// ── Text / notes ────────────────────────────────────────────────────────────

const WRAP = [
  toggle('wordWrap', 'Word wrap', false),
  {
    kind: 'number',
    key: 'maxWidth',
    label: 'Max width (px)',
    default: 200,
    min: 20,
    max: 2000,
    step: 10,
    integer: true,
    visibleWhen: (values: Values) => values.wordWrap === true,
  },
] as const;

export const TEXT_OPTIONS = defineToolOptions({
  sections: [
    {
      title: 'Layout',
      options: [
        ...WRAP,
        {
          kind: 'select',
          key: 'horizontalAnchor',
          label: 'Horizontal position',
          hint: 'Where the text box sits relative to its anchor.',
          default: 'center',
          options: [
            { value: 'left', label: 'Right of anchor' },
            { value: 'center', label: 'Centred' },
            { value: 'right', label: 'Left of anchor' },
          ],
        },
        {
          kind: 'select',
          key: 'verticalAlign',
          label: 'Vertical alignment',
          hint: 'Where the text box sits relative to its anchor.',
          default: 'middle',
          options: [
            { value: 'top', label: 'Top' },
            { value: 'middle', label: 'Middle' },
            { value: 'bottom', label: 'Bottom' },
          ],
        },
      ],
    },
  ],
});

export const NOTE_OPTIONS = defineToolOptions({
  sections: [{ title: 'Layout', options: [...WRAP] }],
});

export const PRICE_NOTE_OPTIONS = defineToolOptions({
  sections: [
    {
      title: 'Layout',
      options: [
        ...WRAP,
        {
          kind: 'select',
          key: 'priceDisplay',
          label: 'Show price',
          hint: 'Automatic shows the price when the note has no text.',
          default: 'auto',
          options: [
            { value: 'auto', label: 'Automatic' },
            { value: 'always', label: 'With text' },
            { value: 'never', label: 'Never' },
          ],
        },
      ],
    },
  ],
});

/** Option definition for a built-in drawing, or undefined when it has none. */
export function builtinToolOptions(d: DrawingLine): AnyToolOptions | undefined {
  switch (d.type) {
    case 'trendline':
      return d.measure ? MEASURE_OPTIONS : TRENDLINE_OPTIONS;
    case 'horizontal':
      return HORIZONTAL_OPTIONS;
    case 'vertical':
      return VERTICAL_OPTIONS;
    case 'channel':
      return CHANNEL_OPTIONS;
    case 'ellipse':
      return ELLIPSE_OPTIONS;
    case 'triangle':
      return TRIANGLE_OPTIONS;
    case 'path':
      return d.pathPattern ||
        d.elliottPattern ||
        d.pathKind === 'brush' ||
        d.pathKind === 'highlighter'
        ? undefined
        : PATH_OPTIONS;
    case 'text':
      return TEXT_OPTIONS;
    case 'note':
      return NOTE_OPTIONS;
    case 'price-note':
      return PRICE_NOTE_OPTIONS;
    default:
      return undefined;
  }
}
