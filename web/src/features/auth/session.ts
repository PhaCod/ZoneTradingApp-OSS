import { useSyncExternalStore } from 'react';

export interface Session {
  accessToken: string;
  refreshToken: string;
  user: { id: string; email: string };
}

const LEGACY_SESSION_STORAGE_KEY = 'zonetrading.session';

function purgeLegacyLocalStorageSession(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(LEGACY_SESSION_STORAGE_KEY);
    }
  } catch {
    // Ignore storage access restrictions (private mode / sandboxed iframes).
  }
}

// Issue #8: Purge any legacy plaintext JWTs from localStorage on load; keep session strictly in-memory
// while the backend issues HttpOnly; SameSite=Lax cookies for browser session hygiene.
purgeLegacyLocalStorageSession();

let currentSession: Session | null = null;
const listeners = new Set<() => void>();

export const sessionStore = {
  getSnapshot(): Session | null {
    return currentSession;
  },
  set(next: Session | null | ((previous: Session | null) => Session | null)): void {
    const resolved =
      typeof next === 'function' ? next(currentSession) : next;
    if (Object.is(resolved, currentSession)) {
      return;
    }
    currentSession = resolved;
    purgeLegacyLocalStorageSession();
    listeners.forEach((listener) => listener());
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  },
};

export function useSession() {
  return useSyncExternalStore(sessionStore.subscribe, sessionStore.getSnapshot);
}
