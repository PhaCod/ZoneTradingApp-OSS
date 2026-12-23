import { describe, expect, it } from 'vitest';
import { upgradePineSource } from '../../../src/features/pine/runtime/legacy-upgrade.ts';
import { PineSession } from '../../../src/features/pine/runtime/session.ts';
import { pineBars } from '../../../src/features/pine/runtime/bars.ts';
import { raidBars } from '../market-studies/fixtures.ts';

const run = (source: string) =>
  new PineSession().execute({ rid: 1, type: 'run', source, bars: pineBars(raidBars) });

const finite = (values: ArrayLike<number> | undefined) =>
  Array.from(values ?? []).filter((value) => Number.isFinite(value)).length;

describe('legacy Pine upgrade', () => {
  it('runs a versionless v1 script with bare colours, typed inputs and global ta/math calls', () => {
    const source = [
      'study(title="VWAP Candles", overlay=true)',
      'C = vwap(close)',
      'O = vwap(open)',
      'left = input(title="# bars", type=integer, defval=30)',
      'q = barssince(low <= lowest(left))',
      'col = O > C?red:lime',
      'mid = avg(O, C)',
      'plotcandle(O, vwap(high), vwap(low), C, color=col)',
      'plot(mid, color=col, style=line)',
    ].join('\n');
    const upgraded = upgradePineSource(source);
    expect(upgraded.legacyVersion).toBe(1);
    expect(upgraded.source).toContain('indicator(title=');
    expect(upgraded.source).toContain('input.int(title="# bars", defval=30)');
    expect(upgraded.source).toContain('ta.barssince(low <= ta.lowest(left))');
    expect(upgraded.source).toContain('O > C?color.red:color.lime');
    expect(upgraded.source).toContain('style=plot.style_line');
    const result = run(source);
    expect(result.errors).toBeUndefined();
    expect(result.legacyVersion).toBe(1);
    expect(result.inputs?.[0]).toMatchObject({ kind: 'int' });
    const outputs = result.outputs as unknown as {
      plots: { values: number[] }[];
      candles: unknown[];
    };
    expect(finite(outputs.plots[0]!.values)).toBeGreaterThan(0);
    expect(outputs.candles).toHaveLength(1);
  });

  it('converts v4 inputs, study resolution and user functions without renaming user names', () => {
    const source = [
      '//@version=4',
      'study("OSCAR", resolution="")',
      'len = input(title="Len", defval=8)',
      'mode = input(title="Mode", defval="RMA", options=["RMA", "SMA"])',
      'src = input(title="Source", type=input.source, defval=close)',
      'sens = input(title="Sens", defval=0.5, step=0.1)',
      'ma(smoothing, value, len) =>',
      '    if smoothing == "RMA"',
      '        rma(value, len)',
      '    else',
      '        sma(value, len)',
      'range = highest(src, len) - lowest(src, len)',
      'osc = ma(mode, (src - lowest(src, len)) / range * 100, len)',
      'plot(osc, color=color.red)',
      'plotshape(crossover(osc, 50) and max(osc, 0) > sens, style=shape.triangleup, location=location.bottom)',
    ].join('\n');
    const upgraded = upgradePineSource(source);
    expect(upgraded.source.split('\n')).toHaveLength(source.split('\n').length);
    expect(upgraded.source).toContain('indicator("OSCAR", timeframe="")');
    expect(upgraded.source).toContain('input.string(title="Mode"');
    expect(upgraded.source).toContain('input.source(title="Source", defval=close)');
    expect(upgraded.source).toContain('input.float(title="Sens"');
    // A user variable named like a v4 builtin stays a user variable.
    expect(upgraded.source).toContain('range = ta.highest(src, len)');
    expect(upgraded.source).toContain('/ range * 100');
    expect(upgraded.source).toContain('osc = ma(mode,');
    const result = run(source);
    expect(result.errors).toBeUndefined();
    expect(result.legacyVersion).toBe(4);
    expect(result.inputs?.map((input) => input.kind)).toEqual([
      'int',
      'string',
      'source',
      'float',
    ]);
  });

  it('folds the removed transp argument into the colour, also in v5 sources', () => {
    const source = [
      '//@version=5',
      'indicator("VWAP", overlay = true)',
      'p1 = plot(close, color = #00FF00FF, style = plot.style_circles, transp = 10, linewidth = 1)',
      'p2 = plot(open, transp = 50)',
      'fill(p1, p2, color.blue, transp = 80)',
    ].join('\n');
    const upgraded = upgradePineSource(source);
    expect(upgraded.legacyVersion).toBeNull();
    expect(upgraded.source).toContain('color = color.new(#00FF00FF, 10), style');
    expect(upgraded.source).toContain('p2 = plot(open)');
    expect(upgraded.source).toContain('fill(p1, p2, color.new(color.blue, 80))');
    const result = run(source);
    expect(result.errors).toBeUndefined();
    expect(result.legacyVersion).toBeUndefined();
  });

  it('applies v4 default transparency, iff and renamed members', () => {
    const source = [
      '//@version=4',
      'study("x", overlay=true)',
      'up = close > open',
      'bgcolor(up ? color.green : na)',
      'bgcolor(color.new(color.red, 50))',
      'plot(iff(up, high, low))',
      'if up',
      '    label.new(bar_index, high, tostring(close), style=label.style_labeldown)',
      'plot(security(tickerid, "60", close))',
    ].join('\n');
    const upgraded = upgradePineSource(source).source;
    expect(upgraded).toContain('bgcolor(color.new(up ? color.green : na, 90))');
    expect(upgraded).toContain('bgcolor(color.new(color.red, 50))');
    expect(upgraded).toContain('plot((up ? high : low))');
    expect(upgraded).toContain('str.tostring(close), style=label.style_label_down');
    expect(upgraded).toContain('request.security(syminfo.tickerid, "60", close)');
    expect(run(source).errors).toBeUndefined();
  });

  it('leaves current v5/v6 sources and comments untouched', () => {
    const source = [
      '//@version=6',
      '// study(x) sma(close, 2) transp = 1',
      'indicator("t")',
      'max = input.int(3)',
      'plot(ta.sma(close, max))',
    ].join('\n');
    expect(upgradePineSource(source)).toEqual({
      source,
      legacyVersion: null,
      changed: false,
    });
  });
});
