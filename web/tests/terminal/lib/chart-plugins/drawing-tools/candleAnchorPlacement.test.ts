import { fireEvent } from '../../../../hero-interactions.ts';
import { afterEach, expect, it, vi } from 'vitest';
import {} from '@testing-library/react';
import {
  DrawingToolsManager,
  type DrawingToolsManagerOptions,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/manager.ts';
import type {
  DrawingLine,
  MagnetMode,
} from '../../../../../src/features/terminal/pages/trading/constants.ts';

vi.mock(
  '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/drawings-primitive.ts',
  () => ({
    DrawingsPrimitive: class {
      setIntervalSec() {}
      setAccountEquity() {}
      setAccentColor() {}
      setDrawings() {}
      setPreview() {}
      setSelected() {}
      setHovered() {}
    },
  }),
);
const managers: DrawingToolsManager[] = [];
afterEach(() => {
  managers.splice(0).forEach((m) => m.destroy());
  document.body.replaceChildren();
});
const source = [600, 900, 1200, 1500].map((time) => ({
  time,
  open: 100,
  high: 110,
  low: 90,
  close: 101,
}));

function setup(mode: MagnetMode = 'strong') {
  let data = source;
  const handlers = new Set<(scope: 'full' | 'update') => void>();
  const container = document.createElement('div');
  document.body.append(container);
  container.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect;
  const onAdd = vi.fn();
  const onUpdate = vi.fn();
  const read = vi.fn(() => data);
  const manager = new DrawingToolsManager({
    container,
    timeframe: '5m',
    intervalSec: 300,
    chart: {
      timeScale: () => ({
        width: () => 800,
        height: () => 30,
        coordinateToTime: (x: number) => data[Math.round((x - 100) / 20)]?.time ?? null,
        coordinateToLogical: (x: number) => (x - 100) / 20,
        timeToCoordinate: (time: number) => {
          const i = data.findIndex((bar) => bar.time === time);

          return i < 0 ? null : 100 + i * 20;
        },
        logicalToCoordinate: (n: number) => 100 + n * 20,
      }),
      applyOptions() {},
    },
    series: {
      data: read,
      subscribeDataChanged: (handler: (scope: 'full' | 'update') => void) =>
        handlers.add(handler),
      unsubscribeDataChanged: (handler: (scope: 'full' | 'update') => void) =>
        handlers.delete(handler),
      priceToCoordinate: (p: number) => 500 - p,
      coordinateToPrice: (y: number) => 500 - y,
      priceFormatter: () => ({ format: String }),
      attachPrimitive() {},
      detachPrimitive() {},
    },
    callbacks: { onAdd, onUpdate, onRemove() {}, onToolFinished() {} },
  } as unknown as DrawingToolsManagerOptions);
  managers.push(manager);
  manager.setMagnetMode(mode);
  const click = (x: number, y: number) => {
    fireEvent.mouseDown(container, { clientX: x, clientY: y, button: 0 });
    fireEvent.mouseUp(window, { clientX: x, clientY: y });
  };

  return {
    manager,
    container,
    onAdd,
    onUpdate,
    read,
    click,
    setData: (bars: typeof source) => {
      data = bars;
      for (const handler of handlers) {
        handler('full');
      }
    },
  };
}

it.each(['weak', 'strong', 'none'] as const)(
  'captures OHLC provenance at placement with Magnet %s',
  (mode) => {
    const t = setup(mode);
    t.manager.setTool('trendline');
    t.click(100, 390.5);
    t.click(140, 390.5);
    const d = t.onAdd.mock.calls[0]![0] as DrawingLine;
    const price = mode === 'none' ? 109.5 : 110;
    expect(d).toMatchObject({
      time: 600,
      time2: 1200,
      price,
      price2: price,
      candleAnchors: {
        time: { time: 600, endTime: 900, field: 'high', price, value: 110 },
        time2: { time: 1200, endTime: 1500, field: 'high', price, value: 110 },
      },
    });
    expect(JSON.parse(JSON.stringify(d)).candleAnchors).toEqual(d.candleAnchors);
  },
);
it('selects and drags a reprojected M1 wick, with no automatic storage writes on TF changes', () => {
  const t = setup();
  t.manager.setTool('trendline');
  t.click(100, 390);
  t.click(140, 390);
  const d = structuredClone(t.onAdd.mock.calls[0]![0]) as DrawingLine;
  const data = Array.from({ length: 17 }, (_, i) => ({
    time: 600 + i * 60,
    open: 100,
    high: i === 3 || i === 11 ? 110 : 105,
    low: 90,
    close: 101,
  }));
  t.setData(data);
  t.manager.updateTimeframe('1m', 60);
  t.manager.setMagnetMode('none');
  expect(t.onUpdate).not.toHaveBeenCalled();
  fireEvent.mouseDown(t.container, { clientX: 160, clientY: 390, button: 0 });
  fireEvent.mouseMove(window, { clientX: 180, clientY: 385 });
  fireEvent.mouseUp(window, { clientX: 180, clientY: 385 });
  expect(t.onUpdate).toHaveBeenCalledOnce();
  expect(t.onUpdate.mock.calls[0]![0]).toMatchObject({
    time: 840,
    price: 115,
    time2: d.time2,
    price2: d.price2,
  });
  expect(d.time).toBe(600);
  expect(d.candleAnchors?.time?.time).toBe(600);
});
it('stores per-pivot candle provenance for Elliott paths', () => {
  const t = setup();
  t.manager.setTool('elliott-correction');
  [
    [100, 390],
    [120, 410],
    [140, 390],
    [160, 410],
  ].forEach(([x, y]) => t.click(x!, y!));
  const d = t.onAdd.mock.calls[0]![0] as DrawingLine;
  expect(d.pathPoints?.map((point) => point.candleAnchor?.field)).toEqual([
    'high',
    'low',
    'high',
    'low',
  ]);
  expect(d.pathPoints?.map((point) => point.candleAnchor?.endTime)).toEqual([
    900, 1200, 1500, 1800,
  ]);
});
it('duplicates from the visible fine-TF pivots instead of the original coarse candle opens', () => {
  const t = setup();
  t.manager.setTool('trendline');
  t.click(100, 390);
  t.click(140, 390);
  const d = t.onAdd.mock.calls[0]![0] as DrawingLine;
  t.setData(
    Array.from({ length: 17 }, (_, i) => ({
      time: 600 + i * 60,
      open: 100,
      high: i === 3 || i === 11 ? 110 : 105,
      low: 90,
      close: 101,
    })),
  );
  t.manager.updateTimeframe('1m', 60);
  t.manager.setSelection([d.id]);
  fireEvent.keyDown(window, { key: 'd', code: 'KeyD', ctrlKey: true });
  expect(t.onAdd).toHaveBeenCalledTimes(2);
  expect(t.onAdd.mock.calls[1]![0]).toMatchObject({
    time: 960,
    time2: 1440,
    price: 110,
    price2: 110,
    createdTf: '1m',
  });
  expect(d).toMatchObject({ time: 600, time2: 1200, createdTf: '5m' });
});
it('reuses series data during pointer frames and refreshes it after data changes', () => {
  const t = setup();
  t.manager.setTool('trendline');
  t.click(100, 390);
  t.click(140, 390);
  const d = t.onAdd.mock.calls[0]![0] as DrawingLine;
  const before = t.read.mock.calls.length;
  for (let i = 0; i < 100; i++) {
    t.manager.getResolvedDrawing(d.id);
  }
  expect(t.read).toHaveBeenCalledTimes(before);
  t.setData([...source, { ...source[0]!, time: 1800 }]);
  t.manager.getResolvedDrawing(d.id);
  expect(t.read).toHaveBeenCalledTimes(before + 1);
});
it('keeps copied wave bounds consistent with its resolved pivots when Magnet was off', () => {
  const t = setup('none');
  t.manager.setTool('elliott-correction');
  [
    [100, 390.5],
    [120, 409.5],
    [140, 390.5],
    [160, 409.5],
  ].forEach(([x, y]) => t.click(x!, y!));
  const d = t.onAdd.mock.calls[0]![0] as DrawingLine;
  t.setData(
    Array.from({ length: 22 }, (_, i) => ({
      time: 600 + i * 60,
      open: 100,
      high: i === 3 || i === 11 ? 110 : 105,
      low: i === 6 || i === 17 ? 90 : 95,
      close: 101,
    })),
  );
  t.manager.updateTimeframe('1m', 60);
  t.manager.setSelection([d.id]);
  fireEvent.keyDown(window, { key: 'd', code: 'KeyD', ctrlKey: true });
  const copy = t.onAdd.mock.calls[1]![0] as DrawingLine;
  expect(copy.pathPoints?.map((point) => point.time)).toEqual([960, 1140, 1440, 1800]);
  expect(copy.time).toBe(copy.pathPoints?.[0]?.time);
  expect(copy.time2).toBe(copy.pathPoints?.at(-1)?.time);
});
