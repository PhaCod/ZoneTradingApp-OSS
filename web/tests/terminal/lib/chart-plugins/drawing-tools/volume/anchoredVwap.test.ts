import { describe, expect, it } from 'vitest';
import {
  buildExtraDrawing,
  extraGeometry,
} from '../../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extraTools.ts';
import { ANCHORED_VWAP_OPTIONS } from '../../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/settings/volume.settings.ts';
import {
  sourcePrice,
  vwapSeries,
} from '../../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/volume.ts';
import { chartCandles, geoCtx } from './fixtures.ts';

const candle = { time: 0, open: 10, high: 14, low: 8, close: 12 };

describe('anchored VWAP math', () => {
  it('reads every source', () => {
    expect(sourcePrice(candle, 'hlc3')).toBeCloseTo(34 / 3);
    expect(sourcePrice(candle, 'close')).toBe(12);
    expect(sourcePrice(candle, 'open')).toBe(10);
    expect(sourcePrice(candle, 'high')).toBe(14);
    expect(sourcePrice(candle, 'low')).toBe(8);
    expect(sourcePrice(candle, 'hl2')).toBe(11);
    expect(sourcePrice(candle, 'ohlc4')).toBe(11);
  });

  it('weights price and standard deviation by volume', () => {
    const series = vwapSeries(
      [
        { time: 0, open: 10, high: 10, low: 10, close: 10, volume: 1 },
        { time: 60, open: 20, high: 20, low: 20, close: 20, volume: 3 },
      ],
      'close',
    );
    expect(series[0]).toEqual({ time: 0, vwap: 10, stdev: 0 });
    expect(series[1]!.vwap).toBe(17.5);
    // E[x²] − E[x]² = (100 + 1200) / 4 − 17.5² = 18.75.
    expect(series[1]!.stdev).toBeCloseTo(Math.sqrt(18.75));
  });
});

describe('anchored VWAP geometry', () => {
  const g = geoCtx(chartCandles(20));
  const base = buildExtraDrawing(
    'anchored-vwap',
    { id: 'vwap', createdTf: '1m' },
    { time: 0, price: 200 },
    { time: 0, price: 200 },
  );
  const anchors = { a: { x: 100, y: 300 }, b: null, c: null };

  it('keeps the original single line and label by default', () => {
    const geo = extraGeometry(base, anchors, g)!;
    expect(geo.strokes).toHaveLength(1);
    expect(geo.fills).toHaveLength(0);
    expect(geo.texts[0]!.text).toMatch(/^VWAP /);
  });

  it('draws enabled bands at their multipliers with fills, and hides the label', () => {
    const d = {
      ...base,
      ...ANCHORED_VWAP_OPTIONS.patch(base, {
        band1: { enabled: true, color: '#00ff00', width: 1, style: 'solid' },
        band2: { enabled: true, color: '#ff0000', width: 2, style: 'dashed' },
        band2Multiplier: 2.5,
        bandFillOpacity: 20,
        priceLabel: false,
      }),
    };
    const geo = extraGeometry(d, anchors, g)!;
    const vwap = geo.strokes[0]!.pts;
    const band1 = geo.strokes.filter((s) => s.color === '#00ff00');
    const band2 = geo.strokes.filter((s) => s.color === '#ff0000');
    expect(band1).toHaveLength(2);
    expect(band2).toHaveLength(2);
    expect(band2[0]!.style).toBe('dashed');
    // Upper band 2.5σ is 2.5× as far from the VWAP as the 1σ band.
    const i = vwap.length - 1;
    const d1 = vwap[i]!.y - band1[0]!.pts[i]!.y;
    const d2 = vwap[i]!.y - band2[0]!.pts[i]!.y;
    expect(d1).toBeGreaterThan(0);
    expect(d2 / d1).toBeCloseTo(2.5);
    // VWAP→band1 and band1→band2 fills on both sides.
    expect(geo.fills).toHaveLength(4);
    expect(geo.fills.every((fill) => fill.alpha === 0.2)).toBe(true);
    expect(geo.texts).toHaveLength(0);
    const unfilled = extraGeometry(
      { ...d, toolOptions: { ...d.toolOptions, fillBands: false } },
      anchors,
      g,
    )!;
    expect(unfilled.fills).toHaveLength(0);
  });

  it('uses the selected source', () => {
    const close = extraGeometry(
      { ...base, ...ANCHORED_VWAP_OPTIONS.patch(base, { source: 'high' }) },
      anchors,
      g,
    )!;
    // First bar: VWAP equals the bar's high (210 → y 290).
    expect(close.strokes[0]!.pts[0]!.y).toBe(290);
  });
});
