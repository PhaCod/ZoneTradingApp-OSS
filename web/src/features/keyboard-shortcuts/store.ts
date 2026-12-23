import {
  getPreference,
  setPreference,
  subscribePreferences,
  type PreferenceValue,
} from '../account-preferences/index.ts';
import {
  chordFromEvent,
  chordKey,
  isValidChord,
  normalizeChord,
  type KeyChord,
} from './chord.ts';
import {
  DRAWING_TOOL_PREFIX,
  getShortcutDefinition,
  SHORTCUT_DEFINITIONS,
  type ShortcutScope,
} from './registry.ts';

/**
 * Keyboard overrides live in the revisioned account-preferences document
 * (`namespaces.keyboard.shortcuts`), so they sync across devices with the same
 * conflict handling. Guests keep them in the guest preference cache.
 */
export const KEYBOARD_NAMESPACE = 'keyboard';
export const KEYBOARD_KEY = 'shortcuts';
const MAX_CHORDS = 3;
const MAX_OVERRIDES = 256;
const ACTION_ID = /^[a-z][A-Za-z0-9.-]{0,79}$/;

/** `null` = explicitly unbound; a missing id = use the definition's defaults. */
export type ShortcutOverrides = Record<string, KeyChord[] | null>;

export interface KeyboardShortcutsDocument {
  version: 1;
  overrides: ShortcutOverrides;
}

/** Validates untrusted cache/server data. Unknown ids are kept for newer clients. */
export function parseShortcutDocument(value: unknown): KeyboardShortcutsDocument {
  const overrides: ShortcutOverrides = {};
  const source =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as { version?: unknown; overrides?: unknown })
      : null;
  if (
    source?.version === 1 &&
    source.overrides &&
    typeof source.overrides === 'object' &&
    !Array.isArray(source.overrides)
  ) {
    for (const [id, chords] of Object.entries(source.overrides).slice(0, MAX_OVERRIDES)) {
      if (!ACTION_ID.test(id)) {
        continue;
      }
      if (chords === null) {
        overrides[id] = null;
      } else if (Array.isArray(chords)) {
        const valid = chords
          .filter(isValidChord)
          .slice(0, MAX_CHORDS)
          .map(normalizeChord);
        overrides[id] = valid.length ? valid : null;
      }
    }
  }

  return { version: 1, overrides };
}

export interface ResolvedBindings {
  /** Active chords for every bound action (static and overridden drawing tools). */
  readonly bindings: ReadonlyMap<string, readonly KeyChord[]>;
  readonly overrides: Readonly<ShortcutOverrides>;
  get(id: string): readonly KeyChord[];
  isOverridden(id: string): boolean;
  /** First action in `scopes` (all scopes when omitted) that the event triggers. */
  match(
    event: Pick<
      KeyboardEvent,
      'code' | 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'
    >,
    scopes?: readonly ShortcutScope[],
  ): string | null;
}

export function resolveBindings(
  overrides: Readonly<ShortcutOverrides>,
): ResolvedBindings {
  const bindings = new Map<string, readonly KeyChord[]>();
  for (const definition of SHORTCUT_DEFINITIONS) {
    if (!definition.rebindable) {
      continue;
    }
    const chords =
      definition.id in overrides
        ? (overrides[definition.id] ?? [])
        : definition.defaults.map(normalizeChord);
    if (chords.length) {
      bindings.set(definition.id, chords);
    }
  }
  for (const [id, chords] of Object.entries(overrides)) {
    if (
      chords?.length &&
      !bindings.has(id) &&
      id.startsWith(DRAWING_TOOL_PREFIX) &&
      getShortcutDefinition(id)
    ) {
      bindings.set(id, chords);
    }
  }
  const byChord = new Map<string, string[]>();
  for (const [id, chords] of bindings) {
    for (const chord of chords) {
      const key = chordKey(chord);
      byChord.set(key, [...(byChord.get(key) ?? []), id]);
    }
  }

  return {
    bindings,
    overrides,
    get: (id) => bindings.get(id) ?? [],
    isOverridden: (id) => id in overrides,
    match(event, scopes) {
      const chord = chordFromEvent(event);
      if (!chord) {
        return null;
      }

      return (
        byChord
          .get(chordKey(chord))
          ?.find(
            (id) =>
              !scopes || scopes.includes(getShortcutDefinition(id)?.scope ?? 'global'),
          ) ?? null
      );
    },
  };
}

let cache: { raw: unknown; resolved: ResolvedBindings } | null = null;

export function getShortcutOverrides(): ShortcutOverrides {
  return getResolvedBindings().overrides as ShortcutOverrides;
}

/**
 * Non-React access for imperative handlers such as the drawing manager. The
 * result is referentially stable until the stored document changes.
 */
export function getResolvedBindings(): ResolvedBindings {
  const raw = getPreference<unknown>(KEYBOARD_NAMESPACE, KEYBOARD_KEY);
  if (!cache || cache.raw !== raw) {
    cache = { raw, resolved: resolveBindings(parseShortcutDocument(raw).overrides) };
  }

  return cache.resolved;
}

export const subscribeShortcutBindings = subscribePreferences;

function writeOverrides(overrides: ShortcutOverrides) {
  const value: KeyboardShortcutsDocument = { version: 1, overrides };
  setPreference(
    KEYBOARD_NAMESPACE,
    KEYBOARD_KEY,
    Object.keys(overrides).length ? (value as unknown as PreferenceValue) : undefined,
  );
}

function sameChords(left: readonly KeyChord[], right: readonly KeyChord[]): boolean {
  return (
    left.length === right.length &&
    left.every((chord, index) => chordKey(chord) === chordKey(right[index]!))
  );
}

/** Set `chords` for `id` (`[]`/`null` unbinds, `undefined` restores the default). */
export function setShortcutBinding(
  id: string,
  chords: readonly KeyChord[] | null | undefined,
  base: ShortcutOverrides = getShortcutOverrides(),
): ShortcutOverrides {
  const definition = getShortcutDefinition(id);
  if (!definition?.rebindable) {
    return base;
  }
  const next = { ...base };
  const normalized = chords?.map(normalizeChord) ?? null;
  if (
    chords === undefined ||
    (normalized && sameChords(normalized, definition.defaults.map(normalizeChord))) ||
    (!normalized?.length && !definition.defaults.length)
  ) {
    delete next[id];
  } else {
    next[id] = normalized?.length ? normalized : null;
  }
  writeOverrides(next);

  return next;
}

/**
 * Bind `chord` as the only chord of `id`, first removing it from every action in
 * `replace` (the conflicting actions the user chose to override).
 */
export function assignShortcut(
  id: string,
  chord: KeyChord,
  replace: readonly string[] = [],
): void {
  const resolved = getResolvedBindings();
  let overrides = { ...resolved.overrides } as ShortcutOverrides;
  for (const other of replace) {
    const remaining = resolved
      .get(other)
      .filter((item) => chordKey(item) !== chordKey(chord));
    overrides = setShortcutBinding(other, remaining, overrides);
  }
  setShortcutBinding(id, [chord], overrides);
}

export function resetShortcut(id: string): void {
  setShortcutBinding(id, undefined);
}

/** Restore every known default; overrides from newer clients are preserved. */
export function resetAllShortcuts(): void {
  const kept: ShortcutOverrides = {};
  for (const [id, chords] of Object.entries(getShortcutOverrides())) {
    if (!getShortcutDefinition(id)) {
      kept[id] = chords;
    }
  }
  writeOverrides(kept);
}
