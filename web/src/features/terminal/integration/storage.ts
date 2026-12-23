import { sessionStore } from '../../auth/session.ts';

export const terminalReloadEvent = 'zonetrading:workspace-reloaded';

export interface TerminalSnapshot {
  version: 1;
  values: Record<string, string>;
}

let values: Record<string, string> = {};
let workspaceId = '';
const listeners = new Set<() => void>();
const authenticationKeys = new Set(['access_token', 'refresh_token', 'user', 'is_demo']);

/** Terminal state belongs to the current BE workspace, never legacy storage. */
export function initializeTerminalStorage(id: string, snapshot: TerminalSnapshot) {
  workspaceId = id;
  values = { ...snapshot.values };
}

export const terminalStorage = {
  keys() {
    return Object.keys(values);
  },
  get length() {
    return Object.keys(values).length;
  },
  key(index: number) {
    return Object.keys(values)[index] ?? null;
  },
  getItem(key: string): string | null {
    const session = sessionStore.getSnapshot();
    if (key === 'access_token') {
      return session?.accessToken ?? null;
    }
    if (key === 'refresh_token') {
      return session?.refreshToken ?? null;
    }
    if (key === 'user') {
      return session ? JSON.stringify(session.user) : null;
    }
    if (key === 'is_demo') {
      return session ? null : 'true';
    }

    return Object.hasOwn(values, key) ? values[key]! : null;
  },
  setItem(key: string, value: string) {
    if (authenticationKeys.has(key)) {
      const current = sessionStore.getSnapshot();
      if (current && (key === 'access_token' || key === 'refresh_token')) {
        sessionStore.set({
          ...current,
          [key === 'access_token' ? 'accessToken' : 'refreshToken']: value,
        });
      }

      return;
    }
    if (values[key] === value) {
      return;
    }
    values = { ...values, [key]: String(value) };
    for (const listener of listeners) {
      listener();
    }
  },
  removeItem(key: string) {
    if (authenticationKeys.has(key) || !Object.hasOwn(values, key)) {
      return;
    }
    const next = { ...values };
    delete next[key];
    values = next;
    for (const listener of listeners) {
      listener();
    }
  },
};

export function getTerminalWorkspaceId() {
  return workspaceId;
}
export function terminalSnapshot(): TerminalSnapshot {
  return { version: 1, values };
}
export function subscribeTerminalStorage(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}
