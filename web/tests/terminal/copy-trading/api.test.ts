import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiError } from '../../../src/shared/api/http.ts';
import { sessionStore } from '../../../src/features/auth/session.ts';
import {
  loadAuthConfig,
  resetAuthConfigForTests,
} from '../../../src/features/auth/api.ts';
import {
  confirmMapping,
  getDirectOrder,
  getTradingSummary,
  placeDirectOrder,
  getTradeRoutes,
  putTradeRoutes,
  resolveMapping,
} from '../../../src/features/copy-trading/api.ts';
import {
  createRequestId,
  isValidRequestId,
} from '../../../src/features/copy-trading/model/requestId.ts';
import { streamModeHeaders } from '../../../src/features/chart-assistant/model/trading-api.ts';

const json = (status: number, body: unknown) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

describe('copy trading API client', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    sessionStore.set({
      accessToken: 'token-a',
      refreshToken: 'refresh-a',
      user: { id: 'u1', email: 'a@example.test' },
    });
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStore.set(null);
  });

  it('reads the summary with the bearer token', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { dataSources: [], tradeAccounts: [] }));
    await getTradingSummary();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/trading/summary');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer token-a');
  });

  it('posts a direct order to the selected accounts exactly once', async () => {
    fetchMock.mockResolvedValueOnce(json(500, { detail: 'boom' }));
    const requestId = createRequestId('direct');
    await expect(
      placeDirectOrder({
        requestId,
        symbol: 'mt5-ic:EURUSD',
        side: 'BUY',
        kind: 'MARKET',
        quantity: 0.1,
        targets: [
          { instanceId: 'ic', tradeSymbol: 'EURUSDm' },
          { instanceId: 'ft', tradeSymbol: null },
        ],
      }),
    ).rejects.toThrow('boom');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/trading/copy/orders');
    expect(JSON.parse(init.body as string)).toMatchObject({
      requestId,
      symbol: 'mt5-ic:EURUSD',
      targets: [
        { instanceId: 'ic', tradeSymbol: 'EURUSDm' },
        { instanceId: 'ft', tradeSymbol: null },
      ],
    });
  });

  it('reads a direct-order record with its owner token', async () => {
    const record = {
      requestId: 'direct-123456',
      mode: 'live',
      symbol: 'mt5-ic:XAUUSD',
      side: 'BUY',
      kind: 'MARKET',
      quantity: 0.1,
      createdAt: 1,
      legs: [],
    };
    fetchMock.mockResolvedValueOnce(json(200, record));
    await expect(getDirectOrder(record.requestId)).resolves.toEqual(record);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/trading/copy/orders/direct-123456');
    expect(init.method).toBeUndefined();
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer token-a');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('encodes route, resolve and confirmation endpoints', async () => {
    fetchMock.mockImplementation(async () =>
      json(200, { revision: 2, routes: [], suggestions: [] }),
    );
    await getTradeRoutes();
    await putTradeRoutes({ revision: 2, routes: [] });
    await resolveMapping('ic', 'mt5-ic:BTCUSD');
    await confirmMapping('ic', 'BTCUSD', 'BTCUSD.m');
    const urls = fetchMock.mock.calls.map((call) => call[0]);
    expect(urls).toEqual([
      '/api/trading/copy/routes',
      '/api/trading/copy/routes',
      '/api/trading/copy/mapping/ic/resolve?symbol=mt5-ic%3ABTCUSD',
      '/api/trading/copy/mapping/ic/confirm',
    ]);
    expect(fetchMock.mock.calls[1]![1].method).toBe('PUT');
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body as string)).toEqual({
      revision: 2,
      routes: [],
    });
  });

  it('keeps structured mapping errors for the UI', async () => {
    fetchMock.mockResolvedValueOnce(
      json(409, {
        detail: {
          code: 'symbol_mapping_ambiguous',
          message: 'ambiguous',
          candidates: [{ symbol: 'BTCUSD.m' }, { symbol: 'BTCUSDc' }],
        },
      }),
    );
    const error = (await resolveMapping('ic', 'BTCUSD').catch(
      (reason) => reason,
    )) as ApiError;
    expect(error.code).toBe('symbol_mapping_ambiguous');
    expect(error.detail?.candidates).toHaveLength(2);
  });
});

describe('request ids and stream mode', () => {
  it('creates unique Core-valid request ids', () => {
    const ids = new Set(Array.from({ length: 50 }, () => createRequestId('fan')));
    expect(ids.size).toBe(50);
    for (const id of ids) {
      expect(isValidRequestId(id)).toBe(true);
    }
    expect(isValidRequestId('short')).toBe(false);
    expect(isValidRequestId('has space in it')).toBe(false);
  });

  it('asks for buffered AI events only behind trycloudflare', () => {
    expect(streamModeHeaders('quiet-river.trycloudflare.com')).toEqual({
      'X-ZoneTrading-Stream': 'buffered',
    });
    expect(streamModeHeaders('localhost')).toEqual({});
    expect(streamModeHeaders('trycloudflare.com.example.org')).toEqual({});
  });
});

describe('auth config', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetAuthConfigForTests();
  });

  it('loads the registration policy once and tolerates older Core', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        json(200, { registrationEnabled: false, guestAccess: true }),
      );
    vi.stubGlobal('fetch', fetchMock);
    const [first, second] = await Promise.all([loadAuthConfig(), loadAuthConfig()]);
    expect(first?.registrationEnabled).toBe(false);
    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    resetAuthConfigForTests();
    fetchMock.mockResolvedValueOnce(json(404, { detail: 'Not Found' }));
    expect(await loadAuthConfig()).toBeNull();
  });
});
