import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef } from 'react';
import { api } from '../../services/api.ts';
import {
  replayStepMs,
  type ReplayTick,
  type ReplayTickEvent,
  type ReplayTickPosition,
  type ReplayTimeline,
} from '../../services/replay.ts';
import {
  adjacentReplayEvent,
  ensureReplayTicks,
  findAdjacentReplayTick,
  REPLAY_TICK_WINDOW_MS,
  replayTickQuery,
  sequenceForSymbol,
  tickWindowStart,
} from '../../services/replayTicks.ts';
import { useReplayTradingStore } from '../../services/replayTradingStore.ts';
import { useTradingStore } from '../../services/store/store.tsx';
import { stepReplayCursor } from './replayCandles.ts';

export function useFineReplayPlayback(timeline: ReplayTimeline | null) {
  const client = useQueryClient();
  const mode = useTradingStore((state) => state.replayStep);
  const active = useTradingStore((state) => state.isReplaying);
  const paused = useTradingStore((state) => state.replayPaused);
  const speed = useTradingStore((state) => state.replaySpeed);
  const busy = useRef(false);
  const generation = useRef(0);
  const symbolsKey = timeline?.symbols.slice().sort().join('\n') ?? '';
  const start = timeline?.start ?? 0;
  const end = timeline ? timeline.end + timeline.stepMs - 1 : 0;
  useEffect(() => {
    generation.current++;
    busy.current = false;
    useTradingStore.setState({ replayLoading: false, replayError: null });

    return () => {
      generation.current++;
    };
  }, [symbolsKey, start, end, mode, active]);

  const advance = useCallback(
    async (direction: -1 | 1, manual = true) => {
      const state = useTradingStore.getState();
      if (
        !state.isReplaying ||
        state.replayStep === 'chart' ||
        !symbolsKey ||
        busy.current ||
        (!manual && useReplayTradingStore.getState().loading)
      ) {
        return;
      }
      const requestGeneration = generation.current;
      const cursor = state.replayCursorTimestamp ?? start;
      const position = state.replayTickPosition;
      busy.current = true;
      useTradingStore.setState({
        replayLoading: true,
        replayError: null,
        ...(manual ? { replayPaused: true } : {}),
      });
      const currentRequest = () =>
        generation.current === requestGeneration &&
        useTradingStore.getState().isReplaying &&
        useTradingStore.getState().replayStep === state.replayStep &&
        useTradingStore.getState().replayCursorTimestamp === cursor &&
        useTradingStore.getState().replayTickPosition === position &&
        (manual || !useTradingStore.getState().replayPaused);
      try {
        const symbols = symbolsKey.split('\n');
        let next = stepReplayCursor(
          cursor,
          direction,
          replayStepMs(state.replayStep, 60_000),
          start,
          end,
        );
        let nextPosition: ReplayTickPosition | null = null;
        if (state.replayStep === 'tick') {
          const candidates = await Promise.all(
            symbols.map(async (symbol): Promise<ReplayTickEvent | null> => {
              const ticks = await ensureReplayTicks(client, symbol, cursor);
              const cached = findAdjacentReplayTick(
                ticks,
                symbol,
                cursor,
                position,
                direction,
              );
              if (cached) {
                return { ...cached, symbol };
              }
              const neighbour = client.getQueryData<ReplayTick[]>(
                replayTickQuery(
                  symbol,
                  tickWindowStart(cursor) + direction * REPLAY_TICK_WINDOW_MS,
                ).queryKey,
              );
              const nearby =
                neighbour &&
                findAdjacentReplayTick(neighbour, symbol, cursor, position, direction);
              if (nearby) {
                return { ...nearby, symbol };
              }
              const tick = await api.getAdjacentReplayTick(
                symbol,
                cursor,
                direction,
                start,
                end,
                sequenceForSymbol(symbol, position),
              );

              return tick ? { ...tick, symbol } : null;
            }),
          );
          const event = adjacentReplayEvent(
            candidates.filter((tick): tick is ReplayTickEvent => tick != null),
            cursor,
            position,
            direction,
          );
          if (!event || event.timeMs < start || event.timeMs > end) {
            if (currentRequest()) {
              useTradingStore.setState({
                replayPaused: true,
                replayError: 'No more historical ticks in this direction.',
              });
            }

            return;
          }
          next = event.timeMs;
          nextPosition = { symbol: event.symbol, sequence: event.sequence };
        }
        // Wait only for the small window needed now; remaining ticks load behind it.
        // before moving. Fetch errors never advance a synthetic tick/candle.
        await Promise.all(
          symbols.map((symbol) => ensureReplayTicks(client, symbol, next)),
        );
        if (currentRequest()) {
          useTradingStore.setState({
            replayCursorTimestamp: next,
            replayTickPosition: nextPosition,
            ...(next >= end ? { replayPaused: true } : {}),
          });
        }
      } catch (error) {
        if (currentRequest()) {
          useTradingStore.setState({
            replayPaused: true,
            replayError:
              error instanceof Error ? error.message : 'Unable to load historical ticks',
          });
        }
      } finally {
        if (generation.current === requestGeneration) {
          busy.current = false;
          useTradingStore.setState({ replayLoading: false });
        }
      }
    },
    [client, symbolsKey, start, end],
  );

  useEffect(() => {
    if (!active || paused || mode === 'chart') {
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const play = async () => {
      await advance(1, false);
      if (!cancelled && !useTradingStore.getState().replayPaused) {
        timer = setTimeout(play, 1_000 / speed);
      }
    };
    timer = setTimeout(play, 1_000 / speed);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [active, paused, mode, speed, advance]);

  return useCallback(
    (direction: -1 | 1) => {
      void advance(direction);
    },
    [advance],
  );
}
