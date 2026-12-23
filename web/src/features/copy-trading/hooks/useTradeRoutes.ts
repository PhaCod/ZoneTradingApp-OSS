import { useCallback, useEffect, useSyncExternalStore } from 'react';

import { useSession, sessionStore } from '../../auth/session.ts';
import { getTradeRoutes, putTradeRoutes } from '../api.ts';
import type { TradeRoute, TradeRoutesDocument } from '../types.ts';

interface RouteState {
  owner: string | null;
  document: TradeRoutesDocument | null;
  loading: boolean;
  error: string;
}

const EMPTY: RouteState = {
  owner: null,
  document: null,
  loading: false,
  error: '',
};
let state = EMPTY;
const listeners = new Set<() => void>();
const pending = new Map<string, Promise<void>>();

function publish(next: RouteState) {
  state = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => listeners.delete(listener);
}

function snapshot() {
  return state;
}

async function load(owner: string, force = false): Promise<void> {
  if (!force && state.owner === owner && state.document) {
    return;
  }
  const active = pending.get(owner);
  if (active) {
    return active;
  }
  publish({ owner, document: null, loading: true, error: '' });
  const request = getTradeRoutes()
    .then((document) => {
      if (sessionStore.getSnapshot()?.user.id === owner) {
        publish({ owner, document, loading: false, error: '' });
      }
    })
    .catch((reason: unknown) => {
      if (sessionStore.getSnapshot()?.user.id === owner) {
        publish({
          owner,
          document: null,
          loading: false,
          error: reason instanceof Error ? reason.message : String(reason),
        });
      }
      throw reason;
    })
    .finally(() => pending.delete(owner));
  pending.set(owner, request);

  return request;
}

export function useTradeRoutes(enabled = true) {
  const owner = useSession()?.user.id ?? null;
  const current = useSyncExternalStore(subscribe, snapshot);

  useEffect(() => {
    if (enabled && owner) {
      void load(owner).catch(() => {});
    }
  }, [enabled, owner]);

  const save = useCallback(
    async (routes: TradeRoute[]) => {
      if (!owner || state.owner !== owner || !state.document) {
        throw new Error('Trade route settings are not ready.');
      }
      const currentDocument = state.document;
      const document = await putTradeRoutes({
        revision: currentDocument.revision,
        routes,
      });
      if (sessionStore.getSnapshot()?.user.id === owner) {
        publish({ owner, document, loading: false, error: '' });
      }

      return document;
    },
    [owner],
  );
  const reload = useCallback(() => {
    if (owner) {
      return load(owner, true);
    }

    return Promise.resolve();
  }, [owner]);

  const visible = enabled && owner && current.owner === owner ? current : EMPTY;

  return {
    document: visible.document,
    loading: visible.loading,
    error: visible.error,
    save,
    reload,
  };
}

export async function getCurrentTradeRoutes() {
  const owner = sessionStore.getSnapshot()?.user.id;
  if (!owner) {
    throw new Error('Sign in to load trade routes.');
  }
  await load(owner);
  if (sessionStore.getSnapshot()?.user.id !== owner || state.owner !== owner) {
    throw new Error('Account changed while loading trade routes.');
  }
  if (state.error || !state.document) {
    throw new Error(state.error || 'Trade routes are unavailable.');
  }

  return state.document;
}

export function resetTradeRoutesForTests() {
  pending.clear();

  publish(EMPTY);
}
