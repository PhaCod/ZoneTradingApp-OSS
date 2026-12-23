import { clearAccountDrawingMemory } from '../src/features/account-drawings/store.ts';
import { sessionStore } from '../src/features/auth/session.ts';
import {
  initializeTerminalStorage,
  terminalStorage,
} from '../src/features/terminal/integration/storage.ts';

/** Test harness for the new workspace storage contract. */
export const storage = {
  ...terminalStorage,
  get length() {
    return terminalStorage.length;
  },
  clear() {
    clearAccountDrawingMemory();
    initializeTerminalStorage('test', { version: 1, values: {} });
    sessionStore.set(null);
  },
  setItem(key: string, value: string) {
    if (key === 'user') {
      const user = JSON.parse(value) as { id: string; email?: string };
      sessionStore.set({
        user: { ...user, email: user.email ?? 'test@example.com' },
        accessToken: `${user.id}-token`,
        refreshToken: `${user.id}-refresh`,
      });
    } else if (key === 'is_demo') {
      sessionStore.set(null);
    } else {
      terminalStorage.setItem(key, value);
    }
  },
  removeItem(key: string) {
    if (['user', 'access_token'].includes(key)) {
      sessionStore.set(null);
    } else {
      terminalStorage.removeItem(key);
    }
  },
};
