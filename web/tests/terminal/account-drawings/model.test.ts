import { describe, expect, it } from 'vitest';
import {
  rebaseDrawings,
  type DrawingLine,
} from '../../../src/features/account-drawings/model.ts';

const drawing = (id: string, price = 10): DrawingLine => ({
  id,
  type: 'horizontal',
  price,
  color: '#123456',
});

describe('account drawing conflict resolution', () => {
  it('combines drawings added independently by two devices', () => {
    expect(
      rebaseDrawings(
        [drawing('remote')],
        [{ id: 'local', before: null, after: drawing('local') }],
      ),
    ).toEqual({ drawings: [drawing('remote'), drawing('local')], conflicts: [] });
  });
  it('preserves remote color changes while applying a local price edit', () => {
    const original = drawing('same');
    const remote = { ...original, color: '#abcdef' };
    const result = rebaseDrawings(
      [remote],
      [{ id: 'same', before: original, after: { ...original, price: 15 } }],
    );
    expect(result).toEqual({ drawings: [{ ...remote, price: 15 }], conflicts: [] });
    expect(original.price).toBe(10);
  });
  it('reports competing edits of the same field without overwriting the server', () => {
    const result = rebaseDrawings(
      [drawing('same', 12)],
      [{ id: 'same', before: drawing('same'), after: drawing('same', 15) }],
    );
    expect(result.conflicts).toEqual(['same']);
    expect(result.drawings[0]?.price).toBe(12);
  });
  it('does not resurrect a concurrently deleted drawing', () => {
    expect(
      rebaseDrawings(
        [],
        [{ id: 'same', before: drawing('same'), after: drawing('same', 15) }],
      ).conflicts,
    ).toEqual(['same']);
  });
  it('does not delete a remotely edited drawing without a choice', () => {
    expect(
      rebaseDrawings(
        [drawing('same', 12)],
        [{ id: 'same', before: drawing('same'), after: null }],
      ).conflicts,
    ).toEqual(['same']);
  });
  it('accepts an already acknowledged write after an uncertain response', () => {
    expect(
      rebaseDrawings(
        [drawing('same', 15)],
        [{ id: 'same', before: drawing('same'), after: drawing('same', 15) }],
      ).conflicts,
    ).toEqual([]);
  });
});
