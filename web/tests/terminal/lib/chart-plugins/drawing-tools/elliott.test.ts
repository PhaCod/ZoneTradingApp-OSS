import { fireEvent } from '../../../../hero-interactions.ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {} from '@testing-library/react';
import type { BitmapCoordinatesRenderingScope } from 'fancy-canvas';
import {
  DrawingToolsManager,
  type DrawingToolsManagerOptions,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/manager.ts';
import { ELLIOTT_PATTERNS } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/elliott.ts';
import { renderEntry } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/renderers.ts';
import type {
  DrawingLine,
  ElliottPattern,
} from '../../../../../src/features/terminal/pages/trading/constants.ts';

const preview = vi.hoisted(() => vi.fn());
vi.mock(
  '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/drawings-primitive.ts',
  () => ({
    DrawingsPrimitive: class {
      setIntervalSec() {}
      setAccountEquity() {}
      setAccentColor() {}
      setDrawings() {}
      setPreview = preview;
      setSelected() {}
      setHovered() {}
    },
  }),
);
const managers: DrawingToolsManager[] = [];
afterEach(() => {
  managers.splice(0).forEach((m) => m.destroy());
  document.body.replaceChildren();
  vi.clearAllMocks();
});

function setup() {
  const container = document.createElement('div');
  document.body.append(container);
  container.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect;
  const onAdd = vi.fn();
  const onUpdate = vi.fn();
  const onToolFinished = vi.fn();
  const manager = new DrawingToolsManager({
    container,
    timeframe: '1m',
    intervalSec: 60,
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
    callbacks: { onAdd, onUpdate, onToolFinished, onRemove() {} },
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

  return { manager, container, onAdd, onUpdate, onToolFinished, click, drag };
}

const patterns = Object.keys(ELLIOTT_PATTERNS) as ElliottPattern[];
describe('Elliott Path tools', () => {
  it('allows chart navigation but prevents drawing, dragging and deleting during saved-analysis preview', () => {
    const t = setup();
    t.manager.setTool('elliott-correction');
    t.click(100, 400);
    t.manager.setReadOnly(true);
    [
      [200, 250],
      [300, 350],
      [400, 200],
    ].forEach(([x, y]) => t.click(x!, y!));
    expect(t.onAdd).not.toHaveBeenCalled();
    t.manager.setDrawings([
      { id: 'archived', type: 'horizontal', price: 100, color: '#123456' },
    ]);
    t.manager.setTool('none');
    t.manager.setSelection(['archived']);
    t.drag(150, 400, 20, -20);
    fireEvent.keyDown(window, { key: 'Delete' });
    fireEvent.keyDown(window, { key: 'd', code: 'KeyD', ctrlKey: true });
    expect(t.onUpdate).not.toHaveBeenCalled();
    expect(t.onAdd).not.toHaveBeenCalled();
    t.manager.setReadOnly(false);
    t.manager.setTool('horizontal');
    t.click(300, 350);
    expect(t.onAdd).toHaveBeenCalledOnce();
  });
  it.each(patterns)(
    'applies %s width and X/Y offsets to every pivot label at either pixel ratio',
    (pattern) => {
      for (const ratio of [1, 2]) {
        for (const position of [undefined, 'above', 'middle', 'below'] as const) {
          const text: { label: string; x: number; y: number }[] = [];
          const widths: number[] = [];
          const ctx = {
            globalAlpha: 1,
            lineWidth: 1,
            x: 0,
            y: 0,
            save() {},
            restore() {},
            beginPath() {},
            moveTo() {},
            lineTo() {},
            rect() {},
            clip() {},
            rotate() {},
            stroke() {
              widths.push(this.lineWidth);
            },
            translate(x: number, y: number) {
              this.x = x;
              this.y = y;
            },
            fillText(label: string) {
              text.push({ label, x: this.x, y: this.y });
            },
            measureText: () => ({ width: 10 }),
          };
          const d: DrawingLine = {
            id: 'wave',
            type: 'path',
            elliottPattern: pattern,
            price: 100,
            color: '#123456',
            width: 2.75,
            textOffsetX: 18,
            textOffsetY: -12,
            textPosition: position,
          };
          const points = ELLIOTT_PATTERNS[pattern].labels.map((_, i) => ({
            x: 100 + 60 * i,
            y: i % 2 ? 70 : 200,
          }));
          renderEntry(
            {
              context: ctx,
              horizontalPixelRatio: ratio,
              verticalPixelRatio: ratio,
              bitmapSize: { width: 800 * ratio, height: 400 * ratio },
            } as unknown as BitmapCoordinatesRenderingScope,
            { d, state: 'normal', x1: 100, y1: 200, x2: 400, y2: 70, path: points },
            { accountEquity: 0, priceFormat: String },
          );
          expect(widths).toEqual([2.75 * ratio]);
          expect(text).toEqual(
            ELLIOTT_PATTERNS[pattern].labels.map((label, i) => ({
              label,
              x: (points[i]!.x + 18) * ratio,
              y: (points[i]!.y - 12) * ratio,
            })),
          );
          expect(d.pathPoints).toBeUndefined();
        }
      }
    },
  );
  it.each(patterns)(
    'previews %s without saves and completes only at the required final pivot',
    (pattern) => {
      const t = setup();
      const count = ELLIOTT_PATTERNS[pattern].labels.length;
      t.manager.setTool(`elliott-${pattern}`);
      for (let index = 0; index < count; index++) {
        t.click(100 + index * 70, index % 2 ? 250 : 400);
        if (index < count - 1) {
          expect(t.onAdd).not.toHaveBeenCalled();
        }
      }
      expect(t.onAdd).toHaveBeenCalledOnce();
      expect(t.onToolFinished).toHaveBeenCalledOnce();
      const d = t.onAdd.mock.calls[0]![0] as DrawingLine;
      expect(d).toMatchObject({
        type: 'path',
        elliottPattern: pattern,
        arrowEnd: false,
        createdTf: '1m',
      });
      expect(d.id).not.toBe('path-preview');
      expect(d.pathPoints).toHaveLength(count);
      expect(d.pathPoints?.[count - 1]).toEqual({
        time: 100 + (count - 1) * 70,
        price: count % 2 ? 100 : 250,
      });
      const copy = structuredClone(d);
      t.manager.setSelection([d.id]);
      fireEvent.keyDown(window, { key: 'd', code: 'KeyD', ctrlKey: true });
      const clone = t.onAdd.mock.calls[1]![0] as DrawingLine;
      expect(clone.id).not.toBe(d.id);
      expect(clone.elliottPattern).toBe(pattern);
      expect(clone.pathPoints).toEqual(
        copy.pathPoints?.map((point) => ({ ...point, time: point.time + 180 })),
      );
      expect(d).toEqual(copy);
    },
  );
  it('moves the entire structure and edits one pivot without changing the remaining points', () => {
    const t = setup();
    t.manager.setTool('elliott-correction');
    [
      [100, 400],
      [200, 250],
      [300, 350],
      [400, 200],
    ].forEach(([x, y]) => t.click(x!, y!));
    const original = t.onAdd.mock.calls[0]![0] as DrawingLine;
    t.drag(150, 325, 20, -10);
    const moved = t.onUpdate.mock.calls[0]![0] as DrawingLine;
    expect(moved.pathPoints).toEqual(
      original.pathPoints?.map((point) => ({
        time: point.time + 20,
        price: point.price + 10,
      })),
    );
    t.drag(220, 240, 10, -15);
    const resized = t.onUpdate.mock.calls[1]![0] as DrawingLine;
    expect(resized.pathPoints?.[1]).toEqual({ time: 230, price: 275 });
    expect(resized.pathPoints?.[0]).toEqual(moved.pathPoints?.[0]);
    expect(resized.pathPoints?.[2]).toEqual(moved.pathPoints?.[2]);
  });
  it('supports Backspace correction and Escape cancellation without storing an incomplete wave', () => {
    const t = setup();
    t.manager.setTool('elliott-triangle');
    t.click(100, 400);
    t.click(200, 250);
    fireEvent.keyDown(window, { key: 'Backspace' });
    expect(preview).toHaveBeenLastCalledWith(
      expect.objectContaining({ pathPoints: [{ time: 100, price: 100 }] }),
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(preview).toHaveBeenLastCalledWith(null);
    expect(t.onAdd).not.toHaveBeenCalled();
  });
  it('places a complete wave with touch taps and gives consecutive drawings unique IDs', () => {
    const t = setup();
    for (let wave = 0; wave < 2; wave++) {
      t.manager.setTool('elliott-double-combo');
      for (let index = 0; index < 4; index++) {
        const touch = {
          identifier: 1,
          clientX: 100 + index * 70,
          clientY: index % 2 ? 250 : 400,
        };
        fireEvent.touchStart(t.container, { touches: [touch], changedTouches: [touch] });
        fireEvent.touchEnd(window, { touches: [], changedTouches: [touch] });
        if (index < 3) {
          expect(t.onAdd).toHaveBeenCalledTimes(wave);
        }
      }
    }
    expect(t.onAdd).toHaveBeenCalledTimes(2);
    const first = t.onAdd.mock.calls[0]![0] as DrawingLine;
    const second = t.onAdd.mock.calls[1]![0] as DrawingLine;
    expect(first.id).not.toBe(second.id);
    expect(second.pathPoints).toHaveLength(4);
  });
  it.each(patterns)(
    'renders the exact %s sequence after a JSON round trip',
    (pattern) => {
      const labels: string[] = [];
      const ctx = {
        globalAlpha: 1,
        save() {},
        restore() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        rect() {},
        clip() {},
        translate() {},
        rotate() {},
        fillText: (label: string) => labels.push(label),
        measureText: () => ({ width: 10 }),
      };
      const d: DrawingLine = JSON.parse(
        JSON.stringify({
          id: 'wave',
          type: 'path',
          elliottPattern: pattern,
          price: 100,
          color: '#123456',
          fontSize: 16,
        }),
      );
      const points = ELLIOTT_PATTERNS[pattern].labels.map((_, i) => ({
        x: 100 + 60 * i,
        y: i % 2 ? 70 : 200,
      }));
      const scope = {
        context: ctx,
        horizontalPixelRatio: 1,
        verticalPixelRatio: 1,
        bitmapSize: { width: 800, height: 400 },
      } as unknown as BitmapCoordinatesRenderingScope;
      renderEntry(
        scope,
        { d, state: 'normal', x1: 100, y1: 200, x2: 400, y2: 70, path: points },
        { accountEquity: 0, priceFormat: String },
      );
      expect(labels).toEqual(ELLIOTT_PATTERNS[pattern].labels);
      labels.length = 0;
      renderEntry(
        scope,
        {
          d: { ...d, showWaveLabels: false },
          state: 'normal',
          x1: 100,
          y1: 200,
          x2: 400,
          y2: 70,
          path: points,
        },
        { accountEquity: 0, priceFormat: String },
      );
      expect(labels).toEqual([]);
    },
  );
});
