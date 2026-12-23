import { apiErrorMessage } from '../../../../shared/api/errorMessage.ts';
import { fetchLegacyMarket, fetchMarket } from '../../../market-data/marketRoutes.ts';
import { MT5_SOURCE, rememberMarketSources } from '../../../market-data/source.ts';
import { getEconomicEvents, getMarketHealth } from '../marketData.ts';
import { sessionStore } from '../../../auth/session.ts';
import { accountsApi } from '../api/accounts.ts';
import { authApi } from '../api/auth.ts';
import { journalApi } from '../api/journal.ts';
import { loadMt5Candles as getMt5Candles } from '../candles/loadMt5Candles.ts';
import { persistentDrawings } from '../drawingPersistence.ts';
import type { LiveSnapshot } from '../liveTrading.ts';
import type { ReplayTick } from '../replay.ts';
import type { Account, AuthResponse, Candle, Symbol } from '../schemas.ts';
import { tradingHeaders, tradingRequest } from '../tradingSession.ts';
import { hasCloudSession } from '../userSync.ts';

/** Core market/account reads and workspace-owned chart persistence. */
function toAccount(snapshot: LiveSnapshot): Account {
  const account = snapshot.account;

  return {
    id: String(account.login),
    userId: sessionStore.getSnapshot()?.user.id ?? 'guest',
    templateId: snapshot.mode ?? 'paper',
    label: snapshot.mode === 'paper' ? 'Paper trading' : account.server,
    status: account.tradingAllowed ? 'ACTIVE' : 'READ_ONLY',
    balance: account.balance,
    equity: account.equity,
    margin: account.margin,
    freeMargin: account.freeMargin,
    phase: snapshot.mode === 'live' ? 'LIVE' : 'PAPER',
    startDate: '',
    createdAt: '',
    updatedAt: '',
    isHftMode: false,
  };
}

function currentUser() {
  const session = sessionStore.getSnapshot();
  if (!session) {
    throw new Error('Sign in to read an account profile.');
  }

  return {
    ...session.user,
    firstName: null,
    lastName: null,
    roles: ['trader'],
    status: 'ACTIVE',
    createdAt: '',
  };
}

// ── Chart drawings (terminalStorage) ─────────────────────────
const chartDrawings = persistentDrawings;

const candlesMeta = (candles: Candle[]) => ({
  candles: candles.map((candle) => ({ ...candle, timestamp: candle.time })),
  metadata: { isPartial: false, backfillQueued: false, historicalCoverageStart: null },
});

async function getMt5Tick(symbol: string) {
  const response = await fetchMarket(`tick/${encodeURIComponent(symbol)}`);
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(
      apiErrorMessage(body, `MT5 tick request failed (${response.status})`),
    );
  }

  return response.json() as Promise<{
    symbol: string;
    bid: number;
    ask: number;
    timestamp: string;
  }>;
}

async function getMt5Account() {
  return (await tradingRequest<LiveSnapshot>('/state')).account;
}

async function getMt5Positions() {
  return (await tradingRequest<LiveSnapshot>('/state')).positions;
}

async function getMt5History() {
  const response = await fetch('/api/trading/history', { headers: tradingHeaders() });
  if (!response.ok) {
    throw new Error(`MT5 history request failed (${response.status})`);
  }

  return response.json() as Promise<unknown[]>;
}

export const coreApi = {
  // Authentication uses the shared Core session.
  login: authApi.login,
  register: authApi.register,
  demoLogin: async (): Promise<AuthResponse> => {
    throw new Error('Guest paper trading opens without a simulated login.');
  },
  completeMfaLogin: async (_token: string, _code: string): Promise<AuthResponse> => {
    throw new Error('MFA is not supported by the local bridge.');
  },
  logout: authApi.logout,
  refreshToken: authApi.refreshToken,
  getMyProfile: () => Promise.resolve(currentUser()),
  getMe: () => Promise.resolve(currentUser()),

  // ── Accounts ──
  getMyAccounts: async () => [toAccount(await tradingRequest<LiveSnapshot>('/state'))],
  getMt5Account,
  getMt5Positions,
  getMt5History,
  getAccount: async () => toAccount(await tradingRequest<LiveSnapshot>('/state')),
  getAccountMetrics: async (_accountId?: string) => {
    const snapshot = await tradingRequest<LiveSnapshot>('/state');
    const a = toAccount(snapshot);

    return Promise.resolve({
      accountId: a.id,
      equity: a.equity,
      balance: a.balance,
      freeMargin: a.freeMargin,
      marginUsed: a.margin,
      floatingPnl: a.equity - a.balance,
      dailyPnl: 0,
      ddDaily: null,
      ddDailyMax: null,
      ddTotal: null,
      ddTotalMax: null,
      ddTrailing: null,
      ddTrailingMax: null,
      trailingDrawdownFloor: null,
      trailingDrawdownPeak: null,
      trailingDrawdownMode: null,
      trailingDrawdownTrailMode: null,
      trailingDrawdownFloorLocked: false,
      trailingDrawdownTrailToBreakeven: false,
      profitTargetPercent: null,
      profitTargetProgress: 0,
      minTradingDays: null,
      tradingDaysCompleted: 0,
      minDaysProgress: 0,
      status: a.status,
      phase: a.phase,
      highWaterMark: a.balance,
      startingBalance: a.template?.startingBalance ?? a.balance,
      currency: 'USD',
      lastMarkTs: new Date().toISOString(),
    });
  },

  // ── Symbols & market data ──
  getSymbols: async () => {
    const response = await fetchMarket('symbols');
    if (!response.ok) {
      throw new Error(`Market symbols request failed (${response.status})`);
    }
    const value = (await response.json()) as Symbol[];

    if (!Array.isArray(value)) {
      return [];
    }
    rememberMarketSources(value.map((item) => item.source));

    // Older Core omits the source; those symbols are MT5.
    return value.map((item) => ({ ...item, source: item.source ?? MT5_SOURCE }));
  },
  getCandles: async (
    symbol: string,
    timeframe: string,
    limit?: number,
    range?: { fromMs: number; toMs: number },
    options?: { signal?: AbortSignal },
  ) => getMt5Candles(symbol, timeframe, limit, range, options),
  getCandlesWithMeta: async (
    symbol: string,
    timeframe: string,
    limit?: number,
    range?: { fromMs: number; toMs: number },
    options?: { signal?: AbortSignal },
  ) => candlesMeta(await getMt5Candles(symbol, timeframe, limit, range, options)),
  getTick: async (symbol: string) => {
    return getMt5Tick(symbol);
  },
  getReplayTicks: async (
    symbol: string,
    fromMs: number,
    toMs: number,
    options?: { signal?: AbortSignal; priority?: 'foreground' | 'background' },
  ): Promise<ReplayTick[]> => {
    const params = new URLSearchParams({
      from: String(Math.ceil(fromMs)),
      to: String(Math.ceil(toMs)),
      priority: options?.priority ?? 'foreground',
    });
    const response = await fetchLegacyMarket(
      `replay-ticks/${encodeURIComponent(symbol)}?${params}`,
      { signal: options?.signal },
    );
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new Error(apiErrorMessage(body, `Tick history failed (${response.status})`));
    }

    return ((await response.json()) as { ticks: ReplayTick[] }).ticks;
  },
  getAdjacentReplayTick: async (
    symbol: string,
    at: number,
    direction: -1 | 1,
    start: number,
    end: number,
    sequence?: number,
  ): Promise<ReplayTick | null> => {
    // Ticks have integral timestamps. Preserve strict next/previous comparisons
    // at fractional playback cursors, including the event in the current ms.
    const boundary = direction === 1 ? Math.floor(at) : Math.ceil(at);
    const params = new URLSearchParams({
      at: String(boundary),
      direction: String(direction),
      start: String(Math.min(Math.ceil(start), boundary)),
      end: String(Math.max(Math.floor(end), boundary)),
    });
    if (sequence != null && Number.isInteger(at)) {
      params.set('sequence', String(sequence));
    }
    const response = await fetchLegacyMarket(
      `replay-tick/${encodeURIComponent(symbol)}?${params}`,
    );
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new Error(
        apiErrorMessage(body, `Tick navigation failed (${response.status})`),
      );
    }

    return ((await response.json()) as { tick: ReplayTick | null }).tick;
  },
  getMarketDataHealth: getMarketHealth,
  getEconomicCalendar: getEconomicEvents,

  // Trade journal persists in Core.
  getJournalEntries: journalApi.getJournalEntries,
  createJournalEntry: journalApi.createJournalEntry,
  updateJournalEntry: journalApi.updateJournalEntry,
  deleteJournalEntry: journalApi.deleteJournalEntry,

  // ── Chart persistence ──
  chartDrawings,
  getPreferences: async () => {
    if (!hasCloudSession()) {
      return {};
    }

    return authApi.getPreferences();
  },
  savePreferences: async (preferences: Record<string, string>) => {
    if (!hasCloudSession()) {
      return { success: true };
    }

    return authApi.savePreferences(preferences);
  },
  isAiTraderEnabled: () => Promise.resolve({ enabled: false }),
  replayGetSession: accountsApi.replayGetSession,
};
