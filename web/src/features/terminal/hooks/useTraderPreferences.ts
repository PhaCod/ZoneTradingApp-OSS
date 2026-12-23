import { useEffect, useMemo, useState } from 'react';
import { currentPreferenceOwner } from '../../account-preferences/store.ts';
import {
  readAccountTraderPrefs,
  watchAccountTraderPrefs,
  WORKSPACE_TRADER_KEYS,
  writeAccountTraderPrefs,
} from '../integration/accountPreferences.ts';
import { terminalStorage } from '../integration/storage.ts';
import { useAuthStore } from '../services/store/store.tsx';

export type TraderPrefs = Record<string, string>;

const LEGACY_TRADER_PREFS_KEY = 'trader_prefs';
const CHART_PREFS_UPDATED_EVENT = 'chart-preferences-updated';

export function getTraderPrefsStorageKey(userId?: string | null): string {
  return userId ? `${LEGACY_TRADER_PREFS_KEY}:${userId}` : LEGACY_TRADER_PREFS_KEY;
}

function parsePrefs(raw: string | null): TraderPrefs {
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as TraderPrefs;

    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** The workspace bag copy: pane/workspace keys, plus legacy account values. */
function readWorkspaceTraderPrefs(userId?: string | null): TraderPrefs {
  const scoped = parsePrefs(terminalStorage.getItem(getTraderPrefsStorageKey(userId)));
  if (Object.keys(scoped).length > 0) {
    return scoped;
  }
  if (userId && userId !== 'demo-user') {
    return scoped;
  }

  return parsePrefs(terminalStorage.getItem(LEGACY_TRADER_PREFS_KEY));
}

/** Account preferences apply only to the identity that currently owns the page. */
function usesAccountPreferences(userId?: string | null): boolean {
  const owner = currentPreferenceOwner();

  return !userId || userId === 'demo-user' ? owner === 'guest' : owner === userId;
}

/**
 * Account-level keys come from the revisioned account preferences document so
 * every workspace and device shares them; workspace keys stay in the workspace.
 */
export function readTraderPrefs(userId?: string | null): TraderPrefs {
  const workspace = readWorkspaceTraderPrefs(userId);
  if (!usesAccountPreferences(userId)) {
    return workspace;
  }
  watchAccountTraderPrefs();
  const result: TraderPrefs = {};
  for (const key of WORKSPACE_TRADER_KEYS) {
    if (typeof workspace[key] === 'string') {
      result[key] = workspace[key];
    }
  }

  return { ...readAccountTraderPrefs(), ...result };
}

export function writeTraderPrefs(prefs: TraderPrefs, userId?: string | null): void {
  if (!usesAccountPreferences(userId)) {
    terminalStorage.setItem(getTraderPrefsStorageKey(userId), JSON.stringify(prefs));

    return;
  }
  const key = getTraderPrefsStorageKey(userId);
  // Legacy account values already in the bag stay untouched; only workspace keys change.
  const workspace = parsePrefs(terminalStorage.getItem(key));
  let changed = false;
  for (const name of WORKSPACE_TRADER_KEYS) {
    if (typeof prefs[name] === 'string' && workspace[name] !== prefs[name]) {
      workspace[name] = prefs[name];
      changed = true;
    }
  }
  if (changed) {
    terminalStorage.setItem(key, JSON.stringify(workspace));
  }
  writeAccountTraderPrefs(prefs);
}

export function applyAccentColorFromPrefs(prefs: TraderPrefs): void {
  const accent = prefs.accentColor;
  if (!accent) {
    return;
  }
  document.documentElement.style.setProperty('--accent', accent);
}

function dispatchChartPrefsUpdated(): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.dispatchEvent(new Event(CHART_PREFS_UPDATED_EVENT));
}

/** Account preferences synchronize through features/account-preferences. */
export function useTraderPreferences() {
  const userId = useAuthStore((s) => s.user?.id);
  const [prefs, setPrefs] = useState<TraderPrefs>(() => readTraderPrefs(userId));

  useEffect(() => {
    const refresh = () => setPrefs(readTraderPrefs(userId));
    refresh();
    applyAccentColorFromPrefs(readTraderPrefs(userId));
    window.addEventListener(CHART_PREFS_UPDATED_EVENT, refresh);

    return () => window.removeEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
  }, [userId]);

  const savePreferences = useMemo(
    () => (next: TraderPrefs) => {
      setPrefs(next);
      writeTraderPrefs(next, userId);
      applyAccentColorFromPrefs(next);
      dispatchChartPrefsUpdated();
    },
    [userId],
  );

  const savePreference = useMemo(
    () => (key: string, value: string) => {
      const next = { ...prefs, [key]: value };
      savePreferences(next);
    },
    [prefs, savePreferences],
  );

  return {
    prefs,
    loaded: true,
    savePreference,
    savePreferences,
  };
}
