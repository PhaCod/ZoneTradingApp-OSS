import type { Time } from 'lightweight-charts';
import { useEffect, useRef } from 'react';
import { api } from '../../../services/api.ts';
import { normalizeCandles } from '../candleHistory.ts';
import type { Options } from './useAnalysisViewport.types.ts';

export function useAnalysisViewport(options: Options) {
  // Preserve each effect's original triggers and the values from its render.
  const renderOptions = useRef(options);
  renderOptions.current = options;
  const {
    analysisViewport,
    analysisScope,
    timeframe,
    chartData,
    chartEpoch,
    candlesArePlaceholder,
    isEditingAnalysis,
    isReplaying,
    selectedSymbol,
  } = options;
  useEffect(() => {
    const {
      analysisViewport,
      analysisScope,
      timeframe,
      candlesArePlaceholder,
      chartData,
      chartRef,
      setAnalysisViewport,
      isEditingAnalysis,
      isReplaying,
      fetchedAnalysisViewport,
      selectedSymbol,
      setHistory,
    } = renderOptions.current;

    if (
      !analysisViewport ||
      analysisViewport.scope !== analysisScope ||
      analysisViewport.timeframe !== timeframe ||
      candlesArePlaceholder ||
      !chartData.length ||
      !chartRef.current
    ) {
      return;
    }
    let cancelled = false;
    let settled = false;
    let frame = 0;
    const controller = new AbortController();
    const apply = () => {
      frame = requestAnimationFrame(() => {
        if (cancelled || !chartRef.current?.timeScale().getVisibleRange()) {
          return;
        }
        try {
          chartRef.current.timeScale().setVisibleRange({
            from: analysisViewport.value.start as Time,
            to: analysisViewport.value.end as Time,
          });
          setAnalysisViewport(undefined);
        } catch {
          /* Wait for destination data. */
        }
      });
    };
    if (
      isEditingAnalysis &&
      !isReplaying &&
      analysisViewport.value.start < Number(chartData[0]!.time) &&
      fetchedAnalysisViewport.current !== analysisViewport
    ) {
      fetchedAnalysisViewport.current = analysisViewport;
      const scope = `${selectedSymbol}:${timeframe}`;
      void api
        .getCandles(
          selectedSymbol,
          timeframe,
          5000,
          {
            fromMs: analysisViewport.value.start * 1000,
            toMs: analysisViewport.value.end * 1000,
          },
          { signal: controller.signal },
        )
        .then((bars) => {
          settled = true;
          if (cancelled) {
            return;
          }
          if (bars.length) {
            setHistory((previous) => ({
              scope,
              replay: false,
              bars: normalizeCandles([
                ...(previous?.scope === scope ? previous.bars : []),
                ...bars,
              ]),
            }));
          } else {
            apply();
          }
        })
        .catch(() => {
          settled = true;
          if (!cancelled) {
            apply();
          }
        });
    } else {
      apply();
    }

    return () => {
      cancelled = true;
      controller.abort();
      cancelAnimationFrame(frame);
      if (!settled && fetchedAnalysisViewport.current === analysisViewport) {
        fetchedAnalysisViewport.current = undefined;
      }
    };
  }, [
    analysisViewport,
    analysisScope,
    timeframe,
    chartData,
    chartEpoch,
    candlesArePlaceholder,
    isEditingAnalysis,
    isReplaying,
    selectedSymbol,
  ]);
}
