import { create } from 'zustand';
import { terminalStorage } from '../integration/storage.ts';
import { createUuid } from '../lib/createUuid.ts';
import type { ReplayTickPosition } from './replay.ts';
import {
  commandVisible,
  emptyReplayBook,
  runReplayEvents,
  validReplayQuote,
  type BrokerAction,
  type BrokerCommand,
  type BrokerSettings,
  type PartialTakeProfit,
  type ReplayBook,
  type ReplayInstrument,
  type ReplayOrderKind,
  type ReplaySide,
} from './replayBroker.ts';
import { useTradingStore } from './store/store.tsx';

export type BacktestSession = {
  id: string;
  createdAt: number;
  endedAt: number | null;
  startAt: number;
  cursor: number;
  position: ReplayTickPosition | null;
  settings: BrokerSettings;
  commands: BrokerCommand[];
  book: ReplayBook;
};
const STORAGE = 'opencharts-replay-trading-v1';

function readSessions(): BacktestSession[] {
  try {
    const saved = JSON.parse(terminalStorage.getItem(STORAGE) ?? '[]');

    return Array.isArray(saved)
      ? saved
          .filter(
            (s) =>
              typeof s?.id === 'string' &&
              Number.isFinite(s?.cursor) &&
              Number.isFinite(s?.settings?.startingBalance) &&
              s.settings.startingBalance > 0 &&
              Number.isFinite(s?.book?.balance) &&
              s.book.quotes &&
              [
                s.book.positions,
                s.book.orders,
                s.book.deals,
                s.book.log,
                s.book.equityCurve,
                s.commands,
              ].every(Array.isArray),
          )
          .map((session) => {
            const explicitTriggers = new Set<string>();
            for (const command of session.commands) {
              if (
                command?.action?.type === 'modify' &&
                Object.prototype.hasOwnProperty.call(
                  command.action.changes ?? {},
                  'breakEvenTrigger',
                )
              ) {
                explicitTriggers.add(command.action.id);
              }
              if (command?.action?.type === 'place' && command.action.order) {
                delete command.action.order.breakEvenTrigger;
              }
            }
            for (const item of [...session.book.positions, ...session.book.orders]) {
              if (!explicitTriggers.has(item.id)) {
                delete item.breakEvenTrigger;
              }
            }

            return session;
          })
      : [];
  } catch {
    return [];
  }
}

type BrokerStore = {
  sessions: BacktestSession[];
  activeId: string | null;
  loading: boolean;
  error: string | null;
  retry: number;
  revision: number;
};
export const useReplayTradingStore = create<BrokerStore>(() => ({
  sessions: readSessions(),
  activeId: null,
  loading: false,
  error: null,
  retry: 0,
  revision: 0,
}));
export function activeReplaySession(): BacktestSession | undefined {
  const state = useReplayTradingStore.getState();

  return state.sessions.find((s) => s.id === state.activeId);
}
export function saveReplaySessions() {
  try {
    terminalStorage.setItem(
      STORAGE,
      JSON.stringify(useReplayTradingStore.getState().sessions),
    );
  } catch {
    useReplayTradingStore.setState({
      error: 'Browser storage is full. Export this session before closing the page.',
    });
  }
}
export function restoreReplaySessions() {
  clearTimeout(saveTimer);
  useReplayTradingStore.setState({
    sessions: readSessions(),
    activeId: null,
    loading: false,
    error: null,
    retry: 0,
    revision: 0,
  });
}
let saveTimer: ReturnType<typeof setTimeout> | undefined;
useReplayTradingStore.subscribe((state, previous) => {
  if (state.sessions === previous.sessions) {
    return;
  }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveReplaySessions, 500);
});
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', saveReplaySessions);
}

export function validateReplaySettings(settings: BrokerSettings) {
  if (
    !Number.isFinite(settings.startingBalance) ||
    settings.startingBalance <= 0 ||
    !Number.isFinite(settings.commissionPerLotSide) ||
    settings.commissionPerLotSide < 0
  ) {
    throw new Error('Enter a positive balance and non-negative commission.');
  }
}
export function beginReplaySession(
  cursor: number,
  settings: BrokerSettings = {
    startingBalance: 10_000,
    currency: 'USD',
    commissionPerLotSide: 0,
  },
) {
  if (!Number.isFinite(cursor) || cursor <= 0) {
    throw new Error('Select a loaded candle before starting replay.');
  }
  validateReplaySettings(settings);
  const session: BacktestSession = {
    id: createUuid(),
    createdAt: Date.now(),
    endedAt: null,
    startAt: cursor,
    cursor,
    position: null,
    settings,
    commands: [],
    book: emptyReplayBook(settings),
  };
  useReplayTradingStore.setState((s) => ({
    sessions: [session, ...s.sessions],
    activeId: session.id,
    loading: true,
    error: null,
    revision: s.revision + 1,
  }));

  return session;
}
export function endReplaySession() {
  const id = useReplayTradingStore.getState().activeId;
  if (!id) {
    return;
  }
  useReplayTradingStore.setState((s) => ({
    sessions: s.sessions.map((session) =>
      session.id === id ? { ...session, endedAt: Date.now() } : session,
    ),
    activeId: null,
    loading: false,
    revision: s.revision + 1,
  }));
  saveReplaySessions();
}
export function updateReplaySession(id: string, update: Partial<BacktestSession>) {
  useReplayTradingStore.setState((s) => ({
    sessions: s.sessions.map((session) =>
      session.id === id ? { ...session, ...update } : session,
    ),
  }));
}
export function replayBrokerReady(
  session: BacktestSession | undefined,
): session is BacktestSession {
  const replay = useTradingStore.getState();
  const broker = useReplayTradingStore.getState();

  return (
    !!session &&
    replay.isReplaying &&
    broker.activeId === session.id &&
    !broker.loading &&
    !broker.error &&
    session.cursor === replay.replayCursorTimestamp &&
    JSON.stringify(session.position) === JSON.stringify(replay.replayTickPosition)
  );
}
export function canEditReplaySession(
  session: BacktestSession | undefined,
): session is BacktestSession {
  return (
    !!session &&
    useTradingStore.getState().isReplaying &&
    useReplayTradingStore.getState().activeId === session.id
  );
}

/** Editing is available during playback. Freeze at the visible cursor, finish
 * its historical executions, then append the user's action at that exact time. */
export async function synchronizedReplayAction(
  symbol: string,
  action: BrokerAction,
  resumeAfter = false,
): Promise<string> {
  const replay = useTradingStore.getState();
  const session = activeReplaySession();
  if (!canEditReplaySession(session)) {
    throw new Error('This backtest is no longer active.');
  }
  const resume = resumeAfter || !replay.replayPaused;
  const cursor = replay.replayCursorTimestamp;
  const position = replay.replayTickPosition;
  const sameContext = () =>
    useTradingStore.getState().isReplaying &&
    activeReplaySession()?.id === session.id &&
    useTradingStore.getState().replayCursorTimestamp === cursor &&
    useTradingStore.getState().replayTickPosition === position;
  useTradingStore.setState({ replayPaused: true });
  try {
    if (!replayBrokerReady(activeReplaySession())) {
      await new Promise<void>((resolve, reject) => {
        let done = false;
        let unsubscribeBroker = () => {};
        let unsubscribeReplay = () => {};
        const finish = (error?: Error) => {
          if (done) {
            return;
          }
          done = true;
          clearTimeout(timer);
          unsubscribeBroker();
          unsubscribeReplay();
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        };
        const check = () => {
          if (!sameContext()) {
            finish(
              new Error(
                'Replay time changed while editing. Try again at the new cursor.',
              ),
            );
          } else if (useReplayTradingStore.getState().error) {
            finish(new Error(useReplayTradingStore.getState().error!));
          } else if (replayBrokerReady(activeReplaySession())) {
            finish();
          }
        };
        const timer = setTimeout(
          () =>
            finish(new Error('Execution quotes are still synchronizing. Please retry.')),
          20_000,
        );
        unsubscribeBroker = useReplayTradingStore.subscribe(check);
        unsubscribeReplay = useTradingStore.subscribe(check);
        check();
      });
    }
    if (!sameContext()) {
      throw new Error('Replay time changed while editing.');
    }

    return submitReplayAction(symbol, action);
  } finally {
    if (resume && sameContext() && replayBrokerReady(activeReplaySession())) {
      useTradingStore.setState({ replayPaused: false });
    }
  }
}
export function submitReplayAction(symbol: string, action: BrokerAction): string {
  const session = activeReplaySession();
  if (!replayBrokerReady(session)) {
    throw new Error('Wait for historical execution data to finish loading.');
  }
  const quote = session.book.quotes[symbol];
  if (!validReplayQuote(quote) || quote.timeMs > session.cursor) {
    throw new Error('No historical Bid/Ask at this replay time.');
  }
  if (action.type !== 'place') {
    const item = [...session.book.positions, ...session.book.orders].find(
      (p) => p.id === action.id,
    );
    if (!item || item.symbol !== symbol) {
      throw new Error('Order does not belong to this chart symbol.');
    }
  } else if (action.order.symbol !== symbol) {
    throw new Error('Order symbol does not match the chart.');
  }
  const command: BrokerCommand = {
    id: createUuid(),
    at: session.cursor,
    position: session.position,
    quote,
    action,
  };
  // Trading after a rewind creates a new branch. Future commands must not affect this branch.
  const commands = session.commands.filter((c) =>
    commandVisible(c, session.cursor, session.position),
  );
  const book = runReplayEvents(session.book, session.settings, [], [command]);
  updateReplaySession(session.id, { commands: [...commands, command], book });
  useReplayTradingStore.setState((s) => ({ revision: s.revision + 1 }));
  saveReplaySessions();

  return action.type === 'place' ? action.order.id : action.id;
}
export type ReplayOrderInput = {
  instrument: ReplayInstrument;
  side: ReplaySide;
  kind: ReplayOrderKind;
  quantity: number;
  price?: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  partialTakeProfits?: PartialTakeProfit[];
  /** Optional grid/cluster tag; omitted from saved commands when unset. */
  group?: string;
};

function replayOrderAction(input: ReplayOrderInput): BrokerAction {
  return {
    type: 'place',
    order: {
      id: createUuid(),
      symbol: input.instrument.symbol,
      instrument: input.instrument,
      side: input.side,
      kind: input.kind,
      quantity: input.quantity,
      price: input.price,
      stopLoss: input.stopLoss ?? null,
      takeProfit: input.takeProfit ?? null,
      partialTakeProfits: input.partialTakeProfits?.map((target) => ({ ...target })),
      createdAt: useTradingStore.getState().replayCursorTimestamp ?? 0,
      ...(input.group ? { group: input.group } : {}),
    },
  };
}

export function placeReplayOrder(input: ReplayOrderInput) {
  return submitReplayAction(input.instrument.symbol, replayOrderAction(input));
}
export function placeReplayOrderAsync(input: ReplayOrderInput) {
  return synchronizedReplayAction(input.instrument.symbol, replayOrderAction(input));
}
