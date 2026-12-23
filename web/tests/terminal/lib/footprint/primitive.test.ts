import { describe, expect, it, vi } from 'vitest';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import { FootprintPrimitive } from '../../../../src/features/terminal/lib/footprint/primitive.ts';
import { DEFAULT_FOOTPRINT_SETTINGS } from '../../../../src/features/terminal/lib/footprint/settings.ts';

// The plain footprint look these rendering assertions were written for.
const PLAIN = {
  ...DEFAULT_FOOTPRINT_SETTINGS,
  mode: 'auto' as const,
  heatmap: false,
  deltaBar: false,
  highlights: false,
  header: false,
};

describe('footprint rendering', () => {
  it('reuses OHLC snapshots and skips identical profile/style updates until actual data changes', () => {
    const data = [{ time: 1000, open: 10, close: 11, high: 12, low: 8 }];
    const read = vi.fn(() => data);
    const requestUpdate = vi.fn();
    let changed = () => {};
    const colors = {
      up: '#ffffff',
      down: '#000000',
      text: '#444444',
      background: '#ffffff',
      dark: false,
    };
    const native = new FootprintPrimitive(1, 1, colors, PLAIN);
    native.attached({
      chart: {
        timeScale: () => ({
          getVisibleLogicalRange: () => ({ from: 0, to: 0 }),
          logicalToCoordinate: () => 80,
          options: () => ({ barSpacing: 90 }),
        }),
      },
      series: {
        data: read,
        priceToCoordinate: (p: number) => 400 - p * 20,
        subscribeDataChanged: (callback: () => void) => {
          changed = callback;
        },
        unsubscribeDataChanged: vi.fn(),
      },
      requestUpdate,
    } as unknown as Parameters<FootprintPrimitive['attached']>[0]);
    const profiles: Parameters<typeof native.setProfiles>[0] = [];
    native.setProfiles(profiles, 1, 1, colors, PLAIN);
    requestUpdate.mockClear();
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      fillRect: vi.fn(),
    };
    const paint = () =>
      native
        .paneViews()[1]!
        .renderer()!
        .draw({
          useBitmapCoordinateSpace: (draw: (scope: unknown) => void) =>
            draw({
              context: ctx,
              bitmapSize: { width: 500, height: 400 },
              horizontalPixelRatio: 1,
              verticalPixelRatio: 1,
            }),
        } as unknown as CanvasRenderingTarget2D);
    paint();
    paint();
    native.setProfiles(profiles, 1, 1, { ...colors }, PLAIN);
    expect(read).toHaveBeenCalledTimes(1);
    expect(requestUpdate).not.toHaveBeenCalled();
    changed();
    paint();
    expect(read).toHaveBeenCalledTimes(2);
    native.detached();
  });
  it.each([1, 1.25, 2])(
    'preserves configured body/border colors and border/wick visibility at DPR %s',
    (ratio) => {
      for (const close of [9, 10, 11]) {
        for (const loaded of [false, true]) {
          const data = [{ time: 1000, open: 10, high: 12, low: 8, close }];
          const colors = {
            up: '#ffffff',
            down: '#eeeeee',
            borderUp: '#123456',
            borderDown: '#654321',
            showBorders: true,
            showWicks: true,
            text: '#333333',
            background: '#ffffff',
            dark: false,
          };
          const native = new FootprintPrimitive(1, 1, colors, PLAIN);
          native.attached({
            chart: {
              timeScale: () => ({
                getVisibleLogicalRange: () => ({ from: 0, to: 0 }),
                logicalToCoordinate: () => 80,
                options: () => ({ barSpacing: 90 }),
              }),
            },
            series: {
              data: () => data,
              priceToCoordinate: (p: number) => 400 - p * 20,
              subscribeDataChanged: vi.fn(),
              unsubscribeDataChanged: vi.fn(),
            },
            requestUpdate: vi.fn(),
          } as unknown as Parameters<FootprintPrimitive['attached']>[0]);
          const profiles = loaded
            ? [
                {
                  time: 1000,
                  from: 1000000,
                  to: 1100000,
                  step: 1,
                  source: 'trades' as const,
                  count: 2,
                  rows: [{ price: 9, sell: 2, buy: 8, neutral: 0 }],
                },
              ]
            : [];
          const quads: { color: string; x: number; y: number; w: number; h: number }[] =
            [];
          const events: string[] = [];
          const ctx = {
            globalAlpha: 1,
            fillStyle: '',
            save: vi.fn(),
            restore: vi.fn(),
            beginPath: vi.fn(),
            rect: vi.fn(),
            clip: vi.fn(),
            strokeRect() {
              events.push('poc');
            },
            fillText: vi.fn(),
            fillRect(x: number, y: number, w: number, h: number) {
              quads.push({ color: this.fillStyle, x, y, w, h });
              events.push(this.fillStyle);
            },
          };
          const paint = () =>
            native
              .paneViews()[1]!
              .renderer()!
              .draw({
                useBitmapCoordinateSpace: (draw: (scope: unknown) => void) =>
                  draw({
                    context: ctx,
                    bitmapSize: { width: 500, height: 500 },
                    horizontalPixelRatio: ratio,
                    verticalPixelRatio: ratio,
                  }),
              } as unknown as CanvasRenderingTarget2D);
          native.setProfiles(profiles, 1, 1, colors, PLAIN);
          paint();
          const border = close >= 10 ? colors.borderUp : colors.borderDown;
          const fill = close >= 10 ? colors.up : colors.down;
          expect(quads.some((q) => q.color === fill)).toBe(true);
          expect(quads.at(-1)?.color).toBe(border);
          expect(
            quads
              .filter((q) => q.color === border)
              .every((q) => [q.x, q.y, q.w, q.h].every(Number.isInteger)),
          ).toBe(true);
          if (loaded) {
            expect(events.lastIndexOf(border)).toBeGreaterThan(events.indexOf('poc'));
          }
          quads.length = 0;
          native.setProfiles(
            [],
            1,
            1,
            {
              ...colors,
              showBorders: false,
              showWicks: false,
            },
            PLAIN,
          );
          paint();
          expect(quads).toHaveLength(1);
          expect(quads[0]?.color).toBe(fill);
          quads.length = 0;
          native.setProfiles([], 1, 1, { ...colors, showWicks: false }, PLAIN);
          paint();
          const top = Math.round((400 - Math.max(10, close) * 20) * ratio);
          const height = Math.max(
            1,
            Math.round(ratio),
            Math.round((400 - Math.min(10, close) * 20) * ratio) - top,
          );
          expect(quads.every((q) => q.y >= top && q.y + q.h <= top + height)).toBe(true);
          native.detached();
        }
      }
    },
  );
  it('renders price-level pairs, POC, total and signed delta without changing chart data', () => {
    let spacing = 90;
    const data = [{ time: 1000, open: 10, high: 12, low: 10, close: 11 }];
    const series = {
      data: () => data,
      priceToCoordinate: (p: number) => 400 - p * 20,
      subscribeDataChanged: vi.fn(),
      unsubscribeDataChanged: vi.fn(),
    };
    const native = new FootprintPrimitive(
      1,
      1,
      {
        up: '#00aa00',
        down: '#aa0000',
        text: '#999999',
        background: '#ffffff',
        dark: false,
      },
      PLAIN,
    );
    native.attached({
      chart: {
        timeScale: () => ({
          getVisibleLogicalRange: () => ({ from: 0, to: 0 }),
          logicalToCoordinate: () => 80,
          options: () => ({ barSpacing: spacing }),
        }),
      },
      series,
      requestUpdate: vi.fn(),
    } as unknown as Parameters<FootprintPrimitive['attached']>[0]);
    native.setProfiles(
      [
        {
          time: 1000,
          from: 1000000,
          to: 1100000,
          step: 1,
          source: 'trades',
          count: 4,
          rows: [
            { price: 10, sell: 2, buy: 8, neutral: 0 },
            { price: 11, sell: 6, buy: 2, neutral: 0 },
          ],
        },
      ],
      1,
      1,
      {
        up: '#00aa00',
        down: '#aa0000',
        text: '#999999',
        background: '#ffffff',
        dark: false,
      },
      PLAIN,
    );
    const text: string[] = [];
    const ctx = {
      globalAlpha: 1,
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      ellipse: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillText: (value: string) => text.push(value),
    };
    let paneWidth = 800;
    const paint = () =>
      native
        .paneViews()[1]!
        .renderer()!
        .draw({
          useBitmapCoordinateSpace: (draw: (scope: unknown) => void) =>
            draw({
              context: ctx,
              bitmapSize: { width: paneWidth, height: 400 },
              horizontalPixelRatio: 1,
              verticalPixelRatio: 1,
            }),
        } as unknown as CanvasRenderingTarget2D);
    paint();
    expect(text).toEqual(['2', '8', '6', '2', 'V 18', 'Δ +2']);
    expect(ctx.strokeRect).toHaveBeenCalledTimes(1);
    expect(native.paneViews()[1]!.zOrder!()).toBe('normal');
    expect(native.paneViews()[0]!.zOrder!()).toBe('bottom');
    expect(series.data()).toBe(data);
    text.length = 0;
    spacing = 30;
    paint();
    expect(text).toEqual(['+6', '-4', 'V 18', 'Δ +2']);
    text.length = 0;
    spacing = 12;
    paint();
    // Too narrow for readable numbers: cells keep their fills, text is hidden.
    expect(text).toEqual([]);
    expect(ctx.ellipse).not.toHaveBeenCalled();
    expect(series.data()).toBe(data);
    text.length = 0;
    spacing = 30;
    paint();
    expect(text).toEqual(['+6', '-4', 'V 18', 'Δ +2']);
    text.length = 0;
    spacing = 90;
    paneWidth = 400;
    paint();
    expect(text).toEqual(['+6', '-4', 'V 18', 'Δ +2']);
    text.length = 0;
    paneWidth = 800;
    paint();
    expect(text).toEqual(['2', '8', '6', '2', 'V 18', 'Δ +2']);
    native.detached();
  });
  it.each([1, 1.25, 2])(
    'keeps compact delta columns and totals without bubble geometry at DPR %s',
    (ratio) => {
      const data = [
        { time: 1000, open: 9, close: 11, high: 12, low: 8 },
        { time: 2000, open: 11, close: 9, high: 12, low: 8 },
      ];
      const colors = {
        up: '#ffffff',
        down: '#000000',
        borderUp: '#222222',
        borderDown: '#222222',
        text: '#ffffff',
        background: '#ffffff',
        dark: false,
      };
      const native = new FootprintPrimitive(1, 1, colors, PLAIN);
      native.attached({
        chart: {
          timeScale: () => ({
            getVisibleLogicalRange: () => ({ from: 0, to: 1 }),
            logicalToCoordinate: (i: number) => 80 + i * 24,
            options: () => ({ barSpacing: 24 }),
          }),
        },
        series: {
          data: () => data,
          priceToCoordinate: (p: number) => 400 - p * 20,
          subscribeDataChanged: vi.fn(),
          unsubscribeDataChanged: vi.fn(),
        },
        requestUpdate: vi.fn(),
      } as unknown as Parameters<FootprintPrimitive['attached']>[0]);
      native.setProfiles(
        data.map((bar, i) => ({
          time: bar.time,
          from: bar.time * 1000,
          to: bar.time * 1000 + 1000,
          step: 1,
          source: 'trades',
          count: 4,
          rows: i
            ? [
                { price: 10, sell: 10, buy: 2, neutral: 0 },
                { price: 11, sell: 5, buy: 5, neutral: 0 },
              ]
            : [
                { price: 10, sell: 2, buy: 8, neutral: 0 },
                { price: 11, sell: 6, buy: 2, neutral: 0 },
              ],
        })),
        1,
        1,
        colors,
        PLAIN,
      );
      const events: string[] = [];
      const labels: { text: string; x: number; y: number }[] = [];
      const fills: string[] = [];
      const ctx = {
        globalAlpha: 1,
        fillStyle: '',
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        fillRect() {
          events.push('candle');
        },
        strokeRect: vi.fn(),
        ellipse: vi.fn((..._args: number[]) => {
          events.push('bubble');
        }),
        fill() {
          fills.push(this.fillStyle);
        },
        stroke: vi.fn(),
        measureText: (text: string) => ({ width: text.length * 6 * ratio }),
        strokeText: vi.fn(),
        fillText: (text: string, x: number, y: number) => labels.push({ text, x, y }),
      };
      native
        .paneViews()[1]!
        .renderer()!
        .draw({
          useBitmapCoordinateSpace: (draw: (scope: unknown) => void) =>
            draw({
              context: ctx,
              bitmapSize: { width: 500 * ratio, height: 400 * ratio },
              horizontalPixelRatio: ratio,
              verticalPixelRatio: ratio,
            }),
        } as unknown as CanvasRenderingTarget2D);
      expect(ctx.ellipse).not.toHaveBeenCalled();
      expect(events).toContain('candle');
      expect(labels.map((label) => label.text)).toEqual([
        '+6',
        '-4',
        'V 18',
        'Δ +2',
        '-8',
        '0',
        'V 22',
        'Δ -8',
      ]);
      native.detached();
    },
  );
});
