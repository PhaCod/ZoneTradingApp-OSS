import { create } from 'zustand';
import { terminalStorage } from '../../integration/storage.ts';
import { api } from '../api.ts';
import { API_BASE } from '../api/request.ts';
import type { ReplayStep, ReplayTickPosition } from '../replay.ts';
import type { Account, Order, Position, Symbol, User } from '../schemas.ts';
import { wsClient } from '../ws.ts';

function readStoredUser(): User | null {
  const raw = terminalStorage.getItem('user');
  if (!raw) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(raw);

    return value && typeof value === 'object' ? (value as User) : null;
  } catch {
    terminalStorage.removeItem('user');

    return null;
  }
}

function markLegacyChartDataForImport(userId: string): void {
  const migrationKey = `opencharts_sync_migrated:${userId}`;
  if (terminalStorage.getItem(migrationKey) === 'true') {
    return;
  }
  const storedUser = readStoredUser();
  const previousAccountId = terminalStorage.getItem('opencharts_last_account_id');
  const mayImportPreviousData =
    !previousAccountId ||
    previousAccountId === 'demo-user' ||
    previousAccountId === userId;
  if (
    mayImportPreviousData &&
    (!storedUser ||
      storedUser.id === 'demo-user' ||
      terminalStorage.getItem('is_demo') === 'true')
  ) {
    terminalStorage.setItem(`opencharts_sync_import_legacy:${userId}`, 'true');
  }
}

type LoginMfaResponse = {
  mfaRequired: true;
  mfaToken: string;
  userId: string;
};

// ── Auth Store ──────────────────────────────────────────────
interface AuthState {
  accessToken: string | null;
  refreshToken: string | null;
  user: User | null;
  isDemo: boolean;
  mfaPending: { mfaToken: string; userId: string } | null;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string) => Promise<void>;
  googleLogin: (credential: string, firmSlug: string) => Promise<void>;
  demoLogin: () => Promise<void>;
  completeMfa: (code: string) => Promise<void>;
  cancelMfa: () => void;
  logout: () => void;
  restoreSession: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  accessToken: terminalStorage.getItem('access_token'),
  refreshToken: terminalStorage.getItem('refresh_token'),
  user: readStoredUser(),
  isDemo: terminalStorage.getItem('is_demo') === 'true',
  mfaPending: null,

  login: async (email, password) => {
    const data = await api.login(email, password);
    // Check if MFA is required
    if ('mfaRequired' in data && data.mfaRequired) {
      const mfaData = data as unknown as LoginMfaResponse;
      set({
        mfaPending: {
          mfaToken: mfaData.mfaToken,
          userId: mfaData.userId,
        },
      });

      return;
    }
    markLegacyChartDataForImport(data.user.id);
    terminalStorage.removeItem('active_account');
    terminalStorage.setItem('access_token', data.accessToken);
    terminalStorage.setItem('refresh_token', data.refreshToken);
    terminalStorage.setItem('user', JSON.stringify(data.user));
    terminalStorage.removeItem('is_demo');
    set({
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      user: data.user,
      isDemo: false,
      mfaPending: null,
    });
    wsClient.connect(data.accessToken);
    startTokenRefresh();
  },

  register: async (email, password) => {
    const data = await api.register({ email, password });
    markLegacyChartDataForImport(data.user.id);
    terminalStorage.removeItem('active_account');
    terminalStorage.setItem('access_token', data.accessToken);
    terminalStorage.setItem('refresh_token', data.refreshToken);
    terminalStorage.setItem('user', JSON.stringify(data.user));
    terminalStorage.removeItem('is_demo');
    set({
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      user: data.user,
      isDemo: false,
      mfaPending: null,
    });
    wsClient.connect(data.accessToken);
    startTokenRefresh();
  },

  googleLogin: async (credential, firmSlug) => {
    const res = await fetch(`${API_BASE}/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential, firmSlug }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error(json?.error?.message || 'Google login failed');
    }
    const data = json?.data ?? json;
    terminalStorage.setItem('access_token', data.accessToken);
    terminalStorage.setItem('refresh_token', data.refreshToken);
    terminalStorage.setItem('user', JSON.stringify(data.user));
    terminalStorage.removeItem('is_demo');
    set({
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      user: data.user,
      isDemo: false,
      mfaPending: null,
    });
    wsClient.connect(data.accessToken);
  },

  demoLogin: async () => {
    // Clear any stale account selection from a previous session
    terminalStorage.removeItem('active_account');
    const data = await api.demoLogin();
    terminalStorage.setItem('access_token', data.accessToken);
    terminalStorage.setItem('refresh_token', data.refreshToken);
    terminalStorage.setItem('user', JSON.stringify(data.user));
    terminalStorage.setItem('is_demo', 'true');
    set({
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      user: data.user,
      isDemo: true,
      mfaPending: null,
    });
    wsClient.connect(data.accessToken);
  },

  completeMfa: async (code) => {
    const pending = get().mfaPending;
    if (!pending) {
      throw new Error('No MFA pending');
    }
    const data = await api.completeMfaLogin(pending.mfaToken, code);
    terminalStorage.setItem('access_token', data.accessToken);
    terminalStorage.setItem('refresh_token', data.refreshToken);
    terminalStorage.setItem('user', JSON.stringify(data.user));
    set({
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      user: data.user,
      mfaPending: null,
    });
    wsClient.connect(data.accessToken);
  },

  cancelMfa: () => {
    set({ mfaPending: null });
  },

  logout: () => {
    // AUTH-VULN-06/07: Send refresh token to server for proper revocation
    const rt = terminalStorage.getItem('refresh_token');
    const user = get().user;
    if (user?.id) {
      terminalStorage.setItem('opencharts_last_account_id', user.id);
    }
    api.logout(rt || undefined).catch((error: unknown) => {
      console.warn('Could not revoke the server refresh session during logout.', error);
    });
    terminalStorage.removeItem('access_token');
    terminalStorage.removeItem('refresh_token');
    terminalStorage.removeItem('user');
    terminalStorage.removeItem('is_demo');
    terminalStorage.removeItem('active_account');
    set({ accessToken: null, refreshToken: null, user: null, isDemo: false });
    _positionsReqSeq++;
    _ordersReqSeq++;
    useTradingStore.setState({
      activeAccountId: null,
      accounts: [],
      positions: [],
      orders: [],
    });
    wsClient.disconnect();
    stopTokenRefresh();
  },

  restoreSession: async () => {
    const token = terminalStorage.getItem('access_token');
    if (!token) {
      return;
    }
    const rt = terminalStorage.getItem('refresh_token');
    // If the token is expired or within 5 minutes of expiry, refresh immediately
    // rather than waiting for the scheduler (which floors at 60s and won't help
    // a token that's already dead after the phone was locked).
    if (rt && isTokenStale(token)) {
      try {
        const result = await api.refreshToken(rt);
        terminalStorage.setItem('access_token', result.accessToken);
        terminalStorage.setItem('refresh_token', result.refreshToken);
        set({ accessToken: result.accessToken, refreshToken: result.refreshToken });
        wsClient.connect(result.accessToken);
        startTokenRefresh();
      } catch {
        get().logout();
      }

      return;
    }
    wsClient.connect(token);
    if (rt) {
      startTokenRefresh();
    }
  },
}));

// Silent token refresh - refresh 60s before expiry
let refreshTimer: ReturnType<typeof setTimeout> | null = null;

function isTokenStale(token: string, thresholdMs = 5 * 60 * 1000): boolean {
  try {
    const payload = JSON.parse(atob(token.split('.')[1]!));

    return payload.exp * 1000 - Date.now() < thresholdMs;
  } catch {
    return true;
  }
}

// BUG-63 FIX: Calculate time-to-expiry from the JWT so the first refresh
// fires before the token actually expires, not on a blind 13-min interval.
// Floor is 60s — never refresh more often than once a minute, even if the
// token expiry math returns something tiny (clock skew, short-TTL token).
// Refreshing tighter than that just trips the gateway rate-limiter and
// cascades into a forced logout.
function getTokenExpiresIn(token: string): number {
  try {
    const payload = JSON.parse(atob(token.split('.')[1]!));
    const exp = payload.exp;
    if (typeof exp !== 'number') {
      return 13 * 60 * 1000;
    } // fallback
    const msRemaining = exp * 1000 - Date.now();

    // Refresh 60 seconds before expiry, with a hard floor of 60s.
    return Math.max(msRemaining - 60_000, 60_000);
  } catch {
    return 13 * 60 * 1000; // fallback: 13 minutes
  }
}

function startTokenRefresh() {
  stopTokenRefresh();

  let retries = 0;
  const MAX_RETRIES = 3;

  const doRefresh = async () => {
    const rt = terminalStorage.getItem('refresh_token');
    if (!rt) {
      return;
    }
    try {
      const result = await api.refreshToken(rt);
      retries = 0; // reset on success
      terminalStorage.setItem('access_token', result.accessToken);
      terminalStorage.setItem('refresh_token', result.refreshToken);
      useAuthStore.setState({
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
      });
      wsClient.reauthenticate(result.accessToken);
      // Schedule next refresh based on new token's expiry
      const nextDelay = getTokenExpiresIn(result.accessToken);
      refreshTimer = setTimeout(doRefresh, nextDelay);
    } catch {
      retries++;
      if (retries <= MAX_RETRIES) {
        // Retry after a short backoff instead of logging out immediately
        const backoff = retries * 5_000; // 5s, 10s, 15s
        refreshTimer = setTimeout(doRefresh, backoff);
      } else {
        // All retries exhausted — force logout
        useAuthStore.getState().logout();
      }
    }
  };

  // Schedule first refresh based on current token's actual expiry
  const currentToken = terminalStorage.getItem('access_token');
  const firstDelay = currentToken ? getTokenExpiresIn(currentToken) : 13 * 60 * 1000;
  refreshTimer = setTimeout(doRefresh, firstDelay);
}

function stopTokenRefresh() {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
}

// ── Trading Store ───────────────────────────────────────────
interface CandleBar {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  timestamp: number;
}

export type TickEntry = {
  bid: number;
  ask: number;
  timestamp: number;
  /** Pre-formatted with symbol-correct decimal places — avoids toFixed() during renders */
  bidFmt: string;
  askFmt: string;
};

// RAF tick buffers — batch all WS ticks arriving in one frame into a single set()
const _pendingTicks = new Map<string, TickEntry>();
let _tickRafId: number | null = null;
const _pendingLiveTicks = new Map<string, TickEntry>();
let _liveTickRafId: number | null = null;

/** Per-symbol decimal precision cache — populated on first tick, avoids O(n) symbol lookup per tick */
const _symbolDecimals = new Map<string, number>();
let _positionsReqSeq = 0;
let _ordersReqSeq = 0;

export function _pipDecimals(tickSize?: number | null): number {
  if (!tickSize || !Number.isFinite(tickSize) || tickSize <= 0) {
    return 5;
  }
  const s = String(tickSize).toLowerCase();
  const expIdx = s.indexOf('e');
  if (expIdx >= 0) {
    const mantissa = s.slice(0, expIdx);
    const exp = Number.parseInt(s.slice(expIdx + 1), 10);
    const dot = mantissa.indexOf('.');
    const fracDigits = dot >= 0 ? mantissa.length - dot - 1 : 0;

    return Math.max(0, fracDigits - exp);
  }
  const dot = s.indexOf('.');

  return dot >= 0 ? s.length - dot - 1 : 2;
}

interface TradingState {
  activeAccountId: string | null;
  accounts: Account[];
  positions: Position[];
  orders: Order[];
  symbols: Symbol[];
  selectedSymbol: string;
  watchlistSymbolInterest: string[];
  chartLayoutSymbols: string[];
  multiChartMode: boolean;
  /** Delayed ticks — HFT lag applied; what the account "sees" */
  ticks: Record<string, TickEntry>;
  /** Throttled price snapshots used only by the watchlist UI. */
  watchlistTicks: Record<string, TickEntry>;
  /** Live (undelayed) ticks — pushed as HftLiveTick by ws-handler for HFT clients.
   *  Empty for non-HFT users. Replaces the 500ms REST poll for gap detection. */
  liveTicks: Record<string, TickEntry>;
  /** Latest WS candle update keyed by "symbol:timeframe" */
  liveCandleUpdates: Record<string, CandleBar>;
  /** Monotonic counter bumped when a replay session starts or stops — included in
   *  the candle query key so React Query treats every replay session as a
   *  brand-new query, eliminating any stale-data / structural-sharing issues. */
  replayVersion: number;
  /** Whether the market-data adapter is currently in replay mode (started, paused, or playing). */
  isReplaying: boolean;
  /** True only when replay is active but paused. */
  replayPaused: boolean;
  /** Current playback speed multiplier. */
  replaySpeed: number;
  replayStep: ReplayStep;
  replayTickPosition: ReplayTickPosition | null;
  replayLoading: boolean;
  replayError: string | null;
  /** Cursor position in the replay timeline (epoch ms). */
  replayCursorTimestamp: number | null;
  /** Session date (YYYY-MM-DD) of the active replay, set when replay starts. */
  replaySessionDate: string | null;

  setActiveAccount: (id: string) => void;
  loadAccounts: () => Promise<void>;
  updateAccountInStore: (updated: Partial<Account> & Pick<Account, 'id'>) => void;
  loadPositions: () => Promise<void>;
  loadOrders: () => Promise<void>;
  loadSymbols: () => Promise<void>;
  updateTick: (symbolName: string, bid: number, ask: number, timestamp: number) => void;
  updateWatchlistTicks: (
    updates: Record<string, { bid: number; ask: number; timestamp: number }>,
  ) => void;
  updateLiveTick: (
    symbolName: string,
    bid: number,
    ask: number,
    timestamp: number,
  ) => void;
  updateCandleFromWs: (symbol: string, timeframe: string, bar: CandleBar) => void;
  setSelectedSymbol: (symbol: string) => void;
  setWatchlistSymbolInterest: (symbols: string[]) => void;
  setChartLayoutSymbols: (symbols: string[]) => void;
  setMultiChartMode: (enabled: boolean) => void;
  setPositions: (positions: Position[]) => void;
  setOrders: (orders: Order[]) => void;
  setReplaySessionDate: (date: string | null) => void;
  /** Bump replay version and update replay state — call on ReplayStateChanged WS events */
  onReplayStateChanged: (
    action: string,
    opts?: { speed?: number; cursorTimestamp?: number },
  ) => void;
}

export const useTradingStore = create<TradingState>((set, get) => ({
  activeAccountId: terminalStorage.getItem('active_account'),
  accounts: [],
  positions: [],
  orders: [],
  symbols: [],
  selectedSymbol: terminalStorage.getItem('opencharts:selected-symbol') || 'XAUUSD',
  watchlistSymbolInterest: [],
  chartLayoutSymbols: [],
  multiChartMode: false,
  ticks: {},
  watchlistTicks: {},
  liveTicks: {},
  liveCandleUpdates: {},
  replayVersion: 0,
  isReplaying: false,
  replayPaused: false,
  replaySpeed: 1,
  replayStep: 'chart',
  replayTickPosition: null,
  replayLoading: false,
  replayError: null,
  replayCursorTimestamp: null,
  replaySessionDate: null,

  setActiveAccount: (id) => {
    _positionsReqSeq++;
    _ordersReqSeq++;
    terminalStorage.setItem('active_account', id);
    set({ activeAccountId: id });
  },

  loadAccounts: async () => {
    const accounts = await api.getMyAccounts();
    set({ accounts });
    const currentId = get().activeAccountId;
    // Auto-select first account if none selected OR if current selection isn't in the list
    const currentValid =
      currentId && accounts.some((account) => account.id === currentId);
    if (!currentValid && accounts.length > 0) {
      const firstAccountId = accounts[0]?.id;
      if (firstAccountId) {
        get().setActiveAccount(firstAccountId);
      }
    }
    // Register all account IDs with the WS client so EquityUpdated events are received
    wsClient.subscribeAccounts(accounts.map((account) => account.id));
  },

  updateAccountInStore: (updated) => {
    set((state) => ({
      accounts: state.accounts.map((account) =>
        account.id === updated.id ? { ...account, ...updated } : account,
      ),
    }));
  },

  loadPositions: async () => {
    const id = get().activeAccountId;
    if (!id) {
      return;
    }
    const seq = ++_positionsReqSeq;
    const positions = await api.getPositions(id);
    if (seq !== _positionsReqSeq || get().activeAccountId !== id) {
      return;
    }
    set({ positions });
  },

  loadOrders: async () => {
    const id = get().activeAccountId;
    if (!id) {
      return;
    }
    const seq = ++_ordersReqSeq;
    const orders = await api.getOrders(id);
    if (seq !== _ordersReqSeq || get().activeAccountId !== id) {
      return;
    }
    set({ orders });
  },

  loadSymbols: async () => {
    const symbols = await api.getSymbols();
    const current = get().selectedSymbol;
    const currentExists = symbols.some((symbol) => symbol.name === current);
    const preferred = symbols.find((symbol) =>
      symbol.name.toUpperCase().startsWith('XAUUSD'),
    );
    set({
      symbols,
      selectedSymbol: currentExists
        ? current
        : (preferred?.name ?? symbols[0]?.name ?? current),
    });
  },

  updateTick: (symbolName, bid, ask, timestamp) => {
    // 1. Check pending buffer (same-frame dedup with timestamp awareness)
    const pending = _pendingTicks.get(symbolName);
    if (
      pending &&
      pending.bid === bid &&
      pending.ask === ask &&
      pending.timestamp >= timestamp
    ) {
      return;
    }
    // 2. When buffer is empty, also check committed state (cross-RAF dedup — prevents redundant flush)
    if (!pending) {
      const committed = get().ticks[symbolName];
      if (
        committed &&
        committed.bid === bid &&
        committed.ask === ask &&
        committed.timestamp >= timestamp
      ) {
        return;
      }
    }
    // 3. Resolve symbol-correct decimal precision (cached after first hit)
    if (!_symbolDecimals.has(symbolName)) {
      const sym = get().symbols.find((s) => s.name === symbolName);
      if (sym) {
        _symbolDecimals.set(symbolName, _pipDecimals(sym.tickSize));
      }
    }
    const decimals = _symbolDecimals.get(symbolName) ?? 5;
    _pendingTicks.set(symbolName, {
      bid,
      ask,
      timestamp,
      bidFmt: bid.toFixed(decimals),
      askFmt: ask.toFixed(decimals),
    });
    if (_tickRafId === null) {
      _tickRafId = requestAnimationFrame(() => {
        const updates = Object.fromEntries(_pendingTicks);
        // Clear BEFORE set() so any tick that arrives synchronously inside a Zustand
        // subscriber during set() goes into a fresh buffer and gets its own RAF.
        _pendingTicks.clear();
        _tickRafId = null;
        set((s) => ({ ticks: { ...s.ticks, ...updates } }));
      });
    }
  },

  updateWatchlistTicks: (updates) => {
    const formatted: Record<string, TickEntry> = {};
    for (const [symbolName, tick] of Object.entries(updates)) {
      if (!_symbolDecimals.has(symbolName)) {
        const symbol = get().symbols.find((item) => item.name === symbolName);
        if (symbol) {
          _symbolDecimals.set(symbolName, _pipDecimals(symbol.tickSize));
        }
      }
      const decimals = _symbolDecimals.get(symbolName) ?? 5;
      formatted[symbolName] = {
        ...tick,
        bidFmt: tick.bid.toFixed(decimals),
        askFmt: tick.ask.toFixed(decimals),
      };
    }
    if (Object.keys(formatted).length > 0) {
      set((state) => ({ watchlistTicks: { ...state.watchlistTicks, ...formatted } }));
    }
  },

  updateLiveTick: (symbolName, bid, ask, timestamp) => {
    const pending = _pendingLiveTicks.get(symbolName);
    if (
      pending &&
      pending.bid === bid &&
      pending.ask === ask &&
      pending.timestamp >= timestamp
    ) {
      return;
    }
    if (!pending) {
      const committed = get().liveTicks[symbolName];
      if (
        committed &&
        committed.bid === bid &&
        committed.ask === ask &&
        committed.timestamp >= timestamp
      ) {
        return;
      }
    }
    if (!_symbolDecimals.has(symbolName)) {
      const sym = get().symbols.find((s) => s.name === symbolName);
      if (sym) {
        _symbolDecimals.set(symbolName, _pipDecimals(sym.tickSize));
      }
    }
    const decimals = _symbolDecimals.get(symbolName) ?? 5;
    _pendingLiveTicks.set(symbolName, {
      bid,
      ask,
      timestamp,
      bidFmt: bid.toFixed(decimals),
      askFmt: ask.toFixed(decimals),
    });
    if (_liveTickRafId === null) {
      _liveTickRafId = requestAnimationFrame(() => {
        const updates = Object.fromEntries(_pendingLiveTicks);
        _pendingLiveTicks.clear();
        _liveTickRafId = null;
        set((s) => ({ liveTicks: { ...s.liveTicks, ...updates } }));
      });
    }
  },

  updateCandleFromWs: (symbol, timeframe, bar) => {
    const key = `${symbol}:${timeframe}`;
    set((state) => ({
      liveCandleUpdates: { ...state.liveCandleUpdates, [key]: bar },
    }));
  },

  setSelectedSymbol: (symbol) =>
    set((state) =>
      state.selectedSymbol === symbol
        ? { selectedSymbol: symbol }
        : { selectedSymbol: symbol, liveCandleUpdates: {} },
    ),
  setWatchlistSymbolInterest: (symbols) =>
    set((state) =>
      state.watchlistSymbolInterest.length === symbols.length &&
      state.watchlistSymbolInterest.every((symbol, index) => symbol === symbols[index])
        ? state
        : { watchlistSymbolInterest: symbols },
    ),
  setChartLayoutSymbols: (symbols) =>
    set((state) =>
      state.chartLayoutSymbols.length === symbols.length &&
      state.chartLayoutSymbols.every((symbol, index) => symbol === symbols[index])
        ? state
        : { chartLayoutSymbols: symbols },
    ),
  setMultiChartMode: (enabled) =>
    set((state) =>
      state.multiChartMode === enabled ? state : { multiChartMode: enabled },
    ),
  setPositions: (positions) => set({ positions }),
  setOrders: (orders) => set({ orders }),
  setReplaySessionDate: (date) => set({ replaySessionDate: date }),

  onReplayStateChanged: (action, opts) => {
    set((state) => nextReplayState(state, action, opts));
  },
}));

/**
 * Play/pause state after a replay action. Seek and speed changes must not
 * alter it — a seek while paused stays paused; only transport actions and
 * stop change the flag.
 */
function replayPausedAfter(action: string, prevPaused: boolean): boolean {
  if (action === 'stopped' || action === 'started' || action === 'resumed') {
    return false;
  }
  if (action === 'paused') {
    return true;
  }

  return prevPaused;
}

function nextReplayState(
  state: Pick<
    TradingState,
    | 'replayVersion'
    | 'replayPaused'
    | 'replaySpeed'
    | 'replayCursorTimestamp'
    | 'replaySessionDate'
  >,
  action: string,
  opts?: { speed?: number; cursorTimestamp?: number },
): Partial<TradingState> {
  const isStopped = action === 'stopped';

  return {
    replayVersion: state.replayVersion + (action === 'started' || isStopped ? 1 : 0),
    isReplaying: !isStopped,
    replayPaused: replayPausedAfter(action, state.replayPaused),
    replaySpeed: isStopped ? 1 : (opts?.speed ?? state.replaySpeed),
    replayCursorTimestamp: isStopped
      ? null
      : (opts?.cursorTimestamp ?? state.replayCursorTimestamp),
    replaySessionDate: isStopped ? null : state.replaySessionDate,
    ...(isStopped || action === 'started'
      ? {
          replayTickPosition: null,
          replayLoading: false,
          replayError: null,
        }
      : {}),
    liveCandleUpdates: {},
  };
}

// Re-register account IDs on every WS (re)connect so sensitive-channel
// subscriptions (positions/orders/account/ledger) never go out with an empty
// accountIds filter after a reconnect, network blip, or token rotation.
let wasWsConnected = wsClient.state === 'connected';
wsClient.onStateChange((state) => {
  if (state === 'connected' && !wasWsConnected) {
    const accountIds = useTradingStore.getState().accounts.map((a) => a.id);
    if (accountIds.length > 0) {
      wsClient.subscribeAccounts(accountIds);
    }
  }
  wasWsConnected = state === 'connected';
});
