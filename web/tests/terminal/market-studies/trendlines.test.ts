import { describe, expect, it } from 'vitest';
import { calculateTrendlines } from '../../../src/features/market-studies/calculations/trendlines.ts';
import { trendScene } from '../../../src/features/market-studies/presentation/scenes.ts';
import { trendBars } from './fixtures.ts';

describe('Pine Trendline Architect lifecycle', () => {
  it('creates after pivot confirmation, confirms a third touch, grades a breakout and retires on retest', () => {
    const bars = trendBars();
    expect(calculateTrendlines(bars.slice(0, 18), { pivotLength: 3 }).lines).toEqual([]);
    const formed = calculateTrendlines(bars.slice(0, 19), { pivotLength: 3 });
    expect(formed.lines).toContainEqual(
      expect.objectContaining({ born: 18, touches: 2, stage: 'forming' }),
    );
    expect(
      calculateTrendlines(bars.slice(0, 26), { pivotLength: 3 }).lines,
    ).toContainEqual(expect.objectContaining({ touches: 3, stage: 'confirmed' }));
    const result = calculateTrendlines(bars, { pivotLength: 3 });
    // Pine has no 50-bar volume Z-score yet: penetration + body produce grade B.
    expect(result.signals).toContainEqual(
      expect.objectContaining({ index: 30, kind: 'break', grade: 'B', direction: -1 }),
    );
    expect(result.signals).toContainEqual(
      expect.objectContaining({ index: 31, kind: 'retest', direction: -1 }),
    );
    const historical = result.lines.find(
      (line) => line.anchor.index === 5 && line.side === 1,
    )!;
    expect(historical.stage).toBe('broken');
    expect(historical.end).toBe(37);
    expect(
      calculateTrendlines(bars.slice(0, 32), { pivotLength: 3 }).lines.find(
        (line) => line.id === historical.id,
      )?.end,
    ).toBe(historical.end);
  });

  it('rejects a connecting segment violated by closes and bounds active/historical output', () => {
    const bars = trendBars().map((bar, index) =>
      index === 10 ? { ...bar, close: 9.5, low: 9 } : bar,
    );
    expect(
      calculateTrendlines(bars.slice(0, 19), { pivotLength: 3 }).lines.some(
        (line) => line.anchor.index === 5 && line.born === 18,
      ),
    ).toBe(false);
    const result = calculateTrendlines(trendBars(), {
      pivotLength: 3,
      keepHistory: 0,
      maxSignals: 0,
      maxTouchDots: 0,
    });
    expect(result.lines.filter((line) => line.stage === 'broken')).toEqual([]);
    expect(result.signals).toEqual([]);
  });

  it('does not leak later lifecycle events into prefix calculations or mutate source candles', () => {
    const bars = trendBars();
    const snapshot = structuredClone(bars);
    const final = calculateTrendlines(bars, {
      pivotLength: 3,
      maxTouchDots: 80,
      maxSignals: 40,
    });
    for (let size = 14; size <= bars.length; size++) {
      expect(
        calculateTrendlines(bars.slice(0, size), {
          pivotLength: 3,
          maxTouchDots: 80,
          maxSignals: 40,
        }).signals,
      ).toEqual(final.signals.filter((signal) => signal.index < size));
    }
    expect(bars).toEqual(snapshot);
  });

  it('honors visual toggles independently of lifecycle and keeps all scene coordinates finite', () => {
    const scene = trendScene(trendBars(), {
      pivotLength: 3,
      showTouches: false,
      showRetest: false,
      showBreakout: false,
      showTouchCount: false,
    });
    expect(scene.texts).toEqual([]);
    expect(
      scene.lines.every((line) =>
        [line.x1, line.x2, line.y1, line.y2].every(Number.isFinite),
      ),
    ).toBe(true);
  });
});
