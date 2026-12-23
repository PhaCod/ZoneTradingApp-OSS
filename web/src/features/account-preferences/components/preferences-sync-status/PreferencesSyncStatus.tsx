import { Button } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { usePreferencesSyncState } from '../../store.ts';

import './preferences-sync-status.css';

/** Explicit choice for competing account preference edits; mirrors chart-style. */
export function PreferencesSyncStatus() {
  const { sync, resolve } = usePreferencesSyncState();
  const { t } = useI18n();
  if (sync !== 'offline' && sync !== 'conflict' && sync !== 'rejected') {
    return null;
  }
  const message =
    sync === 'conflict'
      ? 'preferencesConflict'
      : sync === 'rejected'
        ? 'preferencesRejected'
        : 'preferencesOffline';

  return (
    <div
      role="alert"
      className="preferences-sync-status"
    >
      <p>{t(message)}</p>
      <div className="preferences-sync-status-actions">
        {sync === 'offline' ? (
          <Button
            size="sm"
            variant="tertiary"
            onPress={() => resolve('retry')}
          >
            {t('retry')}
          </Button>
        ) : (
          <>
            <Button
              size="sm"
              variant="tertiary"
              onPress={() => resolve('remote')}
            >
              {t('useAccountPreferences')}
            </Button>
            {sync === 'conflict' && (
              <Button
                size="sm"
                variant="tertiary"
                onPress={() => resolve('local')}
              >
                {t('keepDevicePreferences')}
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
