import { expect, it } from 'vitest';
import { PineSession } from '../../../src/features/pine/runtime/session.ts';
import { indicatorPineSource } from '../../../src/features/pine/sources/catalog.ts';
import { withPineDefaults } from '../../../src/features/pine/sources/defaults.ts';
import type { IndicatorInstance } from '../../../src/features/indicators/registry/types.ts';
import { ICT_MODULES } from '../../../src/features/terminal/lib/ict/modules.ts';
import { calculateStructure } from '../../../src/features/market-studies/calculations/structure.ts';
import { structureBars, raidBars } from '../market-studies/fixtures.ts';
import { pineBars } from '../../../src/features/pine/runtime/bars.ts';
import type { JsonObject } from '../../../src/shared/types/json.ts';
import {
  readMarketFixtures,
  withDerivedTimeframes,
} from '../../../scripts/market-structure/history.ts';

const instance = (definitionId: string, inputs: JsonObject = {}): IndicatorInstance => ({
  id: definitionId,
  definitionId,
  version: 1,
  enabled: true,
  inputs,
  style: {},
});

it('rewrites input defaults without breaking nested expressions or quoted commas', () => {
  const source =
    'color ink = input.color(color.new(#abcdef, 80), "Title, color")\nname = input.string("a,b", "Name")';
  expect(withPineDefaults(source, { ink: '#aabbcc', name: 'new' })).toBe(
    'color ink = input.color(#aabbcc, "Title, color")\nname = input.string("new", "Name")',
  );
});

it.each([
  ...ICT_MODULES.map((module) => module.id),
  'legacy.ICT',
  'legacy.ICT_HTF',
  'legacy.DYNAMIC_PROFILE',
  'legacy.SMC_FUSION',
  'zonetrading.trendline-architect',
  'ict.market-structure',
  'zonetrading.volume-watch',
])('%s exposes self-contained compilable Pine', async (id) => {
  const source = await indicatorPineSource(instance(id));
  expect(source).not.toBeNull();
  const result = new PineSession().execute({
    rid: 1,
    type: 'compile',
    source: source!.source,
  });
  expect(result.errors, id).toBeUndefined();
  expect(result.decl?.overlay).toBe(true);
});

it('ports current MSS/MSB state transitions rather than reverting to the supplied old classifier', async () => {
  const samples = withDerivedTimeframes(await readMarketFixtures()).filter((sample) =>
    ['XAUUSD', 'USTEC'].includes(sample.symbol),
  );
  const variants: JsonObject[] = [
    { pivotLength: 1, structureMode: 'internal', mssConfirmation: 'close' },
    { pivotLength: 3, structureMode: 'swing', mssConfirmation: 'displacement' },
    {
      pivotLength: 3,
      structureMode: 'internal',
      mssConfirmation: 'displacement',
      requireSweep: true,
    },
  ];
  for (const bars of [structureBars, raidBars, ...samples.map((sample) => sample.bars)]) {
    for (const variant of variants) {
      const inputs = { ...variant, maxEvents: 200 };
      const source = await indicatorPineSource(instance('ict.market-structure', inputs));
      const result = new PineSession().execute({
        rid: 1,
        type: 'run',
        source: source!.source,
        bars: pineBars(bars),
      });
      expect(result.errors).toBeUndefined();
      const expected = calculateStructure(bars, inputs).slice(-200);
      const drawings = result.outputs?.drawings as {
        lines: { x1: number; x2: number; y1: number }[];
      };
      expect((drawings?.lines ?? []).map((line) => [line.x1, line.x2, line.y1])).toEqual(
        expected.map((event) => [event.anchor.index, event.index, event.anchor.price]),
      );
    }
  }
}, 60_000);
