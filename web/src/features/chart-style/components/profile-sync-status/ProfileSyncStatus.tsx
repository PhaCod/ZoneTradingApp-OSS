import { Button } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { useGlobalChartStyle } from '../../store.ts';

export function ProfileSyncStatus() {
  const { sync, resolve } = useGlobalChartStyle();
  const { t } = useI18n();
  if (sync !== 'offline' && sync !== 'conflict') {
    return null;
  }

  return (
    <div
      role="alert"
      className="grid gap-2 rounded border border-warning/30 p-3 text-xs text-foreground"
    >
      <p>{t(sync === 'conflict' ? 'chartStyleConflict' : 'chartStyleOffline')}</p>
      <div className="flex flex-wrap gap-2">
        {sync === 'conflict' ? (
          <>
            <Button
              size="sm"
              variant="tertiary"
              onPress={() => resolve('remote')}
            >
              {t('useSavedStyle')}
            </Button>
            <Button
              size="sm"
              variant="tertiary"
              onPress={() => resolve('local')}
            >
              {t('keepStyle')}
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant="tertiary"
            onPress={() => resolve('retry')}
          >
            {t('retry')}
          </Button>
        )}
      </div>
    </div>
  );
}
