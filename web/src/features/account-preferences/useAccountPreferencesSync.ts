import { useEffect, useRef } from 'react';

import { useI18n, type Locale } from '../../shared/i18n/useI18n.ts';
import { notifications } from '../../shared/lib/notifications.ts';
import { useSession } from '../auth/session.ts';
import {
  getPreference,
  setPreference,
  usePreference,
  usePreferencesSyncState,
} from './store.ts';
import { startPreferencesSync } from './sync.ts';

const CONFLICT_SCOPE = 'account-preferences-sync';
const isLocale = (value: unknown): value is Locale => value === 'en' || value === 'vi';

/** Mirrors the shared i18n locale without letting the shared module import features. */
function useLocaleBridge(owner: string) {
  const { locale, setLocale } = useI18n();
  const [stored] = usePreference<string | null>('locale', 'language', null);
  const last = useRef(locale);
  useEffect(() => {
    if (isLocale(stored) && stored !== last.current) {
      last.current = stored;
      setLocale(stored);
    }
  }, [stored, owner, setLocale]);
  useEffect(() => {
    // Only user changes are written; applying a stored value never echoes.
    if (last.current === locale) {
      return;
    }
    last.current = locale;
    if (getPreference('locale', 'language') !== locale) {
      setPreference('locale', 'language', locale);
    }
  }, [locale]);
}

/** Mount once at the app boundary. */
export function useAccountPreferencesSync() {
  const owner = useSession()?.user.id;
  const { t } = useI18n();
  const { sync } = usePreferencesSyncState();
  useEffect(() => (owner ? startPreferencesSync(owner) : undefined), [owner]);
  useLocaleBridge(owner ?? 'guest');
  useEffect(() => {
    if (sync === 'conflict') {
      notifications.warning(t('preferencesConflictTitle'), t('preferencesConflict'), {
        scope: CONFLICT_SCOPE,
      });
    } else {
      notifications.dismissScope(CONFLICT_SCOPE);
    }
  }, [sync, t]);
}
