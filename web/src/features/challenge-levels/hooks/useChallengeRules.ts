import { useCallback, useEffect, useState } from 'react';

import { useSession } from '../../auth/session.ts';
import { getChallengeRules, putChallengeRules } from '../api.ts';
import type { ChallengeRules, ChallengeRulesDocument } from '../types.ts';
import { notifyChallengeRulesChanged } from './useChallengeMetrics.ts';

interface Loaded {
  key: string;
  document: ChallengeRulesDocument | null;
  error: unknown;
}

/** Revisioned rules for one account; a stale revision surfaces as a conflict. */
export function useChallengeRules(instanceId: string | null | undefined) {
  const owner = useSession()?.user.id ?? null;
  const key = owner && instanceId ? `${owner}:${instanceId}` : null;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [version, setVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!key || !instanceId) {
      return;
    }
    const controller = new AbortController();
    getChallengeRules(instanceId, controller.signal)
      .then((document) => setLoaded({ key, document, error: null }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setLoaded({ key, document: null, error });
        }
      });

    return () => controller.abort();
  }, [key, instanceId, version]);
  const current = key && loaded?.key === key ? loaded : null;
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  const save = useCallback(
    async (rules: ChallengeRules | null) => {
      if (!key || !instanceId || !current?.document) {
        return;
      }
      setSaving(true);
      try {
        const document = await putChallengeRules(
          instanceId,
          current.document.revision,
          rules,
        );
        setLoaded({ key, document, error: null });
        notifyChallengeRulesChanged();
      } catch (error) {
        setLoaded({ key, document: current.document, error });
      } finally {
        setSaving(false);
      }
    },
    [key, instanceId, current],
  );

  return {
    document: current?.document ?? null,
    error: current?.error ?? null,
    loading: !!key && !current,
    saving,
    save,
    reload,
  };
}
