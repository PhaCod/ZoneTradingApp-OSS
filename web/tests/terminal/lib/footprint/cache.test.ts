import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, it, expect } from 'vitest';
import { pruneFootprintCache } from '../../../../src/features/terminal/lib/footprint/cache.ts';
describe('footprint cache budget', () => {
  it('bounds inactive replay cutoffs without evicting a visible chart or other caches', () => {
    const client = new QueryClient();
    for (let i = 0; i < 300; i++) {
      client.setQueryData(
        ['footprint-bar', i],
        { rows: Array(1000).fill(null) },
        { updatedAt: i + 1 },
      );
    }
    client.setQueryData(['candles', 'XAUUSD'], [1, 2, 3]);
    const active = new QueryObserver(client, {
      queryKey: ['footprint-bar', 0],
      staleTime: Infinity,
    });
    const unsubscribe = active.subscribe(() => {});
    pruneFootprintCache(client);
    expect(client.getQueryCache().findAll({ queryKey: ['footprint-bar'] })).toHaveLength(
      65,
    );
    expect(client.getQueryData(['footprint-bar', 0])).toBeDefined();
    expect(client.getQueryData(['footprint-bar', 299])).toBeDefined();
    expect(client.getQueryData(['candles', 'XAUUSD'])).toEqual([1, 2, 3]);
    unsubscribe();
    client.clear();
  });
  it('also bounds retained price levels for large profiles', () => {
    const client = new QueryClient();
    for (let i = 0; i < 60; i++) {
      client.setQueryData(['footprint-block', i], { rows: Array(10000).fill(null) });
    }
    pruneFootprintCache(client);
    expect(client.getQueryCache().getAll().length).toBe(12);
    client.clear();
  });
});
