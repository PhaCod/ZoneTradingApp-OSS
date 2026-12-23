import { describe, expect, it } from 'vitest';
import {
  PINE_CONSTRUCTS,
  PINE_FUNCTIONS,
  PINE_LIMITS,
  PINE_UNSUPPORTED,
  PINE_VARIABLES,
  pineCapabilityPrompt,
} from '../../../src/features/pine/ai/pineCapabilities.ts';
import {
  PINE_BAR_LIMIT,
  PINE_DATASET_LIMIT,
  PINE_SOURCE_LIMIT,
  PINE_TIMEOUT_MS,
  PINE_VALIDATE_BARS,
} from '../../../src/features/pine/runtime/limits.ts';
import { PineSession } from '../../../src/features/pine/runtime/session.ts';

const meta = { ticker: 'XAUUSD', tickerid: 'XAUUSD', tfSeconds: 900, timezone: 'UTC' };
const compile = (body: string) =>
  new PineSession().execute({
    rid: 1,
    type: 'compile',
    source: `//@version=6\nindicator("probe")\n${body}\nplot(close)`,
    meta,
  });
const MISSING =
  /Could not find function|Undeclared identifier|is not supported|is not available/;

describe('Pine capability reference', () => {
  it('lists only functions the compiler knows', () => {
    const missing: string[] = [];
    for (const [namespace, names] of Object.entries(PINE_FUNCTIONS)) {
      for (const name of names) {
        const full = namespace ? `${namespace}.${name}` : name;
        const message = compile(`x = ${full}()`).errors?.[0]?.message ?? '';
        if (MISSING.test(message)) {
          missing.push(`${full}: ${message}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('lists only variables and constants the compiler knows', () => {
    const missing = PINE_VARIABLES.filter((name) => !compile(`x = ${name}`).ok);
    expect(missing).toEqual([]);
  });

  it('keeps limits in step with the Worker', () => {
    expect(PINE_LIMITS).toMatchObject({
      sourceCharacters: PINE_SOURCE_LIMIT,
      bars: PINE_BAR_LIMIT,
      validationBars: PINE_VALIDATE_BARS,
      externalDatasets: PINE_DATASET_LIMIT,
      timeoutMs: PINE_TIMEOUT_MS,
    });
  });

  it('compiles the listed constructs', () => {
    const source = [
      '//@version=6',
      'indicator("constructs", overlay=true, max_lines_count=500)',
      'enum Side',
      '    long',
      '    short',
      'type Swing',
      '    float price',
      '    int index = 0',
      'method mid(Swing this, float other) => (this.price + other) / 2',
      'pair(x) =>',
      '    [x, x * 2]',
      'var int counter = 0',
      'varip float ticks = 0.0',
      'counter += 1',
      'var array<float> values = array.new<float>()',
      'values.push(close)',
      'if values.size() > 5',
      '    values.shift()',
      'var map<string, float> levels = map.new<string, float>()',
      'levels.put("close", close)',
      'm = matrix.new<float>(2, 2, 0.0)',
      'total = 0.0',
      'for [i, v] in values',
      '    total += v * i',
      'for k = 0 to 3 by 1',
      '    if k == 2',
      '        break',
      'j = 0',
      'while j < 2',
      '    j += 1',
      'side = close > open ? Side.long : Side.short',
      'label_text = switch side',
      '    Side.long => "L"',
      '    => "S"',
      '[a, b] = pair(close)',
      's = Swing.new(high, bar_index)',
      'plot(s.mid(nz(close[1], close)), "mid")',
      'if barstate.islast',
      '    line.new(bar_index - 5, a, bar_index, b)',
      '    label.new(bar_index, high, label_text)',
      'plot(ta.ema(close, 9) + m.get(0, 0) + levels.get("close") * 0 + total * 0)',
      'plot(values.get(-1), show_last=10, trackprice=true, linestyle=plot.linestyle_dotted)',
      'bgcolor(close > open ? color.new(color.green, 90) : na, offset=-1, show_last=20)',
      'barcolor(close > open ? color.lime : na, display=display.none)',
      'plotarrow(close - open, offset=-1, display=display.pane)',
      'for tf in array.from("60", "240")',
      '    total += nz(request.security(syminfo.tickerid, tf, close)) * 0',
      'y = if close > open',
      '    1',
      'else',
      '    -1',
    ].join('\n');
    const result = new PineSession().execute({ rid: 1, type: 'compile', source, meta });
    expect(result.errors).toBeUndefined();
  });

  it('lists unsupported entries that really fail to compile', () => {
    for (const entry of PINE_UNSUPPORTED) {
      const result = compile(entry.example);
      expect(result.ok, entry.name).toBe(false);
    }
  });

  it('compiles request.security inside a function that uses its parameters', () => {
    const result = compile(
      [
        'htfMa(src, len, tf) =>',
        '    request.security(syminfo.tickerid, tf, ta.ema(src, len))',
        'x = htfMa(close, 20, "60")',
      ].join('\n'),
    );
    expect(result.errors).toBeUndefined();
  });

  it('runs an indicator declared on a higher timeframe', () => {
    const source = [
      '//@version=6',
      'indicator("mtf", timeframe="60", timeframe_gaps=false)',
      'if timeframe.period != "60"',
      '    runtime.error(timeframe.period)',
      'plot(ta.ema(close, 3))',
    ].join('\n');
    const bars = {
      t: Array.from({ length: 40 }, (_, index) => 1_700_006_400 + index * 900),
      o: Array.from({ length: 40 }, () => 1),
      h: Array.from({ length: 40 }, () => 2),
      l: Array.from({ length: 40 }, () => 0.5),
      c: Array.from({ length: 40 }, (_, index) => 1 + index * 0.01),
      v: Array.from({ length: 40 }, () => 1),
    };
    const result = new PineSession().execute({
      rid: 1,
      type: 'run',
      source,
      bars,
      meta,
    });
    expect(result.errors).toBeUndefined();
    expect(
      PINE_CONSTRUCTS.some((entry) => entry.startsWith('indicator(timeframe=')),
    ).toBe(true);
  });

  it('renders a bounded prompt with rules and unsupported feeds', () => {
    const prompt = pineCapabilityPrompt();
    expect(prompt).toContain('ta.{');
    expect(prompt).toContain('request.{currency_rate,security,security_lower_tf}');
    expect(prompt).toContain('no fundamental data feed');
    expect(prompt.length).toBeLessThan(12_000);
  });
});
