import { cachedPreferenceOwner } from './storage-owner.ts';

export type Theme = 'light' | 'dark';
export type ThemePreference = Theme | 'system';
export const THEME_STORAGE_KEY = 'zonetrading.theme';
const initialOwner = cachedPreferenceOwner();
let storageKey = initialOwner
  ? `${THEME_STORAGE_KEY}.${initialOwner}`
  : THEME_STORAGE_KEY;

const media = window.matchMedia('(prefers-color-scheme: dark)');

function readPreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(storageKey);

    return stored === 'light' || stored === 'dark' ? stored : 'system';
  } catch {
    return 'system';
  }
}

function resolveTheme(preference: ThemePreference): Theme {
  return preference === 'system' ? (media.matches ? 'dark' : 'light') : preference;
}

let preference = readPreference();
let snapshot = { preference, theme: resolveTheme(preference) };
const listeners = new Set<() => void>();

function refresh() {
  const theme = resolveTheme(preference);
  document.documentElement.dataset.theme = theme;
  const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (favicon) {
    favicon.href =
      theme === 'dark' ? '/branding/zonet-logo-white.svg' : '/branding/zonet-logo.png';
    favicon.type = theme === 'dark' ? 'image/svg+xml' : 'image/png';
  }
  if (snapshot.preference === preference && snapshot.theme === theme) {
    return;
  }
  snapshot = { preference, theme };
  for (const listener of listeners) {
    listener();
  }
}

function onStorage(event: StorageEvent) {
  if (event.key !== storageKey && event.key !== null) {
    return;
  }
  preference = readPreference();
  refresh();
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    // Another tab may have changed storage while this lazy route was loading,
    // before any subscriber had attached the storage event listener.
    preference = readPreference();
    media.addEventListener('change', refresh);
    window.addEventListener('storage', onStorage);
    refresh();
  }

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      media.removeEventListener('change', refresh);
      window.removeEventListener('storage', onStorage);
    }
  };
}

export function getThemeSnapshot() {
  return snapshot;
}

export function setThemeStorageOwner(owner?: string) {
  const next = owner ? `${THEME_STORAGE_KEY}.${owner}` : THEME_STORAGE_KEY;
  if (next === storageKey) {
    return;
  }
  storageKey = next;
  preference = readPreference();
  refresh();
}

export function setThemePreference(next: ThemePreference): void {
  preference = next;
  try {
    if (next === 'system') {
      localStorage.removeItem(storageKey);
    } else {
      localStorage.setItem(storageKey, next);
    }
  } catch {
    // The current session still works when browser storage is unavailable.
  }
  refresh();
}
