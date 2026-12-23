import { normalizeCandles, type CandleRange } from '../../services/candleData.ts';
import type { Candle } from '../../services/schemas.ts';
export { normalizeCandles, type CandleRange } from '../../services/candleData.ts';

export type HistoryStatus = { loading: boolean; error: string | null };
type Point = { time: number };
type View = { from: number; to: number };

/** Preserve bar spacing and the right-hand candle when a hole inside the
 * viewport is filled. Counting only prepended candles misses these inserts. */
export function historyRangeAfterInsert(
  before: readonly Point[],
  after: readonly Point[],
  range: View | null,
): View | null {
  if (!range || !before.length || !after.length) {
    return null;
  }
  const index = Math.max(0, Math.min(before.length - 1, Math.floor(range.to)));
  const time = before[index]!.time;
  let low = 0;
  let high = after.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (after[middle]!.time < time) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  if (after[low]?.time !== time || low === index) {
    return null;
  }
  const shift = low - index;

  return { from: range.from + shift, to: range.to + shift };
}

/** Repairs visible holes as well as loading to the left. All responses belong
 * to the symbol/TF/mode that requested them, even if the native chart survives a TF change. */
export function createCandleHistoryLoader({
  getScope,
  getInterval,
  getData,
  fetchRange,
  onLoaded,
  onStatus,
}: {
  getScope: () => string;
  getInterval: () => number;
  getData: () => readonly Point[];
  fetchRange: (range: CandleRange, limit: number) => Promise<Candle[]>;
  onLoaded: (bars: Candle[]) => void;
  onStatus?: (status: HistoryStatus) => void;
}) {
  let scope = getScope();
  let version = 0;
  let disposed = false;
  let running = false;
  let pending = false;
  let view: View | null = null;
  let failed = false;
  let blockedBefore = 0;
  let covered: (CandleRange & { expires: number })[] = [];
  const current = (requestScope: string, requestVersion: number) =>
    !disposed && getScope() === requestScope && version === requestVersion;
  const reset = () => {
    scope = getScope();
    version++;
    covered = [];
    failed = false;
    blockedBefore = 0;
    onStatus?.({ loading: false, error: null });
  };
  const findGap = (data: readonly Point[], interval: number): CandleRange | undefined => {
    if (!view) {
      return;
    }
    for (
      let i = Math.max(1, Math.floor(view.from) - 20);
      i < Math.min(data.length, Math.ceil(view.to) + 21);
      i++
    ) {
      const toMs = data[i]!.time * 1000;
      let fromMs = data[i - 1]!.time * 1000 + interval;
      if (toMs - fromMs < interval * 0.5) {
        continue;
      }
      const fresh = covered
        .filter((c) => c.expires > Date.now())
        .sort((a, b) => a.fromMs - b.fromMs);
      for (const range of fresh) {
        if (range.fromMs <= fromMs && range.toMs > fromMs) {
          fromMs = range.toMs;
        }
      }
      if (fromMs < toMs) {
        return { fromMs, toMs: Math.min(toMs, fromMs + 2000 * interval) };
      }
    }
  };
  const pump = async () => {
    pending = true;
    if (running || disposed) {
      return;
    }
    running = true;
    while (pending && !disposed) {
      pending = false;
      if (scope !== getScope()) {
        reset();
      }
      if (!view || failed) {
        continue;
      }
      const requestScope = scope;
      const requestVersion = version;
      const interval = getInterval();
      const data = getData();
      if (!data.length) {
        continue;
      }
      const gap = findGap(data, interval);
      const oldest = data[0]!.time * 1000;
      if (!gap && (view.from > 20 || blockedBefore === oldest)) {
        continue;
      }
      onStatus?.({ loading: true, error: null });
      try {
        if (gap) {
          const bars = normalizeCandles(await fetchRange(gap, 2000), gap);
          if (!current(requestScope, requestVersion)) {
            pending = true;
            continue;
          }
          // Returned bars fill only their own timestamps. A partial terminal
          // response must not mark an unreturned prefix or suffix as complete.
          if (!bars.length) {
            covered.push({ ...gap, expires: Date.now() + 30_000 });
          }
          if (bars.length) {
            onLoaded(bars);
          } else {
            pending = true;
          } // A real closed session must not block a later hole.
        } else {
          // Expand the same exclusive boundary automatically across weekends / holidays.
          // Do not depend on a second scroll event, and never stitch in out-of-range fallback bars.
          let found = false;
          for (let attempt = 0; attempt < 12; attempt++) {
            const range = {
              fromMs: Math.max(
                0,
                oldest - Math.min(5 * 366 * 86_400_000, 500 * interval * 2 ** attempt),
              ),
              toMs: oldest,
            };
            const bars = normalizeCandles(await fetchRange(range, 500), range).slice(
              -500,
            );
            if (!current(requestScope, requestVersion)) {
              pending = true;
              break;
            }
            if (bars.length) {
              onLoaded(bars);
              found = true;
              break;
            }
            if (range.fromMs === 0) {
              break;
            }
          }
          if (current(requestScope, requestVersion) && !found) {
            blockedBefore = oldest;
            onStatus?.({
              loading: false,
              error: 'No older candles returned. Retry when MT5 history is available.',
            });
          }
        }
      } catch (error) {
        if (current(requestScope, requestVersion)) {
          failed = true;
          onStatus?.({
            loading: false,
            error:
              error instanceof Error ? error.message : 'Unable to load candle history.',
          });
        } else {
          pending = true;
        }
      } finally {
        if (
          current(requestScope, requestVersion) &&
          !failed &&
          blockedBefore !== oldest
        ) {
          onStatus?.({ loading: false, error: null });
        }
      }
    }
    running = false;
  };

  return {
    check(range: View | null) {
      view = range;
      void pump();
    },
    reset,
    retry() {
      reset();
      void pump();
    },
    dispose() {
      disposed = true;
      version++;
    },
  };
}
