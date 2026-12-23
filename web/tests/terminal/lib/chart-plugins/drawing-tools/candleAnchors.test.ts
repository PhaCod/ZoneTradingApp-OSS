import { expect, it, vi } from 'vitest';
import type { Time } from 'lightweight-charts';
import type {
  CandleAnchor,
  DrawingLine,
  DrawingPoint,
} from '../../../../../src/features/terminal/pages/trading/constants.ts';
import {
  resolveCandleAnchorTime,
  type AnchorBar,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/candleAnchors.ts';
import {
  resolveEntry,
  type ResolveCtx,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/resolve.ts';

const bar = (time: number, high = 105, low = 95) => ({
  time: time as Time,
  open: 100,
  high,
  low,
  close: 101,
});
const minutes = Array.from({ length: 16 }, (_, i) =>
  bar(600 + i * 60, i === 3 || i === 11 ? 110 : 105, i === 7 ? 90 : 95),
);
const eql: DrawingLine = {
  id: 'eql',
  type: 'trendline',
  createdTf: '5m',
  time: 600,
  price: 110,
  time2: 1200,
  price2: 110,
  color: '#000',
  text: 'EQL',
};
const attachment = (
  time: number,
  field: CandleAnchor['field'],
  price: number,
): CandleAnchor => ({ time, endTime: time + 300, price, value: price, field });

function context(data: readonly AnchorBar[], intervalSec: number): ResolveCtx {
  return {
    data,
    intervalSec,
    anchorCache: new Map(),
    chart: {
      timeScale: () => ({
        width: () => 900,
        timeToCoordinate: (time: number) => {
          const i = data.findIndex((bar) => Number(bar.time) === time);

          return i < 0 ? null : 20 + i * 10;
        },
        logicalToCoordinate: (index: number) =>
          Number.isInteger(index) ? 20 + index * 10 : 0,
      }),
    },
    series: {
      priceToCoordinate: (price: number) => 500 - price,
      coordinateToPrice: (y: number) => 500 - y,
      priceFormatter: () => ({ format: String }),
    },
  } as unknown as ResolveCtx;
}

it('keeps EQL on both actual M1 wicks and centres its anchors on the containing M15 candles', () => {
  for (const annotated of [false, true]) {
    const d: DrawingLine = {
      ...eql,
      ...(annotated
        ? {
            candleAnchors: {
              time: attachment(600, 'high', 110),
              time2: attachment(1200, 'high', 110),
            },
          }
        : {}),
    };
    const saved = structuredClone(d);
    const m1 = resolveEntry(d, context(minutes, 60), 'selected');
    expect(m1).toMatchObject({
      x1: 50,
      x2: 130,
      y1: 390,
      y2: 390,
      d: { time: 600, time2: 1200 },
    });
    const m15 = resolveEntry(
      d,
      context([bar(0, 115), bar(900, 110), bar(1800)], 900),
      'normal',
    );
    expect(m15).toMatchObject({ x1: 20, x2: 30, y1: 390, y2: 390 });
    // The first M15 candle has a higher high. Preserve the user's EQL price.
    expect(m15.d.price).toBe(110);
    expect(d).toEqual(saved);
  }
});
it('resolves H4 highs/lows to their true H1 subcandles without assuming UTC-aligned H4 opens', () => {
  const start = 1_700_010_000;
  const data = Array.from({ length: 5 }, (_, i) =>
    bar(start + i * 3600, i === 2 ? 150 : 110, i === 1 ? 80 : 95),
  );
  const ctx = context(data, 3600);
  const d: DrawingLine = {
    id: 'wave',
    type: 'path',
    createdTf: '4h',
    price: 150,
    time: start,
    color: '#000',
    pathPoints: [
      { time: start, price: 150 },
      { time: start, price: 80 },
    ],
  };
  const resolved = resolveEntry(d, ctx, 'normal');
  expect(resolved.path).toEqual([
    { x: 40, y: 350 },
    { x: 30, y: 420 },
  ]);
  expect(d.pathPoints?.[0]?.time).toBe(start);
});
it('preserves explicit OHLC attachment and exact coordinates through a JSON round trip', () => {
  const point: DrawingPoint = JSON.parse(
    JSON.stringify({
      time: 600,
      price: 109.97,
      candleAnchor: { ...attachment(600, 'high', 109.97), value: 110 },
    }),
  );
  expect(resolveCandleAnchorTime(minutes, 60, point, '5m')).toBe(780);
  expect(point.price).toBe(109.97);
  expect(point.time).toBe(600);
  // A manual price or time edit detaches the original captured candle.
  expect(resolveCandleAnchorTime(minutes, 60, { ...point, price: 107 }, '5m')).toBe(600);
  expect(resolveCandleAnchorTime(minutes, 60, { ...point, time: 660 }, '5m')).toBe(660);
});
it('does not invent an extreme for a freehand price or move future/closed-session anchors', () => {
  expect(resolveCandleAnchorTime(minutes, 60, { time: 600, price: 108 }, '5m')).toBe(600);
  expect(resolveCandleAnchorTime(minutes, 60, { time: 3000, price: 110 }, '5m')).toBe(
    3000,
  );
  expect(
    resolveCandleAnchorTime(
      [bar(0), bar(86_400)],
      900,
      { time: 36_000, price: 100 },
      '1m',
    ),
  ).toBe(36_000);
  expect(
    resolveCandleAnchorTime(
      [{ time: 600 as Time }, { time: 660 as Time }],
      60,
      { time: 600, price: 108 },
      '5m',
    ),
  ).toBe(600);
});
it('uses the first open and last matching close, and retains a captured high after the live candle makes a new high', () => {
  expect(
    resolveCandleAnchorTime(
      minutes,
      60,
      { time: 600, price: 100, candleAnchor: attachment(600, 'open', 100) },
      '5m',
    ),
  ).toBe(600);
  expect(
    resolveCandleAnchorTime(
      minutes,
      60,
      { time: 600, price: 101, candleAnchor: attachment(600, 'close', 101) },
      '5m',
    ),
  ).toBe(840);
  const changed = minutes.map((b) => (Number(b.time) === 840 ? { ...b, high: 120 } : b));
  expect(
    resolveCandleAnchorTime(
      changed,
      60,
      { time: 600, price: 110, candleAnchor: attachment(600, 'high', 110) },
      '5m',
    ),
  ).toBe(780);
});
it('caches sealed historical windows across ticks and recomputes them after history repair', () => {
  const readHigh = vi.fn(() => 110);
  const data = minutes.map((b) =>
    Number(b.time) === 780
      ? {
          ...b,
          get high() {
            return readHigh();
          },
        }
      : b,
  );
  const cache = new Map<string, number>();
  const point: DrawingPoint = {
    time: 600,
    price: 110,
    candleAnchor: attachment(600, 'high', 110),
  };
  expect(resolveCandleAnchorTime(data, 60, point, '5m', cache)).toBe(780);
  expect(readHigh).toHaveBeenCalledOnce();
  expect(resolveCandleAnchorTime([...data, bar(1560)], 60, point, '5m', cache)).toBe(780);
  expect(readHigh).toHaveBeenCalledOnce();
  cache.clear();
  const repaired = minutes.map((b) =>
    Number(b.time) === 720
      ? { ...b, high: 110 }
      : Number(b.time) === 780
        ? { ...b, high: 109 }
        : b,
  );
  expect(resolveCandleAnchorTime(repaired, 60, point, '5m', cache)).toBe(720);
});
