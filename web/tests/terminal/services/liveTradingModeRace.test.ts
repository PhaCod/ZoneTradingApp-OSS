import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  changeTradingMode,
  refreshLiveTrading,
  useLiveTradingStore,
} from '../../../src/features/terminal/services/liveTrading.ts';

describe('changeTradingMode race guard (Issue #1)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    useLiveTradingStore.setState({
      account: null,
      identity: null,
      positions: [],
      chartPositions: [],
      orders: [],
      mode: 'paper',
      liveAllowed: true,
      connected: true,
      lastSeen: 0,
      sampledAt: 0,
      error: null,
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('discards stale /state poll started while PUT /session is in flight', async () => {
    let resolvePut!: () => void;
    let resolveStaleState!: (value: Response) => void;
    let stateCalls = 0;

    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/session') && init?.method === 'PUT') {
        return new Promise<Response>((resolve) => {
          resolvePut = () =>
            resolve(
              new Response(JSON.stringify({ mode: 'live' }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              }),
            );
        });
      }
      if (url.endsWith('/state')) {
        stateCalls++;
        if (stateCalls === 1) {
          // Stale poll initiated while PUT /session is still in flight
          return new Promise<Response>((resolve) => {
            resolveStaleState = resolve;
          });
        }

        return Promise.resolve(
          new Response(
            JSON.stringify({
              eventType: 'TradingSnapshot',
              mode: 'live',
              liveAllowed: true,
              connected: true,
              asOf: Date.now() + 1000,
              account: {
                login: 2001,
                server: 'Exness-Real',
                balance: 5000,
                equity: 5000,
                margin: 0,
                freeMargin: 5000,
                profit: 0,
                leverage: 100,
                currency: 'USD',
                tradingAllowed: true,
              },
              positions: [],
              orders: [],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }

      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    }) as unknown as typeof fetch;

    const switchPromise = changeTradingMode('live');
    // Simulate 1s poll firing mid-PUT
    const stalePoll = refreshLiveTrading();

    resolvePut();
    await switchPromise;

    // Now resolve the stale mid-PUT poll with old paper mode
    resolveStaleState(
      new Response(
        JSON.stringify({
          eventType: 'TradingSnapshot',
          mode: 'paper',
          liveAllowed: true,
          connected: true,
          asOf: Date.now() + 2000,
          account: {
            login: 1,
            server: 'ZoneTrading Paper',
            balance: 100000,
            equity: 100000,
            margin: 0,
            freeMargin: 100000,
            profit: 0,
            leverage: 100,
            currency: 'USD',
            tradingAllowed: true,
          },
          positions: [],
          orders: [],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    await stalePoll;

    expect(stateCalls).toBe(2);
    expect(useLiveTradingStore.getState().mode).toBe('live');
    expect(useLiveTradingStore.getState().account?.login).toBe(2001);
  });
});
