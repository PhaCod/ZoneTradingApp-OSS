import { fireEvent, userEvent } from '../../../hero-interactions.ts';
import { storage as localStorage } from '../../../terminal-storage.ts';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { sessionStore } from '../../../../src/features/auth/session.ts';
import { resetTradeRoutesForTests } from '../../../../src/features/copy-trading/hooks/useTradeRoutes.ts';
import { LiveOrderTicket } from '../../../../src/features/terminal/pages/trading/live-order-ticket/LiveOrderTicket.tsx';
import { LiveTradingPanel } from '../../../../src/features/terminal/pages/trading/live-trading-panel/LiveTradingPanel.tsx';
import { ReplayOrderTicket } from '../../../../src/features/terminal/pages/trading/replay-order-ticket/ReplayOrderTicket.tsx';
import { PartialCloseControl } from '../../../../src/features/terminal/pages/trading/partial-close-control/PartialCloseControl.tsx';
import {
  applyLiveSnapshot,
  useLiveTradingStore,
  type LiveSnapshot,
} from '../../../../src/features/terminal/services/liveTrading.ts';
import {
  activeReplaySession,
  beginReplaySession,
  updateReplaySession,
  useReplayTradingStore,
} from '../../../../src/features/terminal/services/replayTradingStore.ts';
import { useTradingStore } from '../../../../src/features/terminal/services/store/store.tsx';
import type { Symbol } from '../../../../src/features/terminal/services/schemas.ts';
import { saveSymbolPriceOffset } from '../../../../src/features/terminal/services/symbolPriceOffsets.ts';
const info: Symbol = {
  id: 'XAUUSD',
  name: 'XAUUSD',
  displayName: 'Gold',
  category: 'FOREX',
  contractSize: 100,
  tickSize: 0.01,
  tickValue: 1,
  volumeMin: 0.01,
  volumeMax: 100,
  volumeStep: 0.01,
  marginPercent: 1,
  maxLeverage: 100,
  commission: 0,
  swapLong: 0,
  swapShort: 0,
  tradingHoursStart: null,
  tradingHoursEnd: null,
  isActive: true,
};
const live = (): LiveSnapshot => ({
  mode: 'live',
  liveAllowed: true,
  eventType: 'TradingSnapshot',
  asOf: Date.now(),
  account: {
    login: 123,
    server: 'Test',
    company: 'Test',
    brokerLogoUrl: null,
    tradeMode: 0,
    currency: 'USD',
    balance: 10000,
    equity: 10000,
    margin: 0,
    freeMargin: 10000,
    tradingAllowed: true,
  },
  positions: [],
  orders: [],
});
beforeEach(() => {
  useReplayTradingStore.setState({
    sessions: [],
    activeId: null,
    error: null,
    loading: false,
  });
  useLiveTradingStore.setState({
    account: null,
    identity: null,
    positions: [],
    chartPositions: [],
    orders: [],
    error: null,
    sampledAt: 0,
    lastSeen: 0,
  });
  useTradingStore.setState({
    isReplaying: false,
    symbols: [info],
    ticks: {
      XAUUSD: {
        bid: 100,
        ask: 100.1,
        timestamp: Date.now(),
        bidFmt: '100',
        askFmt: '100.1',
      },
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStore.set(null);
  resetTradeRoutesForTests();
  saveSymbolPriceOffset('USSTEC', 0);
  saveSymbolPriceOffset('XAUUSD', 0);
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith('zonetrading.one-click.')) {
      localStorage.removeItem(key);
    }
  }
});
describe('quick replay TP and MT5 ticket', () => {
  it('enables an instance chart only for the same verified trading terminal', () => {
    const prefixed = {
      ...info,
      id: 'mt5-abc:XAUUSD',
      source: 'mt5-abc',
      tradable: false,
    };
    applyLiveSnapshot({ ...live(), instanceId: 'abc' });
    const tick = useTradingStore.getState().ticks.XAUUSD!;
    useTradingStore.setState({
      symbols: [prefixed],
      ticks: { 'mt5-abc:XAUUSD': tick },
    });
    render(
      <LiveOrderTicket
        symbol="mt5-abc:XAUUSD"
        symbolInfo={prefixed}
      />,
    );
    expect(screen.getByRole('button', { name: 'Live buy mt5-abc:XAUUSD' })).toBeEnabled();
    act(() => applyLiveSnapshot({ ...live(), instanceId: 'other' }));
    expect(
      screen.getByRole('button', { name: 'Live buy mt5-abc:XAUUSD' }),
    ).toBeDisabled();
  });

  it.each([
    [25, 20024],
    [-25, 20074],
  ] as const)(
    'posts broker prices to MT5 after reviewing chart prices with offset %s',
    async (offset, entry) => {
      const indexInfo = {
        ...info,
        id: 'USSTEC',
        name: 'USSTEC',
        tickSize: 0.25,
        tickValue: 0.25,
        contractSize: 1,
      };
      saveSymbolPriceOffset('USSTEC', offset);
      applyLiveSnapshot(live());
      useTradingStore.setState({
        symbols: [indexInfo],
        ticks: {
          USSTEC: {
            bid: 19990,
            ask: 19990.25,
            timestamp: Date.now(),
            bidFmt: '19990',
            askFmt: '19990.25',
          },
        },
      });
      const fetcher = vi.fn(
        async (_url: string, options?: RequestInit) =>
          new Response(
            JSON.stringify(
              options?.method === 'POST'
                ? {
                    order: '77',
                    deal: '88',
                    retcode: 10009,
                    volume: 0.1,
                    price: entry,
                    comment: 'Done',
                  }
                : live(),
            ),
          ),
      );
      vi.stubGlobal('fetch', fetcher);
      render(
        <LiveOrderTicket
          symbol="USSTEC"
          symbolInfo={indexInfo}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'stop' }));
      const fill = (label: string, value: number | string) =>
        fireEvent.change(screen.getByLabelText(label), {
          target: { value: String(value) },
        });
      fill('Replay entry price', '49');
      fill('Replay stop loss', entry - 50 + offset);
      fill('Replay take profit', entry + 100 + offset);
      fireEvent.click(screen.getByRole('button', { name: 'Add TP' }));
      fill('TP1 price', entry + 50 + offset);
      fireEvent.click(screen.getByRole('button', { name: 'Live buy USSTEC' }));
      expect(await screen.findByRole('dialog')).toHaveTextContent(String(entry + offset));
      expect(fetcher).not.toHaveBeenCalled();
      // A later preference change must not re-convert the already reviewed broker payload.
      act(() => saveSymbolPriceOffset('USSTEC', offset + 10));
      fireEvent.click(screen.getByRole('button', { name: 'Send to MT5' }));
      await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
      expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({
        action: 'place',
        symbol: 'USSTEC',
        kind: 'STOP',
        price: entry,
        stopLoss: entry - 50,
        takeProfit: entry + 100,
        targets: [{ price: entry + 50 }],
        login: 123,
      });
    },
  );

  it('converts one-click market brackets while leaving the market entry unset', async () => {
    saveSymbolPriceOffset('XAUUSD', 25);
    applyLiveSnapshot(live());
    const fetcher = vi.fn(
      async (_url: string, options?: RequestInit) =>
        new Response(
          JSON.stringify(options?.method === 'POST' ? { retcode: 10009 } : live()),
        ),
    );
    vi.stubGlobal('fetch', fetcher);
    render(
      <LiveOrderTicket
        symbol="XAUUSD"
        symbolInfo={info}
        oneClick
      />,
    );
    fireEvent.change(screen.getByLabelText('Replay stop loss'), {
      target: { value: '120' },
    });
    fireEvent.change(screen.getByLabelText('Replay take profit'), {
      target: { value: '130' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Live buy XAUUSD' }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    const payload = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
    expect(payload).toMatchObject({ kind: 'MARKET', stopLoss: 95, takeProfit: 105 });
    expect(payload).not.toHaveProperty('price');
  });

  it('refreshes pending direct-account legs without resending the order', async () => {
    sessionStore.set({
      accessToken: 'test-token',
      refreshToken: 'test-refresh',
      user: { id: 'ticket-owner', email: 'ticket@example.test' },
    });
    resetTradeRoutesForTests();
    applyLiveSnapshot(live());
    const summary = {
      user: { liveTrading: true, mode: 'live', tradeInstances: ['ftmo'] },
      dataSources: [],
      tradeAccounts: [
        {
          instanceId: 'ftmo',
          name: 'FTMO',
          role: 'trade',
          status: 'connected',
          connected: true,
          algoTradingEnabled: true,
          account: null,
        },
      ],
      defaultTerminalGranted: false,
      groups: [],
    };
    let requestId = '';
    const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
      if (path === '/api/trading/summary') {
        return new Response(JSON.stringify(summary));
      }
      if (path === '/api/trading/copy/routes') {
        return new Response(
          JSON.stringify({
            revision: 1,
            routes: [
              {
                sourceId: '*',
                targetInstanceId: 'ftmo',
                rules: { pairs: {}, prefix: '', suffix: '' },
              },
            ],
          }),
        );
      }
      if (path === '/api/trading/copy/orders' && options?.method === 'POST') {
        requestId = JSON.parse(String(options.body)).requestId;

        return new Response(
          JSON.stringify({
            requestId,
            mode: 'live',
            symbol: 'XAUUSD',
            side: 'BUY',
            kind: 'MARKET',
            quantity: 0.1,
            createdAt: Date.now(),
            legs: [
              {
                instanceId: 'ftmo',
                role: 'follower',
                status: 'pending',
                requestId: `${requestId}.ftmo`,
                mappedSymbol: 'XAUUSD',
              },
            ],
          }),
        );
      }
      if (path === `/api/trading/copy/orders/${requestId}`) {
        return new Response(
          JSON.stringify({
            requestId,
            mode: 'live',
            symbol: 'XAUUSD',
            side: 'BUY',
            kind: 'MARKET',
            quantity: 0.1,
            createdAt: Date.now(),
            legs: [
              {
                instanceId: 'ftmo',
                role: 'follower',
                status: 'ok',
                requestId: `${requestId}.ftmo`,
                mappedSymbol: 'XAUUSD',
              },
            ],
          }),
        );
      }

      return new Response(JSON.stringify(live()));
    });
    vi.stubGlobal('fetch', fetcher);
    const user = userEvent.setup();
    render(
      <LiveOrderTicket
        symbol="XAUUSD"
        symbolInfo={info}
        oneClick
      />,
    );

    await user.click(await screen.findByRole('button', { name: 'Send to' }));
    await user.click(await screen.findByRole('checkbox', { name: 'FTMO' }));
    await user.keyboard('{Escape}');
    await user.click(await screen.findByRole('button', { name: 'Live buy XAUUSD' }));
    const result = await screen.findByTestId('direct-order-result');
    await waitFor(() =>
      expect(result.querySelector('[data-status="ok"]')).not.toBeNull(),
    );
    expect(
      fetcher.mock.calls.filter(
        ([path, options]) =>
          path === '/api/trading/copy/orders' && options?.method === 'POST',
      ),
    ).toHaveLength(1);
    expect(
      fetcher.mock.calls.some(
        ([path]) => path === `/api/trading/copy/orders/${requestId}`,
      ),
    ).toBe(true);
  });

  it('stores a replay limit order in broker space after smart chart entry conversion', async () => {
    saveSymbolPriceOffset('XAUUSD', 25);
    const time = 1700000000000;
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
            bid: 19990,
            ask: 19990.1,
            timeMs: time,
            sequence: 0,
            last: 0,
            volume: 1,
          },
        },
      },
    });
    useReplayTradingStore.setState({ loading: false });
    render(
      <ReplayOrderTicket
        symbol="XAUUSD"
        symbolInfo={info}
      />,
    );
    const kinds = screen.getByRole('group', { name: 'Replay order type' });
    // Smart was removed: Market / Limit / Stop are the only explicit kinds.
    expect(
      Array.from(kinds.querySelectorAll('button')).map((button) => button.textContent),
    ).toEqual(['market', 'limit', 'stop']);
    fireEvent.click(screen.getByRole('button', { name: 'limit' }));
    fireEvent.change(screen.getByLabelText('Replay entry price'), {
      target: { value: '49' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Replay buy XAUUSD' }));
    await waitFor(() => expect(activeReplaySession()?.book.orders).toHaveLength(1));
    expect(activeReplaySession()?.book.orders[0]?.price).toBe(19924);
  });
  it('creates a replay order with partial TP directly from the ticket', async () => {
    const time = 1700000000000;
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
            ask: 100.1,
            timeMs: time,
            sequence: 0,
            last: 0,
            volume: 1,
          },
        },
      },
    });
    useReplayTradingStore.setState({ loading: false });
    const user = userEvent.setup();
    render(
      <ReplayOrderTicket
        symbol="XAUUSD"
        symbolInfo={info}
      />,
    );
    const volume = screen.getByRole('spinbutton', { name: 'XAUUSD replay volume' });
    await user.clear(volume);
    await user.type(volume, '1');
    await user.click(screen.getByRole('button', { name: 'Add TP' }));
    await user.type(screen.getByRole('spinbutton', { name: 'TP1 price' }), '102');
    await user.click(screen.getByRole('button', { name: 'Replay buy XAUUSD' }));
    await waitFor(() => expect(activeReplaySession()?.book.positions).toHaveLength(1));
    expect(
      activeReplaySession()?.book.positions[0]?.partialTakeProfits?.[0],
    ).toMatchObject({ price: 102, quantity: 0.5 });
  });
  it('closes part of a position from the notched volume bar', async () => {
    const close = vi.fn(async () => {});
    const user = userEvent.setup();
    render(
      <PartialCloseControl
        quantity={1.03}
        instrument={{ minLot: 0.01, lotStep: 0.01 }}
        onClose={close}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Partial close' }));
    // Starts at 50 % (rounded down to the lot step); notches at min, 25/50/75 % and max.
    const slider = screen.getByRole('slider');
    expect(slider).toHaveAttribute('aria-valuetext', '50%');
    fireEvent.change(slider, { target: { value: '300' } });
    await user.click(screen.getByRole('button', { name: 'Close 0.77 lots' }));
    await waitFor(() => expect(close).toHaveBeenCalledWith(0.77));
  });
  it('reviews account and order before posting to MT5, then refreshes the account', async () => {
    applyLiveSnapshot(live());
    const fetcher = vi.fn(
      async (_url: string, options?: RequestInit) =>
        new Response(
          JSON.stringify(
            options?.method === 'POST'
              ? {
                  order: '77',
                  deal: '88',
                  retcode: 10009,
                  volume: 0.1,
                  price: 100.1,
                  comment: 'Done',
                }
              : live(),
          ),
        ),
    );
    vi.stubGlobal('fetch', fetcher);
    const user = userEvent.setup();
    render(
      <LiveOrderTicket
        symbol="XAUUSD"
        symbolInfo={info}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Live buy XAUUSD' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('#123');
    expect(fetcher).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Send to MT5' }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({
      action: 'place',
      side: 'BUY',
      kind: 'MARKET',
      quantity: 0.1,
      login: 123,
      server: 'Test',
    });
  });
  it('rejects confirmation if the connected account changes during review', async () => {
    applyLiveSnapshot(live());
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const user = userEvent.setup();
    render(
      <LiveOrderTicket
        symbol="XAUUSD"
        symbolInfo={info}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Live buy XAUUSD' }));
    act(() =>
      applyLiveSnapshot({ ...live(), account: { ...live().account, login: 999 } }),
    );
    await user.click(screen.getByRole('button', { name: 'Send to MT5' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('account changed'),
    );
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('updates account balance in its panel without any REST polling', () => {
    applyLiveSnapshot(live());
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <LiveTradingPanel report="positions" />
      </QueryClientProvider>,
    );
    expect(screen.getByLabelText('MT5 positions')).toHaveTextContent('10,000.00USD');
    act(() =>
      applyLiveSnapshot({ ...live(), account: { ...live().account, balance: 12345 } }),
    );
    expect(screen.getByLabelText('MT5 positions')).toHaveTextContent('12,345.00USD');
    expect(fetcher).not.toHaveBeenCalled();
    client.clear();
  });
});
