import type { LineWidth } from 'lightweight-charts';

export type ChartType =
  'candles' | 'heikin-ashi' | 'line' | 'bubble' | 'footprint' | 'area' | 'bars';

export const CHART_TYPE_LABELS: Record<ChartType, string> = {
  candles: 'Candles',
  'heikin-ashi': 'Heikin Ashi',
  line: 'Line',
  bubble: 'Bubble',
  footprint: 'Footprint',
  area: 'Area',
  bars: 'Bars',
};

export function normalizeChartType(value: unknown): ChartType {
  return value === 'heikin-ashi' ||
    value === 'bubble' ||
    value === 'line' ||
    value === 'footprint' ||
    value === 'area' ||
    value === 'bars'
    ? value
    : 'candles';
}

export function normalizeChartLineWidth(value: unknown): LineWidth {
  const width = Number(value);

  return width === 1 || width === 2 || width === 3 || width === 4 ? width : 2;
}

export function getPriceScalePrecision(
  setting: string,
  instrumentPrecision: number,
): number {
  if (setting === 'auto') {
    return instrumentPrecision;
  }
  const precision = Number(setting);

  return Number.isInteger(precision) && precision >= 0 && precision <= 8
    ? precision
    : instrumentPrecision;
}
