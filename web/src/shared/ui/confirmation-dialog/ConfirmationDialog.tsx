import type { ReactNode } from 'react';

import { Button } from '../button/Button.tsx';
import { Modal } from '../modal/Modal.tsx';
import { cn } from '../../lib/cn.ts';
import './confirmation-dialog.css';

export function ConfirmationDialog({
  isOpen,
  title,
  description,
  children,
  confirmLabel,
  cancelLabel,
  closeLabel,
  busy = false,
  onConfirm,
  onCancel,
  className,
}: {
  isOpen: boolean;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  closeLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  className?: string;
}) {
  return (
    <Modal
      hideTrigger
      isOpen={isOpen}
      isDismissable={!busy}
      onOpenChange={(open) => {
        if (!open && !busy) {
          onCancel();
        }
      }}
      label={title}
      title={title}
      closeLabel={closeLabel}
      className={cn('confirmation-dialog', className)}
      bodyClassName="confirmation-dialog__body"
      footer={
        <>
          <Button
            variant="secondary"
            isDisabled={busy}
            onPress={onCancel}
            autoFocus
          >
            {cancelLabel}
          </Button>
          <Button
            variant="primary"
            isDisabled={busy}
            onPress={onConfirm}
            className="confirmation-dialog__confirm"
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {description && (
        <div className="confirmation-dialog__description">{description}</div>
      )}
      {children}
    </Modal>
  );
}
