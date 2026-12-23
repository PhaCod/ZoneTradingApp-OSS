import { useCallback, useSyncExternalStore } from 'react';

import { createPreferenceStore } from '../lib/externalStore.ts';
import { readStorage } from '../lib/storage.ts';
import { en } from './locales/en.ts';
import { vi } from './locales/vi.ts';
import type { Locale, MessageKey } from './types.ts';

export type { Locale } from './types.ts';

const fallback: Locale = navigator.language.startsWith('vi') ? 'vi' : 'en';

const LOCALE_KEY = 'zonetrading.locale';

const store = createPreferenceStore<Locale>(LOCALE_KEY, fallback, (value) =>
  value === 'vi' ? 'vi' : 'en',
);

/** Current locale for non-React callers such as notification adapters. */
export function currentLocale(): Locale {
  return store.getSnapshot();
}

/** Whether a language was chosen (else the browser's language is used). */
export const localeChosen = () => readStorage(LOCALE_KEY) !== null;

export function useI18n() {
  const locale = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const t = useCallback(
    (key: MessageKey): string => (locale === 'vi' ? vi : en)[key],
    [locale],
  );

  return {
    locale,
    setLocale: store.set,
    t,
  };
}
