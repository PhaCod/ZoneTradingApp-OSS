import { describe, expect, it } from 'vitest';
import {
  buildFootprintWindow,
  footprintWindowRange,
  footprintWindowStep,
  placeFootprintWindow,
} from '../../../../src/features/terminal/lib/footprint/window.ts';

const area = { width: 200, height: 150, areaWidth: 1000, areaHeight: 600 };

describe('footprint window panel placement', () => {
  it('opens right of the hovered candle without covering it', () => {
    const place = placeFootprintWindow({ ...area, x: 300, y: 300, candleHalfWidth: 5 });
    expect(place).toEqual({ left: 317, top: 225, side: 'right' });
    expect(place.left).toBeGreaterThan(300 + 5);
  });
  it('flips left near the right edge and stays inside the chart', () => {
    const place = placeFootprintWindow({ ...area, x: 900, y: 20, candleHalfWidth: 5 });
    expect(place.side).toBe('left');
    expect(place.left + area.width).toBeLessThanOrEqual(900 - 5);
    expect(place.top).toBe(4);
    const bottom = placeFootprintWindow({ ...area, x: 100, y: 590, candleHalfWidth: 5 });
    expect(bottom.side).toBe('right');
    expect(bottom.top + area.height).toBeLessThanOrEqual(600 - 4);
  });
  it('uses the wider side and clamps when neither side has room', () => {
    const tight = { width: 300, height: 100, areaWidth: 400, areaHeight: 300 };
    const right = placeFootprintWindow({ ...tight, x: 120, y: 150, candleHalfWidth: 4 });
    expect(right.side).toBe('right');
    expect(right.left + 300).toBeLessThanOrEqual(396);
    const left = placeFootprintWindow({ ...tight, x: 290, y: 150, candleHalfWidth: 4 });
    expect(left.side).toBe('left');
    expect(left.left).toBe(4);
  });
});

describe('footprint window model', () => {
  const bars = [100, 101, 102].map((base, i) => ({
    time: 1000 + i * 60,
    open: base,
    high: base + 2,
    low: base - 1,
    close: base + 1,
  }));
  const profile = (time: number, rows: [number, number, number][]) => ({
    time,
    from: time * 1000,
    to: time * 1000 + 60000,
    step: 0.5,
    source: 'trades' as const,
    count: rows.length,
    rows: rows.map(([price, sell, buy]) => ({ price, sell, buy, neutral: 0 })),
  });

  it('clamps the neighbourhood and sizes rows to fit the largest range', () => {
    expect(footprintWindowRange(1, 4, 3)).toEqual({ from: 0, to: 2 });
    expect(footprintWindowRange(10, 3, 100)).toEqual({ from: 7, to: 13 });
    expect(footprintWindowStep(0.5, bars, 8)).toBe(0.5);
    expect(footprintWindowStep(0.1, bars, 8)).toBe(0.5);
  });
  it('builds delta columns centred on the hovered price with POC and max-delta badges', () => {
    const profiles = new Map([
      [
        1060,
        profile(1060, [
          [100.5, 10, 30],
          [101, 50, 60],
          [101.5, 90, 5],
        ]),
      ],
    ]);
    const model = buildFootprintWindow({
      bars,
      hovered: 1,
      price: 101.2,
      profiles,
      baseStep: 0.5,
      rows: 9,
    });
    expect(model.time).toBe(1060);
    expect(model.prices).toEqual([103, 102.5, 102, 101.5, 101, 100.5, 100, 99.5, 99]);
    expect(model.columns.map((column) => [column.hovered, column.loaded])).toEqual([
      [false, false],
      [true, true],
      [false, false],
    ]);
    const hovered = model.columns[1]!;
    expect(hovered.cells.map((cell) => cell?.delta ?? null)).toEqual([
      null,
      null,
      null,
      -85,
      10,
      20,
      null,
      null,
      null,
    ]);
    expect(hovered.cells[3]).toMatchObject({ poc: false, maxDelta: true });
    expect(hovered.cells[4]).toMatchObject({ poc: true, maxDelta: false });
    expect(hovered.delta).toBe(-55);
    expect(hovered.share).toBeCloseTo(55 / 245);
    // Candle 100..103 covers rows 103 → 100; candle 99..102 rows 102 → 99.
    expect(hovered.range).toEqual([0, 6]);
    expect(model.columns[0]!.range).toEqual([2, 8]);
    // A hovered price far above the candle keeps the ladder on its range.
    const above = buildFootprintWindow({
      bars,
      hovered: 1,
      price: 140,
      profiles,
      baseStep: 0.5,
      rows: 9,
    });
    expect(above.price).toBe(140);
    expect(above.prices[4]).toBe(103);
  });
  it('zooms rows and marks the mini candle body and wick', () => {
    expect(footprintWindowStep(0.1, bars, 8, 2)).toBeLessThan(
      footprintWindowStep(0.1, bars, 8),
    );
    expect(footprintWindowStep(0.1, bars, 8, 0.5)).toBeGreaterThan(
      footprintWindowStep(0.1, bars, 8),
    );
    const model = buildFootprintWindow({
      bars,
      hovered: 1,
      price: 101.2,
      profiles: new Map(),
      baseStep: 0.5,
      rows: 9,
    });
    for (const column of model.columns) {
      const bar = bars.find((item) => item.time === column.time)!;
      model.prices.forEach((low, row) => {
        const mark = column.candle[row];
        const inside = low <= bar.high && low + model.step > bar.low;
        expect(mark != null).toBe(inside);
        if (mark === 'body') {
          expect(low).toBeLessThanOrEqual(Math.max(bar.open, bar.close));
        }
      });
      expect(column.rising).toBe(bar.close >= bar.open);
    }
  });
});
