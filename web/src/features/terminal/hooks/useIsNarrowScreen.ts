import { useSyncExternalStore } from 'react';

/** Matches Tailwind's `md` breakpoint: below it the terminal uses phone layouts. */
const NARROW_QUERY = '(max-width: 767px)';

const subscribe = (onChange: () => void) => {
  const query = window.matchMedia(NARROW_QUERY);
  query.addEventListener('change', onChange);

  return () => query.removeEventListener('change', onChange);
};

const snapshot = () => window.matchMedia(NARROW_QUERY).matches;

export function useIsNarrowScreen(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => false);
}
