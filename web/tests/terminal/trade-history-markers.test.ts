import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { sameInstrument } from '../../src/features/terminal/pages/trading/trade-history-markers/history.ts';
import {
  barAtOrBefore,
  TradeHistoryPrimitive,
} from '../../src/features/terminal/pages/trading/trade-history-markers/primitive.ts';
import {
  setTradeHistoryMarkers,
  useTradeHistoryMarkers,
} from '../../src/features/terminal/pages/trading/trade-history-markers/store.ts';

beforeEach(() => window.sessionStorage.clear());

it('matches broker trade symbols to the chart symbol', () => {
  expect(sameInstrument('XAUUSD', 'XAUUSD.prop')).toBe(true);
  expect(sameInstrument('mt5-abc:XAUUSD', 'xauusdm')).toBe(true);
  expect(sameInstrument('EURUSD', 'EURUSD')).toBe(true);
  expect(sameInstrument('XAUUSD', 'XAUUSDT')).toBe(true);
  expect(sameInstrument('XAUUSD', 'XAUUSDTEST')).toBe(false);
  expect(sameInstrument('EURUSD', 'GBPUSD')).toBe(false);
});

it('snaps deal times to the bar that contains them', () => {
  const times = [100, 160, 220];
  expect(barAtOrBefore(times, 99)).toBe(-1);
  expect(barAtOrBefore(times, 100)).toBe(0);
  expect(barAtOrBefore(times, 219)).toBe(1);
  expect(barAtOrBefore(times, 999)).toBe(2);
});

it('keeps the on-chart toggle in this window session only', () => {
  const { result } = renderHook(useTradeHistoryMarkers);
  expect(result.current).toBe(false);
  act(() => setTradeHistoryMarkers(true));
  expect(result.current).toBe(true);
  expect(window.sessionStorage.getItem('zt.trade-history-markers')).toBe('1');
  expect(window.localStorage.getItem('zt.trade-history-markers')).toBeNull();
  act(() => setTradeHistoryMarkers(false));
  expect(result.current).toBe(false);
});

it('draws entry/exit arrows joined by a dotted line in MT5 colours', () => {
  const layer = new TradeHistoryPrimitive();
  layer.attached({
    series: { priceToCoordinate: (price: number) => 1000 - price },
    chart: { timeScale: () => ({ timeToCoordinate: (time: number) => time / 10 }) },
    requestUpdate: vi.fn(),
  } as never);
  layer.set(
    [
      {
        id: '1',
        long: true,
        entryTime: 130,
        exitTime: 230,
        entryPrice: 500,
        exitPrice: 600,
      },
    ],
    [100, 200, 300],
  );
  const fills: string[] = [];
  const dashes: number[][] = [];
  const moves: [number, number][] = [];
  const context = {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    fill() {
      fills.push(this.fillStyle);
    },
    moveTo: (x: number, y: number) => moves.push([x, y]),
    lineTo: vi.fn(),
    setLineDash: (value: number[]) => dashes.push(value),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
  };
  layer
    .paneViews()[0]!
    .renderer()
    .draw({
      useMediaCoordinateSpace: (draw) =>
        draw({
          context: context as unknown as CanvasRenderingContext2D,
          mediaSize: { width: 800, height: 600 },
        }),
    });
  // Entry at the 100s bar (x 10, price 500 → y 500), exit at the 200s bar.
  expect(moves[0]).toEqual([10, 500]);
  expect(moves).toContainEqual([20, 400]);
  expect(dashes[0]).toEqual([2, 3]);
  expect(context.strokeStyle).toBe('#2962ff');
  // A long trade: blue buy arrow at entry, red sell arrow at exit.
  expect(fills).toEqual(['#2962ff', '#f23645']);
});
