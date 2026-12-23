import { describe, expect, it } from 'vitest';
import { watchDensity } from '../../../src/features/market-studies/components/volume-watch/density.ts';

describe('volume watch type density', () => {
  it('reduces text and spacing in two bounded steps before overflow', () => {
    expect(watchDensity(420, 400, 11, true)).toBe('normal');
    expect(watchDensity(370, 380, 11, true)).toBe('compact');
    expect(watchDensity(360, 340, 11, true)).toBe('dense');
    expect(watchDensity(240, 140, 11, true)).toBe('dense');
  });
  it('avoids shrinking an auto-height table merely because it has fewer rows', () => {
    expect(watchDensity(420, 180, 3, false)).toBe('normal');
    expect(watchDensity(360, 180, 3, false)).toBe('compact');
  });
});
