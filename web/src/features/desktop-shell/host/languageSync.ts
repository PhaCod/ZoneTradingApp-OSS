import { useEffect, useRef } from 'react';

import { localeChosen, useI18n, type Locale } from '../../../shared/i18n/useI18n.ts';
import { readStorage, writeStorage } from '../../../shared/lib/storage.ts';
import { setHostLanguage, useHostLanguage } from './hostText.ts';

const INSTALLER_RUN_KEY = 'zonetrading.installerLanguageRun';

const asLocale = (language: string): Locale => (language === 'vi' ? 'vi' : 'en');

/**
 * One language for the app window: the panel (launcher strings) and the chart UI.
 * A language picked in Setup wins once per Setup run; afterwards a change on
 * either side is copied to the other.
 */
export function useLanguageSync() {
  const host = useHostLanguage();
  const { locale, setLocale } = useI18n();
  const previous = useRef<{ host: string; locale: Locale } | null>(null);
  const hostLanguage = host?.language;
  const installerRun = host?.installerRun ?? '';

  useEffect(() => {
    if (!hostLanguage) {
      return;
    }
    const hostLocale = asLocale(hostLanguage);
    const last = previous.current;
    previous.current = { host: hostLanguage, locale };
    if (installerRun && readStorage(INSTALLER_RUN_KEY) !== installerRun) {
      writeStorage(INSTALLER_RUN_KEY, installerRun);
      if (locale !== hostLocale) {
        setLocale(hostLocale);
      }

      return;
    }
    if (locale === hostLocale) {
      return;
    }
    const hostChanged = last !== null && last.host !== hostLanguage;
    if (hostChanged || (last === null && !localeChosen())) {
      setLocale(hostLocale); // the panel's language, or no chart choice yet
    } else {
      void setHostLanguage(locale);
    }
  }, [hostLanguage, installerRun, locale, setLocale]);
}
