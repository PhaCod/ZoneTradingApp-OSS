import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { useIctSecurity } from '../../../../src/features/terminal/pages/trading/useIctSecurity.ts';
import { ICT_DEFAULT_INPUTS } from '../../../../src/features/terminal/lib/ict/settings.ts';
const start = 1700000100;
const inputs = {
  ...ICT_DEFAULT_INPUTS,
  autoVpTf: false,
  customVpTf: '30S',
  showPDH_L: false,
  showPWH_L: false,
  showPMH_L: false,
  showNWOG: false,
  showMidnightOpen: false,
  show_mtf_table: false,
  showSmt: false,
  enableFvgVp: true,
};
afterEach(() => vi.unstubAllGlobals());
describe('bounded FVG volume history', () => {
  it('keeps stable exact ranges through live ticks, focus and pane changes; reuses completed cached ranges', async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      json: async () => ({
        candles: [{ time: start, open: 10, high: 12, low: 9, close: 11, volume: 100 }],
      }),
    }));
    vi.stubGlobal('fetch', fetch);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const props = { cursor: start + 1000, ranges: [{ from: start, to: start + 300 }] };
    const hook = renderHook(
      ({ cursor, ranges }) =>
        useIctSecurity({
          enabled: true,
          symbol: 'XAUUSD',
          available: [],
          inputs,
          seconds: 300,
          from: start - 600,
          cursor,
          replay: false,
          volumeRanges: ranges,
        }),
      { wrapper, initialProps: props },
    );
    await waitFor(() => expect(hook.result.current.vpBars).toHaveLength(1));
    expect(fetch).toHaveBeenCalledTimes(1);
    const url = new URL(String(fetch.mock.calls[0]![0]), 'http://local');
    expect(url.searchParams.get('from')).toBe(String(start * 1000));
    expect(url.searchParams.get('to')).toBe(String((start + 300) * 1000));
    expect(url.searchParams.get('limit')).toBe('11');
    for (let tick = 1; tick <= 50; tick++) {
      hook.rerender({
        cursor: start + 1000 + tick * 0.017,
        ranges: [{ from: start, to: start + 300 }],
      });
    }
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    hook.rerender({
      cursor: start + 2000,
      ranges: [{ from: start + 600, to: start + 900 }],
    });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    hook.rerender(props);
    await act(async () => {
      await Promise.resolve();
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    hook.unmount();
    client.clear();
  });
  it('does not load tick-backed history with no displayed FVG or an unfinished formation range', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const hook = renderHook(
      ({ ranges }) =>
        useIctSecurity({
          enabled: true,
          symbol: 'XAUUSD',
          available: [],
          inputs,
          seconds: 300,
          from: start - 600,
          cursor: start + 100,
          replay: true,
          volumeRanges: ranges,
        }),
      { wrapper, initialProps: { ranges: [] as { from: number; to: number }[] } },
    );
    hook.rerender({ ranges: [{ from: start, to: start + 300 }] });
    await act(async () => {
      await Promise.resolve();
    });
    expect(fetch).not.toHaveBeenCalled();
    hook.unmount();
    client.clear();
  });
});

describe('SMT comparison history', () => {
  function setup({
    ticker = 'OANDA:XAGUSD',
    available = ['XAUUSD', 'XAGUSDm'],
    latestTime = start,
    seconds = 300,
  }: {
    ticker?: string;
    available?: string[];
    latestTime?: number;
    seconds?: number;
  } = {}) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const hook = renderHook(
      () =>
        useIctSecurity({
          enabled: true,
          symbol: 'XAUUSD',
          available,
          inputs: { ...inputs, showSmt: true, smtTicker: ticker },
          seconds,
          from: start - 600,
          latestTime,
          cursor: start + 5000,
          replay: true,
        }),
      { wrapper },
    );

    return { hook, client };
  }

  it.each([1, 300])(
    'resolves broker suffixes, retries empty history and bounds warmup at %s seconds',
    async (seconds) => {
      let calls = 0;
      const fetch = vi.fn(async (_url: string, _init?: RequestInit) => ({
        ok: true,
        json: async () => ({
          candles:
            ++calls === 1
              ? []
              : [{ time: start, open: 10, high: 12, low: 9, close: 11, volume: 100 }],
        }),
      }));
      vi.stubGlobal('fetch', fetch);
      const { hook, client } = setup({ seconds });
      await waitFor(() => expect(hook.result.current.smt.state).toBe('ready'), {
        timeout: 3000,
      });
      expect(fetch).toHaveBeenCalledTimes(2);
      const url = new URL(String(fetch.mock.calls[0]![0]), 'http://local');
      expect(url.pathname).toContain('XAGUSDm');
      expect(url.searchParams.get('from')).toBe(
        String((start - 600 - seconds * 64) * 1000),
      );
      expect(hook.result.current.resolvedSymbol).toBe('XAGUSDm');
      hook.unmount();
      client.clear();
    },
  );
  it.each(['MISSING', 'XAUUSD'])(
    'reports an unusable comparison symbol %s without fetching the chart as a substitute',
    async (ticker) => {
      const fetch = vi.fn();
      vi.stubGlobal('fetch', fetch);
      const { hook, client } = setup({ ticker });
      expect(hook.result.current.smt.state).toBe(
        ticker === 'XAUUSD' ? 'same-symbol' : 'unresolved',
      );
      expect(hook.result.current.correlated).toEqual([]);
      await act(async () => {
        await Promise.resolve();
      });
      expect(fetch).not.toHaveBeenCalled();
      hook.unmount();
      client.clear();
    },
  );
  it('reports stale history that does not reach the chart, instead of silently looking ready', async () => {
    const fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        candles: [{ time: start, open: 10, high: 12, low: 9, close: 11, volume: 100 }],
      }),
    }));
    vi.stubGlobal('fetch', fetch);
    const { hook, client } = setup({ latestTime: start + 3000 });
    await waitFor(() => expect(hook.result.current.smt.state).toBe('stale'));
    hook.unmount();
    client.clear();
  });
  it('reports empty history after bounded retries and recovers when the user retries', async () => {
    let ready = false;
    const fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        candles: ready
          ? [{ time: start, open: 10, high: 12, low: 9, close: 11, volume: 100 }]
          : [],
      }),
    }));
    vi.stubGlobal('fetch', fetch);
    const { hook, client } = setup();
    await waitFor(() => expect(hook.result.current.smt.state).toBe('error'), {
      timeout: 4000,
    });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(hook.result.current.smt.message).toContain('No XAGUSDm candles');
    ready = true;
    await act(async () => {
      await hook.result.current.retrySmt();
    });
    await waitFor(() => expect(hook.result.current.smt.state).toBe('ready'));
    hook.unmount();
    client.clear();
  });
  it('never promotes an unfinished candle captured at request time into a completed comparison candle', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue((start + 1000) * 1000);
    const fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        candles: [
          { time: start + 600, open: 10, high: 12, low: 9, close: 11, volume: 100 },
          { time: start + 900, open: 10, high: 999, low: 9, close: 11, volume: 100 },
        ],
      }),
    }));
    vi.stubGlobal('fetch', fetch);
    const { hook, client } = setup({ latestTime: start + 600 });
    try {
      await waitFor(() => expect(hook.result.current.smt.state).toBe('ready'));
      expect(hook.result.current.correlated.map((b) => b.time)).toEqual([start + 600]);
    } finally {
      hook.unmount();
      client.clear();
      clock.mockRestore();
    }
  });
});
