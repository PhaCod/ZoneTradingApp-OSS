import { useEffect, useMemo, useRef, type RefObject } from 'react';
import type { CandlestickData, IChartApi, ISeriesApi, Time } from 'lightweight-charts';
import type { ChartType } from '../chartTypes.ts';
import { sameInstrument, useLiveHistory } from './history.ts';
import { TradeHistoryPrimitive, type HistoryTrade } from './primitive.ts';
import { useTradeHistoryMarkers } from './store.ts';

const seconds = (iso: string | null | undefined) => {
  const value = iso ? Date.parse(iso) / 1000 : NaN;

  return Number.isFinite(value) ? value : null;
};

/**
 * Live-account trade history on the chart (entry/exit arrows and a dotted line),
 * when the window's session toggle in Trade History is on. Never in replay.
 */
export function TradeHistoryMarkers(p: {
  chartRef: RefObject<IChartApi | null>;
  seriesRef: RefObject<ISeriesApi<'Candlestick'> | null>;
  lineSeriesRef: RefObject<ISeriesApi<'Line'> | null>;
  chartType: ChartType;
  chartEpoch: number;
  symbol: string;
  data: readonly CandlestickData<Time>[];
  replay: boolean;
}) {
  const enabled = useTradeHistoryMarkers() && !p.replay;
  const history = useLiveHistory(enabled);
  const primitive = useRef<TradeHistoryPrimitive | null>(null);
  const trades = useMemo<HistoryTrade[]>(
    () =>
      enabled
        ? (history.data ?? []).flatMap((deal) => {
            const entryTime = seconds(deal.openedAt);
            const exitTime = seconds(deal.closedAt ?? deal.openedAt);
            if (
              !sameInstrument(p.symbol, deal.symbolName) ||
              entryTime === null ||
              exitTime === null ||
              !Number.isFinite(deal.entryPrice) ||
              !Number.isFinite(deal.exitPrice)
            ) {
              return [];
            }

            return [
              {
                id: deal.id,
                long: deal.side === 'LONG' || deal.side === 'BUY',
                entryTime,
                exitTime,
                entryPrice: deal.entryPrice,
                exitPrice: deal.exitPrice,
              },
            ];
          })
        : [],
    [enabled, history.data, p.symbol],
  );
  const times = useMemo(() => p.data.map((bar) => Number(bar.time)), [p.data]);

  useEffect(() => {
    const series = p.chartType === 'line' ? p.lineSeriesRef.current : p.seriesRef.current;
    if (!enabled || !series) {
      return;
    }
    const layer = new TradeHistoryPrimitive();
    series.attachPrimitive(layer);
    primitive.current = layer;

    return () => {
      primitive.current = null;
      try {
        series.detachPrimitive(layer);
      } catch {
        /* chart was disposed */
      }
    };
  }, [enabled, p.chartEpoch, p.chartType, p.lineSeriesRef, p.seriesRef]);

  useEffect(() => {
    primitive.current?.set(trades, times);
  }, [trades, times, enabled, p.chartEpoch, p.chartType]);

  return null;
}
