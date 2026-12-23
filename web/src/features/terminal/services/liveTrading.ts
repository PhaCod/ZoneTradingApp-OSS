import { startTransition } from 'react';
import { create } from 'zustand';
import { ApiError } from '../../../shared/api/http.ts';
import { sessionStore } from '../../auth/session.ts';
import { setTradingAccess } from '../../trading-access/store.ts';
import { createUuid } from '../lib/createUuid.ts';
import type { PartialTakeProfit } from './replayBroker.ts';
import type { Order, Position } from './schemas.ts';
import { useTradingStore } from './store/store.tsx';
import { tradingHeaders, tradingRequest } from './tradingSession.ts';
import { isTradableSymbol, needsTradeSymbolMapping } from '../../market-data/source.ts';
import { loadTradeSymbolMapping } from './tradeSymbolMapping.ts';
export type LivePosition = Position & {
  /** Accrued swap in account currency (negative = cost). */
  swap?: number;
  /** Entry commission in account currency (negative = cost). */
  commission?: number;
  comment?: string | null;
  group?: string | null;
  breakEvenTrigger?: number | null;
  breakEvenTriggerStatus?: string;
  breakEvenTriggerError?: string | null;
  partialTakeProfits?: (PartialTakeProfit & { status?: string; error?: string })[];
};
export type LiveOrder = Order & {
  breakEvenTrigger?: number | null;
  breakEvenTriggerStatus?: string;
  breakEvenTriggerError?: string | null;
  partialTakeProfits?: PartialTakeProfit[];
};

export type Mt5Account = {
  instanceId?: string;
  login: number;
  server: string;
  company: string;
  brokerLogoUrl: string | null;
  tradeMode: number;
  currency: string;
  balance: number;
  equity: number;
  margin: number;
  freeMargin: number;
  tradingAllowed?: boolean;
  tradingDisabledReason?: string | null;
};
export type LiveSnapshot = {
  instanceId?: string;
  mode?: 'paper' | 'live';
  liveAllowed?: boolean;
  eventType: 'TradingSnapshot';
  asOf?: number;
  account: Mt5Account;
  positions: LivePosition[];
  orders: LiveOrder[];
};
type LiveState = {
  mode: 'paper' | 'live';
  liveAllowed: boolean;
  account: Mt5Account | null;
  identity: Mt5Account | null;
  positions: LivePosition[];
  chartPositions: LivePosition[];
  orders: LiveOrder[];
  connected: boolean;
  lastSeen: number;
  sampledAt: number;
  error: string | null;
  historyVersion: number;
};
export const useLiveTradingStore = create<LiveState>(() => ({
  mode: 'paper',
  liveAllowed: false,
  account: null,
  identity: null,
  positions: [],
  chartPositions: [],
  orders: [],
  connected: false,
  lastSeen: 0,
  sampledAt: 0,
  error: null,
  historyVersion: 0,
}));
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export function applyLiveSnapshot(snapshot: LiveSnapshot) {
  if (
    snapshot?.eventType !== 'TradingSnapshot' ||
    !snapshot.account?.login ||
    !Array.isArray(snapshot.positions) ||
    !Array.isArray(snapshot.orders)
  ) {
    return;
  }
  const accountValues = [
    snapshot.account.balance,
    snapshot.account.equity,
    snapshot.account.margin,
    snapshot.account.freeMargin,
  ];
  if (
    !accountValues.every((value) => typeof value === 'number' && Number.isFinite(value))
  ) {
    return;
  }
  if (snapshot.asOf != null && snapshot.asOf < useLiveTradingStore.getState().sampledAt) {
    return;
  }
  setTradingAccess({
    mode: snapshot.mode ?? 'paper',
    liveAllowed: snapshot.liveAllowed === true,
  });
  if (snapshot.instanceId && !/^[a-z0-9]{1,16}$/.test(snapshot.instanceId)) {
    return;
  }
  const account = {
    ...snapshot.account,
    instanceId: snapshot.mode === 'live' ? snapshot.instanceId : undefined,
  };
  const accountId = String(account.login);
  const positions = snapshot.positions.map((p) => ({
    ...p,
    accountId,
    margin: p.margin ?? 0,
  }));
  const orders = snapshot.orders.map((o) => ({
    ...o,
    accountId,
    filledQuantity: o.filledQuantity ?? 0,
    avgFillPrice: o.avgFillPrice ?? null,
    comment: o.comment ?? null,
    updatedAt: o.updatedAt ?? o.createdAt,
  }));
  const chartPositions = positions.map((p) => ({
    ...p,
    currentPrice: undefined,
    unrealizedPnl: 0,
  }));
  useLiveTradingStore.setState((old) => {
    const changedAccount =
      old.account?.login !== account.login ||
      old.account?.server !== account.server ||
      old.account?.instanceId !== account.instanceId;
    const changedStructure =
      changedAccount ||
      !equal(old.chartPositions, chartPositions) ||
      !equal(old.orders, orders);

    return {
      mode: snapshot.mode ?? 'paper',
      liveAllowed: snapshot.liveAllowed ?? false,
      connected: true,
      account: equal(old.account, account) ? old.account : account,
      identity:
        changedAccount ||
        old.identity?.currency !== account.currency ||
        old.identity?.tradeMode !== account.tradeMode
          ? account
          : old.identity,
      positions: equal(old.positions, positions) ? old.positions : positions,
      chartPositions: equal(old.chartPositions, chartPositions)
        ? old.chartPositions
        : chartPositions,
      orders: equal(old.orders, orders) ? old.orders : orders,
      lastSeen: Date.now(),
      sampledAt: snapshot.asOf ?? old.sampledAt,
      error: null,
      historyVersion: old.historyVersion + (changedStructure ? 1 : 0),
    };
  });
}
let refreshPromise: Promise<void> | null = null;
let generation = 0;
export function refreshLiveTrading() {
  if (refreshPromise) {
    return refreshPromise;
  }
  const identity = sessionStore.getSnapshot()?.user.id;
  const requestGeneration = generation;
  const flight = tradingRequest<LiveSnapshot>('/state', {
    signal: AbortSignal.timeout(8000),
  })
    .then((snapshot) => {
      if (
        requestGeneration === generation &&
        identity === sessionStore.getSnapshot()?.user.id
      ) {
        startTransition(() => applyLiveSnapshot(snapshot));
      }
    })
    .finally(() => {
      if (refreshPromise === flight) {
        refreshPromise = null;
      }
    });
  refreshPromise = flight;

  return flight;
}

export function startLiveTradingStream() {
  let stopped = false;
  let authPaused = false;
  let lastUserId = sessionStore.getSnapshot()?.user.id ?? null;
  const read = () => {
    if (stopped || authPaused) {
      return;
    }
    void refreshLiveTrading().catch((error) => {
      if (!stopped) {
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          authPaused = true;
        }
        useLiveTradingStore.setState({
          connected: false,
          error: error instanceof Error ? error.message : 'Trading account unavailable.',
        });
      }
    });
  };
  const reset = () => {
    generation++;
    refreshPromise = null;
    authPaused = false;
    useLiveTradingStore.setState({
      account: null,
      identity: null,
      positions: [],
      chartPositions: [],
      orders: [],
      mode: 'paper',
      liveAllowed: false,
      connected: false,
      lastSeen: 0,
      sampledAt: 0,
      error: null,
    });
    read();
  };
  const onSessionChange = () => {
    const nextUserId = sessionStore.getSnapshot()?.user.id ?? null;
    if (nextUserId === lastUserId) {
      if (authPaused && nextUserId !== null) {
        authPaused = false;
        read();
      }

      return;
    }
    lastUserId = nextUserId;
    reset();
  };
  const unsubscribe = sessionStore.subscribe(onSessionChange);
  window.addEventListener('zonetrading:trading-mode', reset);
  read();
  const timer = setInterval(() => {
    if (!document.hidden) {
      read();
    }
  }, 1000);
  window.addEventListener('focus', read);

  return () => {
    stopped = true;
    generation++;
    refreshPromise = null;
    unsubscribe();
    clearInterval(timer);
    window.removeEventListener('focus', read);
    window.removeEventListener('zonetrading:trading-mode', reset);
  };
}

export async function changeTradingMode(mode: 'paper' | 'live') {
  if (sending) {
    throw new Error('Wait for the current order request.');
  }
  generation++;
  refreshPromise = null;
  await tradingRequest('/session', { method: 'PUT', body: JSON.stringify({ mode }) });
  // Discard any poll request that started while PUT /session was in flight.
  generation++;
  refreshPromise = null;
  useLiveTradingStore.setState({
    account: null,
    identity: null,
    positions: [],
    chartPositions: [],
    orders: [],
    lastSeen: 0,
    sampledAt: 0,
  });
  await refreshLiveTrading();
}
export type LiveAction = {
  action:
    | 'place'
    | 'close'
    | 'modify-position'
    | 'modify-order'
    | 'cancel'
    | 'set-targets'
    | 'set-be-trigger';
  symbol?: string;
  side?: 'BUY' | 'SELL';
  kind?: 'MARKET' | 'LIMIT' | 'STOP';
  ticket?: number;
  quantity?: number;
  price?: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  breakEvenTrigger?: number | null;
  targets?: PartialTakeProfit[];
  /** Optional grid/cluster tag (1-8 alphanumerics), stored in the MT5 comment. */
  group?: string;
};
let sending = false;
export async function sendLiveTrade(
  action: LiveAction,
  expected?: Pick<Mt5Account, 'login' | 'server' | 'instanceId'>,
  reviewedTradeSymbol?: string,
) {
  if (useTradingStore.getState().isReplaying) {
    throw new Error('Exit replay before submitting an order.');
  }
  for (const value of [
    action.quantity,
    action.price,
    action.stopLoss,
    action.takeProfit,
    action.breakEvenTrigger,
  ]) {
    if (value != null && !Number.isFinite(value)) {
      throw new Error('Order values must be finite numbers.');
    }
  }
  const state = useLiveTradingStore.getState();
  const account = state.account;
  if (!account || Date.now() - state.lastSeen > 10000) {
    throw new Error('Refresh the trading account before trading.');
  }
  if (
    expected &&
    (expected.login !== account.login ||
      expected.server !== account.server ||
      expected.instanceId !== account.instanceId)
  ) {
    throw new Error('Trading account changed. Review the order again.');
  }
  if (!account.tradingAllowed) {
    throw new Error('This trading account is currently unavailable.');
  }
  if (sending) {
    throw new Error('Another trade request is still pending.');
  }
  sending = true;
  let executionStarted = false;
  let tradeSymbol: string | undefined;
  try {
    if (action.action === 'place' && action.symbol && account.instanceId) {
      if (!isTradableSymbol(action.symbol, account.instanceId)) {
        throw new Error('Trading is not available for this data source.');
      }
      if (needsTradeSymbolMapping(action.symbol, account.instanceId)) {
        const owner = sessionStore.getSnapshot()?.user.id;
        const mapping = await loadTradeSymbolMapping(
          { ...account, instanceId: account.instanceId },
          action.symbol,
        );
        if (reviewedTradeSymbol && mapping.tradeSymbol !== reviewedTradeSymbol) {
          throw new Error('Symbol mapping changed. Review the order again.');
        }
        tradeSymbol = mapping.tradeSymbol;
        const current = useLiveTradingStore.getState();
        if (
          sessionStore.getSnapshot()?.user.id !== owner ||
          current.mode !== state.mode ||
          current.account?.instanceId !== account.instanceId ||
          current.account?.login !== account.login ||
          current.account?.server !== account.server ||
          !current.account?.tradingAllowed ||
          Date.now() - current.lastSeen > 10000 ||
          useTradingStore.getState().isReplaying
        ) {
          throw new Error('Trading account changed. Review the order again.');
        }
      }
    }
    // Mutations are never retried automatically: a network timeout may follow
    // a successful fill. The backend also deduplicates this request ID.
    const path = account.instanceId
      ? `/api/trading/instances/${encodeURIComponent(account.instanceId)}/trade`
      : '/api/trading/trade';
    executionStarted = true;
    const response = await fetch(path, {
      method: 'POST',
      signal: AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'application/json', ...tradingHeaders() },
      body: JSON.stringify({
        ...action,
        ...(tradeSymbol ? { tradeSymbol } : {}),
        login: account.login,
        server: account.server,
        requestId: createUuid(),
      }),
    });
    const raw = await response.text();
    let result: {
      detail?: unknown;
      order?: string;
      deal?: string;
      volume?: number;
      price?: number;
      retcode?: number;
      comment?: string;
    };
    try {
      result = JSON.parse(raw);
    } catch {
      throw new Error(
        'Execution response is invalid. Check positions and history before retrying.',
      );
    }
    if (!response.ok) {
      throw new Error(
        typeof result.detail === 'string' ? result.detail : raw || 'MT5 trade failed.',
      );
    }
    if (!result || typeof result !== 'object' || !Number.isFinite(result.retcode)) {
      throw new Error(
        'Execution could not be confirmed. Check positions and history before retrying.',
      );
    }
    await refreshLiveTrading().catch(() => {});

    return result as {
      order: string;
      deal: string;
      volume: number;
      price: number;
      retcode: number;
      comment: string;
    };
  } catch (error) {
    if (error instanceof TypeError || error instanceof DOMException) {
      throw new Error(
        executionStarted
          ? 'Connection lost during execution. Check positions and history before retrying.'
          : 'Could not verify the trading symbol. No order was sent.',
        { cause: error },
      );
    }
    throw error;
  } finally {
    sending = false;
  }
}
