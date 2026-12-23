import { describe, expect, it } from 'vitest';
import { upgradePineSource } from '../../../src/features/pine/runtime/legacy-upgrade.ts';
import {
  assertAvailableFeeds,
  doubleTwoSpaceIndent,
  normalizePineTransport,
  repairCStyleSyntax,
} from '../../../src/features/pine/runtime/source-repair.ts';
import { inferSymbolCurrencies } from '../../../src/features/pine/runtime/output.ts';
import { PineSession } from '../../../src/features/pine/runtime/session.ts';
import type { PineBars, PineDataset } from '../../../src/features/pine/runtime/types.ts';

const lines = (text: string) => text.split('\n').length;
const LDQ = String.fromCharCode(0x201c);
const RDQ = String.fromCharCode(0x201d);
const NBSP = String.fromCharCode(0xa0);
const meta = { ticker: 'EURUSD', tickerid: 'EURUSD', tfSeconds: 900, timezone: 'UTC' };

function bars(count: number, price = (index: number) => 100 + index): PineBars {
  const result: PineBars = { t: [], o: [], h: [], l: [], c: [], v: [] };
  for (let index = 0; index < count; index++) {
    const close = price(index);
    result.t.push(1_700_000_100 + index * 900);
    result.o.push(close);
    result.h.push(close + 1);
    result.l.push(close - 1);
    result.c.push(close);
    result.v.push(10);
  }

  return result;
}

describe('transport normalizer', () => {
  it('blanks fences and prose outside the first fenced block, keeping lines', () => {
    const source = [
      'Here is the script:',
      '```pine',
      '//@version=6',
      'indicator("x")',
      '```',
      'Enjoy!',
    ].join('\n');
    const result = normalizePineTransport(source);
    expect(result.fixes).toEqual(['markdown-fence']);
    expect(result.source.split('\n')).toEqual([
      '',
      '',
      '//@version=6',
      'indicator("x")',
      '',
      '',
    ]);
  });

  it('maps curly delimiters but keeps quotes inside ASCII strings and comments', () => {
    const source = [
      `indicator(${LDQ}Smart${RDQ})`,
      `t = "say ${LDQ}hi${RDQ}" // ${LDQ}note${RDQ}`,
    ].join('\n');
    const result = normalizePineTransport(source);
    expect(result.fixes).toEqual(['smart-quotes']);
    expect(result.source).toBe(
      ['indicator("Smart")', `t = "say ${LDQ}hi${RDQ}" // ${LDQ}note${RDQ}`].join('\n'),
    );
  });

  it('replaces NBSP outside strings only and is idempotent', () => {
    const source = `if true\n${NBSP.repeat(4)}x = "a${NBSP}b"`;
    const once = normalizePineTransport(source);
    expect(once.source).toBe(`if true\n    x = "a${NBSP}b"`);
    expect(normalizePineTransport(once.source)).toEqual({
      source: once.source,
      fixes: [],
    });
  });

  it('unescapes a single-line source with literal \\n but never a multi-line one', () => {
    const escaped = '//@version=6\\nindicator(\\"x\\")\\nplot(close)';
    expect(normalizePineTransport(escaped).source).toBe(
      '//@version=6\nindicator("x")\nplot(close)',
    );
    const real = 'indicator("x")\nlabel.new(bar_index, high, "a\\nb")';
    expect(normalizePineTransport(real).source).toBe(real);
  });

  it('re-indents consistent two-space blocks only', () => {
    expect(doubleTwoSpaceIndent('if a\n  b\n    c')).toBe('if a\n    b\n        c');
    expect(doubleTwoSpaceIndent('if a\n    b')).toBeNull();
    expect(doubleTwoSpaceIndent('if a\n\t b')).toBeNull();
    expect(doubleTwoSpaceIndent('f(a,\n   b)')).toBeNull();
  });

  it('reports unavailable feeds with their line, ignoring strings and comments', () => {
    expect(() =>
      assertAvailableFeeds('x = 1 // request.earnings(a)\ns = "request.financial("'),
    ).not.toThrow();
    expect(() =>
      assertAvailableFeeds('a = 1\nb = request.economic("US", "GDP")'),
    ).toThrow(
      expect.objectContaining({ line: 2, message: expect.stringContaining('economic') }),
    );
    expect(() => assertAvailableFeeds('r = footprint.poc(fp)')).toThrow(/footprint/);
  });
});

describe('deprecated when= rewrite', () => {
  it('guards v5 order calls and keeps every line', () => {
    const source = [
      '//@version=5',
      'strategy("w")',
      'strategy.entry("L", strategy.long, when=close > open)',
      'strategy.close("L",',
      '     when=close < open)',
      'strategy.exit("X", "L", when=true, loss=10)',
    ].join('\n');
    const upgraded = upgradePineSource(source);
    expect(lines(upgraded.source)).toBe(lines(source));
    expect(upgraded.legacyVersion).toBeNull();
    expect(upgraded.source.split('\n').slice(2)).toEqual([
      '(close > open) ? strategy.entry("L", strategy.long) : na',
      '(close < open) ? strategy.close("L"',
      '     ) : na',
      '(true) ? strategy.exit("X", "L", loss=10) : na',
    ]);
  });

  it('skips orders on bars where the condition is false', () => {
    const run = (condition: string) =>
      new PineSession().execute({
        rid: 1,
        type: 'run',
        source: [
          '//@version=5',
          'strategy("w", overlay=true)',
          `strategy.entry("L", strategy.long, when=${condition})`,
          'strategy.close("L", when=bar_index % 5 == 0)',
          'plot(close)',
        ].join('\n'),
        bars: bars(60),
        meta,
      });
    expect(run('false').outputs?.strategy?.trades).toHaveLength(0);
    expect(run('bar_index % 5 == 2').outputs?.strategy?.trades.length).toBeGreaterThan(5);
  });

  it('repairs v6 when= only as a retry, with a warning naming the removal', () => {
    expect(
      upgradePineSource(
        '//@version=6\nstrategy("w")\nstrategy.entry("L", strategy.long, when=true)',
      ).changed,
    ).toBe(false);
    const result = new PineSession().execute({
      rid: 1,
      type: 'compile',
      source:
        '//@version=6\nstrategy("w")\nstrategy.entry("L", strategy.long, when=true)',
      meta,
    });
    expect(result.ok).toBe(true);
    expect(result.warnings?.map((entry) => entry.message)).toEqual([
      expect.stringContaining('when= was removed in Pine v6'),
    ]);
  });

  it('still reports an unrelated v6 error instead of the repair', () => {
    const result = new PineSession().execute({
      rid: 1,
      type: 'compile',
      source:
        '//@version=6\nstrategy("w")\nstrategy.entry("L", strategy.long, when=nosuch)',
      meta,
    });
    expect(result.ok).toBe(false);
    expect(result.errors?.[0]?.message).toContain("Undeclared identifier 'nosuch'");
    expect(result.warnings).toBeUndefined();
  });
});

describe('C-style syntax repair', () => {
  it('rewrites operators outside strings/comments and keeps every line', () => {
    const source = [
      'a = x && y || !z',
      'b = x != y and s == "a && !b" // c || d',
      'c = !(p)&&q',
    ].join('\n');
    const result = repairCStyleSyntax(source);
    expect(result?.fixes).toEqual(['c-operators']);
    expect(result?.source.split('\n')).toEqual([
      'a = x and y or not z',
      'b = x != y and s == "a && !b" // c || d',
      'c = not (p) and q',
    ]);
    expect(repairCStyleSyntax('a = x != y')).toBeNull();
  });

  it('blanks block comments without moving code to another line', () => {
    const source = ['/*', ' * header', '*/', 'x = 1 /* tail */', 'y = "/* kept */"'].join(
      '\n',
    );
    const result = repairCStyleSyntax(source);
    expect(result?.fixes).toEqual(['block-comments']);
    const out = result!.source.split('\n');
    expect(out.slice(0, 3)).toEqual(['', '', '']);
    expect(out[3]!.trimEnd()).toBe('x = 1');
    expect(out[4]).toBe('y = "/* kept */"');
  });

  it('drops statement-ending semicolons and maps JS/Python words, never members', () => {
    const source = [
      'x = close > open ? close : null; // note;',
      'b = True',
      'if b',
      '    y = 1',
      'elif False',
      '    s = "a; null; True"',
      'z = foo.null + True_value; w = 1',
    ].join('\n');
    const result = repairCStyleSyntax(source);
    expect(result?.fixes).toEqual(['foreign-keywords', 'semicolons']);
    expect(result?.source.split('\n')).toEqual([
      'x = close > open ? close : na // note;',
      'b = true',
      'if b',
      '    y = 1',
      'else if false',
      '    s = "a; null; True"',
      'z = foo.null + True_value; w = 1',
    ]);
  });

  it('is applied by the session only after the source fails, with warnings', () => {
    const result = new PineSession().execute({
      rid: 1,
      type: 'compile',
      source: [
        '//@version=6',
        '/* generated */',
        'indicator("c")',
        'plot(close > open && !(volume > 0) ? 1 : 0)',
      ].join('\n'),
      meta,
    });
    expect(result.ok).toBe(true);
    expect(result.warnings?.map((entry) => entry.message)).toEqual([
      expect.stringContaining('/* */ block comments'),
      expect.stringContaining('C-style &&'),
    ]);
  });
});

describe('tolerant v4 names under a v5/v6 header', () => {
  const source = [
    '//@version=5',
    'study("t", overlay=true)',
    'len = input(14, title="Length", type=input.integer)',
    'plot(ema(close, len))',
  ].join('\n');

  it('is opt-in and reports the renamed names', () => {
    expect(upgradePineSource(source).changed).toBe(false);
    const tolerant = upgradePineSource(source, { tolerantV4Names: true });
    expect(tolerant.renamed).toEqual(['ema', 'input', 'input.integer', 'study']);
    expect(tolerant.source.split('\n')).toEqual([
      '//@version=5',
      'indicator("t", overlay=true)',
      'len = input.int(14, title="Length")',
      'plot(ta.ema(close, len))',
    ]);
  });

  it('is applied by the session only after the source fails, with a warning', () => {
    const result = new PineSession().execute({ rid: 1, type: 'compile', source, meta });
    expect(result.ok).toBe(true);
    expect(result.warnings?.[0]?.message).toContain('Converted Pine v4 names');
  });

  it('does not rename names the script declares itself', () => {
    const own = '//@version=6\nindicator("t")\nrsi(x) => x * 2\nplot(rsi(close))';
    const result = new PineSession().execute({
      rid: 1,
      type: 'compile',
      source: own,
      meta,
    });
    expect(result.ok).toBe(true);
    expect(result.warnings).toBeUndefined();
  });

  it('reports the original diagnostic when no repair compiles', () => {
    const broken = '//@version=6\nindicator("t")\nplot(nosuchfn(close))';
    const result = new PineSession().execute({
      rid: 1,
      type: 'compile',
      source: broken,
      meta,
    });
    expect(result.errors?.[0]?.message).toContain(
      "Could not find function or function reference 'nosuchfn'",
    );
  });
});

describe('request.currency_rate', () => {
  const chart = bars(4);
  const rate = (
    from: string,
    to: string,
    datasets?: Record<string, PineDataset | null>,
  ) =>
    new PineSession().execute({
      rid: 1,
      type: 'run',
      source: [
        '//@version=6',
        'indicator("fx")',
        `plot(request.currency_rate("${from}", "${to}"))`,
      ].join('\n'),
      bars: chart,
      meta,
      datasets,
    });

  it('returns 1 for the same currency and an error for invalid ones', () => {
    expect(Array.from(rate('USD', 'usd').outputs!.plots[0]!.values)).toEqual([
      1, 1, 1, 1,
    ]);
    expect(rate('US', 'EUR').errors?.[0]?.message).toContain("invalid currency 'US'");
  });

  it('requests the direct pair first, then the inverse, then reads closes', () => {
    expect(rate('EUR', 'USD').needs?.map((need) => need.key)).toEqual(['EURUSD@15']);
    expect(
      rate('EUR', 'USD', { 'EURUSD@15': null }).needs?.map((need) => need.key),
    ).toEqual(['USDEUR@15']);
    const rates = { ...bars(4, () => 0.8), srcSec: 900 };
    expect(
      rate('EUR', 'USD', { 'EURUSD@15': null, 'USDEUR@15': rates }).outputs!.plots[0]!
        .values[3],
    ).toBeCloseTo(1.25);
    expect(rate('USD', 'EUR', { 'USDEUR@15': rates }).outputs!.plots[0]!.values[3]).toBe(
      0.8,
    );
  });

  it('warns once when neither pair is available', () => {
    const result = rate('EUR', 'JPY', { 'EURJPY@15': null, 'JPYEUR@15': null });
    expect(
      result.warnings?.filter((item) => item.message.includes('EURJPY')),
    ).toHaveLength(1);
  });

  it('runs inside a script through the dataset round-trip', () => {
    const source = [
      '//@version=6',
      'indicator("fx")',
      'plot(close * request.currency_rate("EUR", "USD"))',
    ].join('\n');
    const first = new PineSession().execute({
      rid: 1,
      type: 'run',
      source,
      bars: chart,
      meta,
    });
    expect(first.needs?.map((need) => need.key)).toEqual(['EURUSD@15']);
    const second = new PineSession().execute({
      rid: 2,
      type: 'run',
      source,
      bars: chart,
      meta,
      datasets: { 'EURUSD@15': { ...bars(4, () => 2), srcSec: 900 } },
    });
    expect(Array.from(second.outputs!.plots[0]!.values)).toEqual([200, 202, 204, 206]);
  });

  it('infers syminfo currencies from FX and crypto tickers', () => {
    expect(inferSymbolCurrencies('XAUUSD')).toEqual({
      basecurrency: 'XAU',
      currency: 'USD',
    });
    expect(inferSymbolCurrencies('BINANCE:BTCUSDT')).toEqual({
      basecurrency: 'BTC',
      currency: 'USDT',
    });
    expect(inferSymbolCurrencies('USDJPY.m')).toEqual({
      basecurrency: 'USD',
      currency: 'JPY',
    });
    expect(inferSymbolCurrencies('USTEC')).toBeNull();
  });
});
