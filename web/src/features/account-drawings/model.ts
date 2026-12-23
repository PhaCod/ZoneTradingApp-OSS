import type { DrawingLine } from '../chart/drawing-engine/contracts.ts';

export type { DrawingLine };
export interface DrawingRecord {
  revision: number;
  document: { version: 1; drawings: DrawingLine[] };
}
export interface DrawingMutation {
  id: string;
  before: DrawingLine | null;
  after: DrawingLine | null;
}

export function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }

  return JSON.stringify(value);
}

export function applyDelta(
  current: DrawingLine,
  before: DrawingLine,
  after: DrawingLine,
): DrawingLine {
  const result = { ...current } as unknown as Record<string, unknown>;
  const previous = before as unknown as Record<string, unknown>;
  const next = after as unknown as Record<string, unknown>;
  for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
    if (canonical(previous[key]) !== canonical(next[key])) {
      if (Object.hasOwn(next, key)) {
        result[key] = next[key];
      } else {
        delete result[key];
      }
    }
  }

  return result as unknown as DrawingLine;
}

/** Rebase disjoint edits; a concurrent edit/delete of the same field needs a choice. */
export function rebaseDrawings(
  base: readonly DrawingLine[],
  mutations: readonly DrawingMutation[],
) {
  const drawings = new Map(base.map((drawing) => [drawing.id, drawing]));
  const conflicts: string[] = [];
  for (const mutation of mutations) {
    const current = drawings.get(mutation.id) ?? null;
    if (canonical(current) === canonical(mutation.after)) {
      continue;
    }
    if (canonical(current) === canonical(mutation.before)) {
      if (mutation.after) {
        drawings.set(mutation.id, mutation.after);
      } else {
        drawings.delete(mutation.id);
      }
      continue;
    }
    if (current && mutation.before && mutation.after) {
      const old = mutation.before as unknown as Record<string, unknown>;
      const next = mutation.after as unknown as Record<string, unknown>;
      const remote = current as unknown as Record<string, unknown>;
      const changed = [...new Set([...Object.keys(old), ...Object.keys(next)])].filter(
        (key) => canonical(old[key]) !== canonical(next[key]),
      );
      if (
        changed.every(
          (key) =>
            canonical(remote[key]) === canonical(old[key]) ||
            canonical(remote[key]) === canonical(next[key]),
        )
      ) {
        drawings.set(mutation.id, applyDelta(current, mutation.before, mutation.after));
        continue;
      }
    }
    conflicts.push(mutation.id);
  }

  return { drawings: [...drawings.values()], conflicts };
}
