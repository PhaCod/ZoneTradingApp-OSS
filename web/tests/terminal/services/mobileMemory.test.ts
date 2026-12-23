import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pruneInactiveChartQueries } from '../../../src/features/terminal/services/mobileMemory.ts';

describe('pruneInactiveChartQueries', () => {
  const originalInnerWidth = window.innerWidth;
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: originalInnerWidth,
    });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: originalMatchMedia,
    });
  });

  it('removes inactive heavy chart queries on touch devices only', () => {
    const client = new QueryClient();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 500 });
    client.setQueryData(['ict-security', 'XAUUSD', 60], Array(100).fill({ close: 1 }));
    client.setQueryData(['accounts', 'account-1'], { id: 'account-1' });

    pruneInactiveChartQueries(client);

    expect(client.getQueryData(['ict-security', 'XAUUSD', 60])).toBeUndefined();
    expect(client.getQueryData(['accounts', 'account-1'])).toEqual({ id: 'account-1' });
    client.clear();
  });

  it('preserves observed chart data until its chart unmounts', () => {
    const client = new QueryClient();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 500 });
    client.setQueryData(['candles', 'XAUUSD', '1m'], [{ close: 1 }]);
    const observer = new QueryObserver(client, {
      queryKey: ['candles', 'XAUUSD', '1m'],
      queryFn: async () => [],
    });
    const unsubscribe = observer.subscribe(() => {});

    pruneInactiveChartQueries(client);

    expect(client.getQueryData(['candles', 'XAUUSD', '1m'])).toEqual([{ close: 1 }]);
    unsubscribe();
    client.clear();
  });

  it('does not prune chart queries on desktop', () => {
    const client = new QueryClient();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false }),
    });
    client.setQueryData(['candles', 'XAUUSD', '1m'], [{ close: 1 }]);

    pruneInactiveChartQueries(client);

    expect(client.getQueryData(['candles', 'XAUUSD', '1m'])).toEqual([{ close: 1 }]);
    client.clear();
  });
});
