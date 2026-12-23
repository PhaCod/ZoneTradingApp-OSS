import { useEffect, useState, useSyncExternalStore } from 'react';

import { useSession } from '../auth/session.ts';
import { workspaceRequest } from './api.ts';
import {
  createWorkspace,
  changeLayout,
  changePaneSymbol,
  decodeWorkspace,
  setDefaultPaneSymbol,
} from './model.ts';
import { getAuthAccess } from '../copy-trading/api.ts';
import {
  PREFERRED_DEFAULT_SYMBOL,
  freeDefaultSymbol,
  loadGuestAccess,
  resolveDefaultSymbol,
  withDefaultSymbol,
  withoutMt5Panes,
} from './guestMarketAccess.ts';
import { workspaceStore } from './store.ts';
import { synchronizeWorkspaces } from './synchronize.ts';
import type { ChartPaneDocument, LayoutDocument, WorkspaceDocument } from './types.ts';
import type { ChartLayout } from './layouts.ts';
import { importLayoutDrawings } from '../account-drawings/layout.ts';
import { useI18n } from '../../shared/i18n/useI18n.ts';

export function useWorkspaces() {
  const { t } = useI18n();
  const session = useSession();
  const owner = session?.user.id ?? 'guest';
  const store = workspaceStore(owner);
  const collection = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const synchronization = useSyncExternalStore(
    store.subscribeSync,
    store.getSyncSnapshot,
  );
  const [retryKey, setRetryKey] = useState(0);
  useEffect(() => synchronizeWorkspaces(store), [store, retryKey]);
  const guest = !session;
  // Keyed by owner so a login/logout never reuses the other's answer.
  const [free, setFree] = useState<{ guest: boolean; symbol: string } | null>(null);
  const freeSymbol = guest && free?.guest ? free.symbol : null;
  const [fallback, setFallback] = useState<{ owner: string; symbol: string } | null>(
    null,
  );
  const defaultSymbol =
    fallback?.owner === owner ? fallback.symbol : PREFERRED_DEFAULT_SYMBOL;
  useEffect(() => {
    setDefaultPaneSymbol(defaultSymbol);
  }, [defaultSymbol]);
  useEffect(() => {
    if (!guest) {
      return;
    }
    let alive = true;
    void loadGuestAccess().then((access) => {
      const symbol = freeDefaultSymbol(access);
      if (alive && symbol) {
        setFree({ guest: true, symbol });
      }
    });

    return () => {
      alive = false;
    };
  }, [guest]);
  useEffect(() => {
    // Without XAUUSD on the default MT5 source, new charts use free Binance gold.
    const controller = new AbortController();
    const access = guest ? loadGuestAccess() : getAuthAccess(controller.signal);
    void access
      .catch(() => null)
      .then((value) => resolveDefaultSymbol(value, controller.signal))
      .then((symbol) => {
        if (symbol && !controller.signal.aborted) {
          setFallback({ owner, symbol });
        }
      });

    return () => controller.abort();
  }, [guest, owner]);
  useEffect(() => {
    if (guest && freeSymbol) {
      store.set((previous) => withoutMt5Panes(previous, freeSymbol));
    }
  }, [collection, freeSymbol, guest, store]);
  useEffect(() => {
    if (fallback?.owner === owner) {
      store.set((previous) => withDefaultSymbol(previous, fallback.symbol));
    }
  }, [collection, fallback, owner, store]);
  const active =
    collection.items.find((item) => item.id === collection.activeId) ??
    collection.items[0]!;

  const update = (
    apply: (document: WorkspaceDocument) => WorkspaceDocument,
    workspaceId = collection.activeId,
  ) =>
    store.set((previous) => {
      const current = previous.items.find((item) => item.id === workspaceId);
      if (!current) {
        return previous;
      }
      const document = apply(current.document);
      if (document === current.document) {
        return previous;
      }

      return {
        ...previous,
        items: previous.items.map((item) =>
          item.id === current.id
            ? {
                ...item,
                document,
                dirty: true,
                provisional: false,
                updatedAt: new Date().toISOString(),
              }
            : item,
        ),
      };
    });
  const updatePane = (id: string, patch: Partial<ChartPaneDocument>) =>
    update((doc) => {
      const pane = doc.layout.panes.find((item) => item.id === id);
      if (!pane) {
        return doc;
      }
      const keys = Object.keys(patch) as (keyof ChartPaneDocument)[];
      if (
        keys.every((key) =>
          key === 'viewport'
            ? pane.viewport?.from === patch.viewport?.from &&
              pane.viewport?.to === patch.viewport?.to
            : pane[key] === patch[key],
        )
      ) {
        return doc;
      }

      return {
        ...doc,
        layout: {
          ...doc.layout,
          panes: doc.layout.panes.map((pane) =>
            pane.id === id
              ? {
                  ...(patch.symbol && patch.symbol !== pane.symbol
                    ? changePaneSymbol(pane, patch.symbol)
                    : pane),
                  ...patch,
                }
              : pane,
          ),
        },
      };
    });
  const select = (id: string) =>
    store.set((previous) =>
      previous.items.some((item) => item.id === id)
        ? { ...previous, activeId: id, openIds: [...new Set([...previous.openIds, id])] }
        : previous,
    );
  const create = (copy = false, layout?: LayoutDocument) => {
    const record = createWorkspace(
      copy ? `${active.document.name} copy`.slice(0, 100) : layout?.name,
    );
    if (layout || copy) {
      record.document.layout = {
        ...structuredClone(layout ?? active.document.layout),
        id: crypto.randomUUID(),
      };
    }
    store.set((previous) => ({
      activeId: record.id,
      items: [...previous.items, record],
      openIds: [...previous.openIds, record.id],
    }));
    if (layout && session) {
      void importLayoutDrawings(layout, session.user.id).catch(() => {});
    }
  };
  const close = (id: string) =>
    store.set((previous) => {
      const openIds = previous.openIds.filter((item) => item !== id);
      if (!openIds.length) {
        const next = createWorkspace();

        return {
          activeId: next.id,
          openIds: [next.id],
          items: [...previous.items, next],
        };
      }

      return {
        ...previous,
        openIds,
        activeId: previous.activeId === id ? openIds.at(-1)! : previous.activeId,
      };
    });
  const remove = async (id = active.id) => {
    const record = store.getSnapshot().items.find((item) => item.id === id);
    if (!record || record.dirty || record.revision === 0) {
      throw new Error(t('workspaceDeleteRequiresSave'));
    }
    await workspaceRequest(`/workspaces/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { 'If-Match': String(record.revision) },
    });
    store.set((previous) => {
      const items = previous.items.filter((item) => item.id !== id);
      if (!items.length) {
        items.push(createWorkspace());
      }
      const openIds = previous.openIds.filter((item) => item !== id);
      const activeId = items.some((item) => item.id === previous.activeId)
        ? previous.activeId
        : items[0]!.id;

      return { items, activeId, openIds: [...new Set([...openIds, activeId])] };
    });
  };
  const resolveConflict = async () => {
    const values = await workspaceRequest<unknown[]>('/workspaces');
    const remote = values.map(decodeWorkspace).filter((item) => item !== null);
    const copy = createWorkspace(`${active.document.name} copy`.slice(0, 100));
    copy.document.layout = {
      ...structuredClone(active.document.layout),
      id: crypto.randomUUID(),
    };
    store.set((previous) => ({
      activeId: copy.id,
      openIds: [...new Set([...previous.openIds, copy.id])],
      items: [
        ...previous.items.filter((item) => item.id !== active.id),
        ...remote.filter((item) => item.id === active.id),
        copy,
      ],
    }));
    setRetryKey((value) => value + 1);
  };

  return {
    ...collection,
    active,
    update,
    rename: (id: string, value: string) => {
      const name = value.trim().slice(0, 100);
      if (!name) {
        return;
      }
      store.set((previous) => ({
        ...previous,
        items: previous.items.map((item) =>
          item.id === id
            ? {
                ...item,
                dirty: true,
                provisional: false,
                document: {
                  ...item.document,
                  name,
                  layout: {
                    ...item.document.layout,
                    name:
                      item.document.layout.name === item.document.name
                        ? name
                        : item.document.layout.name,
                  },
                },
              }
            : item,
        ),
      }));
    },
    updatePane,
    create,
    close,
    remove,
    select,
    resolveConflict,
    setLayout: (arrangement: ChartLayout) =>
      update((doc) => ({ ...doc, layout: changeLayout(doc.layout, arrangement) })),
    applyLayout: (layout: LayoutDocument) =>
      update((doc) => ({
        ...doc,
        layout: { ...structuredClone(layout), id: crypto.randomUUID() },
      })),
    sync: synchronization.state,
    syncError: synchronization.error,
    retry: () => setRetryKey((value) => value + 1),
  };
}

export type Workspaces = ReturnType<typeof useWorkspaces>;
