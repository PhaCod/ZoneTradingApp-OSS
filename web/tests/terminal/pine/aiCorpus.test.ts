import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PineSession } from '../../../src/features/pine/runtime/session.ts';
import { pineBars } from '../../../src/features/pine/runtime/bars.ts';
import { loadPineDataset } from '../../../src/features/pine/runtime/datasets.ts';
import { pineProducedOutput } from '../../../src/features/pine/runtime/output.ts';
import type { PineDataLoader } from '../../../src/features/pine/runtime/datasets.ts';
import type {
  PineDataset,
  PineRequest,
  PineResult,
} from '../../../src/features/pine/runtime/types.ts';
import type { Candle } from '../../../src/shared/types/market.ts';
import { TIMEFRAME_MS } from '../../../src/features/chart/timeframes.ts';

/**
 * Corpus of Pine v5/v6 scripts shaped like typical LLM (Zone AI) output. Every script
 * compiles and runs through the same PineSession the Worker uses, with the runner's
 * request.security dataset rounds emulated on deterministic fixture candles.
 *
 * KNOWN_GAPS records every script that currently fails and the exact first diagnostic.
 * Those cases assert today's failure so the suite stays green; once a gap is fixed the
 * assertion fails and the entry must be removed here. `phase` says where it fails:
 * the editor/Zone AI `compile` check, the chart `run`, or a run without any `output`.
 * See docs/architecture/pine.md "AI corpus gap catalogue".
 */
type Gap = { phase: 'compile' | 'run' | 'output'; error: string };
const KNOWN_GAPS: Record<string, Gap> = {
  // No offline fundamental/economic data feed exists; the message is explicit and stable.
  '53-request-fundamentals.pine': {
    phase: 'compile',
    error: 'request.earnings is not available: ZoneTrading has no fundamental data feed',
  },
  // A genuine script bug that TradingView also raises at run time. Compile-only checks
  // accept it; Zone AI's `validate` request reports it (asserted below).
  '60-ai-runtime-only-error.pine': {
    phase: 'run',
    error: 'array.get: index -1 out of bounds (array size 0)',
  },
};

const CORPUS = join(import.meta.dirname, 'corpus');
const files = readdirSync(CORPUS)
  .filter((name) => name.endsWith('.pine'))
  .sort();

// Deterministic 1-minute base series aligned to a UTC midnight (Wed 2023-11-15).
const BASE_START = 1_700_006_400;
const BASE_MINUTES = 15 * 640;
const base: Candle[] = Array.from({ length: BASE_MINUTES }, (_, index) => {
  const drift = Math.sin(index / 180) * 25 + Math.sin(index / 37) * 6 + index * 0.002;
  const open = 2000 + drift + Math.sin(index * 1.7) * 0.8;
  const close = 2000 + drift + Math.cos(index * 1.3) * 0.8;

  return {
    time: BASE_START + index * 60,
    open,
    high: Math.max(open, close) + 0.4 + (index % 7) * 0.05,
    low: Math.min(open, close) - 0.4 - (index % 5) * 0.05,
    close,
    volume: 50 + ((index * 37) % 113),
  };
});

function aggregate(seconds: number): Candle[] {
  const result: Candle[] = [];
  for (const bar of base) {
    const bucket = Math.floor(bar.time / seconds) * seconds;
    const last = result.at(-1);
    if (last && last.time === bucket) {
      result[result.length - 1] = {
        ...last,
        high: Math.max(last.high, bar.high),
        low: Math.min(last.low, bar.low),
        close: bar.close,
        volume: last.volume + bar.volume,
      };
    } else {
      result.push({ ...bar, time: bucket });
    }
  }

  return result;
}

const chartCandles = aggregate(15 * 60);
const loader: PineDataLoader = async (_symbol, timeframe) =>
  aggregate(TIMEFRAME_MS[timeframe as keyof typeof TIMEFRAME_MS] / 1000);

async function runLikeApp(source: string): Promise<{
  compile: PineResult;
  run: PineResult;
}> {
  const meta = {
    ticker: 'XAUUSD',
    tickerid: 'XAUUSD',
    tfSeconds: 900,
    timezone: 'UTC',
    mintick: 0.01,
    now: BASE_START + BASE_MINUTES * 60,
  };
  const compile = new PineSession().execute({ rid: 1, type: 'compile', source, meta });
  const session = new PineSession();
  const bars = pineBars(chartCandles);
  const datasets: Record<string, PineDataset | null> = {};
  let run: PineResult = { ok: false };
  for (let round = 0; round < 4; round++) {
    const request: PineRequest = {
      rid: 2,
      type: 'run',
      source,
      bars,
      meta,
      datasets: { ...datasets },
    };
    run = session.execute(request);
    const fresh = (run.needs ?? []).filter((need) => !(need.key in datasets));
    if (!run.ok || !fresh.length) {
      break;
    }
    for (const need of fresh) {
      datasets[need.key] = await loadPineDataset(
        need,
        bars,
        loader,
        new AbortController().signal,
        false,
      );
    }
  }

  return { compile, run };
}

function producedOutput(result: PineResult): boolean {
  return pineProducedOutput(result.outputs);
}

function firstError(result: { compile: PineResult; run: PineResult }): string {
  const diagnostic = result.compile.errors?.[0] ?? result.run.errors?.[0];

  return diagnostic ? `${diagnostic.message} (line ${diagnostic.line ?? '?'})` : '';
}

async function report(file: string) {
  const source = readFileSync(join(CORPUS, file), 'utf8');
  const result = await runLikeApp(source);
  if (process.env.PINE_CORPUS_REPORT) {
    const warnings = (result.run.warnings ?? []).map((entry) => entry.message);
    console.log(
      `[corpus] ${file}: ${firstError(result) || 'ok'}`,
      warnings.length ? `warnings=${JSON.stringify(warnings)}` : '',
    );
  }

  return result;
}

async function check(file: string): Promise<void> {
  const result = await report(file);
  expect(result.compile.errors, 'compile diagnostics').toBeUndefined();
  expect(result.run.errors, 'run diagnostics').toBeUndefined();
  expect(result.run.ok).toBe(true);
  expect(producedOutput(result.run), 'plots/drawings/strategy output').toBe(true);
}

describe('Zone AI-style Pine corpus', () => {
  it('contains at least forty realistic scripts', () => {
    expect(files.length).toBeGreaterThanOrEqual(40);
    for (const name of Object.keys(KNOWN_GAPS)) {
      expect(files, `stale KNOWN_GAPS entry ${name}`).toContain(name);
    }
  });

  for (const file of files) {
    const gap = KNOWN_GAPS[file];
    if (gap) {
      it(`${file} still shows its recorded gap (${gap.phase})`, async () => {
        const result = await report(file);
        if (gap.phase === 'output') {
          expect(result.compile.errors).toBeUndefined();
          expect(result.run.errors).toBeUndefined();
          expect(producedOutput(result.run)).toBe(false);

          return;
        }
        if (gap.phase === 'run') {
          expect(result.compile.ok, 'compile-only check accepts it').toBe(true);
        }
        const diagnostics = gap.phase === 'compile' ? result.compile : result.run;
        expect(diagnostics.ok).toBe(false);
        expect(diagnostics.errors?.[0]?.message).toContain(gap.error);
      });
    } else {
      it(`${file} compiles, runs and draws`, () => check(file));
    }
  }
});

describe('Zone AI validate request', () => {
  const meta = { ticker: 'XAUUSD', tickerid: 'XAUUSD', tfSeconds: 900, timezone: 'UTC' };
  const validate = (file: string) =>
    new PineSession().execute({
      rid: 1,
      type: 'validate',
      source: readFileSync(join(CORPUS, file), 'utf8'),
      bars: pineBars(chartCandles),
      meta,
    });

  it('reports runtime-only errors that a compile check accepts', () => {
    const result = validate('60-ai-runtime-only-error.pine');
    expect(result.ok).toBe(false);
    expect(result.errors?.[0]?.message).toContain('array.get: index -1 out of bounds');
    expect(result.errors?.[0]?.line).toBe(8);
    expect(result).not.toHaveProperty('outputs');
  });

  it('accepts a drawing script and returns its declaration and inputs', () => {
    const result = validate('01-ema-cross.pine');
    expect(result.errors).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(result.decl?.kind).toBe('indicator');
  });

  it('passes repaired transport artefacts and reports the repair once', () => {
    const result = validate('54-ai-markdown-fence.pine');
    expect(result.ok).toBe(true);
    expect(result.warnings?.map((entry) => entry.message)).toEqual([
      'Ignored Markdown code fences and text outside them.',
    ]);
  });

  it('fails a script that runs but produces nothing visible', () => {
    const result = new PineSession().execute({
      rid: 1,
      type: 'validate',
      source: ['//@version=6', 'indicator("Empty")', 'x = close * 2'].join('\n'),
      bars: pineBars(chartCandles),
      meta,
    });
    expect(result.ok).toBe(false);
    expect(result.errors?.[0]?.message).toContain('produced no plots');
  });
});
