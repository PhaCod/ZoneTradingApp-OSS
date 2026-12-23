import { useEffect, useSyncExternalStore } from 'react';

import { useSession } from '../../auth/session.ts';
import { listMt5Indicators, type Mt5LibraryItem } from './api.ts';

/** The signed-in account's uploaded MT5 indicators, shared by every pane. */
let owner: string | null = null;
let items: readonly Mt5LibraryItem[] = [];
let pending: Promise<void> | null = null;
const listeners = new Set<() => void>();

function publish(next: readonly Mt5LibraryItem[]) {
  items = next;
  for (const listener of listeners) {
    listener();
  }
}

export function refreshMt5Library(account: string | null = owner): Promise<void> {
  if (!account) {
    return Promise.resolve();
  }
  if (account !== owner) {
    owner = account;
    pending = null;
    publish([]);
  }
  pending ??= listMt5Indicators()
    .then((next) => {
      if (owner === account) {
        publish(next);
      }
    })
    .catch(() => undefined)
    .finally(() => {
      pending = null;
    });

  return pending;
}

export function removeFromMt5Library(id: string) {
  publish(items.filter((item) => item.id !== id));
}

export function addToMt5Library(item: Mt5LibraryItem) {
  publish([...items.filter((current) => current.id !== item.id), item]);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);

  return () => listeners.delete(listener);
};

export function useMt5Library(enabled: boolean): readonly Mt5LibraryItem[] {
  const session = useSession();
  const account = enabled ? (session?.user.id ?? null) : null;
  const snapshot = useSyncExternalStore(subscribe, () => items);
  useEffect(() => {
    if (account) {
      void refreshMt5Library(account);
    }
  }, [account]);

  return account && account === owner ? snapshot : [];
}
