import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { api } from '../../services/api.ts';
import { isReplayTickVisible, type ReplayTickPosition } from '../../services/replay.ts';
import {
  commandVisible,
  compareReplayCursor,
  emptyReplayBook,
  runReplayEvents,
  validReplayQuote,
  type BrokerSettings,
  type ReplayQuote,
} from '../../services/replayBroker.ts';
import {
  ensureReplayTicks,
  REPLAY_TICK_WINDOW_MS,
  sequenceForSymbol,
  tickWindowStart,
} from '../../services/replayTicks.ts';
import {
  barQuoteAt,
  beforeTickHistory,
  knownTickGap,
  minuteBarQuotes,
  nextBarMinute,
} from '../../services/replayBarQuotes.ts';
import {
  activeReplaySession,
  beginReplaySession,
  endReplaySession,
  useReplayTradingStore,
  validateReplaySettings,
  type BacktestSession,
} from '../../services/replayTradingStore.ts';
import { useTradingStore } from '../../services/store/store.tsx';

async function quoteAt(
  client: QueryClient,
  symbol: string,
  at: number,
  position: ReplayTickPosition | null,
): Promise<ReplayQuote | undefined> {
  const ticks = await ensureReplayTicks(client, symbol, at);
  const visible = ticks.filter((t) => isReplayTickVisible(t, symbol, at, position));
  let quote = visible.at(-1);
  if (!quote) {
    const sequence = sequenceForSymbol(symbol, position);
    const query = {
      queryKey: ['replay-broker-quote', symbol, at, sequence ?? null],
      staleTime: 2_000,
      queryFn: () =>
        api.getAdjacentReplayTick(
          symbol,
          position ? at : Math.floor(at) + 1,
          -1,
          Math.max(0, at - 7 * 86_400_000),
          Math.floor(at) + 1,
          sequence == null ? undefined : sequence + 1,
        ),
    };
    quote =
      (await (client.getQueryData(query.queryKey) === null
        ? client.fetchQuery(query)
        : client.ensureQueryData(query))) ?? undefined;
  }
  if (!quote && (await beforeTickHistory(client, symbol, at))) {
    // No broker ticks this far back: quote the real M1 bar instead.
    quote = await barQuoteAt(client, symbol, at);
  }
  const result = quote ? { ...quote, symbol } : undefined;

  return validReplayQuote(result) &&
    result.timeMs <= at &&
    isReplayTickVisible(result, symbol, at, position)
    ? result
    : undefined;
}

/** Process every intervening quote, never infer fills from OHLC or the live feed. */
export async function reconcileReplayBook(
  client: QueryClient,
  session: BacktestSession,
  at: number,
  position: ReplayTickPosition | null,
  current: () => boolean,
) {
  const target = { at, position };
  const from = { at: session.cursor, position: session.position };
  const rewind = compareReplayCursor(target, from) < 0;
  let book = rewind ? emptyReplayBook(session.settings) : session.book;
  const commands = session.commands.filter(
    (c) =>
      commandVisible(c, at, position) && (rewind || compareReplayCursor(c, from) > 0),
  );
  const firstCommand = session.commands[0];
  const start = rewind ? (firstCommand?.at ?? at) : session.cursor;
  // A flat account needs no intervening prices unless a previously recorded command is due.
  if (!book.positions.length && !book.orders.length && !commands.length) {
    return book;
  }
  const executionStart =
    !book.positions.length && !book.orders.length && commands.length
      ? Math.max(start, commands[0]!.at)
      : start;
  for (
    let minute = Math.floor(executionStart / 60_000) * 60_000;
    minute <= at;
    minute += 60_000
  ) {
    if (!current()) {
      throw new DOMException('Obsolete replay', 'AbortError');
    }
    const minuteCommands = commands.filter(
      (c) => c.at >= minute && c.at < minute + 60_000,
    );
    const symbols = [
      ...new Set([
        ...book.positions.map((p) => p.symbol),
        ...book.orders.map((o) => o.symbol),
        ...minuteCommands.map((c) => c.quote.symbol),
      ]),
    ];
    const ticks = (
      await Promise.all(
        symbols.map(async (symbol) => {
          let rows: Awaited<ReturnType<typeof ensureReplayTicks>> | undefined;
          if (!rewind && at - executionStart <= REPLAY_TICK_WINDOW_MS) {
            const windows = [];
            for (
              let window = tickWindowStart(Math.max(minute, executionStart));
              window <= Math.min(at, minute + 59999);
              window += REPLAY_TICK_WINDOW_MS
            ) {
              windows.push(ensureReplayTicks(client, symbol, window));
            }
            const loaded = await Promise.all(windows);
            if (loaded.every((rows) => rows?.length)) {
              rows = loaded.flat();
            }
          }
          if (!rows?.length && knownTickGap(client, symbol, minute)) {
            rows = await minuteBarQuotes(client, symbol, minute);
          }
          if (!rows) {
            rows = await client.ensureQueryData({
              queryKey: ['replay-execution-minute', symbol, minute],
              queryFn: async ({ signal }) => {
                let rows = await api.getReplayTicks(symbol, minute, minute + 60_000, {
                  signal,
                  priority: 'foreground',
                });
                if (!rows.length) {
                  const bars = await api.getCandles(symbol, '1m', 1, {
                    fromMs: minute,
                    toMs: minute + 60_000,
                  });
                  if (
                    bars.some(
                      (bar) =>
                        bar.time * 1000 >= minute && bar.time * 1000 < minute + 60_000,
                    )
                  ) {
                    rows = await api.getReplayTicks(symbol, minute, minute + 60_000, {
                      signal,
                      priority: 'foreground',
                    });
                    if (
                      !rows.length &&
                      (await beforeTickHistory(client, symbol, minute))
                    ) {
                      return minuteBarQuotes(client, symbol, minute);
                    }
                    if (!rows.length) {
                      throw new Error(
                        `MT5 ticks for ${symbol} at ${new Date(minute).toISOString()} are not synchronized yet. Retry execution data.`,
                      );
                    }
                  }
                }

                return rows;
              },
              staleTime: Infinity,
              gcTime: 5 * 60_000,
              retry: 1,
            });
          }
          if (!rows) {
            throw new Error('Historical execution ticks are unavailable.');
          }

          return rows
            .filter(
              (tick) =>
                tick.timeMs >= start &&
                isReplayTickVisible(tick, symbol, at, position) &&
                (rewind ||
                  !isReplayTickVisible(tick, symbol, session.cursor, session.position)),
            )
            .map((tick) => ({ ...tick, symbol }));
        }),
      )
    ).flat();
    book = runReplayEvents(book, session.settings, ticks, minuteCommands);
    if (!book.positions.length && !book.orders.length) {
      const nextCommand = commands.find((c) => c.at >= minute + 60_000);
      if (!nextCommand) {
        break;
      }
      // Once flat, there is nothing to execute until the next recorded action.
      minute = Math.floor(nextCommand.at / 60_000) * 60_000 - 60_000;
    } else if (!ticks.length && minute + 60_000 < at) {
      // A tick-mode step can jump from Friday to Monday. Ask MT5 for the
      // next real event instead of downloading thousands of empty minutes.
      const heldSymbols = [
        ...new Set([...book.positions, ...book.orders].map((p) => p.symbol)),
      ];
      const next = await Promise.all(
        heldSymbols.map(async (symbol) => {
          const tick = await api.getAdjacentReplayTick(
            symbol,
            minute + 59_999,
            1,
            minute,
            at,
          );
          if (tick && tick.timeMs > minute + 59_999 && tick.timeMs <= at) {
            return tick.timeMs;
          }

          // Before tick history the next event is the next M1 bar.
          return (await beforeTickHistory(client, symbol, minute))
            ? await nextBarMinute(client, symbol, minute + 59_999, at)
            : null;
        }),
      );
      const nextTick = next.reduce<number>(
        (time, value) => (value == null ? time : Math.min(time, value)),
        Infinity,
      );
      const nextCommand =
        commands.find((command) => command.at >= minute + 60_000)?.at ?? Infinity;
      const nextTime = Math.min(nextTick, nextCommand);
      if (!Number.isFinite(nextTime)) {
        break;
      }
      minute = Math.floor(nextTime / 60_000) * 60_000 - 60_000;
    }
  }

  return book;
}

export function useReplayBroker(symbols: string[], currency = 'USD') {
  const client = useQueryClient();
  const symbolsKey = [...new Set(symbols)].sort().join('\n');
  useEffect(() => {
    let disposed = false;
    let working = false;
    let queued = false;
    let lifecycle = 0;
    const pump = async () => {
      queued = true;
      if (working) {
        return;
      }
      working = true;
      while (queued && !disposed) {
        queued = false;
        const replay = useTradingStore.getState();
        const session = activeReplaySession();
        if (
          !replay.isReplaying ||
          !session ||
          replay.replayCursorTimestamp == null ||
          replay.replayCursorTimestamp <= 0
        ) {
          continue;
        }
        const at = replay.replayCursorTimestamp;
        const position = replay.replayTickPosition;
        const version = lifecycle;
        const revision = useReplayTradingStore.getState().revision;
        const current = () =>
          !disposed &&
          version === lifecycle &&
          activeReplaySession()?.id === session.id &&
          revision === useReplayTradingStore.getState().revision;
        useReplayTradingStore.setState({ loading: true, error: null });
        try {
          let book = await reconcileReplayBook(client, session, at, position, current);
          const tracked = [
            ...new Set([
              ...symbolsKey.split('\n').filter(Boolean),
              ...book.positions.map((p) => p.symbol),
              ...book.orders.map((o) => o.symbol),
            ]),
          ];
          const quotes = await Promise.all(
            tracked.map((symbol) => quoteAt(client, symbol, at, position)),
          );
          if (!current()) {
            queued = !disposed;
            continue;
          }
          // A rewind supersedes an older forward load. Never flash future fills on the chart.
          const latest = useTradingStore.getState();
          if (
            latest.replayCursorTimestamp !== at ||
            JSON.stringify(latest.replayTickPosition) !== JSON.stringify(position)
          ) {
            if (
              compareReplayCursor(
                {
                  at: latest.replayCursorTimestamp ?? at,
                  position: latest.replayTickPosition,
                },
                { at, position },
              ) < 0
            ) {
              queued = true;
              continue;
            }
            queued = true;
          }
          book = { ...book, quotes: { ...book.quotes } };
          for (const quote of quotes) {
            if (quote) {
              book.quotes[quote.symbol] = quote;
            }
          }
          useReplayTradingStore.setState((state) => ({
            sessions: state.sessions.map((saved) =>
              saved.id === session.id ? { ...saved, book, cursor: at, position } : saved,
            ),
            loading: queued,
            error: null,
          }));
        } catch (error) {
          if (current()) {
            const latest = useTradingStore.getState();
            if (
              latest.replayCursorTimestamp !== at ||
              JSON.stringify(latest.replayTickPosition) !== JSON.stringify(position)
            ) {
              queued = true;
              continue;
            }
            useReplayTradingStore.setState({
              loading: false,
              error:
                error instanceof Error
                  ? error.message
                  : 'Unable to load historical execution quotes.',
            });
            useTradingStore.setState({ replayPaused: true });
            queued = false;
          }
        }
      }
      working = false;
    };
    const syncLifecycle = () => {
      const replay = useTradingStore.getState();
      if (
        replay.isReplaying &&
        replay.replayCursorTimestamp != null &&
        replay.replayCursorTimestamp > 0
      ) {
        if (!activeReplaySession()) {
          beginReplaySession(replay.replayCursorTimestamp, {
            startingBalance: 10_000,
            currency,
            commissionPerLotSide: 0,
          });
        }
        void pump();
      } else if (!replay.isReplaying) {
        lifecycle++;
        endReplaySession();
      }
    };
    const unsubscribeReplay = useTradingStore.subscribe((state, previous) => {
      if (
        state.isReplaying !== previous.isReplaying ||
        state.replayCursorTimestamp !== previous.replayCursorTimestamp ||
        state.replayTickPosition !== previous.replayTickPosition
      ) {
        syncLifecycle();
      }
    });
    const unsubscribeBroker = useReplayTradingStore.subscribe((state, previous) => {
      if (state.retry !== previous.retry || state.activeId !== previous.activeId) {
        void pump();
      }
    });
    syncLifecycle();

    return () => {
      disposed = true;
      lifecycle++;
      unsubscribeReplay();
      unsubscribeBroker();
    };
  }, [client, symbolsKey, currency]);
}

export function resetReplayTrading(settings: BrokerSettings) {
  if (!useTradingStore.getState().isReplaying) {
    throw new Error('Start replay first.');
  }
  if (useReplayTradingStore.getState().loading) {
    throw new Error('Wait for execution data before creating a session.');
  }
  validateReplaySettings(settings);
  endReplaySession();
  beginReplaySession(useTradingStore.getState().replayCursorTimestamp!, settings);
}
