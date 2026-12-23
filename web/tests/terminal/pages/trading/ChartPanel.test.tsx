import type * as MockModule0 from 'lightweight-charts';
import { StrictMode, type ComponentProps } from 'react';
import { act, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  CandlestickData,
  Coordinate,
  DataChangedHandler,
  LineData,
  Logical,
  MouseEventParams,
  Time,
  PriceLineOptions,
} from 'lightweight-charts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../../../src/features/terminal/services/api.ts';
import { ChartPanel } from '../../../../src/features/terminal/pages/trading/chart-panel/ChartPanel.tsx';
import { initializeTerminalStorage } from '../../../../src/features/terminal/integration/storage.ts';
import { saveSymbolPriceOffset } from '../../../../src/features/terminal/services/symbolPriceOffsets.ts';

type Bar = CandlestickData<Time> | LineData<Time>;
type MockPriceLine = {
  options: Partial<PriceLineOptions>;
  applyOptions: (options: Partial<PriceLineOptions>) => void;
};
const native = vi.hoisted(() => ({
  countdown: '',
  charts: [] as Array<{
    line: ReturnType<typeof series>;
    candles: ReturnType<typeof series>;
    remove: ReturnType<typeof vi.fn>;
    applyOptions: ReturnType<typeof vi.fn>;
    resize: ReturnType<typeof vi.fn>;
    priceScaleApi: { applyOptions: ReturnType<typeof vi.fn> };
    timeScaleApi: {
      applyOptions: ReturnType<typeof vi.fn>;
      resetTimeScale: ReturnType<typeof vi.fn>;
      setVisibleRange: ReturnType<typeof vi.fn>;
      setVisibleLogicalRange: ReturnType<typeof vi.fn>;
      scrollToRealTime: ReturnType<typeof vi.fn>;
      subscribeVisibleLogicalRangeChange: ReturnType<typeof vi.fn>;
      subscribeVisibleTimeRangeChange?: ReturnType<typeof vi.fn>;
      unsubscribeVisibleTimeRangeChange?: ReturnType<typeof vi.fn>;
    };
    emitCrosshair: (param: MouseEventParams<Time>) => void;
    options: Record<string, unknown>;
  }>,
  prefs: {
    timeZone: 'UTC',
    colorChartLine: '#ab12ef',
    chartLineWidth: '2',
    showWicks: true,
    showCandleBorders: true,
    showBidLine: false,
    showAskLine: false,
    showCountdown: false,
    showCrosshairVertical: true,
    currentPriceLabelFontSize: '11',
    currentPriceCountdownFontSize: '',
    currentPriceCountdownPaddingTop: '1.5',
    colorCurrentPriceCountdown: '',
    colorCrosshairTimeLabelBg: '#112233',
    colorCrosshairTimeLabelText: '#abcdef',
    crosshairTimeLabelFontSize: '16',
    crosshairTimeLabelMarginBottom: '12',
    extendTimeScale: false,
  },
}));

function series() {
  let data: Bar[] = [];
  const listeners = new Set<DataChangedHandler>();
  const prices = new Set<MockPriceLine>();

  return {
    prices,
    createPriceLine: vi.fn((options: Partial<PriceLineOptions>) => {
      const line = {
        options,
        applyOptions: (next: Partial<PriceLineOptions>) => {
          line.options = next;
        },
      };
      prices.add(line);

      return line;
    }),
    removePriceLine: vi.fn((line: MockPriceLine) => prices.delete(line)),
    data: () => data,
    setData: vi.fn((bars: Bar[]) => {
      data = bars;
      for (const handler of listeners) {
        handler('full');
      }
    }),
    update: vi.fn((bar: Bar) => {
      if (data.length && Number(bar.time) < Number(data.at(-1)!.time)) {
        throw new Error('Cannot update an older candle');
      }
      data = [...data.filter((item) => item.time !== bar.time), bar];
      for (const handler of listeners) {
        handler('update');
      }
    }),
    dataByIndex: () => data[data.length - 1] ?? null,
    subscribeDataChanged: (handler: DataChangedHandler) => listeners.add(handler),
    unsubscribeDataChanged: (handler: DataChangedHandler) => listeners.delete(handler),
    applyOptions: vi.fn(),
    setMarkers: vi.fn(),
    priceToCoordinate: () => 50,
  };
}

vi.mock('lightweight-charts', async (original) => ({
  ...(await original<typeof MockModule0>()),
  createChart: (_element: HTMLElement, options: Record<string, unknown>) => {
    const line = series();
    const candles = series();
    const volume = series();
    const priceScale = { applyOptions: vi.fn() };
    const timeScale = {
      getVisibleLogicalRange: () => ({ from: 50, to: 150 }),
      getVisibleRange: () => null,
      width: () => 600,
      options: () => ({ barSpacing: 6 }),
      coordinateToLogical: vi.fn(() => 2),
      applyOptions: vi.fn(),
      resetTimeScale: vi.fn(),
      setVisibleRange: vi.fn(),
      setVisibleLogicalRange: vi.fn(),
      scrollToRealTime: vi.fn(),
      subscribeVisibleTimeRangeChange: vi.fn(),
      unsubscribeVisibleTimeRangeChange: vi.fn(),
      subscribeVisibleLogicalRangeChange: vi.fn(),
      unsubscribeVisibleLogicalRangeChange: vi.fn(),
    };
    const crosshairHandlers = new Set<(param: MouseEventParams<Time>) => void>();
    let candleSeriesCount = 0;
    const chart = {
      line,
      candles,
      options,
      remove: vi.fn(),
      addLineSeries: () => line,
      // The first candlestick series is the OHLC series; later ones (Heikin
      // Ashi) are separate series, as in lightweight-charts.
      addCandlestickSeries: () => {
        candleSeriesCount += 1;

        return candleSeriesCount === 1 ? candles : series();
      },
      addHistogramSeries: () => volume,
      addAreaSeries: () => series(),
      addBarSeries: () => series(),
      priceScaleApi: priceScale,
      priceScale: () => priceScale,
      timeScale: () => timeScale,
      timeScaleApi: timeScale,
      emitCrosshair: (param: MouseEventParams<Time>) =>
        crosshairHandlers.forEach((handler) => handler(param)),
      subscribeCrosshairMove: vi.fn(
        (handler: (param: MouseEventParams<Time>) => void) => {
          crosshairHandlers.add(handler);
        },
      ),
      unsubscribeCrosshairMove: vi.fn(
        (handler: (param: MouseEventParams<Time>) => void) => {
          crosshairHandlers.delete(handler);
        },
      ),
      applyOptions: vi.fn(),
      resize: vi.fn(),
    };
    native.charts.push(chart);

    return chart;
  },
}));
vi.mock(
  '../../../../src/features/terminal/lib/chart-plugins/drawing-tools/manager.ts',
  () => ({
    DrawingToolsManager: class {
      setDrawings() {}
      setTool() {}
      setMagnetMode() {}
      setStyleDefaults() {}
      setStayInDrawingMode() {}
      setVolumeSeries() {}
      setIntrabarSource() {}
      setAccountEquity() {}
      setAccentColor() {}
      setCursor() {}
      updateTimeframe() {}
      destroy() {}
    },
  }),
);
vi.mock('../../../../src/features/terminal/hooks/useChartPreferences.ts', () => ({
  useChartPreferences: () => native.prefs,
  updateChartPreferences: vi.fn(),
}));
vi.mock('../../../../src/features/terminal/pages/trading/useIndicators.ts', () => ({
  useIndicators: () => {},
}));
vi.mock('../../../../src/features/terminal/pages/trading/useSlTpDrag.ts', () => ({
  useSlTpDrag: () => {},
}));
vi.mock('../../../../src/features/terminal/pages/trading/useChallengeLevels.ts', () => ({
  useChallengeLevels: () => {},
}));
vi.mock('../../../../src/features/terminal/pages/trading/useNewsOverlay.ts', () => ({
  useNewsOverlay: () => ({ newsConfig: { enabled: false } }),
}));
vi.mock(
  '../../../../src/features/terminal/pages/trading/news-overlay/NewsOverlay.tsx',
  () => ({ NewsOverlay: () => null }),
);
vi.mock(
  '../../../../src/features/terminal/pages/trading/footprint-chart/FootprintChart.tsx',
  () => ({ FootprintChart: () => <div data-testid="footprint-layer" /> }),
);
vi.mock('../../../../src/features/terminal/pages/trading/useCandleCountdown.ts', () => ({
  useCandleCountdown: () => native.countdown,
}));

const props: ComponentProps<typeof ChartPanel> = {
  candles: [
    { time: 1_700_000_000, open: 10, high: 12, low: 9, close: 11, volume: 1 },
    { time: 1_700_000_300, open: 11, high: 13, low: 10, close: 12, volume: 2 },
  ],
  chartType: 'line',
  selectedSymbol: 'EURUSD',
  timeframe: '5m',
  isDark: true,
  activeIndicators: [],
  drawings: [],
  drawingTool: 'none',
  onAddDrawing: vi.fn(),
  positions: [],
  orders: [],
  pipDigits: 3,
  showDrawingToolRail: false,
  isReplaying: true,
};
afterEach(() => vi.restoreAllMocks());

describe('chart rendering and current price', () => {
  it('keeps the native chart alive when a TF switch changes the history callback', () => {
    const client = new QueryClient();
    const first = vi.fn();
    const second = vi.fn();
    const view = (timeframe: '5m' | '1h', onHistoryLoaded: typeof first) => (
      <QueryClientProvider client={client}>
        <ChartPanel
          {...props}
          timeframe={timeframe}
          onHistoryLoaded={onHistoryLoaded}
        />
      </QueryClientProvider>
    );
    const mounted = render(view('5m', first));
    const chart = native.charts.at(-1)!;
    const count = native.charts.length;
    mounted.rerender(view('1h', second));
    expect(native.charts).toHaveLength(count);
    expect(chart.remove).not.toHaveBeenCalled();
    mounted.rerender(view('5m', vi.fn()));
    expect(native.charts).toHaveLength(count);
    expect(chart.remove).not.toHaveBeenCalled();
  });
  it('resets the time range and price autoscale when the symbol changes', () => {
    // The pane's saved viewport belongs to the symbol it was saved with.
    initializeTerminalStorage('symbol-switch', {
      version: 1,
      values: {
        'zonetrading:viewport:single': JSON.stringify({
          from: 1_600_000_000,
          to: 1_600_090_000,
        }),
      },
    });
    const client = new QueryClient();
    const view = (symbol: string, close: number) => (
      <QueryClientProvider client={client}>
        <ChartPanel
          {...props}
          isReplaying={false}
          selectedSymbol={symbol}
          candles={props.candles.map((candle) => ({
            ...candle,
            open: close,
            high: close + 1,
            low: close - 1,
            close,
          }))}
        />
      </QueryClientProvider>
    );
    const mounted = render(view('EURUSD', 1.1));
    const chart = native.charts.at(-1)!;
    chart.timeScaleApi.resetTimeScale.mockClear();
    chart.timeScaleApi.setVisibleRange.mockClear();
    chart.priceScaleApi.applyOptions.mockClear();
    mounted.rerender(view('XAUUSD', 2600));
    expect(native.charts.at(-1)).toBe(chart);
    expect(chart.timeScaleApi.resetTimeScale).toHaveBeenCalled();
    expect(chart.priceScaleApi.applyOptions).toHaveBeenCalledWith({ autoScale: true });
    expect(chart.timeScaleApi.setVisibleRange).not.toHaveBeenCalled();
    initializeTerminalStorage('', { version: 1, values: {} });
  });
  it('updates an offset without rebuilding data or moving the viewport, and keeps subsequent live ticks in broker prices', () => {
    const client = new QueryClient();
    const initialTick = { bid: 12, ask: 12.2, timestamp: 1_700_000_401_000 };
    const candles = props.candles.map((bar, index) => ({
      ...bar,
      time: 1_700_000_100 + index * 300,
    }));
    const view = (tick = initialTick) => (
      <QueryClientProvider client={client}>
        <ChartPanel
          {...props}
          candles={candles}
          isReplaying={false}
          tick={tick}
        />
      </QueryClientProvider>
    );
    const mounted = render(view());
    const chart = native.charts.at(-1)!;
    const count = native.charts.length;
    const writes = chart.candles.setData.mock.calls.length;
    const updates = chart.candles.update.mock.calls.length;
    const data = chart.candles.data();
    const scrolls = chart.timeScaleApi.setVisibleLogicalRange.mock.calls.length;
    try {
      act(() => saveSymbolPriceOffset('EURUSD', -2.5));
      const format = [...chart.candles.applyOptions.mock.calls]
        .reverse()
        .find(([options]) => options.priceFormat)?.[0].priceFormat;
      expect(format.type).toBe('custom');
      expect(format.formatter(12)).toBe('9.500');
      expect(screen.getByText('9.500')).toBeVisible();
      expect(native.charts).toHaveLength(count);
      expect(chart.remove).not.toHaveBeenCalled();
      expect(chart.candles.data()).toBe(data);
      expect(chart.candles.setData).toHaveBeenCalledTimes(writes);
      expect(chart.candles.update).toHaveBeenCalledTimes(updates);
      expect(chart.timeScaleApi.setVisibleLogicalRange).toHaveBeenCalledTimes(scrolls);
      mounted.rerender(view({ bid: 12.5, ask: 12.7, timestamp: 1_700_000_402_000 }));
      expect((chart.candles.data().at(-1) as CandlestickData<Time>).close).toBe(12.5);
      expect(screen.getByText('10.000')).toBeVisible();
    } finally {
      act(() => saveSymbolPriceOffset('EURUSD', 0));
    }
  });
  it('extends the time axis to the right on demand without recreating the chart', () => {
    const client = new QueryClient();
    const view = () => (
      <QueryClientProvider client={client}>
        <ChartPanel {...props} />
      </QueryClientProvider>
    );
    native.prefs.extendTimeScale = true;
    const mounted = render(view());
    const chart = native.charts.at(-1)!;

    expect((chart.options.timeScale as { rightOffset: number }).rightOffset).toBe(0);
    expect(chart.options.timeScale).toMatchObject({ shiftVisibleRangeOnNewBar: true });
    expect(chart.timeScaleApi.applyOptions).toHaveBeenLastCalledWith({
      rightOffset: 25,
      shiftVisibleRangeOnNewBar: true,
    });
    expect(chart.timeScaleApi.scrollToRealTime).not.toHaveBeenCalled();

    native.prefs.extendTimeScale = false;
    mounted.rerender(view());

    expect(native.charts.at(-1)).toBe(chart);
    expect(chart.timeScaleApi.applyOptions).toHaveBeenLastCalledWith({
      rightOffset: 0,
      shiftVisibleRangeOnNewBar: false,
    });
    expect(chart.timeScaleApi.scrollToRealTime).not.toHaveBeenCalled();
    native.prefs.extendTimeScale = false;
  });

  it('uses the same styled crosshair time label on candles and in the future area', () => {
    const client = new QueryClient();
    native.prefs.extendTimeScale = true;
    render(
      <QueryClientProvider client={client}>
        <ChartPanel {...props} />
      </QueryClientProvider>,
    );
    const chart = native.charts.at(-1)!;
    expect(
      (chart.options.crosshair as { vertLine: { labelVisible: boolean } }).vertLine
        .labelVisible,
    ).toBe(false);

    act(() =>
      chart.emitCrosshair({
        time: 1_700_000_300 as Time,
        point: { x: 320 as Coordinate, y: 100 as Coordinate },
        seriesData: new Map(),
      }),
    );

    const candleTimeLabel = screen.getByText('14 Nov 2023, 22:18');
    expect(candleTimeLabel).toHaveStyle({
      backgroundColor: '#112233',
      color: '#abcdef',
      fontSize: '16px',
      bottom: '12px',
    });

    act(() =>
      chart.emitCrosshair({
        logical: 2 as Logical,
        point: { x: 420 as Coordinate, y: 100 as Coordinate },
        seriesData: new Map(),
      }),
    );

    const futureTimeLabel = screen.getByText('14 Nov 2023, 22:23');
    expect(futureTimeLabel).toHaveStyle({
      backgroundColor: '#112233',
      color: '#abcdef',
      fontSize: '16px',
      bottom: '12px',
    });
    expect(chart.candles.data()).toHaveLength(2);
    native.prefs.extendTimeScale = false;
  });

  it('switches footprint without replacing the native chart, OHLC data or drawing series', () => {
    const client = new QueryClient();
    const view = (chartType: 'line' | 'candles' | 'footprint') => (
      <QueryClientProvider client={client}>
        <ChartPanel
          {...props}
          chartType={chartType}
          showDrawingToolRail
        />
      </QueryClientProvider>
    );
    const mounted = render(view('candles'));
    const chart = native.charts.at(-1)!;
    const count = native.charts.length;
    const writes = chart.candles.setData.mock.calls.length;
    mounted.rerender(view('footprint'));
    expect(screen.getByTestId('footprint-layer')).toBeInTheDocument();
    expect(
      screen
        .getByRole('group', { name: 'Footprint controls' })
        .closest('[aria-label="Drawing toolbar"]'),
    ).not.toBeNull();
    expect(native.charts).toHaveLength(count);
    expect(chart.candles.setData).toHaveBeenCalledTimes(writes);
    expect(chart.remove).not.toHaveBeenCalled();
    expect(chart.line.applyOptions).toHaveBeenLastCalledWith(
      expect.objectContaining({ visible: false }),
    );
    const appearance = chart.candles.applyOptions.mock.calls.at(-1)![0];
    expect(appearance.upColor).toBe('transparent');
    expect(
      appearance.autoscaleInfoProvider(() => ({
        priceRange: { minValue: 9, maxValue: 13 },
      })),
    ).not.toBeNull();
    mounted.rerender(view('line'));
    expect(screen.queryByTestId('footprint-layer')).not.toBeInTheDocument();
    expect(chart.line.applyOptions).toHaveBeenLastCalledWith(
      expect.objectContaining({ visible: true }),
    );
  });
  it('lets the shared size observer own canvas allocation across history updates', () => {
    const client = new QueryClient();
    const view = (deep: boolean) => (
      <QueryClientProvider client={client}>
        <ChartPanel
          {...props}
          isDeepHistory={deep}
        />
      </QueryClientProvider>
    );
    const mounted = render(view(false));
    const chart = native.charts.at(-1)!;
    mounted.rerender(view(true));
    expect(chart.options.autoSize).toBe(false);
    expect(chart.resize).not.toHaveBeenCalled();
  });
  it('updates replay ticks in place instead of resetting the series or rebuilding order lines', () => {
    const client = new QueryClient();
    const view = (close: number) => (
      <QueryClientProvider client={client}>
        <ChartPanel
          {...props}
          candles={[props.candles[0]!, { ...props.candles[1]!, close }]}
        />
      </QueryClientProvider>
    );
    const mounted = render(view(12));
    const chart = native.charts.at(-1)!;
    const resets = chart.candles.setData.mock.calls.length;
    const priceLines = chart.candles.createPriceLine.mock.calls.length;
    mounted.rerender(view(12.5));
    expect(chart.candles.data().at(-1)).toMatchObject({ close: 12.5 });
    expect(chart.candles.setData.mock.calls.length).toBe(resets);
    expect(chart.candles.createPriceLine.mock.calls.length).toBe(priceLines);
  });
  it('refreshes live candles when the browser tab becomes visible again', () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue();
    const originalVisibility = Object.getOwnPropertyDescriptor(
      document,
      'visibilityState',
    );
    const restoreVisibility = (value: DocumentVisibilityState) =>
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value,
      });
    try {
      restoreVisibility('hidden');
      render(
        <QueryClientProvider client={client}>
          <ChartPanel
            {...props}
            isReplaying={false}
          />
        </QueryClientProvider>,
      );
      act(() => document.dispatchEvent(new Event('visibilitychange')));
      expect(invalidate).not.toHaveBeenCalled();
      restoreVisibility('visible');
      act(() => document.dispatchEvent(new Event('visibilitychange')));
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['candles', 'EURUSD', '5m'] });
    } finally {
      if (originalVisibility) {
        Object.defineProperty(document, 'visibilityState', originalVisibility);
      } else {
        Reflect.deleteProperty(document, 'visibilityState');
      }
    }
  });
  it('keeps one Bid line and matching label when both quote lines are hidden', () => {
    const client = new QueryClient();
    const timestamp = Math.floor(Date.now() / 300_000) * 300_000;
    const candles = props.candles.map((bar, index) => ({
      ...bar,
      time: timestamp / 1_000 - (props.candles.length - 1 - index) * 300,
    }));
    const tick = { bid: 100, ask: 110, timestamp: timestamp + 1_000 };
    const liveCandle = { open: 99, high: 102, low: 98, close: 101, volume: 1, timestamp };
    const view = (live: typeof liveCandle) => (
      <QueryClientProvider client={client}>
        <ChartPanel
          {...props}
          candles={candles}
          isReplaying={false}
          tick={tick}
          liveCandle={live}
        />
      </QueryClientProvider>
    );
    const mounted = render(view(liveCandle));
    // A later server event restores its authoritative bid close while the
    // latest quote object is unchanged. Price overlays must still agree.
    mounted.rerender(view({ ...liveCandle }));
    const chart = native.charts.at(-1)!;
    expect(chart.candles.prices.size).toBe(1);
    expect([...chart.candles.prices][0]!.options.price).toBe(100);
    expect(chart.candles.data().at(-1)).toMatchObject({ close: 101 });
    expect(chart.candles.applyOptions).toHaveBeenLastCalledWith(
      expect.objectContaining({ priceLineVisible: false }),
    );
    expect(screen.getByText('100.000')).toBeVisible();
    expect(chart.line.applyOptions).toHaveBeenCalledWith(
      expect.objectContaining({ lineWidth: 2 }),
    );
  });

  it('updates M5 candles from Bid without adding half the spread to the high or close', () => {
    const client = new QueryClient();
    const timestamp = Math.floor(Date.now() / 300_000) * 300_000;
    const candles = [
      {
        time: timestamp / 1_000,
        open: 3997,
        high: 3997.1,
        low: 3996.9,
        close: 3997,
        volume: 1,
      },
    ];
    render(
      <QueryClientProvider client={client}>
        <ChartPanel
          {...props}
          candles={candles}
          isReplaying={false}
          tick={{ bid: 3997.08, ask: 3997.48, timestamp: timestamp + 1_000 }}
        />
      </QueryClientProvider>,
    );
    const chart = native.charts.at(-1)!;
    expect(chart.candles.data().at(-1)).toMatchObject({ close: 3997.08, high: 3997.1 });
    expect([...chart.candles.prices][0]!.options.price).toBe(3997.08);
    expect(screen.getByText('3997.080')).toBeVisible();
  });

  it('preserves a genuine broker opening gap while smoothing subsequent ticks', async () => {
    const client = new QueryClient();
    const timestamp = Math.floor(Date.now() / 300_000) * 300_000;
    const candles = [
      { time: timestamp / 1_000 - 300, open: 10, high: 11, low: 9, close: 10, volume: 1 },
    ];
    vi.spyOn(api, 'getCandles').mockResolvedValue([
      candles[0]!,
      { time: timestamp / 1_000, open: 20, high: 22, low: 20, close: 22, volume: 3 },
    ]);
    await act(async () => {
      render(
        <QueryClientProvider client={client}>
          <ChartPanel
            {...props}
            candles={candles}
            isReplaying={false}
            tick={{ bid: 22, ask: 24, timestamp: timestamp + 1_000 }}
          />
        </QueryClientProvider>,
      );
    });
    expect(native.charts.at(-1)!.candles.data().at(-1)).toMatchObject({
      open: 20,
      high: 22,
      low: 20,
      close: 22,
    });
    client.clear();
  });

  it('finalizes the broker close before appending its true open when the first sampled tick arrives late', async () => {
    const client = new QueryClient();
    const timestamp = Math.floor(Date.now() / 300_000) * 300_000;
    const candles = [
      {
        time: timestamp / 1000 - 300,
        open: 10,
        high: 10.5,
        low: 9,
        close: 10,
        volume: 1,
      },
    ];
    let resolve!: (bars: typeof candles) => void;
    const read = vi.spyOn(api, 'getCandles').mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const view = (bid: number, time: number) => (
      <QueryClientProvider client={client}>
        <ChartPanel
          {...props}
          candles={candles}
          isReplaying={false}
          tick={{ bid, ask: bid + 1, timestamp: time }}
        />
      </QueryClientProvider>
    );
    const mounted = render(view(15, timestamp + 1000));
    const chart = native.charts.at(-1)!;
    const resets = chart.candles.setData.mock.calls.length;
    const viewportWrites = chart.timeScaleApi.setVisibleLogicalRange.mock.calls.length;
    expect(chart.candles.data()).toHaveLength(1);
    mounted.rerender(view(16, timestamp + 2000));
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () =>
      resolve([
        { ...candles[0]!, high: 11, close: 11, volume: 20 },
        { time: timestamp / 1000, open: 11, high: 15, low: 11, close: 15, volume: 2 },
      ]),
    );
    expect(chart.candles.data()).toHaveLength(2);
    expect(chart.candles.data()[0]).toMatchObject({ close: 11 });
    expect(chart.candles.data()[1]).toMatchObject({
      open: 11,
      high: 16,
      low: 11,
      close: 16,
    });
    expect(chart.candles.setData).toHaveBeenCalledTimes(resets);
    expect(chart.timeScaleApi.setVisibleLogicalRange).toHaveBeenCalledTimes(
      viewportWrites,
    );
    mounted.rerender(view(17, timestamp + 3000));
    expect(read).toHaveBeenCalledTimes(1);
    expect(chart.candles.data()[1]).toMatchObject({ open: 11, close: 17 });
    client.clear();
  });

  it('ignores an old server candle instead of rewinding the realtime candle reference', () => {
    const client = new QueryClient();
    const timestamp = Math.floor(Date.now() / 300_000) * 300_000;
    const candles = [
      { time: timestamp / 1000, open: 10, high: 13, low: 9, close: 12, volume: 1 },
    ];
    const view = (
      liveCandle?: ComponentProps<typeof ChartPanel>['liveCandle'],
      bid = 12,
    ) => (
      <QueryClientProvider client={client}>
        <ChartPanel
          {...props}
          candles={candles}
          isReplaying={false}
          liveCandle={liveCandle}
          tick={{ bid, ask: bid + 1, timestamp: timestamp + 2000 }}
        />
      </QueryClientProvider>
    );
    const mounted = render(view());
    mounted.rerender(
      view(
        {
          timestamp: timestamp - 300_000,
          open: 5,
          high: 8,
          low: 4,
          close: 7,
          volume: 10,
        },
        13,
      ),
    );
    expect(native.charts.at(-1)!.candles.data().at(-1)).toMatchObject({
      open: 10,
      low: 9,
      high: 13,
      close: 13,
    });
    client.clear();
  });

  it.each(['symbol', 'timeframe'])(
    'discards a late rollover response after changing %s',
    async (change) => {
      const client = new QueryClient();
      const timestamp = Math.floor(Date.now() / 300_000) * 300_000;
      const candles = [
        {
          time: timestamp / 1000 - 300,
          open: 10,
          high: 11,
          low: 9,
          close: 10,
          volume: 1,
        },
      ];
      let resolve!: (bars: typeof candles) => void;
      vi.spyOn(api, 'getCandles').mockImplementation(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      );
      const view = (changed = false) => (
        <QueryClientProvider client={client}>
          <ChartPanel
            {...props}
            selectedSymbol={changed && change === 'symbol' ? 'XAUUSD' : 'EURUSD'}
            timeframe={changed && change === 'timeframe' ? '1m' : '5m'}
            candles={
              changed
                ? [
                    {
                      ...candles[0]!,
                      time: timestamp / 1000,
                      open: 100,
                      high: 101,
                      low: 99,
                      close: 100,
                    },
                  ]
                : candles
            }
            isReplaying={false}
            tick={{
              bid: changed ? 100 : 15,
              ask: changed ? 101 : 16,
              timestamp: timestamp + 1000,
            }}
          />
        </QueryClientProvider>
      );
      const mounted = render(view());
      mounted.rerender(view(true));
      await act(async () =>
        resolve([
          { ...candles[0]!, close: 11 },
          { ...candles[0]!, time: timestamp / 1000, open: 11 },
        ]),
      );
      expect(native.charts.at(-1)!.candles.data().at(-1)).toMatchObject({
        open: 100,
        close: 100,
      });
      client.clear();
    },
  );

  it('keeps ticking if the broker rollover read fails', async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    try {
      const timestamp = Math.floor(Date.now() / 300_000) * 300_000;
      const candles = [
        {
          time: timestamp / 1000 - 300,
          open: 10,
          high: 11,
          low: 9,
          close: 10,
          volume: 1,
        },
      ];
      vi.spyOn(api, 'getCandles').mockRejectedValue(new Error('MT5 unavailable'));
      const view = (bid: number) => (
        <QueryClientProvider client={client}>
          <ChartPanel
            {...props}
            candles={candles}
            isReplaying={false}
            tick={{ bid, ask: bid + 1, timestamp: timestamp + 1000 }}
          />
        </QueryClientProvider>
      );
      const mounted = render(view(15));
      await act(() => vi.advanceTimersByTimeAsync(300));
      expect(native.charts.at(-1)!.candles.data().at(-1)).toMatchObject({ close: 15 });
      mounted.rerender(view(16));
      expect(native.charts.at(-1)!.candles.data().at(-1)).toMatchObject({ close: 16 });
      expect(api.getCandles).toHaveBeenCalledTimes(2);
    } finally {
      client.clear();
      vi.useRealTimers();
    }
  });

  it('repairs an overlapping history refresh while preserving the viewport and newer extremes', async () => {
    const client = new QueryClient();
    const timestamp = Math.floor(Date.now() / 300_000) * 300_000;
    const previous = {
      time: timestamp / 1000 - 300,
      open: 10,
      high: 11,
      low: 9,
      close: 10,
      volume: 1,
    };
    const fresh = {
      time: timestamp / 1000,
      open: 15,
      high: 18,
      low: 15,
      close: 17,
      volume: 4,
    };
    let resolve!: (bars: (typeof previous)[]) => void;
    vi.spyOn(api, 'getCandles').mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const view = (candles: (typeof previous)[]) => (
      <QueryClientProvider client={client}>
        <ChartPanel
          {...props}
          candles={candles}
          isReplaying={false}
          tick={{ bid: 17, ask: 18, timestamp: timestamp + 2000 }}
        />
      </QueryClientProvider>
    );
    const mounted = render(view([previous]));
    const chart = native.charts.at(-1)!;
    mounted.rerender(view([previous, fresh]));
    await act(async () =>
      resolve([
        { ...previous, close: 11 },
        { ...fresh, open: 11, low: 11, high: 15, close: 15, volume: 2 },
      ]),
    );
    expect(chart.candles.data()[0]).toMatchObject({ close: 11 });
    expect(chart.candles.data()[1]).toMatchObject({
      open: 11,
      high: 18,
      low: 11,
      close: 17,
    });
    expect(chart.timeScaleApi.setVisibleLogicalRange).toHaveBeenLastCalledWith({
      from: 50,
      to: 150,
    });
    client.clear();
  });

  it('keeps finalized closes and the live candle when scroll history is prepended', async () => {
    const client = new QueryClient();
    const timestamp = Math.floor(Date.now() / 300_000) * 300_000;
    const previous = {
      time: timestamp / 1000 - 300,
      open: 10,
      high: 11,
      low: 9,
      close: 10,
      volume: 1,
    };
    const tail = [
      { ...previous, close: 11 },
      { ...previous, time: timestamp / 1000, open: 11, high: 15, close: 15 },
    ];
    let historyReads = 0;
    vi.spyOn(api, 'getCandles').mockImplementation(async (_symbol, _tf, limit) => {
      if (limit === 2) {
        return tail;
      }

      return historyReads++ === 0 ? [{ ...previous, time: previous.time - 300 }] : [];
    });
    await act(async () => {
      render(
        <QueryClientProvider client={client}>
          <ChartPanel
            {...props}
            candles={[previous]}
            isReplaying={false}
            tick={{ bid: 15, ask: 16, timestamp: timestamp + 1000 }}
          />
        </QueryClientProvider>,
      );
    });
    const chart = native.charts.at(-1)!;
    await act(async () => {
      const checkHistory =
        chart.timeScaleApi.subscribeVisibleLogicalRangeChange.mock.calls[0]![0];
      checkHistory({ from: 0, to: 100 });
    });
    expect(chart.candles.data()).toHaveLength(3);
    expect(chart.candles.data()[1]).toMatchObject({ close: 11 });
    expect(chart.candles.data()[2]).toMatchObject({ open: 11, close: 15 });
    client.clear();
  });

  it('uses the visible replay close for the single current-price line', () => {
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <ChartPanel
          {...props}
          tick={{ bid: 100, ask: 110, timestamp: Date.now() }}
        />
      </QueryClientProvider>,
    );
    const chart = native.charts.at(-1)!;
    expect(chart.candles.prices.size).toBe(1);
    expect([...chart.candles.prices][0]!.options.price).toBe(12);
    expect(screen.getByText('12.000')).toBeVisible();
  });

  it('applies the configured font size to the current price label', () => {
    const client = new QueryClient();
    native.prefs.currentPriceLabelFontSize = '18';
    render(
      <QueryClientProvider client={client}>
        <ChartPanel {...props} />
      </QueryClientProvider>,
    );
    expect(screen.getByText('12.000')).toHaveStyle({ fontSize: '18px' });
    native.prefs.currentPriceLabelFontSize = '11';
  });

  it('vertically centers the countdown in the current price label', () => {
    const client = new QueryClient();
    native.prefs.currentPriceLabelFontSize = '18';
    native.prefs.showCountdown = true;
    native.countdown = '04:59';
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <ChartPanel {...props} />
      </QueryClientProvider>,
    );
    const countdown = screen.getByText('04:59');
    expect(countdown).toHaveClass('inline-flex', 'items-center');
    expect(countdown).toHaveStyle({
      height: '18px',
      'font-size': '17px',
      'line-height': '17px',
      'padding-top': '1.5px',
      color: '#ffffff',
    });
    native.prefs.currentPriceCountdownFontSize = '13';
    native.prefs.currentPriceCountdownPaddingTop = '2.5';
    native.prefs.colorCurrentPriceCountdown = '#123abc';
    rerender(
      <QueryClientProvider client={client}>
        <ChartPanel {...props} />
      </QueryClientProvider>,
    );
    expect(screen.getByText('04:59')).toHaveStyle({
      'font-size': '13px',
      'padding-top': '2.5px',
      color: '#123abc',
    });
    native.prefs.currentPriceLabelFontSize = '11';
    native.prefs.currentPriceCountdownFontSize = '';
    native.prefs.currentPriceCountdownPaddingTop = '1.5';
    native.prefs.colorCurrentPriceCountdown = '';
    native.prefs.showCountdown = false;
    native.countdown = '';
  });

  it('rehydrates cached series after a precision change and retains them when only the callback changes', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (overrides: Partial<typeof props> = {}) => (
      <StrictMode>
        <QueryClientProvider client={client}>
          <ChartPanel
            {...props}
            {...overrides}
          />
        </QueryClientProvider>
      </StrictMode>
    );
    const mounted = render(view());
    const initial = native.charts.at(-1)!;
    expect(initial.line.data()).toEqual([
      { time: 1_700_000_000, value: 11 },
      { time: 1_700_000_300, value: 12 },
    ]);
    mounted.rerender(view({ pipDigits: 5 }));
    const precise = native.charts.at(-1)!;
    expect(precise).toBe(initial);
    expect(initial.remove).not.toHaveBeenCalled();
    expect(precise.line.data()).toEqual(initial.line.data());
    expect(precise.candles.data()).toHaveLength(2);
    mounted.rerender(view({ pipDigits: 5, onHistoryLoaded: () => {} }));
    const recreated = native.charts.at(-1)!;
    expect(recreated).toBe(precise);
    expect(precise.remove).not.toHaveBeenCalled();
    expect(recreated.line.data()).toEqual(initial.line.data());
    expect(recreated.line.applyOptions).toHaveBeenCalledWith(
      expect.objectContaining({ visible: true }),
    );
  });

  it('changes displayed time without recreating the chart or resetting its candles', () => {
    const client = new QueryClient();
    const view = () => (
      <QueryClientProvider client={client}>
        <ChartPanel {...props} />
      </QueryClientProvider>
    );
    const mounted = render(view());
    const chart = native.charts.at(-1)!;
    const count = native.charts.length;
    const writes = chart.candles.setData.mock.calls.length;
    const bars = chart.candles.data();
    try {
      native.prefs.timeZone = 'Asia/Bangkok';
      mounted.rerender(view());
      expect(native.charts).toHaveLength(count);
      expect(chart.candles.setData).toHaveBeenCalledTimes(writes);
      expect(chart.candles.data()).toBe(bars);
      const options = [...chart.applyOptions.mock.calls]
        .reverse()
        .find(([options]) => options.localization)?.[0];
      expect(options.localization.timeFormatter(1_700_000_000)).toContain('05:13');
      expect(chart.remove).not.toHaveBeenCalled();
    } finally {
      native.prefs.timeZone = 'UTC';
    }
  });
});
