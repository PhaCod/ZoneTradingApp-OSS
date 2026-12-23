import { describe, expect, it } from 'vitest';
import {
  readWatchSize,
  resizeWatch,
  watchPositionAfterResize,
  resizeWatchCorner,
  WATCH_CORNERS,
} from '../../../src/features/market-studies/components/volume-watch/size.ts';

describe('volume watch resizing', () => {
  it.each(WATCH_CORNERS)('resizes %s while preserving the opposite corner', (corner) => {
    const initial = { x: 100, y: 120, width: 420, height: 400 };
    const west = corner.endsWith('w');
    const north = corner.startsWith('n');
    const result = resizeWatchCorner(
      initial,
      { x: west ? 60 : -60, y: north ? 70 : -70 },
      { width: 1000, height: 800 },
      corner,
    );
    expect(result.width).toBe(360);
    expect(result.height).toBe(330);
    expect(west ? result.x + result.width : result.x).toBe(west ? 520 : 100);
    expect(north ? result.y + result.height : result.y).toBe(north ? 520 : 120);
    const huge = resizeWatchCorner(
      initial,
      { x: west ? -10000 : 10000, y: north ? -10000 : 10000 },
      { width: 1000, height: 800 },
      corner,
    );
    expect(huge.x).toBeGreaterThanOrEqual(0);
    expect(huge.y).toBeGreaterThanOrEqual(0);
    expect(huge.x + huge.width).toBeLessThanOrEqual(1000);
    expect(huge.y + huge.height).toBeLessThanOrEqual(770);
  });
  it('validates saved sizes and preserves minimum readable chrome', () => {
    expect(readWatchSize(null)).toBeNull();
    expect(readWatchSize({ width: NaN, height: 200 })).toBeNull();
    expect(readWatchSize({ width: 100, height: 30 })).toEqual({
      width: 240,
      height: 140,
    });
  });
  it('can shrink both axes and clamps expansion to the available plot', () => {
    const origin = { x: 100, y: 60 };
    const parent = { width: 1000, height: 700 };
    expect(resizeWatch({ width: 280, height: 180 }, origin, parent)).toEqual({
      width: 280,
      height: 180,
    });
    expect(resizeWatch({ width: 3000, height: 3000 }, origin, parent)).toEqual({
      width: 900,
      height: 610,
    });
    expect(resizeWatch({ width: 0, height: 0 }, origin, parent)).toEqual({
      width: 240,
      height: 140,
    });
    expect(resizeWatch({ width: 3000, height: 3000 }, { x: 0, y: 0 }, parent).width).toBe(
      976,
    );
  });
  it('permits smaller dimensions when a pane cannot accommodate minimum size', () => {
    expect(
      resizeWatch({ width: 10, height: 10 }, { x: 0, y: 0 }, { width: 200, height: 100 }),
    ).toEqual({ width: 176, height: 70 });
  });
  it('recomputes normalized placement so the upper-left anchor stays fixed after resizing', () => {
    const origin = { x: 120, y: 80 };
    const parent = { width: 1000, height: 700 };
    const size = { width: 300, height: 200 };
    const position = watchPositionAfterResize(origin, size, parent);
    expect(position.x * (parent.width - size.width)).toBeCloseTo(origin.x);
    expect(position.y * (parent.height - size.height - 30)).toBeCloseTo(origin.y);
  });
});
