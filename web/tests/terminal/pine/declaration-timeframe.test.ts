import { describe, expect, it } from 'vitest';
import { PineSession } from '../../../src/features/pine/runtime/session.ts';
import { pineBars } from '../../../src/features/pine/runtime/bars.ts';
import {
  declarationTimeframe,
  frameMapping,
} from '../../../src/features/pine/runtime/declaration-timeframe.ts';
import type {
  PineDeclaration,
  PineRequest,
  PineResult,
} from '../../../src/features/pine/runtime/types.ts';

// 15-minute bars from a UTC midnight; 1 hour = 4 chart bars. The last hour is incomplete.
const START = 1_700_006_400;
const candles = Array.from({ length: 4 * 60 + 2 }, (_, index) => {
  const close = 2000 + Math.sin(index / 9) * 12 + index * 0.05;

  return {
    time: START + index * 900,
    open: close - Math.cos(index) * 0.7,
    high: close + 1 + (index % 3) * 0.2,
    low: close - 1 - (index % 4) * 0.2,
    close,
    volume: 10 + (index % 7),
  };
});
const meta = { ticker: 'XAUUSD', tickerid: 'XAUUSD', tfSeconds: 900, timezone: 'UTC' };

function run(source: string, lastForming = false): PineResult {
  const request: PineRequest = {
    rid: 1,
    type: 'run',
    source,
    bars: pineBars(candles),
    meta,
    lastForming,
  };

  return new PineSession().execute(request);
}

const values = (result: PineResult, plot = 0) =>
  Array.from(result.outputs!.plots[plot]!.values, (value) =>
    Number.isNaN(value) ? null : Number(value.toFixed(9)),
  );

describe('indicator(timeframe=...) declaration timeframe', () => {
  it('parses the declaration and ignores empty, chart-or-lower and strategy timeframes', () => {
    const decl = (extra: object) =>
      ({ kind: 'indicator', title: 'x', overlay: false, ...extra }) as PineDeclaration;
    expect(declarationTimeframe(decl({ timeframe: '' }), 900)).toBe('chart');
    expect(declarationTimeframe(decl({}), 900)).toBe('chart');
    expect(declarationTimeframe(decl({ timeframe: '15' }), 900)).toBe('lower');
    expect(declarationTimeframe(decl({ timeframe: '5' }), 900)).toBe('lower');
    expect(
      declarationTimeframe({ ...decl({ timeframe: '60' }), kind: 'strategy' }, 900),
    ).toBe('chart');
    expect(declarationTimeframe(decl({ timeframe: '60' }), 900)).toMatchObject({
      sec: 3600,
      kind: 'sec',
      gaps: true,
    });
    expect(
      declarationTimeframe(decl({ timeframe: '1D', timeframe_gaps: false }), 900),
    ).toMatchObject({ sec: 86_400, gaps: false });
    expect(declarationTimeframe(decl({ timeframe: 'W' }), 900)).toMatchObject({
      kind: 'week',
      sec: 604_800,
    });
    expect(declarationTimeframe(decl({ timeframe: '3M' }), 900)).toMatchObject({
      kind: 'month',
      n: 3,
    });
    expect(() => declarationTimeframe(decl({ timeframe: '1x' }), 900)).toThrow(
      "invalid timeframe '1x'",
    );
  });

  it('aggregates chart bars and maps each higher bar to the chart bar where it closes', () => {
    const frame = declarationTimeframe(
      {
        kind: 'indicator',
        title: 'x',
        overlay: false,
        timeframe: '60',
      } as PineDeclaration,
      900,
    );
    if (typeof frame === 'string') {
      throw new Error('expected a higher timeframe');
    }
    const mapping = frameMapping(pineBars(candles), frame, 900);
    expect(mapping.bars.t).toHaveLength(61);
    expect(mapping.bars.h[0]).toBe(
      Math.max(...candles.slice(0, 4).map((bar) => bar.high)),
    );
    expect(mapping.bars.c[0]).toBe(candles[3]!.close);
    expect(mapping.forming).toBe(true);
    expect(Array.from(mapping.source.slice(0, 8))).toEqual([
      -1, -1, -1, 0, -1, -1, -1, 1,
    ]);
    // The forming hour shows on the last loaded bar.
    expect(mapping.source.at(-1)).toBe(60);
    expect(mapping.closeIndex.slice(0, 2)).toEqual([3, 7]);
  });

  it('equals request.security with lookahead off, with and without gaps', () => {
    for (const gaps of [true, false]) {
      const declared = run(
        [
          '//@version=6',
          `indicator("D", timeframe="60", timeframe_gaps=${gaps})`,
          'plot(ta.sma(close, 4))',
          'plot(bar_index)',
        ].join('\n'),
      );
      const requested = run(
        [
          '//@version=6',
          'indicator("R")',
          `plot(request.security(syminfo.tickerid, "60", ta.sma(close, 4), ${
            gaps ? 'barmerge.gaps_on' : 'barmerge.gaps_off'
          }))`,
        ].join('\n'),
      );
      expect(declared.errors).toBeUndefined();
      expect(requested.errors).toBeUndefined();
      const own = values(declared);
      // Hours have no history before the first loaded bar; compare where both have data.
      expect(own.slice(20, -1)).toEqual(values(requested).slice(20, -1));
      // bar_index counts hours, shown on the chart bar where each hour closes.
      expect(values(declared, 1).slice(0, 8)).toEqual(
        gaps
          ? [null, null, null, 0, null, null, null, 1]
          : [null, null, null, 0, 0, 0, 0, 1],
      );
      expect(declared.outputs!.n).toBe(candles.length);
    }
  });

  it('keeps var state of completed hours and reports timeframe.period on the higher timeframe', () => {
    const result = run(
      [
        '//@version=6',
        'indicator("V", timeframe="60", timeframe_gaps=false)',
        'var int hours = 0',
        'hours += 1',
        'if timeframe.period != "60" or timeframe.main_period != "15"',
        '    runtime.error(timeframe.period + "/" + timeframe.main_period)',
        'plot(hours)',
      ].join('\n'),
    );
    expect(result.errors).toBeUndefined();
    const counted = values(result);
    expect(counted[3]).toBe(1);
    expect(counted[7]).toBe(2);
    expect(counted[239]).toBe(60);
    expect(counted.at(-1)).toBe(61);
  });

  it('moves bar_index drawing coordinates to chart bars and keeps bar_time ones', () => {
    const result = run(
      [
        '//@version=6',
        'indicator("L", overlay=true, timeframe="60")',
        'if bar_index == 2',
        '    line.new(bar_index - 1, close, bar_index + 2, close)',
        '    label.new(time, high, "t", xloc=xloc.bar_time)',
        '    box.new(bar_index - 2, high, bar_index, low)',
      ].join('\n'),
    );
    expect(result.errors).toBeUndefined();
    const drawings = result.outputs!.drawings as {
      lines: { x1: number; x2: number }[];
      labels: { x: number }[];
      boxes: { left: number; right: number }[];
    };
    // Hour 1 closes on chart bar 7, hour 2 on 11; hour 4 is past nothing (still in data: 19).
    expect(drawings.lines[0]).toMatchObject({ x1: 7, x2: 19 });
    expect(drawings.boxes[0]).toMatchObject({ left: 3, right: 11 });
    expect(drawings.labels[0]!.x).toBe((START + 2 * 3600) * 1000);
  });

  it('warns and runs on the chart timeframe when the declared one is not higher', () => {
    const result = run(
      ['//@version=6', 'indicator("Low", timeframe="5")', 'plot(bar_index)'].join('\n'),
    );
    expect(result.ok).toBe(true);
    expect(values(result).at(-1)).toBe(candles.length - 1);
    expect(result.warnings?.[0]?.message).toContain(
      'not higher than the chart timeframe',
    );
  });

  it('reports an invalid declaration timeframe', () => {
    const result = run(
      ['//@version=6', 'indicator("Bad", timeframe="abc")', 'plot(close)'].join('\n'),
    );
    expect(result.ok).toBe(false);
    expect(result.errors?.[0]?.message).toContain("invalid timeframe 'abc'");
    const compiled = new PineSession().execute({
      rid: 2,
      type: 'compile',
      source: ['//@version=6', 'indicator("Bad", timeframe="abc")', 'plot(close)'].join(
        '\n',
      ),
      meta,
    });
    expect(compiled.ok).toBe(false);
    expect(compiled.errors?.[0]?.message).toContain("invalid timeframe 'abc'");
  });

  it('reports runtime errors on the chart bar where the higher bar closes', () => {
    const result = run(
      [
        '//@version=6',
        'indicator("E", timeframe="60")',
        'if bar_index == 2',
        '    runtime.error("boom")',
        'plot(close)',
      ].join('\n'),
    );
    expect(result.ok).toBe(false);
    // Hour 2 closes on chart bar 11.
    expect(result.errors?.[0]?.bar).toBe(11);
  });
});
