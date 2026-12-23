import type { createCandleHistoryLoader } from '../candleHistory.ts';
import type {
  CandlestickData,
  HistogramData,
  IChartApi,
  ISeriesApi,
  LogicalRange,
  Range,
  Time,
} from 'lightweight-charts';
import type { Dispatch, SetStateAction } from 'react';
import type { RtCtx } from './chartRealtime.ts';
import type { OhlcvLegend } from './chart-legend/legend.ts';
import type { RefObject } from 'react';

export interface Options {
  candleSeriesRef: RefObject<ISeriesApi<'Candlestick'> | null>;
  chartData: CandlestickData<Time>[];
  isReplaying: boolean;
  candlesArePlaceholder: boolean;
  replayCursorTimestamp: number | null;
  paintedReplayCursorRef: RefObject<number | null>;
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
  replayFollowRef: RefObject<boolean>;
  makeRtCtx: (series: ISeriesApi<'Candlestick'>) => RtCtx;
  selectedSymbol: string;
  lastLoadKeyRef: RefObject<string>;
  lastSourceCandlesRef: RefObject<
    | {
        time: number;
        open: number;
        high: number;
        low: number;
        close: number;
        volume: number;
        timestamp?: string | number | undefined;
      }[]
    | null
  >;
  candles: {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    timestamp?: string | number | undefined;
  }[];
  timeframeResetPendingRef: RefObject<boolean>;
  replayPickerActive: boolean;
  chartRef: RefObject<IChartApi | null>;
  volumeData: HistogramData<Time>[];
  volumeSeriesRef: RefObject<ISeriesApi<'Histogram'> | null>;
  lastCandleRef: RefObject<CandlestickData<Time> | null>;
  setLegend: Dispatch<SetStateAction<OhlcvLegend | null>>;
  paintedHistoryScopeRef: RefObject<string>;
  historyScopeRef: RefObject<string>;
  historyLoaderRef: RefObject<ReturnType<typeof createCandleHistoryLoader> | null>;
  replayRangeBeforeTimeframeRef: RefObject<Range<Time> | null>;
  replayPickerRangeRef: RefObject<LogicalRange | null>;
  latestLiveCandleRef: RefObject<
    | {
        open: number;
        high: number;
        low: number;
        close: number;
        volume: number;
        timestamp: number;
      }
    | undefined
  >;
  extendTimeScaleRef: RefObject<boolean>;
  handleResetView: () => void;
  isDeepHistory: boolean;
  analysisPanelId: string;
  liveCandleTsRef: RefObject<number>;
  chartEpoch: number;
}
