import { useEffect, useRef, useState } from 'react';

import { ApiError } from '../../../../shared/api/http.ts';
import {
  readMt5Indicator,
  subscribeMt5Indicator,
  unsubscribeMt5Indicator,
} from '../../model/api.ts';
import type { Mt5Value } from '../../model/instances.ts';
import { mergePayload, type Mt5Series } from '../../model/series.ts';

export type Mt5Status =
  | { kind: 'loading' }
  | { kind: 'ready' }
  | { kind: 'error'; code: string; message?: string }
  | { kind: 'restart'; confirm: () => void };

/** Core waits up to 10 s per read, so a read is retried at once. */
const RETRY_MS = 1500;
const HOLD_SHORTER_MS = 4000;

/**
 * One indicator run in the MT5 bridge, kept current by long polling. Only the
 * changed tail of each buffer (and objects when they changed) crosses the wire.
 */
export function useMt5Series(request: {
  library: string;
  symbol: string;
  minutes: number | null;
  values: Record<string, Mt5Value>;
  bars: number;
  enabled: boolean;
}): { series: Mt5Series | null; status: Mt5Status } {
  const [series, setSeries] = useState<Mt5Series | null>(null);
  const [status, setStatus] = useState<Mt5Status>({ kind: 'loading' });
  const [restart, setRestart] = useState(0);
  const key = JSON.stringify(request.values);
  // A longer history (scrolling back) only changes the bar count: keep the drawn
  // series until the deeper one arrives instead of blanking the chart.
  const identity = `${request.library}|${request.symbol}|${request.minutes}|${key}`;
  const shownIdentity = useRef<string | null>(null);
  const shownSeries = useRef<Mt5Series | null>(null);
  useEffect(() => {
    if (!request.enabled) {
      return;
    }
    if (request.minutes === null) {
      setStatus({ kind: 'error', code: 'timeframe_unsupported' });

      return;
    }
    const minutes = request.minutes;
    const controller = new AbortController();
    let subscription: string | null = null;
    let current: Mt5Series | null = null;
    let allowRestart = restart > 0;
    // A deeper re-subscription first reports a shorter series while MT5 computes;
    // keep the longer one on screen until the new one catches up (bounded).
    const holdUntil =
      shownIdentity.current === identity && shownSeries.current
        ? Date.now() + HOLD_SHORTER_MS
        : 0;
    const shownLength = shownSeries.current?.times.length ?? 0;
    let flush = 0;
    const show = (next: Mt5Series) => {
      window.clearTimeout(flush);
      shownSeries.current = next;
      setSeries(next);
      setStatus({ kind: 'ready' });
    };
    if (shownIdentity.current !== identity) {
      shownIdentity.current = identity;
      shownSeries.current = null;
      setSeries(null);
      setStatus({ kind: 'loading' });
    } else {
      // Keep a drawn series "ready"; a restart or error prompt shows loading again.
      setStatus((old) => (old.kind === 'ready' ? old : { kind: 'loading' }));
    }
    const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));
    const run = async () => {
      while (!controller.signal.aborted) {
        try {
          if (!subscription) {
            const created = await subscribeMt5Indicator({
              library: request.library,
              symbol: request.symbol,
              minutes,
              inputs: JSON.parse(key) as Record<string, Mt5Value>,
              bars: request.bars,
              restart: allowRestart,
            });
            allowRestart = false;
            subscription = created.id;
            current = null;
          }
          const payload = await readMt5Indicator(
            subscription,
            current?.seq ?? 0,
            controller.signal,
          );
          if (payload.state === 'stopped') {
            subscription = null; // the terminal restarted: subscribe again
            await wait(RETRY_MS);
            continue;
          }
          if (payload.state === 'error' && payload.error === 'restart_required') {
            // A newly uploaded indicator needs one terminal restart to load.
            setStatus({
              kind: 'restart',
              confirm: () => setRestart((value) => value + 1),
            });

            return;
          }
          if (payload.state === 'error') {
            setStatus({ kind: 'error', code: payload.error || 'error' });
            await wait(RETRY_MS * 4);
            continue;
          }
          const next = mergePayload(current, payload);
          if (next === null) {
            current = null; // out of step: read from the start
            continue;
          }
          if (next !== current) {
            current = next;
            const wait = holdUntil - Date.now();
            if (wait > 0 && next.times.length < shownLength) {
              window.clearTimeout(flush);
              flush = window.setTimeout(() => {
                if (!controller.signal.aborted && current) {
                  show(current);
                }
              }, wait);
            } else {
              show(next);
            }
          }
        } catch (error) {
          if (controller.signal.aborted) {
            return;
          }
          if (error instanceof ApiError && error.code === 'restart_required') {
            setStatus({
              kind: 'restart',
              confirm: () => setRestart((value) => value + 1),
            });

            return;
          }
          if (error instanceof ApiError && error.code === 'unknown_subscription') {
            subscription = null; // Core restarted or expired it
          } else if (error instanceof ApiError && (error.code || error.status < 500)) {
            // Coded failures (compile, start, access) are not retried: a retry
            // could restart the terminal again and again.
            setStatus({
              kind: 'error',
              code: error.code ?? 'error',
              message: error.message,
            });

            return;
          }
          await wait(RETRY_MS);
        }
      }
    };
    void run();

    return () => {
      controller.abort();
      window.clearTimeout(flush);
      if (subscription) {
        void unsubscribeMt5Indicator(subscription).catch(() => undefined);
      }
    };
  }, [
    request.enabled,
    request.library,
    request.symbol,
    request.minutes,
    request.bars,
    key,
    identity,
    restart,
  ]);

  return { series, status };
}
