import { useEffect, useState } from 'react';
import { accountRequest } from '../auth/api.ts';
import { useSession } from '../auth/session.ts';

export type GlobalDesignAccess = 'unknown' | 'allowed' | 'denied';

/** Owner-scoped cache of the exact-email real-MT5 grant that also permits design edits. */
const resolved = new Map<string, boolean>();
const pending = new Map<string, Promise<boolean>>();

function requestAccess(owner: string): Promise<boolean> {
  const existing = pending.get(owner);
  if (existing) {
    return existing;
  }
  const request = accountRequest<{ liveAllowed: boolean }>('/trading/session')
    .then((value) => value.liveAllowed === true)
    .catch(() => false)
    .then((allowed) => {
      resolved.set(owner, allowed);

      return allowed;
    })
    .finally(() => {
      pending.delete(owner);
    });
  pending.set(owner, request);

  return request;
}

/**
 * Whether the signed-in account may edit the Core-wide design tokens. Guests are always
 * denied; Core's PUT /api/application/design remains the authoritative permission check.
 */
export function useGlobalDesignAccess(): GlobalDesignAccess {
  const session = useSession();
  const owner = session?.user.id ?? null;
  const [result, setResult] = useState<{ owner: string; allowed: boolean } | null>(null);
  useEffect(() => {
    if (!owner || resolved.has(owner)) {
      return;
    }
    let active = true;
    void requestAccess(owner).then((allowed) => {
      if (active) {
        setResult({ owner, allowed });
      }
    });

    return () => {
      active = false;
    };
  }, [owner]);
  if (!owner) {
    return 'denied';
  }
  const cached = resolved.get(owner);
  const allowed = cached ?? (result?.owner === owner ? result.allowed : undefined);
  if (allowed === undefined) {
    return 'unknown';
  }

  return allowed ? 'allowed' : 'denied';
}

/** Test seam: forget cached grants (for example after an ownership change in tests). */
export function resetGlobalDesignAccessCache() {
  resolved.clear();
  pending.clear();
}
