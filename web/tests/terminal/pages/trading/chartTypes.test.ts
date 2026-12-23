import { describe, expect, it } from 'vitest';
import { getPriceScalePrecision } from '../../../../src/features/terminal/pages/trading/chartTypes.ts';

describe('price scale precision', () => {
  it('uses the instrument precision in auto mode', () => {
    expect(getPriceScalePrecision('auto', 5)).toBe(5);
  });

  it('uses configured decimal places without changing the instrument value', () => {
    expect(getPriceScalePrecision('3', 5)).toBe(3);
    expect((1234.56789).toFixed(getPriceScalePrecision('3', 5))).toBe('1234.568');
  });

  it('falls back to instrument precision for invalid settings', () => {
    expect(getPriceScalePrecision('9', 5)).toBe(5);
    expect(getPriceScalePrecision('invalid', 5)).toBe(5);
  });
});
