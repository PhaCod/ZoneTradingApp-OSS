import { describe, expect, it, vi } from 'vitest';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import { IctPrimitive } from '../../../../src/features/terminal/lib/ict/primitive.ts';
import { normalizeIctAppearance } from '../../../../src/features/terminal/lib/ict/appearance.ts';
import { ICT_DEFAULT_INPUTS } from '../../../../src/features/terminal/lib/ict/settings.ts';

describe('ICT hairlines', () => {
  it.each([false, true])(
    'keeps the entire ICT zone and volume rows below candles (inverted=%s)',
    (inverted) => {
      const plugin = new IctPrimitive(
        {
          ...ICT_DEFAULT_INPUTS,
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
          showFvg: true,
          showIfvg: true,
          showMidline: false,
          showPocLine: false,
          fvgShowVolAsText: false,
          fvgText: '',
          ifvgText: '',
          enableFvgVp: true,
          vpOpacity: 100,
          bullFvgColor: '#12345610',
          bearIfvgColor: '#12345610',
        },
        () => ({ seconds: 300, tickSize: 0.1, exchangeZone: 'UTC' }),
        () =>
          new Map([
            [0, 100],
            [300, 100],
            [600, 100],
            [900, 100],
          ]),
      );
      const bars = [
        { time: 0, open: 9, high: 10, low: 8, close: 9 },
        { time: 300, open: 12, high: 13, low: 9, close: 12 },
        { time: 600, open: 13, high: 14, low: 12, close: 13 },
      ];
      if (inverted) {
        bars.push({ time: 900, open: 9, high: 13, low: 8, close: 9 });
      }
      plugin.attached({
        chart: {
          timeScale: () => ({
            logicalToCoordinate: (i: number) => i * 10,
            getVisibleLogicalRange: () => ({ from: 0, to: 3 }),
          }),
        },
        series: {
          data: () => bars,
          priceToCoordinate: (p: number) => 100 - p,
          subscribeDataChanged: vi.fn(),
          unsubscribeDataChanged: vi.fn(),
        },
        requestUpdate: vi.fn(),
      } as unknown as Parameters<IctPrimitive['attached']>[0]);
      const views = plugin.paneViews();
      expect(views.map((v) => v.zOrder!())).toEqual(['bottom']);
      const colors: string[] = [];
      const ctx = {
        fillStyle: '',
        globalAlpha: 1,
        save: vi.fn(),
        restore: vi.fn(),
        scale: vi.fn(),
        roundRect: vi.fn(),
        fill() {
          colors.push(
            this.fillStyle +
              Math.round(this.globalAlpha * 255)
                .toString(16)
                .padStart(2, '0'),
          );
        },
        beginPath: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        setLineDash: vi.fn(),
        fillRect() {
          colors.push(this.fillStyle);
        },
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(),
      };
      const target = {
        useBitmapCoordinateSpace: (paint: (scope: unknown) => void) =>
          paint({
            context: ctx,
            bitmapSize: { width: 500, height: 500 },
            horizontalPixelRatio: 1,
            verticalPixelRatio: 1,
          }),
      } as unknown as CanvasRenderingTarget2D;
      views[0]!.renderer()!.draw(target);
      expect(colors).toContain('#12345610');
      expect(colors).toContain('#123456ff');
      plugin.detached();
    },
  );
  it('keeps shared and per-line text offsets in CSS pixels while zooming price without reattaching', () => {
    for (const tickSize of [0.01, 1]) {
      let zoom = 1;
      const vpr = 1.25;
      const hpr = 1383 / 1106;
      const priceToCoordinate = (price: number) => 100.2 - (price - 80) * zoom;
      const plugin = new IctPrimitive(
        {
          ...ICT_DEFAULT_INPUTS,
          showSwingLines: false,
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
          htfHighOffsetTicks: 12,
          htfLowOffsetTicks: -8,
        },
        () => ({ seconds: 300, tickSize, exchangeZone: 'UTC' }),
        () => new Map(),
        normalizeIctAppearance({
          base: { offsetY: 4 },
          lines: { pdl: { offsetPx: -6 } },
        }),
      );
      plugin.attached({
        chart: {
          timeScale: () => ({
            logicalToCoordinate: (i: number) => 20 + i * 80,
            getVisibleLogicalRange: () => ({ from: 0, to: 2 }),
          }),
        },
        series: {
          data: () => [
            { time: 1792929600, open: 80, high: 100, low: 60, close: 80 },
            { time: 1793016000, open: 80, high: 90, low: 70, close: 80 },
          ],
          priceToCoordinate,
          subscribeDataChanged: vi.fn(),
          unsubscribeDataChanged: vi.fn(),
        },
        requestUpdate: vi.fn(),
      } as unknown as Parameters<IctPrimitive['attached']>[0]);
      for (const nextZoom of [0.5, 1, 4]) {
        zoom = nextZoom;
        const labels: { text: string; y: number }[] = [];
        const ctx = {
          save: vi.fn(),
          restore: vi.fn(),
          beginPath: vi.fn(),
          moveTo: vi.fn(),
          lineTo: vi.fn(),
          stroke: vi.fn(),
          rect: vi.fn(),
          clip: vi.fn(),
          setLineDash: vi.fn(),
          fillText: (text: string, _x: number, y: number) =>
            labels.push({ text: text.trim(), y }),
        };
        plugin
          .paneViews()[0]!
          .renderer()!
          .draw({
            useBitmapCoordinateSpace: (draw: (scope: unknown) => void) =>
              draw({
                context: ctx,
                bitmapSize: { width: 300 * hpr, height: 200 * vpr },
                horizontalPixelRatio: hpr,
                verticalPixelRatio: vpr,
              }),
          } as unknown as CanvasRenderingTarget2D);
        expect(
          labels.find((label) => label.text === 'PDH')!.y / vpr - priceToCoordinate(100),
        ).toBeCloseTo(-8);
        expect(
          labels.find((label) => label.text === 'PDL')!.y / vpr - priceToCoordinate(60),
        ).toBeCloseTo(10);
      }
      plugin.detached();
    }
  });
  it.each([
    [1, 1],
    [1.25, 1.25],
    [1.5, 1.5],
    [2, 2],
    [3, 3],
    [1383 / 1106, 1.25],
    [1.25, 805 / 645],
  ])('keeps lines sharp at pixel ratios X=%s Y=%s across price zoom', (hpr, vpr) => {
    for (const width of [0.01, 0.1, 0.25, 0.5, 0.75, 1, 1.5]) {
      for (const zoom of [0.5, 1, 2, 4]) {
        const plugin = new IctPrimitive(
          {
            ...ICT_DEFAULT_INPUTS,
            showSwingLines: false,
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
            showEMA1: true,
          },
          () => ({ seconds: 300, tickSize: 0.01, exchangeZone: 'UTC' }),
          () => new Map(),
          normalizeIctAppearance({
            base: { lineWidth: width, lineColor: '#000000', showText: false },
          }),
        );
        const chart = {
          timeScale: () => ({
            logicalToCoordinate: (i: number) => 20 + i * 80,
            getVisibleLogicalRange: () => ({ from: 0, to: 2 }),
          }),
        };
        const series = {
          data: () => [
            { time: 1792929600, open: 80, high: 100, low: 60, close: 80 },
            { time: 1793016000, open: 80, high: 90, low: 70, close: 80 },
          ],
          priceToCoordinate: (price: number) => 100.2 - (price - 80) * zoom,
          subscribeDataChanged: vi.fn(),
          unsubscribeDataChanged: vi.fn(),
        };
        plugin.attached({
          chart,
          series,
          requestUpdate: vi.fn(),
        } as unknown as Parameters<IctPrimitive['attached']>[0]);
        const strokes: { color: string; alpha: number; width: number; ys: number[] }[] =
          [];
        const stack: object[] = [];
        let ys: number[] = [];
        const ctx = {
          globalAlpha: 1,
          strokeStyle: '',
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
          beginPath() {
            ys = [];
          },
          moveTo(_x: number, y: number) {
            ys.push(y);
          },
          lineTo(_x: number, y: number) {
            ys.push(y);
          },
          stroke() {
            if (ys.length > 1) {
              strokes.push({
                color: this.strokeStyle,
                alpha: this.globalAlpha,
                width: this.lineWidth,
                ys: [...ys],
              });
            }
          },
          rect: vi.fn(),
          clip: vi.fn(),
          setLineDash: vi.fn(),
        };
        plugin
          .paneViews()[0]!
          .renderer()!
          .draw({
            useBitmapCoordinateSpace: (draw: (scope: unknown) => void) =>
              draw({
                context: ctx,
                bitmapSize: { width: 300 * hpr, height: 200 * vpr },
                horizontalPixelRatio: hpr,
                verticalPixelRatio: vpr,
              }),
          } as unknown as CanvasRenderingTarget2D);
        expect(strokes).toHaveLength(3); // PDH, PDL and EMA 1.
        const pixels = Math.max(1, Math.round(width * vpr));
        for (const stroke of strokes) {
          expect(stroke).toMatchObject({ color: '#000000', alpha: 1, width: pixels });
          for (const y of stroke.ys) {
            expect(y - (pixels % 2 ? 0.5 : 0)).toBeCloseTo(
              Math.round(y - (pixels % 2 ? 0.5 : 0)),
            );
          }
        }
        plugin.detached();
      }
    }
  });
});
