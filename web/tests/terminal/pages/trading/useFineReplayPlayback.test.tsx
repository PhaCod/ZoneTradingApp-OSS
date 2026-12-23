import { fireEvent } from '../../../hero-interactions.ts';
import {
  act,
  renderHook,
  waitFor,
  render,
  screen,
  cleanup,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { api } from '../../../../src/features/terminal/services/api.ts';
import { useTradingStore } from '../../../../src/features/terminal/services/store/store.tsx';
import type {
  ReplayTick,
  ReplayTimeline,
} from '../../../../src/features/terminal/services/replay.ts';
import { useFineReplayPlayback } from '../../../../src/features/terminal/pages/trading/useFineReplayPlayback.ts';
import { useFineReplayCandles } from '../../../../src/features/terminal/pages/trading/useFineReplayCandles.ts';
import { ReplayControls } from '../../../../src/features/terminal/pages/trading/replay-controls/ReplayControls.tsx';

vi.mock('../../../../src/features/terminal/services/api.ts', () => ({
  api: {
    getReplayTicks: vi.fn(),
    getAdjacentReplayTick: vi.fn(),
    getCandles: vi.fn(),
  },
}));
vi.mock('../../../../src/features/terminal/services/store/store.tsx', async () => {
  const { create } = await import('zustand');

  return { useTradingStore: create(() => ({})) };
});

const start = 1_700_000_100_000;
const tick = (offset: number, bid = 100, sequence = 0): ReplayTick => ({
  timeMs: start + offset,
  bid,
  ask: bid + 1,
  last: 0,
  volume: 0,
  sequence,
});
const timeline: ReplayTimeline = {
  start,
  end: start + 600_000,
  stepMs: 300_000,
  symbols: ['XAUUSD'],
};
const clients: QueryClient[] = [];

function wrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0 } },
  });
  clients.push(client);

  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

const candles = [
  { time: start / 1000, open: 100, high: 999, low: 1, close: 999, volume: 999 },
  {
    time: (start + 300_000) / 1000,
    open: 105,
    high: 999,
    low: 1,
    close: 999,
    volume: 999,
  },
];

async function chooseDropdown(label: string, option: string) {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(label + '$') }));
  fireEvent.click(await screen.findByRole('option', { name: option }));
}

beforeEach(() => {
  vi.mocked(api.getReplayTicks)
    .mockReset()
    .mockResolvedValue([
      tick(100, 100),
      tick(1_000, 102),
      tick(1_000, 103, 1),
      tick(2_000, 104),
    ]);
  vi.mocked(api.getAdjacentReplayTick).mockReset().mockResolvedValue(null);
  vi.mocked(api.getCandles).mockReset().mockResolvedValue([]);
  useTradingStore.setState({
    isReplaying: true,
    replayPaused: true,
    replaySpeed: 1,
    replayStep: '1s',
    replayCursorTimestamp: start,
    replayTickPosition: null,
    replayLoading: false,
    replayError: null,
  });
});
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
  vi.useRealTimers();
});

describe('fine replay transport', () => {
  it('steps M5 by exactly one second and renders a partial M5 candle', async () => {
    const { result } = renderHook(
      () => {
        const cursor = useTradingStore((state) => state.replayCursorTimestamp);

        return {
          step: useFineReplayPlayback(timeline),
          chart: useFineReplayCandles(candles, 'XAUUSD', '5m', cursor, true),
        };
      },
      { wrapper: wrapper() },
    );
    act(() => result.current.step(1));
    await waitFor(() =>
      expect(useTradingStore.getState().replayCursorTimestamp).toBe(start + 1_000),
    );
    await waitFor(() => expect(result.current.chart.candles.at(-1)?.close).toBe(103));
    expect(result.current.chart.candles.at(-1)?.high).toBe(103);
    expect(api.getReplayTicks).toHaveBeenCalledTimes(1); // Shared chart/transport cache.
    act(() => result.current.step(-1));
    await waitFor(() =>
      expect(useTradingStore.getState().replayCursorTimestamp).toBe(start),
    );
  });

  it('steps and rewinds individual ticks sharing the same millisecond', async () => {
    useTradingStore.setState({ replayStep: 'tick' });
    const { result } = renderHook(() => useFineReplayPlayback(timeline), {
      wrapper: wrapper(),
    });
    act(() => result.current(1));
    await waitFor(() =>
      expect(useTradingStore.getState().replayCursorTimestamp).toBe(start + 100),
    );
    act(() => result.current(1));
    await waitFor(() =>
      expect(useTradingStore.getState().replayCursorTimestamp).toBe(start + 1_000),
    );
    expect(useTradingStore.getState().replayTickPosition?.sequence).toBe(0);
    act(() => result.current(1));
    await waitFor(() =>
      expect(useTradingStore.getState().replayTickPosition?.sequence).toBe(1),
    );
    expect(useTradingStore.getState().replayCursorTimestamp).toBe(start + 1_000);
    act(() => result.current(-1));
    await waitFor(() =>
      expect(useTradingStore.getState().replayTickPosition?.sequence).toBe(0),
    );
    expect(api.getAdjacentReplayTick).not.toHaveBeenCalled();
  });

  it('orders simultaneous ticks across all selected symbols', async () => {
    useTradingStore.setState({ replayStep: 'tick' });
    vi.mocked(api.getReplayTicks).mockResolvedValue([tick(100)]);
    const { result } = renderHook(
      () => useFineReplayPlayback({ ...timeline, symbols: ['XAUUSD', 'EURUSD'] }),
      { wrapper: wrapper() },
    );
    act(() => result.current(1));
    await waitFor(() =>
      expect(useTradingStore.getState().replayTickPosition?.symbol).toBe('EURUSD'),
    );
    act(() => result.current(1));
    await waitFor(() =>
      expect(useTradingStore.getState().replayTickPosition?.symbol).toBe('XAUUSD'),
    );
    expect(useTradingStore.getState().replayCursorTimestamp).toBe(start + 100);
    act(() => result.current(-1));
    await waitFor(() =>
      expect(useTradingStore.getState().replayTickPosition?.symbol).toBe('EURUSD'),
    );
  });

  it('jumps to the next real tick across an empty session', async () => {
    useTradingStore.setState({ replayStep: 'tick' });
    vi.mocked(api.getReplayTicks).mockResolvedValue([]);
    vi.mocked(api.getAdjacentReplayTick).mockResolvedValue(tick(300_100, 110));
    const { result } = renderHook(() => useFineReplayPlayback(timeline), {
      wrapper: wrapper(),
    });
    act(() => result.current(1));
    await waitFor(() =>
      expect(useTradingStore.getState().replayCursorTimestamp).toBe(start + 300_100),
    );
    expect(api.getAdjacentReplayTick).toHaveBeenCalledWith(
      'XAUUSD',
      start,
      1,
      start,
      start + 899_999,
      undefined,
    );
  });

  it('does not advance on history errors', async () => {
    vi.mocked(api.getReplayTicks).mockRejectedValue(
      new Error('Tick history unavailable'),
    );
    const { result } = renderHook(() => useFineReplayPlayback(timeline), {
      wrapper: wrapper(),
    });
    act(() => result.current(1));
    await waitFor(() =>
      expect(useTradingStore.getState().replayError).toBe('Tick history unavailable'),
    );
    expect(useTradingStore.getState().replayCursorTimestamp).toBe(start);
    expect(useTradingStore.getState().replayLoading).toBe(false);
  });

  it('drops a pending Next result after the user seeks elsewhere', async () => {
    let resolve!: (ticks: ReplayTick[]) => void;
    vi.mocked(api.getReplayTicks).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const { result } = renderHook(() => useFineReplayPlayback(timeline), {
      wrapper: wrapper(),
    });
    act(() => result.current(1));
    act(() => useTradingStore.setState({ replayCursorTimestamp: start + 5_000 }));
    await act(async () => {
      resolve([tick(1_000)]);
    });
    expect(useTradingStore.getState().replayCursorTimestamp).toBe(start + 5_000);
    expect(useTradingStore.getState().replayLoading).toBe(false);
  });

  it('supports steps below one second', async () => {
    useTradingStore.setState({ replayStep: '100ms' });
    const { result } = renderHook(() => useFineReplayPlayback(timeline), {
      wrapper: wrapper(),
    });
    act(() => result.current(1));
    await waitFor(() =>
      expect(useTradingStore.getState().replayCursorTimestamp).toBe(start + 100),
    );
  });

  it('does not apply an automatic step that finishes after Pause', async () => {
    vi.useFakeTimers();
    let resolve!: (ticks: ReplayTick[]) => void;
    vi.mocked(api.getReplayTicks).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    renderHook(() => useFineReplayPlayback(timeline), { wrapper: wrapper() });
    act(() => useTradingStore.setState({ replayPaused: false }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    act(() => useTradingStore.setState({ replayPaused: true }));
    await act(async () => {
      resolve([tick(1_000)]);
    });
    expect(useTradingStore.getState().replayCursorTimestamp).toBe(start);
    expect(useTradingStore.getState().replayLoading).toBe(false);
  });

  it('plays one selected step per second at 1x and pauses cleanly', async () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() => useFineReplayPlayback(timeline), {
      wrapper: wrapper(),
    });
    act(() => useTradingStore.setState({ replayPaused: false }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(useTradingStore.getState().replayCursorTimestamp).toBe(start + 1_000);
    act(() => useTradingStore.setState({ replayPaused: true }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(useTradingStore.getState().replayCursorTimestamp).toBe(start + 1_000);
    unmount();
  });

  it('exposes independent Step selection and pauses when it changes', async () => {
    useTradingStore.setState({ replayStep: 'chart', replayPaused: false });
    render(
      <ReplayControls
        candles={candles}
        timeframe="5m"
        pickerActive={false}
        onTogglePicker={vi.fn()}
        onExit={vi.fn()}
        onStep={vi.fn()}
      />,
    );
    await chooseDropdown('Replay step', 'Tick');
    expect(useTradingStore.getState().replayStep).toBe('tick');
    expect(useTradingStore.getState().replayPaused).toBe(true);
    expect(screen.getByRole('button', { name: 'Next step' })).toBeEnabled();
    act(() => useTradingStore.setState({ replayLoading: true }));
    expect(screen.getByRole('button', { name: 'Next step' })).toBeDisabled();
  });

  it('reuses the same M1 block while advancing through an M5 candle', async () => {
    const { rerender } = renderHook(
      ({ cursor }) => useFineReplayCandles(candles, 'XAUUSD', '5m', cursor, true),
      {
        initialProps: { cursor: start + 61_000 },
        wrapper: wrapper(),
      },
    );
    await waitFor(() => expect(api.getCandles).toHaveBeenCalledTimes(1));
    rerender({ cursor: start + 121_000 });
    await waitFor(() =>
      expect(api.getReplayTicks).toHaveBeenCalledWith(
        'XAUUSD',
        start + 120_000,
        start + 125_000,
        expect.objectContaining({ priority: 'foreground' }),
      ),
    );
    expect(api.getCandles).toHaveBeenCalledTimes(1);
    expect(api.getCandles).toHaveBeenCalledWith('XAUUSD', '1m', 2_000, {
      fromMs: start,
      toMs: start + 300_000,
    });
  });

  it('prefetches neighbouring minutes so crossing a minute uses cached ticks', async () => {
    vi.useFakeTimers();
    useTradingStore.setState({ replayCursorTimestamp: start + 59_000 });
    const { result } = renderHook(
      () => {
        const cursor = useTradingStore((state) => state.replayCursorTimestamp);
        useFineReplayCandles(candles, 'XAUUSD', '5m', cursor, true);

        return useFineReplayPlayback(timeline);
      },
      { wrapper: wrapper() },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(api.getReplayTicks).toHaveBeenCalledWith(
      'XAUUSD',
      start + 60_000,
      start + 65_000,
      expect.objectContaining({ priority: 'background' }),
    );
    const requests = vi.mocked(api.getReplayTicks).mock.calls.length;
    await act(async () => {
      result.current(1);
      await vi.advanceTimersByTimeAsync(5);
    });
    expect(useTradingStore.getState().replayCursorTimestamp).toBe(start + 60_000);
    expect(api.getReplayTicks).toHaveBeenCalledTimes(requests);
  });

  it('allows Next immediately from nearby ticks while a slow background request is pending', async () => {
    vi.useFakeTimers();
    let finishBackground!: (ticks: ReplayTick[]) => void;
    useTradingStore.setState({ replayCursorTimestamp: start + 30_000 });
    vi.mocked(api.getReplayTicks).mockImplementation((_symbol, _from, _to, options) =>
      options?.priority === 'background'
        ? new Promise((resolve) => {
            finishBackground = resolve;
          })
        : Promise.resolve([tick(30_000, 100), tick(31_000, 106)]),
    );
    const { result, unmount } = renderHook(
      () => {
        const cursor = useTradingStore((state) => state.replayCursorTimestamp);

        return {
          step: useFineReplayPlayback(timeline),
          chart: useFineReplayCandles(candles, 'XAUUSD', '5m', cursor, true),
        };
      },
      { wrapper: wrapper() },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(api.getReplayTicks).toHaveBeenNthCalledWith(
      1,
      'XAUUSD',
      start + 30_000,
      start + 35_000,
      expect.objectContaining({ priority: 'foreground' }),
    );
    expect(api.getReplayTicks).toHaveBeenNthCalledWith(
      2,
      'XAUUSD',
      start + 35_000,
      start + 40_000,
      expect.objectContaining({ priority: 'background' }),
    );
    await act(async () => {
      result.current.step(1);
      await vi.advanceTimersByTimeAsync(5);
    });
    expect(useTradingStore.getState().replayCursorTimestamp).toBe(start + 31_000);
    expect(useTradingStore.getState().replayLoading).toBe(false);
    expect(result.current.chart.candles.at(-1)?.close).toBe(106);
    expect(api.getReplayTicks).toHaveBeenCalledTimes(2);
    unmount();
    await act(async () => {
      finishBackground([]);
    });
  });

  it('does not start M1 backfill before the nearby tick window is ready', async () => {
    let finishNearby!: (ticks: ReplayTick[]) => void;
    vi.mocked(api.getReplayTicks).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishNearby = resolve;
        }),
    );
    const { unmount } = renderHook(
      () => useFineReplayCandles(candles, 'XAUUSD', '5m', start + 61_000, true),
      { wrapper: wrapper() },
    );
    expect(api.getCandles).not.toHaveBeenCalled();
    await act(async () => {
      finishNearby([tick(61_000)]);
    });
    await waitFor(() => expect(api.getCandles).toHaveBeenCalledOnce());
    unmount();
  });

  it('merges progressive history in time order without revealing future ticks', async () => {
    vi.useFakeTimers();
    vi.mocked(api.getReplayTicks).mockImplementation(async (_symbol, fromMs, toMs) =>
      Array.from({ length: (toMs - fromMs) / 1_000 }, (_, index) => {
        const offset = fromMs - start + index * 1_000 + 100;

        return tick(offset, 100 + offset / 1_000);
      }),
    );
    const { result } = renderHook(
      () => useFineReplayCandles(candles, 'XAUUSD', '5m', start + 31_500, true),
      { wrapper: wrapper() },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(result.current.loading).toBe(false);
    expect(result.current.candles.at(-1)).toMatchObject({
      open: 100.1,
      close: 131.1,
      high: 131.1,
      low: 100.1,
      volume: 32,
    });
    expect(
      vi
        .mocked(api.getReplayTicks)
        .mock.calls.every(([, from, to]) => to - from === 5_000),
    ).toBe(true);
  });

  it('keeps previous, next, choose-bar and exit controls available after restyling', () => {
    const onStep = vi.fn();
    const onTogglePicker = vi.fn();
    const onExit = vi.fn();
    render(
      <ReplayControls
        candles={candles}
        timeframe="5m"
        pickerActive
        onTogglePicker={onTogglePicker}
        onExit={onExit}
        onStep={onStep}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Previous step' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next step' }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose bar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Exit replay' }));
    expect(onStep.mock.calls).toEqual([[-1], [1]]);
    expect(onTogglePicker).toHaveBeenCalledOnce();
    expect(onExit).toHaveBeenCalledOnce();
    expect(
      screen.getByRole('button', { name: /(?:^| )Replay speed$/ }),
    ).toHaveTextContent('1x');
  });

  it('releases dropdown focus and routes horizontal arrows to chart steps', async () => {
    const onStep = vi.fn();
    render(
      <ReplayControls
        candles={candles}
        timeframe="5m"
        pickerActive={false}
        onTogglePicker={vi.fn()}
        onExit={vi.fn()}
        onStep={onStep}
      />,
    );
    const stepSelect = screen.getByRole('button', { name: /(?:^| )Replay step$/ });
    stepSelect.focus();
    await chooseDropdown('Replay step', 'Tick');
    expect(document.activeElement).not.toBe(stepSelect);
    stepSelect.focus();
    fireEvent.keyDown(stepSelect, { key: 'ArrowRight' });
    expect(onStep).toHaveBeenCalledWith(1);
    expect(stepSelect).toHaveTextContent('Tick');
    expect(document.activeElement).not.toBe(stepSelect);
    const speedSelect = screen.getByRole('button', { name: /(?:^| )Replay speed$/ });
    speedSelect.focus();
    fireEvent.keyDown(speedSelect, { key: 'ArrowLeft' });
    expect(onStep).toHaveBeenLastCalledWith(-1);
    expect(document.activeElement).not.toBe(speedSelect);
  });

  it('starts at a random real candle without activating the manual picker', async () => {
    useTradingStore.setState({ isReplaying: false });
    const onSelectStart = vi.fn();
    const onTogglePicker = vi.fn();
    render(
      <ReplayControls
        candles={candles}
        timeframe="5m"
        pickerActive={false}
        onTogglePicker={onTogglePicker}
        onExit={vi.fn()}
        onStep={vi.fn()}
        onSelectStart={onSelectStart}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Random starting candle' }));
    await waitFor(() => expect(onSelectStart).toHaveBeenCalledWith(start));
    expect(onTogglePicker).not.toHaveBeenCalled();
  });

  it('uses selected multi-chart candle times for Random', async () => {
    const onSelectStart = vi.fn();
    render(
      <ReplayControls
        candles={candles}
        timeframe="5m"
        pickerActive={false}
        onTogglePicker={vi.fn()}
        onExit={vi.fn()}
        onStep={vi.fn()}
        onSelectStart={onSelectStart}
        timeline={{
          start: start - 300_000,
          end: start + 300_000,
          stepMs: 300_000,
          selection: {
            symbol: 'EURUSD',
            timeframe: '5m',
            times: [start - 300_000, start + 300_000],
          },
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Random starting candle' }));
    await waitFor(() => expect(onSelectStart).toHaveBeenCalledWith(start - 300_000));
  });

  it('allows a fixed date outside loaded history and reports loading failures', async () => {
    const onSelectStart = vi
      .fn()
      .mockRejectedValue(new Error('No candle history available'));
    const date = new Date(2023, 0, 9, 12, 30);
    render(
      <ReplayControls
        candles={candles}
        timeframe="5m"
        pickerActive={false}
        onTogglePicker={vi.fn()}
        onExit={vi.fn()}
        onStep={vi.fn()}
        onSelectStart={onSelectStart}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Replay start date' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Start date' }), {
      target: { value: '09/01/2023' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Start hour' }), {
      target: { value: '12' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Start minute' }), {
      target: { value: '30' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Go to replay date' }));
    await waitFor(() => expect(onSelectStart).toHaveBeenCalledWith(date.getTime()));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No candle history available',
    );
  });

  it('passes the selected year range to remote Random and has no second scrubber', async () => {
    const onRandomStart = vi.fn();
    render(
      <ReplayControls
        candles={candles}
        timeframe="5m"
        pickerActive={false}
        onTogglePicker={vi.fn()}
        onExit={vi.fn()}
        onStep={vi.fn()}
        onRandomStart={onRandomStart}
      />,
    );
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    const range = screen.getByRole('button', { name: /(?:^| )Random history range$/ });
    expect(range).toHaveTextContent('3y');
    range.focus();
    await chooseDropdown('Random history range', '10 years');
    expect(document.activeElement).not.toBe(range);
    fireEvent.click(screen.getByRole('button', { name: 'Random starting candle' }));
    await waitFor(() => expect(onRandomStart).toHaveBeenCalledWith(10));
  });
});
