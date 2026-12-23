import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionStore } from '../../../src/features/auth/session.ts';

import { getSymbols } from '../../../src/features/market-data/api.ts';
import {
  fetchMarket,
  fetchLegacyMarket,
  fetchMarketRoute,
  marketRouteUrl,
  resetMarketRoutesForTests,
} from '../../../src/features/market-data/marketRoutes.ts';
import {
  LEGACY_MARKET_SOCKET_PATH,
  MARKET_SOCKET_PATH,
  marketSocketUrl,
  marketTickKey,
  reportMarketSocketClosedBeforeOpen,
  reportMarketSocketOpen,
  resetMarketSocketForTests,
} from '../../../src/features/market-data/socket.ts';
import {
  MT5_SOURCE,
  formatSymbolId,
  isMt5ChartSource,
  isTradableSymbol,
  dedupeServerSymbols,
  marketCategoryOptions,
  loadMarketSources,
  marketSourceLabel,
  marketSourceOptions,
  marketSymbolCode,
  marketSymbolKey,
  matchesMarketSymbol,
  matchesTradingSymbol,
  parseSymbolId,
  rememberMarketSources,
  resetMarketSourcesForTests,
  serverSymbolDrawingIdentity,
  symbolSource,
} from '../../../src/features/market-data/source.ts';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

it('pages named MT5 history before discovery without treating external feeds as MT5', () => {
  expect(isMt5ChartSource('EURUSD')).toBe(true);
  expect(isMt5ChartSource('mt5-ftmo:XAUUSD')).toBe(true);
  expect(isMt5ChartSource('binance:BTCUSDT')).toBe(false);
  expect(isMt5ChartSource('custom-feed:GOLD')).toBe(false);
});

const sources = [
  { id: 'mt5', label: 'MetaTrader 5', status: 'available' },
  { id: 'binance', label: 'Binance Spot', status: 'unavailable' },
];

beforeEach(() => {
  sessionStore.set(null);
  resetMarketRoutesForTests();
  resetMarketSourcesForTests();
  resetMarketSocketForTests();
});
afterEach(() => {
  sessionStore.set(null);
  vi.unstubAllGlobals();
});

function signIn(accessToken = 'test-market-token') {
  sessionStore.set({
    accessToken,
    refreshToken: 'test-market-refresh',
    user: { id: 'market-user', email: 'market@example.test' },
  });
}

describe('market symbol id grammar', () => {
  it('allows another MT5 feed through an explicit target without granting the feed execution rights', () => {
    const symbol = { id: 'mt5-abc:EURUSD', source: 'mt5-abc', tradable: false };
    expect(isTradableSymbol(symbol)).toBe(false);
    expect(isTradableSymbol(symbol, 'abc')).toBe(true);
    expect(isTradableSymbol(symbol, 'other')).toBe(true);
    expect(isTradableSymbol(symbol, 'INVALID')).toBe(false);
    expect(isTradableSymbol('mt5-abc:EURUSD', 'other')).toBe(true);
    expect(isTradableSymbol('unknown:EURUSD', 'other')).toBe(false);
    expect(isTradableSymbol('binance:BTCUSDT', 'abc')).toBe(false);
    expect(matchesTradingSymbol('EURUSD', 'mt5-abc:EURUSD', 'abc')).toBe(true);
    expect(matchesTradingSymbol('EURUSD', 'mt5-other:EURUSD', 'abc')).toBe(false);
    expect(matchesTradingSymbol('EURUSDm', 'mt5-other:EURUSD', 'abc', 'EURUSDm')).toBe(
      true,
    );
    expect(matchesTradingSymbol('EURUSD', 'mt5-other:EURUSD', 'abc', 'EURUSDm')).toBe(
      false,
    );
  });
  it('keeps bare ids and unregistered prefixes on MT5', () => {
    expect(parseSymbolId('XAUUSD', ['binance'])).toEqual({
      source: 'mt5',
      code: 'XAUUSD',
    });
    expect(parseSymbolId('US30.cash', ['binance'])).toEqual({
      source: 'mt5',
      code: 'US30.cash',
    });
    expect(parseSymbolId('vn:VNM', ['binance'])).toEqual({
      source: 'mt5',
      code: 'vn:VNM',
    });
    expect(parseSymbolId('mt5:XAUUSD', ['mt5', 'binance']).source).toBe('mt5');
  });

  it('parses registered prefixes and formats MT5 bare', () => {
    expect(parseSymbolId('binance:BTCUSDT', ['binance'])).toEqual({
      source: 'binance',
      code: 'BTCUSDT',
    });
    expect(formatSymbolId(MT5_SOURCE, 'XAUUSD')).toBe('XAUUSD');
    expect(formatSymbolId('binance', 'BTCUSDT')).toBe('binance:BTCUSDT');
    expect(() => formatSymbolId('Bad Source', 'X')).toThrow();
  });

  it('prefers symbol metadata over the id grammar', () => {
    expect(symbolSource({ id: 'BTCUSDT', source: 'binance' })).toBe('binance');
    expect(symbolSource(null)).toBe('mt5');
  });

  it('treats only MT5 symbols not marked read-only as tradable', () => {
    expect(isTradableSymbol('XAUUSD')).toBe(true);
    expect(isTradableSymbol({ id: 'XAUUSD', source: 'mt5', tradable: false })).toBe(
      false,
    );
    expect(isTradableSymbol({ id: 'binance:BTCUSDT', source: 'binance' })).toBe(false);
    // Before sources load, a prefixed id is never assumed to be MT5.
    expect(isTradableSymbol('binance:BTCUSDT')).toBe(false);
  });
});

describe('market symbol selection keys', () => {
  it('uses server names and logos in deduplicated source options', () => {
    const options = marketSourceOptions([
      {
        id: 'mt5-ic:XAUUSD',
        source: 'mt5-ic',
        server: 'ICMarkets-Demo',
        logoUrl: 'https://example.test/ic.svg',
      },
      { id: 'mt5-ic:EURUSD', source: 'mt5-ic' },
      { id: 'mt5-ftmo:XAUUSD', source: 'mt5-ftmo' },
    ]);
    expect(options).toEqual([
      {
        id: 'server:icmarkets-demo',
        label: 'ICMarkets-Demo',
        logoUrl: 'https://example.test/ic.svg',
        sourceIds: ['mt5-ic'],
      },
      {
        id: 'source:mt5-ftmo',
        label: 'MT5',
        logoUrl: undefined,
        sourceIds: ['mt5-ftmo'],
      },
    ]);
    expect(marketSourceLabel('mt5-ftmo')).toBe('MT5');
    expect(marketSourceLabel('mt5-ftmo', undefined, 'default')).toBe('MT5');
    expect(marketSourceLabel('vn-stock', undefined, 'Chứng khoán VN')).toBe('VN Stocks');
    expect(marketSymbolCode('mt5-win58i:XAUUSD')).toBe('XAUUSD');
    expect(marketSymbolCode('binance:BTCUSDT')).toBe('binance:BTCUSDT');
  });

  it('groups provider aliases with the same server and lists market categories', () => {
    const options = marketSourceOptions([
      { id: 'mt5-one:XAUUSD', source: 'mt5-one' },
      {
        id: 'mt5-one:EURUSD',
        source: 'mt5-one',
        server: 'Broker-Demo',
        logoUrl: 'https://example.test/broker.svg',
      },
      {
        id: 'mt5-two:XAUUSD',
        source: 'mt5-two',
        server: 'broker-demo',
      },
    ]);

    expect(options).toEqual([
      {
        id: 'server:broker-demo',
        label: 'Broker-Demo',
        logoUrl: 'https://example.test/broker.svg',
        sourceIds: ['mt5-one', 'mt5-two'],
      },
    ]);
    expect(
      marketCategoryOptions([
        { category: 'Forex' },
        { category: 'FOREX' },
        { category: 'Indices' },
        {},
      ]),
    ).toEqual([
      { id: 'forex', label: 'Forex' },
      { id: 'indices', label: 'Indices' },
    ]);
  });

  it('uses one chart/drawing identity for duplicate MT5 symbols on the same server', () => {
    const symbols = [
      {
        id: 'mt5-one:XAUUSD',
        name: 'XAUUSD',
        source: 'mt5-one',
        server: 'ICMarkets-Demo',
      },
      {
        id: 'mt5-two:XAUUSD',
        name: 'XAUUSD',
        source: 'mt5-two',
        server: 'icmarkets-demo',
      },
      {
        id: 'mt5-three:XAUUSD',
        name: 'XAUUSD',
        source: 'mt5-three',
        server: 'FTMO-Demo',
      },
    ];
    const identity = serverSymbolDrawingIdentity(symbols[0], symbols);

    expect(identity).toMatchObject({
      key: '["mt5-server-symbol","icmarkets-demo","XAUUSD"]',
      server: 'ICMarkets-Demo',
      symbol: 'XAUUSD',
      legacySymbols: ['XAUUSD', 'mt5-one:XAUUSD', 'mt5-two:XAUUSD'],
    });
    expect(dedupeServerSymbols(symbols, 'mt5-two:XAUUSD').map((item) => item.id)).toEqual(
      ['mt5-two:XAUUSD', 'mt5-three:XAUUSD'],
    );
    expect(
      serverSymbolDrawingIdentity(
        { id: 'oanda:XAUUSD', name: 'XAUUSD', source: 'oanda', server: 'OANDA' },
        symbols,
      ),
    ).toBeUndefined();
  });

  it('selects prefixed ids for other sources and keeps MT5 names', () => {
    expect(marketSymbolKey({ id: 'XAUUSD', name: 'XAUUSD' })).toBe('XAUUSD');
    expect(marketSymbolKey({ name: 'EURUSD' })).toBe('EURUSD');
    expect(marketSymbolKey({ id: 'binance:BTCUSDT', name: 'BTCUSDT' })).toBe(
      'binance:BTCUSDT',
    );
  });

  it('never matches a bare MT5 name to another source row', () => {
    const binance = { id: 'binance:BTCUSDT', name: 'BTCUSDT', source: 'binance' };
    expect(matchesMarketSymbol(binance, 'binance:BTCUSDT')).toBe(true);
    expect(matchesMarketSymbol(binance, 'BTCUSDT')).toBe(false);
    expect(matchesMarketSymbol({ id: 'XAUUSD', name: 'XAUUSD' }, 'XAUUSD')).toBe(true);
    expect(matchesMarketSymbol({ id: 'XAUUSD', name: 'XAUUSD' }, undefined)).toBe(false);
  });

  it('learns source prefixes from symbol payloads without trusting MT5 ids', () => {
    expect(symbolSource('binance:BTCUSDT')).toBe('mt5');
    rememberMarketSources(['binance', 'mt5', 'Bad Source', null]);
    expect(symbolSource('binance:BTCUSDT')).toBe('binance');
    expect(symbolSource('XAUUSD')).toBe('mt5');
    expect(isTradableSymbol('binance:BTCUSDT')).toBe(false);
  });
});

describe('market sources', () => {
  it('shares one in-flight request and registers source prefixes', async () => {
    const request = vi.fn(async (_url: RequestInfo | URL) => json(200, sources));
    vi.stubGlobal('fetch', request);
    const [first, second] = await Promise.all([loadMarketSources(), loadMarketSources()]);
    expect(first).toEqual(sources);
    expect(second).toBe(first);
    expect(request).toHaveBeenCalledOnce();
    expect(String(request.mock.calls[0]![0])).toBe('/api/market/sources');
    expect(parseSymbolId('binance:ETHUSDT').source).toBe('binance');
    expect(isTradableSymbol('binance:ETHUSDT')).toBe(false);
  });

  it('falls back to MT5 only when an older Core has no market routes', async () => {
    const request = vi.fn(async () => json(404, { detail: 'Not Found' }));
    vi.stubGlobal('fetch', request);
    const value = await loadMarketSources();
    expect(value.map((item) => item.id)).toEqual(['mt5']);
    // There is no legacy sources route, so no second request is made.
    expect(request).toHaveBeenCalledOnce();
  });
});

describe('market route fallback', () => {
  it('authenticates MT5-only replay, footprint and depth without changing route fallback', async () => {
    const request = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      json(200, {}),
    );
    vi.stubGlobal('fetch', request);
    signIn();
    for (const resource of ['replay-ticks/XAUUSD', 'footprint/XAUUSD', 'depth/XAUUSD']) {
      await fetchLegacyMarket(resource);
    }
    expect(
      request.mock.calls.every(
        ([, init]) =>
          new Headers(init?.headers).get('Authorization') === 'Bearer test-market-token',
      ),
    ).toBe(true);
    expect(marketRouteUrl('symbols')).toBe('/api/market/symbols');
  });
  it('authenticates history, sources and health with the current session', async () => {
    const request = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const token = new Headers(init?.headers).get('Authorization');

      return json(token === 'Bearer test-market-token' ? 200 : 401, {});
    });
    vi.stubGlobal('fetch', request);
    signIn();
    const abort = new AbortController();
    const headers = new Headers({ 'X-Market-Test': 'preserved' });
    expect(
      (await fetchMarket('candles/XAUUSD', { signal: abort.signal, headers })).ok,
    ).toBe(true);
    expect((await fetchMarketRoute('sources', undefined, { legacy: null }))?.ok).toBe(
      true,
    );
    expect((await fetchMarket('health')).ok).toBe(true);
    const init = request.mock.calls[0]![1]!;
    expect(init.signal).toBe(abort.signal);
    expect(new Headers(init.headers).get('X-Market-Test')).toBe('preserved');
    expect(headers.has('Authorization')).toBe(false);
  });

  it('keeps authentication on legacy fallback and reads refreshed/logout sessions', async () => {
    const request = vi.fn(async (url: RequestInfo | URL, _init?: RequestInit) =>
      String(url).startsWith('/api/market/')
        ? json(404, { detail: 'Not Found' })
        : json(200, {}),
    );
    vi.stubGlobal('fetch', request);
    signIn();
    await fetchMarket('health');
    signIn('test-refreshed-token');
    await fetchMarket('health');
    sessionStore.set(null);
    await fetchMarket('health');
    expect(
      request.mock.calls.map(([, init]) =>
        new Headers(init?.headers).get('Authorization'),
      ),
    ).toEqual([
      'Bearer test-market-token',
      'Bearer test-market-token',
      'Bearer test-refreshed-token',
      null,
    ]);
  });

  it('uses /api/market first and keeps structured 404 responses', async () => {
    const request = vi.fn(async () =>
      json(404, { detail: { code: 'symbol_not_found', message: 'Unknown' } }),
    );
    vi.stubGlobal('fetch', request);
    const response = await fetchMarket('candles/binance%3AXXX?timeframe=1m');
    expect(response.status).toBe(404);
    expect(request).toHaveBeenCalledOnce();
    expect(marketRouteUrl('symbols')).toBe('/api/market/symbols');
  });

  it('retries a missing route once on /api/mt5 and remembers the legacy Core', async () => {
    const request = vi.fn(async (url: RequestInfo | URL) =>
      String(url).startsWith('/api/market/')
        ? json(404, { detail: 'Not Found' })
        : json(200, { candles: [] }),
    );
    vi.stubGlobal('fetch', request);
    const response = await fetchMarket('candles/XAUUSD?timeframe=1m');
    expect(response.ok).toBe(true);
    expect(request.mock.calls.map((call) => String(call[0]))).toEqual([
      '/api/market/candles/XAUUSD?timeframe=1m',
      '/api/mt5/candles/XAUUSD?timeframe=1m',
    ]);
    await fetchMarket('health');
    expect(String(request.mock.calls[2]![0])).toBe('/api/mt5/health');
    expect(marketRouteUrl('symbols')).toBe('/api/mt5/symbols');
    expect(await fetchMarketRoute('sources', undefined, { legacy: null })).toBeNull();
  });

  it('normalizes symbols from older Core as MT5', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(200, [
          { name: 'XAUUSD' },
          { id: 'binance:BTCUSDT', name: 'BTCUSDT', source: 'binance', tradable: false },
        ]),
      ),
    );
    const symbols = await getSymbols(new AbortController().signal);
    expect(symbols[0]).toMatchObject({ id: 'XAUUSD', name: 'XAUUSD', source: 'mt5' });
    expect(symbols[1]).toMatchObject({ id: 'binance:BTCUSDT', source: 'binance' });
  });
});

describe('market socket', () => {
  it('authenticates both websocket paths and uses refreshed tokens on reconnect', () => {
    const location = { protocol: 'http:', host: '127.0.0.1:3000' };
    signIn('test-token+with/reserved=characters');
    const first = new URL(marketSocketUrl(location));
    expect(first.protocol).toBe('ws:');
    expect(first.searchParams.get('access_token')).toBe(
      'test-token+with/reserved=characters',
    );
    reportMarketSocketClosedBeforeOpen();
    reportMarketSocketClosedBeforeOpen();
    signIn('test-refreshed-token');
    const next = new URL(marketSocketUrl({ protocol: 'https:', host: 'share.test' }));
    expect(next.protocol).toBe('wss:');
    expect(next.pathname).toBe(LEGACY_MARKET_SOCKET_PATH);
    expect(next.searchParams.get('access_token')).toBe('test-refreshed-token');
    sessionStore.set(null);
    expect(new URL(marketSocketUrl(location)).search).toBe('');
  });

  it('renews an expired JWT instead of falling back to the legacy socket path', () => {
    const location = { protocol: 'https:', host: 'share.test' };
    const payload = btoa(JSON.stringify({ sub: 'u', exp: 1 }));
    signIn(`h.${payload}.s`);
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    reportMarketSocketClosedBeforeOpen();
    reportMarketSocketClosedBeforeOpen();
    expect(new URL(marketSocketUrl(location)).pathname).toBe(MARKET_SOCKET_PATH);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
    sessionStore.set(null);
  });

  it('uses one market socket path and falls back after repeated failed opens', () => {
    const location = { protocol: 'https:', host: 'example.test' };
    expect(marketSocketUrl(location)).toBe(`wss://example.test${MARKET_SOCKET_PATH}`);
    reportMarketSocketClosedBeforeOpen();
    reportMarketSocketOpen();
    reportMarketSocketClosedBeforeOpen();
    expect(marketSocketUrl(location)).toBe(`wss://example.test${MARKET_SOCKET_PATH}`);
    reportMarketSocketClosedBeforeOpen();
    expect(marketSocketUrl(location)).toBe(
      `wss://example.test${LEGACY_MARKET_SOCKET_PATH}`,
    );
  });

  it('addresses ticks by the requested id when Core echoes it', () => {
    expect(marketTickKey({ symbol: 'XAUUSDc', requestedSymbol: 'XAUUSD' })).toBe(
      'XAUUSD',
    );
    expect(marketTickKey({ symbol: 'XAUUSD' })).toBe('XAUUSD');
    expect(marketTickKey({ symbol: 1 })).toBeNull();
  });
});
