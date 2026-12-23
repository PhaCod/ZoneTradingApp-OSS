import { describe, expect, it, vi } from 'vitest';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import { BubblePrimitive } from '../../../src/features/market-studies/components/bubble-chart/BubblePrimitive.ts';

describe('liquidity bubble chart renderer', () => {
  it.each([1, 1.25, 2])(
    'anchors circles to time and price, preserves pixel diameter and draws no source blocks at DPR %s',
    (ratio) => {
      const native = new BubblePrimitive();
      const update = vi.fn();
      let spacing = 20;
      let priceScale = 10;
      const ctx = {
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        ellipse: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        fillText: vi.fn(),
      };
      native.attached({
        chart: {
          timeScale: () => ({ logicalToCoordinate: (index: number) => index * spacing }),
        },
        series: {
          priceToCoordinate: (price: number) => price * priceScale,
          subscribeDataChanged: vi.fn(),
          unsubscribeDataChanged: vi.fn(),
        },
        requestUpdate: update,
      } as unknown as Parameters<BubblePrimitive['attached']>[0]);
      native.setData(
        [
          {
            index: 2,
            time: 100,
            price: 5,
            direction: 1,
            volume: 1200,
            normalized: 1,
            sourceId: 1,
          },
        ],
        {
          sensitivity: 1,
          scale: 1,
          opacity: 0.7,
          showVolume: true,
          up: '#00aa88',
          down: '#ff4466',
        },
        3,
      );
      const draw = () =>
        native
          .paneViews()[0]!
          .renderer()!
          .draw({
            useBitmapCoordinateSpace: (paint: (scope: unknown) => void) =>
              paint({
                context: ctx,
                horizontalPixelRatio: ratio,
                verticalPixelRatio: ratio,
                bitmapSize: { width: 600 * ratio, height: 400 * ratio },
              }),
          } as unknown as CanvasRenderingTarget2D);
      draw();
      expect(ctx.ellipse).toHaveBeenLastCalledWith(
        100 * ratio,
        50 * ratio,
        14 * ratio,
        14 * ratio,
        0,
        0,
        Math.PI * 2,
      );
      expect(ctx.rect).toHaveBeenCalledTimes(1); // Only the pane clip; never OB/BRK rectangles.
      expect(ctx.fillText).toHaveBeenCalledWith('1.2K', 100 * ratio, 76 * ratio);
      spacing = 30;
      priceScale = 20;
      draw();
      expect(ctx.ellipse).toHaveBeenLastCalledWith(
        150 * ratio,
        100 * ratio,
        14 * ratio,
        14 * ratio,
        0,
        0,
        Math.PI * 2,
      );
      expect(update).toHaveBeenCalled();
      ctx.fillText.mockClear();
      native.setData(
        [
          {
            index: 2,
            time: 100,
            price: 5,
            direction: 1,
            volume: 1200,
            normalized: 1,
            sourceId: 1,
          },
        ],
        {
          sensitivity: 1,
          scale: 1,
          opacity: 0.7,
          showVolume: false,
          up: '#00aa88',
          down: '#ff4466',
        },
        3,
      );
      draw();
      expect(ctx.fillText).not.toHaveBeenCalled();
      expect(ctx.ellipse).toHaveBeenCalledTimes(3);
      native.detached();
    },
  );
});
