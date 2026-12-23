import { describe, expect, it } from 'vitest';
import {
  readMarketFixtures,
  withDerivedTimeframes,
} from '../../../scripts/market-structure/history.ts';
import {
  STRUCTURE_CASES,
  validateStructure,
} from '../../../scripts/market-structure/validate.ts';

const samples = withDerivedTimeframes(await readMarketFixtures());

describe('gold / NAS captured market structure', () => {
  it('covers both markets on every chart timeframe and the additional watch timeframes', () => {
    expect(samples).toHaveLength(72);
    for (const symbol of ['XAUUSD', 'US100.cash', 'USTEC']) {
      expect(samples.filter((sample) => sample.symbol === symbol)).toHaveLength(24);
    }
    expect(samples.every((sample) => sample.bars.length >= 99)).toBe(true);
  });

  for (const sample of samples) {
    it(`${sample.symbol} / ${sample.timeframe}: external swings, protected origin, close confirmation and replay causality`, () => {
      for (const inputs of STRUCTURE_CASES) {
        validateStructure(sample.bars, inputs);
      }
      expect(validateStructure(sample.bars, {}).transitions.length).toBeGreaterThan(0);
    });
  }
});
