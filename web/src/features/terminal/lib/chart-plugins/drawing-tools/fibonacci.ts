import type { DrawingLine, DrawingLineStyle } from '../../../pages/trading/constants.ts';
import { drawingVisibleOnTimeframe } from './drawingVisibility.ts';

export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1] as const;
export const FIB_EXT_LEVELS = [0, 0.618, 1, 1.618, 2.618] as const;
export const FIB_COLORS = [
  '#e91e63',
  '#ff5722',
  '#ff9800',
  '#ffc107',
  '#4caf50',
  '#2196f3',
  '#9c27b0',
];
export const MAX_FIB_LEVELS = 128;
export type FibFillStyle = 'solid' | 'gradient' | 'alternating';

export interface FibLevel {
  id: string;
  value: number;
  enabled: boolean;
  color?: string;
  /** Palette follows the master switch; custom colors always take priority. */
  colorMode?: 'inherit' | 'palette' | 'custom';
  lineVisible?: boolean;
  width?: number;
  lineStyle?: DrawingLineStyle;
  opacity?: number;
  text?: string;
  labelVisible?: boolean;
  textColor?: string;
  fontSize?: number;
  /** Band from this ratio to the next enabled ratio in ascending order. */
  fillVisible?: boolean;
  fillColor?: string;
  fillColor2?: string;
  fillOpacity?: number;
  fillStyle?: FibFillStyle;
}

export interface FibSettings {
  version: 1;
  levels: FibLevel[];
  reverse: boolean;
  scale: 'linear' | 'log';
  extendLeft: boolean;
  extendRight: boolean;
  extendFromCurrent: boolean;
  extendBars: number;
  singleColor: boolean;
  showLines: boolean;
  showFills: boolean;
  fillStyle: FibFillStyle;
  fillOpacity: number;
  gradientDirection: 'vertical' | 'horizontal';
  showTrendLine: boolean;
  trendColor: string;
  trendWidth: number;
  trendStyle: DrawingLineStyle;
  trendOpacity: number;
  showLabels: boolean;
  showValues: boolean;
  showPrices: boolean;
  showText: boolean;
  valueFormat: 'ratio' | 'percent';
  labelFormat: string;
  labelLayout: 'inline' | 'stacked';
  labelHorizontal: 'left' | 'center' | 'right' | 'outside-left' | 'outside-right';
  labelVertical: 'above' | 'middle' | 'below';
  labelOffsetX: number;
  labelOffsetY: number;
  labelPadding: number;
  avoidLabelOverlap: boolean;
  fontSize: number;
  fontFamily: 'Arial' | 'monospace' | 'serif';
  bold: boolean;
  italic: boolean;
  labelBackground: boolean;
  labelBackgroundColor: string;
  labelBackgroundOpacity: number;
  labelBorder: boolean;
  pricePrecision: number;
  ratioPrecision: number;
  axisLabels: 'off' | 'selected' | 'always';
  restrictTimeframes: boolean;
  timeframes: string[];
}

const styles = ['solid', 'dashed', 'dotted', 'dash-dot'] as const;
const fills = ['solid', 'gradient', 'alternating'] as const;
const color = (v: unknown, fallback: string) =>
  typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : fallback;
const num = (v: unknown, fallback: number, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v)
    ? Math.max(min, Math.min(max, v))
    : fallback;
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);

function choice<T extends string>(v: unknown, options: readonly T[], fallback: T): T {
  return options.includes(v as T) ? (v as T) : fallback;
}

const record = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};

export function makeFibLevels(
  values: readonly number[],
  palette = FIB_COLORS,
): FibLevel[] {
  return values.slice(0, MAX_FIB_LEVELS).map((value, i) => ({
    id: `level-${i}`,
    value,
    enabled: true,
    color: palette[i % palette.length] ?? '#2196f3',
    colorMode: 'palette',
  }));
}

/** Missing fields inherit defaults, including drawings saved before rich Fibs. */
export function getFibSettings(d: DrawingLine): FibSettings {
  const settings = normalizeFibSettings(d.fibSettings, d);
  if (!d.fibSettings && d.visibility === 'tf' && d.createdTf) {
    settings.restrictTimeframes = true;
    settings.timeframes = [d.createdTf];
  }

  return settings;
}

export function normalizeFibSettings(
  input: unknown,
  d: Pick<DrawingLine, 'color' | 'type' | 'fibLevels'>,
): FibSettings {
  const r = record(input);
  const legacy = d.fibLevels?.filter(Number.isFinite);
  const defaults = makeFibLevels(
    legacy?.length ? legacy : d.type === 'fibextension' ? FIB_EXT_LEVELS : FIB_LEVELS,
  );
  const ids = new Set<string>();
  const levels = Array.isArray(r.levels)
    ? r.levels.slice(0, MAX_FIB_LEVELS).flatMap((item, i): FibLevel[] => {
        const l = record(item);
        if (typeof l.value !== 'number' || !Number.isFinite(l.value)) {
          return [];
        }
        const baseId =
          typeof l.id === 'string' && l.id.length < 100 ? l.id : `level-${i}`;
        let id = baseId;
        let suffix = 0;
        while (ids.has(id)) {
          id = `${baseId}-${i}-${++suffix}`;
        }
        ids.add(id);

        return [
          {
            id,
            value: l.value,
            enabled: bool(l.enabled, true),
            color:
              l.color === undefined
                ? undefined
                : color(l.color, FIB_COLORS[i % FIB_COLORS.length]!),
            // Older configurations did not distinguish preset colors from edits.
            // Keep stored per-level colors explicit rather than recoloring them.
            colorMode: choice<'inherit' | 'palette' | 'custom'>(
              l.colorMode,
              ['inherit', 'palette', 'custom'],
              l.color === undefined ? 'inherit' : 'custom',
            ),
            lineVisible: typeof l.lineVisible === 'boolean' ? l.lineVisible : undefined,
            width: l.width === undefined ? undefined : num(l.width, 1, 0.1, 10),
            lineStyle:
              l.lineStyle === undefined
                ? undefined
                : choice(l.lineStyle, styles, 'solid'),
            opacity: l.opacity === undefined ? undefined : num(l.opacity, 1, 0, 1),
            text: typeof l.text === 'string' ? l.text.slice(0, 300) : undefined,
            labelVisible:
              typeof l.labelVisible === 'boolean' ? l.labelVisible : undefined,
            textColor:
              l.textColor === undefined ? undefined : color(l.textColor, d.color),
            fontSize: l.fontSize === undefined ? undefined : num(l.fontSize, 10, 6, 48),
            fillVisible: typeof l.fillVisible === 'boolean' ? l.fillVisible : undefined,
            fillColor:
              l.fillColor === undefined ? undefined : color(l.fillColor, d.color),
            fillColor2:
              l.fillColor2 === undefined ? undefined : color(l.fillColor2, d.color),
            fillOpacity:
              l.fillOpacity === undefined ? undefined : num(l.fillOpacity, 0.08, 0, 1),
            fillStyle:
              l.fillStyle === undefined ? undefined : choice(l.fillStyle, fills, 'solid'),
          },
        ];
      })
    : defaults;

  return {
    version: 1,
    levels,
    reverse: bool(r.reverse, false),
    scale: choice(r.scale, ['linear', 'log'], 'linear'),
    extendLeft: bool(r.extendLeft, false),
    extendRight: bool(r.extendRight, false),
    extendFromCurrent: bool(r.extendFromCurrent, false),
    extendBars: Math.round(num(r.extendBars, 15, 0, 5000)),
    singleColor: bool(r.singleColor, false),
    showLines: bool(r.showLines, true),
    showFills: bool(r.showFills, true),
    fillStyle: choice(r.fillStyle, fills, 'solid'),
    fillOpacity: num(r.fillOpacity, 0.08, 0, 1),
    gradientDirection: choice(
      r.gradientDirection,
      ['vertical', 'horizontal'],
      'vertical',
    ),
    showTrendLine: bool(r.showTrendLine, true),
    trendColor: color(r.trendColor, d.color),
    trendWidth: num(r.trendWidth, 1, 0.1, 10),
    trendStyle: choice(r.trendStyle, styles, 'dashed'),
    trendOpacity: num(r.trendOpacity, 1, 0, 1),
    showLabels: bool(r.showLabels, true),
    showValues: bool(r.showValues, true),
    showPrices: bool(r.showPrices, true),
    showText: bool(r.showText, true),
    valueFormat: choice(r.valueFormat, ['ratio', 'percent'], 'ratio'),
    labelFormat: typeof r.labelFormat === 'string' ? r.labelFormat.slice(0, 500) : '',
    labelLayout: choice(r.labelLayout, ['inline', 'stacked'], 'inline'),
    labelHorizontal: choice(
      r.labelHorizontal,
      ['left', 'center', 'right', 'outside-left', 'outside-right'],
      'outside-left',
    ),
    labelVertical: choice(r.labelVertical, ['above', 'middle', 'below'], 'middle'),
    labelOffsetX: num(r.labelOffsetX, 0, -500, 500),
    labelOffsetY: num(r.labelOffsetY, 0, -500, 500),
    labelPadding: num(r.labelPadding, 6, 0, 40),
    avoidLabelOverlap: bool(r.avoidLabelOverlap, true),
    fontSize: num(r.fontSize, 10, 6, 48),
    fontFamily: choice(r.fontFamily, ['Arial', 'monospace', 'serif'], 'monospace'),
    bold: bool(r.bold, false),
    italic: bool(r.italic, false),
    labelBackground: bool(r.labelBackground, false),
    labelBackgroundColor: color(r.labelBackgroundColor, '#131722'),
    labelBackgroundOpacity: num(r.labelBackgroundOpacity, 0.85, 0, 1),
    labelBorder: bool(r.labelBorder, false),
    pricePrecision: Math.round(num(r.pricePrecision, -1, -1, 12)),
    ratioPrecision: Math.round(num(r.ratioPrecision, 3, 0, 10)),
    axisLabels: choice(r.axisLabels, ['off', 'selected', 'always'], 'off'),
    restrictTimeframes: bool(
      r.restrictTimeframes,
      Array.isArray(r.timeframes) && r.timeframes.length > 0,
    ),
    timeframes: Array.isArray(r.timeframes)
      ? [...new Set(r.timeframes.filter((v): v is string => typeof v === 'string'))]
      : [],
  };
}

export function fibPrice(
  p1: number,
  p2: number,
  value: number,
  settings: Pick<FibSettings, 'reverse' | 'scale'>,
): number | null {
  const ratio = settings.reverse ? 1 - value : value;
  if (![p1, p2, ratio].every(Number.isFinite)) {
    return null;
  }
  // Log interpolation is undefined for zero/negative anchors. Never substitute
  // a linear calculation while displaying a logarithmic configuration.
  if (settings.scale === 'log' && (p1 <= 0 || p2 <= 0)) {
    return null;
  }
  if (ratio === 0) {
    return p2;
  }
  if (ratio === 1) {
    return p1;
  }
  const price =
    settings.scale === 'log'
      ? Math.exp(Math.log(p2) + (Math.log(p1) - Math.log(p2)) * ratio)
      : p2 + (p1 - p2) * ratio;

  return Number.isFinite(price) && (settings.scale !== 'log' || price > 0) ? price : null;
}

export function fibVisibleOnTimeframe(drawing: DrawingLine, timeframe: string): boolean {
  if (drawing.type !== 'fibonacci' && drawing.type !== 'fibextension') {
    return true;
  }
  if (drawing.visibleTimeframes !== undefined) {
    return drawingVisibleOnTimeframe(drawing, timeframe);
  }
  const settings = getFibSettings(drawing);

  return !settings.restrictTimeframes || settings.timeframes.includes(timeframe);
}

export function fibLevelColor(
  drawing: Pick<DrawingLine, 'color'>,
  settings: Pick<FibSettings, 'singleColor'>,
  level: FibLevel,
): string {
  if (
    level.colorMode === 'inherit' ||
    (level.colorMode === 'palette' && settings.singleColor)
  ) {
    return drawing.color;
  }

  return level.color ?? drawing.color;
}

export function fibDrawingPrice(
  drawing: DrawingLine,
  value: number,
  settings: Pick<FibSettings, 'reverse' | 'scale'>,
  priceOffset = 0,
): number | null {
  if (drawing.price2 === undefined) {
    return null;
  }
  // Log ratios use the prices shown in the editor, then return to broker coordinates.
  if (priceOffset !== 0 && settings.scale === 'log') {
    const displayPrice = fibDrawingPrice(
      {
        ...drawing,
        price: drawing.price + priceOffset,
        price2: drawing.price2 + priceOffset,
        price3: drawing.price3 == null ? undefined : drawing.price3 + priceOffset,
      },
      value,
      settings,
    );

    return displayPrice == null ? null : displayPrice - priceOffset;
  }
  // Retain the pricing of older two-point extension drawings until the user
  // explicitly adds the third anchor in Coordinates.
  if (drawing.type !== 'fibextension' || drawing.price3 === undefined) {
    return fibPrice(drawing.price, drawing.price2, value, settings);
  }
  const { price: a, price2: b, price3: c } = drawing;
  if (![a, b, c, value].every(Number.isFinite)) {
    return null;
  }
  const ratio = settings.reverse ? -value : value;
  if (settings.scale === 'log' && (a <= 0 || b <= 0 || c <= 0)) {
    return null;
  }
  if (ratio === 0) {
    return c;
  }
  const price =
    settings.scale === 'log'
      ? Math.exp(Math.log(c) + (Math.log(b) - Math.log(a)) * ratio)
      : c + (b - a) * ratio;

  return Number.isFinite(price) && (settings.scale !== 'log' || price > 0) ? price : null;
}

export function fibLabel(
  level: FibLevel,
  price: number,
  settings: FibSettings,
  formatPrice: (p: number) => string,
  priceOffset = 0,
): string {
  const ratio = Number(level.value.toFixed(settings.ratioPrecision)).toString();
  const percent = `${Number((level.value * 100).toFixed(settings.ratioPrecision))}%`;
  const formattedPrice =
    settings.pricePrecision < 0
      ? formatPrice(price)
      : (price + priceOffset).toFixed(settings.pricePrecision);
  const text = settings.showText ? (level.text ?? '') : '';
  if (settings.labelFormat) {
    return settings.labelFormat
      .replace(
        /\{(ratio|percent|price|text)\}/g,
        (_, token: string) =>
          ({
            ratio: settings.showValues ? ratio : '',
            percent: settings.showValues ? percent : '',
            price: settings.showPrices ? formattedPrice : '',
            text,
          })[token] ?? '',
      )
      .trim();
  }
  const value = settings.showValues
    ? settings.valueFormat === 'percent'
      ? percent
      : ratio
    : '';
  const priceText = settings.showPrices ? formattedPrice : '';

  return settings.labelLayout === 'stacked'
    ? [value, priceText, text].filter(Boolean).join('\n')
    : [value + (priceText ? (value ? ` (${priceText})` : priceText) : ''), text]
        .filter(Boolean)
        .join(' · ');
}

export const FIB_PRESETS = [
  {
    id: 'classic',
    name: 'Classic',
    description: 'Traditional retracement levels',
    values: FIB_LEVELS,
    palette: FIB_COLORS,
  },
  {
    id: 'golden',
    name: 'Golden pocket',
    description: 'Focus on the 0.618–0.65 zone',
    values: [0, 0.382, 0.5, 0.618, 0.65, 0.786, 1],
    palette: [
      '#787b86',
      '#787b86',
      '#787b86',
      '#f0b90b',
      '#f0b90b',
      '#787b86',
      '#787b86',
    ],
  },
  {
    id: 'ote',
    name: 'OTE zone',
    description: '0.62 / 0.705 / 0.79 retracement zone',
    values: [0, 0.5, 0.62, 0.705, 0.79, 1, -0.27, -0.618],
    palette: [
      '#787b86',
      '#787b86',
      '#26a69a',
      '#26a69a',
      '#26a69a',
      '#787b86',
      '#ef5350',
      '#ef5350',
    ],
  },
  {
    id: 'extensions',
    name: 'Extensions',
    description: 'Retracements and targets through 4.236',
    values: [
      -0.618, -0.27, 0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.272, 1.618, 2, 2.618, 3.618,
      4.236,
    ],
    palette: FIB_COLORS,
  },
  {
    id: 'minimal',
    name: 'Minimal',
    description: 'Three levels, fine strokes, no shading',
    values: [0, 0.5, 1],
    palette: ['#787b86'],
  },
  {
    id: 'ocean',
    name: 'Ocean gradient',
    description: 'Cool tones and blended zones',
    values: FIB_LEVELS,
    palette: [
      '#0ea5e9',
      '#06b6d4',
      '#14b8a6',
      '#22d3ee',
      '#38bdf8',
      '#6366f1',
      '#8b5cf6',
    ],
  },
  {
    id: 'heatmap',
    name: 'Heatmap',
    description: 'Warm-to-cool zones with bold key levels',
    values: FIB_LEVELS,
    palette: [
      '#ef4444',
      '#f97316',
      '#f59e0b',
      '#eab308',
      '#84cc16',
      '#22c55e',
      '#14b8a6',
    ],
  },
  {
    id: 'monochrome',
    name: 'Monochrome',
    description: 'One color with alternating bands',
    values: FIB_LEVELS,
    palette: ['#64748b'],
  },
] as const;

export function fibPreset(id: string, drawing: DrawingLine): Partial<DrawingLine> {
  const preset = FIB_PRESETS.find((p) => p.id === id) ?? FIB_PRESETS[0];
  const config = getFibSettings(drawing);
  const levels = makeFibLevels(preset.values, [...preset.palette]);
  if (id === 'golden' || id === 'ote') {
    for (const level of levels) {
      level.fillVisible =
        id === 'golden'
          ? level.value === 0.618
          : level.value === 0.62 || level.value === 0.705;
      if (level.fillVisible) {
        level.fillOpacity = 0.22;
        level.fillColor = level.color;
        level.width = 1.5;
      }
      if (id === 'golden' && level.value === 0.618) {
        level.text = 'Golden pocket';
      }
      if (id === 'ote' && level.value === 0.705) {
        level.text = 'OTE';
      }
    }
  }

  return {
    width: id === 'minimal' ? 0.5 : 1,
    lineStyle: 'solid',
    opacity: 1,
    fibLevels: levels.map((l) => l.value),
    fibSettings: {
      ...config,
      levels,
      singleColor: id === 'monochrome',
      showLines: true,
      showFills: id !== 'minimal',
      showLabels: true,
      fillStyle:
        id === 'ocean' ? 'gradient' : id === 'monochrome' ? 'alternating' : 'solid',
      fillOpacity: id === 'heatmap' ? 0.2 : id === 'ocean' ? 0.16 : 0.08,
    },
    ...(id === 'monochrome' ? { color: '#64748b' } : {}),
  };
}

export function exportFibConfig(drawing: DrawingLine): string {
  return JSON.stringify(
    {
      format: 'opencharts-fibonacci',
      version: 1,
      color: drawing.color,
      width: drawing.width ?? 1,
      lineStyle: drawing.lineStyle ?? 'solid',
      opacity: drawing.opacity ?? 1,
      textColor: drawing.textColor,
      settings: getFibSettings(drawing),
    },
    null,
    2,
  );
}

/** Imports only style/configuration. Coordinates and object identity never move. */
export function importFibConfig(
  text: string,
  drawing: DrawingLine,
): Partial<DrawingLine> {
  const r = record(JSON.parse(text));
  if (r.format !== 'opencharts-fibonacci' || r.version !== 1) {
    throw new Error('Use a ZoneT Fibonacci configuration (version 1).');
  }
  const settings = record(r.settings);
  if (
    !Array.isArray(settings.levels) ||
    settings.levels.length > MAX_FIB_LEVELS ||
    settings.levels.some((item) => {
      const l = record(item);

      return typeof l.value !== 'number' || !Number.isFinite(l.value);
    })
  ) {
    throw new Error(`Provide up to ${MAX_FIB_LEVELS} levels with finite numeric ratios.`);
  }
  const fibSettings = normalizeFibSettings(settings, drawing);

  return {
    color: color(r.color, drawing.color),
    width: num(r.width, 1, 0.1, 10),
    lineStyle: choice(r.lineStyle, styles, 'solid'),
    opacity: num(r.opacity, 1, 0, 1),
    textColor: r.textColor === undefined ? undefined : color(r.textColor, drawing.color),
    fibSettings,
    fibLevels: fibSettings.levels.map((l) => l.value),
  };
}

export function parseFibRatios(text: string): number[] {
  const tokens = text.split(/[,;\s]+/).filter(Boolean);
  if (!tokens.length || tokens.length > MAX_FIB_LEVELS) {
    throw new Error(`Enter between 1 and ${MAX_FIB_LEVELS} ratios.`);
  }
  if (
    tokens.some((token) => !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?$/i.test(token))
  ) {
    throw new Error('Every ratio must be a number, such as 0.618 or 61.8%.');
  }
  const values = tokens.map((token) =>
    /%$/.test(token) ? Number(token.slice(0, -1)) / 100 : Number(token),
  );
  if (values.some((value) => !Number.isFinite(value))) {
    throw new Error('Every ratio must be a number, such as 0.618 or 61.8%.');
  }

  return values;
}
