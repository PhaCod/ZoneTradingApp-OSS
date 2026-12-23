import type { QueryClient } from '@tanstack/react-query';
import { isTouchDevice } from '../lib/device.ts';
import { api } from './api.ts';
import {
  compareTickPosition,
  minuteStart,
  type ReplayTick,
  type ReplayTickEvent,
  type ReplayTickPosition,
} from './replay.ts';
import { ReplayTickQueue, type TickLoadPriority } from './replayTickQueue.ts';
export { minuteStart } from './replay.ts';

export const REPLAY_TICK_WINDOW_MS = 5_000;
export const tickWindowStart = (timestamp: number) =>
  Math.floor(timestamp / REPLAY_TICK_WINDOW_MS) * REPLAY_TICK_WINDOW_MS;
const queues = new WeakMap<QueryClient, ReplayTickQueue>();

function queueFor(client: QueryClient) {
  let queue = queues.get(client);
  if (!queue) {
    queue = new ReplayTickQueue();
    queues.set(client, queue);
  }

  return queue;
}

export function replayTickQuery(
  symbol: string,
  timestamp: number,
  priority: TickLoadPriority = 'foreground',
) {
  const start = tickWindowStart(timestamp);
  const end = start + REPLAY_TICK_WINDOW_MS;

  return {
    queryKey: ['replay-ticks', symbol, start, REPLAY_TICK_WINDOW_MS] as const,
    queryFn: ({ signal, client }: { signal: AbortSignal; client: QueryClient }) =>
      queueFor(client).run(
        `${symbol}:${start}`,
        priority,
        signal,
        async (actualPriority) => {
          const ticks = await api.getReplayTicks(symbol, start, end, {
            signal,
            priority: actualPriority,
          });

          return ticks.filter((tick) => tick.timeMs >= start && tick.timeMs < end);
        },
      ),
    // MT5 may return an empty window while synchronizing history. A successful
    // quote window is immutable; an empty response is only a short-lived miss.
    staleTime: (query: { state: { data?: ReplayTick[] } }) =>
      query.state.data?.length ? Infinity : 2_000,
    gcTime: isTouchDevice() ? 30_000 : 5 * 60_000,
    retry: 1,
  };
}

export function ensureReplayTicks(
  client: QueryClient,
  symbol: string,
  timestamp: number,
) {
  queueFor(client).promote(`${symbol}:${tickWindowStart(timestamp)}`);
  const query = replayTickQuery(symbol, timestamp);
  const cached = client.getQueryState<ReplayTick[]>(query.queryKey);
  if (cached?.data?.length === 0 && Date.now() - cached.dataUpdatedAt >= 2_000) {
    return client.fetchQuery({ ...query, staleTime: 0 });
  }

  return client.ensureQueryData(query);
}

export function prioritizeReplayTicks(
  client: QueryClient,
  symbol: string,
  timestamp: number,
) {
  queueFor(client).promote(`${symbol}:${tickWindowStart(timestamp)}`);
}

/** Near future first, then recent history, then the rest. Never queue a large
 * batch that an outdated seek would leave in front of the user's next step. */
export function warmReplayTicks(client: QueryClient, symbol: string, cursor: number) {
  const start = tickWindowStart(cursor);
  const minute = minuteStart(cursor);
  const windows = [start + REPLAY_TICK_WINDOW_MS, start - REPLAY_TICK_WINDOW_MS];
  for (
    let time = start - 2 * REPLAY_TICK_WINDOW_MS;
    time >= minute;
    time -= REPLAY_TICK_WINDOW_MS
  ) {
    windows.push(time);
  }
  for (
    let time = start + 2 * REPLAY_TICK_WINDOW_MS;
    time < minute + 75_000;
    time += REPLAY_TICK_WINDOW_MS
  ) {
    windows.push(time);
  }
  let cancelled = false;
  void (async () => {
    for (const time of windows) {
      if (cancelled) {
        return;
      }
      await client.prefetchQuery(replayTickQuery(symbol, time, 'background'));
    }
  })();

  return () => {
    cancelled = true;
  };
}

export function adjacentReplayEvent(
  events: ReplayTickEvent[],
  cursor: number,
  position: ReplayTickPosition | null,
  direction: -1 | 1,
): ReplayTickEvent | null {
  const candidates = events.filter((event) => {
    const delta =
      event.timeMs - cursor || (position ? compareTickPosition(event, position) : 0);

    return delta * direction > 0;
  });
  candidates.sort(
    (a, b) => direction * (a.timeMs - b.timeMs || compareTickPosition(a, b)),
  );

  return candidates[0] ?? null;
}

/** Minute windows are ordered by timestamp/sequence. Avoid scanning and
 * allocating thousands of event objects on every tick button press. */
export function findAdjacentReplayTick(
  ticks: ReplayTick[],
  symbol: string,
  cursor: number,
  position: ReplayTickPosition | null,
  direction: -1 | 1,
): ReplayTick | null {
  let low = 0;
  let high = ticks.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const tick = ticks[middle]!;
    const delta =
      tick.timeMs - cursor ||
      (position ? compareTickPosition({ symbol, sequence: tick.sequence }, position) : 0);
    if (direction === 1 ? delta <= 0 : delta < 0) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }

  return ticks[direction === 1 ? low : low - 1] ?? null;
}

export function sequenceForSymbol(
  symbol: string,
  position: ReplayTickPosition | null,
): number | undefined {
  if (!position) {
    return undefined;
  }

  return symbol < position.symbol
    ? 2_147_483_647
    : symbol > position.symbol
      ? -1
      : position.sequence;
}
