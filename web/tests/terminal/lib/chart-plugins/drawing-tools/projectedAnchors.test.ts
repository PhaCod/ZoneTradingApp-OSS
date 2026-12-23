import { fireEvent } from '../../../../hero-interactions.ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {} from '@testing-library/react';
import type { DrawingLine } from '../../../../../src/features/terminal/pages/trading/constants.ts';
import {
  resolveEntry,
  type ResolveCtx,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/resolve.ts';
import { hitTest } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/hit-test.ts';
import {
  drawingProjection,
  drawingProjectionPatch,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/drawingProjection.ts';
import {
  DrawingToolsManager,
  type DrawingToolsManagerOptions,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/manager.ts';

vi.mock(
  '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/drawings-primitive.ts',
  () => ({
    DrawingsPrimitive: class {
      setIntervalSec() {}
      setAccountEquity() {}
      setAccentColor() {}
      setDrawings() {}
      setPreview() {}
      setSelected() {}
      setHovered() {}
    },
  }),
);

const times = [100, 160, 220, 280];
const line: DrawingLine = {
  id: 'projected',
  type: 'trendline',
  time: 100,
  time2: 160,
  price: 100,
  price2: 110,
  color: '#000000',
};

function context(data = times): ResolveCtx {
  return {
    data: data.map((time) => ({ time })),
    intervalSec: 60,
    chart: {
      timeScale: () => ({
        width: () => 760,
        height: () => 28,
        logicalToCoordinate: (index: number) => 20 + index * 10,
        timeToCoordinate: (time: number) =>
          data.includes(time) ? 20 + data.indexOf(time) * 10 : null,
        coordinateToLogical: (x: number) => (x - 20) / 10,
        coordinateToTime: (x: number) => data[Math.round((x - 20) / 10)] ?? null,
      }),
    },
    series: {
      priceToCoordinate: (price: number) => 500 - price,
      coordinateToPrice: (y: number) => 500 - y,
      priceFormatter: () => ({ format: String }),
    },
  } as unknown as ResolveCtx;
}

const following = (type: DrawingLine['type']): DrawingLine => {
  const d = {
    ...line,
    type,
    ...(type === 'fibextension' ? { time3: 220, price3: 120 } : {}),
    ...(type === 'position'
      ? { price2: undefined, stopPrice: 90, targetPrice: 120 }
      : {}),
  };

  return { ...d, ...drawingProjectionPatch(d, true, 2) };
};

describe('projected edit coordinates', () => {
  it('moves trendline handles, hit targets, prices and statistics together across append and replay rewind', () => {
    const d = following('trendline');
    const original = structuredClone(d);
    const e = resolveEntry(d, context(), 'selected');
    expect(e).toMatchObject({ x2: 70, y2: 350, d: { time2: 400, price2: 150 } });
    expect(e.stats?.[1]).toBe('5 bars');
    expect(hitTest([e], { x: 70, y: 350 })?.region).toEqual({
      kind: 'point',
      timeKey: 'time2',
      priceKey: 'price2',
    });
    expect(resolveEntry(d, context([...times, 86_680]), 'selected').d.time2).toBe(86_800);
    expect(resolveEntry(d, context(times.slice(0, 2)), 'normal')).toMatchObject({
      x2: 50,
      y2: 370,
      d: { time2: 280, price2: 130 },
    });
    expect(d).toEqual(original);
  });
  it('preserves direction for reversed anchors and follows both visible ray endpoints', () => {
    const d = {
      ...line,
      time: 160,
      time2: 100,
      price: 110,
      price2: 100,
      extendLeft: true,
      extendRight: true,
    };
    const e = resolveEntry(d, context(), 'normal');
    expect(e.x1).toBe(760);
    expect(e.x2).toBe(0);
    expect(e.d).toMatchObject({ price: 840, price2: 80 });
    expect(hitTest([e], { x: e.x1!, y: e.y1! })?.region).toEqual({
      kind: 'point',
      timeKey: 'time',
      priceKey: 'price',
    });
  });
  it.each(['rectangle', 'fibonacci', 'fibextension', 'position'] as const)(
    'projects the correct %s edit handle while retaining its price levels',
    (type) => {
      const d = following(type);
      const e = resolveEntry(d, context(), 'selected');
      const key = type === 'fibextension' ? 'time3' : 'time2';
      expect(e.d[key]).toBe(400);
      expect(type === 'fibextension' ? e.x3 : e.x2).toBe(70);
      expect(e.d.price).toBe(d.price);
      expect(e.d.price2).toBe(d.price2);
      expect(e.d.price3).toBe(d.price3);
      if (type === 'fibextension') {
        expect(e.d.time2).toBe(d.time2);
        const raw = resolveEntry(
          { ...d, ...drawingProjectionPatch(d, false) },
          context(),
          'normal',
        );
        expect(e.fibLevels?.map((level) => level.price)).toEqual(
          raw.fibLevels?.map((level) => level.price),
        );
      }
      if (type === 'position') {
        expect(hitTest([e], { x: 45, y: 380 })?.region).toEqual({
          kind: 'point',
          timeKey: null,
          priceKey: 'targetPrice',
        });
      }
    },
  );
  it('uses the native logarithmic inverse to calculate an extended endpoint price', () => {
    const ctx = context();
    ctx.series.priceToCoordinate = ((price: number) =>
      500 - Math.log(price) * 50) as typeof ctx.series.priceToCoordinate;
    ctx.series.coordinateToPrice = ((y: number) =>
      Math.exp((500 - y) / 50)) as typeof ctx.series.coordinateToPrice;
    const e = resolveEntry(
      { ...line, price: 100, price2: 200, extendFromCurrent: true, extendBars: 2 },
      ctx,
      'normal',
    );
    expect(e.d.price2).toBeCloseTo(3200);
    expect(ctx.series.priceToCoordinate(e.d.price2!)).toBeCloseTo(e.y2!);
  });
  it.each(['rectangle', 'fibonacci'] as const)(
    'keeps reversed %s anchors on the corresponding projected edges',
    (type) => {
      const d = { ...following(type), time: 160, time2: 100 };
      const e = resolveEntry(d, context(), 'selected');
      expect(e.x1).toBe(70);
      expect(e.x2).toBe(20);
      expect(e.d.time).toBe(400);
      expect(e.d.time2).toBe(100);
      expect(hitTest([e], { x: 70, y: e.y1! })?.region).toEqual({
        kind: 'point',
        timeKey: 'time',
        priceKey: 'price',
      });
    },
  );
});

const managers: DrawingToolsManager[] = [];
afterEach(() => {
  managers.splice(0).forEach((manager) => manager.destroy());
  document.body.replaceChildren();
});

function setup(d: DrawingLine) {
  const ctx = context();
  const container = document.createElement('div');
  document.body.append(container);
  container.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 800,
    height: 600,
    right: 800,
    bottom: 600,
    x: 0,
    y: 0,
    toJSON() {},
  });
  const onUpdate = vi.fn();
  const manager = new DrawingToolsManager({
    chart: ctx.chart,
    container,
    timeframe: '1m',
    intervalSec: 60,
    series: {
      ...ctx.series,
      data: () => ctx.data,
      attachPrimitive() {},
      detachPrimitive() {},
    },
    callbacks: { onAdd: vi.fn(), onRemove: vi.fn(), onToolFinished: vi.fn(), onUpdate },
  } as unknown as DrawingToolsManagerOptions);
  managers.push(manager);
  manager.setDrawings([d]);
  const drag = (x: number, y: number, toX: number, toY: number) => {
    fireEvent.mouseDown(container, { clientX: x, clientY: y, button: 0 });
    fireEvent.mouseMove(window, { clientX: toX, clientY: toY });
    expect(onUpdate).not.toHaveBeenCalled();
    fireEvent.mouseUp(window, { clientX: toX, clientY: toY });
  };

  return { manager, drag, onUpdate };
}

describe('dragging extended handles', () => {
  it('resolves the latest toolbar snapshot before the manager receives the React effect', () => {
    const original = following('trendline');
    const t = setup(original);
    const edited = {
      ...original,
      textColor: '#123456',
      textAlign: 'right' as const,
      textPosition: 'middle' as const,
      extendBars: 9,
    };
    const resolved = t.manager.getResolvedDrawing(original.id, edited)!;
    expect(resolved).toMatchObject({
      textColor: '#123456',
      textAlign: 'right',
      textPosition: 'middle',
      extendBars: 9,
    });
    expect(resolved.time2).toBe(times[times.length - 1]! + 9 * 60);
    expect(t.manager.getResolvedDrawing(original.id)?.extendBars).toBe(2);
    expect(t.onUpdate).not.toHaveBeenCalled();
    expect(edited.time2).toBe(original.time2);
  });
  it.each(['trendline', 'rectangle', 'fibonacci', 'fibextension', 'position'] as const)(
    'resizes a following %s from its displayed endpoint and commits once',
    (type) => {
      const d = following(type);
      const original = structuredClone(d);
      const e = resolveEntry(d, context(), 'normal');
      const x = type === 'fibextension' ? e.x3! : e.x2!;
      const y = type === 'position' ? e.y1! : type === 'fibextension' ? e.y3! : e.y2!;
      const t = setup(d);
      t.drag(x, y, 90, type === 'position' ? y : y - 20);
      expect(t.onUpdate).toHaveBeenCalledOnce();
      const update = t.onUpdate.mock.calls[0]![0] as DrawingLine;
      expect(drawingProjection(update)).toEqual({ enabled: true, bars: 4 });
      const after = resolveEntry(update, context(), 'normal');
      expect(type === 'fibextension' ? after.x3 : after.x2).toBe(90);
      expect(
        type === 'position' ? after.y1 : type === 'fibextension' ? after.y3 : after.y2,
      ).toBeCloseTo(type === 'position' ? y : y - 20);
      expect(d).toEqual(original);
    },
  );
  it('changes the projected price directly during a vertical endpoint drag', () => {
    const t = setup(following('trendline'));
    t.drag(70, 350, 70, 330);
    expect(t.onUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        price2: 170,
        time2: 400,
        extendFromCurrent: true,
        extendBars: 2,
      }),
    );
    expect(t.manager.getResolvedDrawing(line.id)?.price2).toBeCloseTo(170);
  });
  it('allows a followed endpoint to be moved back into historical candles', () => {
    const t = setup(following('trendline'));
    t.drag(70, 350, 40, 360);
    const update = t.onUpdate.mock.calls[0]![0];
    expect(drawingProjection(update).enabled).toBe(false);
    expect(resolveEntry(update, context(), 'normal')).toMatchObject({ x2: 40, y2: 360 });
  });
  it('resizes a ray from the displayed end instead of snapping back to the old anchor', () => {
    const t = setup({ ...line, price2: 100, extendRight: true });
    t.drag(760, 400, 740, 380);
    expect(t.onUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({ extendRight: false, price2: 120 }),
    );
    expect(resolveEntry(t.onUpdate.mock.calls[0]![0], context(), 'normal')).toMatchObject(
      { x2: 740, y2: 380 },
    );
  });
  it('moves a projected line body without changing its slope or jumping at the old endpoint', () => {
    const t = setup(following('trendline'));
    t.drag(45, 375, 45, 365);
    expect(resolveEntry(t.onUpdate.mock.calls[0]![0], context(), 'normal')).toMatchObject(
      { y1: 390, y2: 340 },
    );
  });
});
