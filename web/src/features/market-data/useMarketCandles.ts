import { useCallback, useEffect, useRef, useState } from 'react';

import type { Candle, Timeframe } from '../../shared/types/market.ts';
import { TIMEFRAME_MS } from '../chart/timeframes.ts';
import { useSession } from '../auth/session.ts';
import { getCandles } from './api.ts';
import { mergeHistory } from './mergeCandles.ts';
import {
  marketSocketUrl,
  marketTickKey,
  reportMarketSocketClosedBeforeOpen,
  reportMarketSocketOpen,
} from './socket.ts';

const cache = new Map<string, readonly Candle[]>();

export function useMarketCandles(
  symbol: string,
  timeframe: Timeframe,
  viewport?: { from: number; to: number } | null,
) {
  const accessToken = useSession()?.accessToken;
  const scope = `${symbol}:${timeframe}`;
  const [data, setData] = useState<{
    scope: string;
    candles: readonly Candle[];
    loading: boolean;
    error: string;
  }>({ scope, candles: cache.get(scope) ?? [], loading: true, error: '' });
  const [history, setHistory] = useState({ loading: false, error: '', exhausted: false });
  const [retryKey, setRetryKey] = useState(0);
  const [quote, setQuote] = useState<{ scope: string; bid: number; ask: number } | null>(
    null,
  );
  const latest = useRef(data);
  const controller = useRef<AbortController | null>(null);
  const historyBusy = useRef(false);
  const blockedBefore = useRef<number | null>(null);
  const gapRefetchAt = useRef(0);
  const initialViewport = useRef(viewport);
  const forceLatest = useRef(false);
  const historicalWindow = useRef(false);
  const previousScope = useRef(scope);
  useEffect(() => {
    initialViewport.current = viewport;
  }, [viewport]);

  useEffect(() => {
    latest.current = data;
  }, [data]);
  useEffect(() => {
    const abort = new AbortController();
    controller.current = abort;
    if (previousScope.current !== scope) {
      previousScope.current = scope;
      forceLatest.current = false;
    }
    historyBusy.current = false;
    blockedBefore.current = null;
    const saved = forceLatest.current ? null : initialViewport.current;
    const range = saved
      ? {
          from: Math.floor(saved.from * 1000 - TIMEFRAME_MS[timeframe] * 30),
          to: Math.ceil(saved.to * 1000 + TIMEFRAME_MS[timeframe] * 30),
        }
      : undefined;
    historicalWindow.current = Boolean(range);
    const load = () =>
      getCandles(symbol, timeframe, abort.signal, range)
        .then((incoming) => {
          if (abort.signal.aborted) {
            return;
          }
          const cached = cache.get(scope) ?? [];
          const overlaps =
            incoming.length > 0 &&
            cached.length > 0 &&
            cached[0]!.time <= incoming.at(-1)!.time &&
            cached.at(-1)!.time >= incoming[0]!.time;
          const candles = overlaps ? mergeHistory(cached, incoming) : incoming;
          cache.set(scope, candles);
          if (cache.size > 12) {
            cache.delete(cache.keys().next().value!);
          }
          setData({
            scope,
            candles,
            loading: false,
            error: candles.length ? '' : 'No market history available.',
          });
          setHistory({ loading: false, error: '', exhausted: false });
        })
        .catch((error) => {
          if (!abort.signal.aborted) {
            setData((current) => ({
              ...current,
              scope,
              candles:
                current.scope === scope ? current.candles : (cache.get(scope) ?? []),
              loading: false,
              error: error instanceof Error ? error.message : 'Market unavailable',
            }));
          }
        });

    void load();
    const refresh = range
      ? undefined
      : setInterval(() => {
          void load();
        }, 30000);

    return () => {
      abort.abort();
      clearInterval(refresh);
    };
  }, [accessToken, scope, symbol, timeframe, retryKey]);

  useEffect(() => {
    const abort = new AbortController();
    let socket: WebSocket | null = null;
    let reconnect: ReturnType<typeof setTimeout>;
    let frame = 0;
    let pending: { bid: number; ask: number; time: number } | null = null;
    const flush = () => {
      frame = 0;
      const tick = pending;
      if (!tick || abort?.signal.aborted) {
        return;
      }
      setQuote((current) =>
        current?.scope === scope && current.bid === tick.bid && current.ask === tick.ask
          ? current
          : { scope, bid: tick.bid, ask: tick.ask },
      );
      const lastKnown = latest.current.candles.at(-1);
      const nextBucket =
        Math.floor(tick.time / (TIMEFRAME_MS[timeframe] / 1000)) *
        (TIMEFRAME_MS[timeframe] / 1000);
      if (
        !historicalWindow.current &&
        lastKnown &&
        nextBucket > lastKnown.time + TIMEFRAME_MS[timeframe] / 1000 &&
        Date.now() - gapRefetchAt.current > 5000
      ) {
        gapRefetchAt.current = Date.now();
        setRetryKey((value) => value + 1);
      }
      setData((current) => {
        if (current.scope !== scope || !current.candles.length) {
          return current;
        }
        const last = current.candles.at(-1)!;
        const bucket =
          Math.floor(tick.time / (TIMEFRAME_MS[timeframe] / 1000)) *
          (TIMEFRAME_MS[timeframe] / 1000);
        if (bucket < last.time || bucket > last.time + TIMEFRAME_MS[timeframe] / 1000) {
          return current;
        }
        if (bucket === last.time && last.close === tick.bid) {
          return current;
        }
        const next: Candle =
          bucket === last.time
            ? {
                ...last,
                high: Math.max(last.high, tick.bid),
                low: Math.min(last.low, tick.bid),
                close: tick.bid,
              }
            : {
                time: bucket,
                open: tick.bid,
                high: tick.bid,
                low: tick.bid,
                close: tick.bid,
                volume: 0,
              };
        const candles =
          bucket === last.time
            ? [...current.candles.slice(0, -1), next]
            : [...current.candles, next];
        cache.set(scope, candles);

        return { ...current, candles };
      });
    };
    const connect = () => {
      if (abort?.signal.aborted) {
        return;
      }
      let opened = false;
      socket = new WebSocket(marketSocketUrl(location));
      socket.onopen = () => {
        opened = true;
        reportMarketSocketOpen();
        socket?.send(
          JSON.stringify({
            action: 'subscribe',
            symbols: [symbol],
            chartSymbols: [symbol],
          }),
        );
      };
      socket.onmessage = (event) => {
        let value: unknown;
        try {
          value = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (!value || typeof value !== 'object') {
          return;
        }
        const message = value as {
          symbol?: string;
          requestedSymbol?: string;
          bid?: number;
          ask?: number;
          time?: number;
          time_msc?: number;
          occurredAt?: number;
          type?: string;
        };
        if (
          marketTickKey(message) !== symbol ||
          !Number.isFinite(message.bid) ||
          !message.bid
        ) {
          return;
        }
        pending = {
          bid: message.bid,
          ask:
            typeof message.ask === 'number' && Number.isFinite(message.ask)
              ? message.ask
              : 0,
          time: message.occurredAt
            ? message.occurredAt / 1000
            : message.time_msc
              ? message.time_msc / 1000
              : (message.time ?? 0),
        };
        if (!frame) {
          frame = requestAnimationFrame(flush);
        }
      };
      socket.onclose = () => {
        if (!opened) {
          reportMarketSocketClosedBeforeOpen();
        }
        if (!abort?.signal.aborted) {
          reconnect = setTimeout(connect, 2500);
        }
      };
    };
    connect();

    return () => {
      abort.abort();
      clearTimeout(reconnect);
      cancelAnimationFrame(frame);
      if (socket) {
        socket.onclose = null;
        socket.close();
      }
    };
  }, [accessToken, scope, symbol, timeframe]);

  const loadOlder = useCallback(async () => {
    const current = latest.current;
    const abort = controller.current;
    const first = current.candles[0];
    if (
      current.scope !== scope ||
      current.loading ||
      !first ||
      !abort ||
      abort.signal.aborted ||
      historyBusy.current ||
      blockedBefore.current === first.time
    ) {
      return;
    }
    historyBusy.current = true;
    setHistory({ loading: true, error: '', exhausted: false });
    try {
      let incoming: Candle[] = [];
      // Search across closed sessions once without generating a request for each scroll frame.
      for (const pages of [1, 4, 16]) {
        incoming = await getCandles(symbol, timeframe, abort.signal, {
          from: first.time * 1000 - TIMEFRAME_MS[timeframe] * 1500 * pages,
          to: first.time * 1000,
        });
        if (incoming.length || abort.signal.aborted) {
          break;
        }
      }
      if (!abort.signal.aborted) {
        if (!incoming.length) {
          blockedBefore.current = first.time;
        }
        setData((previous) => {
          if (previous.scope !== scope) {
            return previous;
          }
          const candles = mergeHistory(previous.candles, incoming);
          cache.set(scope, candles);

          return { ...previous, candles };
        });
        setHistory({ loading: false, error: '', exhausted: !incoming.length });
      }
    } catch (error) {
      if (!abort.signal.aborted) {
        blockedBefore.current = first.time;
        setHistory({
          loading: false,
          error: error instanceof Error ? error.message : 'History unavailable',
          exhausted: false,
        });
      }
    } finally {
      if (controller.current === abort) {
        historyBusy.current = false;
      }
    }
  }, [scope, symbol, timeframe]);

  const loadLatest = useCallback(() => {
    forceLatest.current = true;
    initialViewport.current = null;
    setData((current) => ({ ...current, loading: true, error: '' }));
    setRetryKey((value) => value + 1);
  }, []);

  return {
    quote: quote?.scope === scope ? quote : null,
    loadLatest,
    candles: data.scope === scope ? data.candles : (cache.get(scope) ?? []),
    loading: data.scope !== scope || data.loading,
    error: data.scope === scope ? data.error : '',
    history,
    loadOlder,
    retry: () => {
      setData((current) => ({ ...current, loading: true, error: '' }));
      setRetryKey((value) => value + 1);
    },
    retryHistory: () => {
      blockedBefore.current = null;
      void loadOlder();
    },
  };
}
