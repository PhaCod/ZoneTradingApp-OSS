import { fireEvent } from '../../../../hero-interactions.ts';
import { afterEach, expect, it, vi } from 'vitest';
import {} from '@testing-library/react';
import type { BitmapCoordinatesRenderingScope } from 'fancy-canvas';
import {
  DrawingToolsManager,
  type DrawingToolsManagerOptions,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/manager.ts';
import { patternNeckline } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/pathPatterns.ts';
import { renderEntry } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/renderers.ts';
import type { DrawingLine } from '../../../../../src/features/terminal/pages/trading/constants.ts';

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
const managers: DrawingToolsManager[] = [];
afterEach(() => {
  managers.splice(0).forEach((manager) => manager.destroy());
  document.body.replaceChildren();
});
const pivots = [
  { x: 100, y: 400 },
  { x: 200, y: 250 },
  { x: 300, y: 350 },
  { x: 400, y: 150 },
  { x: 500, y: 350 },
  { x: 600, y: 250 },
  { x: 700, y: 400 },
];

function setup() {
  const container = document.createElement('div');
  document.body.append(container);
  container.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect;
  const onAdd = vi.fn();
  const onUpdate = vi.fn();
  const manager = new DrawingToolsManager({
    container,
    timeframe: '5m',
    intervalSec: 300,
    chart: {
      timeScale: () => ({
        width: () => 800,
        height: () => 30,
        coordinateToTime: (x: number) => x,
        coordinateToLogical: (x: number) => x,
        timeToCoordinate: (t: number) => t,
        logicalToCoordinate: (n: number) => n,
      }),
      applyOptions() {},
    },
    series: {
      data: () => [],
      priceToCoordinate: (p: number) => 500 - p,
      coordinateToPrice: (y: number) => 500 - y,
      priceFormatter: () => ({ format: String }),
      attachPrimitive() {},
      detachPrimitive() {},
    },
    callbacks: { onAdd, onUpdate, onToolFinished() {}, onRemove() {} },
  } as unknown as DrawingToolsManagerOptions);
  managers.push(manager);
  const click = (x: number, y: number) => {
    fireEvent.mouseDown(container, { clientX: x, clientY: y, button: 0 });
    fireEvent.mouseUp(window, { clientX: x, clientY: y });
  };
  const drag = (x: number, y: number, dx: number, dy: number) => {
    fireEvent.mouseDown(container, { clientX: x, clientY: y, button: 0 });
    fireEvent.mouseMove(window, { clientX: x + dx, clientY: y + dy });
    fireEvent.mouseUp(window, { clientX: x + dx, clientY: y + dy });
  };

  return { manager, container, onAdd, onUpdate, click, drag };
}

it.each([false, true])(
  'places seven pivots and preserves the whole pattern through JSON, inverted=%s',
  (inverted) => {
    const t = setup();
    t.manager.setTool('head-and-shoulders');
    const points = pivots.map((point) => ({
      ...point,
      y: inverted ? 550 - point.y : point.y,
    }));
    points.forEach((point, index) => {
      t.click(point.x, point.y);
      expect(t.onAdd).toHaveBeenCalledTimes(index === 6 ? 1 : 0);
    });
    const drawing = JSON.parse(JSON.stringify(t.onAdd.mock.calls[0]![0])) as DrawingLine;
    expect(drawing).toMatchObject({
      type: 'path',
      pathPattern: 'head-and-shoulders',
      arrowEnd: false,
      visibility: 'all',
      visibleTimeframes: null,
    });
    expect(drawing.pathPoints).toEqual(
      points.map((point) => ({ time: point.x, price: 500 - point.y })),
    );
  },
);
it('moves the whole pattern from its neckline and resizes a single shoulder', () => {
  const t = setup();
  t.manager.setTool('head-and-shoulders');
  pivots.forEach((point) => t.click(point.x, point.y));
  const original = structuredClone(t.onAdd.mock.calls[0]![0]) as DrawingLine;
  t.drag(400, 350, 20, -10);
  const moved = t.onUpdate.mock.calls[0]![0] as DrawingLine;
  expect(moved.pathPoints).toEqual(
    original.pathPoints?.map((point) => ({
      time: point.time + 20,
      price: point.price + 10,
    })),
  );
  t.drag(220, 240, 10, -15);
  const edited = t.onUpdate.mock.calls[1]![0] as DrawingLine;
  expect(edited.pathPoints?.[1]).toEqual({ time: 230, price: 275 });
  expect(edited.pathPoints?.filter((_, i) => i !== 1)).toEqual(
    moved.pathPoints?.filter((_, i) => i !== 1),
  );
});
it('cancels incomplete patterns on right click instead of storing a partial path', () => {
  const t = setup();
  t.manager.setTool('head-and-shoulders');
  pivots.slice(0, 3).forEach((point) => t.click(point.x, point.y));
  fireEvent.keyDown(window, { key: 'Backspace' });
  fireEvent.contextMenu(t.container);
  pivots.slice(0, 4).forEach((point) => t.click(point.x, point.y));
  expect(t.onAdd).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(t.onAdd).not.toHaveBeenCalled();
});
it('completes with touch taps and keeps only the new anchors when inheriting appearance', () => {
  const t = setup();
  t.manager.setStyleDefaults({
    'head-and-shoulders': {
      color: '#123456',
      width: 3.25,
      textOffsetX: 12,
      showNeckline: false,
      visibility: 'tf',
      visibleTimeframes: ['1w'],
      pathPoints: [{ time: 1, price: 2 }],
      elliottPattern: 'impulse',
    },
  });
  t.manager.setTool('head-and-shoulders');
  pivots.forEach((point) => {
    const touch = { identifier: 1, clientX: point.x, clientY: point.y };
    fireEvent.touchStart(t.container, { touches: [touch], changedTouches: [touch] });
    fireEvent.touchEnd(window, { touches: [], changedTouches: [touch] });
  });
  expect(t.onAdd).toHaveBeenCalledOnce();
  expect(t.onAdd.mock.calls[0]![0]).toMatchObject({
    color: '#123456',
    width: 3.25,
    textOffsetX: 12,
    showNeckline: false,
    visibility: 'all',
    visibleTimeframes: null,
    elliottPattern: undefined,
    pathPoints: pivots.map((point) => ({ time: point.x, price: 500 - point.y })),
  });
});
it.each([false, true])(
  'renders labels away from pivots with offsets, width and a neckline, inverted=%s',
  (inverted) => {
    const texts: Array<{ label: string; x: number; y: number }> = [];
    const widths: number[] = [];
    const points = pivots.map((point) => ({
      ...point,
      y: inverted ? 550 - point.y : point.y,
    }));
    let x = 0;
    let y = 0;
    const ctx = {
      globalAlpha: 1,
      lineWidth: 1,
      save() {},
      restore() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {
        widths.push(this.lineWidth);
      },
      rect() {},
      clip() {},
      setLineDash() {},
      rotate() {},
      translate(nextX: number, nextY: number) {
        x = nextX;
        y = nextY;
      },
      fillText(label: string, _x: number, top: number) {
        texts.push({ label, x, y: y + top });
      },
      measureText: () => ({ width: 60 }),
    };
    const d: DrawingLine = {
      id: 'hs',
      type: 'path',
      pathPattern: 'head-and-shoulders',
      price: 100,
      color: '#123456',
      width: 3.25,
      textOffsetX: 12,
      textOffsetY: -8,
    };
    const scope = {
      context: ctx,
      horizontalPixelRatio: 2,
      verticalPixelRatio: 2,
      bitmapSize: { width: 1600, height: 1200 },
    } as unknown as BitmapCoordinatesRenderingScope;
    const entry = {
      d,
      state: 'normal' as const,
      x1: 100,
      y1: 400,
      x2: 700,
      y2: 400,
      path: points,
    };
    renderEntry(scope, entry, { accountEquity: 0, priceFormat: String });
    expect(texts.map((text) => text.label)).toEqual([
      'Left Shoulder',
      'Head',
      'Right Shoulder',
    ]);
    expect(widths).toEqual([6.5, 7]);
    texts.forEach((text, index) => {
      const point = points[index * 2 + 1]!;
      expect(text.x).toBe((point.x + 12) * 2);
      if (inverted) {
        expect(text.y).toBeGreaterThan((point.y - 8) * 2);
      } else {
        expect(text.y).toBeLessThan((point.y - 8) * 2);
      }
    });
    texts.length = 0;
    widths.length = 0;
    renderEntry(
      scope,
      { ...entry, d: { ...d, showPatternLabels: false, showNeckline: false } },
      { accountEquity: 0, priceFormat: String },
    );
    expect(texts).toEqual([]);
    expect(widths).toEqual([6.5]);
  },
);
it('keeps vertical neckline anchors finite', () => {
  const points = pivots.map((point) => ({ ...point }));
  points[4]!.x = points[2]!.x;
  expect(patternNeckline(points)).toEqual({ a: points[2], b: points[4] });
});
