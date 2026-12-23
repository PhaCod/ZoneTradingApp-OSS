import { expect, it } from 'vitest';
import { PineSession } from '../../../src/features/pine/runtime/session.ts';
import { indicatorPineSource } from '../../../src/features/pine/sources/catalog.ts';
import { pineBars } from '../../../src/features/pine/runtime/bars.ts';
import { nativeSmc } from '../../../src/features/pine/native-library/smc.ts';
import { FusionEngine } from '../../../src/features/terminal/lib/smc-fusion/engine.ts';
import { FUSION_FIELDS } from '../../../src/features/terminal/lib/smc-fusion/settings.ts';
import { calculateBubbles } from '../../../src/features/market-studies/calculations/bubbles.ts';
import type { IndicatorInstance } from '../../../src/features/indicators/registry/types.ts';
import { readMarketFixtures } from '../../../scripts/market-structure/history.ts';
import { raidBars } from '../market-studies/fixtures.ts';

const instance = (definitionId: string): IndicatorInstance => ({
  id: definitionId,
  definitionId,
  version: 1,
  enabled: true,
  inputs: {},
  style: {},
});

it.each([
  'ict.fvg',
  'ict.swing',
  'ict.mtf-bias',
  'legacy.ICT_HTF',
  'legacy.DYNAMIC_PROFILE',
  'zonetrading.trendline-architect',
  'legacy.SMC_FUSION',
])(
  'executes %s with real OHLCV without a UI or broker API',
  async (id) => {
    const sample = (await readMarketFixtures()).find(
      (entry) => entry.symbol === 'XAUUSD',
    )!;
    const source = (await indicatorPineSource(instance(id)))!.source;
    const result = new PineSession().execute({
      rid: 1,
      type: 'run',
      source,
      bars: pineBars(sample.bars.slice(-200)),
      meta: { ticker: 'XAUUSD', tickerid: 'XAUUSD', tfSeconds: 60, mintick: 0.01 },
    });
    expect(result.errors, id).toBeUndefined();
    expect(result.outputs).toBeDefined();
  },
  30_000,
);

it('SMC native Pine library returns the unchanged 17-model engine results and ignores forming candles', async () => {
  const sample = (await readMarketFixtures()).find((entry) => entry.symbol === 'XAUUSD')!;
  const bars = sample.bars.slice(-400);
  const settings = Object.fromEntries(
    FUSION_FIELDS.map((field) => [field.key, field.default]),
  );
  const values = FUSION_FIELDS.map((field) => settings[field.key]);
  const engine = new FusionEngine(settings, 60, 0.01);
  bars.slice(0, -1).forEach((bar) => engine.append(bar));
  // The engine hands natives millisecond bar times and a per-call-site cache key.
  const seconds = pineBars(bars);
  const runtime = {
    bar: bars.length - 1,
    confirmed: false,
    bars: { ...seconds, t: seconds.t.map((time) => time * 1000) },
    meta: { ticker: 'XAUUSD', tfSeconds: 60, mintick: 0.01 },
    site: {},
  };
  expect(nativeSmc(values, runtime)).toMatchObject({
    zones: engine.zones,
    breaks: engine.breaks,
    vwap: engine.vwap,
  });
  runtime.bars.c[bars.length - 1] = 99999;
  expect(nativeSmc(values, runtime).zones).toEqual(engine.zones);
});

it('Pine bubble lifecycle retains the native raid result and Volume Watch renders actual table cells', async () => {
  const current = instance('zonetrading.volume-watch');
  current.inputs = { timeframes: 'M1', pivotLength: 1 };
  const source = (await indicatorPineSource(current))!.source;
  const result = new PineSession().execute({
    rid: 1,
    type: 'run',
    source,
    bars: pineBars(raidBars),
    meta: { ticker: 'XAUUSD', tickerid: 'XAUUSD', tfSeconds: 60 },
  });
  expect(result.errors).toBeUndefined();
  const board = result.outputs?.drawings as {
    tables: { cells: { c: number; r: number; text: string }[] }[];
  };
  const cells = board.tables[0]!.cells;
  expect(cells.length).toBe(12);
  const bubble = calculateBubbles(raidBars, { pivotLength: 1 }).at(-1)!;
  expect(cells.find((cell) => cell.c === 2 && cell.r === 1)?.text).toBe(
    bubble ? (bubble.direction === 1 ? 'Bull' : 'Bear') : '—',
  );
});
