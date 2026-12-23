import { expect, it } from 'vitest';
import { PineSession } from '../../../src/features/pine/runtime/session.ts';
import {
  isPineIndicator,
  savePineSource,
  pineDocument,
} from '../../../src/features/pine/model/instances.ts';
import { migrateIndicator } from '../../../src/features/indicators/registry/index.ts';

it('preserves identity, custom extension data and inputs across Pine edits and JSON roundtrips', () => {
  const source =
    '//@version=6\nindicator("Saved", overlay=false)\np = input.int(14, "Period")\nplot(ta.sma(close, p))';
  const compiled = new PineSession().execute({ rid: 1, type: 'compile', source });
  const instance = savePineSource(source, compiled);
  instance.extensions!.unrelated = { preserved: true };
  instance.inputs['int:Period:0'] = 21;
  instance.style = { color: '#abcdef' };
  const changed = source.replace('ta.sma', 'ta.ema');
  const edited = savePineSource(
    changed,
    new PineSession().execute({ rid: 2, type: 'compile', source: changed }),
    instance,
  );
  expect(edited.id).toBe(instance.id);
  expect(edited.inputs['int:Period:0']).toBe(21);
  expect(edited.style).toEqual(instance.style);
  expect(edited.extensions?.unrelated).toEqual({ preserved: true });
  const inserted = changed.replace(
    'p = input.int',
    'extra = input.bool(true, "Extra")\np = input.int',
  );
  const reordered = savePineSource(
    inserted,
    new PineSession().execute({ rid: 3, type: 'compile', source: inserted }),
    edited,
  );
  expect(reordered.inputs['int:Period:1']).toBe(21);
  const restored = migrateIndicator(JSON.parse(JSON.stringify(edited)))!;
  expect(restored).toEqual(edited);
  expect(pineDocument(restored)).toMatchObject({
    source: changed,
    title: 'Saved',
    overlay: false,
  });
  expect(isPineIndicator({ ...restored, version: 2 })).toBe(false);
});

it('does not accept invalid compilation or overwrite a native indicator', () => {
  expect(() => savePineSource('invalid', { ok: false })).toThrow();
  expect(() =>
    savePineSource(
      'indicator("Copy")',
      { ok: true, decl: { kind: 'indicator', title: 'Copy', overlay: true } },
      {
        id: 'native',
        definitionId: 'builtin.ema',
        version: 1,
        enabled: true,
        inputs: {},
        style: {},
      },
    ),
  ).toThrow('separate Pine');
});
