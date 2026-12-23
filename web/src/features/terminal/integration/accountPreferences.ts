import {
  useCallback,
  useMemo,
  useRef,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction,
} from 'react';

import {
  currentPreferenceOwner,
  getPreference,
  getPreferenceNamespace,
  GUEST_OWNER,
  importGuestPreferences,
  patchPreferences,
  preferencesSettled,
  setPreference,
  subscribePreferences,
} from '../../account-preferences/store.ts';
import {
  samePreference,
  stableJson,
  type PreferenceValue,
} from '../../account-preferences/types.ts';
import { TIMEFRAMES } from '../../../shared/types/market.ts';
import { terminalStorage } from './storage.ts';

/**
 * Terminal adapter for account preferences. Account-level options live in the
 * revisioned account document; pane/workspace values stay in the workspace bag.
 * Legacy workspace copies are read (never deleted) until the account document is
 * authoritative: Core seeds accounts on first read, guests import once locally.
 */
export const WORKSPACE_TRADER_KEYS: ReadonlySet<string> = new Set([
  'chartSymbolContextPreferences',
  'activeIndicators',
  'sharedChartType',
]);
export const TRADER_NAMESPACE = 'trader';
type Namespaces = Record<string, Record<string, PreferenceValue>>;

const REFRESH_EVENTS = [
  'chart-preferences-updated',
  'chart-symbol-presets-updated',
  'drawing-styles-updated',
  'symbol-price-offsets-updated',
];

function legacyTraderKey(owner: string) {
  return owner === GUEST_OWNER ? 'trader_prefs' : `trader_prefs:${owner}`;
}

function parseObject(raw: string | null): Record<string, unknown> {
  if (!raw) {
    return {};
  }
  try {
    const value: unknown = JSON.parse(raw);

    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const BOOLEAN_TEXT: Record<string, boolean> = { true: true, false: false };

/** Read-only projection of the current workspace's legacy account values. */
export function legacyTerminalPreferences(owner = currentPreferenceOwner()): Namespaces {
  const result: Namespaces = {};
  const put = (namespace: string, key: string, value: PreferenceValue) => {
    result[namespace] = { ...result[namespace], [key]: value };
  };
  for (const [key, value] of Object.entries(
    parseObject(terminalStorage.getItem(legacyTraderKey(owner))),
  )) {
    if (!WORKSPACE_TRADER_KEYS.has(key) && typeof value === 'string') {
      put(TRADER_NAMESPACE, key, value);
    }
  }
  for (const key of ['showRightPanel', 'showBottomPanel']) {
    const value = BOOLEAN_TEXT[terminalStorage.getItem(key) ?? ''];
    if (value !== undefined) {
      put('panels', key, value);
    }
  }
  const tab = terminalStorage.getItem('rightPanelTab');
  if (tab) {
    put('panels', 'rightPanelTab', tab);
  }
  const muted = BOOLEAN_TEXT[terminalStorage.getItem('tradeSoundMuted') ?? ''];
  if (muted !== undefined) {
    put('sound', 'tradeMuted', muted);
  }
  try {
    const favorites: unknown = JSON.parse(
      terminalStorage.getItem('watchlist_favorites') ?? 'null',
    );
    if (Array.isArray(favorites)) {
      put(
        'watchlist',
        'favorites',
        favorites.filter((item): item is string => typeof item === 'string'),
      );
    }
  } catch {
    /* Malformed legacy favorites stay in the workspace untouched. */
  }
  const news = parseObject(terminalStorage.getItem('newsOverlayConfig'));
  if (Object.keys(news).length) {
    put('news', 'overlayConfig', news as Record<string, PreferenceValue>);
  }

  return result;
}

/** Guests copy the active workspace's legacy values once, after it initializes. */
export function importTerminalPreferences(owner: string): void {
  if (owner === GUEST_OWNER && currentPreferenceOwner() === GUEST_OWNER) {
    importGuestPreferences(legacyTerminalPreferences(GUEST_OWNER));
  }
}

export function readTerminalPreference<T extends PreferenceValue>(
  namespace: string,
  key: string,
): T | undefined {
  const value = getPreference<T>(namespace, key);
  if (value !== undefined || preferencesSettled()) {
    return value;
  }

  return legacyTerminalPreferences()[namespace]?.[key] as T | undefined;
}

export function writeTerminalPreference(
  namespace: string,
  key: string,
  value: PreferenceValue | undefined,
): void {
  setPreference(namespace, key, value);
}

/**
 * React state backed by one account preference (with the legacy workspace value
 * as fallback until the account document is authoritative). Invalid stored
 * values fall back; the setter accepts values or updaters like useState.
 */
export function useTerminalPreference<T extends PreferenceValue>(
  namespace: string,
  key: string,
  fallback: T,
  accept: (value: unknown) => value is T,
): [T, Dispatch<SetStateAction<T>>] {
  // Legacy fallbacks are parsed per read, so snapshot a stable serialized identity.
  const serialized = useSyncExternalStore(subscribePreferences, () => {
    const stored = readTerminalPreference(namespace, key);

    return stored === undefined ? undefined : stableJson(stored);
  });
  const stored = useMemo<unknown>(
    () => (serialized === undefined ? undefined : JSON.parse(serialized)),
    [serialized],
  );
  const value = accept(stored) ? stored : fallback;
  const latest = useRef(value);
  latest.current = value;
  const update = useCallback(
    (next: SetStateAction<T>) => {
      const resolved =
        typeof next === 'function' ? (next as (previous: T) => T)(latest.current) : next;
      latest.current = resolved;
      setPreference(namespace, key, resolved);
    },
    [namespace, key],
  );

  return [value, update];
}

export type PreferenceObject = { [key: string]: PreferenceValue };

export const isPreferenceObject = (value: unknown): value is PreferenceObject =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export const isBooleanPreference = (value: unknown): value is boolean =>
  typeof value === 'boolean';

export const isStringListPreference = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

/** Account-level trader preferences as the flat string map legacy code expects. */
export function readAccountTraderPrefs(): Record<string, string> {
  const stored = getPreferenceNamespace(TRADER_NAMESPACE) ?? {};
  const result: Record<string, string> = preferencesSettled()
    ? {}
    : ((legacyTerminalPreferences()[TRADER_NAMESPACE] as Record<string, string>) ?? {});
  for (const [key, value] of Object.entries(stored)) {
    if (typeof value === 'string' && !WORKSPACE_TRADER_KEYS.has(key)) {
      result[key] = value;
    }
  }

  return result;
}

let lastOwnTrader: unknown;
let writingOwnTrader = false;

/**
 * Core validates toolbarTimeframes strictly and rejects the whole document on an
 * unsupported label, so legacy workspace values are reduced to the shared domain
 * (or dropped) before they can block every other preference from syncing.
 */
export function accountTraderValue(key: string, value: string): string | undefined {
  if (key !== 'toolbarTimeframes') {
    return value;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) {
    return undefined;
  }
  const supported: readonly string[] = TIMEFRAMES;
  const valid = parsed.filter(
    (item): item is string => typeof item === 'string' && supported.includes(item),
  );
  if (valid.length === parsed.length) {
    return value;
  }

  return valid.length ? JSON.stringify(valid) : undefined;
}

export function writeAccountTraderPrefs(prefs: Record<string, string>): void {
  const patch: Record<string, string> = {};
  for (const [key, value] of Object.entries(prefs)) {
    if (!WORKSPACE_TRADER_KEYS.has(key) && typeof value === 'string') {
      const accepted = accountTraderValue(key, value);
      if (accepted !== undefined) {
        patch[key] = accepted;
      }
    }
  }
  // Listeners run synchronously inside the patch: mark it as our own write first
  // so local saves do not broadcast "changed elsewhere" refresh events.
  writingOwnTrader = true;
  try {
    patchPreferences(TRADER_NAMESPACE, patch);
  } finally {
    writingOwnTrader = false;
  }
  lastOwnTrader = getPreferenceNamespace(TRADER_NAMESPACE);
}

let watching = false;

/** Repaint terminal consumers when another device/tab or an owner switch changes values. */
export function watchAccountTraderPrefs(): void {
  if (watching || typeof window === 'undefined') {
    return;
  }
  watching = true;
  lastOwnTrader = getPreferenceNamespace(TRADER_NAMESPACE);
  subscribePreferences(() => {
    const current = getPreferenceNamespace(TRADER_NAMESPACE);
    if (
      writingOwnTrader ||
      current === lastOwnTrader ||
      samePreference(current, lastOwnTrader)
    ) {
      lastOwnTrader = current;

      return;
    }
    lastOwnTrader = current;
    for (const name of REFRESH_EVENTS) {
      window.dispatchEvent(new Event(name));
    }
  });
}
