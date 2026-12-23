import { describe, expect, it, vi } from 'vitest';
import {
  drawSmoothHairline,
  strokeWidthPixels,
} from '../../../../src/features/terminal/lib/chart-plugins/strokePixels.ts';

describe('device-pixel stroke widths', () => {
  it('keeps existing full-pixel hairlines and opts drawing widths into subpixels', () => {
    expect(strokeWidthPixels(0.5, 1)).toBe(1);
    expect(strokeWidthPixels(0.5, 1, true)).toBe(0.5);
    expect(strokeWidthPixels(0.5, 2, true)).toBe(1);
    expect(strokeWidthPixels(1, 1)).toBe(1);
  });
});

function paint(
  a: { x: number; y: number },
  b: { x: number; y: number },
  bounds = { width: 100, height: 100 },
  dash: number[] = [],
) {
  const pixels = new Set<string>();
  const coverage = new Map<string, number>();
  const ctx = {
    strokeStyle: '#c2185b',
    fillStyle: '',
    globalAlpha: 0.6,
    fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
      expect([x, y, w, h].every(Number.isInteger)).toBe(true);
      for (let row = y; row < y + h; row++) {
        for (let col = x; col < x + w; col++) {
          expect(pixels.has(`${col},${row}`)).toBe(false); // No doubled opacity.
          pixels.add(`${col},${row}`);
          coverage.set(`${col},${row}`, ctx.globalAlpha);
        }
      }
    }),
  };
  expect(
    drawSmoothHairline(ctx as unknown as CanvasRenderingContext2D, a, b, 1, bounds, dash),
  ).toBe(true);
  expect(ctx.fillStyle).toBe('#c2185b');
  expect(ctx.globalAlpha).toBe(0.6);
  const corePixels = new Set(
    [...coverage].filter(([, alpha]) => alpha === 0.6).map(([pixel]) => pixel),
  );
  for (const alpha of coverage.values()) {
    if (alpha !== 0.6) {
      expect(alpha).toBeLessThanOrEqual(0.6 * 0.35);
    }
  }

  return { pixels, corePixels, coverage, ctx };
}

describe('smooth diagonal hairlines', () => {
  it.each([
    [10.2, 20.1, 90.3, 30.5],
    [20.1, 10.2, 30.5, 90.3],
    [90.3, 20.1, 10.2, 30.5],
    [20.1, 90.3, 30.5, 10.2],
  ])(
    'keeps one solid core pixel and only one light edge per major-axis step (%s,%s → %s,%s)',
    (x1, y1, x2, y2) => {
      const a = { x: x1, y: y1 };
      const b = { x: x2, y: y2 };
      const { pixels, corePixels } = paint(a, b);
      const horizontal = Math.abs(x2 - x1) >= Math.abs(y2 - y1);
      const columns = new Set(
        [...corePixels].map((pixel) => pixel.split(',')[horizontal ? 0 : 1]),
      );
      expect(columns.size).toBe(corePixels.size);
      expect(corePixels.size).toBe(81);
      expect(pixels.size).toBeGreaterThan(corePixels.size);
      expect(pixels.size).toBeLessThanOrEqual(corePixels.size * 2);
      expect(paint(b, a).corePixels).toEqual(corePixels);
    },
  );
  it('clips huge offscreen segments to the viewport without changing dash phase', () => {
    const a = { x: -1e9, y: -1e9 + 10 };
    const b = { x: 1e9, y: 1e9 + 10 };
    const { pixels, corePixels, ctx } = paint(
      a,
      b,
      { width: 100, height: 100 },
      [6, 3, 1, 3],
    );
    expect(corePixels.size).toBeGreaterThan(0);
    expect(corePixels.size).toBeLessThan(90);
    expect(ctx.fillRect.mock.calls.length).toBeLessThanOrEqual(200);
    for (const pixel of pixels) {
      const [x, y] = pixel.split(',').map(Number);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThan(100);
    }
    const large = paint(
      { x: -30, y: 10 },
      { x: 90, y: 70 },
      { width: 100, height: 100 },
      [6, 3],
    );
    const crop = paint(
      { x: -30, y: 10 },
      { x: 90, y: 70 },
      { width: 50, height: 100 },
      [6, 3],
    );
    expect(crop.pixels).toEqual(
      new Set([...large.pixels].filter((pixel) => Number(pixel.split(',')[0]) < 50)),
    );
  });
  it('softens the visible jump across a pixel boundary without reducing core color or opacity', () => {
    const center = (y: number) => {
      const { coverage } = paint({ x: 0, y }, { x: 20, y: y + 0.02 });
      let weight = 0;
      let total = 0;
      for (const [pixel, alpha] of coverage) {
        const [x, row] = pixel.split(',').map(Number);
        if (x === 10) {
          weight += alpha;
          total += (row! + 0.5) * alpha;
        }
      }

      return total / weight;
    };
    expect(center(20 - 0.0105 + 0.0001) - center(20 - 0.0105 - 0.0001)).toBeLessThan(0.5);
  });
  it('batches shallow runs and keeps thick / axis-aligned strokes on their existing path', () => {
    const { ctx } = paint({ x: 0, y: 10 }, { x: 99, y: 11 });
    expect(ctx.fillRect.mock.calls.length).toBeLessThan(75);
    expect(
      drawSmoothHairline(
        ctx as unknown as CanvasRenderingContext2D,
        { x: 0, y: 0 },
        { x: 90, y: 90 },
        2,
        { width: 100, height: 100 },
      ),
    ).toBe(false);
    expect(
      drawSmoothHairline(
        ctx as unknown as CanvasRenderingContext2D,
        { x: 0, y: 10 },
        { x: 90, y: 10 },
        1,
        { width: 100, height: 100 },
      ),
    ).toBe(false);
  });
});
