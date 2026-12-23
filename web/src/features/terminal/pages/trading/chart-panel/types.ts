import type { IndicatorType } from '../../../lib/indicators.ts';
import type { Candle, Order, Position, Symbol } from '../../../services/schemas.ts';
import type { ChartType } from '../chartTypes.ts';
import type { DrawingLine, DrawingTool, MagnetMode, Timeframe } from '../constants.ts';

export interface ChartPanelProps {
  analysisPanelId?: string;
  analysisActive?: boolean;
  indicatorSettingsKey?: string;
  chartPreferencesProfileId?: string;
  candles: Candle[];
  chartType?: ChartType;
  onHistoryLoaded?: (bars: Candle[]) => void;
  onAnalysisTimeframeChange?: (timeframe: Timeframe) => void;
  candlesArePlaceholder?: boolean;
  /** Candles of the current symbol/timeframe are still loading (logo loader). */
  candlesLoading?: boolean;
  isDeepHistory?: boolean;
  selectedSymbol: string;
  timeframe: Timeframe;
  isDark: boolean;
  activeIndicators: IndicatorType[];
  drawingTool: DrawingTool;
  drawings: DrawingLine[];
  onAddDrawing: (d: DrawingLine) => void;
  onUpdateDrawing?: (d: DrawingLine) => void;
  onRemoveDrawing?: (id: string) => void;
  /** Called when a drawing completes/cancels so the parent can disarm the tool. */
  onDrawingComplete?: () => void;
  /** A `drawing.tool.*` keyboard shortcut was pressed — arm the given tool. */
  onDrawingToolSelect?: (t: DrawingTool) => void;
  onUndoDrawing?: () => void;
  onRedoDrawing?: () => void;
  /** Snap drawing anchors to candle O/H/L/C — off / weak (near) / strong (always). */
  magnetMode?: MagnetMode;
  onCycleMagnet?: () => void;
  /** Keep the drawing tool armed after each placement. */
  stayInDrawingMode?: boolean;
  positions: Position[];
  orders: Order[];
  tick?: { bid: number; ask: number; timestamp: number };
  liveCandle?: {
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    timestamp: number;
  };
  pipDigits: number;
  symbolInfo?: Symbol;
  onModifyPosition?: (
    positionId: string,
    mods: { takeProfit?: number | null; stopLoss?: number | null },
  ) => void;
  replayTradeEvents?: Array<{
    id: string;
    type: 'entry' | 'exit' | 'violation';
    timestamp: string;
    symbolName: string | null;
    side: string | null;
    price: number | null;
    pnl: number | null;
    ruleCode?: string;
  }>;
  activePlugins?: string[];
  replayPickerActive?: boolean;
  replayCursorTimestamp?: number | null;
  replayHistoryCutoffTimestamp?: number;
  onReplayPick?: (timestamp: number) => void;
  onReplayPicked?: () => void;
  showDrawingToolRail?: boolean;
  /** Toggle a chart plugin (session breaks etc.) — used by the settings dialog. */
  onTogglePlugin?: (id: string) => void;
  /** Account equity — feeds the position tool's $-risk / size readout. */
  accountEquity?: number;
  /** Active account — enables the challenge-aware level overlay. */
  accountId?: string | null;
  /** Context-menu quick order at the clicked price (opens the confirm dialog). */
  /** Context-menu "Remove N drawings". */
  onClearDrawings?: () => void;
  /** Context-menu "Remove N indicators". */
  onClearIndicators?: () => void;
  /**
   * Session replay is active — candles are a historical slice, so the
   * staleness watchdog must not treat the old last-bar as a data gap.
   */
  isReplaying?: boolean;
}
