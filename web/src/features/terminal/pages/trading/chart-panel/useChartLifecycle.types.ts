import type { mergeChartColors } from '../constants.ts';
import type { createPriceVariants } from '../priceVariants.ts';
import type { createCandleHistoryLoader } from '../candleHistory.ts';
import type { ChartPreferences } from '../../../hooks/useChartPreferences.ts';
import type {
  CandlestickData,
  IChartApi,
  IPriceLine,
  ISeriesApi,
  ISeriesPrimitive,
  Time,
} from 'lightweight-charts';
import type { Dispatch, SetStateAction } from 'react';
import type { DrawingToolsManager } from '../../../lib/chart-plugins/drawing-tools/manager.ts';
import type { Candle } from '../../../services/schemas.ts';
import type { HistoryStatus } from '../candleHistory.ts';
import type { OhlcvLegend } from './chart-legend/legend.ts';
import type { DrawingLine, DrawingTool, MagnetMode } from '../constants.ts';
import type { RefObject } from 'react';

export interface Options {
  containerRef: RefObject<HTMLDivElement | null>;
  pipDigits: number;
  chartColorsRef: RefObject<ReturnType<typeof mergeChartColors>>;
  chartPrefs: ChartPreferences;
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
  extendTimeScaleRef: RefObject<boolean>;
  selectedSymbol: string;
  chartRef: RefObject<IChartApi | null>;
  priceForScaleRef: RefObject<number | null>;
  priceScaleDigits: number;
  lineSeriesRef: RefObject<ISeriesApi<'Line'> | null>;
  candleSeriesRef: RefObject<ISeriesApi<'Candlestick'> | null>;
  priceVariantsRef: RefObject<ReturnType<typeof createPriceVariants> | null>;
  volumeSeriesRef: RefObject<ISeriesApi<'Histogram'> | null>;
  chartPrefsRef: RefObject<ChartPreferences>;
  setCrosshairTimeLabel: Dispatch<SetStateAction<{ x: number; time: Time } | null>>;
  setShowHoverVolume: Dispatch<SetStateAction<boolean>>;
  legendRestoredRef: RefObject<boolean>;
  lastCandleRef: RefObject<CandlestickData<Time> | null>;
  legendVolRef: RefObject<number>;
  setLegend: Dispatch<SetStateAction<OhlcvLegend | null>>;
  accountEquityRef: RefObject<number>;
  colors: ReturnType<typeof mergeChartColors>;
  onAddDrawingRef: RefObject<(drawing: DrawingLine) => void>;
  onUpdateDrawingRef: RefObject<(drawing: DrawingLine) => void>;
  onRemoveDrawingRef: RefObject<(id: string) => void>;
  onDrawingCompleteRef: RefObject<(() => void) | undefined>;
  setSelectedDrawingIds: Dispatch<SetStateAction<string[]>>;
  setSettingsDrawingId: Dispatch<SetStateAction<string | null>>;
  setShowDrawingSettings: Dispatch<SetStateAction<boolean>>;
  setTextEditId: Dispatch<SetStateAction<string | null>>;
  drawingMenuOpenedRef: RefObject<boolean>;
  setContextMenu: Dispatch<SetStateAction<{ id: string; x: number; y: number } | null>>;
  onDrawingToolSelectRef: RefObject<((t: DrawingTool) => void) | undefined>;
  onUndoDrawingRef: RefObject<() => void>;
  onRedoDrawingRef: RefObject<() => void>;
  drawingsRef: RefObject<DrawingLine[]>;
  drawingToolRef: RefObject<DrawingTool>;
  magnetRef: RefObject<MagnetMode>;
  styleDefaultsRef: RefObject<
    Record<
      string,
      Partial<
        Pick<
          DrawingLine,
          | 'measure'
          | 'color'
          | 'width'
          | 'lineStyle'
          | 'showPatternLabels'
          | 'showNeckline'
          | 'fillColor'
          | 'fillOpacity'
          | 'arrowStart'
          | 'arrowEnd'
          | 'fontSize'
          | 'textColor'
          | 'textAlign'
          | 'textPosition'
          | 'textAlongLine'
          | 'textOffsetX'
          | 'textOffsetY'
          | 'fontFamily'
          | 'bold'
          | 'italic'
          | 'underline'
          | 'textBg'
          | 'textBgColor'
          | 'textBorder'
          | 'textBorderColor'
          | 'opacity'
          | 'extendFromCurrent'
          | 'extendBars'
          | 'fibLevels'
          | 'fibSettings'
          | 'positionSettings'
          | 'rectangleSettings'
          | 'profitColor'
          | 'lossColor'
          | 'positionFillOpacity'
          | 'showPositionPrices'
          | 'showPositionStats'
          | 'showPositionPriceLine'
          | 'positionPriceLineColor'
          | 'positionPriceLineStyle'
          | 'measureSettings'
          | 'noteSettings'
          | 'toolOptions'
        >
      >
    >
  >;
  stayInModeRef: RefObject<boolean>;
  selectedSymbolRef: RefObject<string>;
  intrabarCursorRef: RefObject<number | null>;
  drawingManagerRef: RefObject<DrawingToolsManager | null>;
  historyScopeRef: RefObject<string>;
  paintedHistoryScopeRef: RefObject<string>;
  setHistory: Dispatch<
    SetStateAction<{ scope: string; replay: boolean; bars: Candle[] } | undefined>
  >;
  historyReplayRef: RefObject<boolean>;
  onHistoryLoadedRef: RefObject<((bars: Candle[]) => void) | undefined>;
  setHistoryStatus: Dispatch<SetStateAction<HistoryStatus>>;
  analysisPanelId: string;
  historyLoaderRef: RefObject<ReturnType<typeof createCandleHistoryLoader> | null>;
  setChartEpoch: Dispatch<SetStateAction<number>>;
  bidLineRef: RefObject<IPriceLine | null>;
  askLineRef: RefObject<IPriceLine | null>;
  currentPriceLineRef: RefObject<IPriceLine | null>;
  chartPluginsRef: RefObject<ISeriesPrimitive<Time>[]>;
  liveCandleTsRef: RefObject<number>;
  lastGapRefetchAtRef: RefObject<number>;
}
