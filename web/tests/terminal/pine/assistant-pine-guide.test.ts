import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PINE_AVOID,
  PINE_FEW_SHOT_FILES,
  PINE_UNSUPPORTED_SUBSTITUTES,
  buildPineGuide,
  isPineRequest,
  pineDialectGuide,
  serializePineGuide,
} from '../../../src/features/chart-assistant/model/pine-guide.ts';
import {
  PINE_AUTHORING_RULES,
  PINE_FUNCTIONS,
  PINE_UNSUPPORTED,
} from '../../../src/features/pine/ai/pineCapabilities.ts';
import { PineSession } from '../../../src/features/pine/runtime/session.ts';
import { pineBars } from '../../../src/features/pine/runtime/bars.ts';
import type { Candle } from '../../../src/shared/types/market.ts';

const CORPUS = join(import.meta.dirname, 'corpus');
const CORE_GUIDE = join(
  import.meta.dirname,
  '../../../../core/BE/chart_assistant_pine_guide.json',
);
const examples = PINE_FEW_SHOT_FILES.map((name) => ({
  name,
  source: readFileSync(join(CORPUS, name), 'utf8').replace(/\r\n/g, '\n'),
}));
const candles: Candle[] = Array.from({ length: 600 }, (_, index) => {
  const open = 2000 + Math.sin(index / 20) * 15 + Math.sin(index / 3) * 2;
  const close = open + Math.cos(index / 2) * 1.5;

  return {
    time: 1_700_006_400 + index * 900,
    open,
    high: Math.max(open, close) + 0.8,
    low: Math.min(open, close) - 0.8,
    close,
    volume: 100 + (index % 17),
  };
});

describe('Zone AI Pine guide', () => {
  it('uses three to five short few-shot scripts that compile cleanly and run with output', () => {
    expect(PINE_FEW_SHOT_FILES.length).toBeGreaterThanOrEqual(3);
    expect(PINE_FEW_SHOT_FILES.length).toBeLessThanOrEqual(5);
    for (const example of examples) {
      expect(example.source.length, example.name).toBeLessThan(2_000);
      expect(example.source, example.name).toMatch(/^\/\/@version=6\n/);
      const meta = { ticker: 'XAUUSD', tickerid: 'XAUUSD', tfSeconds: 900 };
      const compiled = new PineSession().execute({
        rid: 1,
        type: 'compile',
        source: example.source,
        meta,
      });
      expect(compiled.errors, example.name).toBeUndefined();
      // No Worker-side auto-repair note: the examples are exactly what TradingView accepts.
      expect(compiled.warnings ?? [], example.name).toEqual([]);
      const validated = new PineSession().execute({
        rid: 2,
        type: 'validate',
        source: example.source,
        bars: pineBars(candles),
        meta,
      });
      expect(validated.errors, example.name).toBeUndefined();
      expect(validated.ok, example.name).toBe(true);
    }
  });

  it('assembles the dialect guide from the capability reference', () => {
    const guide = pineDialectGuide();
    for (const rule of PINE_AUTHORING_RULES) {
      expect(guide).toContain(rule);
    }
    for (const name of ['request.security', 'ta.ema', 'box.new', 'table.cell']) {
      const [namespace, member] = name.split('.') as [string, string];
      expect(PINE_FUNCTIONS[namespace]).toContain(member);
      expect(guide).toContain(member);
    }
    for (const entry of PINE_UNSUPPORTED) {
      expect(PINE_UNSUPPORTED_SUBSTITUTES[entry.name], entry.name).toBeTruthy();
      expect(guide).toContain(`${entry.name} (${entry.reason}) -> `);
    }
    for (const [bad, good] of PINE_AVOID) {
      expect(guide).toContain(`- ${bad} -> ${good}`);
    }
    expect(guide).toContain('//@version=6');
    expect(guide).toContain('overlay=false for oscillators');
    expect(guide).toContain('max_boxes_count');
    expect(guide).toContain('4 spaces');
    expect(guide).not.toContain('```');
  });

  it('appends the verified examples verbatim after the compact guide', () => {
    const document = buildPineGuide(examples);
    expect(document.examples).toEqual([...PINE_FEW_SHOT_FILES]);
    expect(document.text.startsWith(document.compact)).toBe(true);
    for (const example of examples) {
      expect(document.text).toContain(`--- ${example.name}\n${example.source.trim()}`);
    }
    expect(document.compact.length).toBeLessThan(16_000);
    expect(document.text.length).toBeLessThan(24_000);
  });

  it.skipIf(!existsSync(CORE_GUIDE))(
    'matches the Core copy (regenerate with node scripts/generate-pine-guide.ts)',
    () => {
      expect(readFileSync(CORE_GUIDE, 'utf8')).toBe(serializePineGuide(examples));
    },
  );

  it('detects Pine requests from the editor, follow-up repairs and wording', () => {
    expect(isPineRequest('Analyze XAUUSD structure')).toBe(false);
    expect(isPineRequest('Mark support and resistance')).toBe(false);
    expect(isPineRequest('Make it blue', { repair: true })).toBe(true);
    expect(isPineRequest('Explain this', { editor: true })).toBe(true);
    for (const prompt of [
      'Create a Pine indicator',
      'write an RSI divergence indicator',
      'Build a strategy with ATR stops',
      'Viết chỉ báo EMA cắt nhau',
      'fix this script',
    ]) {
      expect(isPineRequest(prompt), prompt).toBe(true);
    }
  });
});
