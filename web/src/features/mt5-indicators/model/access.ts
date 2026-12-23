import { useEffect, useSyncExternalStore } from 'react';

import { accountRequest } from '../../auth/api.ts';
import { useSession } from '../../auth/session.ts';

/**
 * Whether the signed-in account was granted MT5 indicators (Core-heavy, granted
 * per account in the desktop Users tab). Owner-scoped and shared by every
 * consumer; read again on each sign-in (new token) and on window focus once the
 * answer is older than 15 s, so a changed grant shows without restarting the
 * app. Core enforces the grant on every route.
 */
const MAX_AGE_MS = 15_000;
const resolved = new Map<
  string,
  { allowed: boolean; at: number; token: string | null }
>();
const pending = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
let version = 0;

function publish() {
  version += 1;
  for (const listener of listeners) {
    listener();
  }
}

function read(owner: string, token: string | null) {
  const cached = resolved.get(owner);
  if (cached && cached.token === token && Date.now() - cached.at < MAX_AGE_MS) {
    return;
  }
  if (pending.has(owner)) {
    return;
  }
  const request = accountRequest<{ allowed: boolean }>('/mt5-indicators/access')
    .then((value) => value.allowed === true)
    .catch(() => resolved.get(owner)?.allowed ?? false)
    .then((allowed) => {
      resolved.set(owner, { allowed, at: Date.now(), token });
      publish();
    })
    .finally(() => pending.delete(owner));
  pending.set(owner, request);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);

  return () => listeners.delete(listener);
};

export function useMt5IndicatorAccess(): boolean {
  const session = useSession();
  const owner = session?.user.id ?? null;
  const token = session?.accessToken ?? null;
  useSyncExternalStore(subscribe, () => version);
  useEffect(() => {
    if (!owner) {
      return;
    }
    read(owner, token);
    const focus = () => read(owner, token);
    window.addEventListener('focus', focus);

    return () => window.removeEventListener('focus', focus);
  }, [owner, token]);

  return owner ? (resolved.get(owner)?.allowed ?? false) : false;
}
