import { api } from '../../../services/api.ts';
import { createCandleHistoryLoader, normalizeCandles } from '../candleHistory.ts';
import { TF_INTERVAL_MS } from '../constants.ts';
import type { Options as LifecycleOptions } from './useChartLifecycle.types.ts';
import type { Candle } from '../../../services/schemas.ts';
const EMPTY_HISTORY: Candle[] = [];
interface SetupOptions {
  historyScopeRef: LifecycleOptions['historyScopeRef'];
  timeframeRef: LifecycleOptions['timeframeRef'];
  paintedHistoryScopeRef: LifecycleOptions['paintedHistoryScopeRef'];
  candleSeriesRef: LifecycleOptions['candleSeriesRef'];
  selectedSymbolRef: LifecycleOptions['selectedSymbolRef'];
  setHistory: LifecycleOptions['setHistory'];
  historyReplayRef: LifecycleOptions['historyReplayRef'];
  onHistoryLoadedRef: LifecycleOptions['onHistoryLoadedRef'];
  setHistoryStatus: LifecycleOptions['setHistoryStatus'];
}

export function createChartHistory({
  historyScopeRef,
  timeframeRef,
  paintedHistoryScopeRef,
  candleSeriesRef,
  selectedSymbolRef,
  setHistory,
  historyReplayRef,
  onHistoryLoadedRef,
  setHistoryStatus,
}: SetupOptions) {
  const historyLoader = createCandleHistoryLoader({
    getScope: () => historyScopeRef.current,
    getInterval: () => TF_INTERVAL_MS[timeframeRef.current] ?? 60_000,
    getData: () =>
      paintedHistoryScopeRef.current === historyScopeRef.current
        ? ((candleSeriesRef.current?.data() ?? []) as readonly {
            time: number;
          }[])
        : EMPTY_HISTORY,
    fetchRange: (range, limit) =>
      api.getCandles(selectedSymbolRef.current, timeframeRef.current, limit, range),
    onLoaded: (bars) => {
      const scope = `${selectedSymbolRef.current}:${timeframeRef.current}`;
      setHistory((prev) => ({
        scope,
        replay: historyReplayRef.current,
        bars: normalizeCandles([...(prev?.scope === scope ? prev.bars : []), ...bars]),
      }));
      onHistoryLoadedRef.current?.(bars);
    },
    onStatus: setHistoryStatus,
  });

  return { historyLoader };
}
