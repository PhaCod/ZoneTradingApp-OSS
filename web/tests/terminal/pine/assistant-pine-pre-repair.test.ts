import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { preRepairPineSource } from '../../../src/features/chart-assistant/model/pine-pre-repair.ts';
import { PineSession } from '../../../src/features/pine/runtime/session.ts';

const compile = (source: string) =>
  new PineSession().execute({
    rid: 1,
    type: 'compile',
    source,
    meta: { ticker: 'XAUUSD', tfSeconds: 900 },
  });
const lines = (...items: string[]) => items.join('\n');

describe('Zone AI deterministic Pine pre-repair', () => {
  it('adds a missing //@version=6 header to clean v6 code', () => {
    const result = preRepairPineSource(
      lines('indicator("Mean", overlay=true)', 'plot(ta.sma(close, 20))'),
    );
    expect(result.fixes).toEqual(['version-header']);
    expect(result.source.split('\n')[0]).toBe('//@version=6');
    expect(compile(result.source)).toMatchObject({ ok: true });
    expect(compile(result.source).warnings ?? []).toEqual([]);
  });

  it('renames v4 study()/security()/bare ta names and declares v5 when no header exists', () => {
    const result = preRepairPineSource(
      lines(
        'study("HTF RSI", overlay=false)',
        'r = rsi(close, 14)',
        'h = security(syminfo.tickerid, "60", sma(close, 20))',
        'plot(r)',
        'plot(h)',
      ),
    );
    expect(result.fixes).toContain('v4-names');
    expect(result.fixes).toContain('version-header');
    expect(result.source).toContain('indicator("HTF RSI"');
    expect(result.source).toContain('ta.rsi(close, 14)');
    expect(result.source).toContain('request.security(syminfo.tickerid, "60", ta.sma(');
    expect(result.source).not.toMatch(/(^|[^.\w])(study|security|rsi|sma)\(/m);
    expect(result.source.startsWith('//@version=5\n')).toBe(true);
    expect(compile(result.source)).toMatchObject({ ok: true });
  });

  it('converts an explicit //@version=4 script to v5', () => {
    const result = preRepairPineSource(
      lines(
        '//@version=4',
        'study("Old", overlay=true)',
        'len = input(14, type=input.integer)',
        'plot(ema(close, len), color=color.red, transp=50)',
      ),
    );
    expect(result.fixes).toContain('legacy-version');
    expect(result.source).toContain('//@version=5');
    expect(result.source).toContain('input.int(14');
    expect(result.source).toContain('ta.ema(close, len)');
    expect(result.source).not.toContain('transp');
    expect(compile(result.source)).toMatchObject({ ok: true });
  });

  it('turns typed input() variants and transp= under a v5 header into v5 forms', () => {
    const result = preRepairPineSource(
      lines(
        '//@version=5',
        'indicator("Inputs", overlay=true)',
        'len = input(20, title="Length", type=input.integer)',
        'mult = input(2.0, "Mult", type=input.float)',
        'show = input(true, "Show", type=input.bool)',
        'basis = ta.sma(close, len)',
        'plot(show ? basis : na, color=color.blue, transp=40)',
        'plot(basis + mult, color=color.gray)',
      ),
    );
    expect(result.fixes).toEqual(expect.arrayContaining(['input-types', 'transp']));
    expect(result.source).toContain('input.int(20');
    expect(result.source).toContain('input.float(2.0');
    expect(result.source).toContain('input.bool(true');
    expect(result.source).not.toMatch(/\btransp\s*=/);
    expect(result.source).not.toMatch(/type\s*=\s*input\./);
    const compiled = compile(result.source);
    expect(compiled.ok).toBe(true);
    expect(compiled.warnings ?? []).toEqual([]);
  });

  it('re-indents wrapped continuation lines that would otherwise open a block', () => {
    const source = lines(
      '//@version=6',
      'indicator("Wrapped", overlay=true)',
      'longCond = close > open and',
      '    close > ta.sma(close, 20)',
      'total = high +',
      '    low',
      'plot(longCond ? total / 2 : na)',
    );
    const result = preRepairPineSource(source);
    expect(result.fixes).toEqual(['continuation-indent']);
    expect(result.source).toContain('\n      close > ta.sma(close, 20)');
    expect(result.source).toContain('\n      low');
    expect(compile(result.source)).toMatchObject({ ok: true });
  });

  it('doubles two-space block indentation and keeps wrapped arguments aligned', () => {
    const result = preRepairPineSource(
      lines(
        '//@version=6',
        'indicator("Two", overlay=true)',
        'var float level = na',
        'if close > open',
        '  level := close',
        '  if high > level',
        '    level := high',
        'plot(level)',
      ),
    );
    expect(result.fixes).toEqual(['block-indent']);
    expect(result.source).toContain(
      '\n    level := close\n    if high > level\n        level := high',
    );
    expect(compile(result.source)).toMatchObject({ ok: true });
  });

  it('removes transport artefacts and C-style operators before the Worker sees them', () => {
    const result = preRepairPineSource(
      [
        '```pine',
        '//@version=6',
        'indicator(“Ops”, overlay=true)',
        'bull = close > open && volume > 0;',
        'plot(bull ? close : na)',
        '```',
      ].join('\n'),
    );
    expect(result.fixes).toEqual(expect.arrayContaining(['transport', 'c-syntax']));
    expect(result.source).not.toContain('```');
    expect(result.source).toContain('indicator("Ops"');
    expect(result.source).toContain('close > open and volume > 0');
    expect(compile(result.source)).toMatchObject({ ok: true });
  });

  it('is idempotent and leaves already-valid scripts untouched', () => {
    const clean = lines(
      '//@version=6',
      'indicator("Clean", overlay=true)',
      'len = input.int(20, "Length")',
      'plot(ta.ema(close, len))',
    );
    expect(preRepairPineSource(clean)).toEqual({ source: clean, fixes: [] });
    const messy = preRepairPineSource('study("x")\nplot(sma(close, 5))');
    expect(preRepairPineSource(messy.source)).toEqual({
      source: messy.source,
      fixes: [],
    });
  });

  it('never breaks a corpus script that already compiles', () => {
    const corpus = join(import.meta.dirname, 'corpus');
    for (const name of readdirSync(corpus).filter((file) => file.endsWith('.pine'))) {
      const original = readFileSync(join(corpus, name), 'utf8');
      if (!compile(original).ok) {
        continue;
      }
      const repaired = preRepairPineSource(original);
      expect(
        compile(repaired.source).ok,
        `${name} after ${repaired.fixes.join(',')}`,
      ).toBe(true);
      expect(preRepairPineSource(repaired.source).source, `${name} idempotent`).toBe(
        repaired.source,
      );
    }
  });
});
