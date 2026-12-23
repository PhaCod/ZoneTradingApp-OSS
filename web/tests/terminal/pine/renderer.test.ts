import { expect, it, vi } from 'vitest';
import type { IChartApi } from 'lightweight-charts';
import { PineRenderer } from '../../../src/features/pine/rendering/PineRenderer.ts';
import { PineSession } from '../../../src/features/pine/runtime/session.ts';
import { pineBars } from '../../../src/features/pine/runtime/bars.ts';
import { raidBars } from '../market-studies/fixtures.ts';
import { timeAtIndex } from '../../../src/features/pine/rendering/coordinates.ts';

it('updates only owned series tails, removes obsolete plots, preserves the viewport and survives parent disposal', () => {
  const records: {
    setData: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    applyOptions: ReturnType<typeof vi.fn>;
    attachPrimitive: ReturnType<typeof vi.fn>;
    detachPrimitive: ReturnType<typeof vi.fn>;
  }[] = [];
  const make = () => {
    const series = {
      setData: vi.fn(),
      update: vi.fn(),
      applyOptions: vi.fn(),
      attachPrimitive: vi.fn(),
      detachPrimitive: vi.fn(),
    };
    records.push(series);

    return series;
  };
  const chart = {
    addLineSeries: vi.fn(make),
    addAreaSeries: vi.fn(make),
    addHistogramSeries: vi.fn(make),
    removeSeries: vi.fn(),
    timeScale: vi.fn(() => ({ fitContent: vi.fn(), setVisibleRange: vi.fn() })),
  };
  const renderer = new PineRenderer(chart as unknown as IChartApi, true, true, 60);
  const bars = pineBars(raidBars);
  const source =
    '//@version=6\nindicator("Renderer", overlay=true)\nplot(close, "Close")\nplot(open, "Open", style=plot.style_histogram)';
  const output = new PineSession().execute({
    rid: 1,
    type: 'run',
    source,
    bars,
  }).outputs!;
  renderer.update(output, bars);
  expect(records).toHaveLength(3);
  const plotted = records[1]!;
  expect(plotted.setData).toHaveBeenCalledOnce();
  output.plots[0]!.values[7] = 12;
  renderer.update(output, bars);
  expect(plotted.setData).toHaveBeenCalledOnce();
  expect(plotted.update).toHaveBeenLastCalledWith(expect.objectContaining({ value: 12 }));
  renderer.setPriceDisplay(10, 3);
  expect(plotted.applyOptions).toHaveBeenLastCalledWith(
    expect.objectContaining({ priceFormat: expect.objectContaining({ type: 'custom' }) }),
  );
  renderer.update({ ...output, plots: output.plots.slice(0, 1) }, bars);
  expect(chart.removeSeries).toHaveBeenCalledWith(records[2]);
  expect(chart.timeScale).not.toHaveBeenCalled();
  chart.removeSeries.mockImplementation(() => {
    throw new Error('Chart already disposed');
  });
  expect(() => renderer.dispose()).not.toThrow();
});

it('uses actual trading timestamps for loaded bars and only projects outside history', () => {
  const bars = pineBars([
    raidBars[0]!,
    { ...raidBars[1]!, time: raidBars[0]!.time + 3 * 86400 },
  ]);
  expect(timeAtIndex(bars, 1, 60)).toBe(bars.t[1]);
  expect(timeAtIndex(bars, 2, 60)).toBe(bars.t[1]! + 60);
  expect(timeAtIndex(bars, -1, 60)).toBe(bars.t[0]! - 60);
});

it('paints an ordinary fill rather than treating empty gradient metadata as a gradient', () => {
  const attached: unknown[] = [];
  const series = {
    setData: vi.fn(),
    update: vi.fn(),
    applyOptions: vi.fn(),
    attachPrimitive: (primitive: unknown) => attached.push(primitive),
    detachPrimitive: vi.fn(),
    priceToCoordinate: (price: number) => 100 - price,
  };
  const chart = {
    addLineSeries: () => series,
    removeSeries: vi.fn(),
    timeScale: () => ({
      getVisibleLogicalRange: () => ({ from: 0, to: 7 }),
      logicalToCoordinate: (index: number) => index * 10,
      timeToCoordinate: (time: number) => bars.t.indexOf(time) * 10,
      options: () => ({ barSpacing: 10 }),
    }),
  };
  const renderer = new PineRenderer(chart as unknown as IChartApi, true, true, 60);
  const bars = pineBars(raidBars);
  const output = new PineSession().execute({
    rid: 1,
    type: 'run',
    source:
      '//@version=6\nindicator("Fill", overlay=true)\np = plot(close)\nq = plot(open)\nfill(p, q, color.red)',
    bars,
  }).outputs!;
  renderer.update(output, bars);
  const fill = attached[0] as {
    attached: (options: unknown) => void;
    paneViews: () => { renderer: () => { draw: (target: unknown) => void } }[];
  };
  fill.attached({ chart, series, requestUpdate: vi.fn() });
  const context = {
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
  };
  fill
    .paneViews()[0]!
    .renderer()
    .draw({
      useMediaCoordinateSpace: (draw: (scope: unknown) => void) =>
        draw({ context, mediaSize: { width: 800, height: 400 } }),
    });
  expect(context.fill).toHaveBeenCalled();
});

it('gives the drawing anchor price values so lines, labels and boxes can be placed', () => {
  const anchor = {
    setData: vi.fn(),
    update: vi.fn(),
    applyOptions: vi.fn(),
    attachPrimitive: vi.fn(),
    detachPrimitive: vi.fn(),
  };
  const chart = {
    addLineSeries: vi.fn((_options?: unknown) => anchor),
    removeSeries: vi.fn(),
  };
  const renderer = new PineRenderer(chart as unknown as IChartApi, true, true, 60);
  const bars = pineBars(raidBars);
  const output = new PineSession().execute({
    rid: 1,
    type: 'run',
    source:
      '//@version=6\nindicator("Drawings only", overlay=true)\nif barstate.islast\n    line.new(bar_index - 5, high, bar_index, high)',
    bars,
  }).outputs!;
  renderer.update(output, bars);
  // Lightweight Charts only converts prices for a series with a first value.
  const points = anchor.setData.mock.calls[0]![0] as { time: number; value?: number }[];
  expect(points).toHaveLength(bars.t.length);
  expect(points.map((point) => point.value)).toEqual(bars.c);
  // ...yet the anchor never contributes its own range to autoscale.
  const options = (chart.addLineSeries.mock.calls[0] as unknown[])[0] as {
    autoscaleInfoProvider: () => unknown;
  };
  expect(options.autoscaleInfoProvider()).toBeNull();
  expect(anchor.attachPrimitive).toHaveBeenCalled();
});

it('draws plotcandle wicks in the candle colour and skips empty plotchar characters', () => {
  const made: {
    setData: ReturnType<typeof vi.fn>;
    attachPrimitive: ReturnType<typeof vi.fn>;
  }[] = [];
  const make = () => {
    const series = {
      setData: vi.fn(),
      update: vi.fn(),
      applyOptions: vi.fn(),
      attachPrimitive: vi.fn(),
      detachPrimitive: vi.fn(),
    };
    made.push(series);

    return series;
  };
  const chart = {
    addLineSeries: vi.fn(make),
    addCandlestickSeries: vi.fn(make),
    removeSeries: vi.fn(),
  };
  const renderer = new PineRenderer(chart as unknown as IChartApi, true, true, 60);
  const bars = pineBars(raidBars);
  const output = new PineSession().execute({
    rid: 1,
    type: 'run',
    source: [
      '//@version=6',
      'indicator("Candles", overlay=true)',
      'plotcandle(open, high, low, close, color=close > open ? color.lime : color.red)',
      'plotchar(close, "value", "", location=location.top)',
      'plotchar(close > open, "up", "U", location=location.bottom)',
    ].join('\n'),
    bars,
  }).outputs!;
  renderer.update(output, bars);
  const candles = chart.addCandlestickSeries.mock.results[0]!
    .value as (typeof made)[number];
  const points = candles.setData.mock.calls[0]![0] as {
    color: string;
    wickColor: string;
    borderColor: string;
  }[];
  expect(points.every((point) => point.wickColor === point.color)).toBe(true);
  expect(points.every((point) => point.borderColor === point.color)).toBe(true);
  expect(new Set(points.map((point) => point.color)).size).toBe(2);
  const primitives = made[0]!.attachPrimitive.mock.calls.map(([primitive]) => primitive);
  const absolute = primitives.find((primitive) => 'items' in (primitive as object)) as
    { items: { shape?: string; text: string }[] } | undefined;
  expect(absolute?.items.length).toBeGreaterThan(0);
  expect(absolute?.items.every((marker) => marker.text === 'U' && !marker.shape)).toBe(
    true,
  );
});

it('paints every Pine drawing object kind with the project-owned primitive', () => {
  const bars = pineBars(raidBars);
  const output = new PineSession().execute({
    rid: 1,
    type: 'run',
    source: [
      '//@version=6',
      'indicator("Drawings", overlay=true)',
      'if barstate.islast',
      '    a = line.new(bar_index - 5, low, bar_index, high, extend=extend.right, style=line.style_arrow_right)',
      '    b = line.new(bar_index - 5, high, bar_index, low, style=line.style_dashed)',
      '    linefill.new(a, b, color.new(color.blue, 80))',
      '    box.new(bar_index - 4, high, bar_index, low, text="Zone", text_size=size.auto, text_wrap=text.wrap_auto)',
      '    label.new(bar_index, high, "Hi\\nthere", style=label.style_label_lower_left)',
      '    label.new(bar_index, low, "Lo", yloc=yloc.belowbar, style=label.style_label_up)',
      '    label.new(bar_index, close, "Out", style=label.style_text_outline)',
      '    polyline.new(array.from(chart.point.from_index(bar_index - 3, low), chart.point.from_index(bar_index - 1, high), chart.point.from_index(bar_index, close)), curved=true, closed=true, fill_color=color.new(color.red, 90))',
      '    t = table.new(position.bottom_center, 2, 2, bgcolor=color.gray, frame_color=color.black, frame_width=1, border_color=color.white, border_width=1)',
      '    t.cell(0, 0, "A")',
      '    t.cell(1, 0, "Wide cell")',
      '    t.cell(0, 1, "Merged")',
      '    t.merge_cells(0, 1, 1, 1)',
    ].join('\n'),
    bars,
  }).outputs!;
  const attached: unknown[] = [];
  const series = {
    setData: vi.fn(),
    update: vi.fn(),
    applyOptions: vi.fn(),
    attachPrimitive: (primitive: unknown) => attached.push(primitive),
    detachPrimitive: vi.fn(),
    priceToCoordinate: (price: number) => 200 - price / 100,
  };
  const chart = {
    addLineSeries: () => series,
    removeSeries: vi.fn(),
    timeScale: () => ({
      timeToCoordinate: (time: number) => bars.t.indexOf(time) * 4,
      options: () => ({ barSpacing: 4 }),
    }),
  };
  const renderer = new PineRenderer(chart as unknown as IChartApi, true, true, 60);
  renderer.update(output, bars);
  const calls: string[] = [];
  const context = new Proxy({} as Record<string, unknown>, {
    get: (target, name: string) =>
      name in target
        ? target[name]
        : name === 'measureText'
          ? (text: string) => ({ width: text.length * 6 })
          : name === 'createLinearGradient'
            ? () => ({ addColorStop: vi.fn() })
            : (...args: unknown[]) => {
                calls.push(name);

                return args;
              },
    set: (target, name: string, value) => {
      target[name] = value;

      return true;
    },
  });
  for (const primitive of attached as {
    attached: (options: unknown) => void;
    paneViews: () => { renderer: () => { draw: (target: unknown) => void } }[];
  }[]) {
    primitive.attached({ chart, series, requestUpdate: vi.fn() });
    primitive
      .paneViews()[0]!
      .renderer()
      .draw({
        useMediaCoordinateSpace: (draw: (scope: unknown) => void) =>
          draw({ context, mediaSize: { width: 800, height: 400 } }),
      });
  }
  // Lines/arrows, linefill, box, label bubbles/outline, polyline curve. Tables are
  // DOM panels (components/pine-tables), not canvas paint.
  for (const call of ['stroke', 'fill', 'fillRect', 'strokeRect', 'strokeText']) {
    expect(calls).toContain(call);
  }
  expect(calls).toContain('quadraticCurveTo');
  expect(calls.filter((call) => call === 'fillText').length).toBeGreaterThanOrEqual(4);
});
