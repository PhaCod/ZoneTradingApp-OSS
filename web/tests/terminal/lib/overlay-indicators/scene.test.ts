import { describe, expect, it, vi } from 'vitest';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type { IChartApi } from 'lightweight-charts';
import {
  logicalX,
  ScenePrimitive,
} from '../../../../src/features/terminal/lib/overlay-indicators/scene.ts';

describe('native indicator coordinates', () => {
  it("shows only the hovered signal's details without rebuilding the scene", () => {
    const build = vi.fn(() => ({
      boxes: [],
      lines: [],
      texts: [
        { x: 10, y: 30, text: 'TP1 A', hoverId: 'a', color: '#000000', size: 10 },
        { x: 20, y: 30, text: 'TP1 B', hoverId: 'b', color: '#000000', size: 10 },
        { x: 10, y: 50, text: '▲', color: '#000000', size: 10 },
      ],
    }));
    const primitive = new ScenePrimitive(() => [], build);
    const update = vi.fn();
    primitive.attached({
      chart: { timeScale: () => ({ logicalToCoordinate: (i: number) => i }) },
      series: {
        priceToCoordinate: (p: number) => p,
        subscribeDataChanged: vi.fn(),
        unsubscribeDataChanged: vi.fn(),
      },
      requestUpdate: update,
    } as unknown as Parameters<ScenePrimitive['attached']>[0]);
    const fillText = vi.fn();
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      fillText,
    };
    const draw = () => {
      fillText.mockClear();
      primitive
        .paneViews()[0]!
        .renderer()!
        .draw({
          useBitmapCoordinateSpace: (paint: (scope: unknown) => void) =>
            paint({
              context: ctx,
              bitmapSize: { width: 500, height: 500 },
              horizontalPixelRatio: 1,
              verticalPixelRatio: 1,
            }),
        } as unknown as CanvasRenderingTarget2D);

      return fillText.mock.calls.map((call) => call[0]);
    };
    expect(draw()).toEqual(['▲']);
    primitive.setHoveredId('a');
    expect(draw()).toEqual(['TP1 A', '▲']);
    primitive.setHoveredId('b');
    expect(draw()).toEqual(['TP1 B', '▲']);
    primitive.setHoveredId(null);
    expect(draw()).toEqual(['▲']);
    expect(build).toHaveBeenCalledOnce();
    primitive.detached();
  });
  it('separates histogram geometry above candles from zones, levels and signals below candles', () => {
    const calls: string[] = [];
    const primitive = new ScenePrimitive(
      () => [],
      () => ({
        boxes: [
          {
            layer: 'profile',
            left: 0,
            right: 20,
            top: 40,
            bottom: 20,
            color: '#0066ffff',
          },
          { left: 0, right: 20, top: 40, bottom: 20, color: '#eeeeee' },
        ],
        lines: [
          { x1: 0, x2: 20, y1: 30, y2: 30, color: '#111111' },
          { layer: 'profile', x1: 0, x2: 20, y1: 30, y2: 30, color: '#0066ff' },
        ],
        texts: [
          { x: 10, y: 30, text: 'POC', color: '#000000', size: 10 },
          { x: 10, y: 30, text: '▲', color: '#ff0000', size: 12, behindBoxes: true },
        ],
      }),
    );
    primitive.attached({
      chart: { timeScale: () => ({ logicalToCoordinate: (i: number) => i * 10 }) },
      series: {
        priceToCoordinate: (p: number) => p,
        subscribeDataChanged: vi.fn(),
        unsubscribeDataChanged: vi.fn(),
      },
      requestUpdate: vi.fn(),
    } as unknown as Parameters<ScenePrimitive['attached']>[0]);
    expect(primitive.paneViews().map((v) => v.zOrder!())).toEqual(['bottom', 'normal']);
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      setLineDash: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      fillStyle: '',
      strokeStyle: '',
      fillText: (text: string) => calls.push(text),
      fillRect() {
        calls.push(this.fillStyle);
      },
      stroke() {
        calls.push(this.strokeStyle);
      },
    };
    const target = {
      useBitmapCoordinateSpace: (paint: (scope: unknown) => void) =>
        paint({
          context: ctx,
          bitmapSize: { width: 500, height: 500 },
          horizontalPixelRatio: 1.25,
          verticalPixelRatio: 1.5,
        }),
    } as unknown as CanvasRenderingTarget2D;
    primitive.paneViews()[0]!.renderer()!.draw(target);
    expect(calls).toEqual(['▲', '#eeeeee', '#111111', 'POC']);
    calls.length = 0;
    primitive.paneViews()[1]!.renderer()!.draw(target);
    expect(calls).toEqual(['#0066ffff', '#0066ff']);
    primitive.detached();
  });
  it('interpolates fractional logical positions instead of passing them to the chart', () => {
    const coordinate = vi.fn((index: number) => {
      expect(Number.isInteger(index)).toBe(true);

      return index * 10;
    });
    expect(
      logicalX(
        {
          timeScale: () => ({ logicalToCoordinate: coordinate }),
        } as unknown as IChartApi,
        10.25,
      ),
    ).toBe(102.5);
  });
  it('keeps recent-bar scenes aligned after deep history loads and redraws at the current price scale', () => {
    let offset = 5000;
    let zoom = 1;
    const logical = vi.fn((index: number) => index * 10);
    const build = vi.fn(() => ({
      boxes: [],
      lines: [{ x1: 1, x2: 2, y1: 20, y2: 20, color: '#000000', width: 0.01 }],
      texts: [{ x: 2, y: 20, text: 'POC', color: '#000000', size: 6, offsetY: 7 }],
    }));
    const primitive = new ScenePrimitive(
      () => [],
      build,
      () => offset,
    );
    primitive.attached({
      chart: { timeScale: () => ({ logicalToCoordinate: logical }) },
      series: {
        priceToCoordinate: (price: number) => price * zoom,
        subscribeDataChanged: vi.fn(),
        unsubscribeDataChanged: vi.fn(),
      },
      requestUpdate: vi.fn(),
    } as unknown as Parameters<ScenePrimitive['attached']>[0]);
    const moveTo = vi.fn();
    const fillText = vi.fn();
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      setLineDash: vi.fn(),
      moveTo,
      lineTo: vi.fn(),
      stroke: vi.fn(),
      fillText,
      lineWidth: 0,
    };
    const draw = () =>
      primitive
        .paneViews()[0]!
        .renderer()!
        .draw({
          useBitmapCoordinateSpace: (paint: (scope: unknown) => void) =>
            paint({
              context: ctx,
              bitmapSize: { width: 100000, height: 500 },
              horizontalPixelRatio: 1.25,
              verticalPixelRatio: 1.5,
            }),
        } as unknown as CanvasRenderingTarget2D);
    draw();
    expect(moveTo).toHaveBeenLastCalledWith(50010 * 1.25, 30.5);
    expect(fillText).toHaveBeenLastCalledWith('POC', 50020 * 1.25, 40.5);
    expect(ctx.lineWidth).toBe(1);
    offset = 6000;
    zoom = 2;
    primitive.updateAllViews();
    draw();
    expect(moveTo).toHaveBeenLastCalledWith(60010 * 1.25, 60.5);
    expect(fillText).toHaveBeenLastCalledWith('POC', 60020 * 1.25, 70.5);
    expect(ctx.lineWidth).toBe(1);
    expect(build).toHaveBeenCalledTimes(1);
    primitive.detached();
  });
  it('pins to the pane edges during pan, zoom and resize and centers multiline padded tags', () => {
    let pan = 0;
    let zoom = 1;
    let width = 800;
    const build = vi.fn(() => ({
      boxes: [
        {
          left: -168,
          right: -8,
          top: 40,
          bottom: 20,
          color: '#00ff00',
          xSpace: 'pane-right' as const,
        },
        {
          left: 8,
          right: 168,
          top: 40,
          bottom: 20,
          color: '#00ff00',
          xSpace: 'pane-left' as const,
        },
      ],
      lines: [],
      texts: [
        {
          x: -180,
          y: 30,
          text: 'HIGH 20% VOL\nSecond row',
          color: '#000000',
          size: 10,
          align: 'right' as const,
          background: '#ffffff',
          paddingX: 6,
          paddingY: 3,
          radius: 3,
          xSpace: 'pane-right' as const,
        },
      ],
    }));
    const primitive = new ScenePrimitive(() => [], build);
    primitive.attached({
      chart: {
        timeScale: () => ({ logicalToCoordinate: (i: number) => (i - pan) * zoom }),
      },
      series: {
        priceToCoordinate: (p: number) => p,
        subscribeDataChanged: vi.fn(),
        unsubscribeDataChanged: vi.fn(),
      },
      requestUpdate: vi.fn(),
    } as unknown as Parameters<ScenePrimitive['attached']>[0]);
    const fillRect = vi.fn();
    const roundRect = vi.fn();
    const fillText = vi.fn();
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      fill: vi.fn(),
      fillRect,
      roundRect,
      fillText,
      measureText: (s: string) => ({ width: s.length * 5 }),
    };
    const draw = () =>
      primitive
        .paneViews()[0]!
        .renderer()!
        .draw({
          useBitmapCoordinateSpace: (paint: (scope: unknown) => void) =>
            paint({
              context: ctx,
              bitmapSize: { width, height: 500 },
              horizontalPixelRatio: 1,
              verticalPixelRatio: 1,
            }),
        } as unknown as CanvasRenderingTarget2D);
    draw();
    expect(fillRect).toHaveBeenNthCalledWith(1, 632, 20, 160, 20);
    expect(fillRect).toHaveBeenNthCalledWith(2, 8, 20, 160, 20);
    expect(roundRect).toHaveBeenLastCalledWith(548, 14.5, 72, 31, 3);
    expect(fillText).toHaveBeenNthCalledWith(1, 'HIGH 20% VOL', 584, 23.75);
    expect(fillText).toHaveBeenNthCalledWith(2, 'Second row', 584, 36.25);
    pan = 100;
    zoom = 3;
    width = 1000;
    primitive.updateAllViews();
    draw();
    expect(fillRect).toHaveBeenNthCalledWith(3, 832, 20, 160, 20);
    expect(fillRect).toHaveBeenNthCalledWith(4, 8, 20, 160, 20);
    expect(build).toHaveBeenCalledTimes(1);
    primitive.detached();
  });
});
