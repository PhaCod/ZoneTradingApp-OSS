import { fireEvent } from '../../../hero-interactions.ts';
import { useState } from 'react';
import { act, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BottomPanel,
  type BottomPanelProps,
} from '../../../../src/features/terminal/pages/trading/bottom-panel/BottomPanel.tsx';
import { useTradingStore } from '../../../../src/features/terminal/services/store/store.tsx';
import {
  beginReplaySession,
  endReplaySession,
  placeReplayOrder,
  submitReplayAction,
  updateReplaySession,
  useReplayTradingStore,
} from '../../../../src/features/terminal/services/replayTradingStore.ts';

vi.mock('../../../../src/features/terminal/services/queries.ts', () => ({
  useCancelOrder: () => ({ isPending: false, mutate: vi.fn() }),
  useClosePosition: () => ({ isPending: false, mutate: vi.fn() }),
  useCloseAllPositions: () => ({ isPending: false, mutate: vi.fn() }),
  useClosedPositions: () => ({ data: { data: [], totalPages: 1 }, isLoading: false }),
}));
vi.mock(
  '../../../../src/features/terminal/components/trading-dialogs/TradingDialogs.tsx',
  () => ({ TradeJournalPanel: () => null }),
);
vi.mock(
  '../../../../src/features/terminal/pages/ai-trader-page/AiTraderPage.tsx',
  () => ({ AiTraderPanel: () => null }),
);
vi.mock(
  '../../../../src/features/terminal/components/trading-view-widgets/TradingViewWidgets.tsx',
  () => ({ TradingViewEconomicCalendar: () => null }),
);
vi.mock(
  '../../../../src/features/terminal/pages/trading/positions-table/PositionsTable.tsx',
  () => ({ PositionsTable: () => <div>Position content</div> }),
);
vi.mock(
  '../../../../src/features/terminal/pages/trading/orders-table/OrdersTable.tsx',
  () => ({ OrdersTable: () => <div>Order content</div> }),
);

function Harness() {
  const [expanded, setExpanded] = useState(true);
  const [tab, setTab] = useState<BottomPanelProps['tab']>('positions');

  return (
    <BottomPanel
      expanded={expanded}
      onToggle={() => setExpanded((value) => !value)}
      tab={tab}
      onTabChange={(next) => {
        setTab(next);
        setExpanded(true);
      }}
      height={260}
      positions={[]}
      orders={[]}
      accountId={null}
      journalEntries={[]}
      journalLoading={false}
      replayCandles={[
        { time: 1_700_000_000, open: 100, high: 102, low: 99, close: 101, volume: 1 },
        { time: 1_700_000_300, open: 101, high: 103, low: 100, close: 102, volume: 2 },
      ]}
      onCreateJournal={vi.fn()}
      onUpdateJournal={vi.fn()}
      onDeleteJournal={vi.fn()}
    />
  );
}

beforeEach(() => {
  useTradingStore.setState({
    isReplaying: false,
    replayCursorTimestamp: null,
    replayTickPosition: null,
    accounts: [],
    ticks: {},
  });
  useReplayTradingStore.setState({
    sessions: [],
    activeId: null,
    loading: false,
    error: null,
  });
});

function tradingSession() {
  const time = 1_700_000_000_000;
  useTradingStore.setState({
    isReplaying: true,
    replayCursorTimestamp: time,
    replayTickPosition: null,
    replayPaused: true,
  });
  const session = beginReplaySession(time);
  updateReplaySession(session.id, {
    book: {
      ...session.book,
      quotes: {
        XAUUSD: {
          symbol: 'XAUUSD',
          bid: 100,
          ask: 100.4,
          timeMs: time,
          sequence: 0,
          last: 0,
          volume: 1,
        },
      },
    },
  });
  useReplayTradingStore.setState({ loading: false });
  const instrument = {
    symbol: 'XAUUSD',
    tickSize: 0.01,
    valuePerPrice: 100,
    minLot: 0.01,
    lotStep: 0.01,
    maxLot: 100,
  };
  const closed = placeReplayOrder({
    instrument,
    side: 'BUY',
    kind: 'MARKET',
    quantity: 1,
  });
  submitReplayAction('XAUUSD', { type: 'close', id: closed });
  placeReplayOrder({ instrument, side: 'BUY', kind: 'MARKET', quantity: 1 });
  placeReplayOrder({ instrument, side: 'BUY', kind: 'LIMIT', quantity: 1, price: 99 });

  return session;
}

describe('persistent bottom panel tabs', () => {
  it('hides only content and clears active tabs when collapsed', () => {
    render(<Harness />);
    expect(screen.getByRole('tabpanel', { name: 'Positions' })).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Positions' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Hide bottom panel' }));
    const tabs = screen.getByRole('tablist', { name: 'Trading panels' });
    expect(tabs).toBeVisible();
    expect(within(tabs).getAllByRole('tab')).toHaveLength(7);
    expect(within(tabs).getByRole('tab', { name: /^Journal$/ })).toBeVisible();
    expect(within(tabs).getByRole('tab', { name: 'Statistics' })).toBeVisible();
    expect(
      within(tabs)
        .getAllByRole('tab')
        .every((tab) => tab.getAttribute('aria-selected') === 'false'),
    ).toBe(true);
    expect(screen.queryByRole('tabpanel')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show bottom panel' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('reopens through any tab and through the right-hand toggle', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Hide bottom panel' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Orders' }));
    expect(screen.getByRole('tabpanel', { name: 'Orders' })).toHaveTextContent(
      'Order content',
    );
    expect(screen.getByRole('tab', { name: 'Orders' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Hide bottom panel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show bottom panel' }));
    expect(screen.getByRole('tabpanel', { name: 'Orders' })).toBeVisible();
  });
  it('keeps Replay as one control toolbar and uses existing tabs for orders and history', () => {
    tradingSession();
    const { container } = render(<Harness />);
    expect(screen.getByRole('tabpanel', { name: 'Positions' })).toHaveTextContent(
      'BUY 1',
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Orders' }));
    expect(screen.getByRole('tabpanel', { name: 'Orders' })).toHaveTextContent(
      'BUY LIMIT',
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Replay' }));
    const replay = screen.getByRole('tabpanel', { name: 'Replay' });
    expect(
      within(replay).getByRole('toolbar', { name: 'Replay controls' }),
    ).toBeVisible();
    expect(within(replay).queryByRole('table')).not.toBeInTheDocument();
    expect(within(replay).queryByRole('tablist')).not.toBeInTheDocument();
    expect(
      within(replay).queryByLabelText('XAUUSD replay volume'),
    ).not.toBeInTheDocument();
    expect((container.firstElementChild as HTMLElement).style.height).toBe('');
    fireEvent.click(screen.getByRole('tab', { name: 'Trade History' }));
    expect(screen.getByRole('tabpanel', { name: 'Trade History' })).toHaveTextContent(
      '100.4 → 100',
    );
    expect(screen.getAllByRole('tablist')).toHaveLength(1);
  });
  it('shows session statistics in its own tab and opens the existing Trade History tab', () => {
    const session = tradingSession();
    render(<Harness />);
    fireEvent.click(screen.getByRole('tab', { name: 'Statistics' }));
    expect(screen.getByRole('table', { name: 'Backtest sessions' })).toHaveTextContent(
      'XAUUSD',
    );
    expect(
      screen.getByRole('button', { name: `View backtest ${session.id}` }),
    ).toBeVisible();
    expect(screen.getByRole('img', { name: 'Backtest equity curve' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Trade history' }));
    expect(screen.getByRole('tab', { name: 'Trade History' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByRole('tabpanel', { name: 'Trade History' })).toHaveTextContent(
      '100.4 → 100',
    );
  });
  it('returns to realtime history on exit and opens a backtest only when explicitly selected', async () => {
    tradingSession();
    render(<Harness />);
    act(() => {
      useTradingStore.setState({ isReplaying: false });
      endReplaySession();
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Trade History' }));
    expect(screen.getByRole('tabpanel', { name: 'Trade History' })).not.toHaveTextContent(
      '100.4 → 100',
    );
    expect(screen.getByLabelText('Trading mode')).toHaveTextContent('Paper trading');
    fireEvent.keyDown(
      screen.getByRole('button', { name: /(?:^| )Trade history source$/ }),
      { key: 'ArrowDown' },
    );
    fireEvent.click(await screen.findByRole('option', { name: /^Backtest ·/ }));
    expect(screen.getByRole('tabpanel', { name: 'Trade History' })).toHaveTextContent(
      '100.4 → 100',
    );
    expect(screen.getByLabelText('Trading mode')).toHaveTextContent('Backtest history');
    fireEvent.keyDown(
      screen.getByRole('button', { name: /(?:^| )Trade history source$/ }),
      { key: 'ArrowDown' },
    );
    fireEvent.click(await screen.findByRole('option', { name: 'Account history' }));
    expect(screen.getByRole('tabpanel', { name: 'Trade History' })).not.toHaveTextContent(
      '100.4 → 100',
    );
  });
});
