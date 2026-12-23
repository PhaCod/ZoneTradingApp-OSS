import type { IndicatorType } from '../../../lib/indicators.ts';
import type { ChartType } from '../chartTypes.ts';
import type { Timeframe } from '../constants.ts';

export type ChartSlot = {
  id: string;
  symbol: string;
  timeframe: Timeframe;
  chartType: ChartType;
  previousChartType?: Exclude<ChartType, 'footprint'>;
  replay: boolean;
  indicators: IndicatorType[];
  presetId?: string;
};

export type ChartRange = { start: number; end: number; scope: string };

export type LayoutTracks = { columns: number[]; rows: number[]; mobileRows?: number[] };
