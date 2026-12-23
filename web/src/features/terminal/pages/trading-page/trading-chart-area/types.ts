import type { Candle, Position, Order, Symbol } from '../../../services/schemas.ts';
import type { Timeframe, DrawingLine, DrawingTool } from '../../trading/constants.ts';
import type { ChartType } from '../../trading/chartTypes.ts';
import type { useFineReplayCandles } from '../../trading/useFineReplayCandles.ts';
import type { IndicatorType } from '../../../lib/indicators.ts';
import type { ChartPreferences } from '../../../hooks/useChartPreferences.ts';
import type { TickEntry } from '../../../services/store/store.tsx';
import type { TerminalPageBridge } from '../../../integration/types.ts';
import type { ReplayTimeline } from '../../../services/replay.ts';
import type { ChartLayout } from '../../trading/chartLayouts.ts';
import type { Dispatch, SetStateAction } from 'react';
import type { ChartPanelProps } from '../../trading/chart-panel/types.ts';

export interface Props {
  chartRenderingEnabled: boolean;
  chartLayout: ChartLayout;
  isReplaying: boolean;
  replayPickerActive: boolean;
  replayDisplayCandles: Candle[];
  automaticReplayLoading: boolean;
  candlesPending: boolean;
  candles: Candle[];
  timeframe: Timeframe;
  bridge: TerminalPageBridge;
  activePresetId: string | undefined;
  chartType: ChartType;
  chartPreferenceProfileId: string;
  fineReplay: ReturnType<typeof useFineReplayCandles>;
  handleReplayHistoryLoaded: (bars: Candle[]) => void;
  candlesArePlaceholder: boolean;
  replayCandles: Candle[] | null;
  useIncrementalLiveHistory: boolean;
  candleLimit: number;
  firstPaintCandleLimit: number;
  selectedSymbol: string;
  isDark: boolean;
  activeIndicators: IndicatorType[];
  drawingTool: DrawingTool;
  drawings: DrawingLine[];
  addDrawing: (drawing: DrawingLine) => void;
  updateDrawing: (drawing: DrawingLine) => void;
  removeDrawing: (id: string) => void;
  handleDrawingComplete: () => void;
  setDrawingTool: Dispatch<SetStateAction<DrawingTool>>;
  undoDrawing: () => void;
  redoDrawing: () => void;
  chartPrefs: ChartPreferences;
  cycleMagnetMode: () => void;
  chartPositions: Position[];
  chartOrders: Order[];
  tick: TickEntry | undefined;
  liveCandle: ChartPanelProps['liveCandle'];
  pipDigits: number;
  symbolInfo: Symbol | undefined;
  handleChartModifyPosition: (
    positionId: string,
    mods: { takeProfit?: number | null; stopLoss?: number | null },
  ) => Promise<void>;
  replayTradeEvents:
    | {
        id: string;
        type: 'entry' | 'exit' | 'violation';
        timestamp: string;
        symbolName: string | null;
        side: string | null;
        price: number | null;
        pnl: number | null;
        ruleCode?: string;
      }[]
    | undefined;
  replayCursorTimestamp: number | null;
  chooseReplayBar: (timestamp: number) => void;
  activePlugins: string[];
  handleTogglePlugin: (id: string) => void;
  tradingEquity: number;
  activeAccountId: string | null;
  clearDrawings: () => void;
  handleTimeframeChange: (tf: Timeframe) => void;
  handleClearIndicators: () => void;
  multiReplayActivation: number;
  symbols: Symbol[];
  setMultiReplayTimeline: Dispatch<SetStateAction<ReplayTimeline | null>>;
  handleMultiReplayActivated: () => void;
  handleMultiReplayPicked: () => void;
  setFocusedReplayChart: Dispatch<SetStateAction<{ symbol: string; replay: boolean }>>;
}
