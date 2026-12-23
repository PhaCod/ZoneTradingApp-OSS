/**
 * Pine-generation guide for Zone AI. Everything here is derived from the machine-checked
 * capability reference (features/pine/ai/pineCapabilities.ts) plus a few short corpus
 * scripts that tests compile and run, so the prompt cannot promise what the Worker
 * rejects. Core serves the generated text (BE/chart_assistant_pine_guide.json) as a
 * trusted system section; `node scripts/generate-pine-guide.ts` rewrites that file and
 * tests/terminal/pine/assistant-pine-guide.test.ts fails when it is stale.
 */
import {
  PINE_LIMITS,
  PINE_UNSUPPORTED,
  pineCapabilityPrompt,
} from '../../pine/ai/pineCapabilities.ts';

/** Passing corpus scripts (tests/terminal/pine/corpus) used as few-shot examples. */
export const PINE_FEW_SHOT_FILES = [
  '02-rsi-divergence-v6.pine',
  '12-wma-vwma-hma.pine',
  '67-order-blocks-udt.pine',
  '33-strategy-rsi-atr.pine',
  '69-mtf-trend-table.pine',
] as const;

export interface PineExample {
  name: string;
  source: string;
}

/** What to write instead of each unsupported feature (keys match PINE_UNSUPPORTED). */
export const PINE_UNSUPPORTED_SUBSTITUTES: Readonly<Record<string, string>> = {
  'request.earnings / request.dividends / request.splits / request.financial':
    'omit fundamentals and say they are unavailable; build the idea from OHLCV or request.security',
  'request.economic':
    'omit macro series and say they are unavailable; use price/volume of the chart symbol',
  'request.quandl / request.seed':
    'omit external datasets; use request.security on chart symbols instead',
  'request.footprint, footprint.*, volume_row.*':
    'approximate with volume, request.security_lower_tf bars or a simple bar-volume profile',
  'import of TradingView user libraries':
    'inline the needed functions as user functions inside the script',
};

/** Common model mistakes and the dialect form to write instead. */
export const PINE_AVOID: readonly (readonly [string, string])[] = [
  ['study(...)', 'indicator(...)'],
  ['security(...)', 'request.security(...)'],
  ['rsi/ema/sma/crossover/highest/... without a namespace', 'ta.rsi/ta.ema/ta.sma/...'],
  ['abs/max/round/... without a namespace', 'math.abs/math.max/math.round/...'],
  ['tostring(x)', 'str.tostring(x)'],
  ['input(14, type=input.integer)', 'input.int(14, "Length")'],
  ['color=color.red, transp=60', 'color=color.new(color.red, 60)'],
  ['iff(c, a, b)', 'c ? a : b'],
  ['strategy.entry(..., when=c)', 'an if c block containing strategy.entry(...)'],
  ['&& || ! null None True', 'and or not na na true'],
  ['plot(...) inside if/for', 'plot(cond ? value : na) at global scope'],
  [
    'line.new(...) every bar without var',
    'var line l = na; line.delete(l); l := line.new(...)',
  ],
];

const OVERLAY_RULES = [
  'overlay=true for price-scale output (moving averages, bands, levels, signals, boxes/lines/labels at prices).',
  'overlay=false for oscillators/volume (RSI, MACD, ADX, stochastic); they get their own pane and scale.',
  'Do not mix price-scale and oscillator plots in one script; propose two scripts instead.',
];

const HOUSE_STYLE = [
  'First line //@version=6, then indicator("Short title", overlay=...) or strategy(...).',
  'Inputs at the top with input.int/float/bool/string/color/source/timeframe, a title and minval where useful.',
  'camelCase names; one statement per line; blocks indented by exactly 4 spaces.',
  'Keep long calls on one line; when wrapping, indent the continuation by 2 or 6 spaces (never a multiple of 4).',
  'Assign every ta.* call to a global variable before using it in if/for/functions.',
  'Plot titles are short; colours use color.new(base, transparency) or #RRGGBB.',
  'Keep scripts focused (normally under 120 lines); short // comments only where helpful.',
];

function limits(): string {
  return [
    'Drawings: keep label/line/box objects in var variables or arrays, delete old ones;',
    'default 50 objects per type, raise with max_labels_count/max_lines_count/max_boxes_count (max 500).',
    `At most ${PINE_LIMITS.externalDatasets} request.security datasets,`,
    `${PINE_LIMITS.collectionElements} collection elements, ${PINE_LIMITS.inputs} inputs,`,
    `${PINE_LIMITS.sourceCharacters} source characters and ${PINE_LIMITS.timeoutMs / 1000}s run time.`,
  ].join(' ');
}

/** Compact dialect guide: capability reference plus generation rules. */
export function pineDialectGuide(): string {
  const unsupported = PINE_UNSUPPORTED.map(
    (entry) =>
      `- ${entry.name} (${entry.reason}) -> ${
        PINE_UNSUPPORTED_SUBSTITUTES[entry.name] ?? 'avoid it'
      }`,
  );

  return [
    pineCapabilityPrompt(),
    `Never write these (substitute):\n${unsupported.join('\n')}`,
    `Avoid -> write instead:\n${PINE_AVOID.map(([bad, good]) => `- ${bad} -> ${good}`).join('\n')}`,
    `Overlay:\n- ${OVERLAY_RULES.join('\n- ')}`,
    `Limits: ${limits()}`,
    `House style:\n- ${HOUSE_STYLE.join('\n- ')}`,
    'Return the complete script in pine.source (a JSON string: escape newlines as \\n, ' +
      'no Markdown fences). It is compiled and run on the chart before the user sees it; ' +
      'compiler errors come back with line numbers for a corrected complete script.',
  ].join('\n\n');
}

/** Few-shot block; example sources are inserted verbatim. */
export function pineExamplesPrompt(examples: readonly PineExample[]): string {
  return [
    'Verified examples (they compile and run in ZoneTrading; copy their idioms):',
    ...examples.map((example) => `--- ${example.name}\n${example.source.trim()}`),
  ].join('\n');
}

export interface PineGuideDocument {
  /** Bump when the document shape changes. */
  schema: 1;
  examples: string[];
  /** Full guide for Pine requests. */
  text: string;
  /** Guide without examples, used when a context budget cannot fit `text`. */
  compact: string;
}

export function buildPineGuide(examples: readonly PineExample[]): PineGuideDocument {
  const compact = pineDialectGuide();

  return {
    schema: 1,
    examples: examples.map((example) => example.name),
    text: `${compact}\n\n${pineExamplesPrompt(examples)}`,
    compact,
  };
}

/** Exact file content of Core's BE/chart_assistant_pine_guide.json. */
export function serializePineGuide(examples: readonly PineExample[]): string {
  return `${JSON.stringify(buildPineGuide(examples), null, 2)}\n`;
}

const PINE_INTENT =
  /\bpine\b|pinescript|\bscript\b|\bindicator\s*\(|\bstrategy\s*\(|\/\/@version|\bcode\b|\b(?:write|create|build|make|generate|code|convert|fix)\b[^.?!\n]{0,40}\b(?:indicator|strategy|oscillator|study)\b|(?:viết|tạo|code|sửa|lập trình)[^.?!\n]{0,40}(?:chỉ báo|indicator|chiến lược|strategy|script)/i;

/** True when a prompt asks for Pine code, so Core adds the Pine guide to the prompt. */
export function isPineRequest(
  prompt: string,
  options: { editor?: boolean; repair?: boolean } = {},
): boolean {
  return !!options.editor || !!options.repair || PINE_INTENT.test(prompt);
}
