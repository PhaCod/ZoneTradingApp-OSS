import { useCallback, useSyncExternalStore } from 'react';

import { createPreferenceStore } from '../../shared/lib/externalStore.ts';
import { sessionStore } from '../auth/session.ts';
import {
  emptyPreferences,
  isPreferenceKey,
  isPreferenceNamespaceName,
  parsePreferences,
  samePreference,
  type AccountPreferencesDocument,
  type PreferenceValue,
} from './types.ts';

/** Browser cache of one owner's document. `base` is the last server document. */
export interface PreferenceCache {
  document: AccountPreferencesDocument;
  base: AccountPreferencesDocument | null;
  revision: number;
  dirty: boolean;
  /** Guest only: legacy workspace values were copied once. */
  imported: boolean;
}

export type PreferenceSyncState =
  'local' | 'loading' | 'saving' | 'saved' | 'offline' | 'conflict' | 'rejected';
export type PreferenceResolution = 'retry' | 'local' | 'remote';

export const GUEST_OWNER = 'guest';
const stores = new Map<string, ReturnType<typeof createOwnerStore>>();

function parseCache(value: unknown): PreferenceCache {
  const input =
    value && typeof value === 'object' ? (value as Partial<PreferenceCache>) : {};

  return {
    document: parsePreferences(input.document),
    base: input.base ? parsePreferences(input.base) : null,
    revision:
      typeof input.revision === 'number' && Number.isInteger(input.revision)
        ? input.revision
        : 0,
    dirty: input.dirty === true,
    imported: input.imported === true,
  };
}

function createOwnerStore(owner: string) {
  const cache = createPreferenceStore<PreferenceCache>(
    `zonetrading.account-preferences.${owner}`,
    {
      document: emptyPreferences(),
      base: null,
      revision: 0,
      dirty: false,
      imported: false,
    },
    parseCache,
  );
  let state: PreferenceSyncState = owner === GUEST_OWNER ? 'local' : 'loading';
  let conflicts: string[] = [];
  const listeners = new Set<() => void>();
  const commands = new Set<(resolution: PreferenceResolution) => void>();

  return {
    ...cache,
    owner,
    getSyncSnapshot: () => state,
    getConflicts: () => conflicts,
    subscribeSync(listener: () => void) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    setSync(next: PreferenceSyncState, nextConflicts: string[] = []) {
      if (state === next && conflicts.join() === nextConflicts.join()) {
        return;
      }
      state = next;
      conflicts = nextConflicts;
      for (const listener of listeners) {
        listener();
      }
    },
    subscribeCommand(listener: (resolution: PreferenceResolution) => void) {
      commands.add(listener);

      return () => {
        commands.delete(listener);
      };
    },
    resolve(resolution: PreferenceResolution) {
      for (const listener of commands) {
        listener(resolution);
      }
    },
  };
}

export type OwnerPreferenceStore = ReturnType<typeof createOwnerStore>;

export function preferenceStore(owner: string): OwnerPreferenceStore {
  let store = stores.get(owner);
  if (!store) {
    store = createOwnerStore(owner);
    stores.set(owner, store);
  }

  return store;
}

/** Tests only: forget page-memory stores (browser caches stay in localStorage). */
export function clearAccountPreferenceMemory() {
  stores.clear();
}

export function currentPreferenceOwner(): string {
  return sessionStore.getSnapshot()?.user.id ?? GUEST_OWNER;
}

function currentStore() {
  return preferenceStore(currentPreferenceOwner());
}

/**
 * Notifies on any change of the current owner's document, including owner
 * switches (login, logout: the guest cache is restored).
 */
export function subscribePreferences(listener: () => void): () => void {
  let owner = currentPreferenceOwner();
  let unsubscribeOwner = preferenceStore(owner).subscribe(listener);
  const unsubscribeSession = sessionStore.subscribe(() => {
    const next = currentPreferenceOwner();
    if (next === owner) {
      return;
    }
    owner = next;
    unsubscribeOwner();
    unsubscribeOwner = preferenceStore(owner).subscribe(listener);
    listener();
  });

  return () => {
    unsubscribeOwner();
    unsubscribeSession();
  };
}

export function getPreferencesDocument(): AccountPreferencesDocument {
  return currentStore().getSnapshot().document;
}

export function getPreferenceNamespace(
  namespace: string,
): Readonly<Record<string, PreferenceValue>> | undefined {
  return currentStore().getSnapshot().document.namespaces[namespace];
}

export function getPreference<T = PreferenceValue>(
  namespace: string,
  key: string,
): T | undefined {
  return getPreferenceNamespace(namespace)?.[key] as T | undefined;
}

/**
 * True once the current owner's document is authoritative: the account has been
 * loaded from Core at least once, or the guest cache imported its legacy values.
 */
export function preferencesSettled(): boolean {
  const store = currentStore();
  const snapshot = store.getSnapshot();

  return store.owner === GUEST_OWNER ? snapshot.imported : snapshot.base !== null;
}

/** Set several keys of one namespace; `undefined` deletes. Equal values are no-ops. */
export function patchPreferences(
  namespace: string,
  patch: Record<string, PreferenceValue | undefined>,
): void {
  if (!isPreferenceNamespaceName(namespace)) {
    throw new Error(`Invalid preference namespace: ${namespace}`);
  }
  const store = currentStore();
  const snapshot = store.getSnapshot();
  const previous = snapshot.document.namespaces[namespace] ?? {};
  let next: Record<string, PreferenceValue> | null = null;
  for (const [key, value] of Object.entries(patch)) {
    if (!isPreferenceKey(key) || samePreference(previous[key], value)) {
      continue;
    }
    next ??= { ...previous };
    if (value === undefined) {
      delete next[key];
    } else {
      next[key] = value;
    }
  }
  if (!next) {
    return;
  }
  store.set({
    ...snapshot,
    document: {
      ...snapshot.document,
      namespaces: { ...snapshot.document.namespaces, [namespace]: next },
    },
    dirty: true,
  });
}

export function setPreference(
  namespace: string,
  key: string,
  value: PreferenceValue | undefined,
): void {
  patchPreferences(namespace, { [key]: value });
}

/**
 * Guest only: copy legacy values once, filling keys the guest has not set.
 * Accounts are seeded by Core on their first read instead.
 */
export function importGuestPreferences(
  namespaces: Record<string, Record<string, PreferenceValue>>,
): void {
  const store = currentStore();
  const snapshot = store.getSnapshot();
  if (store.owner !== GUEST_OWNER || snapshot.imported) {
    return;
  }
  const merged = { ...snapshot.document.namespaces };
  for (const [namespace, values] of Object.entries(namespaces)) {
    if (!isPreferenceNamespaceName(namespace)) {
      continue;
    }
    merged[namespace] = { ...values, ...merged[namespace] };
  }
  store.set({
    ...snapshot,
    document: { ...snapshot.document, namespaces: merged },
    imported: true,
  });
}

/** React binding: `[value, setValue]` for one namespaced key of the current owner. */
export function usePreference<T extends PreferenceValue>(
  namespace: string,
  key: string,
  fallback: T,
): [T, (value: T | undefined) => void] {
  const stored = useSyncExternalStore(subscribePreferences, () =>
    getPreference<T>(namespace, key),
  );
  const update = useCallback(
    (value: T | undefined) => setPreference(namespace, key, value),
    [namespace, key],
  );

  return [stored === undefined ? fallback : stored, update];
}

function subscribeCurrentSync(listener: () => void): () => void {
  let owner = currentPreferenceOwner();
  let unsubscribeOwner = preferenceStore(owner).subscribeSync(listener);
  const unsubscribeSession = sessionStore.subscribe(() => {
    const next = currentPreferenceOwner();
    if (next !== owner) {
      owner = next;
      unsubscribeOwner();
      unsubscribeOwner = preferenceStore(owner).subscribeSync(listener);
      listener();
    }
  });

  return () => {
    unsubscribeOwner();
    unsubscribeSession();
  };
}

export function usePreferencesSyncState() {
  const sync = useSyncExternalStore(subscribeCurrentSync, () =>
    currentStore().getSyncSnapshot(),
  );
  const conflicts = useSyncExternalStore(subscribeCurrentSync, () =>
    currentStore().getConflicts(),
  );
  const resolve = useCallback(
    (resolution: PreferenceResolution) => currentStore().resolve(resolution),
    [],
  );

  return { sync, conflicts, resolve };
}
