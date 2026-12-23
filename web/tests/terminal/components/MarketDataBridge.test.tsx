import { act, cleanup, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MarketDataBridge } from '../../../src/features/terminal/components/market-data-bridge/MarketDataBridge.tsx';
import { useTradingStore } from '../../../src/features/terminal/services/store/store.tsx';
import { wsClient } from '../../../src/features/terminal/services/ws.ts';

vi.mock('../../../src/features/terminal/services/liveTrading.ts', () => ({
  startLiveTradingStream: () => () => {},
}));

class Socket {
  static instances: Socket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  send = vi.fn();
  constructor() {
    Socket.instances.push(this);
  }
  tick(symbol: string, bid: number) {
    this.onmessage?.({
      data: JSON.stringify({ symbol, bid, ask: bid + 1, occurredAt: Date.now() }),
    });
  }
}

let client: QueryClient;
beforeEach(() => {
  vi.useFakeTimers();
  Socket.instances = [];
  vi.stubGlobal('WebSocket', Socket);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  useTradingStore.setState({
    isReplaying: false,
    selectedSymbol: 'XAUUSD',
    chartLayoutSymbols: [],
    watchlistSymbolInterest: [],
    ticks: {},
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const mount = async () => {
  render(
    <QueryClientProvider client={client}>
      <MarketDataBridge />
    </QueryClientProvider>,
  );
  await act(() => vi.advanceTimersByTimeAsync(1));

  return Socket.instances[0]!;
};

it('resumes real ticks and fills candle history after a silent connection without remounting', async () => {
  const invalidations = vi.spyOn(client, 'invalidateQueries');
  const first = await mount();
  act(() => {
    first.onopen?.();
    first.tick('XAUUSD', 2700);
  });
  await act(() => vi.advanceTimersByTimeAsync(30));
  expect(useTradingStore.getState().ticks.XAUUSD?.bid).toBe(2700);
  invalidations.mockClear();
  await act(() => vi.advanceTimersByTimeAsync(16_000));
  expect(wsClient.state).toBe('reconnecting');
  // Demo auth must not paint a dead real socket green.
  act(() => wsClient.connect());
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  const second = Socket.instances[1]!;
  expect(second).toBeDefined();
  expect(wsClient.state).not.toBe('connected');
  act(() => {
    second.onopen?.();
    second.tick('XAUUSD', 2705);
  });
  await act(() => vi.advanceTimersByTimeAsync(30));
  expect(wsClient.state).toBe('connected');
  expect(useTradingStore.getState().ticks.XAUUSD?.bid).toBe(2705);
  expect(
    invalidations.mock.calls.filter(([options]) => options?.queryKey?.[0] === 'candles'),
  ).toHaveLength(1);
  expect(JSON.parse(second.send.mock.calls[0]![0])).toMatchObject({
    chartSymbols: ['XAUUSD'],
  });
});

it('reconnects all current charts and keeps watchlist changes on the same socket', async () => {
  const first = await mount();
  act(() => first.onopen?.());
  act(() =>
    useTradingStore.setState({
      chartLayoutSymbols: ['USSTEC', 'EURUSD'],
      watchlistSymbolInterest: ['XAUUSD', 'EURUSD'],
    }),
  );
  expect(Socket.instances).toHaveLength(1);
  expect(JSON.parse(first.send.mock.lastCall![0])).toMatchObject({
    chartSymbols: ['USSTEC', 'EURUSD'],
    watchlistSymbols: ['XAUUSD'],
  });
  await act(() => vi.advanceTimersByTimeAsync(17_000));
  const second = Socket.instances[1]!;
  act(() => {
    second.onopen?.();
    second.tick('USSTEC', 20_000);
    second.tick('EURUSD', 1.1);
  });
  await act(() => vi.advanceTimersByTimeAsync(30));
  expect(JSON.parse(second.send.mock.calls[0]![0]).chartSymbols).toEqual([
    'USSTEC',
    'EURUSD',
  ]);
  expect(useTradingStore.getState().ticks.USSTEC?.bid).toBe(20_000);
  expect(useTradingStore.getState().ticks.EURUSD?.bid).toBe(1.1);
});

it('leaves replay candle history alone when the live feed reconnects', async () => {
  useTradingStore.setState({ isReplaying: true });
  const invalidations = vi.spyOn(client, 'invalidateQueries');
  const first = await mount();
  act(() => first.onopen?.());
  await act(() => vi.advanceTimersByTimeAsync(17_000));
  act(() => Socket.instances[1]!.onopen?.());
  expect(
    invalidations.mock.calls.filter(([options]) => options?.queryKey?.[0] === 'candles'),
  ).toHaveLength(0);
});
