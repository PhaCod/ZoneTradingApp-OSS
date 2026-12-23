import { describe, expect, it } from 'vitest';
import { constrainRailPosition } from '../../../../src/features/terminal/pages/trading/drawing-tool-rail/position.ts';

describe('floating toolbar bounds', () => {
  it('preserves an interior position', () => {
    expect(
      constrainRailPosition(
        { x: 60, y: 20 },
        { width: 40, height: 300 },
        { width: 800, height: 600 },
      ),
    ).toEqual({ x: 60, y: 20 });
  });

  it('keeps the grip reachable when dragged beyond either edge', () => {
    expect(
      constrainRailPosition(
        { x: -50, y: 2000 },
        { width: 40, height: 300 },
        { width: 800, height: 600 },
      ),
    ).toEqual({ x: 4, y: 296 });
  });

  it('moves the whole rail into the new bounds after shrinking the chart', () => {
    expect(
      constrainRailPosition(
        { x: 700, y: 400 },
        { width: 300, height: 40 },
        { width: 390, height: 200 },
      ),
    ).toEqual({ x: 86, y: 156 });
  });

  it('does not create a negative position when the rail fills the available space', () => {
    expect(
      constrainRailPosition(
        { x: 40, y: 40 },
        { width: 390, height: 300 },
        { width: 390, height: 300 },
      ),
    ).toEqual({ x: 0, y: 0 });
  });
});
