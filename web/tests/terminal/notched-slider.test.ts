import { describe, expect, it } from 'vitest';

import {
  NOTCH_SPAN,
  cleanNotches,
  notchPosition,
  notchValue,
} from '../../src/shared/ui/notched-slider/scale.ts';
import {
  closeNotchLabel,
  partialCloseNotches,
} from '../../src/features/terminal/pages/trading/partial-close-control/helpers.ts';

const lots = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5];

describe('notched slider scale', () => {
  it('spaces notches evenly and interpolates between them', () => {
    expect(notchPosition(lots, 0.01)).toBe(0);
    expect(notchPosition(lots, 0.5)).toBe(4 * NOTCH_SPAN);
    expect(notchPosition(lots, 0.75)).toBe(4.5 * NOTCH_SPAN);
    expect(notchPosition(lots, 50)).toBe(7 * NOTCH_SPAN);
    expect(notchValue(lots, 4.5 * NOTCH_SPAN, 0.01)).toBe(0.75);
    expect(notchValue(lots, 6.5 * NOTCH_SPAN, 0.01)).toBe(3.5);
  });

  it('snaps onto a notch near the thumb and to the step elsewhere', () => {
    expect(notchValue(lots, 3 * NOTCH_SPAN + 3, 0.01)).toBe(0.25);
    expect(notchValue(lots, 3 * NOTCH_SPAN + 33, 0.01)).toBe(0.33);
    expect(notchValue(lots, -10, 0.01)).toBe(0.01);
    expect(cleanNotches([1, 0.5, 1, Number.NaN])).toEqual([0.5, 1]);
  });

  it('builds partial-close notches that always leave the minimum open', () => {
    const notches = partialCloseNotches(0.3, { minLot: 0.01, lotStep: 0.01 });
    expect(notches).toEqual([0.01, 0.07, 0.15, 0.22, 0.29]);
    expect(partialCloseNotches(0.01, { minLot: 0.01, lotStep: 0.01 })).toEqual([]);
    expect(
      notches.map((value, index) => closeNotchLabel(value, index, 5, 0.3, 'Max')),
    ).toEqual(['0.01', '25%', '50%', '75%', 'Max']);
  });
});
