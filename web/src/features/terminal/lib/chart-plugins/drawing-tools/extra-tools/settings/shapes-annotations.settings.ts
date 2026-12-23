import type {
  DrawingLine,
  ExtraDrawingType,
} from '../../../../../pages/trading/constants.ts';
import { BLUE } from '../common.ts';
import { defineToolOptions, type ExtraToolSettings } from '../options.ts';
import { withDrawingFallbacks } from './drawing-options.ts';

/**
 * Shapes and annotation lane tools. Colours, text content, text colour, font
 * size, bold and italic stay on the existing DrawingLine fields (generic dialog
 * rows); these declarations add only the TradingView options those rows lack.
 * Every default reproduces the rendering of drawings saved without toolOptions.
 */
export type ShapesAnnotationsToolType = Extract<
  ExtraDrawingType,
  | 'circle'
  | 'rotated-rectangle'
  | 'arc'
  | 'curve'
  | 'arrow-marker'
  | 'arrow-mark-up'
  | 'arrow-mark-down'
  | 'callout'
  | 'price-label'
  | 'flag-mark'
  | 'signpost'
  | 'comment'
>;

const ALIGN_OPTIONS = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Center' },
  { value: 'right', label: 'Right' },
] as const;

const VALIGN_OPTIONS = [
  { value: 'top', label: 'Top' },
  { value: 'middle', label: 'Middle' },
  { value: 'bottom', label: 'Bottom' },
] as const;

const SIZE_OPTIONS = [
  { value: 'small', label: 'Small' },
  { value: 'normal', label: 'Normal' },
  { value: 'large', label: 'Large' },
] as const;

/** Text-tab layout for text drawn inside a shape's bounds. */
const shapeTextSection = {
  title: 'Text alignment',
  tab: 'text',
  options: [
    {
      kind: 'select',
      key: 'textVAlign',
      label: 'Vertical alignment',
      default: 'middle',
      options: VALIGN_OPTIONS,
    },
    {
      kind: 'select',
      key: 'textHAlign',
      label: 'Horizontal alignment',
      default: 'center',
      options: ALIGN_OPTIONS,
    },
    {
      kind: 'toggle',
      key: 'wrap',
      label: 'Wrap text',
      hint: 'Wrap long lines to the shape width.',
      default: false,
    },
  ],
} as const;

/** Text-tab wrapping for label boxes (callout, comment, signpost, price label). */
const labelWrapSection = {
  title: 'Text wrap',
  tab: 'text',
  options: [
    { kind: 'toggle', key: 'wrap', label: 'Wrap text', default: false },
    {
      kind: 'number',
      key: 'wrapWidth',
      label: 'Max width (px)',
      default: 200,
      min: 40,
      max: 1000,
      step: 10,
      integer: true,
      visibleWhen: (values: Readonly<Record<string, unknown>>) => values.wrap === true,
    },
  ],
} as const;

const borderOptions = (enabled: boolean) =>
  [
    {
      kind: 'toggle-line',
      key: 'border',
      label: 'Border',
      default: { enabled, color: BLUE, width: 1, style: 'solid' },
    },
    {
      kind: 'number',
      key: 'borderWidth',
      label: 'Border width',
      default: 1,
      min: 1,
      max: 6,
      step: 1,
      integer: true,
      visibleWhen: (values: Readonly<Record<string, unknown>>) =>
        (values.border as { enabled?: boolean } | undefined)?.enabled === true,
    },
  ] as const;

const backgroundToggle = (enabled: boolean) =>
  ({
    kind: 'toggle',
    key: 'background',
    label: 'Show background',
    default: enabled,
  }) as const;

export const CIRCLE_OPTIONS = defineToolOptions({
  sections: [{ title: 'Fill', options: [backgroundToggle(true)] }, shapeTextSection],
});

export const ARC_OPTIONS = defineToolOptions({
  sections: [{ title: 'Fill', options: [backgroundToggle(true)] }, shapeTextSection],
});

export const ROTATED_RECTANGLE_OPTIONS = defineToolOptions({
  sections: [
    {
      title: 'Fill',
      options: [backgroundToggle(true)],
    },
    {
      title: 'Lines',
      options: [
        {
          kind: 'toggle-line',
          key: 'middleLine',
          label: 'Middle line',
          lineStyle: true,
          default: { enabled: false, color: '#9c27b0', width: 1, style: 'dashed' },
        },
        { kind: 'toggle', key: 'extendLeft', label: 'Extend left', default: false },
        { kind: 'toggle', key: 'extendRight', label: 'Extend right', default: false },
      ],
    },
    shapeTextSection,
  ],
});

const END_OPTIONS = [
  { value: 'normal', label: 'Normal' },
  { value: 'arrow', label: 'Arrow' },
] as const;

export const CURVE_OPTIONS = defineToolOptions({
  sections: [
    {
      title: 'Fill',
      options: [backgroundToggle(false)],
    },
    {
      title: 'Line ends',
      options: [
        {
          kind: 'select',
          key: 'leftEnd',
          label: 'Left end',
          default: 'normal',
          options: END_OPTIONS,
        },
        {
          kind: 'select',
          key: 'rightEnd',
          label: 'Right end',
          default: 'normal',
          options: END_OPTIONS,
        },
        {
          kind: 'toggle',
          key: 'controlLines',
          label: 'Show control lines',
          default: true,
        },
      ],
    },
    shapeTextSection,
  ],
});

export const ARROW_MARKER_OPTIONS = defineToolOptions({
  sections: [
    {
      title: 'Label',
      tab: 'text',
      options: [
        {
          kind: 'select',
          key: 'textPosition',
          label: 'Label position',
          default: 'tail',
          options: [
            { value: 'tail', label: 'At tail' },
            { value: 'head', label: 'At head' },
          ],
        },
      ],
    },
  ],
});

export const ARROW_MARK_OPTIONS = defineToolOptions({
  sections: [
    {
      title: 'Arrow',
      options: [
        {
          kind: 'select',
          key: 'size',
          label: 'Size',
          default: 'normal',
          options: SIZE_OPTIONS,
        },
      ],
    },
    {
      title: 'Label',
      tab: 'text',
      options: [
        {
          kind: 'select',
          key: 'textPosition',
          label: 'Label position',
          default: 'tail',
          options: [
            { value: 'tail', label: 'At tail' },
            { value: 'head', label: 'At head' },
          ],
        },
      ],
    },
  ],
});

export const CALLOUT_OPTIONS = defineToolOptions({
  sections: [{ title: 'Label box', options: borderOptions(false) }, labelWrapSection],
});

/** Comments saved before border options were outlined in the drawing colour. */
export const COMMENT_OPTIONS = withDrawingFallbacks(
  defineToolOptions({
    sections: [{ title: 'Label box', options: borderOptions(true) }, labelWrapSection],
  }),
  (d) => ({
    border: { enabled: true, color: d.color ?? BLUE, width: 1, style: 'solid' as const },
  }),
);

export const PRICE_LABEL_OPTIONS = defineToolOptions({
  sections: [
    {
      title: 'Label box',
      options: [
        { kind: 'toggle', key: 'showPrice', label: 'Show price', default: true },
        ...borderOptions(false),
      ],
    },
  ],
});

export const SIGNPOST_OPTIONS = defineToolOptions({
  sections: [
    {
      title: 'Signpost',
      options: [
        { kind: 'toggle', key: 'plate', label: 'Show plate', default: true },
        { kind: 'toggle', key: 'emoji', label: 'Show emoji', default: false },
        {
          kind: 'text',
          key: 'emojiChar',
          label: 'Emoji',
          default: '📌',
          maxLength: 8,
          visibleWhen: (values) => values.emoji === true,
        },
        ...borderOptions(false),
      ],
    },
    labelWrapSection,
  ],
});

export const FLAG_MARK_OPTIONS = defineToolOptions({
  sections: [
    {
      title: 'Flag',
      options: [
        {
          kind: 'select',
          key: 'size',
          label: 'Size',
          default: 'normal',
          options: SIZE_OPTIONS,
        },
      ],
    },
  ],
});

const WHITE = '#ffffff';
const COMMENT_TEXT = '#131722';

/**
 * Label boxes render white text (comments: dark text on a white box) when the
 * drawing stores no text/background colour; the dialog rows show those.
 */
const whiteText = (): Pick<DrawingLine, 'textColor'> => ({ textColor: WHITE });

export const SHAPES_ANNOTATIONS_TOOL_SETTINGS: Partial<
  Record<ShapesAnnotationsToolType, ExtraToolSettings>
> = {
  circle: { options: CIRCLE_OPTIONS },
  'rotated-rectangle': { options: ROTATED_RECTANGLE_OPTIONS },
  arc: { options: ARC_OPTIONS },
  curve: { options: CURVE_OPTIONS },
  'arrow-marker': { options: ARROW_MARKER_OPTIONS, line: false },
  'arrow-mark-up': { options: ARROW_MARK_OPTIONS, line: false },
  'arrow-mark-down': { options: ARROW_MARK_OPTIONS, line: false },
  callout: { options: CALLOUT_OPTIONS, line: false, effectiveColors: whiteText },
  comment: {
    options: COMMENT_OPTIONS,
    line: false,
    effectiveColors: () => ({ fillColor: WHITE, textColor: COMMENT_TEXT }),
  },
  'price-label': {
    options: PRICE_LABEL_OPTIONS,
    line: false,
    effectiveColors: whiteText,
  },
  signpost: {
    options: SIGNPOST_OPTIONS,
    line: false,
    // Text on the plate is white; without the plate it is the drawing colour.
    effectiveColors: (d) => (SIGNPOST_OPTIONS.read(d).plate ? whiteText() : {}),
  },
  'flag-mark': { options: FLAG_MARK_OPTIONS },
};
