import { describe, expect, it } from 'vitest';
import {
  footprintRows,
  footprintStep,
  footprintSummary,
  mergeFootprintBlocks,
  parseFootprintBlock,
  type FootprintBlock,
} from '../../../../src/features/terminal/lib/footprint/model.ts';
const block: FootprintBlock = {
  from: 0,
  to: 1000,
  step: 0.01,
  source: 'quote-ticks',
  count: 3,
  rows: [{ price: 10.01, sell: 1, buy: 2, neutral: 0 }],
};
describe('footprint data', () => {
  it('merges repeated price levels without mixing quote counts with executed volume', () => {
    const result = mergeFootprintBlocks(0, [block, { ...block, from: 1000, to: 2000 }]);
    expect(result.rows).toEqual([{ price: 10.01, sell: 2, buy: 4, neutral: 0 }]);
    expect(result.count).toBe(6);
    const actual = mergeFootprintBlocks(0, [
      block,
      {
        ...block,
        source: 'trades',
        rows: [{ price: 10.01, sell: 1.5, buy: 3.5, neutral: 0 }],
      },
    ]);
    expect(actual.source).toBe('trades');
    expect(footprintSummary(actual.rows)).toMatchObject({ total: 5, delta: 2 });
  });
  it('rebins sparse rows on a common price grid and preserves total, delta and unclassified volume', () => {
    const rows = [
      { price: 10.01, sell: 2, buy: 1, neutral: 1 },
      { price: 10.04, sell: 3, buy: 0, neutral: 0 },
      { price: 10.12, sell: 1, buy: 9, neutral: 0 },
    ];
    const rebinned = footprintRows(rows, 0.1);
    expect(rebinned).toEqual([
      { price: 10, sell: 5, buy: 1, neutral: 1 },
      { price: 10.1, sell: 1, buy: 9, neutral: 0 },
    ]);
    expect(footprintSummary(rebinned)).toMatchObject({
      total: 17,
      delta: 4,
      neutral: 1,
      poc: 1,
    });
    expect(footprintSummary(rows)).toMatchObject({ total: 17, delta: 4, neutral: 1 });
  });
  it('adapts row size to zoom without going below one tick or changing manual grouping', () => {
    expect(footprintStep(0.01, 100)).toBe(0.2);
    expect(footprintStep(0.01, 10000)).toBe(0.01);
    expect(footprintStep(0.01, 100, 5)).toBe(0.05);
    expect(footprintStep(0.01, 1, 5)).toBe(0.05);
  });
  it('rejects malformed and nonfinite backend values', () => {
    expect(parseFootprintBlock(block)).toBe(block);
    for (const raw of [
      null,
      {},
      { ...block, rows: [{ price: NaN, sell: 1, buy: 2, neutral: 0 }] },
      { ...block, source: 'fabricated' },
    ]) {
      expect(() => parseFootprintBlock(raw)).toThrow();
    }
  });
});
