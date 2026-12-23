import { useSyncExternalStore } from 'react';

/** Phone breakpoint shared with the compact navbar and account strip CSS. */
export const PHONE_TOOLBAR_QUERY = '(max-width: 600px)';

function subscribe(notify: () => void) {
  if (typeof window === 'undefined' || !window.matchMedia) {
    return () => {};
  }
  const query = window.matchMedia(PHONE_TOOLBAR_QUERY);
  query.addEventListener('change', notify);

  return () => query.removeEventListener('change', notify);
}

function snapshot() {
  return typeof window !== 'undefined' && !!window.matchMedia
    ? window.matchMedia(PHONE_TOOLBAR_QUERY).matches
    : false;
}

export function usePhoneToolbar(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => false);
}
