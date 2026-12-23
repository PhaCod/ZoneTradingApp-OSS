import type {
  GeoCandle,
  GeoCtx,
} from '../../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extraTools.ts';

/** 1-minute chart candles at x = 100 + 10 * index; price y = 500 - price. */
export function chartCandles(count: number, start = 0): GeoCandle[] {
  return Array.from({ length: count }, (_, i) => ({
    x: 100 + i * 10,
    time: start + i * 60,
    open: 200 + i,
    high: 210 + i,
    low: 190 + i,
    close: 200 + i + (i % 2 ? 4 : -4),
    volume: 100 + i * 10,
  }));
}

export function geoCtx(candles: GeoCandle[], extra: Partial<GeoCtx> = {}): GeoCtx {
  return {
    width: 800,
    height: 500,
    distance: (value) => value.toFixed(2),
    price: (value) => value.toFixed(2),
    bars: (from, to) => (to - from) / 60,
    priceToY: (price) => 500 - price,
    closes: () => [],
    candles: (from, to) => candles.filter((bar) => bar.time >= from && bar.time <= to),
    priceOffset: 0,
    minMove: 0.5,
    ...extra,
  };
}
