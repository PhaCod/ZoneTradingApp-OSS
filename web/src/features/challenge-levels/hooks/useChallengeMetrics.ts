import { useEffect, useState, useSyncExternalStore } from 'react';

import { ApiError } from '../../../shared/api/http.ts';
import type { MessageKey } from '../../../shared/i18n/types.ts';
import { useSession } from '../../auth/session.ts';
import { getChallengeMetrics } from '../api.ts';
import type { ChallengeMetrics } from '../types.ts';

export const METRICS_POLL_MS = 5000;

// Rule saves bump this version so every chart/panel reader refreshes at once.
const listeners = new Set<() => void>();
let rulesVersion = 0;
const subscribe = (listener: () => void) => {
  listeners.add(listener);

  return () => listeners.delete(listener);
};
const readVersion = () => rulesVersion;

export function notifyChallengeRulesChanged() {
  rulesVersion++;
  for (const listener of listeners) {
    listener();
  }
}

// Concurrent readers of one owner/account share a single pending request.
const pending = new Map<string, Promise<ChallengeMetrics>>();

function sharedMetrics(key: string, instanceId: string) {
  const existing = pending.get(key);
  if (existing) {
    return existing;
  }
  const flight = getChallengeMetrics(instanceId).finally(() => {
    if (pending.get(key) === flight) {
      pending.delete(key);
    }
  });
  pending.set(key, flight);

  return flight;
}

/** Errors that will not recover by polling again (grant, sign-in, unknown account). */
function permanent(error: unknown) {
  return (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 429
  );
}

export function challengeErrorKey(error: unknown): MessageKey {
  if (error instanceof ApiError) {
    if (error.code === 'challenge_history_unsupported') {
      return 'challengeHistoryUnsupported';
    }
    if (error.status === 401 || error.status === 403) {
      return 'challengeNotPermitted';
    }
    if (error.status === 409 && error.code === 'challenge_revision_conflict') {
      return 'challengeConflict';
    }
  }

  return 'challengeUnavailable';
}

interface Loaded {
  key: string;
  metrics: ChallengeMetrics | null;
  error: unknown;
}

/**
 * Polls read-only challenge metrics for one MT5 terminal (`default` or an
 * instance ID). Results are owner-scoped and kept in page memory only.
 */
export function useChallengeMetrics(
  instanceId: string | null | undefined,
  intervalMs = METRICS_POLL_MS,
) {
  const owner = useSession()?.user.id ?? null;
  const version = useSyncExternalStore(subscribe, readVersion);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const key = owner && instanceId ? `${owner}:${instanceId}` : null;
  useEffect(() => {
    if (!key || !instanceId) {
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (!stopped) {
        timer = setTimeout(read, intervalMs);
      }
    };
    const read = () => {
      if (document.hidden) {
        schedule();

        return;
      }
      sharedMetrics(key, instanceId)
        .then((metrics) => {
          if (!stopped) {
            setLoaded({ key, metrics, error: null });
            schedule();
          }
        })
        .catch((error: unknown) => {
          if (stopped) {
            return;
          }
          setLoaded((previous) => ({
            key,
            metrics: previous?.key === key ? previous.metrics : null,
            error,
          }));
          if (!permanent(error)) {
            schedule();
          }
        });
    };
    read();

    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [key, instanceId, intervalMs, version]);
  const current = key && loaded?.key === key ? loaded : null;

  return {
    metrics: current?.metrics ?? null,
    error: current?.error ?? null,
    loading: !!key && !current,
  };
}
