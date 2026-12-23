import { useState } from 'react';
import { LoaderCircle, Save } from 'lucide-react';

import { Button, Input, Modal } from '../../../../shared/ui/index.ts';

import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import type { LayoutDocument } from '../../types.ts';
import { saveTemplate } from '../../templates.ts';

import './template-save-dialog.css';

export function TemplateSaveDialog({
  layout,
  onClose,
}: {
  layout: LayoutDocument;
  onClose: () => void;
}) {
  const { t } = useI18n();

  const [name, setName] = useState(layout.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleSave = async () => {
    const trimmedName = name.trim();

    if (saving || !trimmedName) {
      return;
    }

    setError('');
    setSaving(true);

    try {
      await saveTemplate(layout, trimmedName);
      onClose();
    } catch {
      setError(t('templateSaveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      hideTrigger
      hideFooter
      isOpen
      onOpenChange={(open) => {
        if (!open && !saving) {
          onClose();
        }
      }}
      label={t('saveAsTemplate')}
      title={t('saveAsTemplate')}
      closeLabel={t('close')}
      className="template-save-dialog"
      bodyClassName="template-save-dialog-body"
    >
      <form
        className="template-save-dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          void handleSave();
        }}
      >
        {/* Template name */}
        <div className="template-save-dialog-field">
          <Input
            label={t('templateName')}
            labelHidden
            value={name}
            onChange={(value) => {
              setName(value);

              if (error) {
                setError('');
              }
            }}
            inputProps={{
              autoFocus: true,
              maxLength: 100,
              disabled: saving,
            }}
          />
        </div>

        {/* Description */}
        <p className="template-save-dialog-description">{t('templateAppearanceHint')}</p>

        {/* Error */}
        {error && (
          <p
            role="alert"
            className="template-save-dialog-error"
          >
            {error}
          </p>
        )}

        {/* Separator */}
        <div
          className="template-save-dialog-separator"
          aria-hidden="true"
        />

        {/* Actions */}
        <div className="template-save-dialog-actions pt-1.5">
          <Button
            type="button"
            variant="ghost"
            className="
              template-save-dialog-button
              template-save-dialog-cancel
            "
            isDisabled={saving}
            onPress={onClose}
          >
            <span className="template-save-dialog-button-label">{t('cancel')}</span>
          </Button>

          <Button
            type="submit"
            className="
              template-save-dialog-button
              template-save-dialog-submit
            "
            isDisabled={saving || !name.trim()}
          >
            {saving ? (
              <LoaderCircle
                size={13}
                strokeWidth={1.7}
                className="template-save-dialog-spinner"
                aria-hidden="true"
              />
            ) : (
              <Save
                size={13}
                strokeWidth={1.7}
                aria-hidden="true"
              />
            )}

            <span className="template-save-dialog-button-label">
              {saving ? t('saving') : t('saveTemplate')}
            </span>
          </Button>
        </div>
      </form>
    </Modal>
  );
}
