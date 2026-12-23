import { useState, useSyncExternalStore } from 'react';
import { CloudOff, Copy, RefreshCw } from 'lucide-react';
import { Button } from '../../../../shared/ui/index.ts';
import { useSession } from '../../../auth/session.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { accountDrawingEntries, drawingChanges } from '../../store.ts';
import { refreshAccountDrawings, resolveDrawingConflict } from '../../sync.ts';
import './drawing-sync-notice.css';

export function DrawingSyncNotice() {
  const owner = useSession()?.user.id;
  const [busy, setBusy] = useState(false);
  useSyncExternalStore(drawingChanges.subscribe, drawingChanges.snapshot);
  const { t } = useI18n();
  const resolve = async (resolution: 'copies' | 'remote') => {
    if (!owner) {
      return;
    }
    setBusy(true);
    try {
      await resolveDrawingConflict(owner, resolution);
    } catch {
      /* Store exposes the failure and preserves the draft. */
    } finally {
      setBusy(false);
    }
  };
  if (!owner) {
    return null;
  }
  const entries = accountDrawingEntries(owner);
  const conflict = entries.some((entry) => entry.state === 'conflict');
  const offline = entries.some((entry) => entry.state === 'offline');
  const pending = entries.some((entry) => entry.pending.length);
  if (!conflict && !offline) {
    return (
      <span
        className="sr-only"
        role="status"
      >
        {pending ? t('savingAccountDrawings') : t('accountDrawingsSaved')}
      </span>
    );
  }

  return (
    <aside
      className="drawing-sync-notice"
      role="alert"
      aria-label={t('drawingSyncNeedsAttention')}
    >
      <CloudOff
        size={17}
        aria-hidden="true"
      />
      <div>
        <strong>{t(conflict ? 'drawingSyncConflict' : 'drawingSyncOffline')}</strong>
        <p>{t(conflict ? 'drawingConflictHint' : 'drawingOfflineHint')}</p>
        <div className="drawing-sync-notice__actions">
          {conflict ? (
            <>
              <Button
                size="sm"
                isDisabled={busy}
                onPress={() => void resolve('copies')}
              >
                <Copy size={13} />
                {t('copyMyDrawings')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                isDisabled={busy}
                onPress={() => void resolve('remote')}
              >
                {t('useSavedDrawings')}
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              onPress={() => void refreshAccountDrawings(owner)}
            >
              <RefreshCw size={13} />
              {t('retryDrawings')}
            </Button>
          )}
        </div>
      </div>
    </aside>
  );
}
