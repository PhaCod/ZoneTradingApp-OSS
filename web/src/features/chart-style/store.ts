import { useEffect, useSyncExternalStore } from 'react';

import { ApiError } from '../../shared/api/http.ts';
import { createPreferenceStore } from '../../shared/lib/externalStore.ts';
import { useSession } from '../auth/session.ts';
import { accountRequest } from '../auth/api.ts';
import { defaultChartStyle, parseChartStyle, type GlobalChartStyle } from './types.ts';

interface StyleRecord {
  document: GlobalChartStyle;
  revision: number;
  dirty: boolean;
}

type SyncState = 'local' | 'loading' | 'saving' | 'saved' | 'offline' | 'conflict';
type Resolution = 'retry' | 'local' | 'remote';
const stores = new Map<string, ReturnType<typeof createStyleStore>>();

function createStyleStore(owner: string) {
  const preferences = createPreferenceStore<StyleRecord>(
    `zonetrading.chart-style.${owner}`,
    { document: { ...defaultChartStyle }, revision: 0, dirty: false },
    (value) => {
      const input =
        value && typeof value === 'object' ? (value as Partial<StyleRecord>) : {};

      return {
        document: parseChartStyle(input.document),
        revision: typeof input.revision === 'number' ? input.revision : 0,
        dirty: input.dirty === true,
      };
    },
  );
  let state: SyncState = owner === 'guest' ? 'local' : 'loading';
  const listeners = new Set<() => void>();
  const commands = new Set<(resolution: Resolution) => void>();

  return {
    ...preferences,
    getSyncSnapshot: () => state,
    subscribeSync(listener: () => void) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    setSync(next: SyncState) {
      if (state === next) {
        return;
      }
      state = next;
      for (const listener of listeners) {
        listener();
      }
    },
    subscribeCommand(listener: (resolution: Resolution) => void) {
      commands.add(listener);

      return () => {
        commands.delete(listener);
      };
    },
    resolve(resolution: Resolution) {
      for (const listener of commands) {
        listener(resolution);
      }
    },
  };
}

export function styleStore(owner: string) {
  let store = stores.get(owner);
  if (!store) {
    store = createStyleStore(owner);
    stores.set(owner, store);
  }

  return store;
}

export function useGlobalChartStyle() {
  const session = useSession();
  const store = styleStore(session?.user.id ?? 'guest');
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const sync = useSyncExternalStore(store.subscribeSync, store.getSyncSnapshot);
  const update = (patch: Partial<GlobalChartStyle>) => {
    store.set({
      ...store.getSnapshot(),
      document: parseChartStyle({ ...store.getSnapshot().document, ...patch }),
      dirty: true,
    });
  };

  return {
    style: snapshot.document,
    sync,
    resolve: store.resolve,
    update,
    reset: () =>
      update({
        ...defaultChartStyle,
        applicationAppearance: store.getSnapshot().document.applicationAppearance,
      }),
  };
}

/** Mount once at the app boundary. Conflicts require an explicit choice. */
export function useChartStyleSync() {
  const owner = useSession()?.user.id;
  useEffect(() => {
    if (!owner) {
      return;
    }
    const store = styleStore(owner);
    const controller = new AbortController();
    let active = true;
    let loaded = false;
    let busy = false;
    let blocked = false;
    let timer: ReturnType<typeof setTimeout>;
    const fail = (error: unknown) => {
      if (!active) {
        return;
      }
      blocked = true;
      store.setSync(
        error instanceof ApiError && error.status === 409 ? 'conflict' : 'offline',
      );
    };
    const schedule = () => {
      clearTimeout(timer);
      if (loaded && !blocked && store.getSnapshot().dirty) {
        store.setSync('saving');
      }
      timer = setTimeout(() => {
        void save();
      }, 650);
    };
    const save = async () => {
      const snapshot = store.getSnapshot();
      if (!active || !loaded || blocked || busy || !snapshot.dirty) {
        return;
      }
      busy = true;
      try {
        const response = await accountRequest<StyleRecord>('/profile/chart-style', {
          method: 'PUT',
          signal: controller.signal,
          body: JSON.stringify({
            revision: snapshot.revision,
            document: snapshot.document,
          }),
        });
        if (active) {
          const current = store.getSnapshot();
          const dirty = current.document !== snapshot.document;
          store.set({
            document: dirty ? current.document : parseChartStyle(response.document),
            revision: response.revision,
            dirty,
          });
          store.setSync(dirty ? 'saving' : 'saved');
        }
      } catch (error) {
        fail(error);
      } finally {
        busy = false;
        if (active && !blocked && store.getSnapshot().dirty) {
          schedule();
        }
      }
    };
    const load = async (resolution: Resolution = 'retry') => {
      if (busy || !active) {
        return;
      }
      busy = true;
      blocked = true;
      store.setSync('loading');
      try {
        const response = await accountRequest<StyleRecord>('/profile/chart-style', {
          signal: controller.signal,
        });
        if (!active) {
          return;
        }
        const current = store.getSnapshot();
        const remote = parseChartStyle(response.document);
        if (
          resolution === 'remote' ||
          !current.dirty ||
          JSON.stringify(current.document) === JSON.stringify(remote)
        ) {
          store.set({ document: remote, revision: response.revision, dirty: false });
        } else if (resolution === 'local' || current.revision === response.revision) {
          store.set({ ...current, revision: response.revision });
        } else {
          store.setSync('conflict');

          return;
        }
        loaded = true;
        blocked = false;
        store.setSync(store.getSnapshot().dirty ? 'saving' : 'saved');
      } catch (error) {
        fail(error);
      } finally {
        busy = false;
        if (active && !blocked) {
          schedule();
        }
      }
    };
    const focus = () => {
      void load();
    };
    const refreshTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !store.getSnapshot().dirty) {
        void load();
      }
    }, 30_000);
    const unsubscribe = store.subscribe(schedule);
    const unsubscribeCommand = store.subscribeCommand((resolution) => {
      void load(resolution);
    });
    window.addEventListener('focus', focus);
    window.addEventListener('online', focus);
    void load();

    return () => {
      active = false;
      clearTimeout(timer);
      window.clearInterval(refreshTimer);
      controller.abort();
      unsubscribe();
      unsubscribeCommand();
      window.removeEventListener('focus', focus);
      window.removeEventListener('online', focus);
    };
  }, [owner]);
}
