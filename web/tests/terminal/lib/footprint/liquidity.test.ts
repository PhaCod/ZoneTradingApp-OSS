import { describe, expect, it } from 'vitest';
import {
  liquidityBins,
  liquidityColor,
  liquidityDisplayStep,
  liquidityRamp,
  liquidityRequestStep,
  liquidityScale,
  parseLiquidityGrid,
} from '../../../../src/features/terminal/lib/footprint/liquidity.ts';

describe('recorded liquidity heatmap grid', () => {
  it('parses Core columns, dropping invalid cells instead of repairing them', () => {
    const grid = parseLiquidityGrid(
      {
        symbol: 'XAUUSD',
        available: true,
        recording: true,
        retentionDays: 7,
        bucketSeconds: 900,
        step: 0.25,
        columns: [
          {
            time: 900,
            levels: [
              [2600, 12],
              [2600.25, -1],
              [Number.NaN, 3],
            ],
          },
          { time: 1800, levels: [] },
          { time: 'x', levels: [[1, 1]] },
        ],
      },
      0,
    );
    expect([...grid.columns.entries()]).toEqual([[900, [[2600, 12]]]]);
    expect(grid.available).toBe(true);
    expect(parseLiquidityGrid({ ...grid, columns: [], available: null }).available).toBe(
      null,
    );
    expect(() =>
      parseLiquidityGrid({ columns: [], step: 0, bucketSeconds: 60 }),
    ).toThrow();
  });
  it('bins recorded levels into coarser display bins by summing resting volume', () => {
    expect(
      liquidityBins(
        [
          [100, 1],
          [100.25, 2],
          [100.5, 4],
          [101.75, 8],
        ],
        0.5,
      ),
    ).toEqual([
      [100, 3],
      [100.5, 4],
      [101.5, 8],
    ]);
    // Cells stay at least 3 px tall; the step is a whole multiple of the source.
    expect(liquidityDisplayStep(0.25, 40)).toBe(0.25);
    expect(liquidityDisplayStep(0.25, 4)).toBe(0.75);
    expect(liquidityRequestStep(0.01, 1)).toBe(0.01);
    expect(liquidityRequestStep(0.01, 40)).toBe(0.32);
    expect(liquidityRequestStep(0.01, 35)).toBe(liquidityRequestStep(0.01, 40));
  });
  it('scales log or percentile across the grid and ramps dark → green → yellow → red', () => {
    const columns = [
      [
        [1, 1],
        [2, 10],
      ],
      [[3, 1000]],
    ] as const;
    const log = liquidityScale(columns, 'log');
    expect(log(1)).toBe(0);
    expect(log(1000)).toBe(1);
    expect(log(10)).toBeGreaterThan(0.2);
    const rank = liquidityScale(columns, 'percentile');
    expect([1, 10, 1000].map(rank)).toEqual([1 / 3, 2 / 3, 1]);
    const [r0, g0, b0] = liquidityRamp(0);
    expect(Math.max(r0, g0, b0)).toBeLessThan(60);
    const [rg, gg, bg] = liquidityRamp(0.35);
    expect(gg).toBeGreaterThan(rg + 80);
    expect(gg).toBeGreaterThan(bg + 50);
    const [ry, gy, by] = liquidityRamp(0.68);
    expect(ry).toBeGreaterThan(200);
    expect(gy).toBeGreaterThan(180);
    expect(by).toBeLessThan(80);
    const [rr, gr] = liquidityRamp(1);
    expect(rr).toBeGreaterThan(200);
    expect(gr).toBeLessThan(70);
    expect(liquidityColor(1, 0.5)).toBe('rgba(222, 46, 38, 0.5)');
    expect(liquidityColor(0, 1)).toBe('rgba(8, 46, 58, 0.55)');
    expect(liquidityColor(0, 1, false)).toBe('rgba(96, 170, 178, 0.2)');
    expect(liquidityRamp(0.68, false)[2]).toBeLessThan(80);
  });
});
