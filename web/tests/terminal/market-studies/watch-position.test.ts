import { describe, expect, it } from 'vitest';
import {
  clampWatchPixels,
  readWatchPosition,
  watchTravel,
} from '../../../src/features/market-studies/components/volume-watch/position.ts';

describe('volume watch placement', () => {
  it('validates saved coordinates and clamps normalized positions', () => {
    expect(readWatchPosition({ x: -2, y: 9 })).toEqual({ x: 0, y: 1 });
    expect(readWatchPosition({ x: NaN, y: 0 })).toBeNull();
    expect(readWatchPosition(null)).toBeNull();
  });
  it('keeps the table inside the actual plot and reserves the time axis', () => {
    const travel = watchTravel(1000, 700, 420, 300);
    expect(travel).toEqual({ x: 580, y: 370 });
    expect(clampWatchPixels(-10, 1000, travel)).toEqual({ x: 0, y: 370 });
    expect(watchTravel(320, 200, 420, 300)).toEqual({ x: 0, y: 0 });
  });
});
