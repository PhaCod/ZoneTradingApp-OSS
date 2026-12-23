import { useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { Button, Slider, SkeletonBlock } from '../../../../shared/ui/index.ts';
import { accountRequest } from '../../../auth/api.ts';
import {
  loadGlobalDesign,
  notifyGlobalDesignChanged,
  useGlobalDesign,
} from '../../../../shared/theme/globalDesign.ts';
import type { GlobalDesignRecord } from '../../../../shared/theme/globalDesign.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { useGlobalDesignAccess } from '../../useGlobalDesignAccess.ts';
import './global-design-settings.css';

/**
 * Core-wide radius/root font size editor. Only accounts with the exact-email real-MT5
 * grant see it; Core enforces the same permission and revision conflicts on PUT.
 */
export function GlobalDesignSettings() {
  const access = useGlobalDesignAccess();
  const record = useGlobalDesign();
  const { t } = useI18n();
  const [draftRecord, setDraftRecord] = useState<GlobalDesignRecord | null>(null);
  const draft = draftRecord?.document ?? record.document;
  const revision = draftRecord?.revision ?? record.revision;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (access === 'denied') {
    return null;
  }
  if (access === 'unknown') {
    return <SkeletonBlock height={100} />;
  }
  const reload = async () => {
    setBusy(true);
    try {
      await loadGlobalDesign(true);
      setDraftRecord(null);
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };
  const apply = async () => {
    setBusy(true);
    setError('');
    try {
      const saved = await accountRequest<GlobalDesignRecord>('/application/design', {
        method: 'PUT',
        body: JSON.stringify({ revision, document: draft }),
      });
      notifyGlobalDesignChanged(saved);
      setDraftRecord(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="global-design-settings"
      aria-label={t('globalDesign')}
    >
      <h3 className="global-design-settings__title">
        <SlidersHorizontal
          size={13}
          strokeWidth={1.7}
          aria-hidden="true"
        />
        {t('globalDesign')}
      </h3>
      <p className="global-design-settings__hint">{t('globalDesignHint')}</p>
      <Slider
        className="global-design-settings__slider"
        label={t('radius')}
        value={draft.radius}
        min={0}
        max={24}
        onChange={(radius) =>
          setDraftRecord({ revision, document: { ...draft, radius } })
        }
        isDisabled={busy}
      />
      <Slider
        className="global-design-settings__slider"
        label={t('textSize')}
        value={draft.fontSize}
        min={12}
        max={18}
        onChange={(fontSize) =>
          setDraftRecord({ revision, document: { ...draft, fontSize } })
        }
        isDisabled={busy}
      />
      {error && (
        <p
          role="alert"
          className="global-design-settings__error"
        >
          {error}
        </p>
      )}
      <div className="global-design-settings__actions">
        <Button
          size="sm"
          variant="ghost"
          className="global-design-settings__action"
          isDisabled={busy}
          onPress={() => void reload()}
        >
          {t('reloadGlobalDesign')}
        </Button>
        <Button
          size="sm"
          className="global-design-settings__action global-design-settings__action--primary"
          isDisabled={
            busy ||
            (draft.radius === record.document.radius &&
              draft.fontSize === record.document.fontSize)
          }
          onPress={() => void apply()}
        >
          {t('applyGlobally')}
        </Button>
      </div>
    </section>
  );
}
