import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionStore } from '../../../src/features/auth/session.ts';
import { refreshSession } from '../../../src/features/auth/api.ts';
import {
  applyLiveSnapshot,
  startLiveTradingStream,
  useLiveTradingStore,
  type LiveSnapshot,
} from '../../../src/features/terminal/services/liveTrading.ts';
import {
  _pipDecimals,
  useAuthStore,
  useTradingStore,
} from '../../../src/features/terminal/services/store/store.tsx';
import { api } from '../../../src/features/terminal/services/api.ts';
import { subscribeChartLegend } from '../../../src/features/terminal/pages/trading/chart-panel/subscribeChartLegend.ts';
import {
  buildFootprintFallbackRanges,
  MAX_FOOTPRINT_FALLBACK_CHUNKS,
} from '../../../src/features/terminal/pages/trading/useFootprintData.ts';

function makeSnapshot(overrides: Partial<LiveSnapshot> = {}): LiveSnapshot {
  return {
    eventType: 'TradingSnapshot',
    mode: 'paper',
    liveAllowed: false,
    asOf: 1_700_000_000_000,
    account: {
      login: 1,
      server: 'ZoneTrading Paper',
      company: 'ZoneTrading',
      brokerLogoUrl: null,
      tradeMode: 0,
      currency: 'USD',
      balance: 100000,
      equity: 100000,
      margin: 0,
      freeMargin: 100000,
    },
    positions: [],
    orders: [],
    ...overrides,
  };
}

describe('Issue #17 — Frontend stability & benchmarks', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    sessionStore.set(null);
    useLiveTradingStore.setState({
      mode: 'paper',
      liveAllowed: false,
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
    vi.useRealTimers();
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
    sessionStore.set(null);
  });

  it('routine token refresh for same user.id never wipes liveTradingStore (0 wipes)', async () => {
    sessionStore.set({
      accessToken: 'tok-1',
      refreshToken: 'ref-1',
      user: { id: 'u-1', email: 'a@test.com' },
    });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(makeSnapshot()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const stop = startLiveTradingStream();
    await vi.advanceTimersByTimeAsync(10);
    expect(useLiveTradingStore.getState().account?.login).toBe(1);

    let wipeCount = 0;
    const unsub = useLiveTradingStore.subscribe((state) => {
      if (state.account === null) {
        wipeCount++;
      }
    });

    // Routine refresh updates tokens for the same user.id
    sessionStore.set({
      accessToken: 'tok-2',
      refreshToken: 'ref-2',
      user: { id: 'u-1', email: 'a@test.com' },
    });

    expect(wipeCount).toBe(0);
    expect(useLiveTradingStore.getState().account?.login).toBe(1);

    unsub();
    stop();
  });

  it('expired refresh token stops 1s polling immediately (0 repeated 401 loops over 5s)', async () => {
    sessionStore.set({
      accessToken: 'expired-tok',
      refreshToken: 'expired-ref',
      user: { id: 'u-1', email: 'a@test.com' },
    });

    let stateCalls = 0;
    const fetchMock = vi.fn().mockImplementation((url: string | URL) => {
      const target = String(url);
      if (target.includes('/auth/refresh')) {
        return Promise.resolve(
          new Response(JSON.stringify({ detail: 'Refresh token expired' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (target.includes('/state')) {
        stateCalls++;

        return Promise.resolve(
          new Response(JSON.stringify({ detail: 'Unauthorized' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }

      return Promise.resolve(new Response('{}', { status: 200 }));
    });
    globalThis.fetch = fetchMock as typeof fetch;

    // refreshSession clears dead session on 401
    await expect(refreshSession()).rejects.toThrow();
    expect(sessionStore.getSnapshot()).toBeNull();

    // Start polling stream; initial 401 pauses 1s polling immediately
    const stop = startLiveTradingStream();
    await vi.advanceTimersByTimeAsync(10);
    const callsAfterFirstFailure = stateCalls;
    expect(callsAfterFirstFailure).toBe(1);

    // Advance 5 full seconds (5 polling intervals) -> 0 additional 401 loops
    await vi.advanceTimersByTimeAsync(5000);
    expect(stateCalls).toBe(callsAfterFirstFailure);
    stop();
  });

  it('guards 10 rapid account switches with reversed latency (0 race conditions) and clears store on logout', async () => {
    const posResolvers: Array<() => void> = [];
    const ordResolvers: Array<() => void> = [];

    vi.spyOn(api, 'getPositions').mockImplementation(
      (accountId?: string) =>
        new Promise((resolve) => {
          const id = accountId ?? '';
          posResolvers.push(() =>
            resolve([
              {
                id: `pos-${id}`,
                accountId: id,
                symbolName: 'XAUUSD',
                side: 'LONG',
                quantity: 1,
                entryPrice: 2000,
                currentPrice: 2001,
                unrealizedPnl: 100,
                margin: 0,
                openedAt: '2026-01-01T00:00:00Z',
              } as never,
            ]),
          );
        }),
    );
    vi.spyOn(api, 'getOrders').mockImplementation(
      (accountId?: string) =>
        new Promise((resolve) => {
          const id = accountId ?? '';
          ordResolvers.push(() =>
            resolve([
              {
                id: `ord-${id}`,
                accountId: id,
                symbolName: 'XAUUSD',
                side: 'BUY',
                type: 'LIMIT',
                status: 'PENDING',
                quantity: 1,
                price: 1990,
                filledQuantity: 0,
                avgFillPrice: null,
                createdAt: '2026-01-01T00:00:00Z',
                updatedAt: '2026-01-01T00:00:00Z',
              } as never,
            ]),
          );
        }),
    );
    vi.spyOn(api, 'logout').mockResolvedValue(undefined as never);

    const flights: Promise<void>[] = [];
    for (let i = 1; i <= 10; i++) {
      useTradingStore.getState().setActiveAccount(`acc-${i}`);
      flights.push(useTradingStore.getState().loadPositions());
      flights.push(useTradingStore.getState().loadOrders());
    }

    // Resolve newest first, then all stale responses in reverse order
    for (let i = posResolvers.length - 1; i >= 0; i--) {
      posResolvers[i]!();
      ordResolvers[i]!();
    }
    await Promise.all(flights);

    expect(useTradingStore.getState().activeAccountId).toBe('acc-10');
    expect(useTradingStore.getState().positions.map((p) => p.id)).toEqual(['pos-acc-10']);
    expect(useTradingStore.getState().orders.map((o) => o.id)).toEqual(['ord-acc-10']);

    // logout() clears useTradingStore
    useAuthStore.getState().logout();
    expect(useTradingStore.getState().activeAccountId).toBeNull();
    expect(useTradingStore.getState().positions).toEqual([]);
    expect(useTradingStore.getState().orders).toEqual([]);
  });

  it('separates server asOf from client Date.now() so client clock skew never freezes updates', () => {
    const clientNow = 1_800_000_600_000;
    vi.setSystemTime(clientNow);

    // Snapshot without server asOf must NOT set sampledAt to client Date.now()
    applyLiveSnapshot(makeSnapshot({ asOf: undefined }));
    expect(useLiveTradingStore.getState().sampledAt).toBe(0);

    // Subsequent snapshot with server asOf 10 minutes behind client clock is accepted
    const serverAsOf = clientNow - 600_000;
    applyLiveSnapshot(
      makeSnapshot({
        asOf: serverAsOf,
        account: {
          ...makeSnapshot().account,
          balance: 105000,
        },
      }),
    );
    expect(useLiveTradingStore.getState().account?.balance).toBe(105000);
    expect(useLiveTradingStore.getState().sampledAt).toBe(serverAsOf);
  });

  it('RAF-throttles crosshair legend updates (20 mousemoves -> 1 layout read & setState per frame)', () => {
    let handler: ((param: unknown) => void) | null = null;
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb);

      return rafQueue.length;
    });
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {});

    const getRectContainer = vi.fn(() => ({ left: 100 }));
    const getRectPanel = vi.fn(() => ({ left: 20 }));
    const setCrosshairTimeLabel = vi.fn();
    const setShowHoverVolume = vi.fn();
    const setLegend = vi.fn();
    const candleSeries = { data: () => [] };
    const volumeSeries = {};

    const cleanup = subscribeChartLegend({
      chart: {
        subscribeCrosshairMove: (cb: (param: unknown) => void) => {
          handler = cb;
        },
        timeScale: () => ({ width: () => 800, coordinateToLogical: () => 0 }),
      } as never,
      containerRef: {
        current: {
          getBoundingClientRect: getRectContainer,
          parentElement: { getBoundingClientRect: getRectPanel },
        },
      } as never,
      extendTimeScaleRef: { current: false },
      candleSeries: candleSeries as never,
      timeframeRef: { current: '1m' } as never,
      chartPrefsRef: { current: { showCrosshairVertical: true } } as never,
      setCrosshairTimeLabel,
      setShowHoverVolume,
      legendRestoredRef: { current: true },
      lastCandleRef: { current: null },
      legendVolRef: { current: 0 },
      setLegend,
      volumeSeries: volumeSeries as never,
    });

    for (let i = 1; i <= 20; i++) {
      handler!({
        point: { x: i * 10, y: 50 },
        time: 1_700_000_000 + i * 60,
        seriesData: new Map([
          [candleSeries, { time: 1_700_000_000 + i * 60, open: 100, high: 105, low: 99, close: 102 }],
          [volumeSeries, { value: 50 }],
        ]),
      });
    }

    // Before animation frame: 0 DOM reads, 0 state updates
    expect(getRectContainer).toHaveBeenCalledTimes(0);
    expect(setCrosshairTimeLabel).toHaveBeenCalledTimes(0);
    expect(rafQueue).toHaveLength(1);

    // Flush frame -> exactly 1 DOM read & 1 state update with the 20th point (x = 200)
    rafQueue[0]!(16);
    expect(getRectContainer).toHaveBeenCalledTimes(1);
    expect(getRectPanel).toHaveBeenCalledTimes(1);
    expect(setCrosshairTimeLabel).toHaveBeenCalledTimes(1);
    expect(setCrosshairTimeLabel).toHaveBeenCalledWith({
      x: 280,
      time: 1_700_000_000 + 20 * 60,
    });
    expect(setLegend).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it('caps footprint 404 fallback chunks and handles scientific notation in _pipDecimals', () => {
    // 1 hour block: without cap = 62 chunks; with cap <= MAX_FOOTPRINT_FALLBACK_CHUNKS (12)
    const ranges = buildFootprintFallbackRanges(0, 3_600_000);
    expect(ranges.length).toBeLessThanOrEqual(MAX_FOOTPRINT_FALLBACK_CHUNKS);
    expect(ranges[ranges.length - 1]![1]).toBe(3_600_000);

    expect(_pipDecimals(1e-7)).toBe(7);
    expect(_pipDecimals(2.5e-7)).toBe(8);
    expect(_pipDecimals(0.0001)).toBe(4);
    expect(_pipDecimals(0.01)).toBe(2);
    expect(_pipDecimals(1)).toBe(2);
    expect(_pipDecimals(null)).toBe(5);
  });
});
