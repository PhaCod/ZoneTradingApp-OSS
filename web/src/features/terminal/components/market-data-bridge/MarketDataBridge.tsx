import { useQueryClient } from '@tanstack/react-query';
import { startTransition, useEffect, useMemo, useRef } from 'react';
import { useSession } from '../../../auth/session.ts';
import {
  marketSocketUrl,
  marketTickKey,
  reportMarketSocketClosedBeforeOpen,
  reportMarketSocketOpen,
} from '../../../market-data/socket.ts';
import { startLiveTradingStream } from '../../services/liveTrading.ts';
import { queryKeys } from '../../services/queries.ts';
import {
  startResilientSocket,
  type ResilientSocket,
} from '../../services/resilientSocket.ts';
import type { Order, Position } from '../../services/schemas.ts';
import { useAuthStore, useTradingStore } from '../../services/store/store.tsx';
import { wsClient } from '../../services/ws.ts';

/**
 * Global WebSocket subscriber. Owns all market-data / account / positions /
 * orders subscriptions for the app.
 *
 * Why: Subscriptions used to live inside Layout / MobileShell, both rendered
 * BELOW the global ErrorBoundary. When any subtree threw (e.g. a lazy chunk
 * failed to load), ErrorBoundary unmounted the route tree → useEffect cleanups
 * ran → unsub() removed the market-data handler → every subsequent tick was
 * silently dropped. Hosting the subscription here, ABOVE the ErrorBoundary,
 * means subtree errors no longer kill the live data stream.
 */

type MarketDataEvent =
  | {
      eventType: 'MarketTick';
      symbol: string;
      bid: number;
      ask: number;
      occurredAt?: number | string;
    }
  | {
      eventType: 'CandleUpdate';
      symbol: string;
      timeframe: string;
      open: number;
      high: number;
      low: number;
      close: number;
      volume: number;
      timestamp: number;
    }
  | { eventType: 'CandleClosed'; symbol: string; timeframe: string }
  | {
      eventType: 'ReplayStateChanged';
      action?: string;
      speed?: number;
      userId?: string;
      cursorTimestamp?: number;
    };

// Position WS event types — enriched server-side with _entity for direct cache updates
type PositionWsEvent = {
  eventType: 'PositionOpened' | 'PositionUpdated' | 'PositionClosed';
  accountId: string;
  positionId: string;
  // PositionUpdated fields (surgical patch — no DB lookup needed)
  unrealizedPnl?: number;
  quantity?: number;
  averagePrice?: number;
  // Attached by ws-handler enrichment (PositionOpened only)
  _entity?: Position;
};

type OrderWsEvent = {
  eventType: 'OrderPlaced' | 'OrderFilled' | 'OrderCanceled' | 'OrderAccepted' | string;
  accountId: string;
  orderId?: string;
  // Attached by ws-handler enrichment
  _entity?: Order;
};

// ── Coalescing invalidation ───────────────────────────────────────
// Module-level debounce map: collapses rapid-fire WS events (e.g. 5 fills
// in 100ms) into a single REST refetch per key, eliminating race conditions.
const _invalidateTimers = new Map<string, ReturnType<typeof setTimeout>>();

function coalesceInvalidation(
  queryClient: ReturnType<typeof useQueryClient>,
  queryKey: readonly unknown[],
  delayMs = 150,
) {
  const key = JSON.stringify(queryKey);
  const existing = _invalidateTimers.get(key);
  if (existing) {
    clearTimeout(existing);
  }
  _invalidateTimers.set(
    key,
    setTimeout(() => {
      _invalidateTimers.delete(key);
      queryClient.invalidateQueries({ queryKey: queryKey as unknown[] });
    }, delayMs),
  );
}

// ── PositionOpened 50ms batch buffer (G) ─────────────────────────────────
// HFT burst fills emit multiple PositionOpened events in rapid succession.
// Instead of calling setQueryData once per event (N renders), we collect all
// entities that arrive within 50ms for the same account and flush them in one
// setQueryData call → one render cycle.
//
// Also handles optimistic placeholder cleanup (D): when the real entity
// arrives, any optimistic position with the same symbolName+side whose ID
// starts with "opt-" is evicted so there's no duplicate flash.
const _positionBatchBuffers = new Map<string, Position[]>();
const _positionBatchTimers = new Map<string, ReturnType<typeof setTimeout>>();

function bufferPositionOpened(
  accountId: string,
  entity: Position,
  queryClient: ReturnType<typeof useQueryClient>,
  posKey: readonly unknown[],
) {
  const existing = _positionBatchBuffers.get(accountId) ?? [];
  existing.push(entity);
  _positionBatchBuffers.set(accountId, existing);

  // Reset the flush timer on each new arrival
  const prev = _positionBatchTimers.get(accountId);
  if (prev) {
    clearTimeout(prev);
  }
  _positionBatchTimers.set(
    accountId,
    setTimeout(() => {
      const entities = _positionBatchBuffers.get(accountId) ?? [];
      _positionBatchBuffers.delete(accountId);
      _positionBatchTimers.delete(accountId);
      if (entities.length === 0) {
        return;
      }

      startTransition(() => {
        queryClient.setQueryData<Position[]>(posKey, (old) => {
          let next = [...(old ?? [])];
          for (const e of entities) {
            // Evict any optimistic placeholder for this symbol+side (D cleanup)
            next = next.filter(
              (p) =>
                !(
                  p.id.startsWith('opt-') &&
                  p.symbolName === e.symbolName &&
                  p.side === e.side
                ),
            );
            // Upsert: replace if already present (safety for duplicate events), else append
            const idx = next.findIndex((p) => p.id === e.id);
            if (idx >= 0) {
              const arr = [...next];
              arr[idx] = e;
              next = arr;
            } else {
              next = [...next, e];
            }
          }

          return next;
        });
      });
    }, 50),
  );
}

type AccountWsEvent = {
  eventType: string;
  accountId?: string;
  equity?: number;
  balance?: number;
  freeMargin?: number;
  marginUsed?: number;
};

function toTimestamp(value: number | string | undefined): number {
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);

    return Number.isNaN(parsed) ? Date.now() : parsed;
  }

  return Date.now();
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

export function MarketDataBridge() {
  const accessToken = useSession()?.accessToken;
  useEffect(startLiveTradingStream, []);
  const updateTick = useTradingStore((s) => s.updateTick);
  const updateWatchlistTicks = useTradingStore((s) => s.updateWatchlistTicks);
  const selectedSymbol = useTradingStore((s) => s.selectedSymbol);
  const watchlistSymbolInterest = useTradingStore((s) => s.watchlistSymbolInterest);
  const chartLayoutSymbols = useTradingStore((s) => s.chartLayoutSymbols);
  const updateLiveTick = useTradingStore((s) => s.updateLiveTick);
  const updateCandleFromWs = useTradingStore((s) => s.updateCandleFromWs);
  const onReplayStateChanged = useTradingStore((s) => s.onReplayStateChanged);
  const updateAccountInStore = useTradingStore((s) => s.updateAccountInStore);
  const loadAccounts = useTradingStore((s) => s.loadAccounts);
  const queryClient = useQueryClient();
  const subscriptions = useMemo(() => {
    const chartSymbols = chartLayoutSymbols.length
      ? [...new Set(chartLayoutSymbols)]
      : [selectedSymbol];

    return {
      chartSymbols,
      watchlistSymbols: watchlistSymbolInterest.filter(
        (symbol) => !chartSymbols.includes(symbol),
      ),
    };
  }, [selectedSymbol, chartLayoutSymbols, watchlistSymbolInterest]);
  const chartSymbolsRef = useRef(new Set(subscriptions.chartSymbols));
  chartSymbolsRef.current = new Set(subscriptions.chartSymbols);
  const subscriptionsRef = useRef(subscriptions);
  subscriptionsRef.current = subscriptions;
  const marketSocketRef = useRef<ResilientSocket | null>(null);
  const pendingWatchlistTicksRef = useRef<
    Record<string, { bid: number; ask: number; timestamp: number }>
  >({});
  const watchlistFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastWatchlistFlushAtRef = useRef(0);

  // Market-data: ticks, candles, replay.
  useEffect(() => {
    const unsub = wsClient.subscribe('market-data', (event) => {
      if (!record(event)) {
        return;
      }
      const wsEvent = event as MarketDataEvent;
      if (wsEvent.eventType === 'MarketTick') {
        if (
          typeof wsEvent.symbol !== 'string' ||
          !finite(wsEvent.bid) ||
          !finite(wsEvent.ask)
        ) {
          return;
        }
        updateTick(
          wsEvent.symbol,
          wsEvent.bid,
          wsEvent.ask,
          toTimestamp(wsEvent.occurredAt),
        );
      } else if ((wsEvent as { eventType: string }).eventType === 'HftLiveTick') {
        const liveTick = wsEvent as unknown as {
          symbol: string;
          bid: number;
          ask: number;
          occurredAt?: number | string;
        };
        if (
          typeof liveTick.symbol !== 'string' ||
          !finite(liveTick.bid) ||
          !finite(liveTick.ask)
        ) {
          return;
        }
        updateLiveTick(
          liveTick.symbol,
          liveTick.bid,
          liveTick.ask,
          toTimestamp(liveTick.occurredAt),
        );
      } else if (wsEvent.eventType === 'CandleUpdate') {
        if (
          typeof wsEvent.symbol !== 'string' ||
          typeof wsEvent.timeframe !== 'string' ||
          !finite(wsEvent.open) ||
          !finite(wsEvent.high) ||
          !finite(wsEvent.low) ||
          !finite(wsEvent.close) ||
          !finite(wsEvent.volume) ||
          !finite(wsEvent.timestamp)
        ) {
          return;
        }
        updateCandleFromWs(wsEvent.symbol, wsEvent.timeframe, {
          open: wsEvent.open,
          high: wsEvent.high,
          low: wsEvent.low,
          close: wsEvent.close,
          volume: wsEvent.volume,
          timestamp: wsEvent.timestamp,
        });
      } else if (wsEvent.eventType === 'CandleClosed') {
        queryClient.invalidateQueries({
          queryKey: queryKeys.market.candles(wsEvent.symbol, wsEvent.timeframe),
        });
      } else if (wsEvent.eventType === 'ReplayStateChanged') {
        const currentUserId = useAuthStore.getState().user?.id;
        if (wsEvent.userId && currentUserId && wsEvent.userId !== currentUserId) {
          return;
        }
        onReplayStateChanged(wsEvent.action || 'started', {
          speed: wsEvent.speed,
          cursorTimestamp: wsEvent.cursorTimestamp,
        });
        queryClient.invalidateQueries({ queryKey: ['candles'] });
      }
    });

    return () => {
      unsub();
    };
  }, [updateTick, updateLiveTick, updateCandleFromWs, onReplayStateChanged, queryClient]);

  // Keep one socket and update its subscription as the visible shortlist/search
  // results change; this avoids reconnecting while typing in the watchlist.
  useEffect(() => {
    const sendSubscription = () => {
      const isTouchDevice =
        window.innerWidth < 768 ||
        (typeof window.matchMedia === 'function' &&
          window.matchMedia('(pointer: coarse)').matches);
      marketSocketRef.current?.send({
        ...subscriptionsRef.current,
        chartPollMs: isTouchDevice ? 250 : 100,
      });
    };
    const stream = startResilientSocket({
      url: () => marketSocketUrl(),
      onOpen: () => {
        reportMarketSocketOpen();
        sendSubscription();
      },
      onClosedBeforeOpen: reportMarketSocketClosedBeforeOpen,
      onState: (state) => wsClient.setMarketState(state),
      onMessage: (message) => {
        // Key by the id this client subscribed with (aliases such as
        // XAUUSD -> XAUUSDc); older Core only sends the resolved symbol.
        const symbol = marketTickKey(message);
        const tick: Record<string, unknown> = { ...message, symbol };
        if (
          typeof tick.symbol !== 'string' ||
          typeof tick.bid !== 'number' ||
          typeof tick.ask !== 'number' ||
          !Number.isFinite(tick.bid) ||
          !Number.isFinite(tick.ask)
        ) {
          return;
        }
        const timestamp = toTimestamp(
          typeof tick.occurredAt === 'number' || typeof tick.occurredAt === 'string'
            ? tick.occurredAt
            : undefined,
        );
        if (chartSymbolsRef.current.has(tick.symbol)) {
          updateTick(tick.symbol, tick.bid, tick.ask, timestamp);
        }
        pendingWatchlistTicksRef.current[tick.symbol] = {
          bid: tick.bid,
          ask: tick.ask,
          timestamp,
        };
        if (watchlistFlushTimerRef.current === null) {
          const delay = Math.max(
            0,
            1_500 - (Date.now() - lastWatchlistFlushAtRef.current),
          );
          watchlistFlushTimerRef.current = setTimeout(() => {
            const updates = pendingWatchlistTicksRef.current;
            pendingWatchlistTicksRef.current = {};
            watchlistFlushTimerRef.current = null;
            lastWatchlistFlushAtRef.current = Date.now();
            updateWatchlistTicks(updates);
          }, delay);
        }
      },
    });
    marketSocketRef.current = stream;

    return () => {
      if (watchlistFlushTimerRef.current !== null) {
        clearTimeout(watchlistFlushTimerRef.current);
        watchlistFlushTimerRef.current = null;
      }
      pendingWatchlistTicksRef.current = {};
      stream.stop();
      marketSocketRef.current = null;
      wsClient.setMarketState(null);
    };
  }, [accessToken, updateTick, updateWatchlistTicks]);

  useEffect(() => {
    marketSocketRef.current?.send(subscriptions);
  }, [subscriptions]);

  // Account/equity events.
  useEffect(() => {
    const unsub = wsClient.subscribe('account', (event) => {
      if (!record(event)) {
        return;
      }
      const wsEvent = event as AccountWsEvent;
      if (wsEvent.eventType === 'EquityUpdated' && wsEvent.accountId) {
        const update: Parameters<typeof updateAccountInStore>[0] = {
          id: wsEvent.accountId,
        };
        if (finite(wsEvent.equity)) {
          update.equity = wsEvent.equity;
        }
        if (finite(wsEvent.balance)) {
          update.balance = wsEvent.balance;
        }
        if (finite(wsEvent.freeMargin)) {
          update.freeMargin = wsEvent.freeMargin;
        }
        if (finite(wsEvent.marginUsed)) {
          update.margin = wsEvent.marginUsed;
        }
        if (Object.keys(update).length > 1) {
          updateAccountInStore(update);
        }
        // Live equity/balance is already in the zustand store — no HTTP refetch needed.
        // Invalidating here caused a 429 flood (one refetch per market tick per second).
      }
      if (
        ['AccountFailed', 'AccountPassed', 'AccountFrozen'].includes(wsEvent.eventType)
      ) {
        void loadAccounts().catch(() => undefined);
      }
    });

    return unsub;
  }, [loadAccounts, updateAccountInStore, queryClient]);

  // ── Positions — direct cache surgery, zero REST roundtrip ───────────────
  //
  // Strategy per event type:
  //   PositionOpened  — ws-handler attaches full position as _entity; we append
  //                     directly to the cache. If _entity is absent (DB lookup
  //                     failed), fall back to 150ms coalesced invalidation.
  //   PositionUpdated — event carries unrealizedPnl/quantity/averagePrice; patch
  //                     the cached entry in place (no _entity / no DB needed).
  //   PositionClosed  — remove by positionId; tombstone only, no DB needed.
  //   unknown types   — coalesced invalidation as safety net.
  //
  // startTransition marks every cache write as non-urgent so React can yield
  // to user input (scroll, tap) mid-render and batch updates.
  useEffect(() => {
    const unsub = wsClient.subscribe('positions', (event) => {
      if (!record(event)) {
        return;
      }
      const ev = event as PositionWsEvent;
      if (!ev.accountId) {
        return;
      }

      const posKey = queryKeys.trading.positions(ev.accountId);

      if (ev.eventType === 'PositionOpened') {
        if (ev._entity) {
          // Route through the 50ms batch buffer so a burst of fills (G)
          // collapses into one setQueryData and one render, and optimistic
          // placeholders are cleaned up atomically (D).
          bufferPositionOpened(ev.accountId, ev._entity, queryClient, posKey);
        } else {
          // _entity absent (DB lookup failed) — fall back to REST
          coalesceInvalidation(queryClient, posKey);
        }

        return;
      }

      if (ev.eventType === 'PositionUpdated') {
        startTransition(() => {
          queryClient.setQueryData<Position[]>(posKey, (old) =>
            (old ?? []).map((p) =>
              p.id === ev.positionId
                ? {
                    ...p,
                    unrealizedPnl: ev.unrealizedPnl ?? p.unrealizedPnl,
                    quantity: ev.quantity ?? p.quantity,
                    entryPrice: ev.averagePrice ?? p.entryPrice,
                  }
                : p,
            ),
          );
        });

        return;
      }

      if (ev.eventType === 'PositionClosed') {
        startTransition(() => {
          queryClient.setQueryData<Position[]>(posKey, (old) =>
            (old ?? []).filter((p) => p.id !== ev.positionId),
          );
        });
        // Closed positions list needs a refresh — coalesced so burst closes → 1 fetch
        coalesceInvalidation(queryClient, ['closedPositions', ev.accountId]);

        return;
      }

      // Unknown event type — coalesced invalidation
      coalesceInvalidation(queryClient, posKey);
    });

    return unsub;
  }, [queryClient]);

  // ── Orders — entity-enriched cache updates with coalesced REST fallback ──
  //
  //   OrderPlaced/OrderFilled/OrderCanceled — ws-handler attaches _entity;
  //                                           update the orders cache directly.
  //   Everything else — coalesced 150ms invalidation.
  //
  // Orders cache key includes an optional status segment; we use the base key
  // ["orders", accountId] to match all status variants at once.
  useEffect(() => {
    const unsub = wsClient.subscribe('orders', (event) => {
      if (!record(event)) {
        return;
      }
      const ev = event as OrderWsEvent;
      if (!ev.accountId) {
        return;
      }

      const ordKey = queryKeys.trading.orders(ev.accountId);

      if (
        ev._entity &&
        (ev.eventType === 'OrderPlaced' ||
          ev.eventType === 'OrderFilled' ||
          ev.eventType === 'OrderCanceled')
      ) {
        const entity = ev._entity;
        startTransition(() => {
          // Upsert: replace if exists, append if new
          queryClient.setQueryData<Order[]>(ordKey, (old) => {
            if (!old) {
              return [entity];
            }
            const idx = old.findIndex((o) => o.id === entity.id);
            if (idx >= 0) {
              const next = [...old];
              next[idx] = entity;

              return next;
            }

            return [entity, ...old];
          });
        });

        return;
      }

      // Fallback for unrecognised events or missing enrichment
      coalesceInvalidation(queryClient, ordKey);
    });

    return unsub;
  }, [queryClient]);

  // Gap-fill on WS reconnect: refetch caches so anything that happened
  // while the socket was down lands instantly.
  useEffect(() => {
    let wasConnected = wsClient.state === 'connected';

    return wsClient.onStateChange((state) => {
      if (state === 'connected' && !wasConnected) {
        if (!useTradingStore.getState().isReplaying) {
          queryClient.invalidateQueries({ queryKey: ['candles'] });
        }
        queryClient.invalidateQueries({ queryKey: ['positions'] });
        queryClient.invalidateQueries({ queryKey: ['orders'] });
        queryClient.invalidateQueries({ queryKey: ['accounts'] });
      }
      wasConnected = state === 'connected';
    });
  }, [queryClient]);

  return null;
}
