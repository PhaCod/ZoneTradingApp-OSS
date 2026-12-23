import type { mergeChartColors } from '../constants.ts';
import type { createPriceVariants } from '../priceVariants.ts';
import type { ChartPreferences } from '../../../hooks/useChartPreferences.ts';
import type { IChartApi, ISeriesApi, Range, Time } from 'lightweight-charts';
import type { Dispatch, SetStateAction } from 'react';
import type { DrawingToolsManager } from '../../../lib/chart-plugins/drawing-tools/manager.ts';
import type { ChartType } from '../chartTypes.ts';
import type { RefObject } from 'react';

export interface Options {
  candleSeriesRef: RefObject<ISeriesApi<'Candlestick'> | null>;
  lineSeriesRef: RefObject<ISeriesApi<'Line'> | null>;
  priceScaleDigits: number;
  priceOffset: number;
  drawingManagerRef: RefObject<DrawingToolsManager | null>;
  chartEpoch: number;
  chartRef: RefObject<IChartApi | null>;
  colors: ReturnType<typeof mergeChartColors>;
  displayTimeZone: string;
  timeframe:
    | '1s'
    | '5s'
    | '15s'
    | '30s'
    | '1m'
    | '2m'
    | '3m'
    | '4m'
    | '5m'
    | '6m'
    | '10m'
    | '12m'
    | '15m'
    | '20m'
    | '30m'
    | '1h'
    | '2h'
    | '3h'
    | '4h'
    | '6h'
    | '8h'
    | '12h'
    | '1d'
    | '1w';
  chartPrefs: ChartPreferences;
  setCrosshairTimeLabel: Dispatch<SetStateAction<{ x: number; time: Time } | null>>;
  selectedSymbol: string;
  pluginCrosshair: { vertVisible: boolean; horzVisible: boolean };
  chartType: ChartType;
  priceVariantsRef: RefObject<ReturnType<typeof createPriceVariants> | null>;
  priceForScaleRef: RefObject<number | null>;
  volumeSeriesRef: RefObject<ISeriesApi<'Histogram'> | null>;
  isReplaying: boolean;
  replayRangeBeforeTimeframeRef: RefObject<Range<Time> | null>;
  timeframeRef: RefObject<
    | '1s'
    | '5s'
    | '15s'
    | '30s'
    | '1m'
    | '2m'
    | '3m'
    | '4m'
    | '5m'
    | '6m'
    | '10m'
    | '12m'
    | '15m'
    | '20m'
    | '30m'
    | '1h'
    | '2h'
    | '3h'
    | '4h'
    | '6h'
    | '8h'
    | '12h'
    | '1d'
    | '1w'
  >;
  timeframeResetPendingRef: RefObject<boolean>;
  extendTimeScaleRef: RefObject<boolean>;
  handleResetView: () => void;
}
