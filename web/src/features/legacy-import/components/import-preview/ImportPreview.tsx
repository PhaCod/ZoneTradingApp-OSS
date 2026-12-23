import { ArrowRight, FileJson } from 'lucide-react';

import { Button } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import type { LegacyImport } from '../../types.ts';

import './import-preview.css';

interface ImportPreviewProps {
  preview: LegacyImport;
  busy: boolean;
  onBack: () => void;
  onSaveTemplate: () => void;
  onOpen: () => void;
}

export function ImportPreview({
  preview,
  busy,
  onBack,
  onSaveTemplate,
  onOpen,
}: ImportPreviewProps) {
  const { t } = useI18n();

  return (
    <div className="legacy-import-preview">
      <div className="legacy-import-title">
        <FileJson size={20} />
        <div>
          <strong>{preview.name}</strong>
          <span>
            {preview.layout.panes.length} {t('charts')}
          </span>
        </div>
      </div>
      <div className="legacy-import-panes">
        {preview.layout.panes.map((item) => (
          <div key={item.id}>
            <strong>{item.symbol}</strong>
            <span>
              {item.timeframe} · {item.indicators.length} {t('indicators')} ·{' '}
              {item.drawings.length} {t('importedDrawings')}
            </span>
          </div>
        ))}
      </div>
      {preview.notices.length > 0 && (
        <ul className="legacy-import-notices">
          {preview.notices.map((notice) => (
            <li key={notice}>{t(notice)}</li>
          ))}
        </ul>
      )}
      <div className="legacy-import-actions">
        <Button
          variant="ghost"
          isDisabled={busy}
          onPress={onBack}
        >
          {t('back')}
        </Button>
        <Button
          variant="secondary"
          isDisabled={busy}
          onPress={onSaveTemplate}
        >
          {t('saveTemplate')}
        </Button>
        <Button
          isDisabled={busy}
          onPress={onOpen}
        >
          {t('openAsWorkspace')}
          <ArrowRight size={14} />
        </Button>
      </div>
    </div>
  );
}
