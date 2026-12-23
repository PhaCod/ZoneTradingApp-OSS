import { describe, expect, it } from 'vitest';
import { PineSession } from '../../../src/features/pine/runtime/session.ts';
import { pineBars } from '../../../src/features/pine/runtime/bars.ts';
import { loadPineDataset } from '../../../src/features/pine/runtime/datasets.ts';
import type {
  PineDataset,
  PineResult,
} from '../../../src/features/pine/runtime/types.ts';
import type { Candle } from '../../../src/shared/types/market.ts';
import { TIMEFRAME_MS } from '../../../src/features/chart/timeframes.ts';

// 15-minute chart over a deterministic 1-minute series aligned to UTC midnight.
const START = 1_700_006_400;
const minutes: Candle[] = Array.from({ length: 15 * 400 }, (_, index) => {
  const close = 100 + Math.sin(index / 90) * 8 + Math.cos(index / 13);
  const open = close - Math.sin(index * 0.7) * 0.5;

  return {
    time: START + index * 60,
    open,
    high: Math.max(open, close) + 0.3,
    low: Math.min(open, close) - 0.3,
    close,
    volume: 10 + (index % 17),
  };
});

function aggregate(seconds: number): Candle[] {
  const result: Candle[] = [];
  for (const bar of minutes) {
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

const bars = pineBars(aggregate(900));
const meta = { ticker: 'XAUUSD', tickerid: 'XAUUSD', tfSeconds: 900, timezone: 'UTC' };

async function run(source: string): Promise<PineResult> {
  const session = new PineSession();
  const datasets: Record<string, PineDataset | null> = {};
  let result: PineResult = { ok: false };
  for (let round = 0; round < 4; round++) {
    result = session.execute({
      rid: round,
      type: 'run',
      source,
      bars,
      meta,
      datasets: { ...datasets },
    });
    const fresh = (result.needs ?? []).filter((need) => !(need.key in datasets));
    if (!result.ok || !fresh.length) {
      break;
    }
    for (const need of fresh) {
      datasets[need.key] = await loadPineDataset(
        need,
        bars,
        async (_symbol, timeframe) =>
          aggregate(TIMEFRAME_MS[timeframe as keyof typeof TIMEFRAME_MS] / 1000),
        new AbortController().signal,
        false,
      );
    }
  }

  return result;
}

function plots(result: PineResult): number[][] {
  expect(result.errors).toBeUndefined();

  return result.outputs!.plots.map((plot) => Array.from(plot.values));
}

function expectSameSeries(actual: number[], expected: number[]) {
  expect(actual).toHaveLength(expected.length);
  expect(expected.filter(Number.isFinite).length).toBeGreaterThan(100);
  actual.forEach((value, index) => {
    if (Number.isNaN(expected[index])) {
      expect(value).toBeNaN();
    } else {
      expect(value).toBeCloseTo(expected[index]!, 9);
    }
  });
}

describe('request.security with function parameters', () => {
  it('evaluates series and simple parameters in the requested context', async () => {
    const [wrapped, inline] = plots(
      await run(
        [
          '//@version=6',
          'indicator("p", overlay = true)',
          'htfMa(src, len, tf) =>',
          '    request.security(syminfo.tickerid, tf, ta.ema(src, len))',
          'plot(htfMa(hl2, 5, "60"))',
          'plot(request.security(syminfo.tickerid, "60", ta.ema(hl2, 5)))',
        ].join('\n'),
      ),
    );
    expectSameSeries(wrapped!, inline!);
  });

  it('supports named arguments, defaults, history and tuples', async () => {
    const [upper, lower, inlineUpper, inlineLower] = plots(
      await run(
        [
          '//@version=6',
          'indicator("t", overlay = true)',
          'levels(simple string tf, float hiSrc = high, float loSrc = low) =>',
          '    request.security(syminfo.tickerid, tf, [hiSrc[1], loSrc[1]])',
          '[u, l] = levels(loSrc = close, tf = "60")',
          'plot(u)',
          'plot(l)',
          '[iu, il] = request.security(syminfo.tickerid, "60", [high[1], close[1]])',
          'plot(iu)',
          'plot(il)',
        ].join('\n'),
      ),
    );
    expectSameSeries(upper!, inlineUpper!);
    expectSameSeries(lower!, inlineLower!);
  });

  it('resolves a parameter passed through an outer function to the caller', async () => {
    const [nested, inline] = plots(
      await run(
        [
          '//@version=5',
          'indicator("n")',
          'sec(_src, _res) => request.security(syminfo.tickerid, _res, _src[1])[1]',
          'wrap(x) => sec(x * 2, "60")',
          'plot(wrap(close))',
          'plot(request.security(syminfo.tickerid, "60", (close * 2)[1])[1])',
        ].join('\n'),
      ),
    );
    expectSameSeries(nested!, inline!);
  });

  it('keeps ordinary user functions and methods unchanged', async () => {
    const [value] = plots(
      await run(
        [
          '//@version=6',
          'indicator("u")',
          'method twice(float x, int k = 2) => x * k',
          'f(a, b = 3) =>',
          '    a + b',
          'plot(f(close.twice(), b = 1))',
        ].join('\n'),
      ),
    );
    expect(value).toEqual(Array.from(bars.c, (close) => close * 2 + 1));
  });
});
