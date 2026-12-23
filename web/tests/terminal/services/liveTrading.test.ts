import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  applyLiveSnapshot,
  changeTradingMode,
  sendLiveTrade,
  startLiveTradingStream,
  useLiveTradingStore,
  type LiveSnapshot,
} from '../../../src/features/terminal/services/liveTrading.ts';
import { useTradingStore } from '../../../src/features/terminal/services/store/store.tsx';
import { sessionStore } from '../../../src/features/auth/session.ts';
const snapshot = (asOf = Date.now()): LiveSnapshot => ({
  eventType: 'TradingSnapshot',
  asOf,
  account: {
    login: 123,
    server: 'Test',
    company: 'Test',
    brokerLogoUrl: null,
    tradeMode: 0,
    currency: 'USD',
    balance: 10000,
    equity: 10010,
    margin: 100,
    freeMargin: 9910,
    tradingAllowed: true,
  },
  positions: [
    {
      id: '99',
      accountId: '123',
      symbolName: 'XAUUSD',
      side: 'LONG',
      quantity: 1,
      entryPrice: 100,
      currentPrice: 101,
      unrealizedPnl: 100,
      stopLoss: 90,
      takeProfit: 110,
      openedAt: '2026-01-01',
      margin: 0,
    },
  ],
  orders: [],
});
beforeEach(() => {
  sessionStore.set(null);
  useTradingStore.setState({ isReplaying: false });
  useLiveTradingStore.setState({
    account: null,
    identity: null,
    positions: [],
    chartPositions: [],
    orders: [],
    connected: false,
    lastSeen: 0,
    sampledAt: 0,
    error: null,
    historyVersion: 0,
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe('MT5 account and execution', () => {
  it('binds every write to the assigned snapshot instance without default fallback', async () => {
    const assigned = { ...snapshot(), mode: 'live' as const, instanceId: 'abc' };
    applyLiveSnapshot(assigned);
    const reviewed = useLiveTradingStore.getState().account!;
    const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
      if (options?.method === 'POST') {
        expect(url).toBe('/api/trading/instances/abc/trade');

        return new Response(JSON.stringify({ retcode: 10009 }));
      }

      return new Response(JSON.stringify(assigned));
    });
    vi.stubGlobal('fetch', fetcher);
    for (const action of [
      'close',
      'cancel',
      'modify-position',
      'modify-order',
      'set-targets',
      'set-be-trigger',
      'place',
    ] as const) {
      await sendLiveTrade({ action, ticket: 99, symbol: 'mt5-abc:XAUUSD' }, reviewed);
    }
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(
      7,
    );
    expect(fetcher.mock.calls.some(([url]) => url === '/api/trading/trade')).toBe(false);
  });

  it('rejects a reviewed order when the instance changes despite identical broker login/server', async () => {
    applyLiveSnapshot({ ...snapshot(), mode: 'live', instanceId: 'abc' });
    const reviewed = useLiveTradingStore.getState().account!;
    applyLiveSnapshot({ ...snapshot(), mode: 'live', instanceId: 'other' });
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    await expect(
      sendLiveTrade({ action: 'close', ticket: 99 }, reviewed),
    ).rejects.toThrow('account changed');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('does not retry an instance permission error against the default terminal', async () => {
    applyLiveSnapshot({ ...snapshot(), mode: 'live', instanceId: 'abc' });
    const fetcher = vi.fn(
      async (_url: string) =>
        new Response(
          JSON.stringify({ detail: 'This trading account is not assigned to you.' }),
          { status: 403 },
        ),
    );
    vi.stubGlobal('fetch', fetcher);
    await expect(sendLiveTrade({ action: 'close', ticket: 99 })).rejects.toThrow(
      'not assigned',
    );
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]?.[0]).toBe('/api/trading/instances/abc/trade');
  });

  it('does not switch execution mode while an order request is pending', async () => {
    applyLiveSnapshot(snapshot());
    let finishOrder: (response: Response) => void = () => {};
    const fetcher = vi.fn(async (_url: string, options?: RequestInit) => {
      if (options?.method === 'POST') {
        return new Promise<Response>((resolve) => {
          finishOrder = resolve;
        });
      }

      return new Response(JSON.stringify(snapshot()));
    });
    vi.stubGlobal('fetch', fetcher);
    const trade = sendLiveTrade({ action: 'close', ticket: 99 });
    await expect(changeTradingMode('paper')).rejects.toThrow(
      'Wait for the current order request.',
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    finishOrder(new Response(JSON.stringify({ retcode: 10009, comment: 'Done' })));
    await trade;
    expect(fetcher.mock.calls.some(([, options]) => options?.method === 'PUT')).toBe(
      false,
    );
  });
  it('updates live P&L without replacing chart positions or account identity', () => {
    const first = snapshot(1);
    applyLiveSnapshot(first);
    const previous = useLiveTradingStore.getState();
    applyLiveSnapshot({
      ...first,
      asOf: 2,
      account: { ...first.account, equity: 10020 },
      positions: first.positions.map((p) => ({
        ...p,
        currentPrice: 102,
        unrealizedPnl: 200,
      })),
    });
    const next = useLiveTradingStore.getState();
    expect(next.account?.equity).toBe(10020);
    expect(next.positions[0]?.unrealizedPnl).toBe(200);
    expect(next.identity).toBe(previous.identity);
    expect(next.chartPositions).toBe(previous.chartPositions);
    expect(next.historyVersion).toBe(previous.historyVersion);
  });
  it('ignores an older HTTP snapshot after a newer socket/account update', () => {
    applyLiveSnapshot(snapshot(20));
    applyLiveSnapshot({
      ...snapshot(10),
      account: { ...snapshot().account, login: 999 },
    });
    expect(useLiveTradingStore.getState().account?.login).toBe(123);
  });
  it('blocks live requests from replay, stale data or a changed account', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    applyLiveSnapshot(snapshot());
    useTradingStore.setState({ isReplaying: true });
    await expect(sendLiveTrade({ action: 'close', ticket: 99 })).rejects.toThrow(
      'Exit replay',
    );
    useTradingStore.setState({ isReplaying: false });
    await expect(
      sendLiveTrade({ action: 'close', ticket: 99 }, { login: 999, server: 'Test' }),
    ).rejects.toThrow('account changed');
    useLiveTradingStore.setState({ lastSeen: Date.now() - 11000 });
    await expect(sendLiveTrade({ action: 'close', ticket: 99 })).rejects.toThrow(
      'Refresh',
    );
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('binds writes to login/server and refreshes immediately after a fill', async () => {
    applyLiveSnapshot(snapshot());
    const fetcher = vi.fn(
      async (_url: string, options?: RequestInit) =>
        new Response(
          JSON.stringify(
            options?.method === 'POST'
              ? {
                  order: '1',
                  deal: '2',
                  volume: 0.25,
                  price: 101,
                  retcode: 10009,
                  comment: 'Done',
                }
              : { ...snapshot(), positions: [] },
          ),
        ),
    );
    vi.stubGlobal('fetch', fetcher);
    await sendLiveTrade({ action: 'close', ticket: 99, quantity: 0.25 });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const body = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
    expect(body).toMatchObject({
      login: 123,
      server: 'Test',
      action: 'close',
      ticket: 99,
      quantity: 0.25,
    });
    expect(body.requestId).toBeTruthy();
    expect(useLiveTradingStore.getState().positions).toEqual([]);
  });
  it('never retries an uncertain write', async () => {
    applyLiveSnapshot(snapshot());
    const fetcher = vi.fn(async () => {
      throw new TypeError('network lost');
    });
    vi.stubGlobal('fetch', fetcher);
    await expect(
      sendLiveTrade({
        action: 'place',
        symbol: 'XAUUSD',
        side: 'BUY',
        kind: 'MARKET',
        quantity: 1,
      }),
    ).rejects.toThrow('Check positions and history');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('polls the owner-scoped gateway without account WebSockets and stops after unmount', async () => {
    vi.useFakeTimers();
    const socket = vi.fn();
    vi.stubGlobal('WebSocket', socket);
    const fetcher = vi.fn(
      async (_url: string) =>
        new Response(JSON.stringify(snapshot()), {
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetcher);
    const stop = startLiveTradingStream();
    await vi.advanceTimersByTimeAsync(1);
    expect(useLiveTradingStore.getState().connected).toBe(true);
    expect(socket).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2500);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls.every((call) => call[0] === '/api/trading/state')).toBe(
      true,
    );
    stop();
    await vi.advanceTimersByTimeAsync(30000);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
