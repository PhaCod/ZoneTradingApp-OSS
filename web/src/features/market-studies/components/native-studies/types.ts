import type { CandlestickData, IChartApi, ISeriesApi, Time } from 'lightweight-charts';
import type { RefObject } from 'react';
import type { IndicatorInstance } from '../../../indicators/registry/types.ts';

export interface NativeStudyProps {
  chartRef: RefObject<IChartApi | null>;
  seriesRef: RefObject<ISeriesApi<'Candlestick'> | null>;
  volumeRef: RefObject<ISeriesApi<'Histogram'> | null>;
  chartEpoch: number;
  data: CandlestickData<Time>[];
  symbol: string;
  seconds: number;
  replay: boolean;
  cursor: number | null;
  instances: IndicatorInstance[];
  bubble: boolean;
  bubbleSettings: string;
  upColor: string;
  downColor: string;
  background: string;
  dark: boolean;
  clock?: number;
}
