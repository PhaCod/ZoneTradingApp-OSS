import { useEffect, useState } from 'react';

import { useSession } from '../auth/session.ts';
import { getLegacyLibrary } from './api.ts';
import type { LegacyLibrary } from './types.ts';
import type { MessageKey } from '../../shared/i18n/types.ts';

export function useLegacyLibrary() {
  const owner = useSession()?.user.id;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    owner?: string;
    value?: LegacyLibrary;
    error?: MessageKey;
  }>({});
  useEffect(() => {
    if (!owner) {
      return;
    }
    const controller = new AbortController();
    void getLegacyLibrary(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) {
          setResult({ owner, value });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setResult({ owner, error: 'legacyLibraryUnavailable' });
        }
      });

    return () => controller.abort();
  }, [owner, attempt]);

  return {
    authenticated: !!owner,
    loading: !!owner && result.owner !== owner,
    library: result.owner === owner ? result.value : undefined,
    error: result.owner === owner ? result.error : undefined,
    retry: () => {
      setResult({});
      setAttempt((value) => value + 1);
    },
  };
}
