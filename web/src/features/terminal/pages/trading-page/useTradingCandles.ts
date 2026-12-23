import { useEffect, useMemo, useState } from 'react';
import { isMt5ChartSource } from '../../../market-data/source.ts';
import { isTouchDevice } from '../../lib/device.ts';
import { useCandles } from '../../services/queries.ts';
import type { Candle } from '../../services/schemas.ts';
import type { Timeframe } from '../trading/constants.ts';

/** Stable empty candles: a fresh [] per render would re-run data effects. */
const NO_CANDLES: Candle[] = [];

export function useTradingCandles(
  selectedSymbol: string,
  timeframe: Timeframe,
  replayVersion: number,
) {
  // Deep-history target used after the initial fast render completes.
  const deepCandleLimit = useMemo(() => {
    switch (timeframe) {
      case '1m':
        return 3_000;
      case '5m':
        return 5_000;
      case '15m':
        return 12_000;
      case '30m':
        return 8_000;
      case '1h':
        return 8_760;
      case '4h':
        return 2_500;
      case '1d':
        return 1_000;
      case '1w':
        return 520;
      default:
        return 5_000;
    }
  }, [timeframe]);
  // MT5 history is loaded incrementally while dragging. A large second fetch
  // replaces the first paint and causes a visible chart jump. Other sources
  // keep the deep fetch until their history paging is proven equivalent.
  const useIncrementalLiveHistory =
    isMt5ChartSource(selectedSymbol) || timeframe.endsWith('s');
  // First paint: viewport-sized so the initial fetch is as small as possible.
  // Mobile (<768px) needs fewer bars to fill the screen; desktop gets more.
  const isMobileChart = useMemo(() => {
    return isTouchDevice();
  }, []);
  const firstPaintCandleLimit = isMobileChart ? 200 : 400;
  const deepHistoryCandleLimit = isMobileChart
    ? Math.min(deepCandleLimit, 500)
    : deepCandleLimit;
  const [candleLimit, setCandleLimit] = useState(firstPaintCandleLimit);
  useEffect(() => {
    setCandleLimit(firstPaintCandleLimit);
    // Wait long enough for the first-paint response to arrive and render
    // before firing the heavier deep-history request. 400 ms is a reasonable
    // budget for a cached/warm DB response; users on fast connections will
    // see data before the deep load starts, avoiding visible re-draws.
    const timer = window.setTimeout(() => {
      setCandleLimit(
        useIncrementalLiveHistory ? firstPaintCandleLimit : deepHistoryCandleLimit,
      );
    }, 400);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    selectedSymbol,
    timeframe,
    firstPaintCandleLimit,
    deepHistoryCandleLimit,
    useIncrementalLiveHistory,
  ]);
  const {
    data: candles = NO_CANDLES,
    isPlaceholderData: candlesArePlaceholder,
    isPending: candlesPending,
    error: candleError,
    refetch: retryCandles,
  } = useCandles(selectedSymbol, timeframe, candleLimit, replayVersion);

  return {
    candles,
    candlesArePlaceholder,
    candlesPending,
    candleError,
    retryCandles,
    useIncrementalLiveHistory,
    candleLimit,
    firstPaintCandleLimit,
  };
}
