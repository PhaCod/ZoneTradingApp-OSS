import type { Position, Order, Candle } from '../../../services/schemas.ts';
import type { Mt5Account, LivePosition } from '../../../services/liveTrading.ts';
import type { Timeframe } from '../../trading/constants.ts';
import type {
  useCreateJournalEntry,
  useUpdateJournalEntry,
  useDeleteJournalEntry,
} from '../../../services/queries.ts';
import type { JournalEntriesResponse } from '../../../services/api/journal.ts';
import type { ReplayTimeline } from '../../../services/replay.ts';
import type { ChartLayout } from '../../trading/chartLayouts.ts';
import type { Dispatch, SetStateAction } from 'react';

export interface Props {
  bottomTab:
    | 'positions'
    | 'orders'
    | 'news'
    | 'ai-trader'
    | 'replay'
    | 'history'
    | 'journal'
    | 'statistics';
  showBottomPanel: boolean;
  setShowBottomPanel: Dispatch<SetStateAction<boolean>>;
  setBottomTab: Dispatch<
    SetStateAction<
      | 'positions'
      | 'orders'
      | 'news'
      | 'ai-trader'
      | 'replay'
      | 'history'
      | 'journal'
      | 'statistics'
    >
  >;
  positions: Position[];
  orders: Order[];
  activeAccountId: string | null;
  setModifyingPosition: Dispatch<
    SetStateAction<{
      id: string;
      margin: number;
      accountId: string;
      symbolName: string;
      side: 'LONG' | 'SHORT';
      quantity: number;
      entryPrice: number;
      unrealizedPnl: number;
      openedAt: string;
      takeProfit: number | null;
      stopLoss: number | null;
      currentPrice?: number | undefined;
      contractSize?: number | undefined;
      swap?: number | undefined;
      comment?: string | null | undefined;
    } | null>
  >;
  setModifyingOrder: Dispatch<
    SetStateAction<{
      id: string;
      status: string;
      createdAt: string;
      updatedAt: string;
      type: 'MARKET' | 'LIMIT' | 'STOP';
      accountId: string;
      symbolName: string;
      side: 'BUY' | 'SELL';
      quantity: number;
      takeProfit: number | null;
      stopLoss: number | null;
      comment: string | null;
      price: number | null;
      stopPrice: number | null;
      filledQuantity: number;
      avgFillPrice: number | null;
    } | null>
  >;
  setSelectedSymbol: (symbol: string) => void;
  aiTraderEnabled: { enabled: boolean } | undefined;
  bottomPanelHeight: number;
  isFeedConnected: boolean;
  mt5Account: Mt5Account | null;
  mt5Positions: LivePosition[];
  mt5History: null;
  selectedSymbol: string;
  replaySourceCandles: Candle[];
  timeframe: Timeframe;
  replayPickerActive: boolean;
  setReplayPickerActive: Dispatch<SetStateAction<boolean>>;
  toggleReplay: () => void;
  chartLayout: ChartLayout;
  stepReplay: (direction: -1 | 1) => void;
  stepMultiReplay: (direction: -1 | 1) => void;
  fineTimeline: ReplayTimeline | null;
  selectReplayStart: (timestamp: number, initialCandles?: Candle[]) => Promise<void>;
  selectRandomReplayStart: (years: number) => Promise<void>;
  startMultiReplay: () => void;
  journalData: JournalEntriesResponse | undefined;
  journalLoading: boolean;
  createJournal: ReturnType<typeof useCreateJournalEntry>;
  text: (label: string) => string;
  updateJournal: ReturnType<typeof useUpdateJournalEntry>;
  deleteJournal: ReturnType<typeof useDeleteJournalEntry>;
}
