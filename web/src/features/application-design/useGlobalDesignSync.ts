import { useEffect } from 'react';
import { loadGlobalDesign } from '../../shared/theme/globalDesign.ts';

export function useGlobalDesignSync() {
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) {
        void loadGlobalDesign(true).catch(() => {});
      }
    };
    const storage = (event: StorageEvent) => {
      if (event.key === 'zonetrading.global-design.updated') {
        refresh();
      }
    };
    void loadGlobalDesign().catch(() => {});
    const timer = setInterval(refresh, 30000);
    window.addEventListener('focus', refresh);
    window.addEventListener('storage', storage);
    document.addEventListener('visibilitychange', refresh);

    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('storage', storage);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
}
