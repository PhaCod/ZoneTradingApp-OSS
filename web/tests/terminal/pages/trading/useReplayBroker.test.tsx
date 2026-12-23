import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { api } from '../../../../src/features/terminal/services/api.ts';
import { useTradingStore } from '../../../../src/features/terminal/services/store/store.tsx';
import {
  activeReplaySession,
  beginReplaySession,
  placeReplayOrder,
  replayBrokerReady,
  submitReplayAction,
  synchronizedReplayAction,
  useReplayTradingStore,
} from '../../../../src/features/terminal/services/replayTradingStore.ts';
import {
  emptyReplayBook,
  runReplayEvents,
  type BrokerCommand,
  type ReplayQuote,
} from '../../../../src/features/terminal/services/replayBroker.ts';
import {
  reconcileReplayBook,
  resetReplayTrading,
  useReplayBroker,
} from '../../../../src/features/terminal/pages/trading/useReplayBroker.ts';

vi.mock('../../../../src/features/terminal/services/api.ts', () => ({
  api: { getReplayTicks: vi.fn(), getAdjacentReplayTick: vi.fn(), getCandles: vi.fn() },
}));
const start = 1_700_000_100_000;
const instrument = {
  symbol: 'XAUUSD',
  tickSize: 0.01,
  valuePerPrice: 100,
  minLot: 0.01,
  lotStep: 0.01,
  maxLot: 100,
};
const tick = (offset: number, bid = 100, ask = bid + 0.4, sequence = 0): ReplayQuote => ({
  symbol: 'XAUUSD',
  timeMs: start + offset,
  bid,
  ask,
  sequence,
  last: 0,
  volume: 0,
});
let rows: ReplayQuote[];
let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0 } },
  });
  rows = [tick(0), tick(10_000, 98), tick(80_000, 104), tick(300_000, 105)];
  vi.mocked(api.getCandles).mockReset().mockResolvedValue([]);
  vi.mocked(api.getReplayTicks)
    .mockReset()
    .mockImplementation(async (_symbol, from, to) =>
      rows.filter((t) => t.timeMs >= from && t.timeMs < to),
    );
  vi.mocked(api.getAdjacentReplayTick)
    .mockReset()
    .mockImplementation(async (_symbol, at, direction, _start, end, sequence) =>
      direction === 1
        ? (rows.find((t) => t.timeMs > at && t.timeMs <= end) ?? null)
        : ([...rows]
            .reverse()
            .find(
              (t) =>
                t.timeMs < at ||
                (t.timeMs === at && sequence != null && t.sequence < sequence),
            ) ?? null),
    );
  useReplayTradingStore.setState({
    sessions: [],
    activeId: null,
    loading: false,
    error: null,
    retry: 0,
    revision: 0,
  });
  useTradingStore.setState({
    isReplaying: false,
    replayPaused: true,
    replayStep: 'chart',
    replayCursorTimestamp: start,
    replayTickPosition: null,
  });
});
afterEach(() => {
  cleanup();
  client.clear();
});
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);
const activate = () => {
  useTradingStore.setState({ isReplaying: true });
};

describe('replay broker lifecycle and reconstruction', () => {
  it('waits for a real starting candle and never requests quotes for the Unix epoch', async () => {
    useTradingStore.setState({ isReplaying: true, replayCursorTimestamp: 0 });
    renderHook(() => useReplayBroker(['XAUUSD']), { wrapper });
    expect(activeReplaySession()).toBeUndefined();
    expect(api.getReplayTicks).not.toHaveBeenCalled();
    act(() => useTradingStore.setState({ replayCursorTimestamp: start }));
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    expect(activeReplaySession()!.startAt).toBe(start);
  });
  it('discards a failed old quote request when the user has already selected a newer time', async () => {
    let reject!: (error: Error) => void;
    vi.mocked(api.getReplayTicks).mockImplementationOnce(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    );
    renderHook(() => useReplayBroker(['XAUUSD']), { wrapper });
    act(activate);
    await waitFor(() => expect(reject).toBeDefined());
    act(() => useTradingStore.setState({ replayCursorTimestamp: start + 300_000 }));
    act(() => reject(new Error('Old history is unavailable')));
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    expect(activeReplaySession()!.cursor).toBe(start + 300_000);
    expect(useReplayTradingStore.getState().error).toBe(null);
  });
  it('jumps closed sessions using real adjacent ticks rather than scanning every empty minute', async () => {
    const monday = 3 * 86_400_000;
    rows = [tick(0), tick(monday, 98)];
    vi.mocked(api.getAdjacentReplayTick).mockImplementation(
      async (_symbol, at, direction, _start, end) =>
        direction === 1
          ? (rows.find((t) => t.timeMs > at && t.timeMs <= end) ?? null)
          : ([...rows].reverse().find((t) => t.timeMs < at) ?? null),
    );
    renderHook(() => useReplayBroker(['XAUUSD']), { wrapper });
    act(activate);
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    act(() => {
      placeReplayOrder({
        instrument,
        side: 'BUY',
        kind: 'MARKET',
        quantity: 1,
        stopLoss: 99,
      });
    });
    act(() => useTradingStore.setState({ replayCursorTimestamp: start + monday }));
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    expect(activeReplaySession()!.book.deals[0]!.reason).toBe('SL');
    expect(activeReplaySession()!.book.deals[0]!.closedAt).toBe(start + monday);
    expect(
      vi
        .mocked(api.getReplayTicks)
        .mock.calls.filter((call) => call[2] - call[1] === 60_000).length,
    ).toBeLessThanOrEqual(3);
  });
  it('accepts edits while playback is synchronizing and resumes after applying them at the displayed cursor', async () => {
    renderHook(() => useReplayBroker(['XAUUSD']), { wrapper });
    act(activate);
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    let id = '';
    act(() => {
      id = placeReplayOrder({
        instrument,
        side: 'BUY',
        kind: 'MARKET',
        quantity: 1,
        stopLoss: 90,
      });
    });
    const original = vi.mocked(api.getReplayTicks).getMockImplementation()!;
    let release!: () => void;
    vi.mocked(api.getReplayTicks).mockImplementation(async (...args) => {
      if (args[2] - args[1] === 60_000 && !release) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }

      return original(...args);
    });
    act(() =>
      useTradingStore.setState({
        replayCursorTimestamp: start + 5000,
        replayPaused: false,
      }),
    );
    await waitFor(() => expect(release).toBeDefined());
    let edit!: Promise<string>;
    act(() => {
      edit = synchronizedReplayAction('XAUUSD', {
        type: 'modify',
        id,
        changes: { stopLoss: 99 },
      });
    });
    expect(useTradingStore.getState().replayPaused).toBe(true);
    expect(activeReplaySession()!.book.positions[0]!.stopLoss).toBe(90);
    await act(async () => {
      release();
      await edit;
    });
    expect(activeReplaySession()!.book.positions[0]!.stopLoss).toBe(99);
    expect(activeReplaySession()!.commands.at(-1)!.at).toBe(start + 5000);
    expect(useTradingStore.getState().replayPaused).toBe(false);
  });
  it('does not permanently accept an empty tick minute when MT5 has candle data for it', async () => {
    renderHook(() => useReplayBroker(['XAUUSD']), { wrapper });
    act(activate);
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    act(() => {
      placeReplayOrder({ instrument, side: 'BUY', kind: 'MARKET', quantity: 1 });
    });
    const original = vi.mocked(api.getReplayTicks).getMockImplementation()!;
    vi.mocked(api.getReplayTicks).mockImplementation(async (...args) =>
      args[2] - args[1] === 60_000 ? [] : original(...args),
    );
    vi.mocked(api.getCandles).mockResolvedValue([
      { time: start / 1000, open: 100, high: 102, low: 99, close: 101, volume: 20 },
    ]);
    act(() => useTradingStore.setState({ replayCursorTimestamp: start + 5000 }));
    await waitFor(() =>
      expect(useReplayTradingStore.getState().error).toContain('not synchronized'),
    );
    expect(activeReplaySession()!.cursor).toBe(start);
    vi.mocked(api.getReplayTicks).mockImplementation(original);
    act(() => useReplayTradingStore.setState((s) => ({ retry: s.retry + 1 })));
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    expect(activeReplaySession()!.cursor).toBe(start + 5000);
  });
  it('uses historical Ask for market buys, never a live quote, and archives on Exit', async () => {
    useTradingStore.setState({
      ticks: {
        XAUUSD: {
          bid: 999,
          ask: 1000,
          timestamp: Date.now(),
          bidFmt: '999',
          askFmt: '1000',
        },
      },
    });
    renderHook(() => useReplayBroker(['XAUUSD']), { wrapper });
    act(activate);
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    act(() => {
      placeReplayOrder({ instrument, side: 'BUY', kind: 'MARKET', quantity: 0.1 });
    });
    expect(activeReplaySession()!.book.positions[0]!.entryPrice).toBe(100.4);
    act(() => useTradingStore.setState({ isReplaying: false }));
    expect(useReplayTradingStore.getState().activeId).toBe(null);
    expect(useReplayTradingStore.getState().sessions[0]!.endedAt).not.toBe(null);
    expect(() =>
      placeReplayOrder({ instrument, side: 'BUY', kind: 'MARKET', quantity: 1 }),
    ).toThrow('Wait');
  });
  it('fills on real M1 bars before the broker tick history starts', async () => {
    rows = [];
    const bars = [
      {
        time: start / 1000 - 60,
        open: 100,
        high: 101,
        low: 99.5,
        close: 100.8,
        volume: 9,
      },
      { time: start / 1000, open: 100.8, high: 101, low: 98, close: 98.5, volume: 9 },
      { time: start / 1000 + 60, open: 98.5, high: 99, low: 97, close: 98, volume: 9 },
    ];
    vi.mocked(api.getCandles).mockImplementation(async (_symbol, _tf, _limit, range) =>
      bars.filter(
        (bar) =>
          !range || (bar.time * 1000 >= range.fromMs && bar.time * 1000 < range.toMs),
      ),
    );
    renderHook(() => useReplayBroker(['XAUUSD']), { wrapper });
    act(activate);
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    expect(activeReplaySession()!.book.quotes.XAUUSD).toMatchObject({
      bid: 100.8,
      ask: 100.8,
      fromBar: true,
    });
    act(() => {
      placeReplayOrder({
        instrument,
        side: 'BUY',
        kind: 'MARKET',
        quantity: 1,
        stopLoss: 98.8,
      });
    });
    expect(activeReplaySession()!.book.positions[0]!.entryPrice).toBe(100.8);
    act(() => useTradingStore.setState({ replayCursorTimestamp: start + 120_000 }));
    await waitFor(() => expect(activeReplaySession()!.book.deals).toHaveLength(1));
    // Bearish bar path: open, high, low, close; the low comes after 30 seconds.
    expect(activeReplaySession()!.book.deals[0]).toMatchObject({
      reason: 'SL',
      closedAt: start + 30_000,
    });
    expect(useReplayTradingStore.getState().error).toBe(null);
  });
  it('finds SL in the skipped interval even though the destination candle recovered', async () => {
    renderHook(() => useReplayBroker(['XAUUSD']), { wrapper });
    act(activate);
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    act(() => {
      placeReplayOrder({
        instrument,
        side: 'BUY',
        kind: 'MARKET',
        quantity: 1,
        stopLoss: 99,
        takeProfit: 103,
      });
    });
    act(() => useTradingStore.setState({ replayCursorTimestamp: start + 300_000 }));
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    expect(activeReplaySession()!.book.deals[0]).toMatchObject({
      reason: 'SL',
      exitPrice: 98,
      closedAt: start + 10_000,
    });
    expect(activeReplaySession()!.book.deals).toHaveLength(1);
    expect(api.getReplayTicks).toHaveBeenCalledWith(
      'XAUUSD',
      start,
      start + 60_000,
      expect.objectContaining({ priority: 'foreground' }),
    );
    expect(
      vi
        .mocked(api.getReplayTicks)
        .mock.calls.filter((call) => call[2] - call[1] === 60_000),
    ).toHaveLength(1); // Stop scanning once the account is flat.
  });
  it('rewinds orders and balance, replays recorded exits, and branches on a new action', async () => {
    rows = [tick(0), tick(10_000, 102), tick(20_000, 103)];
    renderHook(() => useReplayBroker(['XAUUSD']), { wrapper });
    act(activate);
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    let id = '';
    act(() => {
      id = placeReplayOrder({ instrument, side: 'BUY', kind: 'MARKET', quantity: 1 });
    });
    act(() => useTradingStore.setState({ replayCursorTimestamp: start + 10_000 }));
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    act(() => {
      submitReplayAction('XAUUSD', { type: 'close', id });
    });
    const closedBalance = activeReplaySession()!.book.balance;
    act(() => useTradingStore.setState({ replayCursorTimestamp: start + 5000 }));
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    expect(activeReplaySession()!.book.deals).toHaveLength(0);
    expect(activeReplaySession()!.book.positions).toHaveLength(1);
    act(() => useTradingStore.setState({ replayCursorTimestamp: start + 10_000 }));
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    expect(activeReplaySession()!.book.balance).toBe(closedBalance);
    act(() => useTradingStore.setState({ replayCursorTimestamp: start + 5000 }));
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    act(() => {
      submitReplayAction('XAUUSD', { type: 'modify', id, changes: { stopLoss: 99 } });
    });
    expect(activeReplaySession()!.commands).toHaveLength(2);
    expect(activeReplaySession()!.commands.at(-1)!.action.type).toBe('modify');
    act(() => useTradingStore.setState({ replayCursorTimestamp: start + 20_000 }));
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    expect(activeReplaySession()!.book.positions).toHaveLength(1);
    expect(activeReplaySession()!.book.deals).toHaveLength(0);
  });
  it('never applies a later tick from the same millisecond before Next', async () => {
    rows = [tick(0), tick(0, 98, 98.4, 1)];
    useTradingStore.setState({ replayTickPosition: { symbol: 'XAUUSD', sequence: 0 } });
    renderHook(() => useReplayBroker(['XAUUSD']), { wrapper });
    act(activate);
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    act(() => {
      placeReplayOrder({
        instrument,
        side: 'BUY',
        kind: 'MARKET',
        quantity: 1,
        stopLoss: 99,
      });
    });
    expect(activeReplaySession()!.book.deals).toHaveLength(0);
    act(() =>
      useTradingStore.setState({ replayTickPosition: { symbol: 'XAUUSD', sequence: 1 } }),
    );
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    expect(activeReplaySession()!.book.deals[0]).toMatchObject({
      reason: 'SL',
      exitPrice: 98,
    });
  });
  it('pauses on missing execution data and exposes retry instead of inventing fills', async () => {
    vi.mocked(api.getReplayTicks).mockRejectedValue(
      new Error('MT5 tick history unavailable'),
    );
    renderHook(() => useReplayBroker(['XAUUSD']), { wrapper });
    act(activate);
    await waitFor(() =>
      expect(useReplayTradingStore.getState().error).toBe('MT5 tick history unavailable'),
    );
    expect(useTradingStore.getState().replayPaused).toBe(true);
    expect(() =>
      placeReplayOrder({ instrument, side: 'BUY', kind: 'MARKET', quantity: 1 }),
    ).toThrow('Wait');
    vi.mocked(api.getReplayTicks).mockImplementation(async (_symbol, from, to) =>
      rows.filter((t) => t.timeMs >= from && t.timeMs < to),
    );
    act(() => useReplayTradingStore.setState((s) => ({ retry: s.retry + 1 })));
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
  });
  it('rejects modifying an order from another symbol and keeps sessions isolated', async () => {
    renderHook(() => useReplayBroker(['XAUUSD']), { wrapper });
    act(activate);
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    let id = '';
    act(() => {
      id = placeReplayOrder({ instrument, side: 'BUY', kind: 'MARKET', quantity: 1 });
    });
    expect(() => submitReplayAction('EURUSD', { type: 'close', id })).toThrow();
    const previousId = activeReplaySession()!.id;
    act(() => useTradingStore.setState({ isReplaying: false }));
    act(activate);
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    expect(activeReplaySession()!.id).not.toBe(previousId);
    expect(activeReplaySession()!.book.positions).toHaveLength(0);
    expect(useReplayTradingStore.getState().sessions).toHaveLength(2);
  });
  it('reconstructs a saved session from commands and ignores future data', async () => {
    const session = beginReplaySession(start);
    const command: BrokerCommand = {
      id: 'cmd',
      at: start,
      position: null,
      quote: tick(0),
      action: {
        type: 'place',
        order: {
          id: 'order',
          symbol: 'XAUUSD',
          instrument,
          side: 'BUY',
          kind: 'MARKET',
          quantity: 1,
          stopLoss: 99,
          takeProfit: null,
          createdAt: start,
        },
      },
    };
    const future = runReplayEvents(
      emptyReplayBook(session.settings),
      session.settings,
      rows,
      [command],
    );
    const restored = await reconcileReplayBook(
      client,
      { ...session, cursor: start + 300_000, book: future, commands: [command] },
      start + 5000,
      null,
      () => true,
    );
    expect(restored.positions).toHaveLength(1);
    expect(restored.deals).toHaveLength(0);
    expect(restored.quotes.XAUUSD!.bid).toBe(100);
  });
  it('discards a slow forward result after a newer backward seek', async () => {
    renderHook(() => useReplayBroker(['XAUUSD']), { wrapper });
    act(activate);
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    act(() => {
      placeReplayOrder({
        instrument,
        side: 'BUY',
        kind: 'MARKET',
        quantity: 1,
        stopLoss: 99,
      });
    });
    const original = vi.mocked(api.getReplayTicks).getMockImplementation()!;
    let release: (() => void) | undefined;
    vi.mocked(api.getReplayTicks).mockImplementation(async (...args) => {
      if (args[2] - args[1] === 60_000 && !release) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }

      return original(...args);
    });
    act(() => useTradingStore.setState({ replayCursorTimestamp: start + 300_000 }));
    await waitFor(() => expect(release).toBeDefined());
    act(() => useTradingStore.setState({ replayCursorTimestamp: start + 5000 }));
    act(() => release!());
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    expect(activeReplaySession()!.cursor).toBe(start + 5000);
    expect(activeReplaySession()!.book.positions).toHaveLength(1);
    expect(activeReplaySession()!.book.deals).toHaveLength(0);
  });
  it('restores an empty account before entry and reapplies its order exactly once on forward replay', async () => {
    renderHook(() => useReplayBroker(['XAUUSD']), { wrapper });
    act(activate);
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    act(() => {
      placeReplayOrder({ instrument, side: 'BUY', kind: 'MARKET', quantity: 1 });
    });
    act(() => useTradingStore.setState({ replayCursorTimestamp: start - 1000 }));
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    expect(activeReplaySession()!.book.positions).toHaveLength(0);
    act(() => useTradingStore.setState({ replayCursorTimestamp: start + 5000 }));
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    expect(activeReplaySession()!.book.positions).toHaveLength(1);
    act(() => useTradingStore.setState({ replayCursorTimestamp: start + 6000 }));
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    expect(activeReplaySession()!.book.positions).toHaveLength(1);
  });
  it('validates session settings before archiving the current account', async () => {
    renderHook(() => useReplayBroker(['XAUUSD']), { wrapper });
    act(activate);
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    const id = activeReplaySession()!.id;
    expect(() =>
      resetReplayTrading({
        startingBalance: 0,
        currency: 'USD',
        commissionPerLotSide: 0,
      }),
    ).toThrow('positive balance');
    expect(activeReplaySession()!.id).toBe(id);
    expect(activeReplaySession()!.endedAt).toBe(null);
    act(() =>
      resetReplayTrading({
        startingBalance: 2500,
        currency: 'USD',
        commissionPerLotSide: 3,
      }),
    );
    await waitFor(() => expect(replayBrokerReady(activeReplaySession())).toBe(true));
    expect(activeReplaySession()!.book.balance).toBe(2500);
    expect(activeReplaySession()!.settings.commissionPerLotSide).toBe(3);
    expect(
      useReplayTradingStore.getState().sessions.find((s) => s.id === id)!.endedAt,
    ).not.toBe(null);
  });
});
