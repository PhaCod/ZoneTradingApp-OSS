import type { DrawingLine, DrawingLineStyle } from '../../../pages/trading/constants.ts';
import { drawingVisibleOnTimeframe } from './drawingVisibility.ts';

export interface PositionStroke {
  visible: boolean;
  color: string;
  width: number;
  style: DrawingLineStyle;
  opacity: number;
}
export interface PositionSettings {
  version: 1;
  showFills: boolean;
  fillStyle: 'solid' | 'gradient';
  profitOpacity: number;
  lossOpacity: number;
  showBorders: boolean;
  borderOpacity: number;
  targetLine: PositionStroke;
  stopLine: PositionStroke;
  extendLeft: boolean;
  extendRight: boolean;
  showProgressFill: boolean;
  progressWidth: number;
  progressOpacity: number;
  statsVisibility: 'selected' | 'hover' | 'always' | 'off';
  statsFormat: 'full' | 'compact' | 'minimal';
  labelPosition: 'center' | 'left' | 'right' | 'outside-right';
  fontSize: number;
  fontFamily: 'Arial' | 'monospace' | 'serif';
  bold: boolean;
  textColor: string;
  labelBackground: boolean;
  labelOpacity: number;
  labelBorder: boolean;
  labelRadius: number;
  labelPadding: number;
  labelOffsetX: number;
  labelOffsetY: number;
  showPrice: boolean;
  showPercent: boolean;
  showTicks: boolean;
  showCash: boolean;
  showQuantity: boolean;
  showRiskReward: boolean;
  showBalance: boolean;
  showPnl: boolean;
  showStatus: boolean;
  targetLabel: string;
  stopLabel: string;
  entryLabel: string;
  axisLabels: 'off' | 'selected' | 'always';
  restrictTimeframes: boolean;
  timeframes: string[];
}

const record = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const num = (v: unknown, fallback: number, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v)
    ? Math.max(min, Math.min(max, v))
    : fallback;
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
const color = (v: unknown, fallback: string) =>
  typeof v === 'string' && /^#[a-f0-9]{6}$/i.test(v) ? v : fallback;

function choice<T extends string>(v: unknown, values: readonly T[], fallback: T): T {
  return values.includes(v as T) ? (v as T) : fallback;
}

export function getPositionSettings(
  drawing: DrawingLine,
  accent = '#089981',
): PositionSettings {
  const s = record(drawing.positionSettings);
  const stroke = (value: unknown, fallback: string): PositionStroke => {
    const r = record(value);

    return {
      visible: bool(r.visible, true),
      color: color(r.color, fallback),
      width: num(r.width, 1, 0.1, 10),
      style: choice(r.style, ['solid', 'dashed', 'dotted', 'dash-dot'], 'solid'),
      opacity: num(r.opacity, 1, 0, 1),
    };
  };

  return {
    version: 1,
    showFills: bool(s.showFills, true),
    fillStyle: choice(s.fillStyle, ['solid', 'gradient'], 'solid'),
    profitOpacity: num(s.profitOpacity, drawing.positionFillOpacity ?? 0.16, 0, 1),
    lossOpacity: num(s.lossOpacity, drawing.positionFillOpacity ?? 0.16, 0, 1),
    showBorders: bool(s.showBorders, true),
    borderOpacity: num(s.borderOpacity, 0.35, 0, 1),
    targetLine: stroke(s.targetLine, drawing.profitColor ?? accent),
    stopLine: stroke(s.stopLine, drawing.lossColor ?? '#f23645'),
    extendLeft: bool(s.extendLeft, false),
    extendRight: bool(s.extendRight, false),
    showProgressFill: bool(s.showProgressFill, false),
    progressWidth: num(s.progressWidth, 1, 0.1, 10),
    progressOpacity: num(s.progressOpacity, 0.8, 0, 1),
    statsVisibility: choice(
      s.statsVisibility,
      ['selected', 'hover', 'always', 'off'],
      drawing.showPositionStats === false ? 'off' : 'selected',
    ),
    statsFormat: choice(s.statsFormat, ['full', 'compact', 'minimal'], 'full'),
    labelPosition: choice(
      s.labelPosition,
      ['center', 'left', 'right', 'outside-right'],
      'center',
    ),
    fontSize: num(s.fontSize, drawing.fontSize ?? 11, 6, 32),
    fontFamily: choice(s.fontFamily, ['Arial', 'monospace', 'serif'], 'Arial'),
    bold: bool(s.bold, false),
    textColor: color(s.textColor, drawing.textColor ?? '#ffffff'),
    labelBackground: bool(s.labelBackground, true),
    labelOpacity: num(s.labelOpacity, 0.95, 0, 1),
    labelBorder: bool(s.labelBorder, false),
    labelRadius: num(s.labelRadius, 4, 0, 16),
    labelPadding: num(s.labelPadding, 6, 0, 20),
    labelOffsetX: num(s.labelOffsetX, 0, -500, 500),
    labelOffsetY: num(s.labelOffsetY, 0, -500, 500),
    showPrice: bool(s.showPrice, true),
    showPercent: bool(s.showPercent, true),
    showTicks: bool(s.showTicks, false),
    showCash: bool(s.showCash, true),
    showQuantity: bool(s.showQuantity, true),
    showRiskReward: bool(s.showRiskReward, true),
    showBalance: bool(s.showBalance, false),
    showPnl: bool(s.showPnl, true),
    showStatus: bool(s.showStatus, true),
    targetLabel:
      typeof s.targetLabel === 'string' ? s.targetLabel.slice(0, 100) : 'Target',
    stopLabel: typeof s.stopLabel === 'string' ? s.stopLabel.slice(0, 100) : 'Stop',
    entryLabel:
      typeof s.entryLabel === 'string'
        ? s.entryLabel.slice(0, 100)
        : drawing.side === 'short'
          ? 'Short'
          : 'Long',
    axisLabels: choice(
      s.axisLabels,
      ['off', 'selected', 'always'],
      drawing.showPositionPrices === false ? 'off' : 'selected',
    ),
    restrictTimeframes: bool(s.restrictTimeframes, drawing.visibility === 'tf'),
    timeframes: Array.isArray(s.timeframes)
      ? [...new Set(s.timeframes.filter((v): v is string => typeof v === 'string'))]
      : drawing.visibility === 'tf' && drawing.createdTf
        ? [drawing.createdTf]
        : [],
  };
}

export function positionVisibleOnTimeframe(
  drawing: DrawingLine,
  timeframe: string,
): boolean {
  if (drawing.type !== 'position') {
    return true;
  }
  if (drawing.visibleTimeframes !== undefined) {
    return drawingVisibleOnTimeframe(drawing, timeframe);
  }
  const s = getPositionSettings(drawing);

  return !s.restrictTimeframes || s.timeframes.includes(timeframe);
}

export const POSITION_PRESETS = [
  {
    id: 'classic',
    label: 'Classic',
    description: 'Green and red zones with clear performance labels',
    profit: '#089981',
    loss: '#f23645',
    entry: '#787b86',
    opacity: 0.16,
    fill: 'solid',
  },
  {
    id: 'minimal',
    label: 'Minimal',
    description: 'Fine outlines, light zones and compact labels',
    profit: '#26a69a',
    loss: '#ef5350',
    entry: '#64748b',
    opacity: 0.06,
    fill: 'solid',
  },
  {
    id: 'gradient',
    label: 'Soft gradient',
    description: 'Faded zones, softer borders and full statistics',
    profit: '#10b981',
    loss: '#f43f5e',
    entry: '#94a3b8',
    opacity: 0.24,
    fill: 'gradient',
  },
  {
    id: 'ocean',
    label: 'Ocean',
    description: 'Blue reward zone with a warm coral stop',
    profit: '#0ea5e9',
    loss: '#fb7185',
    entry: '#64748b',
    opacity: 0.18,
    fill: 'gradient',
  },
  {
    id: 'outline',
    label: 'Outline',
    description: 'No background fill, just levels and labels',
    profit: '#089981',
    loss: '#f23645',
    entry: '#787b86',
    opacity: 0,
    fill: 'solid',
  },
  {
    id: 'mono',
    label: 'Monochrome',
    description: 'Subdued slate zones and contrasting borders',
    profit: '#475569',
    loss: '#94a3b8',
    entry: '#64748b',
    opacity: 0.12,
    fill: 'solid',
  },
] as const;

export function positionPreset(id: string, drawing: DrawingLine): Partial<DrawingLine> {
  const p = POSITION_PRESETS.find((v) => v.id === id) ?? POSITION_PRESETS[0];
  const s = getPositionSettings(drawing);

  return {
    profitColor: p.profit,
    lossColor: p.loss,
    color: p.entry,
    width: 1,
    lineStyle: 'dashed',
    opacity: 1,
    showPositionStats: true,
    positionSettings: {
      ...s,
      showFills: id !== 'outline',
      fillStyle: p.fill,
      profitOpacity: p.opacity,
      lossOpacity: p.opacity,
      showBorders: true,
      targetLine: { ...s.targetLine, visible: true, color: p.profit, width: 1 },
      stopLine: { ...s.stopLine, visible: true, color: p.loss, width: 1 },
      statsFormat: id === 'minimal' || id === 'outline' ? 'compact' : 'full',
      labelBackground: true,
      labelOpacity: 0.95,
    },
  };
}

export function exportPositionStyle(d: DrawingLine): string {
  const settings = getPositionSettings(d);
  settings.restrictTimeframes = false;
  settings.timeframes = [];

  return JSON.stringify(
    {
      format: 'opencharts-position-style',
      version: 1,
      settings,
      color: d.color,
      profitColor: d.profitColor,
      lossColor: d.lossColor,
      width: d.width ?? 1,
      lineStyle: d.lineStyle ?? 'dashed',
      opacity: d.opacity ?? 1,
      showPositionStats: d.showPositionStats !== false,
      showPositionPriceLine: d.showPositionPriceLine !== false,
      positionPriceLineColor: d.positionPriceLineColor ?? '#94a3b8',
      positionPriceLineStyle: d.positionPriceLineStyle ?? 'dashed',
    },
    null,
    2,
  );
}
export function importPositionStyle(text: string, d: DrawingLine): Partial<DrawingLine> {
  const r = record(JSON.parse(text));
  if (
    r.format !== 'opencharts-position-style' ||
    r.version !== 1 ||
    record(r.settings).version !== 1
  ) {
    throw new Error('Use a ZoneT position style (version 1).');
  }
  const patch: Partial<DrawingLine> = {
    color: color(r.color, d.color),
    profitColor: color(r.profitColor, d.profitColor ?? '#089981'),
    lossColor: color(r.lossColor, d.lossColor ?? '#f23645'),
    width: num(r.width, 1, 0.1, 10),
    lineStyle: choice<DrawingLineStyle>(
      r.lineStyle,
      ['solid', 'dashed', 'dotted', 'dash-dot'],
      'dashed',
    ),
    opacity: num(r.opacity, 1, 0, 1),
    showPositionStats: bool(r.showPositionStats, true),
    showPositionPriceLine: bool(r.showPositionPriceLine, true),
    positionPriceLineColor: color(r.positionPriceLineColor, '#94a3b8'),
    positionPriceLineStyle: choice<DrawingLineStyle>(
      r.positionPriceLineStyle,
      ['solid', 'dashed', 'dotted', 'dash-dot'],
      'dashed',
    ),
  };
  const settings = getPositionSettings({
    ...d,
    ...patch,
    positionSettings: r.settings as unknown as PositionSettings,
  });
  settings.restrictTimeframes = false;
  settings.timeframes = [];

  return { ...patch, positionSettings: settings };
}
