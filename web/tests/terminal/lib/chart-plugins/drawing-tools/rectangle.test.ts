import { describe, expect, it, vi } from 'vitest';
import type { BitmapCoordinatesRenderingScope } from 'fancy-canvas';
import type { DrawingLine } from '../../../../../src/features/terminal/pages/trading/constants.ts';
import {
  getRectangleSettings,
  rectanglePreset,
  rectangleTextLines,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/rectangleSettings.ts';
import { renderRectangle } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/rectangleRenderer.ts';
import {
  drawingProjectionPatch,
  drawingProjection,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/drawingProjection.ts';
import {
  resolveEntry,
  type ResolveCtx,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/resolve.ts';
import { hitTest } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/hit-test.ts';

const d: DrawingLine = {
  id: 'rect',
  type: 'rectangle',
  time: 100,
  time2: 160,
  price: 200,
  price2: 100,
  color: '#ff0000',
};
const ctx = (count: number) =>
  ({
    data: Array.from({ length: count }, (_, i) => ({ time: 100 + i * 60 })),
    intervalSec: 60,
    chart: {
      timeScale: () => ({
        timeToCoordinate: (time: number) => (time - 100) / 6 + 50,
        logicalToCoordinate: (index: number) => 50 + index * 10,
        width: () => 500,
      }),
    },
    series: { priceToCoordinate: (p: number) => 300 - p },
  }) as unknown as ResolveCtx;

describe('rectangle and shared projection', () => {
  it('follows append and replay rewind with handles on projected corners without writing the source', () => {
    const drawing = { ...d, ...drawingProjectionPatch(d, true, 2) };
    const before = resolveEntry(drawing, ctx(5), 'selected');
    const after = resolveEntry(drawing, ctx(10), 'selected');
    const rewind = resolveEntry(drawing, ctx(3), 'selected');
    expect(before.projectedRange).toEqual({ x1: 50, x2: 110 });
    expect(after.projectedRange).toEqual({ x1: 50, x2: 160 });
    expect(rewind.projectedRange?.x2).toBe(90);
    expect(hitTest([after], { x: 140, y: 150 })).toEqual({
      id: 'rect',
      region: { kind: 'body' },
    });
    expect(after.x2).toBe(160);
    expect(after.d.time2).toBe(760);
    expect(drawing.time2).toBe(160);
    expect(hitTest([after], { x: 160, y: 200 })?.region).toEqual({
      kind: 'point',
      timeKey: 'time2',
      priceKey: 'price2',
    });
    const off = { ...drawing, ...drawingProjectionPatch(drawing, false) };
    expect(resolveEntry(off, ctx(10), 'normal').projectedRange).toEqual({
      x1: 50,
      x2: 60,
    });
  });
  it.each(['trendline', 'fibonacci', 'fibextension', 'position', 'rectangle'] as const)(
    'preserves style and uses one toggle contract for %s',
    (type) => {
      const drawing = { ...d, type, extendRight: true };
      const on = { ...drawing, ...drawingProjectionPatch(drawing, true, 23) };
      expect(drawingProjection(on)).toEqual({ enabled: true, bars: 23 });
      expect(on.color).toBe(d.color);
      expect(on.time).toBe(d.time);
      expect(drawingProjection({ ...on, ...drawingProjectionPatch(on, false) })).toEqual({
        enabled: false,
        bars: 23,
      });
    },
  );
  it('keeps preset text and anchors independent and wraps words, blank lines and long tokens', () => {
    const preset = rectanglePreset('note', d);
    expect(preset).not.toHaveProperty('text');
    expect(preset).not.toHaveProperty('time');
    expect(
      rectangleTextLines('alpha beta\n\nabcdefgh', 5, (s) => s.length, true),
    ).toEqual(['alpha', 'beta', '', 'abcde', 'fgh']);
    expect(rectangleTextLines('alpha beta', 2, (s) => s.length, false)).toEqual([
      'alpha beta',
    ]);
  });
  it('renders separate fill, border and rich text using the projected bounds', () => {
    const calls: { kind: string; color: unknown; alpha: number; text?: string }[] = [];
    const stack: object[] = [];
    const canvas = {
      globalAlpha: 0.3,
      globalCompositeOperation: 'multiply',
      fillStyle: '',
      strokeStyle: '',
      font: '',
      lineWidth: 1,
      save() {
        stack.push({
          globalAlpha: this.globalAlpha,
          globalCompositeOperation: this.globalCompositeOperation,
          fillStyle: this.fillStyle,
          strokeStyle: this.strokeStyle,
        });
      },
      restore() {
        Object.assign(this, stack.pop());
      },
      fill() {
        calls.push({ kind: 'fill', color: this.fillStyle, alpha: this.globalAlpha });
      },
      stroke() {
        calls.push({ kind: 'stroke', color: this.strokeStyle, alpha: this.globalAlpha });
      },
      fillText(text: string) {
        calls.push({
          kind: 'text',
          text,
          color: this.fillStyle,
          alpha: this.globalAlpha,
        });
      },
      scale: vi.fn(),
      rect: vi.fn(),
      roundRect: vi.fn(),
      clip: vi.fn(),
      setLineDash: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      measureText: (s: string) => ({ width: s.length * 6 }),
    };
    const drawing = {
      ...d,
      fillColor: '#0000ff',
      fillOpacity: 0.6,
      opacity: 0.2,
      text: 'Demand\nHold',
      textColor: '#00ff00',
      bold: true,
      italic: true,
      rectangleSettings: getRectangleSettings(d),
    };
    renderRectangle(
      {
        context: canvas,
        horizontalPixelRatio: 1.25,
        verticalPixelRatio: 1.5,
        bitmapSize: { width: 1000, height: 600 },
      } as unknown as BitmapCoordinatesRenderingScope,
      {
        d: drawing,
        x1: 10,
        x2: 150,
        y1: 10,
        y2: 150,
        projectedRange: { x1: 10, x2: 300 },
        state: 'normal',
      },
    );
    expect(calls[0]).toEqual({ kind: 'fill', color: '#0000ff', alpha: 0.6 });
    expect(calls[1]).toEqual({ kind: 'stroke', color: '#ff0000', alpha: 0.2 });
    expect(calls.filter((c) => c.kind === 'text')).toEqual(
      ['Demand', 'Hold'].map((text) => ({
        kind: 'text',
        text,
        color: '#00ff00',
        alpha: 1,
      })),
    );
    expect(canvas.roundRect).toHaveBeenCalledWith(10, 10, 290, 140, 0);
    expect(canvas.font).toContain('italic bold 12px Arial');
    expect(canvas.globalAlpha).toBe(0.3);
    expect(canvas.globalCompositeOperation).toBe('multiply');
  });

  it.each([
    {
      name: 'centered',
      text: 'Demand',
      expected: [
        [10, 131],
        [179, 300],
      ],
    },
    {
      name: 'left aligned',
      text: 'Demand',
      textAlign: 'left' as const,
      expected: [
        [10, 12],
        [60, 300],
      ],
    },
    {
      name: 'right aligned',
      text: 'Demand',
      textAlign: 'right' as const,
      expected: [
        [10, 250],
        [298, 300],
      ],
    },
    {
      name: 'multiline',
      text: 'Demand\nHold',
      expected: [
        [10, 131],
        [179, 300],
      ],
    },
    {
      name: 'offset',
      text: 'Demand',
      textOffsetX: 30,
      expected: [
        [10, 161],
        [209, 300],
      ],
    },
    {
      name: 'vertically offset away',
      text: 'Demand',
      textOffsetY: 40,
      expected: [[10, 300]],
    },
    {
      name: 'above the rectangle',
      text: 'Demand',
      textPlacement: 'above' as const,
      expected: [[10, 300]],
    },
    {
      name: 'outside horizontally',
      text: 'Demand',
      textOffsetX: 400,
      expected: [[10, 300]],
    },
    {
      name: 'covering the full line',
      text: 'Demand',
      fontSize: 96,
      textScale: 100,
      expected: [],
    },
    { name: 'without text', text: '', expected: [[10, 300]] },
  ])('keeps the CE line clear of $name text without an opaque background', (test) => {
    const segments: number[][] = [];
    const stack: object[] = [];
    let start: number[] = [];
    let end: number[] = [];
    const canvas = {
      globalAlpha: 1,
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
      save() {
        stack.push({
          globalAlpha: this.globalAlpha,
          strokeStyle: this.strokeStyle,
          lineWidth: this.lineWidth,
        });
      },
      restore() {
        Object.assign(this, stack.pop());
      },
      moveTo(x: number, y: number) {
        start = [x, y];
      },
      lineTo(x: number, y: number) {
        end = [x, y];
      },
      stroke() {
        if (this.strokeStyle === '#00ff00') {
          expect(start[1]).toBe(80);
          expect(end[1]).toBe(80);
          expect(this.globalAlpha).toBe(0.4);
          segments.push([start[0]!, end[0]!]);
        }
      },
      measureText: (text: string) => ({ width: text.length * (test.textScale ?? 6) }),
      scale: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      roundRect: vi.fn(),
      clip: vi.fn(),
      setLineDash: vi.fn(),
      fillText: vi.fn(),
    };
    const drawing = {
      ...d,
      text: test.text,
      textAlign: test.textAlign,
      textOffsetX: test.textOffsetX,
      textOffsetY: test.textOffsetY,
      fontSize: test.fontSize,
      textBg: false,
      opacity: 0.4,
      rectangleSettings: {
        ...getRectangleSettings(d),
        showFill: false,
        showBorder: false,
        showCenterLine: true,
        centerLineColor: '#00ff00',
        wrapText: false,
        textPlacement: test.textPlacement ?? ('inside' as const),
      },
    };
    renderRectangle(
      {
        context: canvas,
        horizontalPixelRatio: 1.25,
        verticalPixelRatio: 1.5,
        bitmapSize: { width: 1000, height: 600 },
      } as unknown as BitmapCoordinatesRenderingScope,
      {
        d: drawing,
        x1: 150,
        x2: 10,
        y1: 150,
        y2: 10,
        projectedRange: { x1: 10, x2: 300 },
        state: 'normal',
      },
    );
    expect(segments).toEqual(test.expected);
  });
});
