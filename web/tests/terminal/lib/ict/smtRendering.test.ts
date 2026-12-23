import { describe, expect, it, vi } from 'vitest';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import { IctPrimitive } from '../../../../src/features/terminal/lib/ict/primitive.ts';
import { normalizeIctAppearance } from '../../../../src/features/terminal/lib/ict/appearance.ts';
import { ICT_DEFAULT_INPUTS } from '../../../../src/features/terminal/lib/ict/settings.ts';

const bars = (highs: number[]) =>
  highs.map((high, i) => ({
    time: 1000 + i * 300,
    open: 100,
    high: 100 + high,
    low: 99,
    close: 100,
    volume: 100,
  }));
const main = bars([1, 2, 5, 3, 2, 1, 2, 6, 3, 2, 1, 2]);
const correlated = bars([1, 2, 7, 3, 2, 1, 2, 3, 6, 3, 2, 1]);
const inputs = {
  ...ICT_DEFAULT_INPUTS,
  showSmt: true,
  smtLookback: 2,
  showSwingLines: false,
  showPDH_L: false,
  showPWH_L: false,
  showPMH_L: false,
  showSessLiqLines: false,
  showAsiaBg: false,
  showLonBg: false,
  showNyBg: false,
  showMidnightOpen: false,
  showNWOG: false,
  showFvg: false,
  showIfvg: false,
};

describe('SMT diagonal rendering', () => {
  it.each([true, false])(
    'places high/low labels on their own configured side (high=%s)',
    (high) => {
      const lower = (source: typeof main) =>
        source.map((bar) => ({ ...bar, high: 110, low: 200 - bar.high }));
      const chartBars = high ? main : lower(main);
      const comparison = high ? correlated : lower(correlated);
      const key = high ? 'smtHigh' : 'smtLow';
      for (const along of [true, false]) {
        for (const position of ['auto', 'above', 'on', 'below'] as const) {
          for (const distance of [0, 12]) {
            const plugin = new IctPrimitive(
              inputs,
              () => ({
                seconds: 300,
                tickSize: 0.01,
                exchangeZone: 'UTC',
                correlated: comparison,
              }),
              () => new Map(),
              normalizeIctAppearance({
                lines: {
                  [key]: {
                    textPosition: position,
                    textAlongLine: along,
                    offsetPx: distance,
                  },
                },
              }),
            );
            plugin.attached({
              chart: {
                timeScale: () => ({
                  logicalToCoordinate: (i: number) => 20 + i * 15,
                  getVisibleLogicalRange: () => ({ from: 0, to: 12 }),
                }),
              },
              series: {
                data: () => chartBars,
                priceToCoordinate: (price: number) => 200 - price,
                subscribeDataChanged: vi.fn(),
                unsubscribeDataChanged: vi.fn(),
              },
              requestUpdate: vi.fn(),
            } as unknown as Parameters<IctPrimitive['attached']>[0]);
            const labels: { text: string; x: number; y: number; baseline: string }[] = [];
            const ctx = {
              globalAlpha: 1,
              lineWidth: 1,
              textBaseline: '',
              save: vi.fn(),
              restore: vi.fn(),
              rect: vi.fn(),
              clip: vi.fn(),
              fillRect: vi.fn(),
              beginPath: vi.fn(),
              moveTo: vi.fn(),
              lineTo: vi.fn(),
              stroke: vi.fn(),
              setLineDash: vi.fn(),
              translate: vi.fn(),
              rotate: vi.fn(),
              fillText(text: string, x: number, y: number) {
                labels.push({ text, x, y, baseline: this.textBaseline });
              },
            };
            plugin
              .paneViews()[0]!
              .renderer()!
              .draw({
                useBitmapCoordinateSpace: (paint: (scope: unknown) => void) =>
                  paint({
                    context: ctx,
                    bitmapSize: { width: 500, height: 500 },
                    horizontalPixelRatio: 2,
                    verticalPixelRatio: 2,
                  }),
              } as unknown as CanvasRenderingTarget2D);
            const side = position === 'auto' ? (high ? 'above' : 'below') : position;
            const dy =
              distance === 0
                ? 0
                : side === 'above'
                  ? -distance
                  : side === 'below'
                    ? distance
                    : 0;
            expect(labels).toEqual([
              {
                text: 'SMT',
                x: along ? 0 : 175,
                y: (along ? dy : (high ? 94.5 : 105.5) + dy) * 2,
                baseline:
                  side === 'above' ? 'bottom' : side === 'below' ? 'top' : 'middle',
              },
            ]);
            plugin.detached();
          }
        }
      }
    },
  );
  it.each([
    [1, 1],
    [1.25, 1.25],
    [2, 2],
    [1383 / 1106, 1.25],
  ])(
    'keeps thin strokes solid and follows the screen angle at DPR %s / %s',
    (hpr, vpr) => {
      for (const width of [0.05, 0.1, 0.25, 0.5, 1]) {
        for (const zoom of [0.5, 2, 10]) {
          for (const along of [true, false]) {
            const priceY = (p: number) => 200 - Math.log(p / 100) * zoom * 100;
            const plugin = new IctPrimitive(
              inputs,
              () => ({ seconds: 300, tickSize: 0.01, exchangeZone: 'UTC', correlated }),
              () => new Map(),
              normalizeIctAppearance({
                lines: { smtHigh: { lineWidth: width, textAlongLine: along } },
              }),
            );
            plugin.attached({
              chart: {
                timeScale: () => ({
                  logicalToCoordinate: (i: number) =>
                    Number.isInteger(i) ? 20 + i * 15 : 0,
                  getVisibleLogicalRange: () => ({ from: 0, to: 12 }),
                }),
              },
              series: {
                data: () => main,
                priceToCoordinate: priceY,
                subscribeDataChanged: vi.fn(),
                unsubscribeDataChanged: vi.fn(),
              },
              requestUpdate: vi.fn(),
            } as unknown as Parameters<IctPrimitive['attached']>[0]);
            const widths: number[] = [];
            let points = 0;
            const ctx = {
              globalAlpha: 1,
              lineWidth: 1,
              save: vi.fn(),
              restore: vi.fn(),
              rect: vi.fn(),
              clip: vi.fn(),
              fillRect: vi.fn(),
              beginPath() {
                points = 0;
              },
              moveTo() {
                points++;
              },
              lineTo() {
                points++;
              },
              setLineDash: vi.fn(),
              translate: vi.fn((_x: number, _y: number) => {}),
              rotate: vi.fn((_angle: number) => {}),
              fillText: vi.fn((_text: string, _x: number, _y: number) => {}),
              stroke() {
                if (points > 1) {
                  widths.push(this.lineWidth);
                }
              },
            };
            plugin
              .paneViews()[0]!
              .renderer()!
              .draw({
                useBitmapCoordinateSpace: (paint: (scope: unknown) => void) =>
                  paint({
                    context: ctx,
                    bitmapSize: { width: 500, height: 500 },
                    horizontalPixelRatio: hpr,
                    verticalPixelRatio: vpr,
                  }),
              } as unknown as CanvasRenderingTarget2D);
            const dx = 75 * hpr;
            const dy = (priceY(106) - priceY(105)) * vpr;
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
              expect(widths).toEqual([physicalWidth]);
            }
            if (along) {
              expect(ctx.rotate.mock.calls[0]![0]).toBeCloseTo(Math.atan2(dy, dx));
              expect(ctx.translate.mock.calls[0]![0]).toBeCloseTo(87.5 * hpr);
              expect(ctx.translate.mock.calls[0]![1]).toBeCloseTo(
                ((priceY(105) + priceY(106)) / 2) * vpr,
              );
              expect(ctx.fillText).toHaveBeenCalledWith('SMT', 0, -5 * vpr);
            } else {
              expect(ctx.rotate).not.toHaveBeenCalled();
              expect(ctx.fillText).toHaveBeenCalledWith(
                'SMT',
                87.5 * hpr,
                (priceY(105.5) - 5) * vpr,
              );
            }
            plugin.detached();
          }
        }
      }
    },
  );
});
