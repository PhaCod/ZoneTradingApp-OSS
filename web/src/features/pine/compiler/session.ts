// ZoneTrading Pine engine session: the Worker contract (compile / run / validate)
// over the independent compiler and runtime. Source repairs, limits, declaration
// timeframes and output checks reuse the project's own runtime helpers.
import {
  declarationTimeframe,
  frameMapping,
  remapFrameOutputs,
} from '../runtime/declaration-timeframe.ts';
import { rewriteWhen, upgradePineSource } from '../runtime/legacy-upgrade.ts';
import {
  PINE_BAR_LIMIT,
  PINE_SOURCE_LIMIT,
  PINE_VALIDATE_BARS,
  validatePineAst,
} from '../runtime/limits.ts';
import { inferSymbolCurrencies, pineProducedOutput } from '../runtime/output.ts';
import {
  assertAvailableFeeds,
  doubleTwoSpaceIndent,
  normalizePineTransport,
  repairCStyleSyntax,
  type PineSyntaxFix,
  type PineTransportFix,
} from '../runtime/source-repair.ts';
import type {
  PineBars,
  PineDiagnostic,
  PineMeta,
  PineRequest,
  PineResult,
} from '../runtime/types.ts';
import { serializableInputs } from '../model/instances.ts';
import { compilePine } from './index.ts';
import type { Bars, RunMeta } from './runtime/core.ts';
import {
  IncrementalPineRunner,
  runPine,
  type RunResult,
} from './runtime/interpreter.ts';

const REINDENT_NOTE =
  'Re-indented two-space blocks to four spaces (TradingView requires 4 spaces or a tab).';
const WHEN_NOTE =
  'Wrapped strategy order calls that used when= in a condition; when= was removed in ' +
  'Pine v6 and TradingView rejects it.';
const TRANSPORT_NOTES: Partial<Record<PineTransportFix, string>> = {
  'escaped-newlines': 'Unescaped literal \\n sequences into line breaks.',
  'markdown-fence': 'Ignored Markdown code fences and text outside them.',
  'smart-quotes': 'Replaced typographic quotes around strings with ASCII quotes.',
  'unicode-spaces': 'Replaced non-ASCII spaces with ASCII spaces.',
};

const SYNTAX_NOTES: Record<PineSyntaxFix, string> = {
  'c-operators':
    'Replaced C-style &&, || and ! with and, or and not (TradingView rejects them).',
  'block-comments':
    'Removed /* */ block comments; Pine only has // line comments (TradingView rejects them).',
  semicolons: 'Removed statement-ending semicolons (TradingView rejects them).',
  'foreign-keywords':
    'Replaced null/None/True/False/elif with na/true/false/else if (TradingView rejects them).',
};

interface Prepared {
  source: string;
  repairs: PineDiagnostic[];
  /** v1–v4 (or versionless study) sources, which run with the v4 rules. */
  legacyVersion: number | null;
}

function legacyOf(source: string): number | null {
  const detected = upgradePineSource(source).legacyVersion;

  return detected != null && detected < 5 ? detected : null;
}

class CompileFailure extends Error {
  readonly line: number;

  constructor(message: string, line: number) {
    super(message);
    this.line = line;
  }
}

/**
 * Transport clean-up first; when the text still does not compile, try the documented
 * AI repairs and keep the first candidate that compiles. Otherwise the original
 * diagnostic is reported.
 */
function prepareSource(original: string): Prepared {
  const transport = normalizePineTransport(original);
  const repairs: PineDiagnostic[] = transport.fixes
    .map((fix) => TRANSPORT_NOTES[fix])
    .filter((message): message is string => Boolean(message))
    .map((message) => ({ message }));
  assertAvailableFeeds(transport.source);
  const compiled = compilePine(transport.source);
  const failure = compiled.diagnostics.find((item) => item.severity === 'error');
  if (!failure) {
    validatePineAst(compiled.script);

    return {
      source: transport.source,
      repairs,
      legacyVersion: legacyOf(transport.source),
    };
  }
  const candidates: { text: string; notes: string[] }[] = [];
  const cStyle = repairCStyleSyntax(transport.source);
  for (const [text, notes] of [
    [transport.source, []] as const,
    ...(cStyle
      ? [[cStyle.source, cStyle.fixes.map((fix) => SYNTAX_NOTES[fix])] as const]
      : []),
  ]) {
    if (text !== transport.source) {
      candidates.push({ text, notes: [...notes] });
    }
    const reindented = doubleTwoSpaceIndent(text);
    if (reindented != null) {
      candidates.push({ text: reindented, notes: [...notes, REINDENT_NOTE] });
    }
  }
  for (const candidate of [
    { text: transport.source, notes: [] as string[] },
    ...candidates,
  ]) {
    const rewritten = rewriteWhen(candidate.text);
    if (rewritten !== candidate.text) {
      candidates.push({ text: rewritten, notes: [...candidate.notes, WHEN_NOTE] });
    }
    const upgraded = upgradePineSource(candidate.text, { tolerantV4Names: true });
    if (upgraded.renamed?.length) {
      candidates.push({
        text: upgraded.source,
        notes: [
          ...candidate.notes,
          `Converted Pine v4 names to v5 namespaces (${upgraded.renamed.join(', ')}); ` +
            'TradingView rejects them under this //@version.',
        ],
      });
    }
  }
  for (const candidate of candidates) {
    const candidateCompiled = compilePine(candidate.text);
    if (!candidateCompiled.diagnostics.find((item) => item.severity === 'error')) {
      validatePineAst(candidateCompiled.script);

      return {
        source: candidate.text,
        repairs: [...repairs, ...candidate.notes.map((message) => ({ message }))],
        legacyVersion: legacyOf(transport.source),
      };
    }
  }
  throw new CompileFailure(failure.message, failure.line);
}

const toMs = (bars: PineBars): Bars => ({
  ...bars,
  t: bars.t.map((time) => time * 1000),
});

function runMeta(meta: PineMeta | undefined, lastForming: boolean): RunMeta {
  const base = meta ?? { ticker: '', tfSeconds: 60 };
  const inferred = base.currency
    ? null
    : inferSymbolCurrencies(base.tickerid ?? base.ticker);

  return {
    ...inferred,
    ...base,
    now: base.now === undefined ? undefined : base.now * 1000,
    visibleLeft: base.visibleLeft === undefined ? undefined : base.visibleLeft * 1000,
    visibleRight: base.visibleRight === undefined ? undefined : base.visibleRight * 1000,
    lastBarRealtime: lastForming,
  };
}

function checkBars(bars: PineBars) {
  const n = bars.t.length;
  if (
    n > PINE_BAR_LIMIT ||
    (Object.values(bars) as number[][]).some(
      (column) => column.length !== n || column.some((value) => !Number.isFinite(value)),
    )
  ) {
    throw new Error(`Invalid OHLCV input or more than ${PINE_BAR_LIMIT} bars.`);
  }
  if (bars.t.some((time, index) => index > 0 && time <= bars.t[index - 1]!)) {
    throw new Error('Pine bars must have unique ascending timestamps.');
  }
}

function runErrors(result: RunResult): PineDiagnostic[] {
  const compile = result.diagnostics
    .filter((item) => item.severity === 'error')
    .map((item) => ({ message: item.message, line: item.line }));

  return [
    ...compile,
    ...result.errors.map((item) => ({
      message: item.message,
      line: item.line,
      bar: item.bar,
    })),
  ];
}

function warnings(result: RunResult): PineDiagnostic[] {
  return [
    ...result.diagnostics
      .filter((item) => item.severity === 'warning')
      .map((item) => ({ message: item.message, line: item.line })),
    ...result.warnings,
  ];
}

export function engineError(error: unknown): PineResult {
  const detail = error as { message?: string; line?: number; bar?: number };

  return {
    ok: false,
    errors: [
      { message: detail?.message ?? String(error), line: detail?.line, bar: detail?.bar },
    ],
  };
}

/** One isolated script. The engine never receives application or broker APIs. */
export class EnginePineSession {
  private prepared: { key: string; value: Prepared } | null = null;
  private readonly runner = new IncrementalPineRunner();

  get lastIncrementalStats() {
    return this.runner.lastStats;
  }

  execute(request: PineRequest): PineResult {
    try {
      return request.type === 'validate' ? this.validate(request) : this.run(request);
    } catch (error) {
      this.prepared = null;
      this.runner.reset();

      return engineError(error);
    }
  }

  private prepare(source: string): Prepared {
    if (this.prepared?.key !== source) {
      this.prepared = { key: source, value: prepareSource(source) };
    }

    return this.prepared.value;
  }

  private validate(request: PineRequest): PineResult {
    const checked = new EnginePineSession().execute({ ...request, type: 'compile' });
    if (!checked.ok || !request.bars?.t.length) {
      return checked;
    }
    const bars = request.bars;
    const from = Math.max(0, bars.t.length - PINE_VALIDATE_BARS);
    const tail: PineBars = {
      t: bars.t.slice(from),
      o: bars.o.slice(from),
      h: bars.h.slice(from),
      l: bars.l.slice(from),
      c: bars.c.slice(from),
      v: bars.v.slice(from),
    };
    const result = new EnginePineSession().execute({
      ...request,
      type: 'run',
      bars: tail,
      lastForming: false,
    });
    const notes = [...(checked.warnings ?? []), ...(result.warnings ?? [])];
    if (!result.ok) {
      return notes.length ? { ...result, warnings: notes } : result;
    }
    const summary: PineResult = {
      ...result,
      ...(notes.length ? { warnings: notes } : {}),
    };
    delete summary.outputs;
    if (!notes.length) {
      delete summary.warnings;
    }
    if (!result.needs?.length && !pineProducedOutput(result.outputs)) {
      return {
        ...summary,
        ok: false,
        errors: [
          {
            message:
              `The script compiled and ran on ${tail.t.length} bars but produced no ` +
              'plots, shapes, colors, drawings or strategy trades.',
          },
        ],
      };
    }

    return summary;
  }

  private run(request: PineRequest): PineResult {
    if (!request.source.trim() || request.source.length > PINE_SOURCE_LIMIT) {
      throw new Error(`Pine source must contain 1–${PINE_SOURCE_LIMIT} characters.`);
    }
    const prepared = this.prepare(request.source);
    const repairs = prepared.repairs.length ? { warnings: prepared.repairs } : {};
    const legacy =
      prepared.legacyVersion == null ? {} : { legacyVersion: prepared.legacyVersion };
    const meta = runMeta(request.meta, request.lastForming ?? false);
    const chartSeconds = meta.tfSeconds;
    const datasets = Object.fromEntries(
      Object.entries(request.datasets ?? {}).map(([key, value]) => [
        key,
        value ? toMs(value) : null,
      ]),
    );
    if (request.type === 'compile') {
      // Inputs and the declaration come from one bar; runtime errors do not fail a compile.
      const bar = { t: [0], o: [1], h: [1], l: [1], c: [1], v: [1] };
      const result = runPine(prepared.source, {
        bars: bar,
        meta,
        inputs: request.inputs,
        timeoutMs: 2_000,
      });
      if (result.diagnostics.some((item) => item.severity === 'error')) {
        return { ok: false, errors: runErrors(result) };
      }
      declarationTimeframe(
        { ...result.decl!, ...result.declarationOptions } as never,
        chartSeconds,
      );

      return {
        ok: true,
        ...legacy,
        ...repairs,
        decl: result.decl!,
        inputs: serializableInputs(result.inputs),
      };
    }
    const bars = request.bars ?? { t: [], o: [], h: [], l: [], c: [], v: [] };
    checkBars(bars);
    const options = {
      bars: toMs(bars),
      meta,
      inputs: request.inputs,
      datasets,
    };
    let result: RunResult = this.runner.run(prepared.source, options);
    const frameWarnings: PineDiagnostic[] = [];
    // The declaration is known even when the chart-timeframe run fails, and a script
    // written for its declared timeframe may legitimately fail on chart bars.
    if (result.decl) {
      const frame = declarationTimeframe(
        { ...result.decl, ...result.declarationOptions } as never,
        chartSeconds,
      );
      if (frame === 'lower') {
        frameWarnings.push({
          message:
            'indicator(timeframe=...) is not higher than the chart timeframe; the script ' +
            'runs on the chart timeframe.',
        });
      } else if (frame !== 'chart' && bars.t.length) {
        // indicator(timeframe=…): the whole script runs on the higher timeframe and
        // its outputs map back to chart bars.
        const mapping = frameMapping(bars, frame, chartSeconds);
        result = runPine(prepared.source, {
          ...options,
          bars: toMs(mapping.bars),
          meta: {
            ...meta,
            tfSeconds: frame.sec,
            mainTfSeconds: chartSeconds,
            lastBarRealtime: mapping.forming || meta.lastBarRealtime,
          },
        });
        if (result.ok && result.outputs) {
          result = { ...result, outputs: remapFrameOutputs(result.outputs, mapping) };
        } else {
          result.errors.forEach((error) => {
            error.bar = mapping.closeIndex[error.bar] ?? error.bar;
          });
        }
      }
    }
    if (!result.ok) {
      return { ok: false, errors: runErrors(result) };
    }
    if (result.inputs.length > 500) {
      throw new Error('Pine supports at most 500 inputs per script.');
    }

    return {
      ok: true,
      ...legacy,
      decl: result.decl!,
      inputs: serializableInputs(result.inputs),
      outputs: result.outputs!,
      needs: result.needs,
      warnings: [...frameWarnings, ...warnings(result)],
    };
  }
}
