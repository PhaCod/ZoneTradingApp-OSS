import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  startResilientSocket,
  type ResilientSocket,
} from '../../../src/features/terminal/services/resilientSocket.ts';

class FakeSocket {
  static instances: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  // A blackholed close intentionally never emits onclose.
  close = vi.fn();
  send = vi.fn();
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.instances.push(this);
  }
  message(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) });
  }
}

let stream: ResilientSocket | undefined;
const latest = () => FakeSocket.instances.at(-1)!;
const start = async (
  options: Partial<Parameters<typeof startResilientSocket>[0]> = {},
) => {
  stream = startResilientSocket({
    url: 'ws://test/market',
    onMessage: vi.fn(),
    ...options,
  });
  await vi.advanceTimersByTimeAsync(1);

  return latest();
};
beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
});
afterEach(() => {
  stream?.stop();
  stream = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('live socket recovery', () => {
  it('replaces a silent OPEN socket without waiting for close, ignoring late callbacks', async () => {
    const onMessage = vi.fn();
    const onState = vi.fn();
    const first = await start({ onMessage, onState });
    first.onopen?.();
    first.message({ bid: 100 });
    const lateClose = first.onclose;
    const lateMessage = first.onmessage;
    const lateOpen = first.onopen;
    await vi.advanceTimersByTimeAsync(17_000);
    expect(first.close).toHaveBeenCalledOnce();
    expect(FakeSocket.instances).toHaveLength(2);
    latest().onopen?.();
    latest().message({ bid: 101 });
    lateClose?.();
    lateMessage?.({ data: '{"bid":99}' });
    lateOpen?.();
    expect(onMessage.mock.calls.map((call) => call[0].bid)).toEqual([100, 101]);
    expect(onState.mock.lastCall).toEqual(['connected']);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('times out a handshake that never opens', async () => {
    const first = await start();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(first.close).toHaveBeenCalledOnce();
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('keeps quiet markets connected with small heartbeats and no polling', async () => {
    const socket = await start();
    socket.onopen?.();
    for (let i = 0; i < 24; i++) {
      await vi.advanceTimersByTimeAsync(5_000);
      socket.message({ eventType: 'MarketHeartbeat' });
    }
    expect(FakeSocket.instances).toHaveLength(1);
    expect(socket.close).not.toHaveBeenCalled();
    expect(socket.send).not.toHaveBeenCalled();
  });

  it('sends the latest multi-chart subscription on recovery', async () => {
    let symbols = ['XAUUSD'];
    const first = await start({ onOpen: () => stream!.send({ chartSymbols: symbols }) });
    first.onopen?.();
    symbols = ['USSTEC', 'EURUSD'];
    await vi.advanceTimersByTimeAsync(17_000);
    latest().onopen?.();
    expect(JSON.parse(latest().send.mock.calls[0]![0])).toEqual({
      chartSymbols: symbols,
    });
  });

  it('recovers immediately when returning to a stale tab', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get');
    const first = await start();
    first.onopen?.();
    hidden.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(FakeSocket.instances).toHaveLength(1);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(FakeSocket.instances).toHaveLength(2);
    expect(first.close).toHaveBeenCalledOnce();
  });

  it('does not reconnect during a short tab switch', async () => {
    const first = await start();
    first.onopen?.();
    await vi.advanceTimersByTimeAsync(2_000);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('waits offline and reconnects on network restoration', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get');
    const first = await start();
    first.onopen?.();
    online.mockReturnValue(false);
    window.dispatchEvent(new Event('offline'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.instances).toHaveLength(1);
    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('backs off repeated connection failures and catches constructor errors', async () => {
    let calls = 0;
    vi.stubGlobal(
      'WebSocket',
      class {
        constructor() {
          calls++;
          throw new Error('unavailable');
        }
      },
    );
    stream = startResilientSocket({ url: 'ws://test', onMessage: vi.fn() });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toBe(6); // 0, 1, 3, 7, 15, 25 seconds
  });

  it('recovers a failed subscription send', async () => {
    const first = await start();
    first.onopen?.();
    first.send.mockImplementation(() => {
      throw new Error('write failed');
    });
    expect(stream!.send({ chartSymbols: ['XAUUSD'] })).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('cleans up retry, watchdog, and browser listeners on stop', async () => {
    const socket = await start();
    socket.onopen?.();
    socket.onerror?.();
    stream!.stop();
    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
