import type { ExtraDrawingType } from '../../../../../pages/trading/constants.ts';
import { defineToolOptions, type ExtraToolSettings } from '../options.ts';
import { bindDrawingColor } from './drawing-options.ts';

/** Lines, channels, ranges and forecasting lane tools. */
export type LinesRangesToolType = Extract<
  ExtraDrawingType,
  | 'info-line'
  | 'trend-angle'
  | 'horizontal-ray'
  | 'cross-line'
  | 'flat-top-bottom'
  | 'disjoint-channel'
  | 'date-range'
  | 'price-range'
  | 'date-price-range'
  | 'forecast'
  | 'projection'
  | 'bars-pattern'
>;

/*
 * TradingView-style options for every lane tool. Each default reproduces the
 * rendering drawings had before options existed, so stored drawings without
 * toolOptions look unchanged. Colours that used to follow the drawing's line
 * colour are "custom" toggle rows: unchecked keeps following the line colour,
 * and while unchecked their swatch reads the line colour (bindDrawingColor
 * 'unchecked'), so the dialog shows the colour actually drawn.
 *
 * Extend left/right are screen directions (the anchor with the smaller x is
 * left), matching the built-in trend line; a vertical segment extends its first
 * point for "left".
 */

const BLUE = '#2962ff';
const UP = '#089981';
const DOWN = '#f23645';

const END_SHAPES = [
  { value: 'normal', label: 'Normal' },
  { value: 'arrow', label: 'Arrow' },
] as const;

const HORIZONTAL = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Center' },
  { value: 'right', label: 'Right' },
] as const;

const VERTICAL = [
  { value: 'top', label: 'Top' },
  { value: 'middle', label: 'Middle' },
  { value: 'bottom', label: 'Bottom' },
] as const;

function textSection(color: string) {
  return {
    title: 'Text',
    tab: 'text',
    options: [
      {
        kind: 'text',
        key: 'text',
        label: 'Text',
        default: '',
        multiline: true,
        maxLength: 500,
        placeholder: 'Add text',
      },
      {
        kind: 'color',
        key: 'textColor',
        label: 'Text color',
        default: { color, opacity: 1 },
        opacity: false,
      },
      {
        kind: 'number',
        key: 'fontSize',
        label: 'Font size',
        default: 12,
        min: 6,
        max: 48,
        step: 1,
        integer: true,
      },
      { kind: 'toggle', key: 'bold', label: 'Bold', default: false },
      { kind: 'toggle', key: 'italic', label: 'Italic', default: false },
      {
        kind: 'select',
        key: 'textAlign',
        label: 'Horizontal alignment',
        default: 'center',
        options: HORIZONTAL,
      },
      {
        kind: 'select',
        key: 'textPosition',
        label: 'Vertical alignment',
        default: 'top',
        options: VERTICAL,
      },
    ],
  } as const;
}

function lineToolSchema(info: boolean) {
  return {
    sections: [
      {
        title: 'Line',
        options: [
          {
            kind: 'select',
            key: 'leftEnd',
            label: 'Left end',
            hint: 'End shape at the first point.',
            default: 'normal',
            options: END_SHAPES,
          },
          {
            kind: 'select',
            key: 'rightEnd',
            label: 'Right end',
            hint: 'End shape at the second point.',
            default: 'normal',
            options: END_SHAPES,
          },
          { kind: 'toggle', key: 'extendLeft', label: 'Extend left', default: false },
          { kind: 'toggle', key: 'extendRight', label: 'Extend right', default: false },
          { kind: 'toggle', key: 'middlePoint', label: 'Middle point', default: false },
          { kind: 'toggle', key: 'priceLabels', label: 'Price labels', default: false },
        ],
      },
      {
        title: 'Stats',
        options: [
          { kind: 'toggle', key: 'showPriceRange', label: 'Price range', default: info },
          {
            kind: 'toggle',
            key: 'showPercentChange',
            label: 'Percent change',
            default: info,
          },
          { kind: 'toggle', key: 'showTicks', label: 'Pips / ticks', default: false },
          { kind: 'toggle', key: 'showBars', label: 'Bars range', default: info },
          {
            kind: 'toggle',
            key: 'showDateRange',
            label: 'Date/time range',
            default: info,
          },
          { kind: 'toggle', key: 'showDistance', label: 'Distance', default: false },
          { kind: 'toggle', key: 'showAngle', label: 'Angle', default: true },
          {
            kind: 'select',
            key: 'statsPosition',
            label: 'Stats position',
            hint: 'Left follows the first point, right the second point.',
            default: 'right',
            options: HORIZONTAL,
          },
          {
            kind: 'toggle',
            key: 'alwaysShowStats',
            label: 'Always show stats',
            hint: 'When off, stats appear only while the drawing is selected or hovered.',
            default: true,
          },
        ],
      },
      textSection(BLUE),
    ],
  } as const;
}

export const INFO_LINE_OPTIONS = defineToolOptions(lineToolSchema(true));
export const TREND_ANGLE_OPTIONS = defineToolOptions(lineToolSchema(false));

function levelLineSchema(color: string) {
  return {
    sections: [
      {
        title: 'Labels',
        options: [
          {
            kind: 'toggle',
            key: 'showPriceLabel',
            label: 'Show price label',
            default: false,
          },
        ],
      },
      textSection(color),
    ],
  } as const;
}

export const HORIZONTAL_RAY_OPTIONS = defineToolOptions(levelLineSchema('#f0b90b'));
export const CROSS_LINE_OPTIONS = defineToolOptions(levelLineSchema(BLUE));

function channelSchema(color: string) {
  return {
    sections: [
      {
        title: 'Lines',
        options: [
          {
            kind: 'toggle-line',
            key: 'middleLine',
            label: 'Middle line',
            default: { enabled: false, color, width: 1, style: 'dashed' },
            lineStyle: true,
          },
          { kind: 'toggle', key: 'extendLeft', label: 'Extend left', default: false },
          { kind: 'toggle', key: 'extendRight', label: 'Extend right', default: false },
          {
            kind: 'toggle',
            key: 'showBackground',
            label: 'Show background',
            default: true,
          },
          { kind: 'toggle', key: 'priceLabels', label: 'Price labels', default: false },
        ],
      },
    ],
  } as const;
}

export const FLAT_TOP_BOTTOM_OPTIONS = defineToolOptions(channelSchema('#ff9800'));
export const DISJOINT_CHANNEL_OPTIONS = defineToolOptions(channelSchema('#ff9800'));

const RANGE_BORDER = {
  kind: 'toggle-line',
  key: 'border',
  label: 'Border',
  default: { enabled: false, color: BLUE, width: 1, style: 'solid' },
  lineStyle: true,
} as const;

const RANGE_BACKGROUND = {
  kind: 'toggle',
  key: 'showBackground',
  label: 'Show background',
  default: true,
} as const;

const EXTEND_LEFT = {
  kind: 'toggle',
  key: 'extendLeft',
  label: 'Extend left',
  default: false,
} as const;

const EXTEND_RIGHT = {
  kind: 'toggle',
  key: 'extendRight',
  label: 'Extend right',
  default: false,
} as const;

const LABEL_SECTION = {
  title: 'Label',
  options: [
    {
      kind: 'toggle-line',
      key: 'labelBackground',
      label: 'Custom label background',
      hint: 'When unchecked the label uses the line color.',
      default: { enabled: false, color: BLUE, width: 1, style: 'solid' },
    },
    {
      kind: 'color',
      key: 'labelTextColor',
      label: 'Label text color',
      default: { color: '#ffffff', opacity: 1 },
      opacity: false,
    },
  ],
} as const;

const SHOW_PRICE_CHANGE = {
  kind: 'toggle',
  key: 'showPriceChange',
  label: 'Price change',
  default: true,
} as const;
const SHOW_PERCENT = {
  kind: 'toggle',
  key: 'showPercent',
  label: 'Percent change',
  default: true,
} as const;
const SHOW_TICKS = {
  kind: 'toggle',
  key: 'showTicks',
  label: 'Pips / ticks',
  default: false,
} as const;
const SHOW_BARS = {
  kind: 'toggle',
  key: 'showBars',
  label: 'Bars range',
  default: true,
} as const;
const SHOW_SPAN = {
  kind: 'toggle',
  key: 'showTimeSpan',
  label: 'Time span',
  default: true,
} as const;
const SHOW_VOLUME = {
  kind: 'toggle',
  key: 'showVolume',
  label: 'Volume',
  hint: 'Sum of the bar volumes inside the range.',
  default: false,
} as const;

const LABEL_BINDING = [{ key: 'labelBackground', mode: 'unchecked' }] as const;

export const DATE_RANGE_OPTIONS = bindDrawingColor(
  defineToolOptions({
    sections: [
      {
        title: 'Lines',
        options: [
          RANGE_BORDER,
          RANGE_BACKGROUND,
          { kind: 'toggle', key: 'extendTop', label: 'Extend top', default: false },
          { kind: 'toggle', key: 'extendBottom', label: 'Extend bottom', default: false },
        ],
      },
      LABEL_SECTION,
      { title: 'Stats', options: [SHOW_BARS, SHOW_SPAN, SHOW_VOLUME] },
    ],
  }),
  LABEL_BINDING,
);

export const PRICE_RANGE_OPTIONS = bindDrawingColor(
  defineToolOptions({
    sections: [
      {
        title: 'Lines',
        options: [RANGE_BORDER, RANGE_BACKGROUND, EXTEND_LEFT, EXTEND_RIGHT],
      },
      LABEL_SECTION,
      { title: 'Stats', options: [SHOW_PRICE_CHANGE, SHOW_PERCENT, SHOW_TICKS] },
    ],
  }),
  LABEL_BINDING,
);

export const DATE_PRICE_RANGE_OPTIONS = bindDrawingColor(
  defineToolOptions({
    sections: [
      {
        title: 'Lines',
        options: [RANGE_BORDER, RANGE_BACKGROUND, EXTEND_LEFT, EXTEND_RIGHT],
      },
      LABEL_SECTION,
      {
        title: 'Stats',
        options: [
          SHOW_PRICE_CHANGE,
          SHOW_PERCENT,
          SHOW_TICKS,
          SHOW_BARS,
          SHOW_SPAN,
          SHOW_VOLUME,
        ],
      },
    ],
  }),
  LABEL_BINDING,
);

export const FORECAST_OPTIONS = bindDrawingColor(
  defineToolOptions({
    sections: [
      {
        title: 'Colors',
        options: [
          {
            kind: 'toggle-line',
            key: 'sourceColor',
            label: 'Custom source color',
            hint: 'When unchecked the source uses the line color.',
            default: { enabled: false, color: BLUE, width: 1, style: 'solid' },
          },
          {
            kind: 'select',
            key: 'colorBy',
            label: 'Target color by',
            hint: 'Outcome marks success when price reaches the target by its time.',
            default: 'direction',
            options: [
              { value: 'direction', label: 'Direction' },
              { value: 'outcome', label: 'Outcome' },
            ],
          },
          {
            kind: 'color',
            key: 'targetColor',
            label: 'Pending target color',
            default: { color: '#787b86', opacity: 1 },
            opacity: false,
            visibleWhen: (values) => values.colorBy === 'outcome',
          },
          {
            kind: 'color',
            key: 'successColor',
            label: 'Success color',
            default: { color: UP, opacity: 1 },
            opacity: false,
          },
          {
            kind: 'color',
            key: 'failureColor',
            label: 'Failure color',
            default: { color: DOWN, opacity: 1 },
            opacity: false,
          },
          {
            kind: 'color',
            key: 'labelTextColor',
            label: 'Label text color',
            default: { color: '#ffffff', opacity: 1 },
            opacity: false,
          },
          { kind: 'toggle', key: 'showLabel', label: 'Show label', default: true },
          {
            kind: 'toggle',
            key: 'showBackground',
            label: 'Show background',
            default: false,
          },
          {
            kind: 'color',
            key: 'background',
            label: 'Background color',
            default: { color: BLUE, opacity: 0.1 },
            visibleWhen: (values) => values.showBackground === true,
          },
        ],
      },
    ],
  }),
  [{ key: 'sourceColor', mode: 'unchecked' }],
);

export const PROJECTION_OPTIONS = defineToolOptions({
  sections: [
    {
      title: 'Colors',
      options: [
        {
          kind: 'toggle',
          key: 'colorByDirection',
          label: 'Color by direction',
          hint: 'Fill with the up or down color of the first leg.',
          default: false,
        },
        {
          kind: 'color',
          key: 'upColor',
          label: 'Up background',
          default: { color: UP, opacity: 0.2 },
          visibleWhen: (values) => values.colorByDirection === true,
        },
        {
          kind: 'color',
          key: 'downColor',
          label: 'Down background',
          default: { color: DOWN, opacity: 0.2 },
          visibleWhen: (values) => values.colorByDirection === true,
        },
        { kind: 'toggle', key: 'showBorder', label: 'Border', default: true },
        { kind: 'toggle', key: 'showLabels', label: 'Labels', default: true },
      ],
    },
  ],
});

export const BARS_PATTERN_OPTIONS = defineToolOptions({
  sections: [
    {
      title: 'Pattern',
      options: [
        {
          kind: 'select',
          key: 'mode',
          label: 'Mode',
          default: 'candles',
          options: [
            { value: 'candles', label: 'Candles' },
            { value: 'hl-bars', label: 'HL bars' },
            { value: 'oc-bars', label: 'OC bars' },
            { value: 'line-open', label: 'Line - open' },
            { value: 'line-high', label: 'Line - high' },
            { value: 'line-low', label: 'Line - low' },
            { value: 'line-close', label: 'Line - close' },
          ],
        },
        {
          kind: 'toggle',
          key: 'mirrored',
          label: 'Mirrored',
          hint: 'Reverse the bar order in time.',
          default: false,
        },
        {
          kind: 'toggle',
          key: 'flipped',
          label: 'Flipped',
          hint: 'Invert the prices vertically.',
          default: false,
        },
      ],
    },
  ],
});

export const LINES_RANGES_TOOL_SETTINGS: Partial<
  Record<LinesRangesToolType, ExtraToolSettings>
> = {
  'info-line': { options: INFO_LINE_OPTIONS },
  'trend-angle': { options: TREND_ANGLE_OPTIONS },
  'horizontal-ray': { options: HORIZONTAL_RAY_OPTIONS },
  'cross-line': { options: CROSS_LINE_OPTIONS },
  'flat-top-bottom': { options: FLAT_TOP_BOTTOM_OPTIONS },
  'disjoint-channel': { options: DISJOINT_CHANNEL_OPTIONS },
  'date-range': { options: DATE_RANGE_OPTIONS },
  'price-range': { options: PRICE_RANGE_OPTIONS },
  'date-price-range': { options: DATE_PRICE_RANGE_OPTIONS },
  forecast: { options: FORECAST_OPTIONS },
  projection: { options: PROJECTION_OPTIONS },
  'bars-pattern': { options: BARS_PATTERN_OPTIONS },
};
