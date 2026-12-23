import { useCallback, useEffect, useState } from 'react';

import { useSession } from '../../auth/session.ts';
import { getTradingSummary } from '../api.ts';
import type { TradingSummary } from '../types.ts';

interface Loaded {
  owner: string;
  version: number;
  summary: TradingSummary | null;
  error: string;
}

/** `/api/trading/summary` for the signed-in owner; results never cross owners. */
export function useTradingSummary(enabled = true) {
  const owner = useSession()?.user.id ?? null;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!owner || !enabled) {
      return;
    }
    const controller = new AbortController();
    getTradingSummary(controller.signal)
      .then((summary) => setLoaded({ owner, version, summary, error: '' }))
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setLoaded((previous) => ({
            owner,
            version,
            summary: previous?.owner === owner ? previous.summary : null,
            error: reason instanceof Error ? reason.message : String(reason),
          }));
        }
      });

    return () => controller.abort();
  }, [owner, enabled, version]);
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  const current = owner && loaded?.owner === owner ? loaded : null;

  return {
    signedIn: !!owner,
    summary: current?.summary ?? null,
    error: current?.error ?? '',
    loading: !!owner && enabled && current?.version !== version,
    reload,
  };
}
