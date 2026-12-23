import type { Symbol, Candle } from '../../../services/schemas.ts';
import type { Timeframe, DrawingLine, DrawingTool } from '../../trading/constants.ts';
import type { ChartPreferences } from '../../../hooks/useChartPreferences.ts';
import type { ChartType } from '../../trading/chartTypes.ts';
import type { SymbolChartPreset } from '../../../services/chartSymbolPresets.ts';
import type { IndicatorType } from '../../../lib/indicators.ts';
import type { Mt5Account } from '../../../services/liveTrading.ts';
import type { useTheme } from '../../../../../shared/theme/useTheme.ts';
import type { TerminalPageBridge } from '../../../integration/types.ts';
import type { ChartLayout } from '../../trading/chartLayouts.ts';
import type { Dispatch, SetStateAction } from 'react';

export interface Props {
  selectedSymbol: string;
  symbols: Symbol[];
  setSelectedSymbol: (symbol: string) => void;
  timeframe: Timeframe;
  chartPrefs: ChartPreferences;
  handleTimeframeChange: (tf: Timeframe) => void;
  chartType: ChartType;
  setChartType: (value: SetStateAction<ChartType>) => void;
  chartPresets: SymbolChartPreset[];
  activePresetId: string | undefined;
  bridge: TerminalPageBridge;
  handleChartPresetChange: (presetId: string | undefined) => void;
  handleSetDefaultChartPreset: (presetId: string | undefined) => void;
  handleSaveChartPreset: (name: string) => void;
  activeIndicators: IndicatorType[];
  setActiveIndicators: (value: SetStateAction<IndicatorType[]>) => void;
  showIndicatorMenu: boolean;
  setShowIndicatorMenu: Dispatch<SetStateAction<boolean>>;
  drawingTool: DrawingTool;
  setDrawingTool: Dispatch<SetStateAction<DrawingTool>>;
  drawings: DrawingLine[];
  clearDrawings: () => void;
  rightPanel: 'order' | 'dom' | 'watchlist' | 'news' | 'ai-trader' | 'tv-analysis';
  setRightPanel: Dispatch<
    SetStateAction<'order' | 'dom' | 'watchlist' | 'news' | 'ai-trader' | 'tv-analysis'>
  >;
  rightPanelVisible: boolean;
  toggleRightPanel: () => void;
  theme: ReturnType<typeof useTheme>['theme'];
  setPreference: ReturnType<typeof useTheme>['setPreference'];
  mt5Account: Mt5Account | null;
  aiTraderEnabled: { enabled: boolean } | undefined;
  isReplaying: boolean;
  chartLayout: ChartLayout;
  candles: Candle[];
  candlesArePlaceholder: boolean;
  setChartLayout: Dispatch<SetStateAction<ChartLayout>>;
  toggleReplay: () => void;
  activePlugins: string[];
  handleTogglePlugin: (id: string) => void;
  handleSetPlugins: (ids: string[]) => void;
  cycleMagnetMode: () => void;
}
