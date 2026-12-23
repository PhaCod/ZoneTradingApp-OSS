import { chordKey, type KeyChord } from './chord.ts';
import { getShortcutDefinition, type ShortcutScope } from './registry.ts';

export type ReservedReason = 'browser' | 'typing' | 'fixed' | 'text';

export type ChordCheck =
  | { kind: 'ok' }
  | { kind: 'reserved'; reason: ReservedReason }
  | { kind: 'conflict'; ids: string[] };

/** Global shortcuts reach every scope; chart, drawing and replay listen together. */
const CHART_SCOPES = new Set<ShortcutScope>(['chart', 'drawing', 'replay']);

export function scopesIntersect(left: ShortcutScope, right: ShortcutScope): boolean {
  return (
    left === right ||
    left === 'global' ||
    right === 'global' ||
    (CHART_SCOPES.has(left) && CHART_SCOPES.has(right))
  );
}

const BROWSER_RESERVED = new Set([
  'mod+KeyW',
  'mod+KeyT',
  'mod+KeyN',
  'mod+KeyL',
  'mod+KeyR',
  'mod+KeyQ',
  'mod+KeyP',
  'mod+KeyS',
  'mod+KeyF',
  'mod+KeyH',
  'mod+KeyJ',
  'mod+Tab',
  'mod+shift+KeyT',
  'mod+shift+KeyN',
  'mod+shift+KeyW',
  'mod+shift+KeyR',
  'mod+shift+KeyI',
  'mod+shift+KeyJ',
  'mod+shift+Tab',
  'alt+F4',
  'alt+ArrowLeft',
  'alt+ArrowRight',
  'F1',
  'F5',
  'F11',
  'F12',
  'mod+F5',
  'shift+F5',
  'Tab',
  'shift+Tab',
]);

/** Text editing chords every field depends on; never offered as app actions. */
const TEXT_RESERVED = new Set(['mod+KeyA', 'mod+KeyX']);

/** Keys owned by fixed (non-rebindable) behaviour such as nudge, delete and dismiss. */
const FIXED_RESERVED = new Set([
  'Escape',
  'Enter',
  'Space',
  'Delete',
  'Backspace',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'shift+ArrowUp',
  'shift+ArrowDown',
  'shift+ArrowLeft',
  'shift+ArrowRight',
  'F2',
]);

/**
 * Why a chord can never be bound, or null. Bare digits start the interval
 * prompt; bare letters are allowed and simply leave type-to-search.
 */
export function reservedReason(chord: KeyChord): ReservedReason | null {
  const key = chordKey(chord);
  if (BROWSER_RESERVED.has(key)) {
    return 'browser';
  }
  if (TEXT_RESERVED.has(key)) {
    return 'text';
  }
  if (FIXED_RESERVED.has(key)) {
    return 'fixed';
  }
  if (
    !chord.mod &&
    !chord.alt &&
    (/^Digit[0-9]$/.test(chord.code) || /^Numpad[0-9]$/.test(chord.code))
  ) {
    return 'typing';
  }

  return null;
}

function scopeOf(id: string): ShortcutScope {
  return getShortcutDefinition(id)?.scope ?? 'global';
}

/**
 * Validate assigning `chord` to `id`: reserved chords are rejected, other
 * actions already using it in an intersecting scope are reported.
 * Arrow keys stay assignable to replay because the drawing nudge consumes
 * them only while a drawing is selected.
 */
export function checkChord(
  id: string,
  chord: KeyChord,
  bindings: ReadonlyMap<string, readonly KeyChord[]>,
): ChordCheck {
  const key = chordKey(chord);
  const isReplayArrow =
    scopeOf(id) === 'replay' && (key === 'ArrowLeft' || key === 'ArrowRight');
  if (!isReplayArrow) {
    const reason = reservedReason(chord);
    if (reason) {
      return { kind: 'reserved', reason };
    }
  }
  const scope = scopeOf(id);
  const ids = [...bindings]
    .filter(
      ([other, chords]) =>
        other !== id &&
        scopesIntersect(scope, scopeOf(other)) &&
        chords.some((item) => chordKey(item) === key),
    )
    .map(([other]) => other);

  return ids.length ? { kind: 'conflict', ids } : { kind: 'ok' };
}

/** Every chord bound to more than one action in intersecting scopes. */
export function findConflicts(
  bindings: ReadonlyMap<string, readonly KeyChord[]>,
): Array<{ chord: string; ids: string[] }> {
  const byChord = new Map<string, string[]>();
  for (const [id, chords] of bindings) {
    for (const chord of chords) {
      const key = chordKey(chord);
      byChord.set(key, [...(byChord.get(key) ?? []), id]);
    }
  }

  return [...byChord]
    .filter(([, ids]) =>
      ids.some((id, index) =>
        ids
          .slice(index + 1)
          .some((other) => scopesIntersect(scopeOf(id), scopeOf(other))),
      ),
    )
    .map(([chord, ids]) => ({ chord, ids }));
}
