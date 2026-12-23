import { useEffect } from 'react';
import { useSession } from '../auth/session.ts';
import { accountDrawingEntries, DRAWING_INVALIDATION_KEY } from './store.ts';
import { flushAccountDrawings, refreshAccountDrawings } from './sync.ts';

export function useAccountDrawingSync() {
  const owner = useSession()?.user.id;
  useEffect(() => {
    if (!owner) {
      return;
    }
    const refresh = () => {
      if (!document.hidden) {
        void refreshAccountDrawings(owner);
      }
    };
    const storage = (event: StorageEvent) => {
      if (event.key === DRAWING_INVALIDATION_KEY) {
        refresh();
      }
    };
    const flush = () => {
      for (const entry of accountDrawingEntries(owner)) {
        if (entry.state !== 'offline' && entry.state !== 'conflict') {
          void flushAccountDrawings(entry).catch(() => {});
        }
      }
    };
    const timer = setInterval(refresh, 3000);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('storage', storage);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', refresh);

    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      window.removeEventListener('storage', storage);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [owner]);
}
