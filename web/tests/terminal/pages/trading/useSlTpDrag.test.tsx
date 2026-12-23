import { fireEvent } from '../../../hero-interactions.ts';
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IChartApi, IPriceLine, ISeriesApi } from 'lightweight-charts';
import {
  useSlTpDrag,
  type SlTpLineEntry,
} from '../../../../src/features/terminal/pages/trading/useSlTpDrag.ts';

afterEach(cleanup);

function fixture() {
  const container = document.createElement('div');
  container.style.cursor = 'crosshair';
  const scroll = {
    mouseWheel: false,
    pressedMouseMove: true,
    horzTouchDrag: true,
    vertTouchDrag: true,
  };
  const original = { ...scroll };
  const chart = {
    options: () => ({ handleScroll: scroll }),
    applyOptions: (options: { handleScroll: object }) =>
      Object.assign(scroll, options.handleScroll),
  } as unknown as IChartApi;
  const series = {
    priceToCoordinate: (price: number) => 300 - (price - 100) * 10,
    coordinateToPrice: (y: number) => 100 + (300 - y) / 10,
  } as unknown as ISeriesApi<'Candlestick'>;
  const line = { applyOptions: vi.fn() } as unknown as IPriceLine;
  const levels = new Map<string, SlTpLineEntry>([
    [
      'position:tp',
      {
        positionId: 'position',
        field: 'takeProfit',
        price: 110,
        line,
        entryPrice: 100,
        quantity: 1,
        side: 'LONG',
      },
    ],
  ]);
  const modify = vi.fn();
  renderHook(() =>
    useSlTpDrag(
      { current: container },
      { current: chart },
      { current: series },
      { current: levels },
      'none',
      modify,
      2,
      { contractSize: 100 },
      1,
    ),
  );

  return { container, scroll, original, modify };
}

describe('realtime bracket drag', () => {
  it('restores a copied scroll configuration even if the chart mutates its own options', () => {
    const test = fixture();
    fireEvent.mouseDown(test.container, { button: 0, clientY: 200 });
    expect(test.scroll.pressedMouseMove).toBe(false);
    fireEvent.mouseMove(test.container, { clientY: 180 });
    fireEvent.mouseUp(window, { clientY: 180 });
    expect(test.scroll).toEqual(test.original);
    expect(test.container.style.cursor).toBe('crosshair');
    expect(test.modify).toHaveBeenCalledWith('position', { takeProfit: 112 });
  });
  it('releases chart interaction on window blur without changing the order', () => {
    const test = fixture();
    fireEvent.mouseDown(test.container, { button: 0, clientY: 200 });
    fireEvent.mouseMove(test.container, { clientY: 180 });
    fireEvent.blur(window);
    expect(test.scroll).toEqual(test.original);
    expect(test.modify).not.toHaveBeenCalled();
  });
});
