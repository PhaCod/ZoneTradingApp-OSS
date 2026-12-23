import { backendTimeframe } from '../../../ict/security.ts';
import type { IntrabarBar, IntrabarData, IntrabarSource } from './common.ts';

/**
 * Lower-timeframe candle cache behind GeoCtx.intrabar (volume profile
 * "Resolution"). Geometry stays pure: it reads whatever is cached and falls
 * back to chart candles while a request runs. Series are keyed by
 * (symbol, seconds, from); later reads that extend `to` fetch only the missing
 * tail. Requests are debounced per series, coalesced across drawings, aborted
 * once no drawing wants them, bounded in bar count and never extend past the
 * replay cursor.
 */

export type IntrabarLoader = (
  symbol: string,
  seconds: number,
  from: number,
  to: number,
  signal: AbortSignal,
) => Promise<readonly IntrabarBar[]>;

export interface VolumeIntrabarOptions {
  load: IntrabarLoader;
  getSymbol: () => string;
  /** Replay cursor in unix seconds, or null when live. */
  getCursor: () => number | null;
  debounceMs?: number;
  maxSeries?: number;
  /** Upper bound of bars one series may hold. */
  maxBars?: number;
  /** Delay before a failed series is retried on the next read. */
  retryMs?: number;
  now?: () => number;
}

export interface VolumeIntrabarProvider extends IntrabarSource {
  dispose: () => void;
}

/** Shared bound for one profile's lower-timeframe history. */
export const MAX_INTRABAR_BARS = 20_000;

interface Series {
  symbol: string;
  seconds: number;
  from: number;
  bars: IntrabarBar[];
  /** Exclusive end of fetched data. */
  loadedTo: number;
  wantTo: number;
  owners: Set<string>;
  timer: ReturnType<typeof setTimeout> | null;
  pending: { to: number; abort: AbortController } | null;
  failedAt: number | null;
}

const EMPTY: readonly IntrabarBar[] = [];

export function createVolumeIntrabarProvider(
  options: VolumeIntrabarOptions,
): VolumeIntrabarProvider {
  const debounceMs = options.debounceMs ?? 150;
  const maxSeries = options.maxSeries ?? 16;
  const maxBars = options.maxBars ?? MAX_INTRABAR_BARS;
  const retryMs = options.retryMs ?? 30_000;
  const now = options.now ?? Date.now;
  const series = new Map<string, Series>();
  const ownerKeys = new Map<string, string>();
  const listeners = new Set<() => void>();
  let disposed = false;

  const notify = () => {
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const cancel = (entry: Series) => {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    entry.pending?.abort.abort();
    entry.pending = null;
  };

  const release = (owner: string, key: string) => {
    const entry = series.get(key);
    if (!entry) {
      return;
    }
    entry.owners.delete(owner);
    if (entry.owners.size === 0) {
      cancel(entry);
    }
  };

  const evict = () => {
    for (const [key, entry] of series) {
      if (series.size <= maxSeries) {
        return;
      }
      cancel(entry);
      series.delete(key);
    }
  };

  const fetchTail = (entry: Series) => {
    entry.timer = null;
    if (disposed || entry.owners.size === 0 || entry.pending) {
      return;
    }
    const from = entry.loadedTo;
    const to = entry.wantTo;
    if (to <= from) {
      return;
    }
    const abort = new AbortController();
    entry.pending = { to, abort };
    options
      .load(entry.symbol, entry.seconds, from, to, abort.signal)
      .then(
        (bars) => {
          if (abort.signal.aborted) {
            return;
          }
          const fresh = bars
            .filter(
              (bar) =>
                bar.time >= from &&
                bar.time < to &&
                Number.isFinite(bar.high) &&
                Number.isFinite(bar.low),
            )
            .map((bar) => ({ ...bar, volume: Math.max(0, bar.volume || 0) }))
            .sort((a, b) => a.time - b.time);
          // Providers may cap one response (Binance: 1000 klines from `from`).
          // A response that stops short of `to` only covers up to its last
          // bar; the next read fetches the rest, and an empty page proves a
          // gap (market closed) through `to`.
          const last = fresh[fresh.length - 1];
          let kept = fresh;
          let coveredTo = to;
          if (last && last.time + entry.seconds < to) {
            // An aggregated last bar may be missing its later source bars.
            const aggregated = backendTimeframe(entry.seconds)[0] !== entry.seconds;
            if (aggregated && fresh.length > 1) {
              kept = fresh.slice(0, -1);
              coveredTo = last.time;
            } else {
              coveredTo = last.time + entry.seconds;
            }
            if (!(coveredTo > from)) {
              coveredTo = to;
            }
          }
          entry.bars = [...entry.bars.filter((bar) => bar.time < from), ...kept];
          entry.loadedTo = coveredTo;
          entry.failedAt = null;
        },
        () => {
          if (!abort.signal.aborted) {
            entry.failedAt = now();
          }
        },
      )
      .finally(() => {
        if (entry.pending?.abort !== abort) {
          return;
        }
        entry.pending = null;
        if (disposed) {
          return;
        }
        // Continue a truncated page while a drawing still wants the range.
        if (
          entry.failedAt == null &&
          entry.owners.size > 0 &&
          entry.loadedTo < entry.wantTo &&
          !entry.timer
        ) {
          entry.timer = setTimeout(() => fetchTail(entry), debounceMs);
        }
        notify();
      });
  };

  const get = (
    seconds: number,
    from: number,
    to: number,
    owner: string,
  ): IntrabarData => {
    const symbol = options.getSymbol();
    const cursor = options.getCursor();
    // Replay: only complete lower-timeframe bars that closed by the cursor.
    const end =
      cursor == null ? to : Math.min(to, Math.floor(cursor / seconds) * seconds);
    if (
      disposed ||
      !symbol ||
      !(seconds > 0) ||
      !Number.isFinite(from) ||
      !Number.isFinite(end)
    ) {
      return { status: 'error', bars: EMPTY, coveredTo: from };
    }
    if (end <= from) {
      return { status: 'ready', bars: EMPTY, coveredTo: Math.max(from, end) };
    }
    if ((end - from) / seconds > maxBars) {
      return { status: 'error', bars: EMPTY, coveredTo: from };
    }
    const key = `${symbol}|${seconds}|${from}`;
    const previous = ownerKeys.get(owner);
    if (previous !== key) {
      if (previous != null) {
        release(owner, previous);
      }
      ownerKeys.set(owner, key);
    }
    let entry = series.get(key);
    if (entry) {
      // Keep recently read series at the LRU tail.
      series.delete(key);
      series.set(key, entry);
    } else {
      entry = {
        symbol,
        seconds,
        from,
        bars: [],
        loadedTo: from,
        wantTo: end,
        owners: new Set(),
        timer: null,
        pending: null,
        failedAt: null,
      };
      series.set(key, entry);
      evict();
    }
    entry.owners.add(owner);
    const bars = entry.bars.filter((bar) => bar.time < end);
    const coveredTo = Math.min(entry.loadedTo, end);
    if (entry.loadedTo >= end) {
      return { status: 'ready', bars, coveredTo };
    }
    entry.wantTo = end;
    if (entry.failedAt != null && now() - entry.failedAt < retryMs) {
      return { status: 'error', bars, coveredTo };
    }
    if (!entry.pending && !entry.timer) {
      const target = entry;
      target.timer = setTimeout(() => fetchTail(target), debounceMs);
    }

    return { status: 'loading', bars, coveredTo };
  };

  return {
    get,
    subscribe(listener) {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    dispose() {
      disposed = true;
      for (const entry of series.values()) {
        cancel(entry);
      }
      series.clear();
      ownerKeys.clear();
      listeners.clear();
    },
  };
}
