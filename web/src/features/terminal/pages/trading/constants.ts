import type { FibSettings } from '../../lib/chart-plugins/drawing-tools/fibonacci.ts';
import type { PositionSettings } from '../../lib/chart-plugins/drawing-tools/positionSettings.ts';
import type { RectangleSettings } from '../../lib/chart-plugins/drawing-tools/rectangleSettings.ts';
// ── Trading Page Constants ────────────────────────────────────────────────────

export { TIMEFRAMES, type Timeframe } from '../../../../shared/types/market.ts';
import type { Timeframe } from '../../../../shared/types/market.ts';

export const QUICK_TIMEFRAMES = [
  '1s',
  '5s',
  '15s',
  '30s',
  '1m',
  '5m',
  '15m',
  '30m',
  '1h',
  '4h',
  '1d',
  '1w',
] as const;

/**
 * Master switch for session replay (HUD + scrubber).
 */
export const REPLAY_ENABLED = true;

/**
 * Theme palettes. Candle bodies default to the chart background (hollow
 * candles) with accent borders/wicks; `up`/`down` remain the semantic
 * direction colors for positions, volume, line charts and price labels.
 */
export const CHART_COLORS = {
  dark: {
    background: '#0b0e14',
    text: '#9298a5',
    grid: '#151923',
    crosshair: '#555c68',
    up: '#17b890',
    down: '#f0697c',
    bodyUp: '#0b0e14',
    bodyDown: '#0b0e14',
    borderUp: '#17b890',
    borderDown: '#f0697c',
    volumeUp: 'rgba(23, 184, 144, 0.18)',
    volumeDown: 'rgba(240, 105, 124, 0.18)',
    bidLine: '#17b890',
    askLine: '#f0697c',
    bidLabelBg: '#17b890',
    askLabelBg: '#f0697c',
    watermark: 'rgba(255, 255, 255, 0.03)',
    lastPriceUp: '#17b890',
    lastPriceDown: '#f0697c',
    orderLine: '#f0b90b',
    positionLong: '#17b890',
    positionShort: '#f0697c',
    tpLine: '#17b890',
    slLine: '#f0697c',
  },
  light: {
    background: '#ffffff',
    text: '#5d6068',
    grid: '#f0f2f5',
    crosshair: '#999',
    up: '#0f9d7a',
    down: '#e0485e',
    bodyUp: '#ffffff',
    bodyDown: '#ffffff',
    borderUp: '#0f9d7a',
    borderDown: '#e0485e',
    volumeUp: 'rgba(15, 157, 122, 0.25)',
    volumeDown: 'rgba(224, 72, 94, 0.25)',
    bidLine: '#0f9d7a',
    askLine: '#e0485e',
    bidLabelBg: '#0f9d7a',
    askLabelBg: '#e0485e',
    watermark: 'rgba(0, 0, 0, 0.03)',
    lastPriceUp: '#0f9d7a',
    lastPriceDown: '#e0485e',
    orderLine: '#f0b90b',
    positionLong: '#0f9d7a',
    positionShort: '#e0485e',
    tpLine: '#0f9d7a',
    slLine: '#e0485e',
  },
};

export type ChartColors = (typeof CHART_COLORS)['dark'];

/**
 * Per-user color overrides (Chart Settings → Colors). Empty string = use the
 * theme default. Keys map 1:1 onto `ChartColors` fields via COLOR_OVERRIDE_MAP.
 */
export interface ChartColorOverrides {
  colorBackground: string;
  colorGrid: string;
  colorScaleText: string;
  colorCrosshair: string;
  colorBidLine: string;
  colorAskLine: string;
  colorPositionLong: string;
  colorPositionShort: string;
  colorOrderLine: string;
  colorTpLine: string;
  colorSlLine: string;
  /** Candle body colors; empty = hollow (chart background). A set color also
   * becomes the semantic up/down color, as before. */
  candleUpColor: string;
  candleDownColor: string;
  candleUpBorderColor: string;
  candleDownBorderColor: string;
}

const COLOR_OVERRIDE_MAP: ReadonlyArray<[keyof ChartColorOverrides, keyof ChartColors]> =
  [
    ['colorBackground', 'background'],
    ['colorGrid', 'grid'],
    ['colorScaleText', 'text'],
    ['colorCrosshair', 'crosshair'],
    ['colorBidLine', 'bidLine'],
    ['colorAskLine', 'askLine'],
    ['colorPositionLong', 'positionLong'],
    ['colorPositionShort', 'positionShort'],
    ['colorOrderLine', 'orderLine'],
    ['colorTpLine', 'tpLine'],
    ['colorSlLine', 'slLine'],
    ['candleUpColor', 'up'],
    ['candleDownColor', 'down'],
    ['candleUpBorderColor', 'borderUp'],
    ['candleDownBorderColor', 'borderDown'],
  ];

/** Theme colors with the user's non-empty overrides applied on top. */
export function hexToHsl(hex: string): string | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!match) {
    return null;
  }
  const value = match[1];
  if (!value) {
    return null;
  }
  const r = parseInt(value.slice(0, 2), 16) / 255;
  const g = parseInt(value.slice(2, 4), 16) / 255;
  const b = parseInt(value.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (delta !== 0) {
    s = delta / (1 - Math.abs(2 * l - 1));
    if (max === r) {
      h = ((g - b) / delta) % 6;
    } else if (max === g) {
      h = (b - r) / delta + 2;
    } else {
      h = (r - g) / delta + 4;
    }
    h *= 60;
    if (h < 0) {
      h += 360;
    }
  }

  return `${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
}

function hexToRgba(hex: string, alpha: number): string | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!match) {
    return null;
  }
  const value = match[1];
  if (!value) {
    return null;
  }
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);

  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function mergeChartColors(
  theme: ChartColors,
  overrides: ChartColorOverrides,
  accentColor = '',
): ChartColors {
  const merged = { ...theme };
  if (accentColor && hexToHsl(accentColor)) {
    merged.up = accentColor;
    merged.borderUp = accentColor;
    merged.bidLine = accentColor;
    merged.bidLabelBg = accentColor;
    merged.lastPriceUp = accentColor;
    merged.positionLong = accentColor;
    merged.tpLine = accentColor;
    const volumeOpacity = Number(/,\s*([\d.]+)\s*\)$/.exec(theme.volumeUp)?.[1] ?? 0.18);
    merged.volumeUp = hexToRgba(accentColor, volumeOpacity) ?? theme.volumeUp;
  }
  for (const [overrideKey, themeKey] of COLOR_OVERRIDE_MAP) {
    const value = overrides[overrideKey];
    if (value) {
      merged[themeKey] = value;
    }
  }
  // An explicit body color keeps its previous meaning (it also drives the
  // semantic up/down color); otherwise bodies follow the effective background.
  merged.bodyUp = overrides.candleUpColor || merged.background;
  merged.bodyDown = overrides.candleDownColor || merged.background;

  return merged;
}

/**
 * Armable tools. Some are placement-only aliases that commit a different stored
 * `type`: "ray"/"extended" store a "trendline" with extend flags;
 * "long-position"/"short-position" store a "position" with `side`; "measure"
 * stores a trendline with measurement-specific display settings.
 */
export type ElliottPattern =
  'impulse' | 'correction' | 'triangle' | 'double-combo' | 'triple-combo';
export type ElliottTool = `elliott-${ElliottPattern}`;
/** Fixed-pivot chart patterns placed and edited through the Path tool. */
export type ChartPathPattern =
  | 'head-and-shoulders'
  | 'xabcd'
  | 'cypher'
  | 'abcd'
  | 'triangle-pattern'
  | 'three-drives';

/** Path variants: a closed polyline and freehand brush/highlighter strokes. */
export type PathKind = 'polyline' | 'brush' | 'highlighter';

/**
 * Geometry-defined tools (see chart-plugins/drawing-tools/extraTools.ts). Each is
 * stored under its own type and uses the shared time/price anchor fields.
 */
export type ExtraDrawingType =
  | 'info-line'
  | 'trend-angle'
  | 'horizontal-ray'
  | 'cross-line'
  | 'flat-top-bottom'
  | 'disjoint-channel'
  | 'regression-trend'
  | 'pitchfork'
  | 'schiff-pitchfork'
  | 'modified-schiff-pitchfork'
  | 'inside-pitchfork'
  | 'fib-channel'
  | 'fib-time-zone'
  | 'fib-speed-fan'
  | 'fib-circles'
  | 'fib-arcs'
  | 'fib-spiral'
  | 'fib-wedge'
  | 'gann-box'
  | 'gann-square'
  | 'gann-fan'
  | 'cyclic-lines'
  | 'time-cycles'
  | 'sine-line'
  | 'date-range'
  | 'price-range'
  | 'date-price-range'
  | 'forecast'
  | 'projection'
  | 'bars-pattern'
  | 'anchored-vwap'
  | 'fixed-range-volume-profile'
  | 'anchored-volume-profile'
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
  | 'comment';

export type DrawingTool =
  | ElliottTool
  | ChartPathPattern
  | PathKind
  | ExtraDrawingType
  | 'none'
  | 'trendline'
  | 'horizontal'
  | 'fibonacci'
  | 'rectangle'
  | 'vertical'
  | 'ray'
  | 'extended'
  | 'channel'
  | 'text'
  | 'note'
  | 'price-note'
  | 'fibextension'
  | 'ellipse'
  | 'arrow'
  | 'triangle'
  | 'position'
  | 'long-position'
  | 'short-position'
  | 'measure'
  | 'path';

/** Stored drawing kinds (excludes placement-only aliases). */
export type DrawingType = Exclude<
  DrawingTool,
  | 'none'
  | 'ray'
  | 'extended'
  | 'long-position'
  | 'short-position'
  | 'measure'
  | ElliottTool
  | ChartPathPattern
  | PathKind
>;

export type DrawingLineStyle = 'solid' | 'dashed' | 'dotted' | 'dash-dot';

/** Magnet snapping mode: off, weak (snap within a few px), or strong (always). */
export type MagnetMode = 'none' | 'weak' | 'strong';

export type CandleAnchorField = 'high' | 'low' | 'open' | 'close';
/** Captured candle provenance; prices and source coordinates remain immutable on TF changes. */
export interface CandleAnchor {
  time: number;
  endTime: number;
  price: number;
  value: number;
  field: CandleAnchorField;
}
export interface DrawingPoint {
  time: number;
  price: number;
  candleAnchor?: CandleAnchor;
}

export interface DrawingLine {
  id: string;
  type: DrawingType;
  price: number;
  price2?: number;
  time?: number;
  time2?: number;
  /** Third anchor — channel offset or trend-based Fibonacci projection origin. */
  price3?: number;
  time3?: number;
  pathPoints?: DrawingPoint[];
  candleAnchors?: Partial<Record<'time' | 'time2' | 'time3', CandleAnchor>>;
  /** Elliott waves reuse Path anchors and editing; labels follow these pivots. */
  elliottPattern?: ElliottPattern;
  /** Chart patterns share Path placement, anchors and editing. */
  pathPattern?: ChartPathPattern;
  /** Polyline closes and fills the path; brush/highlighter are freehand. */
  pathKind?: PathKind;
  showPatternLabels?: boolean;
  showNeckline?: boolean;
  showWaveLabels?: boolean;
  color: string;
  // v2 style/behavior fields — all optional so v1 drawings load unchanged
  /** Line width in px (default 2). */
  width?: number;
  /** Assistant-created fractional widths opt into canvas subpixel rendering. */
  subpixelWidth?: boolean;
  lineStyle?: DrawingLineStyle;
  /** Locked drawings can be selected but not moved or resized. */
  locked?: boolean;
  /** Trendline only: extend the line to the pane edges. */
  extendLeft?: boolean;
  extendRight?: boolean;
  /** Project to the latest visible candle plus N logical bars, retaining anchors. */
  extendFromCurrent?: boolean;
  extendBars?: number;
  /** Hidden drawings stay in the object tree but don't render or hit-test. */
  hidden?: boolean;
  /** Render order — higher draws on top. Defaults to creation order. */
  zIndex?: number;
  /** Timeframe the drawing was created on (used by visibility "tf"). */
  createdTf?: string;
  /** "all" (default) shows on every timeframe; "tf" only on createdTf. */
  visibility?: 'all' | 'tf';
  /** null = all timeframes, [] = none; absent retains legacy visibility rules. */
  visibleTimeframes?: string[] | null;
  // ── Styling depth (Tier 4) ──
  /** Fill colour for shapes / channel / fib bands (defaults to `color`). */
  fillColor?: string;
  /** Fill opacity 0–1 (defaults per drawing kind). */
  fillOpacity?: number;
  /** Arrowheads on line ends (trendline / arrow). */
  arrowStart?: boolean;
  arrowEnd?: boolean;
  /** TradingView-style measurement line and readout options. */
  measure?: boolean;
  measureSettings?: {
    lineColor?: string;
    showBackground?: boolean;
    backgroundColor?: string;
    backgroundOpacity?: number;
    showHorizontal?: boolean;
    showVertical?: boolean;
    showArrows?: boolean;
    arrowColor?: string;
  };
  noteSettings?: {
    backgroundColor?: string;
    backgroundOpacity?: number;
    textColor?: string;
    lineColor?: string;
    lineWidth?: number;
    showLine?: boolean;
    showBorder?: boolean;
    borderColor?: string;
    borderWidth?: number;
    padding?: number;
    textAlign?: 'left' | 'center' | 'right';
    connectorX?: number;
    connectorY?: number;
    decimalPlaces?: number;
    offsetX?: number;
    offsetY?: number;
  };
  /** Text content + size for text/callout drawings and attachable labels. */
  text?: string;
  fontSize?: number;
  textColor?: string;
  textAlign?: 'left' | 'center' | 'right';
  textPosition?: 'above' | 'middle' | 'below';
  textAlongLine?: boolean;
  textOffsetX?: number;
  textOffsetY?: number;
  fontFamily?: 'Arial' | 'monospace' | 'serif';
  underline?: boolean;
  opacity?: number;
  /** Bold / italic styling for text drawings. */
  bold?: boolean;
  italic?: boolean;
  /** Optional text-box background (text drawings). */
  textBg?: boolean;
  textBgColor?: string;
  /** Optional text-box border (text drawings). */
  textBorder?: boolean;
  textBorderColor?: string;
  /** Custom fibonacci levels (fractions); defaults applied when absent. */
  fibLevels?: number[];
  /** Rich retracement styling; numeric fibLevels remains backwards compatible. */
  fibSettings?: FibSettings;
  // ── Position tool (long/short risk-reward) ──
  side?: 'long' | 'short';
  /** Stop-loss price (position tool). */
  stopPrice?: number;
  /** Take-profit price (position tool). */
  targetPrice?: number;
  /** % of account equity risked — drives size/$ readout (default 1). */
  riskPct?: number;
  /** Position tool inputs; account size defaults to the active account equity. */
  accountSize?: number;
  lotSize?: number;
  leverage?: number;
  tickSize?: number;
  stopMode?: 'price' | 'ticks' | 'percent';
  targetMode?: 'price' | 'ticks' | 'percent';
  riskMode?: 'percent' | 'cash' | 'quantity';
  riskAmount?: number;
  quantity?: number;
  pointValue?: number;
  quantityStep?: number;
  quantityPrecision?: number;
  commissionPerLot?: number;
  slippageTicks?: number;
  lockRiskReward?: boolean;
  rewardRiskRatio?: number;
  rectangleSettings?: RectangleSettings;
  /**
   * Geometry-tool options (extra-tools/settings). Plain JSON read through each
   * tool's defineToolOptions accessor; unknown keys are preserved.
   */
  toolOptions?: Record<string, unknown>;
  positionSettings?: PositionSettings;
  pricePrecision?: number;
  /** Position tool display and style options. */
  showPositionPrices?: boolean;
  showPositionStats?: boolean;
  profitColor?: string;
  lossColor?: string;
  positionFillOpacity?: number;
  showPositionPriceLine?: boolean;
  positionPriceLineColor?: string;
  positionPriceLineStyle?: DrawingLineStyle;
  // ── Price alerts on lines ──
  /** When set, the platform alerts when price crosses this line. */
  alertEnabled?: boolean;
  alertMessage?: string;
}

/** Swatch palette for the floating drawing toolbar (TradingView-style). */
export const DRAWING_COLORS = [
  '#2196F3',
  '#f0b90b',
  '#0ecb81',
  '#f6465d',
  '#9c27b0',
  '#ff9800',
  '#787b86',
  '#ffffff',
] as const;

export const DRAWING_WIDTHS = [0.5, 1, 2, 3, 4] as const;

/** Timeframe interval in milliseconds */
export const TF_INTERVAL_MS: Record<Timeframe, number> = {
  '1s': 1_000,
  '5s': 5_000,
  '15s': 15_000,
  '30s': 30_000,
  '1m': 60_000,
  '2m': 2 * 60_000,
  '3m': 3 * 60_000,
  '4m': 4 * 60_000,
  '5m': 5 * 60_000,
  '6m': 6 * 60_000,
  '10m': 10 * 60_000,
  '12m': 12 * 60_000,
  '15m': 15 * 60_000,
  '20m': 20 * 60_000,
  '30m': 30 * 60_000,
  '1h': 60 * 60_000,
  '2h': 2 * 60 * 60_000,
  '3h': 3 * 60 * 60_000,
  '4h': 4 * 60 * 60_000,
  '6h': 6 * 60 * 60_000,
  '8h': 8 * 60 * 60_000,
  '12h': 12 * 60 * 60_000,
  '1d': 24 * 60 * 60_000,
  '1w': 7 * 24 * 60 * 60_000,
};

export const KNOWN_CURRENCIES = [
  'EUR',
  'USD',
  'GBP',
  'JPY',
  'AUD',
  'NZD',
  'CAD',
  'CHF',
  'CNY',
  'HKD',
  'SGD',
  'SEK',
  'NOK',
  'MXN',
  'ZAR',
  'TRY',
  'PLN',
  'CZK',
  'HUF',
  'DKK',
];

export type NewsLineStyle = 'solid' | 'dashed' | 'dotted';

export interface NewsOverlayConfig {
  enabled: boolean;
  /** High-impact line color (kept under its original name for saved configs). */
  lineColor: string;
  mediumColor: string;
  lowColor: string;
  lineStyle: NewsLineStyle;
  lineWidth: number;
  /** Line opacity, 10–100 percent. */
  lineOpacity: number;
  showMarkers: boolean;
  /** Vertical event lines; off by default so only the time-axis markers show. */
  showLines: boolean;
  showPast: boolean;
  showFuture: boolean;
  showHigh: boolean;
  showMedium: boolean;
  showLow: boolean;
}

export const NEWS_LINE_STYLES: readonly NewsLineStyle[] = ['solid', 'dashed', 'dotted'];
export const NEWS_LINE_WIDTH_MIN = 0.1;
export const NEWS_LINE_WIDTH_MAX = 10;
export const NEWS_LINE_OPACITIES = [25, 50, 75, 100] as const;

export const DEFAULT_NEWS_OVERLAY_CONFIG: NewsOverlayConfig = {
  enabled: true,
  lineColor: '#ef4444',
  mediumColor: '#f59e0b',
  lowColor: '#6b7280',
  lineStyle: 'dashed',
  lineWidth: 1,
  lineOpacity: 50,
  showMarkers: true,
  showLines: false,
  showPast: true,
  showFuture: true,
  showHigh: true,
  showMedium: false,
  showLow: false,
};

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** Merge a stored (possibly legacy or partial) config with safe defaults. */
export function normalizeNewsOverlayConfig(raw: unknown): NewsOverlayConfig {
  const d = DEFAULT_NEWS_OVERLAY_CONFIG;
  if (!raw || typeof raw !== 'object') {
    return { ...d };
  }
  const v = raw as Partial<Record<keyof NewsOverlayConfig, unknown>>;
  const bool = (value: unknown, fallback: boolean) =>
    typeof value === 'boolean' ? value : fallback;
  const color = (value: unknown, fallback: string) =>
    typeof value === 'string' && HEX_COLOR.test(value) ? value : fallback;
  const number = (
    value: unknown,
    fallback: number,
    min: number,
    max: number,
    precision = 1,
  ) =>
    typeof value === 'number' && Number.isFinite(value)
      ? Math.min(max, Math.max(min, Math.round(value / precision) * precision))
      : fallback;

  return {
    enabled: bool(v.enabled, d.enabled),
    lineColor: color(v.lineColor, d.lineColor),
    mediumColor: color(v.mediumColor, d.mediumColor),
    lowColor: color(v.lowColor, d.lowColor),
    lineStyle: NEWS_LINE_STYLES.includes(v.lineStyle as NewsLineStyle)
      ? (v.lineStyle as NewsLineStyle)
      : d.lineStyle,
    lineWidth: Number(
      number(
        v.lineWidth,
        d.lineWidth,
        NEWS_LINE_WIDTH_MIN,
        NEWS_LINE_WIDTH_MAX,
        0.1,
      ).toFixed(1),
    ),
    lineOpacity: number(v.lineOpacity, d.lineOpacity, 10, 100),
    showMarkers: bool(v.showMarkers, d.showMarkers),
    showLines: bool(v.showLines, d.showLines),
    showPast: bool(v.showPast, d.showPast),
    showFuture: bool(v.showFuture, d.showFuture),
    showHigh: bool(v.showHigh, d.showHigh),
    showMedium: bool(v.showMedium, d.showMedium),
    showLow: bool(v.showLow, d.showLow),
  };
}

export interface EconomicEvent {
  time: string;
  currency: string;
  impact: 'low' | 'medium' | 'high';
  event: string;
  forecast?: string;
  previous?: string;
  actual?: string;
}

export const MOCK_EVENTS: EconomicEvent[] = [
  {
    time: '08:30',
    currency: 'USD',
    impact: 'high',
    event: 'Non-Farm Payrolls',
    forecast: '180K',
    previous: '175K',
  },
  {
    time: '10:00',
    currency: 'USD',
    impact: 'medium',
    event: 'ISM Manufacturing PMI',
    forecast: '49.8',
    previous: '49.2',
  },
  {
    time: '14:00',
    currency: 'EUR',
    impact: 'high',
    event: 'ECB Interest Rate Decision',
    forecast: '4.50%',
    previous: '4.50%',
  },
  {
    time: '08:00',
    currency: 'GBP',
    impact: 'medium',
    event: 'GDP m/m',
    forecast: '0.2%',
    previous: '0.1%',
  },
  {
    time: '21:30',
    currency: 'JPY',
    impact: 'low',
    event: 'Unemployment Rate',
    forecast: '2.5%',
    previous: '2.5%',
  },
  { time: '15:30', currency: 'USD', impact: 'high', event: 'FOMC Statement' },
  {
    time: '02:00',
    currency: 'CNY',
    impact: 'medium',
    event: 'CPI y/y',
    forecast: '0.3%',
    previous: '0.2%',
  },
];

export interface NewsItem {
  time: string;
  title: string;
  source: string;
  impact: 'bullish' | 'bearish' | 'neutral';
}

export const MOCK_NEWS: NewsItem[] = [
  {
    time: '2m ago',
    title: 'Fed signals potential rate cut in September meeting',
    source: 'Reuters',
    impact: 'bullish',
  },
  {
    time: '15m ago',
    title: 'EUR/USD breaks above key resistance at 1.0950',
    source: 'FXStreet',
    impact: 'bullish',
  },
  {
    time: '32m ago',
    title: 'Oil prices surge on OPEC+ production cut extension',
    source: 'Bloomberg',
    impact: 'neutral',
  },
  {
    time: '1h ago',
    title: 'Bank of Japan maintains ultra-loose monetary policy',
    source: 'Nikkei',
    impact: 'bearish',
  },
  {
    time: '2h ago',
    title: 'US Treasury yields climb ahead of jobs data',
    source: 'CNBC',
    impact: 'bearish',
  },
  {
    time: '3h ago',
    title: 'Gold hits record high amid geopolitical tensions',
    source: 'Reuters',
    impact: 'bullish',
  },
];
