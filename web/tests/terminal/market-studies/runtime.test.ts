import { describe, expect, it, vi } from 'vitest';
import { StudyRuntime } from '../../../src/features/market-studies/presentation/StudyRuntime.ts';
import { emptyScene } from '../../../src/features/terminal/lib/overlay-indicators/scene.ts';
import { raidBars } from './fixtures.ts';

describe('closed-study runtime', () => {
  it('reuses the scene across open-candle ticks and quiet clock ticks, then recalculates on close', () => {
    const build = vi.fn(emptyScene);
    const runtime = new StudyRuntime(build);
    const cursor = raidBars[7]!.time + 20;
    const first = runtime.calculate(raidBars, 60, cursor, {});
    const updated = raidBars.map((bar, index) =>
      index === 7 ? { ...bar, high: 50, volume: 100000 } : { ...bar },
    );
    expect(runtime.calculate(updated, 60, cursor + 10, {})).toBe(first);
    expect(build).toHaveBeenCalledTimes(1);
    expect(runtime.calculate(updated, 60, raidBars[7]!.time + 60, {})).not.toBe(first);
    expect(build).toHaveBeenCalledTimes(2);
  });

  it('invalidates for settings, history corrections and prepends rather than comparing only the tail', () => {
    const build = vi.fn(emptyScene);
    const runtime = new StudyRuntime(build);
    const cursor = raidBars[7]!.time + 60;
    const first = runtime.calculate(raidBars, 60, cursor, {});
    const corrected = raidBars.map((bar, index) =>
      index === 2 ? { ...bar, volume: bar.volume + 1 } : bar,
    );
    expect(runtime.calculate(corrected, 60, cursor, {})).not.toBe(first);
    runtime.calculate(corrected, 60, cursor, { pivotLength: 5 });
    runtime.calculate(corrected.slice(1), 60, cursor, { pivotLength: 5 });
    expect(build).toHaveBeenCalledTimes(4);
  });
});
