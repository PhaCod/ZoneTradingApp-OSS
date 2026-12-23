import { describe, expect, it } from 'vitest';

import { placeCard } from '../../../src/shared/ui/guide-tour/placement.ts';

const scope = { left: 0, top: 0, width: 1000, height: 800 };

describe('guide card placement', () => {
  it('goes below a highlighted control, centred on it', () => {
    const rect = { left: 400, top: 100, width: 200, height: 40 };

    expect(placeCard(scope, rect, null)).toEqual({ left: 300, top: 150, width: 400 });
  });

  it('goes above a control near the bottom and stays inside the scope', () => {
    const rect = { left: 950, top: 700, width: 40, height: 40 };

    expect(placeCard(scope, rect, null)).toEqual({ left: 588, top: 480, width: 400 });
  });

  it('is centred on the anchor, else on the scope, without a control', () => {
    const anchor = { left: 100, top: 100, width: 200, height: 200 };

    expect(placeCard(scope, null, anchor)).toEqual({ left: 12, top: 95, width: 400 });
    expect(placeCard(scope, null, null)).toEqual({ left: 300, top: 295, width: 400 });
  });

  it('narrows to small scopes', () => {
    const small = { left: 0, top: 0, width: 300, height: 200 };

    expect(placeCard(small, null, null).width).toBe(276);
  });
});
