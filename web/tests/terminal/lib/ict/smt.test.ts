import { describe, expect, it } from 'vitest';
import {
  IctEngine,
  newIctState,
  type IctBar,
} from '../../../../src/features/terminal/lib/ict/engine.ts';
import { IctRuntime } from '../../../../src/features/terminal/lib/ict/primitive.ts';
import { ICT_DEFAULT_INPUTS } from '../../../../src/features/terminal/lib/ict/settings.ts';

const mainHighs = [1, 2, 5, 3, 2, 1, 2, 6, 3, 2, 1, 2];
const corrHighs = [1, 2, 7, 3, 2, 1, 2, 3, 6, 3, 2, 1];
const bars = (values: number[]) =>
  values.map((high, i): IctBar => ({
    time: 1000 + i * 300,
    open: high / 2,
    high,
    low: 0,
    close: high / 2,
    volume: 100,
  }));
const inputs = {
  ...ICT_DEFAULT_INPUTS,
  showSmt: true,
  smtLookback: 2,
  maxSmtCount: 50,
  showSwingLines: false,
  showPDH_L: false,
  showPWH_L: false,
  showPMH_L: false,
  showSessLiqLines: false,
  showAsiaBg: false,
  showLonBg: false,
  showNyBg: false,
  showMidnightOpen: false,
  showNWOG: false,
  showFvg: false,
  showIfvg: false,
};
const context = (correlated: IctBar[]) => ({
  seconds: 300,
  tickSize: 0.01,
  exchangeZone: 'UTC',
  correlated,
});

function run(main: IctBar[], corr: IctBar[], patch: Partial<typeof inputs> = {}) {
  const engine = new IctEngine({ ...inputs, ...patch }, context(corr));
  const state = newIctState();
  main.forEach((_, i) => engine.step(state, main, i));

  return state.smt;
}

describe('ICT SMT divergence', () => {
  it.each([corrHighs, [1, 2, 7, 3, 2, 1, 6, 3, 2, 1, 1, 1]].map((highs) => ({ highs })))(
    'pairs confirmed swings when the comparison confirms before or after the main pivot',
    ({ highs }) => {
      const result = run(bars(mainHighs), bars(highs));
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ x1: 2, x2: 7, y1: 5, y2: 6, text: 'SMT' });
      expect(run(bars(mainHighs), bars(highs), { smtPivotTiming: 'Same bar' })).toEqual(
        [],
      );
    },
  );
  it('does not confirm a comparison pivot using future candles', () => {
    expect(run(bars(mainHighs).slice(0, 10), bars(corrHighs))).toEqual([]);
    expect(run(bars(mainHighs).slice(0, 11), bars(corrHighs))).toHaveLength(1);
  });
  it('detects the low-side divergence and inverse assets', () => {
    const lows = (values: number[]) =>
      bars(values).map((bar, i) => ({
        ...bar,
        high: 100,
        low: 100 - values[i]!,
        open: 100 - values[i]! / 2,
        close: 100 - values[i]! / 2,
      }));
    expect(run(lows(mainHighs), lows(corrHighs))[0]).toMatchObject({
      x1: 2,
      x2: 7,
      y1: 95,
      y2: 94,
    });
    expect(run(bars(mainHighs), lows(corrHighs), { smtInverse: true })[0]).toMatchObject({
      x1: 2,
      x2: 7,
      y1: 5,
      y2: 6,
    });
    expect(run(bars(mainHighs), lows(corrHighs))).toEqual([]);
  });
  it('allows a failed breakout at equal highs without generating signals from two unchanged highs', () => {
    const equal = [1, 2, 7, 3, 2, 1, 2, 7, 3, 2, 1, 2];
    expect(run(bars(mainHighs), bars(equal))).toHaveLength(1);
    expect(run(bars(equal), bars(equal))).toEqual([]);
  });
  it('rejects stale, missing and disconnected comparison windows', () => {
    expect(
      run(
        bars(mainHighs),
        bars(corrHighs).map((b) => ({ ...b, time: b.time - 86400 })),
      ),
    ).toEqual([]);
    expect(
      run(
        bars(mainHighs),
        bars(corrHighs).filter((_, i) => i !== 4),
      ),
    ).toEqual([]);
    expect(run(bars(mainHighs), [])).toEqual([]);
  });
  it('caps displayed SMT lines and consumes each pivot only once', () => {
    const main = bars(Array.from({ length: 8 }, (_, i) => [1, 2, 5 + i, 3, 2]).flat());
    const corr = bars(Array.from({ length: 8 }, (_, i) => [1, 2, 100 - i, 3, 2]).flat());
    const result = run(main, corr, { maxSmtCount: 2 });
    expect(result).toHaveLength(2);
    expect(result.map((l) => [l.x1, l.x2])).toEqual([
      [27, 32],
      [32, 37],
    ]);
  });
  it('matches append updates, same-bar updates and replay rewind against a fresh calculation', () => {
    const main = bars(mainHighs);
    const corr = bars(corrHighs);
    const runtime = new IctRuntime(inputs, context(corr));
    for (let size = 1; size <= main.length; size++) {
      runtime.update(main.slice(0, size), false, context(corr));
    }
    const signals = () => runtime.scene.lines.filter((l) => l.id.startsWith('smt:'));
    expect(signals()).toEqual(run(main, corr));
    runtime.update(main, false, context(corr));
    expect(signals()).toEqual(run(main, corr));
    runtime.update(main.slice(0, 8), false, context(corr));
    expect(signals()).toEqual([]);
    runtime.update(main, false, context(corr));
    expect(signals()).toEqual(run(main, corr));
  });
});
