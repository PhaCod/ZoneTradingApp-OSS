import type { Symbol, Candle } from '../../../services/schemas.ts';
import type { Timeframe } from '../../trading/constants.ts';
import type { TickEntry } from '../../../services/store/store.tsx';
import type { ChartLayout } from '../../trading/chartLayouts.ts';
import type { Dispatch, SetStateAction } from 'react';

export interface Props {
  isNarrowScreen: boolean;
  mobileRightPanel: boolean;
  text: (label: string) => string;
  showRightPanel: boolean;
  setMobileRightPanel: Dispatch<SetStateAction<boolean>>;
  rightPanelVisible: boolean;
  rightPanel: 'order' | 'dom' | 'watchlist' | 'news' | 'ai-trader' | 'tv-analysis';
  aiTraderEnabled: { enabled: boolean } | undefined;
  setRightPanel: Dispatch<
    SetStateAction<'order' | 'dom' | 'watchlist' | 'news' | 'ai-trader' | 'tv-analysis'>
  >;
  isReplaying: boolean;
  replayOrderSymbol: string;
  replayOrderSymbolInfo: Symbol | undefined;
  chartLayout: ChartLayout;
  focusedReplayChart: { symbol: string; replay: boolean };
  selectedSymbol: string;
  tick: TickEntry | undefined;
  symbols: Symbol[];
  setSelectedSymbol: (symbol: string) => void;
  activeAccountId: string | null;
  isFeedConnected: boolean;
  timeframe: Timeframe;
  candles: Candle[];
  pipDigits: number;
  candlesPending: boolean;
  candlesArePlaceholder: boolean;
  candleError: Error | null;
}
