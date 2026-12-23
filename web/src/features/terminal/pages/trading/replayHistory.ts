import type { Candle } from '../../services/schemas.ts';
import { normalizeCandles } from '../../services/candleData.ts';

type HistoryRange = { fromMs: number; toMs: number };

/** Keep deep replay selections buffered without downloading years of LTF bars. */
export function createReplayHistoryLoader({
  intervalMs,
  oldestLoadedMs,
  fetchRange,
  onLoaded,
  onError,
  onLoading,
}: {
  intervalMs: number;
  oldestLoadedMs: number;
  fetchRange: (range: HistoryRange, signal: AbortSignal) => Promise<Candle[]>;
  onLoaded: (candles: Candle[]) => void;
  onError: (error: unknown) => void;
  /** Reports whether replay pages are being downloaded. */
  onLoading?: (loading: boolean) => void;
}) {
  let covered: HistoryRange[] = [];
  const controller = new AbortController();
  let target: HistoryRange | null = null;
  let running = false;
  let cancelled = false;
  let failed = false;
  const nextMissing = (): HistoryRange | null => {
    if (!target) {
      return null;
    }
    let fromMs = target.fromMs;
    for (const range of covered) {
      if (range.toMs <= fromMs) {
        continue;
      }
      if (range.fromMs > fromMs) {
        break;
      }
      fromMs = range.toMs;
    }
    if (fromMs >= target.toMs) {
      return null;
    }
    const next = covered.find((range) => range.fromMs > fromMs);

    return {
      fromMs,
      toMs: Math.min(target.toMs, next?.fromMs ?? Infinity, fromMs + 2_000 * intervalMs),
    };
  };
  const load = async () => {
    running = true;
    failed = false;
    onLoading?.(true);
    try {
      let range: HistoryRange | null;
      while (!cancelled && (range = nextMissing())) {
        const page = range;
        const bars = await fetchRange(page, controller.signal);
        if (cancelled) {
          return;
        }
        const loaded = normalizeCandles(bars, page);
        if (loaded.length) {
          onLoaded(loaded);
        }
        const merged: HistoryRange[] = [];
        for (const item of [...covered, range].sort((a, b) => a.fromMs - b.fromMs)) {
          const previous = merged[merged.length - 1];
          if (previous && item.fromMs <= previous.toMs) {
            previous.toMs = Math.max(previous.toMs, item.toMs);
          } else {
            merged.push({ ...item });
          }
        }
        covered = merged;
      }
    } catch (error) {
      failed = true;
      if (!cancelled) {
        onError(error);
      }
    } finally {
      running = false;
      if (!cancelled) {
        onLoading?.(false);
      }
    }
  };

  return {
    ensure(cursorMs: number) {
      if (cancelled || !Number.isFinite(cursorMs) || cursorMs < 0) {
        return;
      }
      cursorMs = Math.floor(cursorMs);
      if (cursorMs >= oldestLoadedMs) {
        target = null;

        return;
      }
      if (
        !failed &&
        covered.some(
          (range) =>
            range.fromMs <= Math.max(0, cursorMs - 100 * intervalMs) &&
            range.toMs >= Math.min(oldestLoadedMs, cursorMs + 1_000 * intervalMs),
        )
      ) {
        return;
      }
      target = {
        fromMs: Math.max(0, cursorMs - 500 * intervalMs),
        toMs:
          oldestLoadedMs - cursorMs > 20_000 * intervalMs
            ? cursorMs + 4_000 * intervalMs
            : oldestLoadedMs,
      };
      if (!running) {
        void load();
      }
    },
    cancel() {
      cancelled = true;
      controller.abort();
    },
  };
}
