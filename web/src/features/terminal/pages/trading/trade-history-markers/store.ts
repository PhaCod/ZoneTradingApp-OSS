import { useSyncExternalStore } from 'react';

/**
 * "Show trade history on chart" is per browser window and session: it lives in
 * sessionStorage (each tab/window its own, kept on reload) and never in chart
 * settings, workspaces or account preferences.
 */
const KEY = 'zt.trade-history-markers';
const listeners = new Set<() => void>();
let memory = false;

function read(): boolean {
  try {
    return window.sessionStorage.getItem(KEY) === '1';
  } catch {
    return memory;
  }
}

export function setTradeHistoryMarkers(value: boolean): void {
  memory = value;
  try {
    window.sessionStorage.setItem(KEY, value ? '1' : '0');
  } catch {
    /* Storage unavailable: the in-memory value still applies to this window. */
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function useTradeHistoryMarkers(): boolean {
  return useSyncExternalStore(subscribe, read, () => false);
}
