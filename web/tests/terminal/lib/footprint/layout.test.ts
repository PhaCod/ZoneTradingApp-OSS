import { describe, expect, it } from 'vitest';
import { footprintLayout } from '../../../../src/features/terminal/lib/footprint/layout.ts';
import { readableFootprintStep } from '../../../../src/features/terminal/lib/footprint/model.ts';
describe('responsive footprint', () => {
  it('switches to delta for narrow columns or panes and restores bid/ask when expanded', () => {
    expect(footprintLayout(44, 1200).delta).toBe(true);
    expect(footprintLayout(88, 400).delta).toBe(true);
    expect(footprintLayout(88, 1200).delta).toBe(false);
    expect(footprintLayout(30, 400).fontSize).toBeGreaterThanOrEqual(8);
  });
  it('keeps manually selected rows readable by coarsening whole multiples', () => {
    for (const zoom of [0.5, 1, 10, 100]) {
      const step = readableFootprintStep(0.01, zoom, 5);
      expect(step * zoom).toBeGreaterThanOrEqual(14);
      expect(step / 0.05).toBeCloseTo(Math.round(step / 0.05));
    }
    expect(readableFootprintStep(0.01, 1000, 5)).toBe(0.05);
  });
  it('keeps delta at every compact zoom instead of switching to bubbles', () => {
    expect(
      [88, 44, 28, 27, 6, 44, 88].map((spacing) => footprintLayout(spacing, 1200).mode),
    ).toEqual(['bid-ask', 'delta', 'delta', 'delta', 'delta', 'delta', 'bid-ask']);
    expect(footprintLayout(12, 400).mode).toBe('delta');
  });
});
