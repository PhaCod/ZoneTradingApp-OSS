import type { CandlestickData, IChartApi, Time } from 'lightweight-charts';
import type { Dispatch, SetStateAction } from 'react';
import type { AnalysisViewport } from '../../../services/drawingAnalyses.ts';
import type { Candle } from '../../../services/schemas.ts';
import type { Timeframe } from '../constants.ts';
import type { RefObject } from 'react';

export interface Options {
  analysisViewport:
    { scope: string; timeframe: Timeframe; value: AnalysisViewport } | undefined;
  analysisScope: string;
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
  candlesArePlaceholder: boolean;
  chartData: CandlestickData<Time>[];
  chartRef: RefObject<IChartApi | null>;
  setAnalysisViewport: Dispatch<
    SetStateAction<
      { scope: string; timeframe: Timeframe; value: AnalysisViewport } | undefined
    >
  >;
  isEditingAnalysis: boolean;
  isReplaying: boolean;
  fetchedAnalysisViewport: RefObject<
    { scope: string; timeframe: Timeframe; value: AnalysisViewport } | undefined
  >;
  selectedSymbol: string;
  setHistory: Dispatch<
    SetStateAction<{ scope: string; replay: boolean; bars: Candle[] } | undefined>
  >;
  chartEpoch: number;
}
