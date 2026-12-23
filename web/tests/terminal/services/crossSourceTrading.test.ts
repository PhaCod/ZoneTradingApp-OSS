import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionStore } from '../../../src/features/auth/session.ts';
import {
  applyLiveSnapshot,
  sendLiveTrade,
  useLiveTradingStore,
  type LiveSnapshot,
} from '../../../src/features/terminal/services/liveTrading.ts';
import { useTradingStore } from '../../../src/features/terminal/services/store/store.tsx';
import { loadTradeSymbolMapping } from '../../../src/features/terminal/services/tradeSymbolMapping.ts';
import { replayInstrument } from '../../../src/features/terminal/pages/trading/replay-order-ticket/helpers.ts';
import type { Symbol as MarketSymbol } from '../../../src/features/terminal/services/schemas.ts';
import { liveOverlayBook } from '../../../src/features/terminal/pages/trading/live-order-overlay/helpers.ts';
import { resetTradeRoutesForTests } from '../../../src/features/copy-trading/hooks/useTradeRoutes.ts';

const symbol = 'mt5-data:XAUUSD';
const mapping = {
  instanceId: 'ftmo',
  symbol,
  dataSymbol: 'XAUUSD',
  tradeSymbol: 'XAUUSDm',
  rule: 'pair',
  exists: true,
};
const routes = {
  revision: 1,
  routes: [
    {
      sourceId: 'mt5-data',
      targetInstanceId: 'ftmo',
      rules: { pairs: { XAUUSD: 'XAUUSDm' }, prefix: '', suffix: '' },
    },
  ],
};
const snapshot = (instanceId = 'ftmo'): LiveSnapshot => ({
  instanceId,
  mode: 'live',
  liveAllowed: true,
  eventType: 'TradingSnapshot',
  asOf: Date.now(),
  account: {
    login: 42,
    server: 'FTMO-Test',
    company: 'Fake',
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
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
const order = {
  action: 'place' as const,
  symbol,
  side: 'BUY' as const,
  kind: 'LIMIT' as const,
  quantity: 0.1,
  price: 2600,
  stopLoss: 2590,
  takeProfit: 2620,
};

beforeEach(() => {
  resetTradeRoutesForTests();
  sessionStore.set({
    accessToken: 'fake',
    refreshToken: 'fake-refresh',
    user: { id: 'owner', email: 'owner@example.test' },
  });
  useTradingStore.setState({ isReplaying: false });
  useLiveTradingStore.setState({ sampledAt: 0 });
  applyLiveSnapshot(snapshot());
});
afterEach(() => {
  sessionStore.set(null);
  vi.unstubAllGlobals();
});

describe('separate chart feed and execution account', () => {
  it('keeps the qualified chart id in ticket instruments and matches overlays only after mapping', () => {
    const info = {
      id: symbol,
      name: 'XAUUSD',
      source: 'mt5-data',
      contractSize: 100,
      tickValue: 1,
      tickSize: 0.01,
    } as MarketSymbol;
    expect(replayInstrument(info, symbol)?.symbol).toBe(symbol);
    useTradingStore.setState({ symbols: [info] });
    useLiveTradingStore.setState({
      positions: [
        {
          id: '99',
          accountId: '42',
          symbolName: 'XAUUSDm',
          side: 'LONG',
          quantity: 0.1,
          entryPrice: 2600,
          stopLoss: 2590,
          takeProfit: 2620,
          openedAt: '2026-12-06',
          unrealizedPnl: 0,
          margin: 0,
        },
      ],
    });
    expect(liveOverlayBook(symbol).positions).toEqual([]);
    const positions = liveOverlayBook(symbol, 'XAUUSDm').positions;
    expect(positions).toHaveLength(1);
    expect(positions[0]).toMatchObject({
      id: '99',
      symbol,
      stopLoss: 2590,
      takeProfit: 2620,
      instrument: { symbol },
    });
    expect(liveOverlayBook(symbol, 'AnotherGold').positions).toEqual([]);
  });
  it('checks the mapping then sends the original qualified source only to FTMO, with unchanged prices', async () => {
    const writes: { path: string; body: Record<string, unknown> }[] = [];
    const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
      if (path.includes('/copy/routes')) {
        return json(routes);
      }
      if (path.includes('/resolve?')) {
        expect(new URL(path, 'http://localhost').searchParams.get('symbol')).toBe(symbol);
        expect(new URL(path, 'http://localhost').searchParams.get('tradeSymbol')).toBe(
          'XAUUSDm',
        );

        return json(mapping);
      }
      if (options?.method === 'POST') {
        writes.push({ path, body: JSON.parse(options.body as string) });

        return json({ retcode: 10009 });
      }

      return json(snapshot());
    });
    vi.stubGlobal('fetch', fetcher);
    await sendLiveTrade(order, useLiveTradingStore.getState().account!, 'XAUUSDm');
    expect(writes).toEqual([
      {
        path: '/api/trading/instances/ftmo/trade',
        body: expect.objectContaining({ ...order, login: 42, server: 'FTMO-Test' }),
      },
    ]);
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(
      1,
    );
    expect(
      fetcher.mock.calls.some(
        ([path]) => path === '/api/trading/trade' || path.includes('/instances/data/'),
      ),
    ).toBe(false);
  });

  it.each([403, 409, 422, 503])(
    'never sends after mapping/permission failure %s',
    async (status) => {
      const fetcher = vi.fn(async (path: string) => {
        if (path.includes('/copy/routes')) {
          return json(routes);
        }
        expect(path).toContain('/copy/mapping/ftmo/resolve?');

        return json(
          { detail: { code: 'mapping_refused', message: 'Mapping refused.' } },
          status,
        );
      });
      vi.stubGlobal('fetch', fetcher);
      await expect(sendLiveTrade(order)).rejects.toThrow('Mapping refused');
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(fetcher.mock.calls[1]?.[0]).toContain('/copy/mapping/ftmo/resolve?');
    },
  );

  it.each(['instance', 'owner', 'mode', 'replay'])(
    'rejects %s changes while mapping is loading',
    async (change) => {
      const fetcher = vi.fn(async (path: string) => {
        if (path.includes('/copy/routes')) {
          return json(routes);
        }
        if (change === 'instance') {
          applyLiveSnapshot(snapshot('other'));
        }
        if (change === 'owner') {
          sessionStore.set(null);
        }
        if (change === 'mode') {
          useLiveTradingStore.setState({ mode: 'paper' });
        }
        if (change === 'replay') {
          useTradingStore.setState({ isReplaying: true });
        }

        return json(mapping);
      });
      vi.stubGlobal('fetch', fetcher);
      await expect(sendLiveTrade(order)).rejects.toThrow('account changed');
      expect(fetcher).toHaveBeenCalledTimes(2);
    },
  );

  it('rejects a changed or invalid target without a POST', async () => {
    const fetcher = vi.fn(async (path: string) =>
      path.includes('/copy/routes') ? json(routes) : json(mapping),
    );
    vi.stubGlobal('fetch', fetcher);
    await expect(sendLiveTrade(order, undefined, 'XAUUSD')).rejects.toThrow(
      'mapping changed',
    );
    fetcher.mockImplementation(async (path: string) =>
      path.includes('/copy/routes')
        ? json(routes)
        : json({ ...mapping, instanceId: 'data' }),
    );
    await expect(sendLiveTrade(order)).rejects.toThrow('Invalid trading symbol mapping');
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('reports that no order was sent when the mapping read loses its connection', async () => {
    const fetcher = vi.fn(async () => {
      throw new TypeError('Network unavailable');
    });
    vi.stubGlobal('fetch', fetcher);
    await expect(sendLiveTrade(order)).rejects.toThrow('No order was sent');
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('shares concurrent reads but refetches for the next submission', async () => {
    const completions: ((response: Response) => void)[] = [];
    const fetcher = vi.fn(
      () => new Promise<Response>((resolve) => completions.push(resolve)),
    );
    vi.stubGlobal('fetch', fetcher);
    const account = { instanceId: 'ftmo', login: 42, server: 'FTMO-Test' };
    const first = loadTradeSymbolMapping(account, symbol);
    const second = loadTradeSymbolMapping(account, symbol);
    expect(first).toBe(second);
    expect(fetcher).toHaveBeenCalledOnce();
    completions.shift()?.(json(routes));
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    completions.shift()?.(json(mapping));
    await Promise.all([first, second]);
    const next = loadTradeSymbolMapping(account, symbol);
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
    completions.shift()?.(json(mapping));
    await next;
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
