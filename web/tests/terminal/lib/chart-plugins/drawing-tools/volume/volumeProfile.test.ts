import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildExtraDrawing,
  extraGeometry,
} from '../../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extraTools.ts';
import { VOLUME_PROFILE_OPTIONS } from '../../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/settings/volume.settings.ts';
import {
  buildVolumeProfile,
  clearVolumeProfileCache,
  DEVELOPING_BUDGET,
  formatVolume,
  histogramExtent,
  profileRows,
  rowSegments,
  valueArea,
  type ProfileBar,
} from '../../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/volume.ts';
import type { DrawingLine } from '../../../../../../src/features/terminal/pages/trading/constants.ts';
import { chartCandles, geoCtx } from './fixtures.ts';

const MATH = { rowsLayout: 'number-of-rows', rowSize: 4, valueAreaVolume: 70 } as const;

const bar = (
  time: number,
  low: number,
  high: number,
  up: boolean,
  volume: number,
): ProfileBar => ({
  time,
  low,
  high,
  open: up ? low : high,
  close: up ? high : low,
  volume,
});

function frvp(toolOptions?: Record<string, unknown>): DrawingLine {
  const d = buildExtraDrawing(
    'fixed-range-volume-profile',
    { id: `frvp-${JSON.stringify(toolOptions ?? {})}`, createdTf: '1m' },
    { time: 0, price: 200 },
    { time: 1200, price: 300 },
  );

  return toolOptions ? { ...d, ...VOLUME_PROFILE_OPTIONS.patch(d, toolOptions) } : d;
}

const anchors = { a: { x: 100, y: 300 }, b: { x: 300, y: 200 }, c: null };

beforeEach(() => clearVolumeProfileCache());

describe('volume profile rows', () => {
  it('splits by row count and by ticks per row', () => {
    expect(
      profileRows(100, 140, { rowsLayout: 'number-of-rows', rowSize: 8 }, 0.5),
    ).toEqual({ count: 8, step: 5 });
    expect(
      profileRows(100, 140, { rowsLayout: 'ticks-per-row', rowSize: 4 }, 0.5),
    ).toEqual({ count: 20, step: 2 });
  });

  it('distributes each candle proportionally across the rows it spans', () => {
    const profile = buildVolumeProfile(
      [bar(0, 0, 40, true, 100), bar(60, 20, 40, false, 50)],
      MATH,
      undefined,
    );
    expect(profile.step).toBe(10);
    expect(profile.rows.map((row) => row.up)).toEqual([25, 25, 25, 25]);
    expect(profile.rows.map((row) => row.down)).toEqual([0, 0, 25, 25]);
    expect(profile.totals).toEqual([25, 25, 50, 50]);
    // Lowest of the tied rows wins, as before.
    expect(profile.poc).toBe(2);
    expect(profile.pocPrice).toBe(25);
  });

  it('expands the value area from the POC to the requested volume percent', () => {
    expect(valueArea([10, 20, 40, 20, 10], 2, 70)).toEqual([1, 3]);
    expect(valueArea([10, 20, 40, 20, 10], 2, 40)).toEqual([2, 2]);
    expect(valueArea([10, 20, 40, 20, 10], 2, 100)).toEqual([0, 4]);
    const profile = buildVolumeProfile(
      [
        bar(0, 0, 10, true, 10),
        bar(1, 10, 20, true, 20),
        bar(2, 20, 30, true, 40),
      ].concat(bar(3, 30, 40, false, 20)),
      { ...MATH, valueAreaVolume: 70 },
      undefined,
    );
    expect(profile.valueArea).toEqual([1, 3]);
    expect(profile.val).toBe(10);
    expect(profile.vah).toBe(40);
  });

  it('records developing POC and value area per chart bar', () => {
    const profile = buildVolumeProfile(
      [bar(0, 0, 10, true, 10), bar(30, 0, 10, true, 10), bar(60, 30, 40, true, 50)],
      MATH,
      undefined,
      [0, 60],
    );
    expect(profile.developing?.map((point) => [point.time, point.poc])).toEqual([
      [0, 5],
      [60, 35],
    ]);
  });

  it('builds up/down, total and delta segments', () => {
    const row = { up: 30, down: 50 };
    expect(rowSegments(row, 'up-down')).toEqual([
      { value: 30, side: 'up' },
      { value: 50, side: 'down' },
    ]);
    expect(rowSegments(row, 'total')).toEqual([{ value: 80, side: 'up' }]);
    expect(rowSegments(row, 'delta')).toEqual([{ value: 20, side: 'down' }]);
  });

  it('places the histogram at either box edge with a width percent', () => {
    expect(histogramExtent(100, 500, 'left', 30)).toEqual({
      base: 100,
      direction: 1,
      maxWidth: 120,
    });
    expect(histogramExtent(100, 500, 'right', 50)).toEqual({
      base: 500,
      direction: -1,
      maxWidth: 200,
    });
    // Tiny boxes keep the original 48px floor at the default width.
    expect(histogramExtent(100, 110, 'left', 30).maxWidth).toBe(48);
  });

  it('formats compact volume labels', () => {
    expect(formatVolume(1_234)).toBe('1.2K');
    expect(formatVolume(-2_500_000)).toBe('−2.5M');
    expect(formatVolume(12)).toBe('12');
  });
});

describe('volume profile geometry options', () => {
  const g = geoCtx(chartCandles(31));
  const draw = (options?: Record<string, unknown>) =>
    extraGeometry(frvp(options), anchors, g)!;

  it('renders the default profile exactly from its rows', () => {
    const geo = draw();
    // 24 rows, up + down segments, POC line + two dashed range bounds.
    expect(geo.fills.length).toBeGreaterThan(24);
    expect(geo.strokes).toHaveLength(3);
    expect(geo.texts.map((text) => text.text)).toEqual([expect.stringMatching(/^POC /)]);
  });

  it('honours rows, volume mode, placement, width and toggles', () => {
    const rows = draw({ rowSize: 6, volume: 'total' });
    expect(rows.fills).toHaveLength(6);
    const right = draw({ rowSize: 6, volume: 'total', placement: 'right' });
    expect(Math.max(...right.fills.flatMap((fill) => fill.pts.map((p) => p.x)))).toBe(
      300,
    );
    const narrow = draw({ rowSize: 6, volume: 'total', widthPercent: 10 });
    const widest = Math.max(...narrow.fills.flatMap((fill) => fill.pts.map((p) => p.x)));
    expect(widest).toBeCloseTo(100 + 20);
    expect(draw({ showHistogram: false }).fills).toHaveLength(0);
    const delta = draw({ rowSize: 6, volume: 'delta' });
    expect(delta.fills.length).toBeLessThanOrEqual(6);
  });

  it('draws POC, VAH/VAL with extensions, values and value area colours', () => {
    const geo = draw({
      rowSize: 4,
      extendPocRight: true,
      extendValueAreaRight: true,
      vah: { enabled: true, color: '#00ff00', width: 2, style: 'dashed' },
      val: { enabled: true, color: '#0000ff', width: 2, style: 'dotted' },
      poc: { enabled: true, color: '#ff00ff', width: 3, style: 'solid' },
      showValues: true,
      valueAreaUpColor: { color: '#123456', opacity: 0.9 },
    });
    const byColor = (color: string) => geo.strokes.find((s) => s.color === color)!;
    expect(byColor('#ff00ff').pts[1]!.x).toBe(800);
    expect(byColor('#ff00ff').width).toBe(3);
    expect(byColor('#00ff00').style).toBe('dashed');
    expect(byColor('#0000ff').pts[1]!.x).toBe(800);
    expect(geo.fills.some((fill) => fill.color === '#123456' && fill.alpha === 0.9)).toBe(
      true,
    );
    expect(geo.texts.length).toBeGreaterThan(1);
    const hidden = draw({
      poc: { enabled: false, color: '#f23645', width: 1, style: 'solid' },
    });
    expect(hidden.texts).toHaveLength(0);
  });

  it('draws developing POC and VA lines when enabled', () => {
    const geo = draw({
      developingPoc: { enabled: true, color: '#aa0000', width: 1, style: 'solid' },
      developingValueArea: { enabled: true, color: '#00aa00', width: 1, style: 'dashed' },
    });
    expect(geo.strokes.filter((s) => s.color === '#aa0000')).toHaveLength(1);
    expect(geo.strokes.filter((s) => s.color === '#00aa00')).toHaveLength(2);
  });

  it('paints legacy drawings with the colours the dialog shows', () => {
    const d = { ...frvp(), fillColor: '#e91e63', fillOpacity: 0.6 };
    const geo = extraGeometry(d, anchors, g)!;
    const read = VOLUME_PROFILE_OPTIONS.read(d);
    const swatches = new Set(geo.fills.map((fill) => `${fill.color}@${fill.alpha}`));
    expect(
      [...swatches].every((swatch) =>
        [read.upColor, read.downColor, read.valueAreaUpColor, read.valueAreaDownColor]
          .map((value) => `${value.color}@${value.opacity}`)
          .includes(swatch),
      ),
    ).toBe(true);
    expect(geo.fills.every((fill) => fill.color === '#e91e63')).toBe(true);
  });

  it('falls back to bare anchors instead of throwing', () => {
    const broken = geoCtx(chartCandles(31), {
      priceToY: () => {
        throw new Error('series removed');
      },
    });
    const geo = extraGeometry(frvp(), anchors, broken)!;
    expect(geo.strokes).toHaveLength(1);
    expect(geo.handles).toHaveLength(2);
  });
});

describe('developing POC/VA cost', () => {
  it('thins snapshots to a bounded budget and keeps the final one', () => {
    const bars: ProfileBar[] = [];
    const times: number[] = [];
    for (let i = 0; i < 20_000; i++) {
      bars.push(bar(i * 60, 100 + (i % 50), 101 + (i % 50), i % 2 === 0, 10));
      times.push(i * 60);
    }
    const options = { rowsLayout: 'number-of-rows', rowSize: 2000, valueAreaVolume: 70 };
    const profile = buildVolumeProfile(bars, options as never, undefined, times);
    const points = profile.developing!;
    expect(points.length).toBeLessThan(20_000);
    expect(points.length * 2000).toBeLessThanOrEqual(DEVELOPING_BUDGET + 2000 * 2);
    expect(points.at(-1)!.time).toBe(times.at(-1));
    expect(points.at(-1)!.poc).toBeCloseTo(profile.pocPrice);
  });
});
