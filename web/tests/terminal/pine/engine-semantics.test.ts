import { describe, expect, it, vi } from 'vitest';
import type { IChartApi } from 'lightweight-charts';
import { PineSession } from '../../../src/features/pine/runtime/session.ts';
import { pineBars } from '../../../src/features/pine/runtime/bars.ts';
import {
  placedColors,
  withinShowLast,
} from '../../../src/features/pine/rendering/output-window.ts';
import { shapeMarkers } from '../../../src/features/pine/rendering/markers.ts';
import { PineRenderer } from '../../../src/features/pine/rendering/PineRenderer.ts';
import type { PineOutputs } from '../../../src/features/pine/runtime/types.ts';
import type { Candle } from '../../../src/shared/types/market.ts';

const candles: Candle[] = Array.from({ length: 60 }, (_, index) => {
  const close = 100 + Math.sin(index / 4) * 5;
  const open = close - Math.cos(index) * 0.5;

  return {
    time: 1_700_006_400 + index * 900,
    open,
    high: Math.max(open, close) + 0.3,
    low: Math.min(open, close) - 0.3,
    close,
    volume: 10 + index,
  };
});
const bars = pineBars(candles);

function outputs(...lines: string[]): PineOutputs {
  const result = new PineSession().execute({
    rid: 1,
    type: 'run',
    source: lines.join('\n'),
    bars,
  });
  expect(result.errors).toBeUndefined();

  return result.outputs!;
}

function lastPlot(version: number, expression: string, ...setup: string[]): number {
  const output = outputs(
    `//@version=${version}`,
    'indicator("t")',
    ...setup,
    `plot(${expression})`,
  );

  return output.plots.at(-1)!.values.at(-1)!;
}

describe('output arguments the interpreter dropped', () => {
  it('exports plot show_last and v6 linestyle', () => {
    const output = outputs(
      '//@version=6',
      'indicator("t")',
      'plot(close, show_last=5, linestyle=plot.linestyle_dashed, trackprice=true)',
      'plot(open)',
    );
    expect(output.plots[0]).toMatchObject({
      showLast: 5,
      linestyle: 'dashed',
      trackprice: true,
    });
    expect(output.plots[1]!.showLast).toBeUndefined();
    expect(output.plots[1]!.linestyle).toBeUndefined();
  });

  it('exports bgcolor and barcolor offset, show_last and display', () => {
    const output = outputs(
      '//@version=6',
      'indicator("t", overlay=true)',
      'bgcolor(bar_index % 2 == 0 ? color.red : na, offset=-2, show_last=10)',
      'barcolor(color.blue, display=display.none)',
      'bgcolor(color.green, title="plain")',
    );
    expect(output.bgcolors[0]).toMatchObject({ offset: -2, showLast: 10 });
    expect(output.barcolors[0]!.display).toBe('none');
    expect(output.bgcolors[1]!.offset).toBeUndefined();
  });

  it('exports plotarrow offset/display, shape show_last and candle display', () => {
    const output = outputs(
      '//@version=6',
      'indicator("t", overlay=true)',
      'plotarrow(close - open, offset=-1, show_last=20)',
      'plotshape(close > open, show_last=3)',
      'plotcandle(open, high, low, close, display=display.none)',
    );
    expect(output.shapes[0]).toMatchObject({ offset: -1, showLast: 20 });
    expect(output.shapes[1]!.showLast).toBe(3);
    expect(output.candles[0]!.display).toBe('none');
  });

  it('evaluates a series argument once per bar and records its latest value', () => {
    const output = outputs(
      '//@version=6',
      'indicator("t")',
      // Functions cannot assign globals in Pine; a shared array counts the calls.
      'var calls = array.new_int(1, 0)',
      'f() =>',
      '    array.set(calls, 0, array.get(calls, 0) + 1)',
      '    4',
      'plot(close, show_last=f())',
      'plot(array.get(calls, 0))',
    );
    expect(output.plots[0]!.showLast).toBe(4);
    expect(output.plots[1]!.values.at(-1)).toBe(bars.t.length);
  });
});

describe('output window helpers', () => {
  it('limits indices to the show_last window', () => {
    expect(withinShowLast(7, 10, 3)).toBe(true);
    expect(withinShowLast(6, 10, 3)).toBe(false);
    expect(withinShowLast(0, 10, undefined)).toBe(true);
  });

  it('shifts colours by offset, drops those outside the bars and applies show_last', () => {
    const colors = ['a', null, 'b', 'c', 'd'];
    expect(placedColors({ colors, offset: -2 }, 5)).toEqual(['b', 'c', 'd', null, null]);
    expect(placedColors({ colors, offset: 1 }, 5)).toEqual([null, 'a', null, 'b', 'c']);
    expect(placedColors({ colors, showLast: 2 }, 5)).toEqual([
      null,
      null,
      null,
      'c',
      'd',
    ]);
    expect(placedColors({ colors }, 5)).toBe(colors);
    expect(placedColors({ colors: null, offset: 1 }, 5)).toBeNull();
  });

  it('draws only the last show_last shapes', () => {
    const output = outputs(
      '//@version=6',
      'indicator("t", overlay=true)',
      'plotshape(true, style=shape.circle, show_last=4)',
    );
    expect(shapeMarkers(output, bars, 900, true).markers).toHaveLength(4);
  });
});

describe('renderer use of output arguments', () => {
  function chart() {
    const series: {
      setData: ReturnType<typeof vi.fn>;
      applyOptions: ReturnType<typeof vi.fn>;
    }[] = [];
    const make = () => {
      const record = {
        setData: vi.fn(),
        update: vi.fn(),
        applyOptions: vi.fn(),
        attachPrimitive: vi.fn(),
        detachPrimitive: vi.fn(),
      };
      series.push(record);

      return record;
    };

    return {
      series,
      api: {
        addLineSeries: vi.fn(make),
        addAreaSeries: vi.fn(make),
        addHistogramSeries: vi.fn(make),
        addCandlestickSeries: vi.fn(make),
        addBarSeries: vi.fn(make),
        removeSeries: vi.fn(),
        timeScale: vi.fn(() => ({ fitContent: vi.fn() })),
      },
    };
  }

  it('applies trackprice, linestyle and show_last to plot series', () => {
    const { series, api } = chart();
    const renderer = new PineRenderer(api as unknown as IChartApi, false, false, 900);
    renderer.update(
      outputs(
        '//@version=6',
        'indicator("t")',
        'plot(close, show_last=5, linestyle=plot.linestyle_dotted, trackprice=true)',
      ),
      bars,
    );
    const plotted = series[1]!;
    expect(plotted.applyOptions).toHaveBeenCalledWith(
      expect.objectContaining({ priceLineVisible: true, lineStyle: 1 }),
    );
    expect(plotted.setData.mock.calls[0]![0]).toHaveLength(5);
  });

  it('paints bar colours with their offset', () => {
    const { series, api } = chart();
    const renderer = new PineRenderer(api as unknown as IChartApi, true, true, 900);
    renderer.update(
      outputs(
        '//@version=6',
        'indicator("t", overlay=true)',
        'barcolor(bar_index == 30 ? color.red : na, offset=-3)',
      ),
      bars,
    );
    const painted = (
      series.at(-1)!.setData.mock.calls[0]![0] as { color?: string }[]
    ).flatMap((point, index) => (point.color ? [index] : []));
    expect(painted).toEqual([27]);
  });
});

describe('Pine v5 const int division', () => {
  it('truncates the division of integer literals and const int variables in v5', () => {
    expect(lastPlot(5, '7 / 2')).toBe(3);
    expect(lastPlot(5, '-7 / 2')).toBe(-3);
    expect(lastPlot(5, '(1 + 6) / 2 * 2')).toBe(6);
    expect(lastPlot(5, 'len / 2', 'len = 9')).toBe(4);
    expect(lastPlot(5, 'len / 2', 'int len = 9')).toBe(4);
  });

  it('keeps float division for floats, inputs, series, var, reassigned names and v6', () => {
    expect(lastPlot(5, '7.0 / 2')).toBe(3.5);
    expect(lastPlot(5, 'len / 2', 'len = input.int(9)')).toBe(4.5);
    expect(lastPlot(5, 'len / 2', 'var len = 9')).toBe(4.5);
    expect(lastPlot(5, 'len / 2', 'len = 9', 'len := 11')).toBe(5.5);
    expect(lastPlot(5, 'len / 2', 'float len = 9')).toBe(4.5);
    expect(lastPlot(5, 'bar_index / bar_index')).toBe(1);
    expect(lastPlot(6, '7 / 2')).toBe(3.5);
    expect(lastPlot(6, 'len / 2', 'len = 9')).toBe(4.5);
  });
});
