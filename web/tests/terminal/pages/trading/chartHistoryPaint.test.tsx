import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useChartHistoryPaint } from '../../../../src/features/terminal/pages/trading/chart-panel/useChartHistoryPaint.ts';
import type { Options } from '../../../../src/features/terminal/pages/trading/chart-panel/useChartHistoryPaint.types.ts';

it('waits for replay timeframe history before restoring a panned time range', () => {
  const savedRange = { from: 100, to: 200 };
  const setVisibleRange = vi.fn(() => {
    throw new Error('Value is null');
  });
  const series = { data: () => [], setData: vi.fn() };
  const rangeRef = { current: savedRange };
  const options = {
    candles: [],
    chartData: [],
    volumeData: [],
    chartEpoch: 1,
    candlesArePlaceholder: false,
    replayPickerActive: false,
    replayCursorTimestamp: 150_000,
    isReplaying: true,
    isDeepHistory: true,
    selectedSymbol: 'XAUUSD',
    timeframe: '1m',
    makeRtCtx: () => ({}),
    handleResetView: vi.fn(),
    candleSeriesRef: { current: series },
    paintedReplayCursorRef: { current: 150_000 },
    replayFollowRef: { current: false },
    lastLoadKeyRef: { current: 'XAUUSD:15m' },
    lastSourceCandlesRef: { current: [] },
    timeframeResetPendingRef: { current: false },
    chartRef: {
      current: {
        timeScale: () => ({
          getVisibleRange: () => savedRange,
          getVisibleLogicalRange: () => null,
          setVisibleRange,
        }),
      },
    },
    volumeSeriesRef: { current: series },
    lastCandleRef: { current: null },
    setLegend: vi.fn(),
    paintedHistoryScopeRef: { current: '' },
    historyScopeRef: { current: 'XAUUSD:1m:true' },
    historyLoaderRef: { current: null },
    replayRangeBeforeTimeframeRef: rangeRef,
    replayPickerRangeRef: { current: null },
    latestLiveCandleRef: { current: undefined },
    extendTimeScaleRef: { current: false },
    analysisPanelId: 'test-pane',
    liveCandleTsRef: { current: 0 },
  } as unknown as Options;
  expect(() => renderHook(() => useChartHistoryPaint(options))).not.toThrow();
  expect(setVisibleRange).not.toHaveBeenCalled();
  expect(rangeRef.current).toBe(savedRange);
});
