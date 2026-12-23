import { describe, expect, it, vi } from 'vitest';
import { PineSession } from '../../../src/features/pine/runtime/session.ts';
import type { PineBars, PineOutputs } from '../../../src/features/pine/runtime/types.ts';
import {
  drawGlyph,
  glyphSize,
  markerLayout,
  PineMarkersPrimitive,
  shapeMarkers,
  splitMarkerLabels,
  strategyMarkers,
  type PineMarker,
} from '../../../src/features/pine/rendering/markers.ts';

const meta = { ticker: 'X', tickerid: 'X', tfSeconds: 900, timezone: 'UTC' };

function bars(count: number): PineBars {
  const result: PineBars = { t: [], o: [], h: [], l: [], c: [], v: [] };
  for (let index = 0; index < count; index++) {
    const close = 100 + Math.sin(index / 3) * 5;
    result.t.push(1_700_006_400 + index * 900);
    result.o.push(close - 0.5);
    result.h.push(close + 1);
    result.l.push(close - 1);
    result.c.push(close);
    result.v.push(10);
  }

  return result;
}

const chart = bars(40);
const run = (body: string, overlay = true): PineOutputs => {
  const result = new PineSession().execute({
    rid: 1,
    type: 'run',
    source: `//@version=6\nindicator("m", overlay = ${overlay})\n${body}`,
    bars: chart,
    meta,
  });
  expect(result.errors).toBeUndefined();

  return result.outputs!;
};

describe('plot shape markers', () => {
  it('puts glyphs outside the bar, keeps size and per-bar text colour', () => {
    const output = run(
      [
        'up = bar_index % 10 == 0',
        'plotshape(up, "Up", shape.triangleup, location.belowbar, color.green, ' +
          'text = "Buy", textcolor = color.white, size = size.normal)',
        'plotshape(bar_index % 10 == 5, "X", shape.xcross, location.abovebar, color.red)',
      ].join('\n'),
    );
    const { markers, labels } = shapeMarkers(output, chart, 900, true);
    expect(labels).toEqual([]);
    const buy = markers.find((marker) => marker.shape === 'triangleup')!;
    expect(buy).toMatchObject({
      placement: 'below',
      price: chart.l[0],
      text: 'Buy',
      size: glyphSize('normal'),
    });
    expect(buy.textColor.toLowerCase()).toMatch(/^#ffffff/);
    const cross = markers.find((marker) => marker.shape === 'xcross')!;
    expect(cross).toMatchObject({ placement: 'above', price: chart.h[5] });
  });

  it('turns labelup/labeldown shapes into label bubbles that point at the bar', () => {
    const output = run(
      'plotshape(bar_index == 3, "B", shape.labelup, location.belowbar, color.green, ' +
        'text = "BUY", textcolor = color.black)',
    );
    const { markers, labels } = shapeMarkers(output, chart, 900, true);
    expect(markers).toEqual([]);
    expect(labels).toEqual([
      expect.objectContaining({
        x: 3,
        yloc: 'belowbar',
        style: 'label_up',
        text: 'BUY',
        textcolor: expect.stringMatching(/^#363a45/i),
      }),
    ]);
  });

  it('pins above/below-bar shapes of an oscillator pane to its edges', () => {
    const output = run(
      'plot(ta.rsi(close, 14))\nplotshape(bar_index == 20, "S", shape.circle, location.abovebar)',
      false,
    );
    const { markers } = shapeMarkers(output, chart, 900, false);
    expect(markers).toEqual([
      expect.objectContaining({ placement: 'top', shape: 'circle' }),
    ]);
  });

  it('draws plotchar characters and plotarrow arrows', () => {
    const output = run(
      [
        'plotchar(bar_index == 2, "c", "★", location.abovebar, color.yellow)',
        'plotarrow(bar_index == 4 ? 1 : bar_index == 6 ? -1 : na, "a")',
      ].join('\n'),
    );
    const { markers } = shapeMarkers(output, chart, 900, true);
    expect(markers.find((marker) => marker.text === '★')?.shape).toBeUndefined();
    expect(markers.filter((marker) => marker.shape?.startsWith('arrow'))).toEqual([
      expect.objectContaining({ shape: 'arrowup', placement: 'below' }),
      expect.objectContaining({ shape: 'arrowdown', placement: 'above' }),
    ]);
  });
});

describe('marker labels and strategy orders', () => {
  it('draws marker-style labels as glyphs, keeping bubbles for the imported primitive', () => {
    const output = run(
      [
        'if bar_index == 5',
        '    label.new(bar_index, low, "L", style = label.style_triangleup, color = color.lime)',
        '    label.new(bar_index, high, "H", style = label.style_label_down)',
        '    label.new(bar_index, na, "A", yloc = yloc.abovebar, style = label.style_xcross)',
      ].join('\n'),
    );
    const labels = (output.drawings as { labels: unknown[] }).labels;
    const split = splitMarkerLabels(labels, chart, 900);
    expect(split.labels).toHaveLength(1);
    expect(split.markers).toEqual([
      expect.objectContaining({
        shape: 'triangleup',
        placement: 'center',
        price: chart.l[5],
      }),
      expect.objectContaining({ shape: 'xcross', placement: 'above', price: chart.h[5] }),
    ]);
  });

  it('marks each filled order with its signal and signed quantity', () => {
    const result = new PineSession().execute({
      rid: 1,
      type: 'run',
      source: [
        '//@version=6',
        'strategy("s", overlay = true)',
        'if bar_index == 5',
        '    strategy.entry("Long", strategy.long, qty = 2, comment = "Go")',
        'if bar_index == 10',
        '    strategy.close("Long", comment = "Out")',
        'if bar_index == 20',
        '    strategy.entry("Short", strategy.short, qty = 1)',
      ].join('\n'),
      bars: chart,
      meta,
    });
    const markers = strategyMarkers(result.outputs!, chart);
    expect(markers.map((marker) => [marker.shape, marker.text])).toEqual([
      ['arrowup', 'Go\n+2'],
      ['arrowdown', 'Out\n−2'],
      ['arrowdown', 'Short\n−1'],
    ]);
    expect(markers[0]!.placement).toBe('below');
    expect(markers[1]!.color).not.toBe(markers[0]!.color);
  });
});

describe('marker layout and glyphs', () => {
  const marker = (patch: Partial<PineMarker>): PineMarker => ({
    time: 0,
    price: 100,
    placement: 'above',
    shape: 'triangledown',
    color: '#f00',
    textColor: '#f00',
    size: 10,
    textSize: 10,
    ...patch,
  });

  it('stacks outward from the bar and puts text beyond the glyph', () => {
    const first = markerLayout(marker({ text: 'A' }), 200, 0, 400);
    expect(first.glyphY).toBeLessThan(200);
    expect(first.textY).toBeLessThan(first.glyphY);
    const second = markerLayout(marker({}), 200, first.extent, 400);
    expect(second.glyphY).toBeLessThan(first.textY);
    const below = markerLayout(marker({ placement: 'below', text: 'B' }), 200, 0, 400);
    expect(below.glyphY).toBeGreaterThan(200);
    expect(below.textY).toBeGreaterThan(below.glyphY);
    const pinned = markerLayout(marker({ placement: 'bottom' }), 0, 0, 400);
    expect(pinned.glyphY).toBeLessThan(400);
    expect(pinned.glyphY).toBeGreaterThan(380);
  });

  it('paints glyphs and text through the series price scale', () => {
    const primitive = new PineMarkersPrimitive((time) => time / 10);
    const requestUpdate = vi.fn();
    primitive.attached({
      chart: {},
      series: { priceToCoordinate: (price: number) => 300 - price },
      requestUpdate,
    } as never);
    primitive.set([
      marker({ time: 100, text: 'Sell' }),
      marker({ time: 100, shape: 'circle' }),
      marker({ time: 100_000, text: 'off-screen' }),
    ]);
    expect(requestUpdate).toHaveBeenCalled();
    const context = {
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      arc: vi.fn(),
      fillText: vi.fn(),
    };
    primitive
      .paneViews()[0]!
      .renderer()
      .draw({
        useMediaCoordinateSpace: (draw) =>
          draw({
            context: context as unknown as CanvasRenderingContext2D,
            mediaSize: { width: 500, height: 400 },
          }),
      });
    expect(context.fill).toHaveBeenCalledTimes(2);
    expect(context.fillText).toHaveBeenCalledWith('Sell', 10, expect.any(Number));
    expect(context.fillText).toHaveBeenCalledTimes(1);
  });

  it('fills solid glyphs and strokes crosses', () => {
    const context = {
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      rect: vi.fn(),
      arc: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
    drawGlyph(context, 'diamond', 10, 10, 8, '#fff');
    expect(context.fill).toHaveBeenCalledTimes(1);
    drawGlyph(context, 'cross', 10, 10, 8, '#fff');
    expect(context.stroke).toHaveBeenCalledTimes(1);
    expect(context.fill).toHaveBeenCalledTimes(1);
  });
});
