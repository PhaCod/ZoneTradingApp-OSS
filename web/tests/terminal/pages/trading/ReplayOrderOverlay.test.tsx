import { fireEvent } from '../../../hero-interactions.ts';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  IChartApi,
  IPriceLine,
  ISeriesApi,
  PriceLineOptions,
} from 'lightweight-charts';
import { useTradingStore } from '../../../../src/features/terminal/services/store/store.tsx';
import {
  activeReplaySession,
  beginReplaySession,
  placeReplayOrder,
  updateReplaySession,
  useReplayTradingStore,
} from '../../../../src/features/terminal/services/replayTradingStore.ts';
import { ReplayOrderOverlay } from '../../../../src/features/terminal/pages/trading/replay-order-overlay/ReplayOrderOverlay.tsx';
import {
  runReplayEvents,
  type ReplaySide,
} from '../../../../src/features/terminal/services/replayBroker.ts';
import { saveSymbolPriceOffset } from '../../../../src/features/terminal/services/symbolPriceOffsets.ts';

HTMLElement.prototype.setPointerCapture ??= () => {};
const time = 1_700_000_000_000;
let id: string;

function seed(side: ReplaySide = 'BUY', brackets = true, pending = false) {
  useReplayTradingStore.setState({
    sessions: [],
    activeId: null,
    loading: false,
    error: null,
  });
  useTradingStore.setState({
    isReplaying: true,
    replayPaused: false,
    replayCursorTimestamp: time,
    replayTickPosition: null,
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
  id = placeReplayOrder({
    instrument: {
      symbol: 'XAUUSD',
      tickSize: 0.01,
      valuePerPrice: 100,
      minLot: 0.01,
      lotStep: 0.01,
      maxLot: 100,
    },
    side,
    kind: pending ? 'LIMIT' : 'MARKET',
    quantity: 1,
    price: pending ? (side === 'BUY' ? 99 : 101) : undefined,
    stopLoss: brackets ? (side === 'BUY' ? 90 : 110) : null,
    takeProfit: brackets ? (side === 'BUY' ? 110 : 90) : null,
  });
}

beforeEach(() => seed());
afterEach(() => {
  cleanup();
  saveSymbolPriceOffset('XAUUSD', 0);
});

function harness(labelMarginLeft?: number, priceOffset = 0) {
  const create = vi.fn((options: Partial<PriceLineOptions>) => {
    let current = options;

    return {
      applyOptions: (value: Partial<PriceLineOptions>) => {
        current = { ...current, ...value };
      },
      options: () => current,
    } as IPriceLine;
  });
  const series = {
    createPriceLine: create,
    removePriceLine: vi.fn(),
    priceToCoordinate: (price: number) => 300 - (price - 100) * 10,
    coordinateToPrice: (y: number) => 100 + (300 - y) / 10,
  } as unknown as ISeriesApi<'Candlestick'>;
  const applyOptions = vi.fn();
  const chart = { applyOptions } as unknown as IChartApi;
  const container = document.createElement('div');
  Object.defineProperty(container, 'clientHeight', { value: 600 });
  render(
    <ReplayOrderOverlay
      symbol="XAUUSD"
      seriesRef={{ current: series }}
      chartRef={{ current: chart }}
      containerRef={{ current: container }}
      chartEpoch={1}
      labelMarginLeft={labelMarginLeft}
      priceOffset={priceOffset}
    />,
  );

  return { create, applyOptions };
}

describe('order drag interactions during playback', () => {
  it('edits adjusted chart prices and commits broker prices without applying the offset twice', async () => {
    saveSymbolPriceOffset('XAUUSD', 25);
    seed('BUY', false);
    harness(undefined, 25);
    const handle = await screen.findByRole('button', {
      name: `Drag replay line entry ${id}`,
    });
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: 296 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 336 });
    expect(screen.getAllByText(/SL 121\.4/).length).toBeGreaterThan(0);
    fireEvent.pointerUp(handle, { pointerId: 1 });
    await waitFor(() =>
      expect(activeReplaySession()!.book.positions[0]!.stopLoss).toBe(96.4),
    );
    const edit = screen.getByRole('button', { name: `Edit replay order ${id}` });
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    expect(await screen.findByLabelText('Stop loss')).toHaveValue(121.4);
    fireEvent.change(screen.getByLabelText('Stop loss'), { target: { value: '122' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(activeReplaySession()!.book.positions[0]!.stopLoss).toBe(97),
    );
    expect(activeReplaySession()!.book.positions[0]!.entryPrice).toBe(100.4);
  });
  it('positions replay order labels using the configured left margin', async () => {
    harness(18);
    const label = await screen.findByText(/BUY 1 ·/);
    expect(label.closest('[data-replay-level]')).toHaveStyle({ left: '18px' });
  });

  it('keeps the BE target hidden until preview is dragged and confirmed', async () => {
    seed('BUY', false);
    harness();
    expect(document.querySelector('[data-replay-level="breakEvenTrigger"]')).toBeNull();
    const button = await screen.findByRole('button', {
      name: `Add replay BE target ${id}`,
    });
    fireEvent.pointerDown(button, { button: 0, pointerId: 1, clientY: 296 });
    fireEvent.pointerMove(button, { pointerId: 1, clientY: 276 });
    expect(activeReplaySession()!.book.positions[0]!.breakEvenTrigger).toBeUndefined();
    expect(screen.getAllByText(/BE trigger 102\.4/).length).toBeGreaterThan(0);
    fireEvent.pointerUp(button, { pointerId: 1 });
    await waitFor(() =>
      expect(activeReplaySession()!.book.positions[0]!.breakEvenTrigger).toBe(102.4),
    );
  });
  it('sets a break-even trigger from the edit order dialog', async () => {
    seed('BUY', false);
    harness();
    fireEvent.click(
      await screen.findByRole('button', { name: `Edit replay order ${id}` }),
    );
    const field = await screen.findByLabelText('BE trigger');
    fireEvent.change(field, { target: { value: '105' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(activeReplaySession()!.book.positions[0]!.breakEvenTrigger).toBe(105),
    );
  });
  it('allows dragging the actual entry line to preview and commit SL', async () => {
    seed('BUY', false);
    harness();
    const line = await screen.findByRole('button', {
      name: `Drag replay line entry ${id}`,
    });
    fireEvent.pointerDown(line, { button: 0, pointerId: 1, clientY: 296 });
    fireEvent.pointerMove(line, { pointerId: 1, clientY: 336 });
    expect(activeReplaySession()!.book.positions[0]!.stopLoss).toBe(null);
    fireEvent.pointerUp(line, { pointerId: 1 });
    await waitFor(() =>
      expect(activeReplaySession()!.book.positions[0]!.stopLoss).toBe(96.4),
    );
    expect(activeReplaySession()!.book.positions[0]!.entryPrice).toBe(100.4);
  });
  it.each([
    ['BUY', -40, 'takeProfit'],
    ['BUY', 40, 'stopLoss'],
    ['SELL', -40, 'stopLoss'],
    ['SELL', 40, 'takeProfit'],
  ] as const)(
    'creates the correct bracket from a %s entry dragged by %s pixels',
    async (side, delta, field) => {
      seed(side, false);
      const native = harness();
      const original = activeReplaySession()!.book.positions[0]!;
      const handle = await screen.findByRole('button', {
        name: `Drag replay entry ${id}`,
      });
      const y = 300 - (original.entryPrice - 100) * 10;
      fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: y });
      fireEvent.pointerMove(handle, { pointerId: 1, clientY: y + delta });
      expect(activeReplaySession()!.book.positions[0]!).toMatchObject({
        stopLoss: null,
        takeProfit: null,
        entryPrice: original.entryPrice,
      });
      expect(native.create.mock.results[0]!.value.options().price).toBe(
        original.entryPrice,
      );
      expect(useTradingStore.getState().replayPaused).toBe(false);
      fireEvent.pointerUp(handle, { pointerId: 1 });
      await waitFor(() =>
        expect(activeReplaySession()!.book.positions[0]![field]).toBeCloseTo(
          original.entryPrice - delta / 10,
        ),
      );
      expect(activeReplaySession()!.book.positions[0]!.entryPrice).toBe(
        original.entryPrice,
      );
      expect(
        activeReplaySession()!.book.positions[0]![
          field === 'stopLoss' ? 'takeProfit' : 'stopLoss'
        ],
      ).toBe(null);
      expect(native.applyOptions).not.toHaveBeenCalled();
    },
  );
  it.each(['SL', 'TP'])(
    'does not set %s by clicking its add button or releasing without a drag',
    async (label) => {
      seed('BUY', false);
      harness();
      const button = await screen.findByRole('button', {
        name: `Add replay ${label} ${id}`,
      });
      const count = activeReplaySession()!.commands.length;
      fireEvent.click(button);
      fireEvent.pointerDown(button, { button: 0, pointerId: 1, clientY: 296 });
      fireEvent.pointerMove(button, { pointerId: 1, clientY: 298 });
      fireEvent.pointerUp(button, { pointerId: 1 });
      expect(activeReplaySession()!.commands).toHaveLength(count);
      expect(activeReplaySession()!.book.positions[0]).toMatchObject({
        stopLoss: null,
        takeProfit: null,
      });
    },
  );
  it('chooses only the final drag side when crossing from TP to SL preview', async () => {
    seed('BUY', false);
    harness();
    const handle = await screen.findByRole('button', { name: `Drag replay entry ${id}` });
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: 296 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 256 });
    expect(activeReplaySession()!.book.positions[0]!.takeProfit).toBe(null);
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 336 });
    fireEvent.pointerUp(handle, { pointerId: 1 });
    await waitFor(() =>
      expect(activeReplaySession()!.book.positions[0]!.stopLoss).toBe(96.4),
    );
    expect(activeReplaySession()!.book.positions[0]!.takeProfit).toBe(null);
  });
  it('does not arm SL while previewing and rejects a level crossed by price before release', async () => {
    seed('BUY', false);
    harness();
    const button = await screen.findByRole('button', { name: `Add replay SL ${id}` });
    fireEvent.pointerDown(button, { button: 0, pointerId: 1, clientY: 296 });
    fireEvent.pointerMove(button, { pointerId: 1, clientY: 336 });
    act(() => {
      const session = activeReplaySession()!;
      const book = runReplayEvents(session.book, session.settings, [
        {
          symbol: 'XAUUSD',
          timeMs: time + 1,
          sequence: 0,
          bid: 95,
          ask: 95.4,
          last: 0,
          volume: 1,
        },
      ]);
      useTradingStore.setState({ replayCursorTimestamp: time + 1 });
      updateReplaySession(session.id, { book, cursor: time + 1 });
    });
    expect(activeReplaySession()!.book.positions).toHaveLength(1);
    expect(activeReplaySession()!.book.deals).toHaveLength(0);
    fireEvent.pointerUp(button, { pointerId: 1 });
    expect(activeReplaySession()!.book.positions[0]!.stopLoss).toBe(null);
    expect(activeReplaySession()!.commands).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('SL must be below Bid');
  });
  it('discards an entry preview on Escape without creating a bracket', async () => {
    seed('BUY', false);
    harness();
    const handle = await screen.findByRole('button', { name: `Drag replay entry ${id}` });
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: 296 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 256 });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(activeReplaySession()!.book.positions[0]).toMatchObject({
      stopLoss: null,
      takeProfit: null,
    });
    expect(activeReplaySession()!.commands).toHaveLength(1);
  });
  it('keeps pending entry movement independent from bracket placement', async () => {
    seed('BUY', false, true);
    harness();
    const handle = await screen.findByRole('button', { name: `Drag replay price ${id}` });
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: 310 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 330 });
    fireEvent.pointerUp(handle, { pointerId: 1 });
    await waitFor(() => expect(activeReplaySession()!.book.orders[0]!.price).toBe(97));
    expect(activeReplaySession()!.book.orders[0]).toMatchObject({
      stopLoss: null,
      takeProfit: null,
    });
  });
  it('keeps TP handles stable during quote updates and never disables chart pan/zoom', async () => {
    const native = harness();
    const handle = await screen.findByRole('button', {
      name: `Drag replay takeProfit ${id}`,
    });
    act(() => useReplayTradingStore.setState({ loading: true }));
    expect(handle).toBeEnabled();
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: 200 });
    expect(useTradingStore.getState().replayPaused).toBe(false);
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 180 });
    const count = native.create.mock.calls.length;
    act(() => {
      const session = activeReplaySession()!;
      updateReplaySession(session.id, {
        book: {
          ...session.book,
          quotes: { XAUUSD: { ...session.book.quotes.XAUUSD!, bid: 101, ask: 101.4 } },
        },
      });
    });
    expect(screen.getByRole('button', { name: `Drag replay takeProfit ${id}` })).toBe(
      handle,
    );
    expect(native.create).toHaveBeenCalledTimes(count);
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(useTradingStore.getState().replayPaused).toBe(true); // Synchronize only when committing the edit.
    act(() => useReplayTradingStore.setState({ loading: false }));
    await waitFor(() =>
      expect(activeReplaySession()!.book.positions[0]!.takeProfit).toBe(112),
    );
    expect(native.applyOptions).not.toHaveBeenCalled();
    expect(useTradingStore.getState().replayPaused).toBe(false);
  });
  it('cancels a gesture on Escape and leaves chart controls available', async () => {
    const native = harness();
    const handle = await screen.findByRole('button', {
      name: `Drag replay stopLoss ${id}`,
    });
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: 400 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 390 });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(activeReplaySession()!.book.positions[0]!.stopLoss).toBe(90);
    expect(useTradingStore.getState().replayPaused).toBe(false);
    expect(native.applyOptions).not.toHaveBeenCalled();
  });
});

describe('on-chart BE and quick TP edit', () => {
  it('turns BE under water into a draft TP that applies only on explicit Apply', async () => {
    // Buy filled at Ask 100.4 while Bid is 100: the position is under water.
    harness();
    fireEvent.click(
      await screen.findByRole('button', { name: `Replay breakeven ${id}` }),
    );
    const apply = await screen.findByRole('button', {
      name: `Apply replay TP at break-even ${id}`,
    });
    expect(activeReplaySession()!.book.positions[0]!.takeProfit).toBe(110);
    expect(activeReplaySession()!.book.positions[0]!.stopLoss).toBe(90);
    fireEvent.click(apply);
    await waitFor(() =>
      expect(activeReplaySession()!.book.positions[0]!.takeProfit).toBe(100.4),
    );
    expect(activeReplaySession()!.book.positions[0]!.stopLoss).toBe(90);
  });

  it('resolves smart shorthand in the quick TP editor', async () => {
    harness();
    fireEvent.click(
      await screen.findByRole('button', { name: `Edit replay TP price ${id}` }),
    );
    const input = await screen.findByLabelText(`Quick replay TP price ${id}`);
    fireEvent.change(input, { target: { value: '20' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(activeReplaySession()!.book.positions[0]!.takeProfit).toBe(120),
    );
  });
});
