import { ApiError } from '../../shared/api/http.ts';
import { workspaceRequest } from './api.ts';
import { createWorkspace, decodeWorkspace } from './model.ts';
import type { WorkspaceStore } from './store.ts';

function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }

  return JSON.stringify(value);
}

/** One in-flight save per owner. A newer edit is rebased onto the returned revision. */
export function synchronizeWorkspaces(
  store: WorkspaceStore,
  { pollMs = 5_000, debounceMs = 800 } = {},
) {
  const controller = new AbortController();
  let active = true;
  let busy = false;
  let loaded = false;
  let blocked = false;
  let refreshPending = false;
  let timer: ReturnType<typeof setTimeout>;
  const fail = (error: unknown) => {
    if (!active) {
      return;
    }
    blocked = true;
    store.setSync({
      state: error instanceof ApiError && error.status === 409 ? 'conflict' : 'offline',
      error:
        error instanceof ApiError && error.status === 409
          ? 'workspaceSyncConflictDetail'
          : 'workspaceSyncUnavailable',
    });
  };
  const schedule = () => {
    clearTimeout(timer);
    if (store.getSnapshot().items.some((item) => item.dirty)) {
      timer = setTimeout(() => {
        void saveNext();
      }, debounceMs);
    } else if (loaded && !blocked && !busy) {
      store.setSync({ state: 'saved', error: '' });
    }
  };
  const saveNext = async () => {
    if (!active || !loaded || blocked || busy) {
      return;
    }
    const snapshot = store.getSnapshot().items.find((item) => item.dirty);
    if (!snapshot) {
      store.setSync({ state: 'saved', error: '' });

      return;
    }
    busy = true;
    store.setSync({ state: 'saving', error: '' });
    try {
      const value = await workspaceRequest<unknown>(
        `/workspaces/${encodeURIComponent(snapshot.id)}`,
        {
          method: 'PUT',
          signal: controller.signal,
          body: JSON.stringify({
            revision: snapshot.revision,
            document: snapshot.document,
          }),
        },
      );
      const saved = decodeWorkspace(value);
      if (!saved) {
        throw new Error('Core returned an invalid workspace');
      }
      if (active) {
        store.set((previous) => ({
          ...previous,
          items: previous.items.map((item) =>
            item.id === saved.id
              ? {
                  ...item,
                  revision: saved.revision,
                  updatedAt: saved.updatedAt,
                  document:
                    item.document === snapshot.document ? saved.document : item.document,
                  dirty: item.document !== snapshot.document,
                  provisional: false,
                }
              : item,
          ),
        }));
      }
    } catch (error) {
      fail(error);
    } finally {
      busy = false;
      if (active && refreshPending) {
        refreshPending = false;
        void refresh();
      } else if (active && !blocked) {
        schedule();
      }
    }
  };
  const refresh = async () => {
    if (!active || store.getSyncSnapshot().state === 'conflict') {
      return;
    }
    if (busy) {
      refreshPending = true;

      return;
    }
    busy = true;
    try {
      const values = await workspaceRequest<unknown[]>('/workspaces', {
        signal: controller.signal,
      });
      if (!active) {
        return;
      }
      const remote = values.map(decodeWorkspace).filter((item) => item !== null);
      blocked = false;
      store.set((previous) => {
        const items = remote.map((server) => {
          const local = previous.items.find((item) => item.id === server.id);
          if (local && !local.dirty && local.revision === server.revision) {
            return local;
          }
          if (local?.dirty && canonical(local.document) !== canonical(server.document)) {
            if (local.revision !== server.revision) {
              blocked = true;
            }

            return local;
          }
          const sameDocument =
            local && canonical(local.document) === canonical(server.document);
          const sameLayout =
            local &&
            canonical(local.document.layout) === canonical(server.document.layout);
          if (sameDocument && local.revision === server.revision && !local.dirty) {
            return local;
          }

          return {
            ...server,
            document: sameDocument
              ? local.document
              : {
                  ...server.document,
                  layout: sameLayout ? local.document.layout : server.document.layout,
                },
            remoteVersion: (local?.remoteVersion ?? 0) + (sameLayout ? 0 : 1),
            dirty: false,
            provisional: false,
          };
        });
        for (const local of previous.items) {
          if (
            !remote.some((server) => server.id === local.id) &&
            local.dirty &&
            !local.provisional
          ) {
            // Never recreate a remotely deleted record over a pending local edit.
            blocked ||= local.revision > 0;
            items.push(local);
          }
        }
        if (!items.length) {
          const first =
            previous.items.find((item) => item.provisional) ?? createWorkspace();
          items.push({ ...first, dirty: true, provisional: false });
        }
        const activeId = items.some((item) => item.id === previous.activeId)
          ? previous.activeId
          : items[0]!.id;
        const openIds = [
          ...new Set([
            ...previous.openIds.filter((id) => items.some((item) => item.id === id)),
            activeId,
          ]),
        ];
        if (
          activeId === previous.activeId &&
          openIds.join() === previous.openIds.join() &&
          items.length === previous.items.length &&
          items.every((item, index) => item === previous.items[index])
        ) {
          return previous;
        }

        return { items, activeId, openIds };
      });
      loaded = true;
      store.setSync({
        state: blocked
          ? 'conflict'
          : store.getSnapshot().items.some((item) => item.dirty)
            ? 'saving'
            : 'saved',
        error: blocked ? 'workspaceSyncConflictDetail' : '',
      });
    } catch (error) {
      fail(error);
    } finally {
      busy = false;
      refreshPending = false;
      if (active && loaded && !blocked) {
        schedule();
      }
    }
  };
  const unsubscribe = store.subscribe(schedule);
  const onRefresh = () => {
    void refresh();
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') {
      onRefresh();
    }
  };
  const poll = setInterval(onVisible, pollMs);
  window.addEventListener('focus', onRefresh);
  window.addEventListener('online', onRefresh);
  document.addEventListener('visibilitychange', onVisible);
  store.setSync({ state: 'loading', error: '' });
  void refresh();

  return () => {
    active = false;
    clearTimeout(timer);
    clearInterval(poll);
    controller.abort();
    unsubscribe();
    window.removeEventListener('focus', onRefresh);
    window.removeEventListener('online', onRefresh);
    document.removeEventListener('visibilitychange', onVisible);
  };
}
