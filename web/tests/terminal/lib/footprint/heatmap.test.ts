import { describe, expect, it } from 'vitest';
import {
  createHeatmapScale,
  heatmapBins,
  heatmapColor,
  heatmapRamp,
} from '../../../../src/features/terminal/lib/footprint/heatmap.ts';
import { footprintImbalances } from '../../../../src/features/terminal/lib/footprint/imbalance.ts';
import {
  FOOTPRINT_WINDOW_SPACING,
  footprintRenderMode,
} from '../../../../src/features/terminal/lib/footprint/layout.ts';
import {
  footprintNumber,
  footprintSigned,
} from '../../../../src/features/terminal/lib/footprint/model.ts';
import {
  DEFAULT_FOOTPRINT_SETTINGS,
  parseFootprintSettings,
  readFootprintSettings,
} from '../../../../src/features/terminal/lib/footprint/settings.ts';

const row = (price: number, sell: number, buy: number, neutral = 0) => ({
  price,
  sell,
  buy,
  neutral,
});

describe('footprint volume heatmap', () => {
  it('bins traded volume on the footprint row step and drops empty levels', () => {
    expect(
      heatmapBins(
        [row(100, 1, 2), row(100.25, 3, 0, 1), row(100.5, 0, 0), row(100.75, 2, 2)],
        0.5,
      ),
    ).toEqual([
      { price: 100, volume: 7 },
      { price: 100.5, volume: 4 },
    ]);
  });
  it('scales with log compression or percentile rank', () => {
    const log = createHeatmapScale([1, 10, 1000], 'log');
    expect(log(1000)).toBe(1);
    expect(log(1)).toBe(0);
    expect(log(0)).toBe(0);
    expect(log(10)).toBeGreaterThan(10 / 1000);
    expect(log(10)).toBeCloseTo(
      (Math.log1p(10) - Math.log1p(1)) / (Math.log1p(1000) - Math.log1p(1)),
    );
    expect(createHeatmapScale([7, 7], 'log')(7)).toBe(1);
    const rank = createHeatmapScale([5, 1, 3, 1000], 'percentile');
    expect([1, 3, 5, 1000].map(rank)).toEqual([0.25, 0.5, 0.75, 1]);
    expect(rank(-1)).toBe(0);
    expect(createHeatmapScale([], 'log')(5)).toBe(0);
  });
  it('ramps blue → cyan → green → yellow → red with intensity-weighted alpha', () => {
    const [b0, , b2] = heatmapRamp(0);
    expect(b2).toBeGreaterThan(b0);
    const [r1, g1] = heatmapRamp(1);
    expect(r1).toBeGreaterThan(200);
    expect(g1).toBeLessThan(80);
    const [, gMid] = heatmapRamp(0.5);
    expect(gMid).toBeGreaterThan(180);
    const [rY, gY] = heatmapRamp(0.75);
    expect(rY).toBeGreaterThan(220);
    expect(gY).toBeGreaterThan(180);
    expect(heatmapRamp(Number.NaN)).toEqual(heatmapRamp(0));
    expect(heatmapColor(1, 0.5)).toBe('rgba(230, 46, 46, 0.5)');
    expect(heatmapColor(0, 1)).toBe('rgba(37, 74, 220, 0.55)');
  });
});

describe('footprint numbers and imbalances', () => {
  it('formats compact k/M values with signs', () => {
    expect(footprintNumber(4700)).toBe('4.7k');
    expect(footprintNumber(-109000)).toBe('-109k');
    expect(footprintNumber(1_250_000)).toBe('1.3M');
    expect(footprintNumber(12.345)).toBe('12.35');
    expect(footprintSigned(163000)).toBe('+163k');
    expect(footprintSigned(-4700)).toBe('-4.7k');
    expect(footprintSigned(0)).toBe('0');
  });
  it('detects diagonal imbalances at a configurable ratio and stacked runs', () => {
    const rows = [row(1, 1, 0), row(2, 1, 4), row(3, 1, 4), row(4, 1, 4), row(6, 1, 9)];
    const at300 = footprintImbalances(rows, 1, 300, 3);
    expect(at300.buy).toEqual([false, true, true, true, false]);
    expect(at300.stackedBuy).toEqual([false, true, true, true, false]);
    const at500 = footprintImbalances(rows, 1, 500, 3);
    expect(at500.buy).toEqual([false, false, false, false, false]);
    expect(footprintImbalances(rows, 1, 300, 4).stackedBuy.some(Boolean)).toBe(false);
    expect(footprintImbalances(rows, 1, 300, 0).stackedBuy.some(Boolean)).toBe(false);
    const sells = footprintImbalances([row(1, 9, 0), row(2, 0, 2)], 1, 300, 0);
    expect(sells.sell).toEqual([true, false]);
  });
});

describe('footprint zoom ladder and settings', () => {
  it('shows bid × ask when wide, delta when medium and window view when narrowest', () => {
    expect(FOOTPRINT_WINDOW_SPACING).toBe(20);
    expect(
      [120, 88, 68, 67, 44, 20, 19.9, 12, 6].map((spacing) =>
        footprintRenderMode('auto', spacing, 1200),
      ),
    ).toEqual([
      'bid-ask',
      'bid-ask',
      'bid-ask',
      'delta',
      'delta',
      'delta',
      'window',
      'window',
      'window',
    ]);
    expect(footprintRenderMode('auto', 88, 400)).toBe('delta');
    expect(footprintRenderMode('bid-ask', 88, 400)).toBe('bid-ask');
    expect(footprintRenderMode('bid-ask', 40, 1200)).toBe('delta');
    expect(footprintRenderMode('delta', 120, 1200)).toBe('delta');
    expect(footprintRenderMode('delta', 19, 1200)).toBe('window');
    expect(footprintRenderMode('bid-ask', 8, 400)).toBe('window');
  });
  it('defaults to the Auto ladder with recorded liquidity and no traded-volume heatmap', () => {
    expect(parseFootprintSettings('{}')).toEqual(DEFAULT_FOOTPRINT_SETTINGS);
    expect(parseFootprintSettings('not json')).toEqual(DEFAULT_FOOTPRINT_SETTINGS);
    expect(parseFootprintSettings(undefined)).toEqual(DEFAULT_FOOTPRINT_SETTINGS);
    expect(DEFAULT_FOOTPRINT_SETTINGS).toMatchObject({
      mode: 'auto',
      liquidity: true,
      heatmap: false,
      windowNeighbors: 3,
      windowScale: 70,
      windowZoom: 25,
    });
    const custom = parseFootprintSettings(
      JSON.stringify({
        mode: 'x',
        heatmapOpacity: 400,
        imbalanceRatio: 20,
        stackedImbalance: 3.6,
        heatmapScale: 'percentile',
        windowNeighbors: 40,
        liquidityOpacity: 1,
        liquidityScale: 'percentile',
      }),
    );
    expect(custom.mode).toBe('auto');
    expect(custom.heatmapOpacity).toBe(100);
    expect(custom.imbalanceRatio).toBe(110);
    expect(custom.stackedImbalance).toBe(4);
    expect(custom.heatmapScale).toBe('percentile');
    expect(custom.windowNeighbors).toBe(8);
    expect(custom.liquidityOpacity).toBe(5);
    expect(custom.liquidityScale).toBe('percentile');
  });
  it("migrates the withdrawn 'delta-volume' mode to Auto and keeps other options", () => {
    const saved = JSON.stringify({
      mode: 'delta-volume',
      heatmapOpacity: 40,
      stackedImbalance: 3,
      deltaBar: false,
    });
    expect(readFootprintSettings(saved)).toEqual({
      mode: 'auto',
      heatmapOpacity: 40,
      stackedImbalance: 3,
      deltaBar: false,
    });
    const parsed = parseFootprintSettings(saved);
    expect(parsed.mode).toBe('auto');
    // The preset no longer forces the traded-volume heatmap on.
    expect(parsed.heatmap).toBe(false);
    expect(parsed.heatmapOpacity).toBe(40);
    expect(parsed.stackedImbalance).toBe(3);
    expect(parsed.deltaBar).toBe(false);
    expect(parsed.liquidity).toBe(true);
  });
});
