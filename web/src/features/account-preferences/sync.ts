import { ApiError } from '../../shared/api/http.ts';
import { accountRequest } from '../auth/api.ts';
import { mergePreferences } from './merge.ts';
import { GUEST_OWNER, preferenceStore, type PreferenceResolution } from './store.ts';
import {
  parsePreferences,
  samePreference,
  type AccountPreferencesRecord,
} from './types.ts';

const PATH = '/profile/preferences';

export interface PreferenceSyncOptions {
  debounceMs?: number;
  pollMs?: number;
}

/**
 * Revision-checked synchronization for one signed-in owner. Remote documents are
 * applied as clean (never echoed back), 409 responses rebase through a three-way
 * merge, and genuinely competing edits wait for an explicit choice.
 */
export function startPreferencesSync(
  owner: string,
  { debounceMs = 650, pollMs = 30_000 }: PreferenceSyncOptions = {},
): () => void {
  if (owner === GUEST_OWNER) {
    return () => {};
  }
  const store = preferenceStore(owner);
  const controller = new AbortController();
  let active = true;
  let loaded = false;
  let busy = false;
  let blocked = false;
  let rejected = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const fail = (error: unknown) => {
    if (!active || controller.signal.aborted) {
      return;
    }
    blocked = true;
    const status = error instanceof ApiError ? error.status : 0;
    // A rejected document would be rejected again: wait for an explicit choice.
    rejected = status === 413 || status === 422;
    store.setSync(rejected ? 'rejected' : 'offline');
  };
  const schedule = () => {
    clearTimeout(timer);
    if (!active || !loaded || blocked || !store.getSnapshot().dirty) {
      return;
    }
    store.setSync('saving');
    timer = setTimeout(() => {
      void save();
    }, debounceMs);
  };
  const save = async () => {
    const snapshot = store.getSnapshot();
    if (!active || !loaded || blocked || busy || !snapshot.dirty) {
      return;
    }
    busy = true;
    let reload = false;
    try {
      const response = await accountRequest<AccountPreferencesRecord>(PATH, {
        method: 'PUT',
        signal: controller.signal,
        body: JSON.stringify({
          revision: snapshot.revision,
          document: snapshot.document,
        }),
      });
      if (active) {
        const remote = parsePreferences(response.document);
        const current = store.getSnapshot();
        const dirty = current.document !== snapshot.document;
        store.set({
          ...current,
          // Keep identities when the server echoes our own values back.
          document:
            dirty || samePreference(current.document, remote) ? current.document : remote,
          base: remote,
          revision: response.revision,
          dirty,
        });
        store.setSync(dirty ? 'saving' : 'saved');
      }
    } catch (error) {
      // Another device saved first: rebase instead of overwriting it.
      if (error instanceof ApiError && error.status === 409) {
        reload = true;
      } else {
        fail(error);
      }
    } finally {
      busy = false;
    }
    if (reload) {
      await load();
    } else if (active && !blocked && store.getSnapshot().dirty) {
      schedule();
    }
  };
  const load = async (resolution: PreferenceResolution = 'retry') => {
    if (busy || !active) {
      return;
    }
    busy = true;
    blocked = true;
    clearTimeout(timer);
    if (!loaded) {
      store.setSync('loading');
    }
    try {
      const response = await accountRequest<AccountPreferencesRecord>(PATH, {
        signal: controller.signal,
      });
      if (!active) {
        return;
      }
      const current = store.getSnapshot();
      const remote = parsePreferences(response.document);
      if (
        !current.dirty &&
        current.base &&
        current.revision === response.revision &&
        samePreference(current.document, remote)
      ) {
        // Unchanged poll: no notification, so consumers do not repaint.
      } else if (resolution === 'remote' || !current.dirty) {
        store.set({
          ...current,
          document: samePreference(current.document, remote) ? current.document : remote,
          base: remote,
          revision: response.revision,
          dirty: false,
        });
      } else {
        const merged = mergePreferences(
          current.base,
          current.document,
          remote,
          resolution === 'local' ? 'local' : 'none',
        );
        if (merged.conflicts.length) {
          store.setSync('conflict', merged.conflicts);

          return;
        }
        store.set({
          ...current,
          document: merged.document,
          base: remote,
          revision: response.revision,
          dirty: !samePreference(merged.document, remote),
        });
      }
      loaded = true;
      blocked = false;
      store.setSync(store.getSnapshot().dirty ? 'saving' : 'saved');
    } catch (error) {
      fail(error);
    } finally {
      busy = false;
    }
    if (active && !blocked) {
      schedule();
    }
  };

  const refresh = () => {
    if (!rejected) {
      void load();
    }
  };
  const interval = setInterval(() => {
    if (
      !rejected &&
      document.visibilityState === 'visible' &&
      !store.getSnapshot().dirty &&
      store.getSyncSnapshot() !== 'conflict'
    ) {
      void load();
    }
  }, pollMs);
  const unsubscribe = store.subscribe(schedule);
  const unsubscribeCommand = store.subscribeCommand((resolution) => {
    rejected = false;
    void load(resolution);
  });
  window.addEventListener('focus', refresh);
  window.addEventListener('online', refresh);
  void load();

  return () => {
    active = false;
    clearTimeout(timer);
    clearInterval(interval);
    controller.abort();
    unsubscribe();
    unsubscribeCommand();
    window.removeEventListener('focus', refresh);
    window.removeEventListener('online', refresh);
  };
}
