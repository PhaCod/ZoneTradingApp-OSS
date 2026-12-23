import { describe, expect, it, vi } from 'vitest';
import type { ISeriesApi, SeriesType } from 'lightweight-charts';
import {
  brokerDrawingPrices,
  displayDrawingPrices,
  formatChartDistance,
  formatChartPrice,
  setChartPriceDisplay,
} from '../../../../src/features/terminal/lib/chart-plugins/priceDisplay.ts';
import {
  resolveEntry,
  type ResolveCtx,
} from '../../../../src/features/terminal/lib/chart-plugins/drawing-tools/resolve.ts';
import {
  getFibSettings,
  makeFibLevels,
} from '../../../../src/features/terminal/lib/chart-plugins/drawing-tools/fibonacci.ts';
import type { DrawingLine } from '../../../../src/features/terminal/pages/trading/constants.ts';

function series() {
  let format = (price: number) => price.toFixed(2);
  const data = [{ time: 100, open: 100, high: 120, low: 90, close: 110 }];
  const native = {
    data: () => data,
    setData: vi.fn(),
    update: vi.fn(),
    priceToCoordinate: (price: number) => 500 - price,
    coordinateToPrice: (y: number) => 500 - y,
    priceFormatter: () => ({ format }),
    applyOptions: vi.fn(
      (options: {
        priceFormat: {
          type: string;
          precision?: number;
          formatter?: (price: number) => string;
        };
      }) => {
        format =
          options.priceFormat.formatter ??
          ((price) => price.toFixed(options.priceFormat.precision));
      },
    ),
  };

  return { native, api: native as unknown as ISeriesApi<SeriesType> };
}

describe('chart price display projection', () => {
  it('adjusts absolute prices once, preserves distances and broker coordinates without touching any candles', () => {
    const { native, api } = series();
    const data = native.data();
    setChartPriceDisplay(api, -25.5, 2, 0.01);
    expect(native.priceFormatter().format(20000)).toBe('19974.50');
    expect(formatChartPrice(api, 20000, 3)).toBe('19974.500');
    expect(formatChartDistance(api, 10)).toBe('10.00');
    expect(native.coordinateToPrice(native.priceToCoordinate(20000))).toBe(20000);
    expect(native.data()).toBe(data);
    expect(native.setData).not.toHaveBeenCalled();
    expect(native.update).not.toHaveBeenCalled();
    setChartPriceDisplay(api, 12.5, 2, 0.01);
    expect(formatChartPrice(api, 20000)).toBe('20012.50');
    setChartPriceDisplay(api, 0, 2, 0.01);
    expect(native.priceFormatter().format(20000)).toBe('20000.00');
    expect(native.applyOptions).toHaveBeenLastCalledWith({
      priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
    });
  });

  it('applies the adjustment to automatic and explicit Fibonacci prices but leaves level geometry unchanged', () => {
    const { native, api } = series();
    const drawing: DrawingLine = {
      id: 'fib',
      type: 'fibonacci',
      time: 100,
      time2: 200,
      price: 100,
      price2: 200,
      color: '#ffffff',
    };
    const settings = {
      ...getFibSettings(drawing),
      levels: makeFibLevels([0.5]),
      pricePrecision: -1,
    };
    const context = {
      chart: {
        timeScale: () => ({ timeToCoordinate: (time: number) => time, width: () => 500 }),
      },
      series: api,
      data: native.data(),
      intervalSec: 100,
    } as unknown as ResolveCtx;
    setChartPriceDisplay(api, 25, 2, 0.01);
    const entry = resolveEntry({ ...drawing, fibSettings: settings }, context, 'normal');
    expect(entry.fibLevels?.[0]).toMatchObject({
      price: 150,
      y: 350,
      label: '0.5 (175.00)',
    });
    expect(
      resolveEntry(
        { ...drawing, fibSettings: { ...settings, pricePrecision: 3 } },
        context,
        'normal',
      ).fibLevels?.[0]?.label,
    ).toBe('0.5 (175.000)');
    const logarithmic = resolveEntry(
      { ...drawing, fibSettings: { ...settings, scale: 'log' } },
      context,
      'normal',
    );
    expect(logarithmic.fibLevels?.[0]?.price).toBeCloseTo(Math.sqrt(125 * 225) - 25);
    expect(logarithmic.fibLevels?.[0]?.label).toBe(
      `0.5 (${Math.sqrt(125 * 225).toFixed(2)})`,
    );
    const trend = resolveEntry({ ...drawing, type: 'trendline' }, context, 'selected');
    expect(trend.stats?.[0]).toContain('100.00 (80.00%)');
  });

  it('round-trips drawing editors without moving untouched anchors, styles, paths or risk distances', () => {
    const drawing: DrawingLine = {
      id: 'position',
      type: 'position',
      price: 100.1,
      price2: 200,
      price3: 300,
      stopPrice: 90.1,
      targetPrice: 120.1,
      pathPoints: [{ time: 100, price: 100.1 }],
      color: '#ffffff',
    };
    const displayed = displayDrawingPrices(drawing, 0.2);
    expect(displayed.price).toBe(100.1 + 0.2);
    expect(brokerDrawingPrices({ ...displayed, color: '#123456' }, drawing, 0.2)).toEqual(
      { ...drawing, color: '#123456' },
    );
    expect(brokerDrawingPrices({ ...displayed, price: 150.2 }, drawing, 0.2).price).toBe(
      150,
    );
    expect(displayDrawingPrices(drawing, 0)).toBe(drawing);
    expect(drawing.price).toBe(100.1);
  });
});
