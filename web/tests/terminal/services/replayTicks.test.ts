import { describe, expect, it, vi } from 'vitest';
import {
  ensureReplayTicks,
  findAdjacentReplayTick,
  replayTickQuery,
} from '../../../src/features/terminal/services/replayTicks.ts';
import { QueryClient } from '@tanstack/react-query';
import { api } from '../../../src/features/terminal/services/api.ts';
import type { ReplayTick } from '../../../src/features/terminal/services/replay.ts';

vi.mock('../../../src/features/terminal/services/api.ts', () => ({
  api: { getReplayTicks: vi.fn() },
}));
const tick = (timeMs: number, sequence = 0): ReplayTick => ({
  timeMs,
  sequence,
  bid: 100,
  ask: 101,
  last: 0,
  volume: 0,
});

describe('cached tick navigation', () => {
  it('refetches a short-lived empty history window while retaining real cached ticks', async () => {
    const client = new QueryClient();
    const query = replayTickQuery('XAUUSD', 1000);
    client.setQueryData(query.queryKey, [], { updatedAt: Date.now() - 3000 });
    vi.mocked(api.getReplayTicks).mockResolvedValueOnce([tick(1000)]);
    expect(await ensureReplayTicks(client, 'XAUUSD', 1000)).toEqual([tick(1000)]);
    expect(api.getReplayTicks).toHaveBeenCalledOnce();
    expect(await ensureReplayTicks(client, 'XAUUSD', 1000)).toEqual([tick(1000)]);
    expect(api.getReplayTicks).toHaveBeenCalledOnce();
    client.clear();
  });
  it('keeps precise ordering at the same millisecond in both directions', () => {
    const ticks = [tick(100), tick(100, 1), tick(200)];
    expect(
      findAdjacentReplayTick(ticks, 'XAUUSD', 100, { symbol: 'XAUUSD', sequence: 0 }, 1),
    ).toBe(ticks[1]);
    expect(
      findAdjacentReplayTick(ticks, 'XAUUSD', 100, { symbol: 'XAUUSD', sequence: 1 }, -1),
    ).toBe(ticks[0]);
    expect(findAdjacentReplayTick(ticks, 'XAUUSD', 100, null, 1)).toBe(ticks[2]);
    expect(findAdjacentReplayTick(ticks, 'XAUUSD', 100, null, -1)).toBeNull();
  });
  it('preserves ordering across symbols', () => {
    const ticks = [tick(100), tick(200)];
    expect(
      findAdjacentReplayTick(ticks, 'XAUUSD', 100, { symbol: 'EURUSD', sequence: 0 }, 1),
    ).toBe(ticks[0]);
    expect(
      findAdjacentReplayTick(ticks, 'AUDUSD', 100, { symbol: 'EURUSD', sequence: 0 }, 1),
    ).toBe(ticks[1]);
  });
  it('finds a tick in 100,000 events without a full scan', () => {
    let reads = 0;
    const data = Array.from({ length: 100_000 }, (_, index) => tick(index));
    const ticks = new Proxy(data, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) {
          reads++;
        }

        return Reflect.get(target, key, receiver);
      },
    });
    expect(findAdjacentReplayTick(ticks, 'XAUUSD', 70_000, null, 1)?.timeMs).toBe(70_001);
    expect(reads).toBeLessThan(20);
  });
});
