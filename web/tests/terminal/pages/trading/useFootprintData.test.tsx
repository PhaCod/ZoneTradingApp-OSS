import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useFootprintData } from '../../../../src/features/terminal/pages/trading/useFootprintData.ts';

function wrapper(
  client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } }),
) {
  return {
    client,
    Wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  };
}

const reply = (url: string) => {
  const params = new URL(url, 'http://local').searchParams;

  return new Response(
    JSON.stringify({
      from: Number(params.get('from')),
      to: Number(params.get('to')),
      step: 0.1,
      source: 'trades',
      count: 1,
      rows: [{ price: 10, sell: 1, buy: 2, neutral: 0 }],
    }),
    { status: 200 },
  );
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
describe('footprint loading', () => {
  it('avoids cross-observer property tracking for many visible candles', async () => {
    const tracking = vi.spyOn(QueryObserver.prototype, 'trackResult');
    const fetcher = vi.fn(async (url: string) => reply(url));
    vi.stubGlobal('fetch', fetcher);
    const { Wrapper, client } = wrapper();
    const bars = Array.from({ length: 30 }, (_, i) => ({
      time: 1000 + i * 60,
      end: 1060 + i * 60,
    }));
    const hook = renderHook(() => useFootprintData('MANY', bars, 0.1, false, null), {
      wrapper: Wrapper,
    });
    await waitFor(() =>
      expect(hook.result.current.every((query) => query.data)).toBe(true),
    );
    expect(hook.result.current.map((query) => query.dataUpdatedAt).every(Boolean)).toBe(
      true,
    );
    expect(tracking).not.toHaveBeenCalled();
    hook.unmount();
    client.clear();
  });
  it('bounds terminal requests to one hour and reuses completed profiles', async () => {
    const fetcher = vi.fn(async (url: string) => reply(url));
    vi.stubGlobal('fetch', fetcher);
    const { Wrapper } = wrapper();
    const first = renderHook(
      () => useFootprintData('TEST', [{ time: 1000, end: 8200 }], 0.1, false, null),
      { wrapper: Wrapper },
    );
    await waitFor(() =>
      expect(first.result.current[0]?.data?.rows[0]).toMatchObject({ sell: 2, buy: 4 }),
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [url] of fetcher.mock.calls) {
      const p = new URL(url, 'http://local').searchParams;
      expect(Number(p.get('to')) - Number(p.get('from'))).toBeLessThanOrEqual(3600000);
    }
    first.unmount();
    const second = renderHook(
      () => useFootprintData('TEST', [{ time: 1000, end: 8200 }], 0.1, false, null),
      { wrapper: Wrapper },
    );
    await waitFor(() => expect(second.result.current[0]?.data?.count).toBe(2));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('never includes a future replay second, including after rewind', async () => {
    const fetcher = vi.fn(async (url: string) => reply(url));
    vi.stubGlobal('fetch', fetcher);
    const { Wrapper } = wrapper();
    const hook = renderHook(
      ({ cursor }) =>
        useFootprintData('REPLAY', [{ time: 1000, end: 2000 }], 0.1, true, cursor),
      { wrapper: Wrapper, initialProps: { cursor: 1500123 } },
    );
    await waitFor(() => expect(hook.result.current[0]?.data?.to).toBe(1500000));
    hook.rerender({ cursor: 1450456 });
    expect(hook.result.current[0]?.data).toBeUndefined();
    await waitFor(() => expect(hook.result.current[0]?.data?.to).toBe(1450000));
    expect(
      new URL(fetcher.mock.calls.at(-1)![0], 'http://local').searchParams.get('to'),
    ).toBe('1450000');
  });
  it('does not continue loading a cancelled long candle', async () => {
    let finish: (response: Response) => void = () => {};
    const fetcher = vi.fn(
      (url: string) =>
        new Promise<Response>((resolve) => {
          finish = (response) => resolve(response);
          void url;
        }),
    );
    vi.stubGlobal('fetch', fetcher);
    const { Wrapper } = wrapper();
    const hook = renderHook(
      () => useFootprintData('CANCEL', [{ time: 1000, end: 8200 }], 0.1, false, null),
      { wrapper: Wrapper },
    );
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    hook.unmount();
    await act(async () => {
      finish(reply(fetcher.mock.calls[0]![0]));
      await Promise.resolve();
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('supports an older running bridge with explicitly estimated quote counts', async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.includes('/footprint/')) {
        return new Response(JSON.stringify({ detail: 'Not Found' }), { status: 404 });
      }
      const p = new URL(url, 'http://local').searchParams;
      const from = Number(p.get('from'));
      const to = Number(p.get('to'));
      expect(to - from).toBeLessThanOrEqual(60000);

      return new Response(
        JSON.stringify({
          ticks: [
            { timeMs: from, bid: 10, ask: 10.2, last: 10.2, volume: 100 },
            { timeMs: to - 2, bid: 10.1, ask: 10.3, last: 10.3, volume: 100 },
            { timeMs: to, bid: 99, ask: 100 },
          ],
        }),
      );
    });
    vi.stubGlobal('fetch', fetcher);
    const { Wrapper } = wrapper();
    const hook = renderHook(
      () => useFootprintData('LEGACY', [{ time: 1000, end: 1060 }], 0.1, false, null),
      { wrapper: Wrapper },
    );
    await waitFor(() => expect(hook.result.current[0]?.data?.source).toBe('quote-ticks'));
    expect(hook.result.current[0]?.data?.count).toBe(2);
    expect(
      hook.result.current[0]?.data?.rows.reduce(
        (n, row) => n + row.buy + row.sell + row.neutral,
        0,
      ),
    ).toBe(2);
  });
});
