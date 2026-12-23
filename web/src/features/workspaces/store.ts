import type { WorkspaceCollection } from './types.ts';
import { parseCollection } from './model.ts';
import type { MessageKey } from '../../shared/i18n/types.ts';

const stores = new Map<string, ReturnType<typeof createStore>>();

function createStore(owner: string) {
  const key = `zonetrading.workspaces.${owner}`;
  let value: WorkspaceCollection;
  try {
    value = parseCollection(JSON.parse(localStorage.getItem(key) ?? 'null'));
  } catch {
    value = parseCollection(null);
  }
  const listeners = new Set<() => void>();
  const syncListeners = new Set<() => void>();
  let sync: {
    state: 'loading' | 'saving' | 'saved' | 'offline' | 'conflict';
    error: MessageKey | '';
  } = { state: 'loading', error: '' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const persist = () => {
    clearTimeout(timer);
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* Editing remains usable when browser storage is blocked/full. */
    }
  };
  window.addEventListener('pagehide', persist);

  return {
    getSyncSnapshot: () => sync,
    setSync(next: typeof sync) {
      if (sync.state === next.state && sync.error === next.error) {
        return;
      }
      sync = next;
      for (const listener of syncListeners) {
        listener();
      }
    },
    subscribeSync(listener: () => void) {
      syncListeners.add(listener);

      return () => {
        syncListeners.delete(listener);
      };
    },
    getSnapshot: () => value,
    set(update: (previous: WorkspaceCollection) => WorkspaceCollection) {
      const next = update(value);
      if (next === value) {
        return;
      }
      value = next;
      if (sync.state === 'saved' && value.items.some((item) => item.dirty)) {
        sync = { state: 'saving', error: '' };
        for (const listener of syncListeners) {
          listener();
        }
      }
      clearTimeout(timer);
      timer = setTimeout(persist, 350);
      for (const listener of listeners) {
        listener();
      }
    },
    subscribe(listener: () => void) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function workspaceStore(owner: string) {
  let store = stores.get(owner);
  if (!store) {
    store = createStore(owner);
    stores.set(owner, store);
  }

  return store;
}

export type WorkspaceStore = ReturnType<typeof workspaceStore>;
