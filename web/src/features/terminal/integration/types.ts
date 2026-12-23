import type { ChartLayout } from '../../workspaces/layouts.ts';
import type { IndicatorType } from '../lib/indicators.ts';
import type { ChartType } from '../pages/trading/chartTypes.ts';
import type { Timeframe } from '../pages/trading/constants.ts';

export interface TerminalContext {
  symbol: string;
  timeframe: Timeframe;
  chartType: ChartType;
  indicators: IndicatorType[];
  arrangement: ChartLayout;
}

export interface TerminalPageBridge {
  symbol: string;
  paneId: string;
  onContext: (context: TerminalContext) => void;
  onReady: () => void;
}
