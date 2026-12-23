import { useState } from 'react';
import { Pencil } from 'lucide-react';

import { Button, Input, Modal } from '../../../../shared/ui/index.ts';

import { useI18n } from '../../../../shared/i18n/useI18n.ts';

import './rename-workspace-dialog.css';

interface RenameWorkspaceDialogProps {
  name: string;
  onRename: (name: string) => void;
  onClose: () => void;
}

export function RenameWorkspaceDialog({
  name,
  onRename,
  onClose,
}: RenameWorkspaceDialogProps) {
  const { t } = useI18n();

  const [value, setValue] = useState(name);

  const trimmedValue = value.trim();

  const handleRename = () => {
    if (!trimmedValue) {
      return;
    }

    // Không gọi rename nếu tên không thay đổi
    if (trimmedValue !== name) {
      onRename(trimmedValue);
    }

    onClose();
  };

  return (
    <Modal
      hideTrigger
      hideFooter
      isOpen
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      label={t('renameWorkspace')}
      title={t('renameWorkspace')}
      closeLabel={t('close')}
      className="rename-workspace-dialog"
      bodyClassName="rename-workspace-dialog-body"
    >
      <form
        className="rename-workspace-dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          handleRename();
        }}
      >
        {/* Workspace name */}
        <div className="rename-workspace-dialog-field">
          <Input
            label={t('workspaceName')}
            labelHidden
            value={value}
            onChange={setValue}
            inputProps={{
              autoFocus: true,
              maxLength: 100,
              autoComplete: 'off',
              spellCheck: false,
              onFocus: (event) => {
                event.currentTarget.select();
              },
            }}
          />
        </div>

        {/* Separator */}
        <div
          className="rename-workspace-dialog-separator"
          aria-hidden="true"
        />

        {/* Actions */}
        <div className="rename-workspace-dialog-actions">
          <Button
            type="button"
            variant="ghost"
            className="
              rename-workspace-dialog-button
              rename-workspace-dialog-cancel
            "
            onPress={onClose}
          >
            <span className="rename-workspace-dialog-button-label">{t('cancel')}</span>
          </Button>

          <Button
            type="submit"
            className="
              rename-workspace-dialog-button
              rename-workspace-dialog-submit
            "
            isDisabled={!trimmedValue}
          >
            <Pencil
              size={13}
              strokeWidth={1.7}
              aria-hidden="true"
            />

            <span className="rename-workspace-dialog-button-label">{t('saveName')}</span>
          </Button>
        </div>
      </form>
    </Modal>
  );
}
