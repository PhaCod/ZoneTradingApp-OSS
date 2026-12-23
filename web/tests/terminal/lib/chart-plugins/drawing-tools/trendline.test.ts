import { describe, expect, it, vi } from 'vitest';
import type { BitmapCoordinatesRenderingScope } from 'fancy-canvas';
import type { DrawingLine } from '../../../../../src/features/terminal/pages/trading/constants.ts';
import {
  resolveEntry,
  type ResolveCtx,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/resolve.ts';
import { hitTest } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/hit-test.ts';
import { renderEntry } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/renderers.ts';

const drawing: DrawingLine = {
  id: 'trend',
  type: 'trendline',
  time: 100,
  time2: 160,
  price: 200,
  price2: 190,
  color: '#ff0000',
  extendFromCurrent: true,
};

function context(times: number[]): ResolveCtx {
  return {
    data: times.map((time) => ({ time })),
    intervalSec: 60,
    chart: {
      timeScale: () => ({
        timeToCoordinate: (time: number) => {
          const index = times.indexOf(time);

          return index < 0 ? null : index * 10;
        },
        logicalToCoordinate: (n: number) => n * 10,
        width: () => 500,
      }),
    },
    series: { priceToCoordinate: (price: number) => 300 - price },
  } as unknown as ResolveCtx;
}

describe('trendline following the current candle', () => {
  it.each([
    'horizontal',
    'vertical',
    'arrow',
    'channel',
    'ellipse',
    'triangle',
    'path',
  ] as const)(
    'renders configurable text on %s with a gap only for centered line labels',
    (type) => {
      for (const position of ['above', 'middle', 'below'] as const) {
        const texts: unknown[] = [];
        const ctx = {
          globalAlpha: 1,
          fillStyle: '',
          font: '',
          save: vi.fn(),
          restore: vi.fn(),
          beginPath: vi.fn(),
          closePath: vi.fn(),
          fill: vi.fn(),
          ellipse: vi.fn(),
          rect: vi.fn(),
          clip: vi.fn(),
          moveTo: vi.fn(),
          lineTo: vi.fn(),
          stroke: vi.fn(),
          fillRect: vi.fn(),
          setLineDash: vi.fn(),
          translate: vi.fn(),
          rotate: vi.fn(),
          fillText(text: string) {
            texts.push({ text, color: this.fillStyle, font: this.font });
          },
          measureText: () => ({ width: 80 }),
        };
        renderEntry(
          {
            context: ctx,
            horizontalPixelRatio: 1,
            verticalPixelRatio: 1,
            bitmapSize: { width: 500, height: 200 },
          } as unknown as BitmapCoordinatesRenderingScope,
          {
            d: {
              ...drawing,
              type,
              text: 'NWOG',
              textColor: '#123456',
              fontSize: 18,
              textPosition: position,
            },
            state: 'normal',
            x1: 20,
            y1: 90,
            x2: 400,
            y2: 110,
            y3: 150,
            path: [
              { x: 20, y: 90 },
              { x: 400, y: 110 },
            ],
          },
          { accountEquity: 0, priceFormat: String },
        );
        expect(texts).toEqual([{ text: 'NWOG', color: '#123456', font: '18px Arial' }]);
        if (
          ['horizontal', 'vertical', 'arrow', 'channel'].includes(type) &&
          position === 'middle'
        ) {
          expect(ctx.clip).toHaveBeenCalledWith('evenodd');
        } else {
          expect(ctx.clip).not.toHaveBeenCalled();
        }
      }
    },
  );
  it.each(['above', 'middle', 'below'] as const)(
    'only cuts the stroke for vertically centered text (position=%s)',
    (position) => {
      const ctx = {
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(),
        setLineDash: vi.fn(),
        translate: vi.fn(),
        rotate: vi.fn(),
        fillText: vi.fn(),
        measureText: () => ({ width: 80 }),
      };
      renderEntry(
        {
          context: ctx,
          horizontalPixelRatio: 1,
          verticalPixelRatio: 1,
          bitmapSize: { width: 500, height: 200 },
        } as unknown as BitmapCoordinatesRenderingScope,
        {
          d: {
            ...drawing,
            text: 'NWOG.L',
            textAlign: 'right',
            textPosition: position,
            textOffsetY: position === 'above' ? 4 : position === 'below' ? -4 : 0,
          },
          state: 'normal',
          x1: 20,
          y1: 90,
          x2: 400,
          y2: 90,
        },
        { accountEquity: 0, priceFormat: String },
      );
      if (position === 'middle') {
        expect(ctx.clip).toHaveBeenCalledWith('evenodd');
      } else {
        expect(ctx.clip).not.toHaveBeenCalled();
      }
      expect(ctx.fillText).toHaveBeenCalled();
    },
  );
  it.each([
    [1, 1],
    [1.25, 1.25],
    [2, 2],
    [1.25, 1.5],
  ])('uses solid physical hairlines and upright labels at DPR %s / %s', (hpr, vpr) => {
    for (const width of [0.05, 0.1, 0.25, 0.5, 1]) {
      for (const reverse of [false, true]) {
        for (const along of [undefined, true, false]) {
          const a = { x: 10.1, y: 70.2 };
          const b = { x: 90.4, y: 20.3 };
          const first = reverse ? b : a;
          const last = reverse ? a : b;
          const widths: number[] = [];
          const ctx = {
            globalAlpha: 1,
            lineWidth: 1,
            save: vi.fn(),
            restore: vi.fn(),
            beginPath: vi.fn(),
            rect: vi.fn(),
            clip: vi.fn(),
            moveTo: vi.fn(),
            lineTo: vi.fn(),
            fillRect: vi.fn(),
            setLineDash: vi.fn(),
            translate: vi.fn(),
            rotate: vi.fn((_angle: number) => {}),
            fillText: vi.fn(),
            measureText: () => ({ width: 20 }),
            stroke() {
              widths.push(this.lineWidth);
            },
          };
          renderEntry(
            {
              context: ctx,
              bitmapSize: { width: 200, height: 200 },
              horizontalPixelRatio: hpr,
              verticalPixelRatio: vpr,
            } as unknown as BitmapCoordinatesRenderingScope,
            {
              d: { ...drawing, width, text: 'NWOG', textAlongLine: along },
              state: 'normal',
              x1: first.x,
              y1: first.y,
              x2: last.x,
              y2: last.y,
            },
            { accountEquity: 0, priceFormat: String },
          );
          const dx = (b.x - a.x) * hpr;
          const dy = (b.y - a.y) * vpr;
          const physicalWidth = Math.max(
            1,
            Math.round(
              (width * hpr * vpr * Math.hypot(dx / hpr, dy / vpr)) / Math.hypot(dx, dy),
            ),
          );
          if (physicalWidth === 1) {
            expect(widths).toEqual([]);
            expect(ctx.fillRect).toHaveBeenCalled();
          } else {
            expect(widths[0]).toBe(physicalWidth);
            expect(ctx.moveTo).toHaveBeenCalledWith(first.x * hpr, first.y * vpr);
          }
          if (along === false) {
            expect(ctx.rotate).not.toHaveBeenCalled();
          } else {
            expect(ctx.rotate.mock.calls[0]![0]).toBeCloseTo(Math.atan2(dy, dx));
          }
        }
      }
    }
  });
  it.each([1, 1.25, 1.5, 2, 3])(
    'keeps thin horizontal/vertical lines opaque and sharp at DPR %s',
    (ratio) => {
      for (const width of [0.1, 0.25, 0.5, 0.75, 1]) {
        for (const vertical of [false, true]) {
          const strokes: { alpha: number; color: string; width: number }[] = [];
          const canvas = {
            globalAlpha: 1,
            strokeStyle: '',
            lineWidth: 1,
            save: vi.fn(),
            restore: vi.fn(),
            beginPath: vi.fn(),
            moveTo: vi.fn((_x: number, _y: number) => {}),
            lineTo: vi.fn(),
            stroke() {
              strokes.push({
                alpha: this.globalAlpha,
                color: this.strokeStyle,
                width: this.lineWidth,
              });
            },
          };
          renderEntry(
            {
              context: canvas,
              horizontalPixelRatio: ratio,
              verticalPixelRatio: ratio,
            } as unknown as BitmapCoordinatesRenderingScope,
            {
              d: { ...drawing, width, color: '#000000' },
              state: 'normal',
              x1: 10,
              x2: vertical ? 10 : 80,
              y1: 20,
              y2: vertical ? 80 : 20,
            },
            { accountEquity: 0, priceFormat: String },
          );
          const physicalWidth = Math.max(1, Math.round(width * ratio));
          expect(strokes[0]).toEqual({
            alpha: 1,
            color: '#000000',
            width: physicalWidth,
          });
          const point = canvas.moveTo.mock.calls[0]!;
          const cross = point[vertical ? 0 : 1] as number;
          expect(cross % 1).toBe(physicalWidth % 2 ? 0.5 : 0);
        }
      }
    },
  );
  it('tracks append and replay rewind with 15 actual bars, preserving anchors and slope across a weekend', () => {
    const times = [100, 160, 220, 280, 259480];
    const original = { ...drawing };
    const before = resolveEntry(drawing, context(times.slice(0, 4)), 'normal');
    const after = resolveEntry(drawing, context(times), 'normal');
    const rewound = resolveEntry(drawing, context(times.slice(0, 2)), 'normal');
    expect(before.seg).toEqual({ x1: 0, y1: 100, x2: 180, y2: 280 });
    expect(after.seg).toEqual({ x1: 0, y1: 100, x2: 190, y2: 290 });
    expect(rewound.seg).toEqual({ x1: 0, y1: 100, x2: 160, y2: 260 });
    expect(hitTest([after], { x: 180, y: 280 })).toEqual({
      id: 'trend',
      region: { kind: 'body' },
    });
    expect(drawing).toEqual(original);
  });
  it('supports reversed anchors, custom bar counts, disabling follow and the existing infinite extension', () => {
    const ctx = context([100, 160, 220, 280]);
    const reversed = {
      ...drawing,
      time: 160,
      time2: 100,
      price: 190,
      price2: 200,
      extendBars: 2,
    };
    expect(resolveEntry(reversed, ctx, 'normal').seg).toEqual({
      x1: 0,
      y1: 100,
      x2: 50,
      y2: 150,
    });
    expect(
      resolveEntry({ ...reversed, extendFromCurrent: false }, ctx, 'normal').seg,
    ).toEqual({ x1: 0, y1: 100, x2: 10, y2: 110 });
    expect(
      resolveEntry(
        { ...reversed, extendFromCurrent: false, extendRight: true },
        ctx,
        'normal',
      ).seg?.x2,
    ).toBe(500);
  });
  it('renders rich multiline labels independently of the line color and line opacity', () => {
    const strokes: unknown[] = [];
    const texts: unknown[] = [];
    const stack: Record<string, unknown>[] = [];
    const canvas = {
      globalAlpha: 1,
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: '',
      textBaseline: '',
      save() {
        stack.push({
          globalAlpha: this.globalAlpha,
          strokeStyle: this.strokeStyle,
          fillStyle: this.fillStyle,
          font: this.font,
        });
      },
      restore() {
        Object.assign(this, stack.pop());
      },
      stroke() {
        strokes.push({
          color: this.strokeStyle,
          alpha: this.globalAlpha,
          width: this.lineWidth,
        });
      },
      fillText(text: string) {
        texts.push({
          text,
          color: this.fillStyle,
          font: this.font,
          alpha: this.globalAlpha,
        });
      },
      setLineDash: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      measureText: () => ({ width: 40 }),
    };
    const entry = resolveEntry(
      {
        ...drawing,
        width: 0.25,
        opacity: 0.5,
        lineStyle: 'dash-dot',
        text: 'Liquidity\nSweep',
        fontSize: 8.5,
        fontFamily: 'serif',
        textColor: '#0000ff',
        bold: true,
        italic: true,
        underline: true,
        textAlongLine: true,
        textAlign: 'right',
        textPosition: 'below',
        textBg: true,
        textBorder: true,
      },
      context([100, 160, 220]),
      'normal',
    );
    renderEntry(
      {
        context: canvas,
        horizontalPixelRatio: 2,
        verticalPixelRatio: 2,
        bitmapSize: { width: 1000, height: 600 },
      } as unknown as BitmapCoordinatesRenderingScope,
      entry,
      { accountEquity: 0, priceFormat: String },
    );
    expect(strokes).toEqual([]);
    expect(canvas.fillRect).toHaveBeenCalled();
    expect(texts).toEqual(
      ['Liquidity', 'Sweep'].map((text) => ({
        text,
        color: '#0000ff',
        font: 'italic bold 17px serif',
        alpha: 1,
      })),
    );
    expect(canvas.rotate).toHaveBeenCalledWith(Math.PI / 4);
    expect(canvas.translate).toHaveBeenCalledWith(340, 540);
    expect(canvas.strokeRect).toHaveBeenCalled();
  });
});
